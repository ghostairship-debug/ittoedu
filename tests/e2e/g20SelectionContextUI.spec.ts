import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeSelectionApp, finishRound, heldRound, launchSelectionApp, markdownSource, openSelectionCard, openSelectionFile, openSelectionModelSettings, readSelectionDocument, selectionFixtures, selectionServer, selectVisibleText, setupSelectionUI } from './helpers/g20SelectionHarness'

const body = (page: Page) => page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })
const selection = '先预测😀'
const assistant = (page: Page) => page.getByRole('region', { name: '创作助手', exact: true })
const inlineCard = (page: Page, text = selection) => page.getByRole('dialog', { name: `AI 修改：“${text}”`, exact: true })
const draftButton = (page: Page) => page.getByRole('button', { name: `恢复 AI 草稿：“${selection}”`, exact: true })
const draftInput = (page: Page) => inlineCard(page).getByRole('textbox', { name: 'AI 修改要求' })

async function selectForCard(page: Page, text = selection) {
  await selectVisibleText(page, body(page), text)
  await openSelectionCard(page)
  await expect(inlineCard(page, text)).toBeVisible()
  await inlineCard(page, text).getByRole('checkbox', { name: '仅修改此选区' }).check()
}

async function foldDraft(page: Page, instruction: string) {
  // Leaving the original text folds an unsent draft. Explicit close ends the card.
  await body(page).getByRole('heading', { name: '选区检查' }).click()
  await expect(inlineCard(page)).toBeHidden()
  await expect(draftButton(page)).toContainText(instruction)
}

async function restoreDraft(page: Page, instruction: string) {
  await draftButton(page).press('Enter')
  await expect(draftInput(page)).toHaveValue(instruction)
  await expect(inlineCard(page).getByRole('checkbox', { name: '仅修改此选区' })).toBeChecked()
}

async function overlayWithinEditor(page: Page, overlay: Locator) {
  await expect(overlay).toBeVisible()
  await expect.poll(async () => {
    const bounds = await body(page).evaluate(element => element.closest('.shared-document-editor')!.getBoundingClientRect().toJSON())
    const box = await overlay.boundingBox()
    const chat = await assistant(page).boundingBox()
    return Boolean(box && box.width > 0 && box.height > 0
      && box.x >= bounds.left - 1 && box.x + box.width <= bounds.right + 1
      && box.y >= bounds.top - 1 && box.y + box.height <= bounds.bottom + 1
      && (!chat || box.y + box.height <= chat.y + 1 || box.x + box.width <= chat.x + 1))
  }).toBe(true)
}

async function accessibleDraft(page: Page) {
  await expect(draftButton(page)).toBeInViewport({ ratio: 1 })
  for (const name of ['配置', '发送']) {
    const control = assistant(page).getByRole('button', { name, exact: true })
    await expect(control).toBeVisible()
    await expect.poll(() => control.evaluate(button => {
      const rect = button.getBoundingClientRect()
      const node = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return button.contains(node) ? 'reachable' : node?.closest('[aria-label]')?.getAttribute('aria-label')
    }), { message: `A retained draft must leave the assistant’s ${name} button reachable` }).toBe('reachable')
  }
}

async function referenceCurrentSelection(page: Page) {
  await assistant(page).getByRole('button', { name: '添加', exact: true }).click()
  await page.getByRole('menu', { name: '添加内容' }).getByRole('menuitem', { name: '引用当前选区', exact: true }).click()
  await assistant(page).getByRole('button', { name: /^查看引用与附件/ }).click()
  const panel = page.getByRole('dialog', { name: '引用与附件' })
  const references = panel.getByLabel('本条消息的引用', { exact: true })
  await expect(references).toContainText('selection.md')
  await expect(references).toContainText('所选文字')
  await panel.getByRole('button', { name: '关闭引用与附件' }).click()
}
// Owner 2026-09-24: sending never shows a service notice.
async function expectNoServiceNotice(page: Page) {
  await expect(page.getByRole('dialog', { name: '发送前的服务与范围说明' })).toHaveCount(0)
}
test('retained and expanded Markdown targets stay inside the editor when the assistant is open or the window narrows', async () => {
  test.setTimeout(120_000)
  const fixture = selectionFixtures(), server = await selectionServer(), app = await launchSelectionApp(fixture.directory)
  const page = await app.firstWindow()
  writeFileSync(join(fixture.workspace, 'other.md'), markdownSource)
  try {
    await setupSelectionUI(app, page, server.endpoint, fixture.workspace)
    await openSelectionFile(page, fixture.workspace, 'selection.md')
    await expect(assistant(page)).toBeVisible()
    await selectForCard(page)
    await overlayWithinEditor(page, inlineCard(page))
    const instruction = '保留这次选区，先不发送'
    await draftInput(page).fill(instruction)
    await foldDraft(page, instruction)
    await accessibleDraft(page)
    await page.setViewportSize({ width: 900, height: 650 })
    await accessibleDraft(page)
    await page.getByRole('button', { name: '展开对话', exact: true }).click()
    const collapse = page.getByRole('button', { name: '收起对话', exact: true })
    await expect(collapse).toBeVisible()
    await expect.poll(async () => {
      const draft = await draftButton(page).boundingBox()
      const grip = await collapse.boundingBox()
      return Boolean(draft && grip && draft.y >= 0 && draft.y + draft.height <= grip.y)
    }).toBe(true)
    await collapse.click()
    await restoreDraft(page, instruction)
    await overlayWithinEditor(page, inlineCard(page))
    await inlineCard(page).getByRole('button', { name: '关闭 AI 卡', exact: true }).click()
    await openSelectionFile(page, fixture.workspace, 'other.md')
    await selectForCard(page)
    await overlayWithinEditor(page, inlineCard(page))
    await expect(draftInput(page)).toBeEmpty()
    expect(server.requests).toHaveLength(0)
  } finally { await closeSelectionApp(app); await server.close() }
})

// M04-T01/T02/T03 for Markdown. Also checks one real undo/redo/save/reopen loop.
test('M04-T01/T02/T03 Markdown inline selection stays frozen through focus and another manual selection', async ({}, info) => {
  test.setTimeout(150_000)
  const fixture = selectionFixtures(), server = await selectionServer(), app = await launchSelectionApp(fixture.directory)
  writeFileSync(join(fixture.workspace, 'another.md'), '# B\n\n乙段：保持原样。')
  const page = await app.firstWindow(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await setupSelectionUI(app, page, server.endpoint, fixture.workspace)
    const md = await openSelectionFile(page, fixture.workspace, 'selection.md')
    const region = page.getByRole('region', { name: '教学文档 selection.md', exact: true })
    // Valid Markdown opens in body mode; no internal editor/controller injection.
    await expect(body(page)).toBeVisible()
    await selectForCard(page)
    const instruction = '只将选中的先预测改为先猜想😀'
    await draftInput(page).fill(instruction)
    await page.getByLabel('给果铃AI发消息', { exact: true }).click()
    await openSelectionModelSettings(page)
    await page.getByRole('button', { name: '关闭模型连接设置', exact: true }).click()
    await expect(draftInput(page)).toHaveValue(instruction)
    // Only cancel the OS chooser, keeping real attachment-button focus and navigation.
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
    await assistant(page).getByRole('button', { name: '添加', exact: true }).click()
    await page.getByRole('menuitem', { name: '添加附件（图片或文档）', exact: true }).click()
    await expect(draftInput(page)).toHaveValue(instruction)
    await foldDraft(page, instruction)
    await restoreDraft(page, instruction)
    const round = server.arm('markdown-selection', 'markdown-range', '先猜想😀')
    await inlineCard(page).getByRole('button', { name: '发送', exact: true }).click()
    await expectNoServiceNotice(page)
    await heldRound(round); expect(round.readText).toBe('先预测😀')
    expect(round.defaultTarget).toBeTruthy()
    expect((await readSelectionDocument(page, md.documentId)).model).toEqual(md.model)
    const otherDocument = await openSelectionFile(page, fixture.workspace, 'another.md')
    await selectForCard(page, '保持原样')
    const bBeforeACommit = await readSelectionDocument(page, otherDocument.documentId)
    expect(bBeforeACommit.model).toEqual(otherDocument.model)
    await page.screenshot({ path: join(fixture.directory, 'md-held-new-selection.png') })
    // The original card is outside the active tab. Verify its receipt before switching back.
    round.release()
    await expect.poll(() => round.error ?? round.returned).toMatchObject({
      kind: 'document-operation', result: { status: 'applied', documentId: md.documentId },
    })
    const expectedSource = markdownSource.replace('先预测😀', '先猜想😀')
    await expect.poll(async () => (await readSelectionDocument(page, md.documentId)).model).toMatchObject({ source: expectedSource })
    const changed = await readSelectionDocument(page, md.documentId)
    await expect(inlineCard(page, '保持原样')).toBeVisible()
    await inlineCard(page, '保持原样').getByRole('button', { name: '关闭 AI 卡' }).click()
    const bAfterACommit = await readSelectionDocument(page, otherDocument.documentId)
    expect(bAfterACommit.model).toEqual(otherDocument.model)
    await openSelectionFile(page, fixture.workspace, 'selection.md')
    await expect(inlineCard(page)).toContainText(`${round.id} 已返回正式结果。`)
    await inlineCard(page).getByRole('button', { name: '关闭 AI 卡' }).click()
    expect(changed.undoDepth).toBe(md.undoDepth + 1)
    await region.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, md.documentId)).model).toMatchObject({ source: markdownSource })
    await region.getByRole('button', { name: '重做', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, md.documentId)).model).toMatchObject({ source: expectedSource })
    await region.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => readFileSync(join(fixture.workspace, 'selection.md'), 'utf8')).toBe(expectedSource)
    await page.locator('.workspace-document-tabs').getByRole('button', { name: '关闭 selection.md', exact: true }).click()
    await expect(region).toHaveCount(0)
    const reopened = await openSelectionFile(page, fixture.workspace, 'selection.md')
    expect(reopened.model).toMatchObject({ source: expectedSource })

    expect(errors).toEqual([])
    writeFileSync(join(fixture.directory, 'body-evidence.json'), JSON.stringify({ coverage: ['M04-T01 Markdown', 'M04-T02 input/model/attachment focus', 'M04-T03 A frozen while B document selection persists'], rounds: server.rounds, changed, bBeforeACommit, bAfterACommit, reopened, errors }, null, 2))
    await info.attach('Markdown concurrent selection', { path: join(fixture.directory, 'md-held-new-selection.png'), contentType: 'image/png' })
  } catch (error) {
    await page.screenshot({ path: join(fixture.directory, 'failure.png') }).catch(() => {})
    writeFileSync(join(fixture.directory, 'failure.json'), JSON.stringify({ rounds: server.rounds, requests: server.requests, errors }, null, 2)); throw error
  } finally { await closeSelectionApp(app); await server.close() }
})

test('M04-T05 inline body and main chat send the same selected Markdown target through one task and History path', async () => {
  test.setTimeout(150_000)
  const fixture = selectionFixtures(), server = await selectionServer(), app = await launchSelectionApp(fixture.directory)
  const page = await app.firstWindow(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await setupSelectionUI(app, page, server.endpoint, fixture.workspace)
    const before = await openSelectionFile(page, fixture.workspace, 'selection.md')
    const region = page.getByRole('region', { name: '教学文档 selection.md', exact: true }), editor = body(page)
    const instruction = '只把选中的先预测改为先猜想😀', replacement = '先猜想😀'
    const expected = markdownSource.replace('先预测😀', replacement)
    await selectVisibleText(page, editor, '先预测😀')
    await referenceCurrentSelection(page)
    await page.getByLabel('给果铃AI发消息', { exact: true }).fill(instruction)
    // Under the default level the main-chat reference may also write the whole document; the selection stays the target.
    const chatRound = server.arm('main-chat-selection', 'markdown-range', replacement, { documentWritable: true })
    await page.getByRole('region', { name: '创作助手', exact: true }).getByRole('button', { name: '发送', exact: true }).click()
    await expectNoServiceNotice(page)
    await heldRound(chatRound); expect(chatRound.readText).toBe('先预测😀')
    await finishRound(page, chatRound)
    const chatResult = await readSelectionDocument(page, before.documentId)
    expect(chatResult.model).toMatchObject({ source: expected }); expect(chatResult.undoDepth).toBe(before.undoDepth + 1)
    await region.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source: markdownSource })

    await selectForCard(page)
    await draftInput(page).fill(instruction)
    const inlineRound = server.arm('inline-body-selection', 'markdown-range', replacement)
    await inlineCard(page).getByRole('button', { name: '发送', exact: true }).click()
    await heldRound(inlineRound); expect(inlineRound.readText).toBe(chatRound.readText)
    await finishRound(page, inlineRound)
    const inlineResult = await readSelectionDocument(page, before.documentId)
    expect(inlineResult.model).toEqual(chatResult.model)
    expect(inlineResult.undoDepth).toBe(chatResult.undoDepth)
    expect(inlineRound.defaultTarget).toBeTruthy()
    expect(chatRound.references?.[0].selection.map(item => item.kind)).toEqual(['markdown-range'])
    expect(chatRound.references?.[0].writable.map(item => item.kind)).toEqual(['document', 'markdown-range'])
    expect(chatRound.references?.[0].documentId).toBe(before.documentId)
    for (const round of [chatRound, inlineRound]) {
      expect(round.returned).toMatchObject({ result: { documentId: before.documentId } })
    }
    await inlineCard(page).getByRole('button', { name: '关闭 AI 卡' }).click()
    await region.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source: markdownSource })
    await region.getByRole('button', { name: '重做', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source: expected })
    expect(errors).toEqual([])
    writeFileSync(join(fixture.directory, 'two-entries-evidence.json'), JSON.stringify({ coverage: 'M04-T05', rounds: server.rounds, before, chatResult, inlineResult, errors }, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(fixture.directory, 'two-entries-failure.png') }).catch(() => {})
    writeFileSync(join(fixture.directory, 'two-entries-failure.json'), JSON.stringify({ rounds: server.rounds, requests: server.requests, errors }, null, 2)); throw error
  } finally { await closeSelectionApp(app); await server.close() }
})
