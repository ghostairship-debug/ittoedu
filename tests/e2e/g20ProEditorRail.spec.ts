import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { appendRootContainers } from '../helpers/glxWorkFixture'
import { addSlideText, editSlideText, launchGlx, readGlx, selectSlideText, slideText } from './helpers/g20M03Glx'
import { closeM20 } from './helpers/g20M20Harness'

const originalText = '本页标题'
const changedText = '专业侧栏往返仍保留的文档修改'
const unsentDraft = '往返后仍可继续输入的草稿'

test('M03-T03/T08 the GLX tool rail preserves the workbench, active task, selection, history and view', async ({}, info) => {
  test.setTimeout(150_000)
  const project = createBlankCourseProjectV10('专业侧栏课件')
  const itemId = 'rail-title'
  addSlideText(project, itemId, originalText)
  appendRootContainers(project, { id: 'second', kind: 'slide', title: 'M03 往返目标页', childIds: [],
    designSize: { width: 1280, height: 720 } })
  const { app, page, directory, workspace, frame, tools, pageErrors, open } = await launchGlx(project, 'pro-editor-rail/e2e')

  // Keep a single real conversation running while the user changes GLX panels.
  let releaseResponse!: () => void
  const responseGate = new Promise<void>(resolve => { releaseResponse = resolve })
  const requests: string[] = []
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fixture-pro-rail' }] }))
      return
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    let body = ''
    for await (const chunk of request) body += chunk.toString()
    requests.push(JSON.parse(body).model)
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.flushHeaders()
    await responseGate
    const reply = { id: 'pro-rail-response', model: 'fixture-pro-rail', choices: [
      { index: 0, delta: { role: 'assistant', content: '面板切换后任务已完成。' }, finish_reason: 'stop' },
    ] }
    response.end(`data: ${JSON.stringify(reply)}\n\ndata: [DONE]\n\n`)
  })
  const capture = async (name: string) => {
    const path = join(directory, name + '.png')
    await page.screenshot({ path })
    await info.attach(name, { path, contentType: 'image/png' })
  }
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
    await page.evaluate(async endpoint => {
      const settings = window.desktopAPI.executionSettings!
      const saved = await settings.saveConnection({ apiKey: 'fixture-pro-rail-only', connection: {
        provider: 'fixture-pro-rail', protocol: 'openai-chat', baseURL: endpoint, accountId: 'pro-rail-e2e',
        authKind: 'api-key', billing: { kind: 'unknown' },
      } })
      const current = await settings.read()
      await settings.saveProfile({ expectedRevision: current.profile.revision, roles: {
        ...current.profile.roles, conversation: { connectionId: saved.connection.id, model: 'fixture-pro-rail' },
      } })
    }, endpoint)
    const documentId = await open()
    const snapshot = () => readGlx(page, documentId)
    const readText = async () => slideText((await snapshot()).project, itemId)
    const rail = frame.getByRole('complementary', { name: '编辑面板' })
    const tabs = rail.getByRole('tablist', { name: '编辑工具' })
    const elements = tabs.getByRole('tab', { name: '元素', exact: true })
    const tool = rail.locator('#pro-editor-tool-panel')
    const pages = tools.getByRole('button', { name: '页面', exact: true })
    const structure = frame.getByRole('complementary', { name: '课程结构' })
    const conversation = page.locator('.workspace-region--assistant[data-dock=bottom]')
    const composer = conversation.getByLabel('给果铃AI发消息')
    const canvas = frame.getByTestId('canvas-stage')
    const assertWorkbench = async () => {
      await expect(frame).toHaveAttribute('data-document-id', documentId)
      await expect(tools).toBeVisible()
      await expect(canvas).toBeVisible()
      await expect(page.locator('.lesson-workspace-toolbar')).toBeVisible()
      await expect(page.locator('.workspace-document-tabs')).toBeVisible()
      await expect(page.getByRole('tree', { name: '工作空间文件' })).toBeVisible()
      await expect(page.getByRole('region', { name: '会话管理区' })).toBeVisible()
      await expect(composer).toBeVisible()
    }
    await assertWorkbench()
    await expect(tabs.getByRole('tab')).toHaveText(['元素', '组件', '图层', '属性', '互动与动画', '开发'])
    await expect(rail.getByRole('button', { name: /果铃AI|AI 助手|资源管理器|会话列表/ })).toHaveCount(0)
    await expect(tool).toBeHidden()
    await expect(structure).toBeHidden()
    const collapsed = await rail.boundingBox()
    if (!collapsed) throw new Error('Missing tool rail')
    await capture('01-workbench')

    await editSlideText(page, itemId, changedText)
    await expect.poll(readText).toBe(changedText)
    const before = await snapshot()
    expect(before).toMatchObject({ dirty: true, undoDepth: 1 })
    await composer.fill('仅读取，不改文件。请回复收到。')
    await conversation.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(() => requests).toEqual(['fixture-pro-rail'])
    const active = await page.evaluate(async directory => {
      const api = window.desktopAPI.execution!
      const space = await api.workspace(directory)
      const record = space.conversations.find(value => value.runIndex.builtinRunIds.length > 0)
      if (!record) throw new Error('Missing active conversation')
      return { workspaceId: space.workspace.workspaceId, conversationId: record.conversationId,
        runId: record.runIndex.builtinRunIds.at(-1)! }
    }, workspace)
    const runStatus = () => page.evaluate(async runId => (await window.desktopAPI.execution!.run(runId))?.status, active.runId)
    expect(await runStatus()).toMatch(/queued|running/)
    await conversation.getByRole('button', { name: '收起对话', exact: true }).click()
    await expect(conversation).toHaveAttribute('data-expanded', 'false')
    await selectSlideText(page, itemId)
    const selection = frame.locator('[data-author-selection-ids]')
    await expect(selection).toHaveAttribute('data-author-selection-ids', JSON.stringify([itemId]))
    await elements.click()
    await expect(elements).toHaveAttribute('aria-expanded', 'true')
    await expect(tool).toBeVisible()
    expect((await rail.boundingBox())?.width).toBeGreaterThan(collapsed.width)
    const search = tool.getByLabel('搜索元素内容')
    await search.fill('保留输入')
    await assertWorkbench()
    await capture('02-tool')
    await pages.click()
    await expect(pages).toHaveAttribute('aria-expanded', 'true')
    await expect(structure).toBeVisible()
    await expect(tool).toBeHidden()
    await assertWorkbench()
    await capture('03-pages')
    await elements.click()
    await expect(structure).toBeHidden()
    await expect(search).toHaveValue('保留输入')
    await expect(selection).toHaveAttribute('data-author-selection-ids', JSON.stringify([itemId]))
    await conversation.getByRole('button', { name: '展开对话', exact: true }).click()
    await expect(conversation).toHaveAttribute('data-expanded', 'true')
    await expect(tool).toBeVisible()
    await assertWorkbench()
    await capture('04-chat-with-tool')

    expect(await snapshot()).toEqual(before)
    expect(await runStatus()).toMatch(/queued|running/)
    const runs = await page.evaluate(async ({ workspaceId, conversationId }) =>
      (await window.desktopAPI.execution!.conversation(workspaceId, conversationId))?.runIndex.builtinRunIds, active)
    expect(runs).toEqual([active.runId])
    releaseResponse()
    await expect.poll(runStatus).toBe('completed')
    expect(requests).toEqual(['fixture-pro-rail'])
    await composer.fill(unsentDraft)
    await conversation.getByRole('button', { name: '收起对话', exact: true }).click()
    await elements.click()
    await expect(tool).toBeHidden()
    expect((await rail.boundingBox())?.width).toBeCloseTo(collapsed.width, 0)
    await expect(composer).toHaveValue(unsentDraft)
    await tools.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(readText).toBe(originalText)
    await tools.getByRole('button', { name: '重做', exact: true }).click()
    await expect.poll(readText).toBe(changedText)
    const after = await snapshot()
    expect(after).toMatchObject({ documentId, dirty: true, undoDepth: before.undoDepth })

    const second = frame.getByTestId('bottom-scene-second').locator('.bottom-scene-card__main')
    await second.click()
    await expect(second).toHaveAttribute('aria-current', 'page')
    await frame.getByRole('button', { name: '放大画布', exact: true }).click()
    const zoom = frame.getByLabel('画布缩放比例', { exact: true })
    await expect(zoom).toHaveText('110%')
    await pages.click()
    await expect(structure.getByTestId('scene-item-second')).toHaveAttribute('aria-current', 'page')
    await expect(zoom).toHaveText('110%')
    await frame.getByRole('button', { name: '收起页面面板', exact: true }).click()
    await expect(pages).toBeFocused()
    await expect(second).toHaveAttribute('aria-current', 'page')
    await expect(zoom).toHaveText('110%')
    await expect(composer).toHaveValue(unsentDraft)
    await assertWorkbench()
    expect(await snapshot()).toEqual(after)
    expect(pageErrors).toEqual([])
    writeFileSync(join(directory, 'evidence.json'), JSON.stringify({ documentId, ...active, requests, runStatus: await runStatus(),
      revision: after.revision, undoDepth: after.undoDepth, zoom: await zoom.innerText(), pageErrors }, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
    writeFileSync(join(directory, 'failure.json'), JSON.stringify({ error: String(error), requests, pageErrors }, null, 2))
    throw error
  } finally {
    releaseResponse()
    await closeM20(app)
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
