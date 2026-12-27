import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { readDocxPaginationSafety } from '../../src/main/workbench/office/docxPaginationSafety'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { createDocx, editDocx, inspectDocx } from '../../src/main/workbench/office/docxContent'
import { toWordEditorDocument, wordEditorSchema } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { planWordPages, wordPaginationSettings, type WordPageGeometry, type WordPaginationInspection, type WordPaginationLayout } from '../../src/renderer/documentFiles/office/wordPaginationModel'
import { refreshWordPagination, wordPagination, wordPaginationKey } from '../../src/renderer/documentFiles/office/wordPaginationPlugin'
import { wordImagePlugin } from '../../src/renderer/documentFiles/office/wordImagePlugin'

const geometry: WordPageGeometry = { width: 200, height: 140, top: 20, bottom: 20, left: 20, right: 20, contentWidth: 160, contentHeight: 100, gap: 24 }
const block = (from: number, height: number, before = 0, after = 0) => ({ from, to: from + 10, height, before, after })
const editors: EditorView[] = []
afterEach(() => { editors.splice(0).forEach(view => { if (!view.isDestroyed) view.destroy() }); document.body.replaceChildren(); vi.restoreAllMocks() })

function inspection(): WordPaginationInspection {
  const mm = (pixels: number) => pixels * 25.4 / 96
  return { format: 'docx', paragraphs: ['Alpha', 'Beta', 'Gamma'].map((text, index) => ({ index, text, editable: true, structureEditable: true, paginationSafe: true })), tables: [],
    body: [0, 1, 2].map(index => ({ type: 'paragraph' as const, index })),
    sections: [{ index: 0, width: mm(200), height: mm(140), orientation: 'portrait', margins: { top: mm(20), bottom: mm(20), left: mm(20), right: mm(20) }, columns: { count: 1, space: 10, separator: false, editable: true } }] }
}
function fixture(withImage = false) {
  const frames = new Map<number, FrameRequestCallback>(); let frameId = 0, version = 'v1', enabled = true, suspended = false, scale = 1
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++frameId, callback); return frameId })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
  const value = inspection(), layouts: WordPaginationLayout[] = [], transactions: Transaction[] = [], heights = [40, 40, 40]
  if (withImage) value.paragraphs[1].images = [{ index: 0, name: 'inline.png', part: 'word/media/inline.png', width: 20, height: 10, offset: 4, dataUrl: 'data:image/png;base64,AA==' }]
  const host = document.createElement('div'); document.body.appendChild(host)
  const plugin = wordPagination({ read: () => ({ enabled, version, inspection: value, suspended }), changed: layout => layouts.push(layout) })
  let view!: EditorView
  const state = EditorState.create({ schema: wordEditorSchema, doc: toWordEditorDocument(value), plugins: [...(withImage ? [wordImagePlugin({})] : []), plugin] })
  view = new EditorView(host, { state, handleScrollToSelection: () => true, dispatchTransaction(transaction) { transactions.push(transaction); view.updateState(view.state.apply(transaction)) } }); editors.push(view)
  let duringMeasure: (() => void) | undefined
  const boxes = () => {
    const result = new Map<Element, { top: number; height: number }>(); let y = 0, after = 0, ordinal = 0
    for (const child of view.dom.children) {
      if (child.classList.contains('office-word-page-space')) { y += after; const height = Number.parseFloat((child as HTMLElement).style.height); result.set(child, { top: y, height }); y += height; after = 0; continue }
      const style = getComputedStyle(child), before = Number.parseFloat(style.marginTop) || 0
      y += Math.max(after, before); const height = heights[ordinal++] ?? 40
      result.set(child, { top: y, height }); y += height; after = Number.parseFloat(style.marginBottom) || 0
    }
    return { result, height: y + after }
  }
  const rect = (top: number, width: number, height: number) => ({ x: 0, y: 100 + top * scale, top: 100 + top * scale, left: 0, right: width * scale, bottom: 100 + (top + height) * scale, width: width * scale, height: height * scale, toJSON() { return this } })
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    const callback = duringMeasure; duringMeasure = undefined; callback?.()
    if (this === view.dom) return rect(0, 160, boxes().height)
    const box = boxes().result.get(this)
    return box ? rect(box.top, 160, box.height) : original.call(this)
  })
  const drain = () => { for (let pass = 0; frames.size && pass < 12; pass++) { const batch = [...frames.values()]; frames.clear(); batch.forEach(callback => callback(pass * 16)) } expect(frames.size, 'pagination must reach a stable frame without reflow polling').toBe(0) }
  return { view, value, plugin, heights, layouts, transactions, drain, frames, refresh: () => refreshWordPagination(view),
    setVersion: (next: string) => { version = next }, setEnabled: (next: boolean) => { enabled = next }, setSuspended: (next: boolean) => { suspended = next }, setScale: (next: number) => { scale = next }, duringMeasure: (callback: () => void) => { duringMeasure = callback } }
}

describe('bounded Word editing pagination', () => {
  it('fits whole blocks and computes exactly the remaining body plus margins and the page gap', () => {
    const result = planWordPages([block(0, 40), block(10, 40), block(20, 40)], geometry, 'v')
    expect(result.status).toBe('paginated'); expect(result.pages.map(page => [page.from, page.to, page.top])).toEqual([[0, 20, 0], [20, 30, 164]])
    expect(result.spaces).toEqual([{ pos: 20, height: 84, page: 1 }])
  })
  it('accounts for collapsed adjacent margins without consuming the next page top margin twice', () => {
    const result = planWordPages([block(0, 30, 5, 12), block(10, 35, 8, 7), block(20, 30, 10, 4)], geometry, 'v')
    expect(result.spaces).toEqual([{ pos: 20, height: 75, page: 1 }])
    // First page: 5 + 30 + max(12,8) + 35 + 7 = 89.
    // Gap: 100 - 89 + 20 + 24 + 20 = 75; next top margin stays 10.
  })
  it('keeps a supported paragraph chain together and lets an explicit break end the chain', () => {
    const blocks = [block(0, 65), { ...block(10, 20), keepNext: true }, block(20, 20)]
    expect(planWordPages(blocks, geometry, 'v').pages.map(page => page.from)).toEqual([0, 10])
    expect(planWordPages([{ ...block(0, 20), keepNext: true }, { ...block(10, 20), breakBefore: true }], geometry, 'v').pages.map(page => page.from)).toEqual([0, 10])
    expect(planWordPages([{ ...block(0, 20), breakBefore: true }], geometry, 'v').pages).toHaveLength(1)
  })
  it('falls back for long blocks, impossible keepNext groups and negative spacing', () => {
    for (const blocks of [[block(0, 101)], [{ ...block(0, 60), keepNext: true }, block(10, 60)], [block(0, 20, -1)]]) {
      const result = planWordPages(blocks, geometry, 'v'); expect(result.status).toBe('continuous'); expect(result.pages).toEqual([]); expect(result.spaces).toEqual([])
    }
  })
  it('refuses mixed sections, columns and complex page furniture before creating a page count', () => {
    const value = inspection(); expect(wordPaginationSettings(value)).toHaveProperty('geometry')
    expect(wordPaginationSettings({ ...value, sections: [...value.sections!, ...value.sections!] })).toHaveProperty('reason')
    expect(wordPaginationSettings({ ...value, sections: [{ ...value.sections![0], columns: { count: 2, space: 10, separator: false, editable: true } }] })).toHaveProperty('reason')
    expect(wordPaginationSettings({ ...value, sections: [{ ...value.sections![0], stories: [{ kind: 'header', variant: 'default', text: '', present: true, inherited: false, editable: false, active: true, pageNumber: false }] }] })).toHaveProperty('reason')
  })
  it('changes only decorations, preserves selection/doc identity and converges when its own gaps are measured again', () => {
    const f = fixture(), document = f.view.state.doc
    f.view.dispatch(f.view.state.tr.setSelection(TextSelection.create(f.view.state.doc, 2, 4)))
    const selection = f.view.state.selection.toJSON(); f.drain()
    expect(wordPaginationKey.getState(f.view.state)?.layout.pages).toHaveLength(2)
    expect(f.view.dom.querySelectorAll('.office-word-page-space')).toHaveLength(1)
    expect(f.view.state.doc).toBe(document); expect(f.view.state.selection.toJSON()).toEqual(selection)
    const count = f.transactions.length
    for (let index = 0; index < 4; index++) { f.refresh(); f.drain() }
    expect(f.transactions).toHaveLength(count); expect(f.transactions.every(transaction => transaction.steps.length === 0)).toBe(true)
    expect(wordPaginationKey.getState(f.view.state)?.layout.spaces[0].height).toBeCloseTo(84)
  })
  it('does not remove page breaks when fractional gap rounding accumulates down the document', () => {
    const f = fixture()
    f.heights.fill(60)
    f.setScale(1.02)
    f.drain()
    const spaces = f.view.dom.querySelectorAll<HTMLElement>('.office-word-page-space')
    expect(spaces).toHaveLength(2)
    // Each gap is individually within the 1px spacing tolerance, together they exceed it.
    for (const gap of spaces) gap.style.height = (parseFloat(gap.style.height) - 0.6) + 'px'
    const count = f.transactions.length
    f.refresh(); f.drain()
    expect(f.transactions).toHaveLength(count)
    expect(wordPaginationKey.getState(f.view.state)?.layout.pages).toHaveLength(3)
  })
  it('still switches to continuous editing for an unexpected local gap', () => {
    const f = fixture()
    const second = f.view.dom.querySelector<HTMLElement>('[data-paragraph-index="1"]')!
    const read = second.getBoundingClientRect.bind(second)
    second.getBoundingClientRect = () => {
      const box = read()
      return new DOMRect(box.x, box.y + 2, box.width, box.height)
    }
    f.drain()
    expect(wordPaginationKey.getState(f.view.state)?.layout.status).toBe('continuous')
    expect(wordPaginationKey.getState(f.view.state)?.layout.reason).toContain('间距')
  })
  it('normalizes CSS zoom without changing pagination, document or selection', () => {
    const f = fixture(); f.drain(); const initial = wordPaginationKey.getState(f.view.state)!.layout, document = f.view.state.doc
    f.setScale(2); f.refresh(); f.drain(); expect(wordPaginationKey.getState(f.view.state)!.layout).toEqual(initial); expect(f.view.state.doc).toBe(document)
    f.setScale(.75); f.refresh(); f.drain(); expect(wordPaginationKey.getState(f.view.state)!.layout).toEqual(initial)
  })
  it('ignores PM source-less cursor separators while measuring a decoded real inline image', () => {
    const f = fixture(true), document = f.view.state.doc
    const image = f.view.dom.querySelector<HTMLImageElement>('.office-word-inline-image img')!
    Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 80 } })
    // JSDOM has no Chrome cursor hack. Reproduce the source-less PM auxiliary
    // image observed beside the real widget in the failed Electron trace.
    const separator = window.document.createElement('img'); separator.className = 'ProseMirror-separator'; separator.alt = ''
    image.closest('p')!.appendChild(separator)
    expect(separator.complete).toBe(true); expect(separator.naturalWidth).toBe(0)
    f.drain()
    expect(f.layouts.some(layout => layout.status === 'continuous')).toBe(false)
    expect(wordPaginationKey.getState(f.view.state)!.layout.status).toBe('paginated')
    expect(f.view.state.doc).toBe(document)
    expect(f.transactions.every(transaction => transaction.steps.length === 0)).toBe(true)
  })
  it('remeasures real image load/error events without accepting an undecoded or broken image', () => {
    const f = fixture(true), image = f.view.dom.querySelector<HTMLImageElement>('.office-word-inline-image img')!
    let complete = false, naturalWidth = 0
    Object.defineProperties(image, { complete: { get: () => complete }, naturalWidth: { get: () => naturalWidth } })
    f.drain(); expect(wordPaginationKey.getState(f.view.state)!.layout.status).toBe('waiting')
    complete = true; image.dispatchEvent(new Event('error')); f.drain()
    expect(wordPaginationKey.getState(f.view.state)!.layout.status).toBe('continuous')
    expect(wordPaginationKey.getState(f.view.state)!.layout.reason).toContain('图片暂未能完整显示')
    naturalWidth = 80; image.dispatchEvent(new Event('load')); f.drain()
    expect(wordPaginationKey.getState(f.view.state)!.layout.status).toBe('paginated')
    expect(f.transactions.every(transaction => transaction.steps.length === 0)).toBe(true)
  })
  it.each(['composition', 'pointer', 'busy'] as const)('defers %s reflow and applies one fresh layout after the operation', mode => {
    const f = fixture(); f.drain(); const count = f.transactions.length
    if (mode === 'composition') f.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    if (mode === 'pointer') f.view.dom.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    if (mode === 'busy') f.setSuspended(true)
    f.heights[0] = 55; f.refresh(); f.drain(); expect(f.transactions).toHaveLength(count)
    if (mode === 'pointer') { window.dispatchEvent(new Event('blur')); f.drain(); expect(f.transactions).toHaveLength(count) }
    if (mode === 'composition') f.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    if (mode === 'pointer') window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }))
    if (mode === 'busy') { f.setSuspended(false); f.refresh() }
    f.drain(); expect(wordPaginationKey.getState(f.view.state)!.layout.spaces[0].height).toBeCloseTo(69)
    expect(f.transactions.every(transaction => transaction.steps.length === 0)).toBe(true)
  })
  it('discards a measurement when the source version changes during DOM reads', () => {
    const f = fixture(); f.duringMeasure(() => f.setVersion('v2')); f.drain()
    expect(f.layouts.filter(layout => layout.status === 'paginated').every(layout => layout.version === 'v2')).toBe(true)
    expect(wordPaginationKey.getState(f.view.state)!.layout.version).toBe('v2')
  })
  it('retains one real text transaction while reflow metadata adds no document operation', () => {
    const f = fixture(); f.drain(); f.setVersion('v2')
    f.view.dispatch(f.view.state.tr.insertText(' edit', 2)); f.heights[0] = 50; f.drain()
    expect(f.transactions.filter(transaction => transaction.docChanged)).toHaveLength(1)
    expect(f.view.state.doc.firstChild!.textContent).toBe('A editlpha')
    expect(wordPaginationKey.getState(f.view.state)!.layout.pending).toBeUndefined()
  })
  it('clears old pages on inspection reset and never treats an unknown paragraph as layout-safe', () => {
    const f = fixture(); f.drain(); f.value.paragraphs[1].paginationSafe = false; f.setVersion('v2')
    const document = toWordEditorDocument(f.value)
    f.view.updateState(EditorState.create({ schema: wordEditorSchema, doc: document, plugins: [f.plugin] })); f.drain()
    expect(wordPaginationKey.getState(f.view.state)!.layout.status).toBe('continuous'); expect(f.view.dom.querySelectorAll('.office-word-page-space')).toHaveLength(0)
    expect(f.view.state.doc).toBe(document)
  })
  it('turns pagination off without writing and cancels queued work on teardown', () => {
    const f = fixture(); f.drain(); const document = f.view.state.doc
    f.setEnabled(false); f.refresh(); f.drain(); expect(f.view.dom.querySelectorAll('.office-word-page-space')).toHaveLength(0); expect(f.view.state.doc).toBe(document)
    f.refresh(); expect(f.frames.size).toBe(1); f.view.destroy(); expect(f.frames.size).toBe(0)
    expect(f.transactions.every(transaction => !transaction.docChanged)).toBe(true)
  })
})

describe('native paragraph pagination facts are conservative and read-only', () => {
  const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
  function source(content: string) {
    const xml = new DOMParser().parseFromString(`<w:document xmlns:w="${NS.word}" xmlns:wp="${WP}" xmlns:a="${NS.drawing}" xmlns:pic="${PIC}" xmlns:r="${NS.officeRelationship}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>${content}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`, 'application/xml')
    const body = descendants(xml, NS.word, 'body')[0], paragraphs = descendants(body, NS.word, 'p')
    return { xml, body, paragraphs }
  }
  it('qualifies represented text/list formatting without changing any XML', () => {
    const f = source('<w:p><w:pPr><w:keepNext/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Text</w:t></w:r></w:p>'), serializer = new XMLSerializer(), before = serializer.serializeToString(f.xml)
    expect(readDocxPaginationSafety(f.body, new Map()).get(f.paragraphs[0])).toBe(true)
    expect(serializer.serializeToString(f.xml)).toBe(before)
  })
  it('qualifies an actual ordinary OOXML package, preserves its bytes, and refuses an activated East Asian document grid', async () => {
    const bytes = await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Ordinary text' }, { type: 'table', rows: [['A', 'B'], ['C', 'D']] }] })
    const pkg = new OfficePackage(bytes), value = inspectDocx(pkg)
    expect(value.paragraphs.every(paragraph => paragraph.paginationSafe === true)).toBe(true)
    expect(pkg.changed.size).toBe(0); expect(pkg.save()).toEqual(bytes)
    const body = descendants(pkg.xml(pkg.main()), NS.word, 'body')[0], grid = descendants(body, NS.word, 'docGrid')[0]
    expect(grid).toBeDefined(); grid.setAttributeNS(NS.word, 'w:type', 'lines')
    expect([...readDocxPaginationSafety(body, new Map()).values()].every(value => !value)).toBe(true)
  })
  it('checks the actual style inheritance and settings parts instead of guessing from a plain paragraph body', async () => {
    const bytes = await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Styled text' }, { type: 'table', rows: [['Cell']] }] })
    const pkg = new OfficePackage(bytes), styles = pkg.xml('word/styles.xml'), normal = descendants(styles, NS.word, 'style').find(style => style.getAttributeNS(NS.word, 'default') === '1' && style.getAttributeNS(NS.word, 'type') === 'paragraph')!
    const properties = styles.createElementNS(NS.word, 'w:pPr'), frame = styles.createElementNS(NS.word, 'w:framePr'); properties.appendChild(frame); normal.appendChild(properties)
    expect(inspectDocx(pkg).paragraphs[0].paginationSafe).toBe(false); normal.removeChild(properties)
    const basedOn = styles.createElementNS(NS.word, 'w:basedOn'); basedOn.setAttributeNS(NS.word, 'w:val', normal.getAttributeNS(NS.word, 'styleId')!); normal.appendChild(basedOn)
    expect(inspectDocx(pkg).paragraphs[0].paginationSafe).toBe(false); normal.removeChild(basedOn)
    const settings = pkg.xml('word/settings.xml'), mirror = settings.createElementNS(NS.word, 'w:mirrorMargins'); settings.documentElement.appendChild(mirror)
    expect(inspectDocx(pkg).paragraphs[0].paginationSafe).toBe(false); mirror.setAttributeNS(NS.word, 'w:val', '0')
    expect(inspectDocx(pkg).paragraphs[0].paginationSafe).toBe(true)
    const tableStyle = styles.createElementNS(NS.word, 'w:style'); tableStyle.setAttributeNS(NS.word, 'w:type', 'table'); tableStyle.setAttributeNS(NS.word, 'w:styleId', 'FloatingTable')
    const tableProperties = styles.createElementNS(NS.word, 'w:tblPr'); tableProperties.appendChild(styles.createElementNS(NS.word, 'w:tblpPr')); tableStyle.appendChild(tableProperties); styles.documentElement.appendChild(tableStyle)
    const main = pkg.xml(pkg.main()), table = descendants(main, NS.word, 'tbl')[0], reference = main.createElementNS(NS.word, 'w:tblStyle'); reference.setAttributeNS(NS.word, 'w:val', 'FloatingTable')
    descendants(table, NS.word, 'tblPr')[0].appendChild(reference)
    expect(inspectDocx(pkg).paragraphs.map(paragraph => paragraph.paginationSafe)).toEqual([true, false])
    expect(pkg.changed.size).toBe(0); expect(pkg.save()).toEqual(bytes)
  })
  it('qualifies the supported title/list/inline-image/table fixture used by the real GUI acceptance', async () => {
    const pkg = new OfficePackage(await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', heading: 'title', text: 'Title' }, { type: 'paragraph', text: 'List' }, { type: 'table', rows: [['A', 'B']] }] }))
    editDocx(pkg, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraphStyle', index: 1, style: { list: 'decimal', keepNext: true } }, { type: 'insertImage', after: 1, name: 'inline.png', mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cLZsAAAAASUVORK5CYII=', width: 40, height: 20 }] })
    expect(inspectDocx(new OfficePackage(pkg.save())).paragraphs.map(paragraph => ({ text: paragraph.text, safe: paragraph.paginationSafe }))).toEqual(['Title', 'List', '', 'A', 'B'].map(text => ({ text, safe: true })))
  })
  it.each(['<w:r><w:drawing><wp:anchor/></w:drawing></w:r>', '<m:oMath/>', '<w:r><w:fldChar w:fldCharType="begin"/></w:r>', '<w:pPr><w:framePr/></w:pPr><w:r><w:t>Frame</w:t></w:r>', '<w:ins><w:r><w:t>Tracked</w:t></w:r></w:ins>', '<w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden</w:t></w:r>'])('refuses an opaque or unrepresented paragraph subtree %s', content => {
    const f = source(`<w:p>${content}</w:p>`); expect(readDocxPaginationSafety(f.body, new Map()).get(f.paragraphs[0])).toBe(false)
  })
  it('refuses line-unit/exact spacing, character-unit indents and unknown table properties instead of declaring their projection safe', () => {
    for (const property of ['<w:spacing w:beforeLines="200"/>', '<w:spacing w:line="240" w:lineRule="exact"/>', '<w:spacing w:line="240" w:lineRule="atLeast"/>', '<w:spacing w:beforeAutospacing="1"/>', '<w:ind w:leftChars="100"/>', '<w:ind w:left="100" w:unknown="1"/>']) {
      const f = source(`<w:p><w:pPr>${property}</w:pPr><w:r><w:t>Text</w:t></w:r></w:p>`); expect(readDocxPaginationSafety(f.body, new Map()).get(f.paragraphs[0]), property).toBe(false)
    }
    const accepted = source('<w:p><w:pPr><w:spacing w:before="120" w:after="80" w:line="300" w:lineRule="auto" w:beforeAutospacing="0"/><w:ind w:left="360" w:hanging="120"/></w:pPr><w:r><w:t>Text</w:t></w:r></w:p>')
    expect(readDocxPaginationSafety(accepted.body, new Map()).get(accepted.paragraphs[0])).toBe(true)
    for (const property of ['<w:unrepresentedSetting/>', '<w:tcBorders><w:unknownBorder/></w:tcBorders>']) {
      const table = source(`<w:tbl><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid><w:tr><w:tc><w:tcPr>${property}</w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`)
      expect(readDocxPaginationSafety(table.body, new Map()).get(table.paragraphs[0])).toBe(false)
    }
  })
  it('requires all drawings to be resolved ordinary inline pictures, including a mixed inline/floating paragraph', () => {
    const picture = '<w:r><w:drawing><wp:inline><wp:extent cx="1440000" cy="720000"/><a:graphic><a:graphicData uri="' + PIC + '"><pic:pic><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    const f = source(`<w:p>${picture}</w:p><w:p>${picture}<w:r><w:drawing><wp:anchor/></w:drawing></w:r></w:p>`)
    const image = { index: 0, name: 'photo.png', part: 'word/media/photo.png', width: 40, height: 20, offset: 0, dataUrl: 'data:image/png;base64,AA==' }
    const facts = readDocxPaginationSafety(f.body, new Map(f.paragraphs.map(paragraph => [paragraph, [image]])))
    expect(facts.get(f.paragraphs[0])).toBe(true); expect(facts.get(f.paragraphs[1])).toBe(false)
    expect(readDocxPaginationSafety(f.body, new Map()).get(f.paragraphs[0])).toBe(false)
  })
})
