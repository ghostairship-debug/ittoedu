import { expect, it } from 'vitest'
import { changeFlowTableStructure } from '../../src/core/tools/flowTableContentOperations'
import { documentBlockSchema, plainDocumentText, type DocumentTable, type FlowTextContent } from '../../src/shared/document/content'
import { alignFlowBlocks, blockHtml } from '../../src/shared/document/html'
import { replaceDocumentText } from '../../src/shared/document/textInteraction'
import { htmlTable, readTable, tableSource } from '../helpers/markdownTable'

const context = { assets: {}, packageName: (id: string) => id }
const values = (data: DocumentTable) => data.rows.map(row => data.columns.map(column => plainDocumentText(row.cells[column.id])))
const text = (value: string): FlowTextContent => ({ inlines: [{ type: 'text', text: value }] })
const header = '<tr><th>题目</th><th>数量</th></tr>'
const first = '<tr><td>甲</td><td>3</td></tr>'
const second = '<tr><td>乙</td><td>4</td></tr>'

function rebind(source: DocumentTable, html: string) {
  const { blocks, unresolved } = alignFlowBlocks([htmlTable(html)], [source], context)
  expect(unresolved).toEqual([])
  const result = blocks[0]
  if (result.type !== 'table') throw new Error('Expected table')
  return result
}

it('creates a rectangular table with independent header and stable row and column IDs', () => {
  const table = htmlTable(header + first + second)
  expect(values(table)).toEqual([['甲', '3'], ['乙', '4']])
  expect(table.columns.map(column => plainDocumentText(column.header))).toEqual(['题目', '数量'])
  expect(new Set([...table.columns, ...table.rows].map(item => item.id)).size).toBe(4)
  expect(readTable(tableSource(table))).toEqual(table)
})

it('rejects missing cells and duplicate column identities in canonical data', () => {
  const table = htmlTable(header + first)
  const broken = structuredClone(table)
  delete broken.rows[0].cells[broken.columns[1].id]
  expect(documentBlockSchema.safeParse(broken).success).toBe(false)
  expect(documentBlockSchema.safeParse({ ...table, columns: [table.columns[0], table.columns[0]] }).success).toBe(false)
})

it('keeps existing row and column identities, rich cells and captions when growing the body', () => {
  const table = htmlTable('<caption>样本</caption>' + header + first.replace('甲', '<strong>甲</strong>') + second)
  const before = structuredClone(table)
  const added = changeFlowTableStructure(table, { kind: 'insert-row', afterId: table.rows[1].id })
  const changed = changeFlowTableStructure(added, { kind: 'insert-column', afterId: table.columns[1].id })
  expect(changed.columns.slice(0,2)).toEqual(table.columns)
  expect(changed.rows.slice(0,2).map(item => item.id)).toEqual(table.rows.map(item => item.id))
  expect(changed.rows[0].cells[table.columns[0].id]).toEqual(table.rows[0].cells[table.columns[0].id])
  expect(changed.caption).toEqual(table.caption)
  expect(values(changed)).toEqual([['甲','3',''], ['乙','4',''], ['','','']])
  expect(table).toEqual(before)
})

it('keeps an unchanged merge but exposes new text when a previously covered cell becomes independent', () => {
  const merged = '<tr><td colspan="2">甲</td></tr>'
  const table = htmlTable(header + merged + merged.replace('甲', '乙'))
  const changed = rebind(table, header + merged + '<tr><td>新乙</td><td>可见正文</td></tr>')
  expect(changed.merges).toEqual([table.merges![0]])
  expect(values(changed)).toEqual([['甲', ''], ['新乙', '可见正文']])
  expect(blockHtml(changed, context)).toContain('可见正文')
})

it('preserves a spanning heading in the physical grid without shifting later body cells', () => {
  const table = htmlTable('<thead><tr><th colspan="2">两列</th></tr></thead>' + first)
  expect(table.headerEnabled).toBe(false)
  expect(values(table)).toEqual([['两列', ''], ['甲', '3']])
  expect(table.merges).toEqual([{ rowIds: [table.rows[0].id], columnIds: table.columns.map(c => c.id) }])
})

it('changes the header display independently of row content and reuses untouched column IDs', () => {
  const table = htmlTable(header + first)
  const changed = rebind(table, header.replace('题目', '新表头') + first)
  expect(changed.columns[1]).toEqual(table.columns[1])
  expect(changed.rows).toEqual(table.rows)
  const withoutHeader = htmlTable(first + second)
  expect(withoutHeader.headerEnabled).toBe(false)
  expect(values(withoutHeader)).toEqual([['甲','3'],['乙','4']])
})

it('preserves formula and inline object identity when appending at an atom boundary', () => {
  const formula: FlowTextContent = { inlines: [{ type: 'math', formulaId: 'f', latex: 'x+y', accessibleText: 'x+y' }] }
  const component: FlowTextContent = { inlines: [{ type: 'component', instanceId: 'a', accessibleText: 'abc' }, { type: 'text', text: 'DEF' }] }
  for (const [value, expected] of [[formula,'x+yZ'], [component,'abcZDEF']] as const) {
    const appended = replaceDocumentText(value, 1, 1, text('Z'))
    expect(appended.inlines[0]).toEqual(value.inlines[0])
    expect(plainDocumentText(appended)).toBe(expected)
  }
})
