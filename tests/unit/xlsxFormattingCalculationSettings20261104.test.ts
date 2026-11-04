// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'

async function fixture() { return (await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[1, 2], [3, 4]] }] })).bytes }
function view(bytes: Uint8Array) { const value = inspectOfficeContent(bytes, 'xlsx'); if (value.format !== 'xlsx') throw new Error('Expected XLSX'); return value.sheets[0] }
async function configured(attribute: string, value: string) {
  const pkg = new OfficePackage(await fixture()), workbook = pkg.xml(pkg.main()), sheet = pkg.xml('xl/worksheets/sheet1.xml')
  const settings = children(workbook.documentElement, NS.sheet, 'calcPr')[0]; settings.setAttribute(attribute, value); pkg.write(pkg.main())
  const row = children(children(sheet.documentElement, NS.sheet, 'sheetData')[0], NS.sheet, 'row')[0], cell = children(row, NS.sheet, 'c')[1]
  const formula = sheet.createElementNS(NS.sheet, 'f'); formula.textContent = 'A1*2'; cell.insertBefore(formula, cell.firstChild); pkg.write('xl/worksheets/sheet1.xml')
  return pkg.save()
}

describe('direct spreadsheet font and border controls', () => {
  it('roundtrips font, size and underline while outside borders retain existing inside edges', async () => {
    const source = await fixture()
    const first = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: {
      fontFamily: 'Arial', fontSize: 18, underline: true, border: { preset: 'all', line: 'thin', color: '4472C4' },
    } }] })
    expect(first.calculation).toBeUndefined()
    for (const cell of view(first.bytes).cells) expect(cell.style).toMatchObject({ fontFamily: 'Arial', fontSize: 18, underline: true,
      border: { left: { style: 'thin', color: '#4472C4' }, right: { style: 'thin', color: '#4472C4' }, top: { style: 'thin', color: '#4472C4' }, bottom: { style: 'thin', color: '#4472C4' } } })
    const outside = await applyOfficeContent(first.bytes, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: { border: { preset: 'outside', line: 'medium', color: 'C00000' } } }] })
    const a1 = view(outside.bytes).cells.find(cell => cell.cell === 'A1')!
    expect(a1.style?.border).toEqual({ left: { style: 'medium', color: '#C00000' }, top: { style: 'medium', color: '#C00000' }, right: { style: 'thin', color: '#4472C4' }, bottom: { style: 'thin', color: '#4472C4' } })
    const clear = await applyOfficeContent(outside.bytes, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: { underline: false, border: { preset: 'none' } } }] })
    for (const cell of view(clear.bytes).cells) { expect(cell.style?.border).toBeUndefined(); expect(cell.style).toMatchObject({ fontFamily: 'Arial', fontSize: 18, underline: false }) }
  })

  it('escapes font names and rejects characters that would corrupt OOXML', async () => {
    const source = await fixture()
    const result = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1', style: { fontFamily: 'Example "Name" & Serif' } }] })
    expect(view(result.bytes).cells.find(cell => cell.cell === 'A1')?.style?.fontFamily).toBe('Example "Name" & Serif')
    await expect(applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1', style: { fontFamily: 'Bad\u0000Font' } }] })).rejects.toThrow('XML')
  })
})

describe('calculation settings are preserved and not silently approximated', () => {
  it.each([{ attribute: 'fullPrecision', value: '0', code: 'formula-precision-not-supported' }, { attribute: 'iterate', value: 'true', code: 'formula-iteration-not-supported' }])('reports partial for $attribute=$value', async ({ attribute, value, code }) => {
    const source = await configured(attribute, value)
    const result = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ sheet: 'Data', cell: 'A1', value: 3 }] })
    expect(result.calculation?.status).toBe('partial'); expect(result.calculation?.values).toEqual([])
    expect(result.diagnostics.some(issue => issue.code === code)).toBe(true)
    expect(view(result.bytes).cells.find(cell => cell.cell === 'B1')).toMatchObject({ formula: 'A1*2', value: null })
    const pkg = new OfficePackage(result.bytes)
    expect(children(pkg.xml(pkg.main()).documentElement, NS.sheet, 'calcPr')[0].getAttribute(attribute)).toBe(value)
  })
})
