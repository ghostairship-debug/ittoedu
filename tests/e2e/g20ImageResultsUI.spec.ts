import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { BACKGROUND_E2E_ENV } from '../../src/main/windowVisibility'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { active, bar, filesFixture, openProject, projectFile, save, showAssistant, snapshot } from './helpers/glxDesktopFiles'
import { chooseM20Workspace } from './helpers/g20M20Harness'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'

const root = resolve(__dirname, '../..')
const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
type FixtureMain = typeof globalThis & { __G20_IMAGE_RESULTS_FIXTURE__: { ready: Promise<void>; lateReady: boolean; releaseLate?(): void } }
function images(snapshot: DocumentSnapshot) {
  return modelToProjectData(snapshot.model).canvas.blocks.filter(block => block.pageId === 'p0')
}
async function expandImages(page: Page, expected: number) {
  const latest = page.getByRole('button', { name: /回到最新/ })
  if (await latest.isVisible()) await latest.click()
  const cards = page.locator('.execution-timeline__card--image')
  await expect(cards).toHaveCount(expected)
  for (let index = 0; index < expected; index++) {
    const details = cards.nth(index).locator('details').first()
    if (!await details.evaluate(element => (element as HTMLDetailsElement).open)) await details.locator('summary').click()
  }
  return cards
}

test('S14/M08 local HTTP fixture with real Engine for GLX preview, insert, undo/redo, reference edit, replace, save/reopen and stopped-late bytes', async ({}, info) => {
  test.setTimeout(180_000)
  const fixture = filesFixture(info), { workspace, directory } = fixture
  const filename = join(workspace, '图像闭环.glx')
  await projectFile(filename, '图像测试')
  const generated = await sharp({ create: { width: 64, height: 48, channels: 4, background: '#3388ff' } }).png().toBuffer()
  const edited = await sharp({ create: { width: 64, height: 48, channels: 4, background: '#ff8833' } }).png().toBuffer()
  const late = await sharp({ create: { width: 64, height: 48, channels: 4, background: '#bb44ee' } }).png().toBuffer()
  const imageBodies: any[] = [], textBodies: any[] = [], serverErrors: string[] = []
  const server = createServer((request, response) => { void (async () => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (request.url === '/backend-api/codex/images/generations' || request.url === '/backend-api/codex/images/edits') {
      expect(request.headers.authorization).toBe('Bearer fixture-image-access')
      expect(request.headers['chatgpt-account-id']).toBe('fixture-image-account')
      expect(body.model).toBe(request.url.endsWith('/edits') ? 'fixture-image-edit-model' : 'fixture-image-model')
      imageBodies.push(body)
      const bytes = imageBodies.length === 1 ? generated : imageBodies.length === 2 ? edited : late
      response.writeHead(200, { 'Content-Type': 'application/json', 'x-request-id': `fixture-request-${imageBodies.length}` })
      response.end(JSON.stringify({ created: 123, data: [{ generation_id: `image-${imageBodies.length}`, b64_json: bytes.toString('base64') }],
        size: '64x48', output_format: 'png', usage: { input_tokens: 10, output_tokens: 20 } }))
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    expect(request.url).toBe('/v1/chat/completions'); expect(body.model).toBe('fixture-text-model'); textBodies.push(body)
    // Ordinary desktop offers image requests through file.write.
    const write = modelToolWireName('file.write')
    const definition = body.tools.find((tool: any) => tool.function.name === write)
    expect(definition.function.parameters.properties.kind.enum).toContain('image')
    if (textBodies.length === 1) {
      const call = { name: write, arguments: JSON.stringify({ mode: 'create', kind: 'image', prompt: 'initial local image fixture' }) }
      response.write(sse({ id: 'text-tool', model: 'fixture-text-model', choices: [{ index: 0, delta: { role: 'assistant',
        tool_calls: [{ index: 0, id: 'generate-image', type: 'function', function: call }] }, finish_reason: null }] }))
      response.end(sse({ id: 'text-tool', model: 'fixture-text-model', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + 'data: [DONE]\n\n')
    } else response.end(sse({ id: 'text-finish', model: 'fixture-text-model', choices: [{ index: 0, delta: { role: 'assistant', content: '图片已生成，尚未应用。' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n')
  })().catch(error => { serverErrors.push(String(error)); response.destroy() }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const app = await electron.launch({ cwd: root, args: [join(root, 'tests/e2e/helpers/g20ImageResultsBootstrap.cjs'), `--user-data-dir=${join(directory, 'profile')}`],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', G20_IMAGE_HTTP_FIXTURE: endpoint, [BACKGROUND_E2E_ENV]: '1' } })
  try {
    await app.evaluate(async () => { await (globalThis as FixtureMain).__G20_IMAGE_RESULTS_FIXTURE__.ready })
    const page = await app.firstWindow(), errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
    await chooseM20Workspace(app, page, workspace)
    await openProject(page, '图像闭环.glx')
    const initial = await snapshot(page, filename)
    const read = () => page.evaluate(id => window.desktopAPI!.documents!.read(id), initial.documentId)
    await showAssistant(page)
    await page.getByLabel('给果铃AI发消息').fill('生成一张图片，先让我查看后再选择插入。')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '发送前的服务与范围说明' })).toHaveCount(0)
    const approve = page.getByRole('group', { name: '是否允许' }).getByRole('button', { name: '允许', exact: true })
    await expect(approve.or(page.locator('.execution-timeline__card--image')).first()).toBeVisible()
    if (await approve.isVisible()) await approve.click()
    let cards = await expandImages(page, 1), originalCard = cards.nth(0)
    await expect(originalCard.locator('header').getByRole('status')).toHaveText('图片已生成')
    await originalCard.getByRole('button', { name: '预览图片', exact: true }).click()
    await expect(originalCard.getByAltText('生成的图片预览')).toBeVisible()
    expect((await read()).revision).toBe(initial.revision)
    expect(imageBodies).toHaveLength(1)
    await originalCard.getByLabel('应用到文档').selectOption(initial.documentId)
    await originalCard.getByLabel('目标页面').selectOption('p0')
    const placement = originalCard.locator('details.image-result-card__placement')
    await expect(placement.locator('summary')).toContainText('画布位置与尺寸')
    await placement.locator('summary').click()
    const frame = { x: 760, y: 380, width: 400, height: 280 }
    await placement.getByLabel('X', { exact: true }).fill(String(frame.x))
    await placement.getByLabel('Y', { exact: true }).fill(String(frame.y))
    await placement.getByLabel('宽', { exact: true }).fill(String(frame.width))
    await placement.getByLabel('高', { exact: true }).fill(String(frame.height))
    await expect(placement.locator('summary')).toContainText('X 760 · Y 380 · 400×280')
    await originalCard.getByRole('button', { name: '插入图片', exact: true }).click()
    await expect.poll(async () => (await read()).undoDepth).toBe(initial.undoDepth + 1)
    const inserted = images(await read()).find(item => !images(initial).some(old => old.id === item.id))!
    expect(inserted).toBeDefined()
    expect(inserted.frame).toMatchObject({ x: frame.x, y: frame.y, w: frame.width, h: frame.height })
    const resource = (state: DocumentSnapshot) => Buffer.from(state.model.resources.assets[images(state)[0].path])
    expect(resource(await read())).toEqual(generated)
    await bar(page).getByTitle('撤销').click()
    await expect.poll(async () => images(await read())).toHaveLength(0)
    await bar(page).getByTitle('重做').click()
    await expect.poll(async () => images(await read()).map(item => item.id)).toContain(inserted.id)
    await originalCard.getByLabel('继续编辑图片').fill('将这张参考图改为橙色，保留形状。')
    await originalCard.getByRole('button', { name: '发送图片编辑请求', exact: true }).click()
    cards = await expandImages(page, 2)
    const editCard = cards.nth(1)
    await expect(editCard.locator('header').getByRole('status')).toHaveText('图片已生成')
    expect(imageBodies[1].images[0].image_url).toBe(`data:image/png;base64,${generated.toString('base64')}`)
    expect(imageBodies[1].model).toBe('fixture-image-edit-model')
    const picture = active(page).locator('[data-block-id="' + inserted.id + '"]')
    await expect(picture).toBeVisible()
    await editCard.getByLabel('应用到文档').selectOption(initial.documentId)
    await editCard.getByLabel('目标页面').selectOption('p0')
    await editCard.getByLabel('替换目标').selectOption(inserted.id)
    await expect(editCard.getByRole('button', { name: '替换选中图片', exact: true })).toBeEnabled()
    await editCard.getByRole('button', { name: '替换选中图片', exact: true }).click()
    await expect.poll(async () => (await read()).undoDepth).toBe(initial.undoDepth + 2)
    const replaced = await read()
    expect(images(replaced)).toMatchObject([{ id: inserted.id, frame: inserted.frame }])
    expect(resource(replaced)).toEqual(edited)

    // The result now lives in an ordinary GLX block. Reopen its image
    // controls, change its display and crop it without replacing the original.
    await picture.dblclick()
    await page.getByRole('button', { name: '水平翻转', exact: true }).click()
    await expect.poll(async () => images(await read())[0].image?.flipX).toBe(true)
    await page.getByRole('button', { name: '裁剪', exact: true }).click()
    const crop = page.getByRole('dialog', { name: '裁剪图片' })
    await crop.getByRole('slider', { name: '裁剪左边' }).press('Shift+ArrowRight')
    await crop.getByRole('button', { name: '完成' }).click()
    await expect.poll(async () => images(await read())[0].image?.crop?.left).toBeGreaterThan(0)
    expect((await read()).undoDepth).toBe(replaced.undoDepth + 2)
    await page.locator('.image-edit-panel__done').click()
    const beforeLate = await read()
    await originalCard.getByLabel('继续编辑图片').fill('hold-late：把原图改为紫色，暂不应用。')
    await originalCard.getByRole('button', { name: '发送图片编辑请求', exact: true }).click()
    cards = await expandImages(page, 3)
    const lateCard = cards.nth(2)
    await expect.poll(() => app.evaluate(() => (globalThis as FixtureMain).__G20_IMAGE_RESULTS_FIXTURE__.lateReady)).toBe(true)
    await lateCard.getByRole('button', { name: '停止图片请求', exact: true }).click()
    await expect(lateCard.locator('header').getByRole('status')).toHaveText('结果未知；不会自动重发')
    await app.evaluate(() => (globalThis as FixtureMain).__G20_IMAGE_RESULTS_FIXTURE__.releaseLate!())
    await expect(lateCard.locator('header').getByRole('status')).toHaveText('已生成，停止后尚未应用')
    await lateCard.getByRole('button', { name: '预览图片', exact: true }).click()
    const lateBytes = await lateCard.getByAltText('生成的图片预览').evaluate(async image => Array.from(new Uint8Array(await (await fetch((image as HTMLImageElement).src)).arrayBuffer())))
    expect(Buffer.from(lateBytes)).toEqual(late)
    expect((await read()).revision).toBe(beforeLate.revision)
    expect(imageBodies[2].images[0].image_url).toBe(`data:image/png;base64,${generated.toString('base64')}`)
    await save(page)
    const written = await read()
    const assertDisk = async () => {
      const model = await readGlxModel(filename)
      expect(modelToProjectData(model).canvas).toEqual(modelToProjectData(written.model).canvas)
      expect(Buffer.from(model.resources.assets[images(written)[0].path])).toEqual(edited)
    }
    await assertDisk()
    await page.getByRole('button', { name: '关闭 图像闭环.glx', exact: true }).click()
    await expect(active(page)).toHaveCount(0)
    await openProject(page, '图像闭环.glx')
    const reopened = await snapshot(page, filename)
    expect(reopened.documentId).not.toBe(initial.documentId)
    expect(images(reopened)).toEqual(images(written))
    expect(resource(reopened)).toEqual(edited)
    cards = await expandImages(page, 3); originalCard = cards.nth(0)
    await originalCard.getByRole('button', { name: '预览图片', exact: true }).click()
    const previewBytes = await originalCard.getByAltText('生成的图片预览').evaluate(async image => Array.from(new Uint8Array(await (await fetch((image as HTMLImageElement).src)).arrayBuffer())))
    expect(Buffer.from(previewBytes)).toEqual(generated)
    const owner = await page.evaluate(async workspace => {
      const state = await window.desktopAPI!.execution!.workspace(workspace)
      const conversation = state.conversations.find(value => value.runIndex.builtinRunIds.length)!
      const results = await window.desktopAPI!.imageResults!.list({ workspaceId: state.workspace.workspaceId, conversationId: conversation.conversationId })
      return { workspaceId: state.workspace.workspaceId, conversationId: conversation.conversationId, results }
    }, workspace)
    expect(owner.results).toHaveLength(3)
    expect(owner.results.find(result => result.job.operation === 'generate')?.job.provenance.requestedImageModel).toBe('fixture-image-model')
    expect(owner.results.find(result => result.job.status === 'unapplied')?.job.stopped).toBe(true)
    const resourceFiles = owner.results.flatMap(result => result.job.resources.map(resource => join(directory, 'profile', 'workbench-v2', 'images', 'resources', `${resource.digest}.blob`)))
    expect(resourceFiles).toHaveLength(3)
    expect(resourceFiles.every(existsSync)).toBe(true)
    const conversationIdentity = { workspaceId: owner.workspaceId, conversationId: owner.conversationId }
    await page.evaluate(async identity => {
      const conversation = await window.desktopAPI!.execution!.conversation(identity.workspaceId, identity.conversationId)
      if (!conversation) throw new Error('Expected image conversation')
      await window.desktopAPI!.execution!.deleteConversation({ ...identity, expectedRevision: conversation.revision })
    }, conversationIdentity)
    await expect.poll(() => resourceFiles.every(filename => !existsSync(filename))).toBe(true)
    expect((await page.evaluate(id => window.desktopAPI!.documents!.read(id), reopened.documentId)).model).toEqual(reopened.model)
    await assertDisk()
    writeFileSync(join(directory, 'evidence.json'), JSON.stringify({ textRequests: textBodies.length, imageRequests: imageBodies.length,
      results: owner.results, resourceFilesReleased: resourceFiles, savedDocumentRetained: true, errors, serverErrors }, null, 2))
    await info.attach('image-results', { path: join(directory, 'evidence.json'), contentType: 'application/json' })
    // The ordinary route can ask for a final answer after reporting progress.
    // The fixture should receive its tool result and never reissue the image.
    expect(textBodies.some(body => body.messages.some((message: { role: string; tool_call_id?: string }) =>
      message.role === 'tool' && message.tool_call_id === 'generate-image'))).toBe(true)
    expect(imageBodies).toHaveLength(3)
    expect(errors).toEqual([]); expect(serverErrors).toEqual([])
  } catch (error) {
    const page = app.windows()[0]
    if (page) await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
    writeFileSync(join(directory, 'failure.json'), JSON.stringify({ textRequests: textBodies.length, imageRequests: imageBodies.length, serverErrors }, null, 2))
    throw error
  } finally {
    await app.evaluate(({ app, BrowserWindow }) => { (globalThis as FixtureMain).__G20_IMAGE_RESULTS_FIXTURE__.releaseLate?.(); BrowserWindow.getAllWindows().forEach(window => window.destroy()); app.exit(0) }).catch(() => {})
    await app.close().catch(() => {})
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
