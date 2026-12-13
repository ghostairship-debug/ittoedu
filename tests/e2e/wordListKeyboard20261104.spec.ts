import { test, expect } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test('Word list keyboard preserves table Tab, changes levels, continues committed Chinese and exits an empty item through shared History', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/word-list-keyboard-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '列表键盘与连续中文输入.docx', file = join(workspace, name)
  const baseline = resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx')
  copyFileSync(baseline, file)
  const original = readFileSync(file), originalParts = unzipSync(original), errors: string[] = []
  const facts: Record<string, unknown> = { directory, file, baseline, status: 'running', phase: 'open',
    expected: { listParagraph: { inspectionIndex: 4, nativeParagraphIndex: 5, text: 'Table below. 中文已提交', list: 'decimal', listLevel: 1 },
      ordinaryParagraph: { inspectionIndex: 5, nativeParagraphIndex: 6, text: '普通中文正文', list: 'none' },
      paragraphCountDelta: 1, originalTablePreserved: true, originalProtectedParagraphsPreserved: [0, 1, 2, 3],
      inputEvidence: 'Playwright insertText commits Chinese text before a real Enter key; this is not native IME acceptance.', nativeImeClaimed: false } }
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const current = async () => page.evaluate(async path => {
    const state = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!state || state.inspection.format !== 'docx') throw new Error('Expected Word snapshot')
    return { binding: state.binding, inspection: state.inspection, history: state.history, bytes: Array.from(state.bytes) }
  }, file)
  type Snapshot = Awaited<ReturnType<typeof current>>
  const idle = async () => expect(page.locator('.office-word-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  const committed = async (before: Snapshot) => {
    await expect.poll(async () => (await current()).history.undoDepth).toBe(before.history.undoDepth + 1)
    await idle(); const next = await current(); expect(next.history.undoDepth).toBe(before.history.undoDepth + 1); return next
  }
  const selectionParagraph = () => page.evaluate(() => {
    const anchor = window.getSelection()?.anchorNode
    const element = anchor?.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor?.parentElement
    return element?.closest('[data-paragraph-index]')?.getAttribute('data-paragraph-index') ?? null
  })
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true })
    const fifth = editor.getByRole('textbox', { name: '第 5 段', exact: true })
    await expect(fifth).toHaveText('Table below.', { timeout: 45000 })
    const before = await current(), undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true })
    const list = editor.getByLabel('段落列表', { exact: true }), level = editor.getByLabel('列表级别', { exact: true })

    facts.phase = 'table-list-tab-navigation'
    const table = editor.getByRole('table', { name: '表格 1', exact: true }), firstCell = table.locator('td').nth(0).getByRole('textbox'), secondCell = table.locator('td').nth(1).getByRole('textbox')
    await firstCell.click(); await page.keyboard.press('Home')
    await editor.getByRole('tab', { name: '段落', exact: true }).click()
    await list.selectOption('bullet')
    await expect(firstCell).toHaveClass(/office-word-list-bullet/); const cellList = await committed(before)
    const firstIndex = await firstCell.getAttribute('data-paragraph-index'), secondIndex = await secondCell.getAttribute('data-paragraph-index')
    await firstCell.click(); await page.keyboard.press('Tab'); await expect.poll(selectionParagraph).toBe(secondIndex)
    await page.keyboard.press('Shift+Tab'); await expect.poll(selectionParagraph).toBe(firstIndex)
    const navigated = await current(); expect(navigated.bytes).toEqual(cellList.bytes); expect(navigated.history).toEqual(cellList.history)
    await undo.click(); await expect(firstCell).not.toHaveClass(/office-word-list-bullet/); await expect(redo).toBeEnabled(); await idle()
    expect((await current()).bytes).toEqual(before.bytes)
    facts.tableTab = { forwardInspectionIndex: Number(secondIndex), backwardInspectionIndex: Number(firstIndex), noWrite: true }

    facts.phase = 'protected-list-refusal'
    const protectedParagraph = editor.getByRole('textbox', { name: '第 1 段', exact: true })
    expect(before.inspection.paragraphs[0].structureEditable).toBe(false)
    await protectedParagraph.click(); await page.keyboard.press('Home'); await list.selectOption('decimal')
    await expect(protectedParagraph).toHaveClass(/office-word-list-decimal/); const protectedList = await committed(before)
    await protectedParagraph.click(); await page.keyboard.press('Home'); await page.keyboard.press('Tab')
    await expect(editor.getByRole('alert')).toContainText('受保护对象')
    await page.keyboard.press('Enter'); await expect(editor.getByRole('alert')).toContainText('受保护对象')
    const refused = await current(); expect(refused.bytes).toEqual(protectedList.bytes); expect(refused.history).toEqual(protectedList.history)
    await undo.click(); await expect(protectedParagraph).not.toHaveClass(/office-word-list-decimal/); await expect(redo).toBeEnabled(); await idle()
    expect((await current()).bytes).toEqual(before.bytes); expect(readFileSync(file)).toEqual(original)
    facts.protectedRefusal = { workingBytesUnchanged: true, historyUnchanged: true, originalRestoredBySharedUndo: true }

    facts.phase = 'current-item-level-keys'
    await fifth.click(); await page.keyboard.press('End'); await list.selectOption('decimal')
    await expect(fifth).toHaveClass(/office-word-list-decimal/); let state = await committed(before)
    const applied = state
    await fifth.click(); await page.keyboard.press('End'); await page.keyboard.press('Tab')
    await expect(level).toHaveValue('1'); state = await committed(state)
    expect(state.inspection.paragraphs[4].style).toMatchObject({ list: 'decimal', listLevel: 1 })
    await page.keyboard.press('Shift+Tab'); await expect(level).toHaveValue('0'); state = await committed(state)
    expect(state.inspection.paragraphs[4].text).toBe('Table below.')
    await page.keyboard.press('Tab'); await expect(level).toHaveValue('1'); state = await committed(state)
    const nested = state

    facts.phase = 'committed-Chinese-enter-continuation'
    // insertText supplies committed browser text; it does not simulate or claim
    // a native Chinese IME candidate window or composition confirmation.
    await page.keyboard.insertText(' 中文已提交'); await expect(fifth).toHaveText('Table below. 中文已提交')
    await page.keyboard.press('Enter')
    const sixth = editor.getByRole('textbox', { name: '第 6 段', exact: true })
    await expect(sixth).toHaveText(''); await expect(sixth).toHaveClass(/office-word-list-decimal/); await expect.poll(selectionParagraph).toBe('5')
    const continued = await committed(nested)
    expect(continued.inspection.paragraphs).toHaveLength(before.inspection.paragraphs.length + 1)
    expect(continued.inspection.paragraphs.slice(4, 6).map(paragraph => ({ text: paragraph.text, list: paragraph.style?.list, level: paragraph.style?.listLevel }))).toEqual([
      { text: 'Table below. 中文已提交', list: 'decimal', level: 1 }, { text: '', list: 'decimal', level: 1 },
    ])
    await page.keyboard.press('Enter'); await expect(sixth).not.toHaveClass(/office-word-list-decimal/); await expect(list).toHaveValue('none')
    const exited = await committed(continued)
    expect(exited.inspection.paragraphs).toHaveLength(continued.inspection.paragraphs.length)
    expect(exited.inspection.paragraphs[5]).toMatchObject({ text: '', style: { list: 'none' } })

    facts.phase = 'shared-keyboard-undo-redo'
    await page.keyboard.press('Control+z'); await expect(sixth).toHaveClass(/office-word-list-decimal/); await expect(redo).toBeEnabled(); await expect(level).toHaveValue('1'); await idle()
    const undone = await current(); expect(undone.bytes).toEqual(continued.bytes); expect(undone.history.undoDepth).toBe(continued.history.undoDepth)
    await page.keyboard.press('Control+y'); await expect(sixth).not.toHaveClass(/office-word-list-decimal/); await expect(redo).toBeDisabled(); await expect(list).toHaveValue('none'); await idle()
    const redone = await current(); expect(redone.bytes).toEqual(exited.bytes); expect(redone.history.undoDepth).toBe(exited.history.undoDepth)
    expect(readFileSync(file)).toEqual(original)
    facts.history = { original: before.history, applied: applied.history, nested: nested.history, continued: continued.history, exited: exited.history, undone: undone.history, redone: redone.history }

    facts.phase = 'save-and-original-preservation'
    await page.keyboard.insertText('普通中文正文'); await expect(sixth).toHaveText('普通中文正文'); await page.keyboard.press('Control+s')
    await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const savedBytes = readFileSync(file), saved = inspectOfficeContent(savedBytes, 'docx'), savedParts = unzipSync(savedBytes)
    expect(saved.format).toBe('docx'); if (saved.format !== 'docx') throw new Error('Expected saved Word')
    expect(saved.paragraphs[4]).toMatchObject({ text: 'Table below. 中文已提交', style: { list: 'decimal', listLevel: 1 } })
    expect(saved.paragraphs[5]).toMatchObject({ text: '普通中文正文', style: { list: 'none' } })
    const mutable = new Set(['word/document.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml'])
    for (const part of Object.keys(originalParts)) if (!mutable.has(part)) expect(savedParts[part], part).toEqual(originalParts[part])
    expect(Object.keys(savedParts).filter(part => !originalParts[part] && part !== 'word/numbering.xml')).toEqual([])
    const oldPackage = new OfficePackage(original), newPackage = new OfficePackage(savedBytes), serializer = new XMLSerializer()
    const elements = (node: Element) => Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1)
    for (const part of ['word/numbering.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml']) if (originalParts[part]) {
      const retained = elements(newPackage.xml(part).documentElement).map(node => serializer.serializeToString(node))
      for (const node of elements(oldPackage.xml(part).documentElement)) {
        const serialized = serializer.serializeToString(node), index = retained.indexOf(serialized)
        expect(index, `Original ${part} child retained`).toBeGreaterThanOrEqual(0); retained.splice(index, 1)
      }
    }
    const body = (pkg: OfficePackage) => children(pkg.xml(pkg.main()).documentElement, NS.word, 'body')[0]
    const oldBody = Array.from(body(oldPackage).childNodes), newBody = Array.from(body(newPackage).childNodes)
    // Inspection indices omit body-level markers (this original has a standalone
    // bookmarkEnd). Locate the original paragraph, then preserve every other node.
    const targets = oldBody.filter((node): node is Element => node.nodeType === 1
      && (node as Element).namespaceURI === NS.word && (node as Element).localName === 'p' && node.textContent === before.inspection.paragraphs[4].text)
    expect(targets).toHaveLength(1)
    const originalParagraph = targets[0], targetIndex = oldBody.indexOf(originalParagraph)
    expect(originalParagraph.textContent).toBe('Table below.')
    const word2010 = 'http://schemas.microsoft.com/office/word/2010/wordml'
    const originalParagraphId = originalParagraph.getAttributeNS(word2010, 'paraId')
    expect(originalParagraphId).toBeTruthy()
    expect(newBody).toHaveLength(oldBody.length + 1)
    const updatedParagraph = newBody[targetIndex] as Element, insertedParagraph = newBody[targetIndex + 1] as Element
    for (const paragraph of [updatedParagraph, insertedParagraph]) {
      expect(paragraph.nodeType).toBe(1); expect(paragraph.namespaceURI).toBe(NS.word); expect(paragraph.localName).toBe('p')
    }
    expect(updatedParagraph.getAttributeNS(word2010, 'paraId')).toBe(originalParagraphId)
    expect(updatedParagraph.textContent).toBe('Table below. 中文已提交')
    expect(insertedParagraph.textContent).toBe('普通中文正文')
    oldBody.forEach((node, index) => {
      if (node !== originalParagraph) expect(serializer.serializeToString(newBody[index > targetIndex ? index + 1 : index]),
        `Original body child ${index} (${node.nodeName}) retained`).toBe(serializer.serializeToString(node))
    })
    const attributes = (node: Element) => Array.from(node.attributes).map(attribute => [attribute.namespaceURI ?? '', attribute.localName ?? attribute.name, attribute.value])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    expect(attributes(updatedParagraph)).toEqual(attributes(originalParagraph))
    const properties = (paragraph: Element) => children(paragraph, NS.word, 'pPr').flatMap(pPr => elements(pPr).filter(node => node.namespaceURI !== NS.word || node.localName !== 'numPr').map(node => serializer.serializeToString(node)))
    expect(properties(updatedParagraph)).toEqual(properties(originalParagraph))
    expect(properties(insertedParagraph)).toEqual(properties(originalParagraph))
    facts.originalBodyPreservation = { targetInspectionIndex: 4, targetBodyChildIndex: targetIndex, originalParagraphId,
      insertedBodyChildIndex: targetIndex + 1, unchangedBodyChildren: oldBody.length - 1, includesNonElementNodes: true }
    facts.savedInspection = saved; facts.savedHistory = (await current()).history; facts.originalPartsPreserved = Object.keys(originalParts).filter(part => !mutable.has(part))
    await page.screenshot({ path: join(directory, 'list-keyboard-saved.png'), fullPage: true })

    facts.phase = 'cold-open'
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    page.on('pageerror', error => errors.push(error.message)); await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true })
    await expect(editor.getByRole('textbox', { name: '第 6 段', exact: true })).toHaveText('普通中文正文', { timeout: 45000 })
    expect((await current()).inspection).toEqual(saved); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
