import { describe, expect, it } from 'vitest'
import { parseFlowHtml, alignFlowBlocks, blockHtml } from '../../src/shared/document/html'
import { createChartData } from '../../src/shared/nativeChartData'
import type { DocumentBlock, FlowTextContent } from '../../src/shared/document/content'
import { toEditorDocument, fromEditorDocument, renewEditorIdentities } from '../../src/renderer/document/documentAdapter'
import { createDocumentBlock } from '../../src/renderer/document/documentBlockCommands'
import { EditorState, TextSelection } from 'prosemirror-state'
import { splitBlock } from 'prosemirror-commands'

const text = (content: FlowTextContent) => content.inlines.map(inline => inline.type === 'text' ? inline.text : inline.type === 'math' ? inline.latex : inline.accessibleText).join('')
const context = { assets: { a: { id: 'a', path: 'assets/a.png', kind: 'image' as const }, b: { id: 'b', path: 'assets/b.png', kind: 'image' as const } }, packageName: () => '' }
const parsed = (html: string) => parseFlowHtml(html, context)

describe('HTML body and Markdown visual editing', () => {
  it('CA210 keeps every row of a multi-row header in the document table', () => {
    const [table] = parsed('<table><thead><tr><th>GROUP</th><th>VALUE</th></tr><tr><th>SUB-A</th><th>SUB-B</th></tr></thead><tbody><tr><td>A</td><td>B</td></tr></tbody></table>').blocks
    expect(table.type).toBe('table')
    if (table.type !== 'table') throw new Error('table')
    expect(table.rows.map(row => table.columns.map(col => text(row.cells[col.id])))).toEqual([['GROUP', 'VALUE'], ['SUB-A', 'SUB-B'], ['A', 'B']])
  })
  it('CA298 preserves mixed quote and callout text in DOM order', () => {
    const [quote, callout] = parsed('<blockquote>开头<p>中间</p><span>结尾</span></blockquote><aside><header>提示</header>首字<p>中心</p><span>尾字</span></aside>').blocks
    expect(quote.type === 'quote' && text(quote.content)).toBe('开头\n中间\n结尾')
    expect(callout.type === 'callout' && text(callout.body)).toBe('首字\n中心\n尾字')
  })
  it('CA314 commits a valid image inside quote content', () => {
    const next = parsed('<blockquote><p>正文<img src="assets/a.png"></p></blockquote>')
    expect(next.blocks.some(block => block.type === 'media' && block.assetId === 'a')).toBe(true)
  })
  it('CA334 carries a direct caption through a unique wrapped image', () => {
    const next = parsed('<figure><div><img src="assets/a.png" alt="关系图"></div><figcaption>关键说明</figcaption></figure>')
    const [media] = next.blocks
    expect(media.type === 'media' && text(media.caption!)).toBe('关键说明')
  })
  it('CA334 preserves text before and after a captioned wrapped media in source order', () => {
    const next = parsed('<figure><p>前文</p><div><img src="assets/a.png"></div><p>后文</p><figcaption>图注</figcaption></figure>')
    const blocks = next.blocks
    expect(blocks.map(block => block.type)).toEqual(['paragraph', 'media', 'paragraph'])
    expect(blocks[0].type === 'paragraph' && text(blocks[0].content)).toBe('前文')
    expect(blocks[1].type === 'media' && text(blocks[1].caption!)).toBe('图注')
    expect(blocks[2].type === 'paragraph' && text(blocks[2].content)).toBe('后文')
  })
  it('CA343 resolves rowspan zero only through the remaining row group', () => {
    const [table] = parsed('<table><tbody><tr><td rowspan="0">甲组</td><td>一</td></tr><tr><td>二</td></tr><tr><td>三</td></tr></tbody><tbody><tr><td>乙组</td><td>四</td></tr></tbody></table>').blocks
    if (table.type !== 'table') throw new Error('table')
    expect(table.rows.map(row => table.columns.map(col => text(row.cells[col.id])))).toEqual([['甲组', '一'], ['', '二'], ['', '三'], ['乙组', '四']])
    expect(table.merges?.[0].rowIds).toEqual(table.rows.slice(0, 3).map(row => row.id))
  })
  it('CA344 keeps the image identity and updates only the selected image source', () => {
    const before = parsed('<img src="assets/a.png">').blocks
    const after = alignFlowBlocks(parsed('<img src="assets/b.png">').blocks, before, context)
    expect(before[0]).toMatchObject({ type: 'media', assetId: 'a' })
    expect(after.blocks[0]).toMatchObject({ id: before[0].id, type: 'media', assetId: 'b' })
  })
  it('CA357 changes paragraph to heading in place, retaining identity and link', () => {
    const before = parsed('<p><a href="https://example.org">原文</a></p>').blocks
    const after = alignFlowBlocks(parsed('<h2><a href="https://example.org">原文</a></h2>').blocks, before, context)
    expect(after.blocks[0]).toMatchObject({ id: before[0].id, type: 'heading', level: 2,
      content: { inlines: [{ text: '原文', link: { href: 'https://example.org' } }] } })
  })
  it('CA365 retains opaque Markdown object identity in a section after a visual edit', () => {
    const section: DocumentBlock = { id: 'section', type: 'section', title: { inlines: [] }, collapsedByDefault: false,
      blocks: [{ id: 'opaque', type: 'course-instance', title: 'Existing file reference' }] }
    expect(fromEditorDocument(toEditorDocument({ blocks: [section] })).blocks[0]).toEqual(section)
  })
  it('CA378 maintains chart height and visible chart content after HTML import', () => {
    const block: DocumentBlock = { id: 'chart', type: 'chart', chart: createChartData(), height: 600 }
    const [restored] = parsed(blockHtml(block, context)).blocks
    expect(restored).toMatchObject({ type: 'chart', height: 600, chart: { title: block.chart.title, chartType: block.chart.chartType } })
  })
  it('CA282 maps CSS line height to the supported additional pixel gap and round trips zero', () => {
    const [block] = parsed('<p style="line-height:1.6">正文</p>').blocks
    expect(block).toMatchObject({ lineSpacing: 9.12 })
    for (const spacing of [0, 12, 20]) {
      const html = blockHtml({ id: 'p', type: 'paragraph', content: { inlines: [] }, lineSpacing: spacing }, { assets: {}, packageName: () => '' })
      expect(parsed(html).blocks[0]).toMatchObject({ lineSpacing: spacing })
    }
  })
  it('CA301 inherits paragraph font defaults and resolves child em against its parent', () => {
    const [block] = parsed('<p style="font-size:40px;color:red;font-weight:bold">甲<span style="font-size:0.5em;color:blue">乙</span></p>').blocks
    if (block.type !== 'paragraph') throw new Error('paragraph')
    expect(block.content.inlines).toMatchObject([{ text: '甲', style: { fontSize: 40, color: '#ff0000', bold: true } }, { text: '乙', style: { fontSize: 20, color: '#0000ff', bold: true } }])
  })
  it('CA315 explicit normal overrides strong and em defaults', () => {
    const [block] = parsed('<p><strong style="font-weight:normal">甲</strong><em style="font-style:normal">乙</em></p>').blocks
    if (block.type !== 'paragraph') throw new Error('paragraph')
    expect(block.content.inlines).toMatchObject([{ text: '甲', style: { bold: false } }, { text: '乙', style: { italic: false } }])
  })
  it('CA316 normalizes named foreground and highlight colors', () => {
    const [block] = parsed('<p><span style="color:red;background-color:yellow">红字黄底</span></p>').blocks
    if (block.type !== 'paragraph') throw new Error('paragraph')
    expect(block.content.inlines[0]).toMatchObject({ style: { color: '#ff0000', highlightColor: '#ffff00' } })
  })
  it('CA335 deleting observed alignment and gap clears only those presentation fields', () => {
    const before = parsed('<p style="text-align: center; line-height: 2; font-size: 37px">保留正文</p>').blocks
    const after = alignFlowBlocks(parsed('<p style="font-size: 37px">保留正文</p>').blocks, before, context).blocks[0]
    expect(after).toMatchObject({ id: before[0].id, content: { inlines: [{ text: '保留正文', style: { fontSize: 37 } }] } })
    expect(after).not.toHaveProperty('lineSpacing')
    expect(after).not.toHaveProperty('textAlign')
  })
  it('CA379 formula inherits supported font size and color, including explicit overrides', () => {
    const [block] = parsed('<p><span style="font-size:40px;color:red">文字<span class="math">\\(x\\)</span><span class="math" style="font-size:20px;color:blue">\\(y\\)</span></span></p>').blocks
    if (block.type !== 'paragraph') throw new Error('paragraph')
    expect(block.content.inlines.filter(inline => inline.type === 'math')).toMatchObject([{ style: { fontSize: 40, color: '#ff0000' } }, { style: { fontSize: 20, color: '#0000ff' } }])
  })
  it('CA290 preserves text defaults through actual PM paragraph splitting and canonical creation', () => {
    const textDefaults = { fontSize: 37, color: '#123456', bold: true }
    const doc = toEditorDocument({ blocks: [{ id: 'body', type: 'paragraph', textDefaults,
      content: { inlines: [{ type: 'text', text: 'ABCD' }] } }] })
    let state = EditorState.create({ doc, selection: TextSelection.create(doc, 3) })
    expect(splitBlock(state, transaction => { state = state.apply(transaction) })).toBe(true)
    const split = fromEditorDocument(renewEditorIdentities(state.doc, () => 'right'))
    expect(split.blocks).toMatchObject([{ id: 'body', textDefaults }, { id: 'right', textDefaults }])
  })
  it('CA313 commits a three-row table without a synthetic editable header when the header is disabled', () => {
    const block = createDocumentBlock('table')
    if (block.type !== 'table') throw new Error('table')
    block.headerEnabled = false
    const doc = toEditorDocument({ blocks: [block] })
    let rows = 0; doc.descendants(node => { if (node.type.name === 'table_row') rows++ })
    expect(rows).toBe(3)
    let target = -1; doc.descendants((node, pos) => { if (target < 0 && node.type.name === 'slot') target = pos + 1 })
    let state = EditorState.create({ doc }); state = state.apply(state.tr.insertText('首行', target))
    const [table] = fromEditorDocument(state.doc).blocks
    if (table.type !== 'table') throw new Error('table')
    expect(table.rows).toHaveLength(3)
    expect(text(table.rows[0].cells[table.columns[0].id])).toBe('首行')
  })
  it('CA347 preserves independent cell and header formatting in an editable table', () => {
    const block = createDocumentBlock('table')
    if (block.type !== 'table') throw new Error('table')
    block.columns[0].header = { inlines: [{ type: 'text', text: '表头', style: { bold: true } }] }
    block.rows[0].cells[block.columns[0].id] = { inlines: [{ type: 'text', text: '内容', style: { italic: true, color: '#123456', fontSize: 31 } }] }
    const [table] = fromEditorDocument(toEditorDocument({ blocks: [block] })).blocks
    expect(table).toEqual(block)
  })
})
