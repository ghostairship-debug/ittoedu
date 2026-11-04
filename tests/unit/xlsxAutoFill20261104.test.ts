// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficePackage, children, NS } from '../../src/main/workbench/office/officePackage'
import { planXlsxAutoFill, type XlsxAutoFillCell } from '../../src/renderer/documentFiles/office/xlsxAutoFill'
import { cellName, fillRange, rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import type { OfficeCellValue } from '../../src/shared/workbench/officeFiles'

function seeds(rows: OfficeCellValue[][], format: Partial<XlsxAutoFillCell> = {}) {
  const cells = new Map<string, XlsxAutoFillCell>()
  rows.forEach((row, index) => row.forEach((value, column) => cells.set(cellName({ row: index + 1, column: column + 1 }), { numberFormatId: 0, ...format, value })))
  return (cell: string): XlsxAutoFillCell => cells.get(cell) ?? { value: null, numberFormatId: 0 }
}
const sheet = (bytes: Uint8Array) => { const result = inspectOfficeContent(bytes, 'xlsx'); if (result.format !== 'xlsx') throw new Error('Expected XLSX'); return result.sheets[0] }

describe('Excel drag-handle numeric series', () => {
  it('extends every numeric lane downward without overwriting its seeds', () => {
    const read = seeds([[1, 10], [3, 8]])
    const result = planXlsxAutoFill(rangeBetween('A1', 'B4'), 'down', read, rangeBetween('A1', 'B2'))
    expect(result.mode).toBe('series')
    expect(result.edits).toEqual([{ cell: 'A3', value: 5 }, { cell: 'B3', value: 6 }, { cell: 'A4', value: 7 }, { cell: 'B4', value: 4 }])
    expect(read('A1').value).toBe(1); expect(read('B2').value).toBe(8)
  })

  it('extends rightward decimal and negative-step series without binary decimal tails', () => {
    const result = planXlsxAutoFill(rangeBetween('A1', 'D2'), 'right', seeds([[0.1, 0.2], [10, 7]]), rangeBetween('A1', 'B2'))
    expect(result.mode).toBe('series')
    expect(result.edits).toEqual([{ cell: 'C1', value: 0.3 }, { cell: 'D1', value: 0.4 }, { cell: 'C2', value: 4 }, { cell: 'D2', value: 1 }])
    expect(planXlsxAutoFill(rangeBetween('A1', 'A4'), 'down', seeds([[0], [0]]), rangeBetween('A1', 'A2')).edits).toEqual([{ cell: 'A3', value: 0 }, { cell: 'A4', value: 0 }])
  })

  it('checks all seeds and copies the whole rectangle if any lane is irregular', () => {
    expect(planXlsxAutoFill(rangeBetween('A1', 'A4'), 'down', seeds([[2], [4], [6]]), rangeBetween('A1', 'A3')).edits).toEqual([{ cell: 'A4', value: 8 }])
    const result = planXlsxAutoFill(rangeBetween('A1', 'B5'), 'down', seeds([[2, 10], [4, 20], [6, 31]]), rangeBetween('A1', 'B3'))
    expect(result.mode).toBe('copy'); expect(result.message).toContain('未形成等差序列')
    expect(result.edits).toEqual([{ cell: 'A4', value: 2 }, { cell: 'B4', value: 10 }, { cell: 'A5', value: 4 }, { cell: 'B5', value: 20 }])
  })

  it('keeps a single seed and toolbar down/right fill as ordinary copy', () => {
    const read = seeds([[2, 4], [8, 10]])
    expect(planXlsxAutoFill(rangeBetween('A1', 'A3'), 'down', read, rangeBetween('A1')).edits).toEqual([{ cell: 'A2', value: 2 }, { cell: 'A3', value: 2 }])
    expect(fillRange(rangeBetween('A1', 'A4'), 'down', ref => read(ref).value)).toEqual([{ cell: 'A2', value: 2 }, { cell: 'A3', value: 2 }, { cell: 'A4', value: 2 }])
    expect(fillRange(rangeBetween('A1', 'D1'), 'right', ref => read(ref).value)).toEqual([{ cell: 'B1', value: 2 }, { cell: 'C1', value: 2 }, { cell: 'D1', value: 2 }])
  })

  it('copies mixed formulas with relative axes and preserves literal text semantics', () => {
    const result = planXlsxAutoFill(rangeBetween('A1', 'B4'), 'down', seeds([[5, { formula: 'A1+$C$1+A$2' }], [7, { formula: 'A2+$C$1+A$2' }]]), rangeBetween('A1', 'B2'))
    expect(result.mode).toBe('copy'); expect(result.message).toContain('包含公式')
    expect(result.edits).toEqual([{ cell: 'A3', value: 5 }, { cell: 'B3', value: { formula: 'A3+$C$1+A$2' } }, { cell: 'A4', value: 7 }, { cell: 'B4', value: { formula: 'A4+$C$1+A$2' } }])
    for (const values of [[['一月'], ['二月']], [['1'], ['2']], [[null], [2]], [[true], [false]]] as OfficeCellValue[][][]) {
      const copied = planXlsxAutoFill(rangeBetween('A1', 'A4'), 'down', seeds(values), rangeBetween('A1', 'A2'))
      expect(copied.mode).toBe('copy'); expect(copied.edits.map(edit => edit.value)).toEqual(values.flat())
    }
  })

  it('uses explicit numeric formats but copies dates, text and unrecognized formats', () => {
    for (const format of [{ numberFormatId: 9, numberFormat: '0%' }, { numberFormatId: 164, numberFormat: '#,##0.00' }, { numberFormatId: 165, numberFormat: '¥#,##0.00' }]) {
      expect(planXlsxAutoFill(rangeBetween('A1', 'A3'), 'down', seeds([[0.1], [0.2]], format), rangeBetween('A1', 'A2')).edits).toEqual([{ cell: 'A3', value: 0.3 }])
    }
    for (const format of [{ numberFormatId: 15 }, { numberFormatId: 164, numberFormat: 'yyyy-mm-dd' }, { numberFormatId: 49, numberFormat: '@' }, { numberFormatId: 165 }, { numberFormatId: undefined }, { numberFormatId: 164, numberFormat: '[h]:mm' }]) {
      const result = planXlsxAutoFill(rangeBetween('A1', 'A4'), 'down', seeds([[45000], [45001]], format), rangeBetween('A1', 'A2'))
      expect(result.mode).toBe('copy'); expect(result.message).toContain('未支持的数字格式'); expect(result.edits.map(edit => edit.value)).toEqual([45000, 45001])
    }
  })

  it('rejects the entire generated batch when later results exceed supported precision or range', () => {
    expect(() => planXlsxAutoFill(rangeBetween('A1', 'A4'), 'down', seeds([[999999999999998], [999999999999999]]), rangeBetween('A1', 'A2'))).toThrow('15 位有效数字')
    expect(() => planXlsxAutoFill(rangeBetween('A1', 'A7'), 'down', seeds([[8e307], [1e308]]), rangeBetween('A1', 'A2'))).toThrow('有限数字范围')
    expect(planXlsxAutoFill(rangeBetween('A1', 'A3'), 'down', seeds([[0.1], [0.30000000000000004]]), rangeBetween('A1', 'A2')).mode).toBe('copy')
  })

  it('retains ordinary fill range and size guards', () => {
    expect(() => planXlsxAutoFill(rangeBetween('A1', 'A20001'), 'down', seeds([[1], [2]]), rangeBetween('A1', 'A2'))).toThrow('20,000')
    expect(() => planXlsxAutoFill(rangeBetween('A1', 'B3'), 'down', seeds([[1], [2]]), rangeBetween('A1', 'A2'))).toThrow('来源区域')
  })

  it('reads unknown built-in number-format IDs without changing the package', async () => {
    const made = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[45000], [45001]] }] })
    const pkg = new OfficePackage(made.bytes), styles = pkg.xml('xl/styles.xml')
    children(children(styles.documentElement, NS.sheet, 'cellXfs')[0], NS.sheet, 'xf')[0].setAttribute('numFmtId', '15')
    pkg.write('xl/styles.xml'); const bytes = pkg.save(), before = Uint8Array.from(bytes), view = sheet(bytes)
    expect(view.cells.every(cell => cell.numberFormatId === 15)).toBe(true); expect(view.cells.every(cell => cell.numberFormat === undefined)).toBe(true)
    expect(bytes).toEqual(before)
    const cells = new Map(view.cells.map(cell => [cell.cell, cell]))
    expect(planXlsxAutoFill(rangeBetween('A1', 'A4'), 'down', ref => cells.get(ref)!, rangeBetween('A1', 'A2')).mode).toBe('copy')
  })

  it('uses the existing content writer and recalculation while preserving destination formatting and unrelated parts', async () => {
    const made = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
      { name: 'Data', rows: [[0.1, null, { formula: 'SUM(A1:A4)' }], [0.2], [9]] }, { name: 'Keep', rows: [['unchanged']] },
    ] })
    const styled = await applyOfficeContent(made.bytes, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A3:A4', style: { numberFormat: '0.000', fillColor: 'FFF2CC' } }] })
    const before = sheet(styled.bytes), cells = new Map(before.cells.map(cell => [cell.cell, cell])), beforeParts = unzipSync(styled.bytes)
    const plan = planXlsxAutoFill(rangeBetween('A1', 'A4'), 'down', ref => cells.get(ref)!, rangeBetween('A1', 'A2'))
    const result = await applyOfficeContent(styled.bytes, { format: 'xlsx', operation: 'edit', edits: plan.edits.map(edit => ({ sheet: 'Data', ...edit })) })
    expect(result.calculation?.status).toBe('complete')
    const current = sheet(result.bytes), afterParts = unzipSync(result.bytes)
    expect(current.cells.find(cell => cell.cell === 'A3')).toMatchObject({ value: 0.3, display: '0.300', numberFormat: cells.get('A3')!.numberFormat, style: cells.get('A3')!.style })
    expect(current.cells.find(cell => cell.cell === 'A4')?.value).toBe(0.4)
    expect(current.cells.find(cell => cell.cell === 'C1')).toMatchObject({ formula: 'SUM(A1:A4)', value: 1 })
    expect(afterParts['xl/styles.xml']).toEqual(beforeParts['xl/styles.xml']); expect(afterParts['xl/worksheets/sheet2.xml']).toEqual(beforeParts['xl/worksheets/sheet2.xml'])
  })
})
