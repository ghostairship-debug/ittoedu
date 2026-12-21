import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeSelectionApp, createSelectionDocument, openSelectionCard, finishRound, heldRound, launchSelectionApp, openSelectionFile, readSelectionDocument, selectionFixtures, selectionServer, selectVisibleText, setupSelectionUI } from './helpers/g20SelectionHarness'

const source = '# 标题\r\n\r\n> 引用中文\r\n> 下一行\r\n\r\n后文 https://e.com\r\n'
const body = (page: Page) => page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })

/** Exercise the real card and hold the last tool argument until the exact selected text has been read. */
async function replaceSelection(page: Page, server: Awaited<ReturnType<typeof selectionServer>>,
  documentId: string, id: string, selected: string, replacement: string, instruction: string) {
  const before = await readSelectionDocument(page, documentId)
  const card = await openSelectionCard(page)
  await card.getByRole('checkbox', { name: '仅修改此选区' }).check()
  await card.getByLabel('AI 修改要求', { exact: true }).fill(instruction)
  const round = server.arm(id, 'text-selection', replacement)
  await card.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '发送前的服务与范围说明' })).toHaveCount(0)
  await heldRound(round)
  expect(round.defaultTarget).toBeTruthy()
  expect(round.readText).toBe(selected)
  expect((await readSelectionDocument(page, documentId)).model).toEqual(before.model)
  await finishRound(page, round)
  expect(round.returned).toMatchObject({ result: { documentId } })
  await expect(card.getByText('已应用修改', { exact: true })).toBeVisible()
  await card.getByRole('button', { name: '关闭 AI 卡' }).click()
  expect((await readSelectionDocument(page, documentId)).undoDepth).toBe(before.undoDepth + 1)
  return round
}

/** Read DOM text geometry, then make one real mouse selection across visible text. */
async function selectAcrossVisibleText(page: Page, editor: Locator, firstText: string, lastText: string) {
  await editor.scrollIntoViewIfNeeded()
  const points = await editor.evaluate((root, { firstText, lastText }) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes: Node[] = []
    let current: Node | null
    while ((current = walker.nextNode())) nodes.push(current)
    const find = (value: string) => {
      for (const node of nodes) {
        const at = (node.textContent ?? '').indexOf(value)
        if (at >= 0) return { node, at }
      }
      throw new Error(`Cannot find visible quote text: ${value}`)
    }
    const first = find(firstText), second = find(lastText)
    const start = document.createRange(), end = document.createRange()
    start.setStart(first.node, first.at); start.setEnd(first.node, first.at + 1)
    end.setStart(second.node, second.at + lastText.length - 1); end.setEnd(second.node, second.at + lastText.length)
    const a = start.getBoundingClientRect(), b = end.getBoundingClientRect()
    if (!a.width || !b.width) throw new Error('Text has no visible mouse target')
    return { ax: a.left + 0.1, ay: a.top + a.height / 2, bx: b.right - 0.1, by: b.top + b.height / 2 }
  }, { firstText, lastText })
  await page.mouse.move(points.ax, points.ay); await page.mouse.down()
  await page.mouse.move(points.bx, points.by, { steps: 14 }); await page.mouse.up()
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain(firstText)
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain(lastText)
}

test('M05-T02 real Markdown body selection changes CRLF quote and bare URL without altering their surrounding source', async () => {
  test.setTimeout(150_000)
  const fixture = selectionFixtures(), filename = join(fixture.workspace, 'complex.md')
  writeFileSync(filename, source)
  const server = await selectionServer(), app = await launchSelectionApp(fixture.directory)
  const page = await app.firstWindow(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await setupSelectionUI(app, page, server.endpoint, fixture.workspace)
    const before = await openSelectionFile(page, fixture.workspace, 'complex.md')
    const editor = body(page)
    await expect(editor).toBeVisible()
    await selectAcrossVisibleText(page, editor, '引用中文', '下一行')
    // The visible lines are two source fragments submitted as one atomic text selection.
    const quoteRound = await replaceSelection(page, server, before.documentId, 'markdown-quote-lines',
      '引用中文\n下一行', '观察结果\n说明理由', '把两行引文分别改成观察结果和说明理由')
    const afterQuote = '# 标题\r\n\r\n> 观察结果\r\n> 说明理由\r\n\r\n后文 https://e.com\r\n'
    await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source: afterQuote })
    const region = page.getByRole('region', { name: '教学文档 complex.md', exact: true })
    await region.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source })
    await region.getByRole('button', { name: '重做', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source: afterQuote })
    await region.getByRole('button', { name: '源码', exact: true }).click()
    const sourceView = region.getByRole('textbox', { name: '正文源文编辑', exact: true })
    await expect(sourceView).toContainText('> 观察结果')
    await expect(sourceView).toContainText('> 说明理由')
    await expect(sourceView).toContainText('后文 https://e.com')
    await region.getByRole('button', { name: '正文', exact: true }).click()

    await selectVisibleText(page, body(page), 'https://e.com')
    const urlRound = await replaceSelection(page, server, before.documentId, 'markdown-bare-url',
      'https://e.com', 'https://sample.org', '只把选中的网址改成 https://sample.org')
    const afterUrl = afterQuote.replace('https://e.com', 'https://sample.org')
    await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source: afterUrl })
    await region.getByRole('button', { name: '源码', exact: true }).click()
    await expect(sourceView).toContainText('> 观察结果')
    await expect(sourceView).toContainText('> 说明理由')
    await expect(sourceView).toContainText('后文 https://sample.org')
    expect((await readSelectionDocument(page, before.documentId)).undoDepth).toBe(before.undoDepth + 2)
    await region.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => readFileSync(filename, 'utf8')).toBe(afterUrl)
    await page.screenshot({ path: join(fixture.directory, 'complex-source-after.png') })
    expect(errors).toEqual([])
    writeFileSync(join(fixture.directory, 'm05-complex-evidence.json'), JSON.stringify({ coverage: 'M05-T02 CRLF quote and bare URL real UI subset', before, quoteRound, urlRound, afterUrl, errors }, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(fixture.directory, 'm05-complex-failure.png') }).catch(() => {})
    writeFileSync(join(fixture.directory, 'm05-complex-failure.json'), JSON.stringify({ rounds: server.rounds, requests: server.requests, errors }, null, 2)); throw error
  } finally { await closeSelectionApp(app); await server.close() }
})

test('M05-T03 an untitled Markdown body accepts typed text and immediate local AI edit without first saving', async () => {
  test.setTimeout(120_000)
  const fixture = selectionFixtures(), server = await selectionServer(), app = await launchSelectionApp(fixture.directory)
  const page = await app.firstWindow(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await setupSelectionUI(app, page, server.endpoint, fixture.workspace)
    await createSelectionDocument(page, 'markdown', '未保存改写')
    const region = page.getByRole('region', { name: '教学文档 未保存改写.md', exact: true })
    const editor = body(page)
    await expect(editor).toBeVisible()
    await editor.click(); await page.keyboard.type('先预测😀')
    await expect(editor).toContainText('先预测😀')
    const documentId = await page.evaluate(async () => (await window.desktopAPI.documents!.list())
      .find(item => item.binding.kind === 'untitled' && item.binding.suggestedName === '未保存改写.md')?.documentId)
    if (!documentId) throw new Error('Untitled Markdown was not created')
    await expect.poll(async () => {
      const snapshot = await readSelectionDocument(page, documentId)
      return snapshot.model.kind === 'markdown' ? snapshot.model.source.includes('先预测😀') : false
    }).toBe(true)
    const typed = await readSelectionDocument(page, documentId)
    if (typed.model.kind !== 'markdown') throw new Error('Untitled document is not Markdown')
    expect(typed.binding.kind).toBe('untitled')
    await selectVisibleText(page, editor, '先预测😀')
    const round = await replaceSelection(page, server, documentId, 'untitled-body-selection',
      '先预测😀', '先讨论😀', '仅把刚输入的选中文字改成先讨论😀')
    const expected = typed.model.source.replace('先预测😀', '先讨论😀')
    await expect.poll(async () => (await readSelectionDocument(page, documentId)).model).toMatchObject({ source: expected })
    const changed = await readSelectionDocument(page, documentId)
    expect(changed.binding.kind).toBe('untitled')
    expect(changed.dirty).toBe(true)
    expect(changed.undoDepth).toBe(typed.undoDepth + 1)
    await expect(editor).toContainText('先讨论😀')
    await expect(region.getByRole('status')).toContainText('未保存')
    await region.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, documentId)).model).toMatchObject({ source: typed.model.source })
    await region.getByRole('button', { name: '重做', exact: true }).click()
    await expect.poll(async () => (await readSelectionDocument(page, documentId)).model).toMatchObject({ source: expected })
    expect(errors).toEqual([])
    writeFileSync(join(fixture.directory, 'm05-untitled-evidence.json'), JSON.stringify({ coverage: 'M05-T03', typed, changed, round, errors }, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(fixture.directory, 'm05-untitled-failure.png') }).catch(() => {})
    writeFileSync(join(fixture.directory, 'm05-untitled-failure.json'), JSON.stringify({ rounds: server.rounds, requests: server.requests, errors }, null, 2)); throw error
  } finally { await closeSelectionApp(app); await server.close() }
})

test('M05-T02 mapped heading, visible spaces, list continuation, link, table and emoji retain source; an unmapped middle object refuses the edit', async () => {
  test.setTimeout(300_000)
  const fixture = selectionFixtures(), filename = join(fixture.workspace, 'full-contract.md')
  let expectedSource = '# 标题😀\r\n\r\n\r\n  可见空格  \r\n\r\n- 首行\r\n  续行 [链接](https://e.com)\r\n- 次项\r\n\r\n| 左列 | 右列 |\r\n| --- | --- |\r\n| 表格甲 | 表格乙 |\r\n\r\n前段\r\n\r\n---\r\n\r\n后段\r\n'
  writeFileSync(filename, expectedSource)
  const server = await selectionServer(), app = await launchSelectionApp(fixture.directory)
  const page = await app.firstWindow(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await setupSelectionUI(app, page, server.endpoint, fixture.workspace)
    const before = await openSelectionFile(page, fixture.workspace, 'full-contract.md')
    const editor = body(page)
    await expect(editor).toBeVisible()
    const edits: { id: string; selected: string; replacement: string; source: string }[] = []
    for (const [id, selected, replacement] of [
      ['heading-emoji', '标题😀', '新标题😀'],
      ['visible-spaces', '可见空格', '空格已核对'],
      ['list-continuation', '续行', '延续'],
      ['link-label', '链接', '说明'],
      ['table-cell', '表格乙', '表格丁'],
    ] as const) {
      await selectVisibleText(page, editor, selected)
      await replaceSelection(page, server, before.documentId, id, selected, replacement,
        `只把选中的 ${selected} 改成 ${replacement}`)
      expectedSource = expectedSource.replace(selected, replacement)
      await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source: expectedSource })
      edits.push({ id, selected, replacement, source: expectedSource })
    }
    const region = page.getByRole('region', { name: '教学文档 full-contract.md', exact: true })
    await region.getByRole('button', { name: '源码', exact: true }).click()
    const sourceView = region.getByRole('textbox', { name: '正文源文编辑', exact: true })
    await expect(sourceView).toContainText('新标题😀')
    await expect(sourceView).toContainText('  空格已核对  ')
    await expect(sourceView).toContainText('  延续 [说明](https://e.com)')
    await expect(sourceView).toContainText('| 表格甲 | 表格丁 |')
    await region.getByRole('button', { name: '正文', exact: true }).click()

    const priorRequests = server.requests.length
    await body(page).getByText('前段', { exact: true }).click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Control+Shift+End')
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain('前段')
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain('后段')
    await page.getByRole('toolbar', { name: '选中内容快捷工具' }).getByRole('button', { name: 'AI 修改', exact: true }).click()
    const invalidCard = page.getByRole('dialog', { name: 'AI 修改所选内容' })
    await expect(invalidCard.getByRole('status')).toContainText('暂时无法精确对应源文')
    await invalidCard.getByLabel('AI 修改要求', { exact: true }).fill('改写跨越分隔线的内容')
    await expect(invalidCard.getByRole('button', { name: '发送', exact: true })).toBeDisabled()
    expect(server.requests).toHaveLength(priorRequests)
    await expect.poll(async () => (await readSelectionDocument(page, before.documentId)).model).toMatchObject({ source: expectedSource })
    await region.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => readFileSync(filename, 'utf8')).toBe(expectedSource)
    expect(errors).toEqual([])
    writeFileSync(join(fixture.directory, 'm05-full-contract-evidence.json'), JSON.stringify({ coverage: 'M05-T02 remaining full-contract UI', before, edits, invalidSelection: { priorRequests, requestsAfter: server.requests.length }, expectedSource, errors }, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(fixture.directory, 'm05-full-contract-failure.png') }).catch(() => {})
    writeFileSync(join(fixture.directory, 'm05-full-contract-failure.json'), JSON.stringify({ rounds: server.rounds, requests: server.requests, expectedSource, errors }, null, 2)); throw error
  } finally { await closeSelectionApp(app); await server.close() }
})
