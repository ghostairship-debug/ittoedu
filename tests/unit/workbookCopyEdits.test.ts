import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { confirmWorkbookReadings, workbookCopyEdits, workbookReadingCandidates } from '../../src/core/office/linkage/workbookRowIdentity'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import type { Worksheet } from '../../src/shared/workbench/xlsxProductivity'

function book(values: Record<string, number | string>, cache = 6): Worksheet[] {
  const cells: Worksheet['cells'] = Object.entries({ A1: '区域', B1: '件数', C1: '重量', A2: '中区', B2: 2, C2: 4,
    A3: '北区', B3: 3, C3: 8, ...values }).map(([cell, value]) => ({ cell, value }))
  cells.push({ cell: 'D2', value: cache, formula: 'B2+C2' })
  return [{ name: '仓库', part: 'xl/worksheets/sheet1.xml', sheetId: '1', cells }]
}

it('returns only authored inputs and keeps a conflicting cell while accepting an independent one', () => {
  const { edits, notices } = workbookCopyEdits(book({}), book({ B2: 5, C3: 12 }, 9), book({ B2: 6, B3: 7 }, 10))
  expect(edits).toEqual([{ sheet: '仓库', cell: 'C3', value: 12 }])
  expect(notices).toEqual([expect.stringContaining('仓库!B2')])
  expect(workbookCopyEdits(book({}), book({ C3: 12 }), book({ C3: 12 })).edits).toEqual([])
})

it('keeps values when a row, column or worksheet identity changed or became ambiguous', () => {
  const returned = book({ B2: 5 })
  for (const moved of [book({ A2: '北区', A3: '中区' }), book({ A3: '中区' }), book({ B1: '重量', C1: '件数' }),
    book({ C1: '件数' }), [{ ...book({})[0], sheetId: '2' }]]) {
    expect(workbookCopyEdits(book({}), returned, moved).edits).toEqual([])
    expect(workbookCopyEdits(book({}), moved, returned).edits).toEqual([])
  }
})

it('still offers the existing refresh choice when a formula mirrors the first row', () => {
  const before = book({}), after = book({ A2: '北区', A3: '中区' })
  for (const [sheet] of [before, after]) {
    sheet.cells.push({ cell: 'A4', value: sheet.cells.find(c => c.cell === 'A2')!.value, formula: 'A2' })
  }
  const candidates = workbookReadingCandidates(after, new Map([['仓库', new Set(['B2'])]]))
  expect(() => confirmWorkbookReadings(before, candidates, ['sent', 'back'])).toThrow('跟随名称')
})

it('does not treat repeated category labels, unrelated rows or a fixed parameter as broken identities', () => {
  const refresh = (before: Worksheet[], after: Worksheet[], ...refs: string[]) => confirmWorkbookReadings(before,
    workbookReadingCandidates(after, new Map([['仓库', new Set(refs)]])), ['sent', 'back'])
  const repeated = book({ A3: '中区', B3: 20 })
  expect(refresh(book({ A3: '中区' }), repeated, 'B3')).toEqual([])
  expect(refresh(book({}), repeated, 'A2', 'A3')).toEqual([])
  expect(refresh(book({}), book({ A3: '新区域' }), 'B3')).toEqual([])
  expect(refresh(book({}), book({ A3: '', B3: 20 }), 'B3')).toEqual([])
  expect(refresh(book({ E2: 4 }), book({ A3: '中区', B3: 20, E2: 5 }), 'E2')).toEqual([])
  expect(refresh(book({ A4: '临时', B4: 7 }), book({ A3: '中区', B3: 20, A4: '临时', B4: 8 }), 'B4')).toEqual([])
  expect(() => refresh(book({}), book({ A4: '中区', B4: 7 }), 'B2')).toThrow(/中区.*B2.*重名/)
  expect(() => refresh(book({}), repeated, 'B3')).toThrow(/重名.*\n仓库.*北区.*B3/)
  expect(() => refresh(book({}), book({ A3: '中区' }), 'C2')).toThrow(/重名.*\n仓库.*中区.*C2/)
  const shifted = book({ A2: '北区', A3: '新区域' })
  expect(() => refresh(book({}), shifted, 'B3')).toThrow(/北区.*B3.*换行/)
  expect(() => refresh(book({}), shifted, 'B2')).toThrow(/中区.*B2.*换行/)
  expect(refresh(book({ E2: 4 }), book({ A2: '北区', A3: '新区域', E2: 5 }), 'E2')).toEqual([])
})

it('asks only about a used heading and never infers a destination from matching cell values', () => {
  const refresh = (after: Worksheet[], ref: string) => confirmWorkbookReadings(book({}),
    workbookReadingCandidates(after, new Map([['仓库', new Set([ref])]])), ['sent', 'back'])
  const swapped = book({ B1: '重量', C1: '件数' })
  expect(refresh(swapped, 'D2')).toEqual([])
  expect(() => refresh(swapped, 'B2')).toThrow(/B2.*件数.*C2.*重量/)
  expect(() => refresh(book({ B1: '重量' }), 'C3')).toThrow(/C3.*重名/)
  expect(() => refresh(book({ B1: '重量', C1: '新标题' }), 'C3')).toThrow(/C3.*无法完整对应/)
  expect(() => refresh(book({ B1: '重量', C1: '件数', A2: '北区', A3: '中区' }), 'B2'))
    .toThrow(/B2.*件数.*C3.*重量/)
})

it('counts calculated duplicate labels and headings without using formulas as identifiers', () => {
  for (const [address, value] of [['A3', '中区'], ['C1', '件数']]) {
    const local = book({ [address]: value })
    local[0].cells.find(c => c.cell === address)!.formula = '"' + value + '"'
    expect(workbookCopyEdits(book({}), book({ B2: 5 }), local).edits).toEqual([])
  }
})

it('compares dates as calendar values and writes changed dates in the project date system only', async () => {
  async function table(date1904: boolean, changed: boolean) {
    const workbook = new ExcelJS.Workbook()
    workbook.properties.date1904 = date1904
    const sheet = workbook.addWorksheet('仓库')
    sheet.addRow(['区域', '件数', '入库日期', '出库时间', '计时'])
    sheet.addRow(['中区', changed ? 45046 : 46508, new Date('2027-05-01T00:00:00Z'),
      new Date(changed ? '2027-05-03T12:00:00Z' : '2027-05-02T12:00:00Z'), changed ? 0.75 : 0.25])
    sheet.getCell('D2').numFmt = 'yyyy-mm-dd hh:mm'
    sheet.getCell('E2').numFmt = 'h:mm'
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())
    return (await projectEmbeddedWorkbook({ id: 'warehouse', bytes })).snapshot.inspection.sheets
  }
  for (const date1904 of [false, true]) {
    const original = await table(date1904, false)
    const { edits, notices } = workbookCopyEdits(original, await table(!date1904, true), original)
    expect(notices).toEqual([])
    expect(edits).toEqual([
      { sheet: '仓库', cell: 'B2', value: 45046 },
      { sheet: '仓库', cell: 'D2', value: date1904 ? 45048.5 : 46510.5 },
      { sheet: '仓库', cell: 'E2', value: 0.75 },
    ])
  }
})
