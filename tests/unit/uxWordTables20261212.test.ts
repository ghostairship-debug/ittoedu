// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import type { DocxAdvancedEdit } from '../../src/shared/workbench/docxAdvancedEditing'

async function edit(bytes: Uint8Array, ...edits: DocxAdvancedEdit[]) {
  return (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits })).bytes
}

async function fixture() {
  const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '表格' }] })
  return edit(created.bytes,
    { type: 'insertTable', after: 0, rows: 2, columns: 3 },
    { type: 'tableColumnWidths', table: 0, widths: [25, 32, 50] },
    { type: 'tableCellStyle', table: 0, row: 0, column: 1, fill: '88AACC' })
}

function reopen(bytes: Uint8Array) {
  const pkg = new OfficePackage(bytes), table = descendants(pkg.xml(pkg.main()), NS.word, 'tbl')[0]
  const widths = (name: string) => descendants(table, NS.word, name).map(node => Number(node.getAttributeNS(NS.word, 'w')))
  const inspection = inspectOfficeContent(bytes, 'docx')
  if (inspection.format !== 'docx') throw new Error('Expected Word')
  const block = inspection.body!.find(item => item.type === 'table')!
  return { grid: widths('gridCol'), cells: widths('tcW'), total: widths('tblW')[0], sizing: block.columnSizing, styles: block.cellProperties }
}

describe('Word table widths after structure edits', () => {
  it.each(['insertColumn', 'deleteColumn'] as const)('keeps column dragging available after %s', async action => {
    const bytes = await fixture(), [a, b, c] = reopen(bytes).grid
    const result = reopen(await edit(bytes, { type: 'tableStructure', table: 0, action, row: 0, column: 1 }))
    const grid = action === 'insertColumn' ? [a, b, b, c] : [a, c]
    expect(result).toMatchObject({ grid, cells: [...grid, ...grid], total: grid.reduce((sum, width) => sum + width), sizing: { editable: true } })
  })

  it.each([['pct', 5000], ['auto', 0], ['dxa', 7000]] as const)('preserves an independent %s preferred width', async (type, value) => {
    const pkg = new OfficePackage(await fixture()), width = descendants(pkg.xml(pkg.main()), NS.word, 'tblW')[0]
    width.setAttributeNS(NS.word, 'w:type', type)
    width.setAttributeNS(NS.word, 'w:w', String(value))
    pkg.write(pkg.main())
    const result = reopen(await edit(pkg.save(), { type: 'tableStructure', table: 0, action: 'insertColumn', row: 0, column: 1 }))
    expect(result).toMatchObject({ total: value, sizing: { editable: false, convertible: true } })
  })

  it('restores each grid width when splitting a merged rectangle with unequal columns', async () => {
    const bytes = await fixture(), [a, b, c] = reopen(bytes).grid
    const merged = await edit(bytes, { type: 'tableStructure', table: 0, action: 'mergeCells', row: 0, column: 1, rowCount: 2, columnCount: 2 })
    expect.soft(reopen(merged).cells).toEqual([a, b + c, a, b + c])
    const result = reopen(await edit(merged, { type: 'tableStructure', table: 0, action: 'splitCell', row: 0, column: 1 }))
    expect(result).toMatchObject({ cells: [a, b, c, a, b, c], sizing: { editable: true } })
    expect(result.styles?.[0][1].fill).toBe('88AACC')
  })

  it('keeps independent cell preferences in an autofit table after merging and splitting', async () => {
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '表格' }] })
    const pkg = new OfficePackage(await edit(created.bytes, { type: 'insertTable', after: 0, rows: 1, columns: 2 }))
    const table = descendants(pkg.xml(pkg.main()), NS.word, 'tbl')[0]
    descendants(table, NS.word, 'tblLayout')[0].setAttributeNS(NS.word, 'w:type', 'autofit')
    const width = descendants(table, NS.word, 'tblW')[0]
    width.setAttributeNS(NS.word, 'w:type', 'auto')
    width.setAttributeNS(NS.word, 'w:w', '0')
    for (const column of descendants(table, NS.word, 'gridCol')) column.setAttributeNS(NS.word, 'w:w', '2000')
    for (const cell of descendants(table, NS.word, 'tcW')) cell.setAttributeNS(NS.word, 'w:w', '3000')
    pkg.write(pkg.main())
    const merged = await edit(pkg.save(), { type: 'tableStructure', table: 0, action: 'mergeCells', row: 0, column: 0, columnCount: 2 })
    expect.soft(reopen(merged).cells).toEqual([3000])
    const result = reopen(await edit(merged, { type: 'tableStructure', table: 0, action: 'splitCell', row: 0, column: 0 }))
    expect(result).toMatchObject({ grid: [2000, 2000], cells: [3000, 3000], sizing: { editable: false, convertible: false } })
  })
})
