import { describe, expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { inputValue } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import { cellValue } from '../../src/shared/workbench/xlsxCreation'
import { officeAgentEditContentSchema, officeCreateContentSchema } from '../../src/shared/workbench/officeFiles'

function cells(bytes: Uint8Array) {
  const view = inspectOfficeContent(bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected Excel')
  return new Map(view.sheets[0].cells.map(cell => [cell.cell, cell]))
}

describe('explicit workbook times', () => {
  it('creates and edits numeric times at the same minute boundary without changing existing floats or text', async () => {
    const raw = 0.5138888888875001
    const content = officeCreateContentSchema.parse({ format: 'xlsx', sheets: [{
      name: '班次', rows: [
        [{ time: '12:20' }, null, { formula: 'A1>=B1' }, raw, '12:20', '=12:20'],
        [{ time: '0:00' }, { time: '9:05' }, { time: '23:59' }],
      ],
      regions: [
        { range: 'B1', role: 'input' }, { range: 'D1', role: 'data', numberFormat: 'h:mm' },
        { range: 'B2', role: 'input', numberFormat: 'hh:mm' },
      ],
    }] })
    if (content.format !== 'xlsx') throw new Error('Expected Excel')
    const initial = await applyOfficeContent(undefined, { ...content, operation: 'create' })
    const original = cells(initial.bytes)
    expect(original.get('A1')).toMatchObject({ value: 740 / 1440, display: '12:20', numberFormat: 'h:mm' })
    expect(original.get('A2')).toMatchObject({ value: 0, display: '0:00' })
    expect(original.get('B2')).toMatchObject({ value: 545 / 1440, display: '09:05', numberFormat: 'hh:mm' })
    expect(original.get('C2')).toMatchObject({ value: 1439 / 1440, display: '23:59' })
    const change = officeAgentEditContentSchema.parse({ format: 'xlsx', edits: [
      { sheet: '班次', cell: 'B1', value: { time: '12:20' } },
      { sheet: '班次', cell: 'B2', value: { time: '8:06' } },
      { sheet: '班次', cell: 'A3', value: { time: '1:30' } },
      { sheet: '班次', cell: 'B3', value: '12:20' },
    ] })
    if (change.format !== 'xlsx') throw new Error('Expected Excel')
    const result = await applyOfficeContent(initial.bytes, { ...change, operation: 'edit' })
    expect(result.calculation?.status).toBe('complete')
    const after = cells(result.bytes)
    expect(after.get('B1')).toMatchObject({ value: 740 / 1440, display: '12:20', style: { background: '#DFEEFF' } })
    expect(after.get('C1')?.value).toBe(true)
    expect(after.get('B2')).toMatchObject({ value: 486 / 1440, display: '08:06', numberFormat: 'hh:mm' })
    expect(after.get('A3')).toMatchObject({ value: 90 / 1440, display: '1:30' })
    expect(after.get('D1')).toMatchObject({ value: raw, display: '12:20' })
    expect(['E1', 'F1', 'B3'].map(ref => after.get(ref)?.value)).toEqual(['12:20', '=12:20', '12:20'])
    const later = await applyOfficeContent(result.bytes, { operation: 'edit', format: 'xlsx', edits: [
      { sheet: '班次', cell: 'B1', value: inputValue('12:21', after.get('B1')?.numberFormat) },
    ] })
    expect(cells(later.bytes).get('C1')?.value).toBe(false)
  })

  it('only parses valid clock input in clock-formatted grid cells', () => {
    expect(inputValue('12:20', 'h:mm')).toBe(740 / 1440)
    expect(inputValue('09:05', 'hh:mm')).toBe(545 / 1440)
    expect(inputValue('0.5138888888875001', 'h:mm')).toBe(0.5138888888875001)
    expect(inputValue('12:20', '@')).toBe('12:20')
    expect(inputValue('12:20')).toBe('12:20')
    expect(inputValue("'12:20", 'h:mm')).toBe('12:20')
    for (const time of ['24:00', '12:60', '12:20:01']) {
      expect(cellValue.safeParse({ time }).success).toBe(false)
      expect(inputValue(time, 'h:mm')).toBe(time)
    }
  })
})
