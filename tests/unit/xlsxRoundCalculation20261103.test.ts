import { describe, expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

describe('Excel ROUND calculation across a saved workbook', () => {
  it('shows signed percentage-point changes with two decimals while keeping the source numbers', async () => {
    const sheet = '值班算台'
    const values = [4.999999999999993, 9.999999999999998, -6.071428571428572, 6.428571428571428, 0, -0.001]
    const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: sheet, rows: [values] }] })
    const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
      { type: 'rangeStyle', sheet, range: 'A1:F1', style: { numberFormat: '+0.00;-0.00;0.00' } },
    ] })
    const reopened = inspectOfficeContent(edited.bytes, 'xlsx')
    if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
    const cells = reopened.sheets[0].cells
    expect(cells.map(cell => cell.display)).toEqual(['+5.00', '+10.00', '-6.07', '+6.43', '0.00', '-0.00'])
    expect(cells.map(cell => cell.value)).toEqual(values)
  })

  it('displays formula percentage ties after editing without changing cached, entered or high-precision values', async () => {
    const sheet = '调度桌'
    const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
      { name: sheet, rows: [[140, { formula: '(280-A1)*0.95+A1*0.6' }, { formula: 'B1/280' },
        { formula: '-C1' }, { formula: 'C1-0.000000000000001' }, 0.7862499999999999, { formula: 'C1' }]] },
    ] })
    const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
      { type: 'rangeStyle', sheet, range: 'C1:F1', style: { numberFormat: '0.00%' } },
      { type: 'rangeStyle', sheet, range: 'G1', style: { numberFormat: '0.00000000000000%' } },
      { sheet, cell: 'A1', value: 131 },
    ] })
    const reopened = inspectOfficeContent(edited.bytes, 'xlsx')
    if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
    const cells = reopened.sheets[0].cells
    expect(cells.find(cell => cell.cell === 'C1')?.value).toBe(edited.calculation?.values.find(cell => cell.cell === 'C1')?.value)
    expect(cells.slice(2).map(cell => cell.display)).toEqual(['78.63%', '-78.63%', '78.62%', '78.62%', '78.62499999999999%'])
  })

  it('rounds ties away from zero at decimal and integer positions', async () => {
    const formulas = ['ROUND(-1.5,0)', 'ROUND(1.5,0)', 'ROUND(-1.475,2)', 'ROUND(2.15,1)',
      'ROUND(-150,-2)', 'ROUND(150,-2)', 'ROUND(2.149,1)', 'ROUND(-50.55,-2)']
    const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
      { name: 'Sheet1', rows: [formulas.map(formula => ({ formula }))] },
    ] })
    const original = Uint8Array.from(created.bytes)
    const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
      { sheet: 'Sheet1', cell: 'A2', value: 42 },
    ] })
    expect(created.bytes).toEqual(original)
    expect(edited.calculation?.status).toBe('complete')
    const reopened = inspectOfficeContent(edited.bytes, 'xlsx')
    if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
    expect(reopened.sheets[0].cells.filter(cell => cell.formula !== undefined).map(cell => cell.value))
      .toEqual([-2, 2, -1.48, 2.2, -200, 200, 2.1, -100])
  })
})
