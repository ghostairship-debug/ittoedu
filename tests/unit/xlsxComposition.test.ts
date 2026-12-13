import { describe, expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { NS, OfficePackage, descendants } from '../../src/main/workbench/office/officePackage'
import { officeCreateContentSchema } from '../../src/shared/workbench/officeFiles'

function read(bytes: Uint8Array) {
  const book = inspectOfficeContent(bytes, 'xlsx')
  if (book.format !== 'xlsx') throw new Error('Expected Excel')
  const sheet = book.sheets[0]
  return {
    sheet, cell: (ref: string) => sheet.cells.find(item => item.cell === ref),
    width: (column: number) => sheet.columnWidths?.find(item => item.min <= column && column <= item.max)?.width,
    height: (row: number) => sheet.rowHeights?.find(item => item.row === row)?.height,
  }
}

describe('Excel creation and handoff', () => {
  it('gives standalone instructions room without taking over other fields or data rows', async () => {
    const note = '领取材料前请先核对登记数量，并注明所在场次和签收人的姓名。'
    const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{
      name: '领用', columnWidths: [14, 16, 20, 22],
      rows: [
        ['领用单'], [note, '', '', ''], ['组别', '数量', '日期', '签收人'],
        [note], [note, '', '', ''], [note, '', '', 0], [note, '', '', ''],
      ],
      regions: [
        { range: 'A1:D1', role: 'title' }, { range: 'A3:D3', role: 'header' },
        { range: 'A4', role: 'note' }, { range: 'C5', role: 'input' }, { range: 'A7', role: 'data' },
      ],
    }] })
    const before = read(result.bytes)
    expect(before.sheet.mergedRanges).toEqual(['A1:D1', 'A2:D2', 'A4:D4'])
    expect(before.height(2)).toBeLessThan(30)
    expect(before.cell('C5')?.style?.background).toBe('#DFEEFF')
    expect(before.cell('D6')?.value).toBe(0)
  })

  it('expands each note row separately after its label and leaves input fields and values intact', async () => {
    const note = '新领物资须在当日交班前登记。'
    const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{
      name: '交接', columnWidths: [12, 12, 12, 12],
      rows: [[note], ['登记', note], ['复核', { formula: 'A1' }], [note, '', '', null], [note, null, null, 0], []],
      regions: [{ range: 'D4', role: 'input' }, { range: 'A1:D6', role: 'note' }],
    }] })
    const before = read(result.bytes)
    expect(before.sheet.mergedRanges).toEqual(['A1:D1', 'B2:D2', 'B3:D3', 'A4:C4'])
    expect(before.cell('A2')?.value).toBe('登记')
    expect(before.cell('B3')).toMatchObject({ value: note, formula: 'A1', style: { background: '#F3F6F7' } })
    expect(before.cell('D4')?.style?.background).toBe('#DFEEFF')
    expect(before.cell('D5')?.value).toBe(0)
    expect(before.height(1)).toBeLessThan(30)
  })

  it('keeps a wide sheet one page across and wraps the last instruction at the requested width', async () => {
    const note = '修改人数后，请核对每组登记数并将最新的余位通知下一班。'
    const result = await applyOfficeContent(undefined, {
      format: 'xlsx', operation: 'create',
      sheets: [{ name: '登记', header: true, columnWidths: [30, 18, 12, 40], rows: [
        ['组别', '人数', '单位', '说明'], ['甲组', 8, '人', '临时登记'], ['交班', note, null, '右端备注'],
      ] }],
    })
    const { cell, height, width } = read(result.bytes)
    expect(cell('B3')).toMatchObject({ value: note, style: { wrapText: true } })
    expect(cell('A1')?.style?.bold).toBe(true)
    expect(width(2)).toBe(18)
    expect(height(3)).toBeGreaterThan(40)
    const sheet = new OfficePackage(result.bytes).xml('xl/worksheets/sheet1.xml')
    const setup = descendants(sheet, NS.sheet, 'pageSetup')[0]
    expect(descendants(sheet, NS.sheet, 'pageSetUpPr')[0].getAttribute('fitToPage')).toBe('1')
    expect(['paperSize', 'orientation', 'fitToWidth', 'fitToHeight'].map(key => setup.getAttribute(key))).toEqual(['9', 'landscape', '1', '0'])
    expect(descendants(sheet, NS.sheet, 'pane')[0].getAttribute('ySplit')).toBe('1')
  })

  it('uses the calculated text and numbers, distinguishes roles, and keeps hand edits after recalculation', async () => {
    const note = '请等站务员确认下一班的出发时间，并核对每位乘客的纸质票号，最后交给站长复核。'
    const content = officeCreateContentSchema.parse({ format: 'xlsx', sheets: [{
      name: '票款', rows: [
        ['交班核账'], ['数量', '单价', '合计'], [1234567890, 129.5, { formula: 'A3*B3' }],
        ['小计', null, { formula: 'SUM(C3:C3)' }], [{ formula: 'IF(A3>0,"' + note + '","")' }],
        ['附注', null, '保留右格'], ['补录', null, null],
      ],
      regions: [
        { range: 'A1:C1', role: 'title' }, { range: 'A2:C2', role: 'header' },
        { range: 'A3', role: 'input' }, { range: 'C3', role: 'output', numberFormat: '#,##0.00' },
        { range: 'A4:C4', role: 'total' }, { range: 'A5:C5', role: 'note' },
        { range: 'A6:C6', role: 'section' }, { range: 'A7:C7', role: 'note' }, { range: 'B7', role: 'input' },
      ],
    }] })
    if (content.format !== 'xlsx') throw new Error('Expected Excel')
    const result = await applyOfficeContent(undefined, { ...content, operation: 'create' })
    expect(result.calculation?.status).toBe('complete')
    const before = read(result.bytes)
    expect(before.sheet.mergedRanges).toEqual(['A1:C1', 'A5:C5'])
    expect(before.cell('C6')?.value).toBe('保留右格')
    expect(before.cell('A3')?.style).toMatchObject({ background: '#DFEEFF', color: '#104B9F', border: { right: { style: 'medium' } } })
    expect(before.cell('B7')?.style?.background).toBe(before.cell('A3')?.style?.background)
    expect(before.cell('C3')).toMatchObject({ display: '159,876,541,755.00', style: { background: '#CBF1E6', horizontal: 'center' } })
    expect(before.cell('A4')?.style?.border?.top?.style).toBe('medium')
    expect(before.width(3)).toBeGreaterThan(20)
    expect(before.cell('A5')).toMatchObject({ value: note, style: { wrapText: true } })
    expect(before.height(5)).toBeGreaterThan(30)
    const edited = await applyOfficeContent(result.bytes, { format: 'xlsx', operation: 'edit', edits: [
      { type: 'columnWidth', sheet: '票款', column: 3, width: 29 },
      { type: 'rowHeight', sheet: '票款', row: 5, height: 68 },
      { sheet: '票款', cell: 'A3', value: 12 },
    ] })
    const after = read(edited.bytes)
    expect(after.cell('C3')).toMatchObject({ formula: 'A3*B3', display: '1,554.00' })
    expect(after.width(3)).toBe(29)
    expect(after.height(5)).toBe(68)
  })

  it('keeps the sign in labelled number formats and wraps a long unstyled formula result', async () => {
    const note = '领用器材时按清单签收，归还前由当值人员逐项复核数量。'
    const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
      { name: '借还', rows: [[9], [-11360], [0]], regions: [
        { range: 'A1:A3', role: 'output', numberFormat: '"多 "#,##0" 件";"少 "#,##0" 件";"相符"' },
      ] },
      { name: '内容', rows: [[note, { formula: 'A1' }]], columnWidths: [20, 16] },
    ] })
    const view = inspectOfficeContent(result.bytes, 'xlsx')
    if (view.format !== 'xlsx') throw new Error('Expected Excel')
    expect(view.sheets[0].cells.map(cell => cell.display)).toEqual(['多 9 件', '少 11,360 件', '相符'])
    expect(view.sheets[1].cells.find(cell => cell.cell === 'B1')).toMatchObject({ value: note, style: { wrapText: true } })
  })
})
