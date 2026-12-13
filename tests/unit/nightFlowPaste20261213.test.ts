import { TextSelection } from 'prosemirror-state'
import { CellSelection, selectedRect } from 'prosemirror-tables'
import { afterEach, expect, it, vi } from 'vitest'
import { createLayoutEditor } from '../../src/renderer/document/editorSession'
import { fromEditorDocument, toEditorDocument } from '../../src/renderer/document/documentAdapter'
import { plainDocumentText, type DocumentBlock } from '../../src/shared/document/content'
import { emptyDocumentResources } from '../../src/shared/document/resources'

const text = (value: string) => ({ inlines: [{ type: 'text' as const, text: value }] })
const quote: DocumentBlock = { id: 'q', type: 'quote', content: text('前旧后'), citation: text('出处') }
let editor: ReturnType<typeof createLayoutEditor>
afterEach(() => editor.destroy())

function paste(block: DocumentBlock, key: string, html: string, offset: number | string = block.type === 'quote' ? 1 : 0, clipboardData?: { getData(type: string): string }) {
  const change = vi.fn(() => true), diagnostic = vi.fn()
  editor = createLayoutEditor(document.createElement('div'), {
    document: { content: { blocks: [block] }, resources: emptyDocumentResources() },
    revision: '1', presentation: 'flow', change, diagnostic, undo() {}, redo() {},
  })
  editor.setInputActive(true)
  const { view } = editor
  view.setProps({ handleScrollToSelection: () => true })
  let start = -1, endCell = -1
  view.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'slot') return
    if (node.attrs.key === key) start = pos + 1
    if (node.attrs.key === offset) endCell = pos - 1
  })
  expect(start).toBeGreaterThan(0)
  const selection = typeof offset === 'string' ? CellSelection.create(view.state.doc, start - 2, endCell)
    : TextSelection.create(view.state.doc, start + offset, start + offset + 1)
  view.dispatch(view.state.tr.setSelection(selection))
  const event = new Event('paste', { cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData ?? { getData: (type: string) => type === 'text/html' ? html : '' } })
  view.pasteHTML(html, event as ClipboardEvent)
  return { change, diagnostic, blocks: fromEditorDocument(view.state.doc).blocks }
}

it('keeps list entries, blank paragraphs and adjacent rich runs separate in a quote body', () => {
  const result = paste(quote, 'content', '<ul><li><b>甲</b>乙</li><li>丙</li></ul><p></p><p>丁</p>')
  expect(result.blocks).toMatchObject([{ id: 'q', citation: text('出处'), content: { inlines: [
    { text: '前' }, { text: '甲', style: { bold: true } }, { text: '乙\n丙\n\n丁后' },
  ] } }])
  expect(result.diagnostic).not.toHaveBeenCalled()
  expect(result.change).toHaveBeenCalledOnce()
})

it('keeps the original selection when the clipboard only contains a block divider', () => {
  const result = paste(quote, 'content', '<hr>')
  expect(result.blocks).toEqual([quote])
  expect(result.change).not.toHaveBeenCalled()
  expect(result.diagnostic).toHaveBeenCalledOnce()
})

const grid: Extract<DocumentBlock, { type: 'table' }> = { id: 'grid', type: 'table', headerEnabled: false,
  columns: [{ id: 'x', header: text('X') }, { id: 'y', header: text('Y') }],
  rows: ['a', 'b', 'c'].map(id => ({ id, cells: { x: text(id), y: text(id.toUpperCase()) } })),
}
it.each([
  '<tr><td><b>甲</b></td><td>乙</td></tr>',
  '<tr><th scope="row"><b>甲</b></th><td>乙</td></tr>',
  '<thead><tr><th><b>甲</b></th><th>乙</th></tr></thead>',
])('routes a pasted HTML grid through the table editor, leaving the following row intact for %s', first => {
  const result = paste(grid, 'cell:["a","x"]', `<table>${first}<tr><td>丙</td><td>丁</td></tr></table>`)
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.rows.map(row => [row.id, plainDocumentText(row.cells.x), plainDocumentText(row.cells.y)])).toEqual([
    ['a', '甲', '乙'], ['b', '丙', '丁'], ['c', 'c', 'C'],
  ])
  expect(table.rows[0].cells.x.inlines[0].style).toMatchObject({ bold: true })
  expect(result.diagnostic).not.toHaveBeenCalled()
  expect(result.change).toHaveBeenCalledOnce()
})

it('applies a merged cell without retaining the previous covered text', () => {
  const original = structuredClone(grid)
  const result = paste(grid, 'cell:["a","x"]', '<table><tr><td colspan="2">合并</td></tr></table>')
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.merges).toEqual([{ rowIds: ['a'], columnIds: ['x', 'y'] }])
  expect(table.rows[0].cells).toEqual({ x: text('合并'), y: { inlines: [] } })
  expect(table.rows.slice(1)).toEqual(original.rows.slice(1))
  expect(grid).toEqual(original)
  expect(result.change).toHaveBeenCalledOnce()
  expect(result.diagnostic).not.toHaveBeenCalled()
})

it('replaces only selected text when pasting a single HTML cell', () => {
  const source = structuredClone(grid)
  source.rows[0].cells.x = text('前旧后')
  const result = paste(source, 'cell:["a","x"]', '<table><tr><td><b>新</b></td></tr></table>', 1)
  expect(result.blocks[0]).toMatchObject({ rows: [
    { cells: { x: { inlines: [{ text: '前' }, { text: '新', style: { bold: true } }, { text: '后' }] }, y: text('A') } },
    ...grid.rows.slice(1),
  ] })
  expect(result.diagnostic).not.toHaveBeenCalled()
})

it('keeps independent headers consistent in the editor and in the reloaded body', () => {
  const result = paste({ ...grid, headerEnabled: true }, 'column:x', '<table><tr><td colspan="2">新标题</td></tr></table>')
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.columns.map(c => plainDocumentText(c.header))).toEqual(['新标题', ''])
  expect(table.rows).toEqual(grid.rows)
  expect(result.diagnostic).toHaveBeenCalledWith(expect.stringContaining('合并'))
  const reloaded = toEditorDocument({ blocks: result.blocks })
  expect(editor.view.state.doc.firstChild!.firstChild!.firstChild!.childCount).toBe(2)
  expect(reloaded.firstChild!.firstChild!.firstChild!.childCount).toBe(2)
  expect(fromEditorDocument(reloaded).blocks).toEqual(result.blocks)
})

it.each([2, 3])('limits a rowspan ending at the bottom right to the pasted grid in a %i-column target', width => {
  const source = structuredClone(grid)
  if (width === 3) {
    source.columns.push({ id: 'z', header: text('Z') })
    source.rows.forEach(row => { row.cells.z = text('保留') })
  }
  const result = paste(source, 'cell:["a","x"]', '<table><tr><td>甲</td><td rowspan="2">乙</td></tr><tr><td>丙</td></tr></table>')
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.rows.map(row => [plainDocumentText(row.cells.x), plainDocumentText(row.cells.y)])).toEqual([
    ['甲', '乙'], ['丙', ''], ['c', 'C'],
  ])
  expect(selectedRect(editor.view.state)).toMatchObject({ left: 0, top: 0, right: 2, bottom: 2 })
  expect(table.merges).toEqual([{ rowIds: ['a', 'b'], columnIds: ['y'] }])
  expect(result.diagnostic).not.toHaveBeenCalled()
  expect(result.change).toHaveBeenCalledOnce()
  expect(fromEditorDocument(toEditorDocument({ blocks: result.blocks })).blocks).toEqual(result.blocks)
  if (width === 3) {
    const { view } = editor
    expect(table.rows.map(row => row.cells.z)).toEqual(source.rows.map(row => row.cells.z))
    view.someProp('handleKeyDown', fn => fn(view, new KeyboardEvent('keydown', { key: 'Delete' })))
    const [cleared] = fromEditorDocument(view.state.doc).blocks
    if (cleared.type !== 'table') throw new Error('Expected table')
    expect(plainDocumentText(cleared.rows[0].cells.x)).toBe('')
    expect(cleared.rows.map(row => row.cells.z)).toEqual(source.rows.map(row => row.cells.z))
  }
})

it('keeps body merges when the last cell is selectable', () => {
  const result = paste(grid, 'cell:["a","x"]', '<table><tr><td rowspan="2">甲</td><td>乙</td></tr><tr><td>丙</td></tr></table>')
  expect(result.blocks[0]).toMatchObject({ merges: [{ rowIds: ['a', 'b'], columnIds: ['x'] }] })
  expect(result.diagnostic).not.toHaveBeenCalled()
})

it.each([0, 2])('keeps cells beside a leading th with rowspan=%i in the correct column and row group', span => {
  const result = paste(grid, 'cell:["a","x"]', `<table>
    <tbody><tr><th rowspan="${span}">甲</th><th>乙</th></tr><tr><td>丙</td></tr></tbody>
    <tbody><tr><td>丁</td><td>戊</td></tr></tbody></table>`)
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.rows.map(row => [plainDocumentText(row.cells.x), plainDocumentText(row.cells.y)])).toEqual([
    ['甲', '乙'], ['', '丙'], ['丁', '戊'],
  ])
  expect(table.merges).toEqual([{ rowIds: ['a', 'b'], columnIds: ['x'] }])
  expect(result.change).toHaveBeenCalledOnce()
})

it('preserves a merged top row in the table body without writing over a later row', () => {
  const result = paste(grid, 'cell:["a","x"]', '<table><thead><tr><th colspan="2">标题</th></tr></thead><tbody><tr><td>一</td><td>二</td></tr></tbody></table>')
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.merges).toEqual([{ rowIds: ['a'], columnIds: ['x', 'y'] }])
  expect(table.rows.map(row => [plainDocumentText(row.cells.x), plainDocumentText(row.cells.y)])).toEqual([
    ['标题', ''], ['一', '二'], ['c', 'C'],
  ])
})

it('clears covered text when copying merged cells into another version with identical row and column IDs', () => {
  paste(grid, 'cell:["a","x"]', '<table><tr><td colspan="2">合并</td></tr></table>')
  const values = new Map<string, string>()
  const clipboardData = { getData: (key: string) => values.get(key) ?? '', setData: (key: string, value: string) => values.set(key, value) }
  editor.view.dom.dispatchEvent(Object.assign(new Event('copy', { cancelable: true }), { clipboardData }))
  expect(values.has('application/x-cw-document-slice')).toBe(true)
  editor.destroy()
  const result = paste(structuredClone(grid), 'cell:["a","x"]', '<span>合并</span>', 0, clipboardData)
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.rows[0].cells).toEqual({ x: text('合并'), y: { inlines: [] } })
  expect(table.merges).toEqual([{ rowIds: ['a'], columnIds: ['x', 'y'] }])
  expect(result.diagnostic).not.toHaveBeenCalled()
  expect(result.change).toHaveBeenCalledOnce()
})

it('does not select the next column after copying a merged area through the internal clipboard', () => {
  const source = structuredClone(grid)
  source.columns.push({ id: 'z', header: text('Z') })
  source.rows.forEach(row => { row.cells.z = text('邻栏') })
  const result = paste(source, 'cell:["a","x"]', '<table><tr><td>甲</td><td rowspan="2">乙</td></tr><tr><td>丙</td></tr></table>')
  const { view } = editor
  const values = new Map<string, string>()
  const clipboardData = { getData: (key: string) => values.get(key) ?? '', setData: (key: string, value: string) => values.set(key, value) }
  const copy = Object.assign(new Event('copy', { cancelable: true }), { clipboardData })
  view.dom.dispatchEvent(copy)
  expect(values.has('application/x-cw-document-slice')).toBe(true)
  let start = -1
  view.state.doc.descendants((node, pos) => { if (node.attrs.key === 'cell:["b","x"]') start = pos + 1 })
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start)))
  const event = new Event('paste', { cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  view.pasteHTML('<span>甲乙丙</span>', event as ClipboardEvent)
  expect(result.diagnostic).not.toHaveBeenCalled()
  expect(selectedRect(view.state)).toMatchObject({ left: 0, top: 1, right: 2, bottom: 3 })
  expect(fromEditorDocument(view.state.doc).blocks[0]).toMatchObject({ merges: [{ rowIds: ['b', 'c'], columnIds: ['y'] }] })
  view.someProp('handleKeyDown', fn => fn(view, new KeyboardEvent('keydown', { key: 'Delete' })))
  const [table] = fromEditorDocument(view.state.doc).blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.rows.map(row => row.cells.z)).toEqual(source.rows.map(row => row.cells.z))
})

it.each([4, 3, 5])('tiles a 2-row merge over %i selected rows without losing complete merges or touching the next row', height => {
  const source = structuredClone(grid)
  source.rows.push(...['d', 'e', 'f'].map(id => ({ id, cells: { x: text(id), y: text(id.toUpperCase()) } })))
  const result = paste(source, 'cell:["a","x"]', '<table><tr><td rowspan="2">甲</td><td>乙</td></tr><tr><td>丙</td></tr></table>',
    `cell:["${source.rows[height - 1].id}","y"]`)
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.merges).toEqual([{ rowIds: ['a', 'b'], columnIds: ['x'] }, { rowIds: ['c', 'd'], columnIds: ['x'] }].slice(0, Math.floor(height / 2)))
  expect(table.rows.slice(0, height).map(row => [plainDocumentText(row.cells.x), plainDocumentText(row.cells.y)])).toEqual(
    Array.from({ length: height }, (_, i) => i % 2 ? ['', '丙'] : ['甲', '乙']))
  expect(table.rows.slice(height)).toEqual(source.rows.slice(height))
  expect(selectedRect(editor.view.state)).toMatchObject({ left: 0, top: 0, right: 2, bottom: height })
  expect(result.diagnostic).not.toHaveBeenCalled()
})

it('checks the actual bottom-right cell when a selection clips the source width', () => {
  const result = paste(grid, 'cell:["a","x"]', '<table><tr><td rowspan="2">甲</td><td>乙</td></tr><tr><td>丙</td></tr></table>', 'cell:["b","x"]')
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.rows.map(row => [plainDocumentText(row.cells.x), plainDocumentText(row.cells.y)])).toEqual([
    ['甲', 'A'], ['', 'B'], ['c', 'C'],
  ])
  expect(selectedRect(editor.view.state)).toMatchObject({ left: 0, top: 0, right: 1, bottom: 2 })
  expect(table.merges).toEqual([{ rowIds: ['a', 'b'], columnIds: ['x'] }])
  expect(result.diagnostic).not.toHaveBeenCalled()
})

it('splits an existing rowspan at the paste edge without moving the following cells', () => {
  const source = structuredClone(grid)
  source.merges = [{ rowIds: ['a', 'b'], columnIds: ['x'] }]
  source.rows[1].cells.x = { inlines: [] }
  const result = paste(source, 'cell:["a","x"]', '<table><tr><td>甲</td><td>乙</td></tr></table>')
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.columns).toEqual(source.columns)
  expect(table.rows).toEqual([{ id: 'a', cells: { x: text('甲'), y: text('乙') } }, ...source.rows.slice(1)])
  expect(table.merges ?? []).toEqual([])
  expect(result.change).toHaveBeenCalledOnce()
  expect(result.diagnostic).not.toHaveBeenCalled()
  expect(selectedRect(editor.view.state)).toMatchObject({ left: 0, top: 0, right: 2, bottom: 1 })
})

it('splits only the header repeat when the same merged row is also pasted into the body', () => {
  const result = paste({ ...grid, headerEnabled: true }, 'column:x', '<table><tr><td colspan="2">标题</td></tr></table>', 'cell:["a","y"]')
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(table.columns.map(c => plainDocumentText(c.header))).toEqual(['标题', ''])
  expect(table.merges).toEqual([{ rowIds: ['a'], columnIds: ['x', 'y'] }])
  expect(table.rows[0].cells).toEqual({ x: text('标题'), y: { inlines: [] } })
  expect(table.rows.slice(1)).toEqual(grid.rows.slice(1))
  expect(result.change).toHaveBeenCalledOnce()
  expect(result.diagnostic).toHaveBeenCalledWith(expect.stringContaining('合并'))
  expect(fromEditorDocument(toEditorDocument({ blocks: result.blocks })).blocks).toEqual(result.blocks)
})

it('keeps the next column in place when two different merges cross the bottom of the paste', () => {
  const source = structuredClone(grid)
  source.columns.push({ id: 'z', header: text('Z') }, { id: 'w', header: text('W') })
  source.rows.forEach(row => { row.cells.z = text('第三列'); row.cells.w = text('保留' + row.id) })
  source.merges = [{ rowIds: ['b', 'c'], columnIds: ['x', 'y'] }, { rowIds: ['b', 'c'], columnIds: ['z'] }]
  source.rows[1].cells.y = { inlines: [] }
  for (const id of ['x', 'y', 'z']) source.rows[2].cells[id] = { inlines: [] }
  const result = paste(source, 'cell:["a","y"]', '<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>')
  const [table] = result.blocks
  if (table.type !== 'table') throw new Error('Expected table')
  expect(result.diagnostic).not.toHaveBeenCalled()
  expect(table.rows[2].cells.w).toEqual(text('保留c'))
  expect(table.rows[2].cells.z).toEqual({ inlines: [] })
  expect(table.rows[1].cells.x).toEqual(text('b'))
  expect(table.rows[1].cells.z).toEqual(text('4'))
  expect(selectedRect(editor.view.state)).toMatchObject({ left: 1, top: 0, right: 3, bottom: 2 })
})
