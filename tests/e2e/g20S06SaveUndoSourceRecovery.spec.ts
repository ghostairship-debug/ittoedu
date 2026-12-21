import { expect, test, type Page } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeSelectionApp, openSelectionCard, createSelectionDocument, finishRound, heldRound, launchSelectionApp, openSelectionFile,
  readSelectionDocument, selectVisibleText, selectionFixtures, selectionServer, setupSelectionUI } from './helpers/g20SelectionHarness'

const body = (page: Page) => page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })
async function sendInline(page: Page, instruction: string) {
  const card = await openSelectionCard(page)
  await card.getByLabel('AI 修改要求', { exact: true }).fill(instruction)
  await card.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '发送前的服务与范围说明' })).toHaveCount(0)
}
test('S06-T05 untitled Markdown saves only canonical text during generation, then one Undo and reopen', async ({}, info) => {
  test.setTimeout(150_000)
  const fixture = selectionFixtures(), server = await selectionServer()
  const app = await launchSelectionApp(fixture.directory)
  const page = await app.firstWindow(), errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const source = '第一段：先预测😀，再观察。\n\n第二段：保持原样。\n'
  const replacement = '先讨论😀\n再解释'
  const filename = join(fixture.workspace, '暂存正文.md')
  try {
    await setupSelectionUI(app, page, server.endpoint, fixture.workspace)
    await createSelectionDocument(page, 'markdown', '暂存正文')
    const region = page.getByRole('region', { name: '教学文档 暂存正文.md', exact: true })
    await expect(region).toBeVisible()
    await region.getByRole('button', { name: '源码', exact: true }).click()
    await region.getByRole('textbox', { name: '正文源文编辑', exact: true }).fill(source)
    await expect.poll(async () => (await page.evaluate(() => window.desktopAPI.documents!.list()))
      .find(item => item.binding.kind === 'untitled' && item.model.kind === 'markdown'
        && item.model.source === source) ?? null).not.toBeNull()
    const current = (await page.evaluate(() => window.desktopAPI.documents!.list()))
      .find(item => item.binding.kind === 'untitled' && item.model.kind === 'markdown'
        && item.model.source === source)!
    const before = await readSelectionDocument(page, current.documentId)
    expect(before.binding.kind).toBe('untitled')
    expect(before.dirty).toBe(true)
    expect(before.undoDepth).toBeGreaterThan(0)
    expect(existsSync(filename)).toBe(false)
    await region.getByRole('button', { name: '正文', exact: true }).click()
    await selectVisibleText(page, body(page), '先预测😀')
    const round = server.arm('s06-t05-untitled', 'markdown-range', replacement)
    await sendInline(page, '只改写所选正文，保留未选内容')
    await heldRound(round)
    const preview = body(page).locator('[data-edit-preview]')
    await expect(preview).toContainText('先讨论😀')
    expect((await readSelectionDocument(page, current.documentId)).model).toMatchObject({ source })
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, filename)
    await body(page).press('Control+s')
    await expect.poll(() => existsSync(filename) ? readFileSync(filename, 'utf8') : null).toBe(source)
    const savedDuringGeneration = await readSelectionDocument(page, current.documentId)
    expect(savedDuringGeneration).toMatchObject({ binding: { kind: 'file', path: filename }, dirty: false,
      revision: before.revision, model: { source } })
    await expect(preview).toContainText('先讨论😀')
    await finishRound(page, round)
    await expect(preview).toHaveCount(0)
    const committed = await readSelectionDocument(page, current.documentId)
    // A visual line break within a Markdown paragraph is serialized as a hard break.
    expect(committed).toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1,
      model: { source: source.replace('先预测😀', replacement.replace('\n', '  \n')) } })
    await region.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, current.documentId)).model).toMatchObject({ source })
    // Undo restored the exact manuscript already written during generation.
    await expect.poll(async () => (await readSelectionDocument(page, current.documentId)).dirty).toBe(false)
    await region.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => readFileSync(filename, 'utf8')).toBe(source)
    await expect.poll(async () => (await readSelectionDocument(page, current.documentId)).dirty).toBe(false)
    await page.locator('.workspace-document-tabs').getByRole('button', { name: '关闭 暂存正文.md', exact: true }).click()
    const reopened = await openSelectionFile(page, fixture.workspace, '暂存正文.md')
    expect(reopened.model).toMatchObject({ source })
    expect(round.error).toBeUndefined()
    expect(errors).toEqual([])
    const evidence = join(fixture.directory, 's06-t05-untitled.json')
    writeFileSync(evidence, JSON.stringify({ before: { revision: before.revision, undoDepth: before.undoDepth,
      binding: before.binding }, savedDuringGeneration: { revision: savedDuringGeneration.revision,
      dirty: savedDuringGeneration.dirty, binding: savedDuringGeneration.binding },
    committed: { revision: committed.revision, undoDepth: committed.undoDepth }, reopened: { source: reopened.model,
      dirty: reopened.dirty }, requests: server.requests.length, errors }, null, 2))
    await info.attach('S06-T05 untitled Markdown save and Undo', { path: evidence, contentType: 'application/json' })
  } finally { await closeSelectionApp(app); await server.close() }
})
