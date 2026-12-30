import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/dom'
import { TextSelection } from 'prosemirror-state'
import { XMLSerializer } from '@xmldom/xmldom'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { createWordEditor, wordReplaceMeta } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import { wordParagraphs, type WordEdit, type WordInspection } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { normalizeWordClipboardHtml } from '../../src/renderer/documentFiles/office/wordHtmlFormatting'
import { wordRichPasteHtml, wordRichPasteTexts, wordRichPasteUrl } from '../fixtures/wordRichPasteHtml'

const editors: Array<ReturnType<typeof createWordEditor>> = []
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); document.body.replaceChildren(); vi.restoreAllMocks() })
const inspect = (bytes: Uint8Array) => { const value = inspectOfficeContent(bytes, 'docx'); if (value.format !== 'docx') throw new Error('Expected Word'); return value }
const xml = (node: Node) => new XMLSerializer().serializeToString(node)
const body = (pkg: OfficePackage) => children(pkg.xml(pkg.main()).documentElement, NS.word, 'body')[0]
async function documentBytes(text = 'TARGET') {
  const bytes = (await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text: 'Preserved first' }, { type: 'paragraph', text }, { type: 'table', rows: [['A1', 'B1']] }, { type: 'paragraph', text: 'Preserved last' },
  ] })).bytes
  const pkg = new OfficePackage(bytes), paragraph = descendants(body(pkg), NS.word, 'p')[1]
  paragraph.setAttributeNS(NS.word, 'w:rsidR', '1234ABCD')
  pkg.setBinary('customXml/opaque.bin', Uint8Array.of(0, 42, 255)); pkg.write(pkg.main()); return pkg.save()
}
function fixture(value: WordInspection) {
  const host = document.createElement('div'); document.body.appendChild(host)
  const options = { changed: vi.fn<(edits: WordEdit[]) => void>(), selection: vi.fn(), composition: vi.fn(), error: vi.fn(), stage: vi.fn(), save: vi.fn(), history: vi.fn() }
  const editor = createWordEditor(host, value, options); editors.push(editor); editor.view.setProps({ handleScrollToSelection: () => true })
  return { editor, ...options }
}
function select(f: ReturnType<typeof fixture>, index: number, from = 0, to?: number) {
  const paragraph = wordParagraphs(f.editor.view.state.doc).find(paragraph => paragraph.index === index)!
  f.editor.focusParagraph(index, from)
  f.editor.view.dispatch(f.editor.view.state.tr.setSelection(TextSelection.create(f.editor.view.state.doc, paragraph.from + from, paragraph.from + (to ?? paragraph.node.content.size))))
}
// JSDOM has no ClipboardEvent constructor; the real PM paste API still parses and dispatches the HTML.
function paste(f: ReturnType<typeof fixture>, html: string) { return f.editor.view.pasteHTML(html, new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent) }
async function commit(bytes: Uint8Array, f: ReturnType<typeof fixture>) {
  expect(f.error).not.toHaveBeenCalled(); expect(f.changed).toHaveBeenCalledTimes(1)
  const result = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: f.changed.mock.calls[0][0] })
  expect(inspect(result.bytes).paragraphs.map(paragraph => paragraph.text)).toEqual(wordParagraphs(f.editor.view.state.doc).map(paragraph => paragraph.node.textContent))
  return result
}
describe('Word hyperlink round trip', () => {
  const old = 'https://example.com/A', updated = 'https://example.com/B', other = 'https://example.com/guide'
  async function readingJump(destination: string) {
    const pkg = new OfficePackage(await documentBytes('Reading')), doc = pkg.xml(pkg.main())
    const paragraphs = descendants(body(pkg), NS.word, 'p'), target = paragraphs.at(-1)!
    const link = doc.createElementNS(NS.word, 'w:hyperlink')
    link.setAttributeNS(NS.word, 'w:anchor', 'ReadTarget')
    paragraphs[1].appendChild(link).appendChild(children(paragraphs[1], NS.word, 'r')[0])
    const start = doc.createElementNS(NS.word, 'w:bookmarkStart'), end = doc.createElementNS(NS.word, 'w:bookmarkEnd')
    start.setAttributeNS(NS.word, 'w:id', '7'); start.setAttributeNS(NS.word, 'w:name', 'ReadTarget')
    end.setAttributeNS(NS.word, 'w:id', '7')
    target.insertBefore(start, children(target, NS.word, 'r')[0]); target.appendChild(end)
    descendants(target, NS.word, 't')[0].textContent = destination
    pkg.write(pkg.main())
    return pkg.save()
  }

  it('pastes text without rebinding a bookmark to a same-named target in a different document', async () => {
    const source = fixture(inspect(await readingJump('Reading answers')))
    const bytes = await readingJump('Math grades'), target = fixture(inspect(bytes))
    const data = new Map<string, string>()
    const clipboardData = { clearData: () => data.clear(), setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '' }
    select(source, 1)
    fireEvent.copy(source.editor.view.dom, { clipboardData })
    select(target, 0)
    fireEvent.paste(target.editor.view.dom, { clipboardData })
    const saved = await commit(bytes, target)
    const [copied, original] = inspect(saved.bytes).paragraphs
    expect(copied.text).toBe('Reading')
    expect(copied.runs?.some(run => run.hyperlink)).toBe(false)
    expect(original.runs?.find(run => run.text)?.hyperlink).toBe('#ReadTarget')
  })

  it.each(['typing at the left edge', 'cut and paste'])('keeps a native bookmark jump after %s', async action => {
    const bytes = await readingJump('Reading answers'), f = fixture(inspect(bytes)), { view } = f.editor
    if (action === 'cut and paste') {
      const data = new Map<string, string>()
      const clipboardData = { clearData: () => data.clear(), setData: (type: string, value: string) => data.set(type, value),
        getData: (type: string) => data.get(type) ?? '' }
      select(f, 1)
      fireEvent.cut(view.dom, { clipboardData })
      select(f, 0, 0, 9)
      fireEvent.paste(view.dom, { clipboardData })
    } else {
      select(f, 1, 0, 0)
      view.dispatch(view.state.tr.insertText('new '))
    }
    expect(f.error).not.toHaveBeenCalled()
    const edits = f.changed.mock.calls.flatMap(([batch]) => batch)
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits })
    const result = inspect(saved.bytes).paragraphs
    expect(result.slice(0, 2).map(p => p.text)).toEqual(action === 'cut and paste' ? ['Reading first', ''] : ['Preserved first', 'new Reading'])
    const reopened = body(new OfficePackage(saved.bytes)), anchors = descendants(reopened, NS.word, 'hyperlink')
    expect(anchors.map(a => [a.textContent, a.getAttributeNS(NS.word, 'anchor'), a.hasAttributeNS(NS.officeRelationship, 'id')]))
      .toEqual([['Reading', 'ReadTarget', false]])
    expect(descendants(reopened, NS.word, 'bookmarkStart')[0].getAttributeNS(NS.word, 'name')).toBe('ReadTarget')
    expect(result.flatMap(p => p.runs?.filter(run => run.hyperlink))).toMatchObject([{ text: 'Reading', hyperlink: '#ReadTarget' }])
  })

  it('keeps a mail link without a preset recipient when cut and pasted into another paragraph', async () => {
    const url = 'mailto:?subject=OldNotice&body=Room%201'
    const { bytes } = await applyOfficeContent(await documentBytes(''), { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 0, from: 0, to: 9, url },
    ] })
    const f = fixture(inspect(bytes)), data = new Map<string, string>()
    const clipboardData = { clearData: () => data.clear(), setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '' }
    select(f, 0, 0, 9)
    fireEvent.cut(f.editor.view.dom, { clipboardData })
    select(f, 1)
    fireEvent.paste(f.editor.view.dom, { clipboardData })
    expect(f.error).not.toHaveBeenCalled()
    const edits = f.changed.mock.calls.flatMap(([batch]) => batch)
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits })
    const [source, target] = inspect(saved.bytes).paragraphs
    expect(source.text).toBe(' first')
    expect(target.runs?.filter(run => run.text)).toMatchObject([{ text: 'Preserved', hyperlink: url }])
  })

  it.each(['', '新版'])('splits immediately after replacing the last mail link with "%s", before a save', async replacement => {
    const { bytes } = await applyOfficeContent(await documentBytes('前旧版后'), { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 1, from: 1, to: 3, url: 'mailto:?subject=OldNotice' },
    ] })
    const f = fixture(inspect(bytes)), { view } = f.editor
    select(f, 1, 1, 3)
    view.dispatch(replacement ? view.state.tr.insertText(replacement) : view.state.tr.deleteSelection())
    fireEvent.keyDown(view.dom, { key: 'Enter', code: 'Enter', keyCode: 13 })
    expect(f.error).not.toHaveBeenCalled()
    const edits = f.changed.mock.calls.flatMap(([batch]) => batch)
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits })
    const reopened = inspect(saved.bytes).paragraphs.slice(1, 3)
    expect(reopened.map(p => p.text)).toEqual(['前' + replacement, '后'])
    expect(reopened.every(p => p.structureEditable)).toBe(true)
  })

  it.each(['another link', 'a linked picture'])('preserves %s when deleting linked text and pressing Enter', async remaining => {
    const { bytes } = await applyOfficeContent(await documentBytes('前旧版后'), { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 1, from: 1, to: 3, url: old },
      remaining === 'another link' ? { type: 'hyperlink', index: 1, from: 3, to: 4, url: other } :
        { type: 'insertImage', after: 1, name: 'map.png', mime: 'image/png', width: 12, height: 12, alt: '地图',
          base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cLZsAAAAASUVORK5CYII=' },
    ] })
    const pkg = new OfficePackage(bytes)
    if (remaining === 'a linked picture') {
      const pictureRun = descendants(body(pkg), NS.word, 'drawing')[0].parentNode!
      descendants(body(pkg), NS.word, 'hyperlink')[0].appendChild(pictureRun)
      pkg.write(pkg.main())
    }
    const source = pkg.save(), f = fixture(inspect(source)), { view } = f.editor
    select(f, 1, 1, 3)
    view.dispatch(view.state.tr.deleteSelection())
    fireEvent.keyDown(view.dom, { key: 'Enter', code: 'Enter', keyCode: 13 })
    expect(f.error).toHaveBeenCalledWith(expect.stringContaining('受保护'))
    expect(f.changed).toHaveBeenCalledTimes(1)
    const saved = await applyOfficeContent(source, { format: 'docx', operation: 'edit', edits: f.changed.mock.calls[0][0] })
    const paragraph = inspect(saved.bytes).paragraphs[1]
    expect(paragraph.text).toBe('前后')
    if (remaining === 'another link') {
      expect(paragraph.runs).toContainEqual(expect.objectContaining({ text: '后', hyperlink: other }))
    } else {
      expect(paragraph.images).toMatchObject([{ alt: '地图' }])
      const link = descendants(body(new OfficePackage(saved.bytes)), NS.word, 'hyperlink')[0]
      expect(descendants(link, NS.word, 'drawing')).toHaveLength(1)
      expect(paragraph.runs).toContainEqual(expect.objectContaining({ hyperlink: old }))
    }
  })
  it.each([
    { url: 'mailto:?subject=OldNotice', replacement: '新网站入口' },
    { url: old, replacement: '' },
  ])('allows Enter after replacing the last link ($url) and reopening', async ({ url, replacement }) => {
    const source = await documentBytes('前分享旧通知后')
    const { bytes } = await applyOfficeContent(source, { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 1, from: 1, to: 6, url },
    ] })
    const f = fixture(inspect(bytes))
    select(f, 1, 1, 6)
    const { view } = f.editor, { from, to } = view.state.selection
    view.dispatch(view.state.tr.insertText(replacement, from, to).setMeta(wordReplaceMeta, true))
    const saved = (await commit(bytes, f)).bytes, reopened = inspect(saved)
    expect(reopened.paragraphs[1].runs!.filter(run => run.text && run.hyperlink)).toEqual([])
    const next = fixture(reopened)
    next.editor.focusParagraph(1, 1 + replacement.length)
    fireEvent.keyDown(next.editor.view.dom, { key: 'Enter', code: 'Enter', keyCode: 13 })
    const split = inspect((await commit(saved, next)).bytes)
    expect(split.paragraphs.slice(1, 3).map(paragraph => paragraph.text)).toEqual(['前' + replacement, '后'])
  })
  async function linkedDocument() {
    const source = await documentBytes('See ' + old + ' Guide')
    return (await applyOfficeContent(source, { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 1, from: 4, to: 4 + old.length, url: old },
      { type: 'hyperlink', index: 1, from: 5 + old.length, to: 10 + old.length, url: other },
    ] })).bytes
  }
  it.each(['find and replace', 'plain paste'])('removes the previous target from a replaced address on %s', async mode => {
    const bytes = await linkedDocument(), f = fixture(inspect(bytes))
    select(f, 1, 4, 4 + old.length)
    const { view } = f.editor, { from, to } = view.state.selection
    if (mode === 'plain paste') view.pasteText(updated, new Event('paste') as ClipboardEvent)
    else view.dispatch(view.state.tr.insertText(updated, from, to).setMeta(wordReplaceMeta, true))
    const reopened = inspect((await commit(bytes, f)).bytes).paragraphs[1]
    expect(reopened.text).toBe('See ' + updated + ' Guide')
    expect(reopened.runs!.filter(run => run.text && run.hyperlink)).toMatchObject([{ text: 'Guide', hyperlink: other }])
  })
  it('keeps text typed just before a link outside it without changing either link', async () => {
    const bytes = await linkedDocument(), f = fixture(inspect(bytes))
    select(f, 1, 4, 4)
    f.editor.view.dispatch(f.editor.view.state.tr.insertText('task '))
    const reopened = inspect((await commit(bytes, f)).bytes).paragraphs[1]
    expect(reopened.text).toBe('See task ' + old + ' Guide')
    expect(reopened.runs!.filter(run => run.text && run.hyperlink)).toMatchObject([{ text: old, hyperlink: old }, { text: 'Guide', hyperlink: other }])
  })
})
describe('HTML clipboard through the existing Word PM and OOXML owner', () => {
  it('persists real colors, native highlight, safe hyperlinks, paragraph properties and nested ordinary lists in one queued edit', async () => {
    const original = await documentBytes(), before = new OfficePackage(original), f = fixture(inspect(original)); select(f, 1)
    // JSDOM's CSSOM reorders a non-TRBL set of margin sides while parsing the
    // original HTML (diagnostic 1793778250646-ba3fb548). Use equivalent shorthand
    // here; real Electron acceptance keeps the original individual declarations.
    const html = wordRichPasteHtml.replace('margin-left:24px;margin-right:6pt;text-indent:12pt;margin-top:6pt;margin-bottom:12pt', 'margin:6pt 6pt 12pt 24px;text-indent:12pt')
    expect(paste(f, html)).toBe(true); await Promise.resolve()
    const result = await commit(original, f), value = inspect(result.bytes), inserted = value.paragraphs.slice(1, 7)
    expect(inserted.map(paragraph => paragraph.text)).toEqual(wordRichPasteTexts)
    expect(inserted[0].style).toMatchObject({ heading: 'Heading2', alignment: 'center' })
    expect(inserted[0].runs?.find(run => run.text)?.style).toMatchObject({ bold: true, fontFamily: '宋体', fontSize: 16, color: '147D91' })
    expect(inserted[1].style).toMatchObject({ heading: 'Normal', alignment: 'both', indentLeft: 18, indentRight: 6, firstLineIndent: 12, spaceBefore: 6, spaceAfter: 12, lineSpacing: 1.5 })
    expect(inserted[1].runs?.find(run => run.text === '高亮')?.style.highlight).toBe('yellow')
    expect(inserted[1].runs?.filter(run => run.hyperlink).map(run => [run.text, run.hyperlink])).toEqual([['年度链接', wordRichPasteUrl]])
    expect(inserted.slice(2, 5).map(paragraph => [paragraph.style?.list, paragraph.style?.listLevel])).toEqual([['decimal', 0], ['bullet', 1], ['decimal', 0]])
    expect(inserted[5].style?.list).toBe('none')
    expect(inserted.slice(2).map(paragraph => paragraph.style?.alignment)).toEqual(['left', 'left', 'left', 'left'])
    const after = new OfficePackage(result.bytes), oldBlocks = children(body(before), NS.word, '*'), newBlocks = children(body(after), NS.word, '*')
    expect(xml(newBlocks[0])).toBe(xml(oldBlocks[0])); expect(xml(newBlocks[7])).toBe(xml(oldBlocks[2])); expect(xml(newBlocks[8])).toBe(xml(oldBlocks[3])); expect(xml(newBlocks[9])).toBe(xml(oldBlocks[4]))
    expect(newBlocks[1].getAttributeNS(NS.word, 'rsidR')).toBe('1234ABCD')
    for (const part of Object.keys(before.parts).filter(part => !['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml'].includes(part))) expect(Array.from(after.parts[part]), part).toEqual(Array.from(before.parts[part]))
    expect(f.stage).toHaveBeenCalledTimes(1); expect(f.save).not.toHaveBeenCalled(); expect(f.history).not.toHaveBeenCalled()
  })

  it('unwraps an ordinary block container without inserting an empty paragraph or dropping inline spaces', async () => {
    const bytes = await documentBytes(), f = fixture(inspect(bytes)); select(f, 1)
    paste(f, '<div style="color:#147d91"><p>第一段</p><p><b>第二</b> <i>段</i></p></div>')
    const value = inspect((await commit(bytes, f)).bytes)
    expect(value.paragraphs.slice(1, 3).map(paragraph => paragraph.text)).toEqual(['第一段', '第二 段'])
    expect(value.paragraphs).toHaveLength(inspect(bytes).paragraphs.length + 1)
    expect(value.paragraphs[1].runs?.find(run => run.text)?.style.color).toBe('147D91')
  })

  it('retains a partial target paragraph and clears only pasted unlinked text inside an existing link', async () => {
    let bytes = await documentBytes('Keep old tail')
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraphStyle', index: 1, style: { alignment: 'right', indentLeft: 24, lineSpacing: 2, list: 'decimal', listLevel: 2 } },
      { type: 'hyperlink', index: 1, from: 0, to: 13, url: 'https://example.com/original' },
    ] })).bytes
    const f = fixture(inspect(bytes)); select(f, 1, 5, 8)
    paste(f, '<p style="text-align:center;margin-left:99pt"><span style="color:#f00;background-color:#00ff00">新</span><a href="mailto:review@example.com">邮件</a></p>')
    const value = inspect((await commit(bytes, f)).bytes).paragraphs[1]
    expect(value.text).toBe('Keep 新邮件 tail')
    expect(value.style).toMatchObject({ alignment: 'right', indentLeft: 24, lineSpacing: 2, list: 'decimal', listLevel: 2 })
    const runs = value.runs!.filter(run => run.text)
    expect(runs.filter(run => run.hyperlink === 'https://example.com/original').map(run => run.text).join('')).toBe('Keep  tail')
    expect(runs.find(run => run.text === '新')).toMatchObject({ style: { color: 'FF0000', highlight: 'green' } })
    expect(runs.find(run => run.text === '新')?.hyperlink).toBeUndefined()
    expect(runs.find(run => run.text === '邮件')?.hyperlink).toBe('mailto:review@example.com')
  })

  it('accepts an empty target paragraph without losing the pasted single paragraph style or internal copied link', async () => {
    const bytes = await documentBytes(''), f = fixture(inspect(bytes)); select(f, 1)
    paste(f, '<p align="center" style="margin:8pt 12pt;line-height:24px;font-size:12pt"><font color="#09c">正文</font><span data-hyperlink="https://example.com/copied">内部链接</span></p>')
    const value = inspect((await commit(bytes, f)).bytes).paragraphs[1]
    expect(value.style).toMatchObject({ alignment: 'center', indentLeft: 12, indentRight: 12, spaceBefore: 8, spaceAfter: 8, lineSpacing: 1.5 })
    expect(value.runs?.find(run => run.text === '正文')?.style.color).toBe('0099CC')
    expect(value.runs?.find(run => run.text === '内部链接')?.hyperlink).toBe('https://example.com/copied')
  })

  it('keeps readable text while stripping active content, unsafe URLs, arbitrary CSS and unsupported translucent colors', async () => {
    const bytes = await documentBytes(), f = fixture(inspect(bytes)); select(f, 1)
    const html = '<script>window.attack=1</script><style>p{color:red}</style><p onclick="attack()" style="position:fixed;left:0;background-image:url(https://invalid.example/track);margin-left:99999pt;color:rgba(255,0,0,.5)"><a href="java&#x73;cript:attack()">安全</a><a href="//invalid.example">文字</a><span style="color:rgb(0,0,255);background-color:#123456">蓝色</span></p><iframe src="https://invalid.example"></iframe>'
    const clean = normalizeWordClipboardHtml(html).html
    expect(clean).not.toMatch(/script|iframe|onclick|position|background-image|src=/i)
    paste(f, html)
    const value = inspect((await commit(bytes, f)).bytes).paragraphs[1]
    expect(value.text).toBe('安全文字蓝色'); expect(value.style?.indentLeft).not.toBe(99999)
    expect(value.runs?.some(run => run.hyperlink)).toBe(false)
    expect(value.runs?.find(run => run.text.includes('安全'))?.style.color).toBe('auto')
    expect(value.runs?.find(run => run.text === '蓝色')?.style).toMatchObject({ color: '0000FF', highlight: 'none' })
    expect((window as unknown as { attack?: number }).attack).toBeUndefined()
  })

  it.each([
    '<ol start="3"><li>起点</li></ol>', '<ol reversed><li>倒序</li></ol>', '<ol type="A"><li>字母</li></ol>',
    '<ul><li><p>第一段</p><p>第二段</p></li></ul>', '<table><tr><td>表格</td></tr></table>', '<img src="https://invalid.example/image.png">',
  ])('refuses unsupported clipboard structure atomically: %s', async html => {
    const bytes = await documentBytes(), f = fixture(inspect(bytes)); select(f, 1)
    const before = f.editor.view.state.doc
    paste(f, html); await Promise.resolve()
    expect(f.error).toHaveBeenCalled(); expect(f.editor.view.state.doc).toBe(before); expect(f.changed).not.toHaveBeenCalled(); expect(f.stage).not.toHaveBeenCalled()
  })

  it('keeps readonly fields and cross-cell ranges unchanged', async () => {
    const bytes = await documentBytes(), value = inspect(bytes); value.paragraphs[1].editable = false
    const protectedEditor = fixture(value); select(protectedEditor, 1)
    const old = protectedEditor.editor.view.state.doc; paste(protectedEditor, wordRichPasteHtml)
    expect(protectedEditor.error).toHaveBeenCalled(); expect(protectedEditor.changed).not.toHaveBeenCalled(); expect(protectedEditor.editor.view.state.doc).toBe(old)
    const f = fixture(inspect(bytes)), paragraphs = wordParagraphs(f.editor.view.state.doc), before = f.editor.view.state.doc
    f.editor.view.dispatch(f.editor.view.state.tr.setSelection(TextSelection.create(before, paragraphs[2].from, paragraphs[3].to)))
    paste(f, '<p>跨单元格</p>')
    expect(f.error).toHaveBeenCalled(); expect(f.changed).not.toHaveBeenCalled(); expect(f.editor.view.state.doc).toBe(before)
  })
})
