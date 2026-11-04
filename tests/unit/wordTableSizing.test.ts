// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { XMLSerializer } from '@xmldom/xmldom'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { toWordEditorDocument } from '../../src/renderer/documentFiles/office/wordEditorModel'

const inspect = (bytes: Uint8Array) => { const result = inspectOfficeContent(bytes, 'docx'); if (result.format !== 'docx') throw new Error('Expected Word'); return result }
const tableOf = (pkg: OfficePackage) => descendants(pkg.xml(pkg.main()), NS.word, 'tbl')[0]
const sizingOf = (bytes: Uint8Array) => { const table = inspect(bytes).body!.find(block => block.type === 'table')!; if (table.type !== 'table') throw new Error('Expected table'); return table.columnSizing! }
const serialize = (element: Node) => new XMLSerializer().serializeToString(element)
async function fixture() {
  const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Before table' }] })
  const inserted = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertTable', after: 0, rows: 2, columns: 2 }, { type: 'tableCell', table: 0, row: 0, column: 0, text: 'A' }, { type: 'tableCell', table: 0, row: 1, column: 1, text: 'D' }] })
  const pkg = new OfficePackage(inserted.bytes), table = tableOf(pkg), paragraph = descendants(table, NS.word, 'p')[0]
  const row = children(table, NS.word, 'tr')[0], override = table.ownerDocument.createElementNS(NS.word, 'w:tblPrEx'), margins = table.ownerDocument.createElementNS(NS.word, 'w:tblCellMar')
  const top = table.ownerDocument.createElementNS(NS.word, 'w:top'); top.setAttributeNS(NS.word, 'w:type', 'dxa'); top.setAttributeNS(NS.word, 'w:w', '0')
  margins.appendChild(top); override.appendChild(margins); row.insertBefore(override, row.firstChild)
  paragraph.appendChild(paragraph.ownerDocument.createElementNS('urn:original-unmapped', 'original:keep'))
  pkg.setBinary('customXml/original.bin', Uint8Array.of(1, 8, 255)); pkg.write(pkg.main()); return pkg.save()
}
async function threeColumnFixture() {
  const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Boundary table' }] })
  return (await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertTable', after: 0, rows: 1, columns: 3 }] })).bytes
}
describe('Word original table column sizing', () => {
  it('keeps the minimum dragged width editable after integer-twip encoding and a subsequent resize', async () => {
    const changed = await applyOfficeContent(await fixture(), { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table: 0, widths: [5, 80] }] })
    const pkg = new OfficePackage(changed.bytes)
    expect(descendants(tableOf(pkg), NS.word, 'gridCol')[0].getAttributeNS(NS.word, 'w')).toBe('284')
    expect(sizingOf(changed.bytes)).toMatchObject({ editable: true, widths: [5.01, 79.99] })
    const resized = await applyOfficeContent(changed.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table: 0, widths: [5.01, 90] }] })
    expect(sizingOf(resized.bytes).editable).toBe(true)
    expect(descendants(tableOf(new OfficePackage(resized.bytes)), NS.word, 'gridCol')[0].getAttributeNS(NS.word, 'w')).toBe('284')
  })

  it('refuses a rounded total above 31680 twips before changing any original column', async () => {
    const bytes = await threeColumnFixture(), original = Uint8Array.from(bytes)
    await expect(applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table: 0, widths: [5, 5, 548.8] }] })).rejects.toMatchObject({ name: 'UserFacingError', message: expect.stringContaining('换算') })
    expect(bytes).toEqual(original)
  })

  it('keeps a legal maximum native grid editable when display millimeters round upward, without changing other columns', async () => {
    const pkg = new OfficePackage(await threeColumnFixture()), table = tableOf(pkg), native = [1001, 1001, 29678]
    descendants(table, NS.word, 'gridCol').forEach((column, index) => column.setAttributeNS(NS.word, 'w:w', String(native[index])))
    descendants(table, NS.word, 'tcW').forEach((column, index) => column.setAttributeNS(NS.word, 'w:w', String(native[index])))
    descendants(table, NS.word, 'tblW')[0].setAttributeNS(NS.word, 'w:w', '31680'); pkg.write(pkg.main())
    const bytes = pkg.save(), sizing = sizingOf(bytes)
    expect(sizing.widths).toEqual([17.66, 17.66, 523.49]); expect(sizing.editable).toBe(true)
    const resized = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table: 0, widths: [17.66, 17.66, 523.47] }] })
    expect(sizingOf(resized.bytes).editable).toBe(true)
    expect(descendants(tableOf(new OfficePackage(resized.bytes)), NS.word, 'gridCol').map(column => Number(column.getAttributeNS(NS.word, 'w')))).toEqual([1001, 1001, 29677])
  })

  it('writes only original grid/preferred/cell widths and projects the native dimensions', async () => {
    const bytes = await fixture(), before = new OfficePackage(bytes), table = tableOf(before)
    expect(sizingOf(bytes)).toMatchObject({ editable: true, convertible: false, widths: [79.38, 79.38] })
    const paragraphs = descendants(table, NS.word, 'p').map(serialize), borders = serialize(descendants(table, NS.word, 'tblBorders')[0]), rowOverride = serialize(descendants(table, NS.word, 'tblPrEx')[0])
    const changed = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table: 0, widths: [62, 96] }] })
    const after = new OfficePackage(changed.bytes), resized = tableOf(after), twips = [62, 96].map(width => Math.round(width * 1440 / 25.4))
    expect(descendants(resized, NS.word, 'gridCol').map(column => Number(column.getAttributeNS(NS.word, 'w')))).toEqual(twips)
    expect(descendants(resized, NS.word, 'tcW').map(column => Number(column.getAttributeNS(NS.word, 'w')))).toEqual([...twips, ...twips])
    expect(descendants(resized, NS.word, 'tblW')[0].getAttributeNS(NS.word, 'w')).toBe(String(twips[0] + twips[1]))
    expect(descendants(resized, NS.word, 'p').map(serialize)).toEqual(paragraphs); expect(serialize(descendants(resized, NS.word, 'tblBorders')[0])).toBe(borders)
    expect(serialize(descendants(resized, NS.word, 'tblPrEx')[0])).toBe(rowOverride)
    for (const name of Object.keys(before.parts).filter(name => name !== before.main())) expect(after.parts[name]).toEqual(before.parts[name])
    const inspection = inspect(changed.bytes), document = toWordEditorDocument(inspection), projected = document.child(1)
    expect(projected.attrs.tableIndex).toBe(0); expect(projected.attrs.columnSizing.editable).toBe(true)
    expect(projected.firstChild!.firstChild!.attrs.colwidth[0]).toBeCloseTo(62 * 96 / 25.4, 2)
  })

  it.each(['auto', 'pct'] as const)('requires an explicit conversion for an ordinary %s table and preserves its other properties', async type => {
    const pkg = new OfficePackage(await fixture()), table = tableOf(pkg), width = descendants(table, NS.word, 'tblW')[0], layout = descendants(table, NS.word, 'tblLayout')[0]
    width.setAttributeNS(NS.word, 'w:type', type); width.setAttributeNS(NS.word, 'w:w', type === 'auto' ? '0' : '5000'); layout.setAttributeNS(NS.word, 'w:type', 'autofit')
    pkg.write(pkg.main()); const bytes = pkg.save(), sizing = sizingOf(bytes), paragraphs = descendants(table, NS.word, 'p').map(serialize)
    expect(sizing).toMatchObject({ editable: false, convertible: true })
    await expect(applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table: 0, widths: sizing.widths }] })).rejects.toMatchObject({ name: 'UserFacingError' })
    const changed = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table: 0, widths: sizing.widths, fixed: true }] })
    const after = new OfficePackage(changed.bytes)
    expect(sizingOf(changed.bytes)).toMatchObject({ editable: true, convertible: false, widths: sizing.widths })
    expect(descendants(tableOf(after), NS.word, 'p').map(serialize)).toEqual(paragraphs)
    for (const name of Object.keys(pkg.parts).filter(name => name !== pkg.main())) expect(after.parts[name]).toEqual(pkg.parts[name])
  })

  it.each(['unknown-width-attribute', 'row-override', 'inconsistent-cell', 'merge'] as const)('refuses %s without changing the original package', async kind => {
    let bytes = await fixture()
    if (kind === 'merge') bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableStructure', table: 0, action: 'mergeCells', row: 0, column: 0, columnCount: 2 }] })).bytes
    else {
      const pkg = new OfficePackage(bytes), table = tableOf(pkg)
      if (kind === 'unknown-width-attribute') descendants(table, NS.word, 'tcW')[0].setAttributeNS('urn:unmapped-sizing', 'original:widthMode', 'custom')
      if (kind === 'row-override') descendants(table, NS.word, 'tblPrEx')[0].appendChild(table.ownerDocument.createElementNS(NS.word, 'w:tblW'))
      if (kind === 'inconsistent-cell') descendants(table, NS.word, 'tcW')[0].setAttributeNS(NS.word, 'w:w', '1000')
      pkg.write(pkg.main()); bytes = pkg.save()
    }
    const copy = Uint8Array.from(bytes); expect(sizingOf(bytes)).toMatchObject({ editable: false, convertible: false })
    await expect(applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table: 0, widths: [65, 75], fixed: true }] })).rejects.toMatchObject({ name: 'UserFacingError' })
    expect(bytes).toEqual(copy)
  })
})
