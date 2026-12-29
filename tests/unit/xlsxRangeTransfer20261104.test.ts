// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { UserFacingError } from '../../src/shared/errors'
import { translateFormula } from '../../src/shared/workbench/xlsxRelativeReferences'
import type { OfficeCellValue, OfficeEditContent } from '../../src/shared/workbench/officeFiles'
import type { XlsxRangeTransferEdit } from '../../src/shared/workbench/xlsxRangeTransfer'

async function fixture(rows: OfficeCellValue[][]) {
  const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows }, { name: 'Other', rows: [['untouched']] }] })
  const parts = unzipSync(result.bytes); parts['customXml/opaque.bin'] = Uint8Array.of(9, 8, 7, 255); return zipSync(parts)
}
const edit = (bytes: Uint8Array, edits: Extract<OfficeEditContent, { format: 'xlsx' }>['edits']) => applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits })
const intent = (extra: Partial<XlsxRangeTransferEdit> = {}): XlsxRangeTransferEdit => ({ type: 'rangeTransfer', mode: 'copy', sheet: 'Data', range: 'A1', targetSheet: 'Data', targetCell: 'C1', sourceVersion: 'owner-verifies-version', ...extra })
const view = (bytes: Uint8Array, name = 'Data') => { const result = inspectOfficeContent(bytes, 'xlsx'); if (result.format !== 'xlsx') throw new Error('Expected xlsx'); return result.sheets.find(sheet => sheet.name === name)! }
const value = (bytes: Uint8Array, ref: string, name = 'Data') => view(bytes, name).cells.find(cell => cell.cell === ref)

describe('native cell range transfer', () => {
  it('preserves backslash names on both sides of A1 tokens when copying and inserting rows', async () => {
    const pkg = new OfficePackage(await fixture([[10, 1, { formula: "\\A1+B1+'Data'!B1+A1\\N" }], [20, 2]]))
    const xml = pkg.xml(pkg.main())
    const names = children(xml.documentElement, NS.sheet, 'definedNames')[0] ?? xml.createElementNS(NS.sheet, 'definedNames')
    xml.documentElement.insertBefore(names, children(xml.documentElement, NS.sheet, 'calcPr')[0] ?? null)
    for (const [name, target] of [['\\A1', 'Data!$A$1'], ['\\A2', 'Data!$A$2'], ['A1\\N', 'Data!$A$2']]) {
      const item = names.appendChild(xml.createElementNS(NS.sheet, 'definedName'))
      item.setAttribute('name', name)
      item.textContent = target
    }
    pkg.write(pkg.main())
    const copied = await edit(pkg.save(), [intent({ range: 'C1', targetCell: 'C2' })])
    expect(value(copied.bytes, 'C2')?.formula).toBe("\\A1+B2+'Data'!B2+A1\\N")
    const inserted = await edit(copied.bytes, [{ type: 'insertRows', sheet: 'Data', index: 1, count: 1 }])
    expect(value(inserted.bytes, 'C2')?.formula).toBe("\\A1+B2+'Data'!B2+A1\\N")
    expect(value(inserted.bytes, 'C3')?.formula).toBe("\\A1+B3+'Data'!B3+A1\\N")
  })

  it('copies formulas relatively and preserves complete native style records and unrelated package parts', async () => {
    const initial = await fixture([[10], [2, { formula: 'A2+$A$1' }], [4, { formula: 'A3*2' }]])
    const styled = await edit(initial, [{ type: 'rangeStyle', sheet: 'Data', range: 'B2', style: { bold: true, fontFamily: 'Arial', numberFormat: '[Blue]0.000;[Red]-0.000', border: { preset: 'outside', color: '123456', line: 'medium' } } }])
    const pkg = new OfficePackage(styled.bytes), styles = pkg.xml('xl/styles.xml'), border = descendants(styles, NS.sheet, 'border').at(-1)!
    children(border, NS.sheet, 'left')[0].setAttribute('style', 'dotted'); children(border, NS.sheet, 'bottom')[0].setAttribute('style', 'double'); pkg.write('xl/styles.xml')
    const source = pkg.save(), sourceParts = unzipSync(source), from = descendants(new OfficePackage(source).xml('xl/worksheets/sheet1.xml'), NS.sheet, 'c').find(cell => cell.getAttribute('r') === 'B2')!
    const result = await edit(source, [intent({ range: 'A2:B3', targetCell: 'D5' })])
    expect(result.calculation?.status).toBe('complete')
    expect(value(result.bytes, 'E5')).toMatchObject({ formula: 'D5+$A$1', value: 12, numberFormat: '[Blue]0.000;[Red]-0.000', style: { bold: true, border: { left: { style: 'dotted' }, bottom: { style: 'double' } } } })
    expect(value(result.bytes, 'E6')).toMatchObject({ formula: 'D6*2', value: 8 })
    const target = descendants(new OfficePackage(result.bytes).xml('xl/worksheets/sheet1.xml'), NS.sheet, 'c').find(cell => cell.getAttribute('r') === 'E5')!
    expect(target.getAttribute('s')).toBe(from.getAttribute('s'))
    const parts = unzipSync(result.bytes); expect(parts['xl/styles.xml']).toEqual(sourceParts['xl/styles.xml']); expect(parts['customXml/opaque.bin']).toEqual(sourceParts['customXml/opaque.bin']); expect(parts['xl/worksheets/sheet2.xml']).toEqual(sourceParts['xl/worksheets/sheet2.xml'])
  }, 20_000)

  it('snapshots all source cells before overlapping copy and preserves literal types', async () => {
    const source = await fixture([['00123', false, 'end'], [1, 2, 3]])
    const result = await edit(source, [intent({ range: 'A1:B2', targetCell: 'B1' })])
    expect(['A1', 'B1', 'C1', 'A2', 'B2', 'C2'].map(ref => value(result.bytes, ref)?.value)).toEqual(['00123', '00123', false, 1, 1, 2])
    const across = await edit(source, [intent({ range: 'A1:B1', targetSheet: 'Other', targetCell: 'B2' })])
    expect(value(across.bytes, 'B2', 'Other')?.value).toBe('00123'); expect(value(across.bytes, 'C2', 'Other')?.value).toBe(false)
  })

  it('keeps target-specific caches when unchanged formula inputs make recalculation unnecessary', async () => {
    const source = await fixture([[{ formula: 'ROW()' }], [{ formula: 'ROW()' }]])
    expect(value(source, 'A1')?.value).toBe(1); expect(value(source, 'A2')?.value).toBe(2)
    const result = await edit(source, [intent({ targetCell: 'A2' })])
    expect(result.calculation).toBeUndefined(); expect(value(result.bytes, 'A2')).toMatchObject({ formula: 'ROW()', value: 2 })
  })

  it('keeps existing implicit or explicit default styles and only inherits defaults for unallocated cells', async () => {
    const styled = await edit(await fixture([[1, 2], [3, 4]]), [{ type: 'rangeStyle', sheet: 'Data', range: 'A1', style: { italic: true, numberFormat: '0.00' } }])
    const pkg = new OfficePackage(styled.bytes), xml = pkg.xml('xl/worksheets/sheet1.xml'), first = descendants(xml, NS.sheet, 'c').find(cell => cell.getAttribute('r') === 'A1')!, row = first.parentNode as Element
    const style = first.getAttribute('s')!; row.setAttribute('s', style); row.setAttribute('customFormat', '1'); first.removeAttribute('s')
    descendants(xml, NS.sheet, 'c').find(cell => cell.getAttribute('r') === 'B1')!.setAttribute('s', '0')
    const cols = xml.createElementNS(NS.sheet, 'cols'), column = xml.createElementNS(NS.sheet, 'col'); column.setAttribute('min', '1'); column.setAttribute('max', '1'); column.setAttribute('style', style); cols.appendChild(column); xml.documentElement.insertBefore(cols, children(xml.documentElement, NS.sheet, 'sheetData')[0]); pkg.write('xl/worksheets/sheet1.xml')
    const source = pkg.save(); expect(value(source, 'A1')?.style?.italic).toBeUndefined()
    const existing = await edit(source, [intent({ range: 'A1:B1', targetSheet: 'Other', targetCell: 'B2' })])
    expect(value(existing.bytes, 'B2', 'Other')?.style?.italic).toBeUndefined(); expect(value(existing.bytes, 'C2', 'Other')?.style?.italic).toBeUndefined()
    const blank = await edit(source, [intent({ range: 'A3', targetSheet: 'Other', targetCell: 'B3' })])
    expect(value(blank.bytes, 'B3', 'Other')).toMatchObject({ value: null, style: { italic: true }, numberFormat: '0.00' })
    const created = await edit(source, [{ sheet: 'Data', cell: 'A3', value: 7 }]); expect(value(created.bytes, 'A3')).toMatchObject({ value: 7, style: { italic: true }, numberFormat: '0.00' })
    const formatted = await edit(source, [{ type: 'rangeStyle', sheet: 'Data', range: 'A1', style: { bold: true } }]); expect(value(formatted.bytes, 'A1')?.style?.italic).toBeUndefined()
  })

  it('moves independent scalar cells and their formats together without clearing sources before validation', async () => {
    const original = (await edit(await fixture([[1, 2], [3, 4]]), [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: { bold: true } }])).bytes
    const result = await edit(original, [intent({ mode: 'cut', range: 'A1:B2', targetSheet: 'Other', targetCell: 'C3' })])
    expect(value(result.bytes, 'A1')).toBeUndefined(); expect(value(result.bytes, 'C3', 'Other')).toMatchObject({ value: 1, style: { bold: true } }); expect(value(result.bytes, 'D4', 'Other')?.value).toBe(4)
    await expect(edit(original, [intent({ mode: 'cut', range: 'A1:B2', targetCell: 'B1' })])).rejects.toBeInstanceOf(UserFacingError)
    expect(value(original, 'A1')?.value).toBe(1)
  })

  it('preserves existing validation and conditional rules and validates the target final value', async () => {
    const initial = await fixture([[150, 5], [2, 8]])
    const source = (await edit(initial, [
      { type: 'dataValidation', sheet: 'Data', range: 'D1:D3', rule: { kind: 'number', minimum: 0, maximum: 100, allowBlank: true } },
      { type: 'conditionalFormat', sheet: 'Data', range: 'A1:A2', rule: { operator: 'greaterThan', value: 100, fillColor: 'FFF2CC' } },
    ])).bytes
    const originalRules = view(source)
    await expect(edit(source, [intent({ targetCell: 'D1' })])).rejects.toThrow('0 至 100')
    const allowed = await edit(source, [intent({ range: 'B1', targetCell: 'D1' })]); expect(value(allowed.bytes, 'D1')).toMatchObject({ value: 5, validation: { state: 'valid' } })
    expect(view(allowed.bytes).dataValidations).toEqual(originalRules.dataValidations); expect(view(allowed.bytes).conditionalFormats).toEqual(originalRules.conditionalFormats)
    expect(value(source, 'A1')?.value).toBe(150)
  })

  it('rejects cuts with formulas or relationship-only pivot dependencies and leaves the original untouched', async () => {
    const formula = await fixture([[2, { formula: 'A1*2' }]])
    await expect(edit(formula, [intent({ mode: 'cut' })])).rejects.toThrow('来源内容未清空')
    const pkg = new OfficePackage(await fixture([[2]])), rels = pkg.xml('xl/_rels/workbook.xml.rels'), relation = rels.createElementNS(NS.relationship, 'Relationship')
    relation.setAttribute('Id', 'rIdPivotOnly'); relation.setAttribute('Type', `${NS.officeRelationship}/pivotCacheDefinition`); relation.setAttribute('Target', 'pivotCache/pivotCacheDefinition1.xml'); rels.documentElement.appendChild(relation); pkg.write('xl/_rels/workbook.xml.rels')
    pkg.setBinary('xl/pivotCache/pivotCacheDefinition1.xml', strToU8(`<pivotCacheDefinition xmlns="${NS.sheet}"/>`))
    const source = pkg.save(), previous = Uint8Array.from(source)
    await expect(edit(source, [intent({ mode: 'cut' })])).rejects.toThrow('透视缓存')
    expect(source).toEqual(previous); expect(value(source, 'A1')?.value).toBe(2)
  })

  it('rejects merged, array, unsupported reference and oversized transfers before publication', async () => {
    const source = (await edit(await fixture([[1, null]]), [{ type: 'mergeCells', sheet: 'Data', range: 'A1:B1' }])).bytes
    await expect(edit(source, [intent({ range: 'A1:B1' })])).rejects.toThrow('合并单元格')
    await expect(edit(source, [intent({ range: 'A1:A20001' })])).rejects.toThrow('20,000')
    const array = new OfficePackage(await fixture([[1]])), xml = array.xml('xl/worksheets/sheet1.xml'), formula = xml.createElementNS(NS.sheet, 'f'); formula.setAttribute('t', 'array'); formula.setAttribute('ref', 'A1:A2'); formula.textContent = 'ROW(A1:A2)'; descendants(xml, NS.sheet, 'c')[0].appendChild(formula); array.write('xl/worksheets/sheet1.xml')
    await expect(edit(array.save(), [intent()])).rejects.toThrow('数组')
    expect(() => translateFormula("SUM('One':'Two'!A1)", 1, 1)).toThrow('三维')
    expect(() => translateFormula("SUM(Sheet1!A1:'Sheet 2'!A2)", 1, 1)).toThrow('双限定')
    expect(() => translateFormula("'[book.xlsx]Data'!A1", 1, 1)).toThrow('外部')
    expect(translateFormula('SUM(A1,$A1,A$1,$A$1,"A1",\'Data A\'!B2)', 1, 2)).toBe('SUM(C2,$A2,C$1,$A$1,"A1",\'Data A\'!D3)')
  })
})
