// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { EditorState, TextSelection } from 'prosemirror-state'
import { XMLSerializer } from '@xmldom/xmldom'
import { strToU8 } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { toWordEditorDocument, wordEditorSchema, wordFormatting, wordParagraphs, wordTransactionEdits } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { wordFindMatches } from '../../src/renderer/documentFiles/office/wordFindReplace'
import { wordTableContext } from '../../src/renderer/documentFiles/office/wordTableContext'
import { wordImagePlugin, wordImagePosition } from '../../src/renderer/documentFiles/office/wordImagePlugin'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cLZsAAAAASUVORK5CYII='

async function fixture() {
  const result = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text: 'Alpha beta alpha' }, { type: 'paragraph', text: '第二段 alpha' }, { type: 'table', rows: [['甲', '乙']] },
  ] })
  const pkg = new OfficePackage(result.bytes), xml = pkg.xml(pkg.main()), run = descendants(xml, NS.word, 'r')[0]
  const properties = children(run, NS.word, 'rPr')[0] ?? xml.createElementNS(NS.word, 'w:rPr')
  if (!properties.parentNode) run.insertBefore(properties, run.firstChild)
  properties.appendChild(xml.createElementNS('urn:professional-word-test', 'probe:preserve'))
  pkg.setBinary('customXml/preserve.bin', Uint8Array.from([42, 0, 255])); pkg.write(pkg.main())
  return pkg.save()
}
function inspect(bytes: Uint8Array) { const inspection = inspectOfficeContent(bytes, 'docx'); if (inspection.format !== 'docx') throw new Error('Expected Word'); return inspection }

describe('Professional Word editing through the original OOXML owner', () => {
  it('retains the localized default paragraph style and every existing style subtree when adding a heading', async () => {
    const pkg = new OfficePackage(await fixture())
    pkg.setBinary('word/styles.xml', strToU8(`<w:styles xmlns:w="${NS.word}" xmlns:probe="urn:professional-word-test"><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="zh-CN"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="正文"/><w:qFormat/><w:rPr><w:rFonts w:eastAsia="宋体"/><probe:preserve keep="original"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Imported Normal"/><w:basedOn w:val="a"/></w:style></w:styles>`))
    const bytes = pkg.save(), serializer = new XMLSerializer(), before = new OfficePackage(bytes)
    const originalChildren = Array.from(before.xml('word/styles.xml').documentElement.childNodes).map(node => serializer.serializeToString(node))
    const result = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraphStyle', index: 0, style: { heading: 'Heading1' } }] })
    const after = new OfficePackage(result.bytes), styles = descendants(after.xml('word/styles.xml'), NS.word, 'style')
    expect(styles.filter(style => style.getAttributeNS(NS.word, 'default') === '1').map(style => style.getAttributeNS(NS.word, 'styleId'))).toEqual(['a'])
    expect(styles.map(style => style.getAttributeNS(NS.word, 'styleId'))).toEqual(['a', 'Normal', 'Heading1'])
    const heading = styles.find(style => style.getAttributeNS(NS.word, 'styleId') === 'Heading1')!
    expect(children(heading, NS.word, 'basedOn')[0].getAttributeNS(NS.word, 'val')).toBe('a')
    expect(children(heading, NS.word, 'next')[0].getAttributeNS(NS.word, 'val')).toBe('a')
    expect(Array.from(after.xml('word/styles.xml').documentElement.childNodes).slice(0, originalChildren.length).map(node => serializer.serializeToString(node))).toEqual(originalChildren)
    const normal = await applyOfficeContent(result.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraphStyle', index: 0, style: { heading: 'Normal' } }] })
    const restored = new OfficePackage(normal.bytes)
    expect(descendants(descendants(restored.xml(restored.main()), NS.word, 'p')[0], NS.word, 'pStyle')[0].getAttributeNS(NS.word, 'val')).toBe('a')
    expect(restored.parts['word/styles.xml']).toEqual(after.parts['word/styles.xml'])
    expect(inspect(normal.bytes).paragraphs[0].style?.heading).toBe('Normal')
  })

  it('does not add an English Normal style when the source already defines a localized default', async () => {
    const pkg = new OfficePackage(await fixture())
    pkg.setBinary('word/styles.xml', strToU8(`<w:styles xmlns:w="${NS.word}"><w:style w:type="paragraph" w:default="true" w:styleId="a"><w:name w:val="正文"/></w:style></w:styles>`))
    const result = await applyOfficeContent(pkg.save(), { format: 'docx', operation: 'edit', edits: [{ type: 'paragraphStyle', index: 0, style: { heading: 'Heading1' } }] })
    const after = new OfficePackage(result.bytes), styles = descendants(after.xml('word/styles.xml'), NS.word, 'style')
    expect(styles.map(style => style.getAttributeNS(NS.word, 'styleId'))).toEqual(['a', 'Heading1'])
    expect(children(styles[1], NS.word, 'basedOn')[0].getAttributeNS(NS.word, 'val')).toBe('a')
  })

  it('round trips fonts, size, color, strike, highlight and superscript on an exact text selection', async () => {
    const bytes = await fixture(), before = new OfficePackage(bytes)
    const style = { fontFamily: '宋体', fontSize: 15.5, color: '1A64B3', strike: true, highlight: 'yellow' as const, verticalAlign: 'superscript' as const }
    const result = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'textStyle', index: 0, from: 6, to: 10, style }] })
    const inspection = inspect(result.bytes), after = new OfficePackage(result.bytes), runs = inspection.paragraphs[0].runs!.filter(run => run.text)
    expect(runs.map(run => run.text)).toEqual(['Alpha ', 'beta', ' alpha'])
    expect(runs[1].style).toMatchObject(style); expect(runs[0].style.fontFamily).toBeUndefined(); expect(runs[2].style.strike).toBeUndefined()
    expect(after.parts['customXml/preserve.bin']).toEqual(before.parts['customXml/preserve.bin'])
    expect(descendants(after.xml(after.main()), 'urn:professional-word-test', 'preserve').length).toBeGreaterThan(0)
    let state = EditorState.create({ doc: toWordEditorDocument(inspection) }); state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 7, 11)))
    expect(wordFormatting(state)).toMatchObject(style)
    const transaction = state.tr.addMark(7, 11, wordEditorSchema.marks.fontSize.create({ value: 22 }))
    const changed = await applyOfficeContent(result.bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(transaction) })
    expect(inspect(changed.bytes).paragraphs[0].runs!.find(run => run.text === 'beta')?.style).toMatchObject({ ...style, fontSize: 22 })
  })

  it('writes paragraph spacing and numbering incrementally and keeps numbering on paragraph split', async () => {
    const bytes = await fixture(), original = new OfficePackage(bytes)
    const style = { indentLeft: 36, indentRight: 12, firstLineIndent: -18, spaceBefore: 8, spaceAfter: 10, lineSpacing: 1.5, keepNext: true, pageBreakBefore: true, list: 'decimal' as const, listLevel: 1 }
    const result = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraphStyle', index: 0, style }, { type: 'paragraphStyle', index: 1, style: { list: 'bullet' } }] })
    const inspection = inspect(result.bytes), pkg = new OfficePackage(result.bytes)
    expect(inspection.paragraphs[0].style).toMatchObject(style); expect(inspection.paragraphs[1].style).toMatchObject({ list: 'bullet', listLevel: 0 })
    expect(pkg.parts['customXml/preserve.bin']).toEqual(original.parts['customXml/preserve.bin'])
    const state = EditorState.create({ doc: toWordEditorDocument(inspection) }), transaction = state.tr.split(7)
    const changed = await applyOfficeContent(result.bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(transaction) })
    expect(inspect(changed.bytes).paragraphs.slice(0, 2).every(paragraph => paragraph.style?.list === 'decimal' && paragraph.style?.listLevel === 1)).toBe(true)
    const cleared = await applyOfficeContent(changed.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraphStyle', index: 0, style: { list: 'none', firstLineIndent: 24, pageBreakBefore: false } }] })
    expect(inspect(cleared.bytes).paragraphs[0].style).toMatchObject({ list: 'none', firstLineIndent: 24, pageBreakBefore: false })
  })

  it('replaces all selected text occurrences as one owner request and preserves nonmatching table text', async () => {
    const bytes = await fixture(), state = EditorState.create({ doc: toWordEditorDocument(inspect(bytes)) }), matches = wordFindMatches(state, 'alpha', false)
    expect(matches).toHaveLength(3); expect(wordFindMatches(state, 'alpha', true)).toHaveLength(2)
    const transaction = state.tr
    for (const match of [...matches].reverse()) transaction.insertText('新版', match.from, match.to)
    const result = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(transaction) })
    expect(inspect(result.bytes).paragraphs.map(paragraph => paragraph.text)).toEqual(['新版 beta 新版', '第二段 新版', '甲', '乙'])
    expect(wordParagraphs(transaction.doc).map(paragraph => paragraph.node.textContent)).toEqual(inspect(result.bytes).paragraphs.map(paragraph => paragraph.text))
  })

  it('counts nested text only once when reading a table cell', async () => {
    const pkg = new OfficePackage(await fixture()), xml = pkg.xml(pkg.main())
    const cell = descendants(xml, NS.word, 'tc')[0], paragraph = descendants(cell, NS.word, 'p')[0]
    const inner = paragraph.cloneNode(true) as Element
    descendants(inner, NS.word, 't')[0].textContent = 'Inner'
    const box = xml.createElementNS(NS.word, 'w:txbxContent')
    box.appendChild(inner); paragraph.appendChild(box); pkg.write(pkg.main())
    expect(inspect(pkg.save()).tables[0][0][0]).toBe('甲Inner')
  })

  it('rejects range formatting that would reach a nested textbox and leaves source bytes untouched', async () => {
    const original = await fixture(), pkg = new OfficePackage(original), xml = pkg.xml(pkg.main()), outer = descendants(xml, NS.word, 'p')[0]
    const nested = xml.createElementNS(NS.word, 'w:p'), nestedRun = xml.createElementNS(NS.word, 'w:r'), text = xml.createElementNS(NS.word, 'w:t'); text.textContent = 'Protected'
    nestedRun.appendChild(text); nested.appendChild(nestedRun); outer.appendChild(nested); pkg.write(pkg.main())
    const bytes = pkg.save(), copy = Uint8Array.from(bytes)
    await expect(applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraphStyle', index: 0, style: { fontFamily: 'Arial' } }] })).rejects.toThrow('避免扩大修改范围')
    expect(bytes).toEqual(copy)
  })

  it('sets, retargets and removes part of a hyperlink without dropping untouched link runs or relationships', async () => {
    const bytes = await fixture()
    const linked = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'hyperlink', index: 0, from: 0, to: 5, url: 'https://example.com/first' }] })
    expect(inspect(linked.bytes).paragraphs[0].runs!.find(run => run.text === 'Alpha')?.hyperlink).toBe('https://example.com/first')
    const changed = await applyOfficeContent(linked.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'hyperlink', index: 0, from: 2, to: 4, url: 'https://example.com/second' }] })
    expect(inspect(changed.bytes).paragraphs[0].runs!.filter(run => run.text).slice(0, 3).map(run => [run.text, run.hyperlink])).toEqual([
      ['Al', 'https://example.com/first'], ['ph', 'https://example.com/second'], ['a', 'https://example.com/first'],
    ])
    const removed = await applyOfficeContent(changed.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'hyperlink', index: 0, from: 2, to: 4, url: null }] })
    expect(inspect(removed.bytes).paragraphs[0].runs!.find(run => run.text === 'ph')?.hyperlink).toBeUndefined()
    expect(inspect(removed.bytes).paragraphs[0].runs!.find(run => run.text === 'Al')?.hyperlink).toBe('https://example.com/first')
    const pkg = new OfficePackage(removed.bytes)
    expect(descendants(pkg.xml('word/_rels/document.xml.rels'), NS.relationship, 'Relationship').filter(item => item.getAttribute('Type')?.endsWith('/hyperlink'))).toHaveLength(2)
    expect(pkg.parts['customXml/preserve.bin']).toEqual(Uint8Array.from([42, 0, 255]))
    const state = EditorState.create({ doc: toWordEditorDocument(inspect(removed.bytes)) })
    expect(state.doc.firstChild!.firstChild!.marks.some(mark => mark.type.name === 'hyperlink')).toBe(true)
    await expect(applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'hyperlink', index: 0, from: 0, to: 5, url: 'javascript:alert(1)' }] })).rejects.toThrow()
  })

  it('inserts a table, adds and deletes rows/columns, and round trips fill and borders', async () => {
    let bytes = await fixture()
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertTable', after: 0, rows: 2, columns: 3 }] })).bytes
    expect(inspect(bytes).tables[0]).toEqual([['', '', ''], ['', '', '']])
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'tableStructure', table: 0, action: 'insertRow', row: 0, column: 0 },
      { type: 'tableStructure', table: 0, action: 'insertColumn', row: 0, column: 1 },
      { type: 'tableCellStyle', table: 0, row: 0, column: 0, rowCount: 2, columnCount: 2, fill: 'E8F0FB', border: { style: 'single', color: '336699', width: 1.5 } },
    ] })).bytes
    const table = inspect(bytes).body!.find(block => block.type === 'table')!
    expect(inspect(bytes).tables[0]).toHaveLength(3); expect(inspect(bytes).tables[0][0]).toHaveLength(4)
    expect(table.type === 'table' && table.cellProperties?.[1][1]).toMatchObject({ fill: 'E8F0FB', border: { style: 'single', color: '336699', width: 1.5 } })
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'tableStructure', table: 0, action: 'deleteRow', row: 1, column: 0 }, { type: 'tableStructure', table: 0, action: 'deleteColumn', row: 0, column: 1 },
    ] })).bytes
    expect(inspect(bytes).tables[0]).toHaveLength(2); expect(inspect(bytes).tables[0][0]).toHaveLength(3)
    expect(new OfficePackage(bytes).parts['customXml/preserve.bin']).toEqual(Uint8Array.from([42, 0, 255]))
  })

  it('projects a merged rectangle and maps later edits past hidden continuation paragraphs to the exact OOXML index', async () => {
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Before' }, { type: 'table', rows: [['A1', 'B1', 'C1'], ['A2', 'B2', 'C2'], ['A3', 'B3', 'C3']] }, { type: 'paragraph', text: 'After' }] })
    let bytes = (await applyOfficeContent(original.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableStructure', table: 0, action: 'mergeCells', row: 0, column: 0, rowCount: 2, columnCount: 2 }] })).bytes
    let inspection = inspect(bytes), state = EditorState.create({ doc: toWordEditorDocument(inspection) })
    expect(inspection.body![1]).toMatchObject({ type: 'table', simple: true })
    const mergedBlock = inspection.body![1]
    expect(mergedBlock.type === 'table' && mergedBlock.cellProperties?.[0][0]).toMatchObject({ colspan: 2, rowspan: 2 })
    expect(mergedBlock.type === 'table' && mergedBlock.cellProperties?.[1][0]).toMatchObject({ skip: true })
    expect(state.doc.child(1).firstChild!.firstChild!.attrs).toMatchObject({ colspan: 2, rowspan: 2 })
    const first = wordParagraphs(state.doc).find(paragraph => paragraph.node.textContent === 'A1')!
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, first.from)))
    expect(wordTableContext(inspection, state)).toMatchObject({ table: 0, row: 0, column: 0, rowCount: 2, columnCount: 2, canSplit: true })
    const after = wordParagraphs(state.doc).find(paragraph => paragraph.node.textContent === 'After')!
    expect(after.index).toBe(inspection.paragraphs.find(paragraph => paragraph.text === 'After')!.index)
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(state.tr.insertText(' changed', after.to)) })).bytes
    expect(inspect(bytes).paragraphs.at(-1)?.text).toBe('After changed')
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableStructure', table: 0, action: 'splitCell', row: 0, column: 0 }] })).bytes
    inspection = inspect(bytes)
    expect(inspection.tables[0].every(row => row.length === 3)).toBe(true)
    expect(inspection.tables[0][0][0]).toBe('A1\nB1\nA2\nB2')
    expect(inspection.paragraphs.map(paragraph => paragraph.text).filter(Boolean).join('|')).toBe('Before|A1|B1|A2|B2|C1|C2|A3|B3|C3|After changed')
  })

  it('refuses destructive table operations on bookmark-bearing cells while preserving original bytes', async () => {
    const pkg = new OfficePackage(await fixture()), xml = pkg.xml(pkg.main()), cell = descendants(xml, NS.word, 'tc')[0], paragraph = children(cell, NS.word, 'p')[0]
    const bookmark = xml.createElementNS(NS.word, 'w:bookmarkStart'); bookmark.setAttributeNS(NS.word, 'w:id', '7'); bookmark.setAttributeNS(NS.word, 'w:name', 'Keep'); paragraph.insertBefore(bookmark, paragraph.firstChild); pkg.write(pkg.main())
    const bytes = pkg.save(), copy = Uint8Array.from(bytes)
    await expect(applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableStructure', table: 0, action: 'deleteColumn', row: 0, column: 0 }] })).rejects.toThrow('原件对象仍保留')
    expect(bytes).toEqual(copy)
  })

  it('changes the requested section page setup and preserves unrelated section properties', async () => {
    const pkg = new OfficePackage(await fixture()), xml = pkg.xml(pkg.main()), section = descendants(xml, NS.word, 'sectPr')[0]
    const marker = xml.createElementNS('urn:professional-word-test', 'probe:section'); marker.setAttribute('keep', 'yes'); section.appendChild(marker); pkg.write(pkg.main())
    const bytes = pkg.save(), changed = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'pageSetup', section: 0, width: 297, height: 210, orientation: 'landscape', margins: { top: 15, bottom: 15, left: 18, right: 18 } }] })
    const page = inspect(changed.bytes).sections![0]
    expect(page.width).toBeCloseTo(297, 1); expect(page.height).toBeCloseTo(210, 1); expect(page.orientation).toBe('landscape'); expect(page.margins.left).toBeCloseTo(18, 1)
    const after = new OfficePackage(changed.bytes)
    expect(descendants(after.xml(after.main()), 'urn:professional-word-test', 'section')[0].getAttribute('keep')).toBe('yes')
    await expect(applyOfficeContent(changed.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'pageSetup', section: 0, margins: { left: 190, right: 190 } }] })).rejects.toThrow('页边距之和')
  })

  it.each([{ column: 1, columnCount: 2 }, { column: 0, columnCount: 3 }])('keeps paragraph identity through right-side or whole-row continuation cells: $column/$columnCount', async ({ column, columnCount }) => {
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'table', rows: [['A', 'B', 'C'], ['D', 'E', 'F'], ['G', 'H', 'I']] }, { type: 'paragraph', text: 'After' }] })
    const merged = await applyOfficeContent(original.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableStructure', table: 0, action: 'mergeCells', row: 0, column, rowCount: 2, columnCount }] })
    let inspection = inspect(merged.bytes), state = EditorState.create({ doc: toWordEditorDocument(inspection) })
    const target = wordParagraphs(state.doc).find(paragraph => paragraph.node.textContent === 'H')!
    const changed = await applyOfficeContent(merged.bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(state.tr.insertText(' changed', target.to)) })
    expect(inspect(changed.bytes).tables[0][2][1]).toBe('H changed'); expect(inspect(changed.bytes).paragraphs.at(-1)?.text).toBe('After')
    inspection = inspect(changed.bytes); state = EditorState.create({ doc: toWordEditorDocument(inspection) })
    const after = wordParagraphs(state.doc).find(paragraph => paragraph.node.textContent === 'After')!
    const split = await applyOfficeContent(changed.bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(state.tr.split(after.from + 2)) })
    expect(inspect(split.bytes).paragraphs.slice(-2).map(paragraph => paragraph.text)).toEqual(['Af', 'ter'])
    await expect(applyOfficeContent(merged.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableCellStyle', table: 0, row: 1, column, columnCount, fill: 'FF0000' }] })).rejects.toThrow('完整的合并单元格')
  })

  it('inserts an inline image and changes its geometry without rewriting media or unrelated ZIP parts', async () => {
    const original = await fixture(), inserted = await applyOfficeContent(original, { format: 'docx', operation: 'edit', edits: [{ type: 'insertImage', after: 0, name: 'diagram.png', mime: 'image/png', base64: png, width: 40, height: 20, alt: '示意图' }] })
    const image = inspect(inserted.bytes).paragraphs[1].images![0]
    expect(image).toMatchObject({ index: 0, name: 'diagram.png', width: 40, height: 20, alt: '示意图', offset: 0, dataUrl: `data:image/png;base64,${png}` })
    const before = new OfficePackage(inserted.bytes), changed = await applyOfficeContent(inserted.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'imageSize', image: 0, width: 60, height: 30, alt: '已缩放示意图' }] }), after = new OfficePackage(changed.bytes)
    expect(inspect(changed.bytes).paragraphs[1].images![0]).toMatchObject({ width: 60, height: 30, alt: '已缩放示意图' })
    expect(changed.changedParts).toEqual([before.main()])
    for (const part of Object.keys(before.parts).filter(part => part !== before.main())) expect(after.parts[part]).toEqual(before.parts[part])
  })

  it('preserves native image precision for alt-only edits and changes only explicitly resized axes', async () => {
    const inserted = await applyOfficeContent(await fixture(), { format: 'docx', operation: 'edit', edits: [{ type: 'insertImage', after: 0, name: 'precise.png', mime: 'image/png', base64: png, width: 40, height: 20 }] })
    const before = new OfficePackage(inserted.bytes), wp = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
    const xml = before.xml(before.main()), outer = descendants(xml, wp, 'extent')[0], inner = descendants(xml, NS.drawing, 'ext')[0]
    outer.setAttribute('cx', '1714500'); outer.setAttribute('cy', '857249')
    inner.setAttribute('cx', '1714001'); inner.setAttribute('cy', '857001'); before.write(before.main())
    const original = before.save(), image = inspect(original).paragraphs[1].images![0]
    expect(image).toMatchObject({ width: 47.63, height: 23.81 })
    const alt = await applyOfficeContent(original, { format: 'docx', operation: 'edit', edits: [{ type: 'imageSize', image: image.index, width: image.width, height: image.height, alt: 'Only alternative text' }] })
    const expected = new OfficePackage(original), expectedXml = expected.xml(expected.main())
    descendants(expectedXml, wp, 'docPr')[0].setAttribute('descr', 'Only alternative text')
    const after = new OfficePackage(alt.bytes), serialize = (node: Node) => new XMLSerializer().serializeToString(node)
    expect(serialize(after.xml(after.main()))).toBe(serialize(expectedXml))
    for (const part of Object.keys(before.parts).filter(part => part !== before.main())) expect(after.parts[part], part).toEqual(before.parts[part])
    const exact = await applyOfficeContent(original, { format: 'docx', operation: 'edit', edits: [{ type: 'imageSize', image: image.index, width: 1714500 / 36000, height: 857249 / 36000, alt: 'Only alternative text' }] })
    expect(serialize(new OfficePackage(exact.bytes).xml(before.main()))).toBe(serialize(expectedXml))
    const resized = await applyOfficeContent(alt.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'imageSize', image: image.index, width: 47.631, height: image.height }] })
    for (const extent of [descendants(expectedXml, wp, 'extent')[0], descendants(expectedXml, NS.drawing, 'ext')[0]]) extent.setAttribute('cx', '1714716')
    expect(serialize(new OfficePackage(resized.bytes).xml(before.main()))).toBe(serialize(expectedXml))
  })

  it('keeps a picture outside text hyperlinks and maps its exact text offset during edits', async () => {
    let bytes = (await applyOfficeContent(await fixture(), { format: 'docx', operation: 'edit', edits: [
      { type: 'insertImage', after: 0, name: 'middle.png', mime: 'image/png', base64: png, width: 10, height: 10 },
      { type: 'textStyle', index: 0, from: 2, to: 4, style: { bold: true } },
    ] })).bytes
    const pkg = new OfficePackage(bytes), xml = pkg.xml(pkg.main()), paragraphs = descendants(xml, NS.word, 'p'), imageRun = children(paragraphs[1], NS.word, 'r')[0]
    paragraphs[0].insertBefore(imageRun, children(paragraphs[0], NS.word, 'r')[1]); paragraphs[1].parentNode!.removeChild(paragraphs[1]); pkg.write(pkg.main()); bytes = pkg.save()
    const linked = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'hyperlink', index: 0, from: 0, to: 5, url: 'https://example.com' }] })
    const linkedPkg = new OfficePackage(linked.bytes), drawing = descendants(linkedPkg.xml(linkedPkg.main()), NS.word, 'drawing')[0]
    expect((drawing.parentNode!.parentNode as Element).localName).toBe('p')
    let state = EditorState.create({ doc: toWordEditorDocument(inspect(bytes)), plugins: [wordImagePlugin({})] })
    expect(wordImagePosition(state, 0)).toBe(3)
    const insertion = state.tr.insertText('X', 3); state = state.apply(insertion)
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(insertion) })).bytes
    expect(wordImagePosition(state, 0)).toBe(3); expect(inspect(bytes).paragraphs[0].images![0].offset).toBe(2)
    const replacement = state.tr.insertText('YZ', 2, 6); state = state.apply(replacement)
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(replacement) })).bytes
    expect(wordImagePosition(state, 0)).toBe(inspect(bytes).paragraphs[0].images![0].offset + 1)
    const paragraph = wordParagraphs(state.doc)[0], deletion = state.tr.delete(paragraph.from, paragraph.to); state = state.apply(deletion)
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(deletion) })).bytes
    expect(wordImagePosition(state, 0)).toBe(1); expect(inspect(bytes).paragraphs[0].images).toHaveLength(1)
  })
})
