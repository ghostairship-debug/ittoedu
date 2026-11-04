import { test, expect } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, NS, OfficePackage, textOf } from '../../src/main/workbench/office/officePackage'
import { wordRichPasteHtml, wordRichPasteTexts, wordRichPasteUrl } from '../fixtures/wordRichPasteHtml'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test('Word richPaste uses the actual HTML clipboard for colors, links, paragraphs and lists through shared History and cold save', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/word-rich-paste-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = 'HTML富文本粘贴与原件保全.docx', file = join(workspace, name)
  const baseline = resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx')
  copyFileSync(baseline, file)
  const original = readFileSync(file), beforeParts = unzipSync(original), initial = inspectOfficeContent(original, 'docx')
  if (initial.format !== 'docx') throw new Error('Expected Word inspection')
  const candidates = initial.paragraphs.filter(paragraph => paragraph.text === 'Table below.')
  expect(candidates).toHaveLength(1)
  const target = candidates[0]; expect(target.structureEditable).toBe(true)
  const facts: Record<string, unknown> = { directory, file, baseline, status: 'running', phase: 'open', boundary: 'Actual Electron clipboard.write followed by keyboard Ctrl+V; no scripted PM edit or native IME claim. Continuous editing is selected independently of pagination acceptance.' }
  const errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const current = async () => page.evaluate(async path => {
    const state = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!state || state.inspection.format !== 'docx') throw new Error('Expected DOCX snapshot')
    return { inspection: state.inspection, history: state.history, bytes: Array.from(state.bytes) }
  }, file)
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true })
    let body = editor.locator('[data-word-kernel="prosemirror"]')
    const paragraph = () => body.locator('[data-paragraph-index="' + target.index + '"]')
    await expect(paragraph()).toHaveText(target.text, { timeout: 45000 })
    const pagination = editor.getByRole('checkbox', { name: '分页编辑', exact: true })
    if (await pagination.count()) await pagination.uncheck()
    const before = await current()
    await expect(editor.getByRole('switch', { name: '自动保存' })).not.toBeChecked()

    facts.phase = 'real-html-clipboard-paste'
    // Keep the original non-TRBL declarations. JSDOM's CSSOM issue is isolated
    // to the unit fixture; Chromium must retain left18/right6/before6/after12.
    await app.evaluate(({ clipboard }, value) => clipboard.write({ html: value.html, text: value.text }), { html: wordRichPasteHtml, text: wordRichPasteTexts.join('\n') })
    await paragraph().click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await page.keyboard.press('Control+V')
    for (const [offset, text] of wordRichPasteTexts.entries()) await expect(body.locator('[data-paragraph-index="' + (target.index + offset) + '"]')).toHaveText(text)
    await expect(body.locator('[data-paragraph-index="' + target.index + '"]')).toHaveCSS('text-align', 'center')
    const formatted = body.locator('[data-paragraph-index="' + (target.index + 1) + '"]')
    await expect(formatted).toHaveCSS('text-align', 'justify')
    await expect(formatted.getByText('高亮', { exact: true })).toHaveCSS('background-color', 'rgb(255, 255, 0)')
    await expect(formatted.locator('[data-hyperlink]')).toHaveCount(1)
    await expect(formatted.locator('[data-hyperlink]')).toHaveAttribute('data-hyperlink', wordRichPasteUrl)
    await expect.poll(async () => (await current()).history.undoDepth).toBe(before.history.undoDepth + 1)
    await expect(editor).toHaveAttribute('aria-busy', 'false')
    const pasted = await current(), inserted = pasted.inspection.paragraphs.slice(target.index, target.index + wordRichPasteTexts.length)
    expect(inserted.map(paragraph => paragraph.text)).toEqual(wordRichPasteTexts)
    expect(inserted[0].style).toMatchObject({ heading: 'Heading2', alignment: 'center' })
    expect(inserted[0].runs?.find(run => run.text)?.style).toMatchObject({ bold: true, fontFamily: '宋体', fontSize: 16, color: '147D91' })
    expect(inserted[1].style).toMatchObject({ alignment: 'both', indentLeft: 18, indentRight: 6, firstLineIndent: 12, spaceBefore: 6, spaceAfter: 12, lineSpacing: 1.5 })
    expect(inserted[1].runs?.filter(run => run.hyperlink).map(run => [run.text, run.hyperlink])).toEqual([['年度链接', wordRichPasteUrl]])
    expect(inserted.slice(2, 5).map(paragraph => [paragraph.style?.list, paragraph.style?.listLevel])).toEqual([['decimal', 0], ['bullet', 1], ['decimal', 0]])
    expect(inserted.slice(2).map(paragraph => paragraph.style?.alignment)).toEqual(['left', 'left', 'left', 'left'])
    expect(readFileSync(file)).toEqual(original)

    facts.phase = 'shared-undo-redo-and-save'
    const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true })
    await undo.click(); await expect(paragraph()).toHaveText(target.text); await expect(redo).toBeEnabled()
    await expect.poll(async () => (await current()).history.undoDepth).toBe(before.history.undoDepth)
    expect((await current()).bytes).toEqual(before.bytes)
    await redo.click(); await expect(paragraph()).toHaveText(wordRichPasteTexts[0]); await expect(redo).toBeDisabled()
    await expect.poll(async () => (await current()).history.undoDepth).toBe(pasted.history.undoDepth)
    expect((await current()).bytes).toEqual(pasted.bytes); expect(readFileSync(file)).toEqual(original)
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const savedBytes = readFileSync(file), saved = inspectOfficeContent(savedBytes, 'docx'), afterParts = unzipSync(savedBytes)
    const allowed = new Set(['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml'])
    for (const part of Object.keys(beforeParts)) if (!allowed.has(part)) expect(afterParts[part], part).toEqual(beforeParts[part])
    for (const part of Object.keys(afterParts).filter(part => !beforeParts[part])) expect(allowed.has(part), part).toBe(true)
    const originalPackage = new OfficePackage(original), savedPackage = new OfficePackage(savedBytes), serializer = new XMLSerializer()
    const xml = (node: Node) => serializer.serializeToString(node), bodyOf = (pkg: OfficePackage) => children(pkg.xml(pkg.main()).documentElement, NS.word, 'body')[0]
    const originalBody = bodyOf(originalPackage), savedBody = bodyOf(savedPackage)
    const originalTargets = children(originalBody, NS.word, 'p').filter(paragraph => textOf(paragraph, NS.word) === target.text)
    expect(originalTargets).toHaveLength(1)
    const oldNodes = Array.from(originalBody.childNodes), newNodes = Array.from(savedBody.childNodes), position = oldNodes.indexOf(originalTargets[0]), growth = wordRichPasteTexts.length - 1
    expect(newNodes).toHaveLength(oldNodes.length + growth)
    for (const [index, node] of oldNodes.entries()) if (index !== position) expect(xml(newNodes[index + (index > position ? growth : 0)])).toBe(xml(node))
    for (const part of ['word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml']) {
      if (!beforeParts[part]) continue
      const oldRoot = originalPackage.xml(part).documentElement, newRoot = savedPackage.xml(part).documentElement
      const newChildren = Array.from(newRoot.childNodes).map(xml)
      for (const child of Array.from(oldRoot.childNodes)) expect(newChildren, part).toContain(xml(child))
    }
    const expected = {
      sourceInspectionParagraph: target.index, nativeStartParagraphIndex: target.index + 1, paragraphTexts: wordRichPasteTexts,
      heading: { nativeParagraphIndex: target.index + 1, level: 2, alignment: 'center', fontFamily: '宋体', fontSizePoints: 16, colorHex: '147D91', bold: true },
      formatted: { nativeParagraphIndex: target.index + 2, alignment: 'both', indentLeftPoints: 18, indentRightPoints: 6, firstLineIndentPoints: 12, spaceBeforePoints: 6, spaceAfterPoints: 12, lineSpacingMultiple: 1.5, textColorHex: '147D91', highlightText: '高亮', highlight: 'yellow', hyperlinkText: '年度链接', hyperlink: wordRichPasteUrl, unsafeAnchorText: '安全文本', unsafeAnchorHasNoHyperlink: true },
      lists: [{ nativeParagraphIndex: target.index + 3, kind: 'decimal', level: 1 }, { nativeParagraphIndex: target.index + 4, kind: 'bullet', level: 2 }, { nativeParagraphIndex: target.index + 5, kind: 'decimal', level: 1 }],
      historyEntriesAddedByPaste: 1, untouchedNativePartsPreserved: true,
    }
    facts.expected = expected; facts.history = pasted.history
    await page.screenshot({ path: join(directory, 'rich-paste-saved.png'), fullPage: true })

    facts.phase = 'cold-open'
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    page.on('pageerror', error => errors.push(error.message)); await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true }); body = editor.locator('[data-word-kernel="prosemirror"]')
    await expect(paragraph()).toHaveText(wordRichPasteTexts[0], { timeout: 45000 })
    expect((await current()).inspection).toEqual(saved); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
