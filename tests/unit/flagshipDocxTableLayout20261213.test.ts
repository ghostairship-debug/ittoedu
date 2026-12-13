import { DOMSerializer } from 'prosemirror-model'
import { expect, it } from 'vitest'
import { officeContentSchemas } from '../../src/core/tools/OfficeContentTools'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { toWordEditorDocument } from '../../src/renderer/documentFiles/office/wordEditorModel'

const rows = [['近湾', '外岛', '总计'], ['95', '108', '203']]
const create = () => applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'table', rows }] })
const target = { type: 'tableCellStyle', table: 0, row: 0, column: 0 } as const
const line = { color: '0D2531', width: 0.75, style: 'single' } as const
const cut = { color: '137669', width: 1, style: 'dashed' } as const
function reopen(bytes: Uint8Array) {
  const inspection = inspectOfficeContent(bytes, 'docx')
  if (inspection.format !== 'docx') throw new Error('Expected Word')
  const table = inspection.body!.find(block => block.type === 'table')
  if (table?.type !== 'table') throw new Error('Expected table')
  const pkg = new OfficePackage(bytes)
  return { inspection, table, xml: descendants(pkg.xml(pkg.main()), NS.word, 'tbl')[0] }
}

it('applies the office.edit row height and alignment alongside fill and fixes the grid of an office.create table without tcW', async () => {
  const original = await create()
  const style = { ...target, fill: 'F6F0DB', height: 80, verticalAlign: 'center' } as const
  const content = { format: 'docx', edits: [style] }
  expect(officeContentSchemas['office.edit'].parse({ path: '调查材料.docx', content }).content).toEqual(content)
  expect(reopen(original.bytes).table.columnSizing).toMatchObject({ editable: false, convertible: true })
  const widths = [92, 40, 46]
  const saved = await applyOfficeContent(original.bytes, { format: 'docx', operation: 'edit', edits: [
    style, { type: 'tableColumnWidths', table: 0, widths, fixed: true },
  ] })
  const { inspection, table, xml } = reopen(saved.bytes)
  expect(inspection.tables[0]).toEqual(rows)
  expect(table.columnSizing).toMatchObject({ editable: true, widths })
  expect(table.cellProperties?.[0][0]).toMatchObject({ height: 79.99, heightRule: 'atLeast', verticalAlign: 'center', fill: 'F6F0DB' })
  expect(table.cellProperties?.[0][1]).toEqual({ colspan: 1, rowspan: 1, height: 79.99, heightRule: 'atLeast' })
  expect(table.cellProperties?.[1][0]).toEqual({ colspan: 1, rowspan: 1 })
  const twips = widths.map(mm => Math.round(mm * 1440 / 25.4))
  expect(descendants(xml, NS.word, 'tcW').map(node => Number(node.getAttributeNS(NS.word, 'w')))).toEqual([...twips, ...twips])
  expect(children(descendants(xml, NS.word, 'tcPr')[0], NS.word, '*').map(node => node.localName)).toEqual(['tcW', 'shd', 'vAlign'])
})

it('replaces an existing height only once per row and preserves other edges across saves and the editor projection', async () => {
  const original = await create()
  const first = await applyOfficeContent(original.bytes, { format: 'docx', operation: 'edit', edits: [
    { ...target, height: 10, rowCount: 2, columnCount: 2, verticalAlign: 'center', border: line },
  ] })
  const second = await applyOfficeContent(first.bytes, { format: 'docx', operation: 'edit', edits: [
    { ...target, height: 25.4, heightRule: 'exact', columnCount: 2, border: { ...cut, side: 'bottom' } },
    { ...target, fill: 'F6F0DB' },
  ] })
  const { xml, table, inspection } = reopen(second.bytes)
  expect(descendants(xml, NS.word, 'trHeight').map(node => [node.getAttributeNS(NS.word, 'val'), node.getAttributeNS(NS.word, 'hRule')]))
    .toEqual([['1440', 'exact'], ['567', 'atLeast']])
  const edges = descendants(xml, NS.word, 'tcBorders')[0]
  expect(children(edges, NS.word, '*').map(edge => [edge.localName, edge.getAttributeNS(NS.word, 'val'), edge.getAttributeNS(NS.word, 'sz')]))
    .toEqual([['top', 'single', '6'], ['left', 'single', '6'], ['bottom', 'dashed', '8'], ['right', 'single', '6']])
  expect(table.cellProperties?.[0][0]).toMatchObject({ borders: { top: line, bottom: cut, left: line, right: line }, verticalAlign: 'center', fill: 'F6F0DB' })
  expect(table.cellProperties?.[1][0].border).toEqual(line)
  const doc = toWordEditorDocument(inspection)
  const dom = DOMSerializer.fromSchema(doc.type.schema).serializeFragment(doc.content)
  const row = dom.querySelector('tr')!
  expect(row.style.height).toBe('25.4mm')
  expect(row.dataset.heightRule).toBe('exact')
  expect(row.cells[0].style.verticalAlign).toBe('middle')
  expect(row.cells[0].style.borderBottomStyle).toBe('dashed')
  expect(row.cells[1].style.borderTopStyle).toBe('solid')
  expect(row.cells[2].style.borderBottomStyle).toBe('')
})
