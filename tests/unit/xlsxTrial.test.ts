// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { trialXlsx } from '../../src/main/workbench/office/xlsxTrial'

async function workbook(formula = '60-B1') {
  const book = new ExcelJS.Workbook()
  book.addWorksheet('试算').addRow([7, { formula: '24+5*A1', result: 59 }, { formula, result: 1 },
    { formula: 'IF(C1<0,"缺水","够用")', result: '够用' }, '原文', true])
  return new Uint8Array(await book.xlsx.writeBuffer())
}

it('recalculates only a scratch copy, returning requested inputs, dependent values and formulas', async () => {
  const bytes = await workbook()
  const observed = inspectOfficeContent(bytes, 'xlsx')
  const result = await trialXlsx(bytes, { sheet: '试算', inputs: { a1: 8, E1: '=1+1', F1: false }, read: ['C1', 'D1', 'E1', 'F1'] }, observed)
  expect(result).toMatchObject({
    status: 'complete', engine: 'univer', diagnostics: [],
    inputs: [{ cell: 'A1', before: 7, after: 8 }, { cell: 'E1', before: '原文', after: '=1+1' }, { cell: 'F1', before: true, after: false }],
    read: [{ cell: 'C1', before: 1, after: -4, formula: '60-B1' }, { cell: 'D1', before: '够用', after: '缺水' },
      { cell: 'E1', after: '=1+1' }, { cell: 'F1', after: false }],
  })
  expect(result).not.toHaveProperty('bytes')
  expect(observed).toMatchObject({ sheets: [{ cells: [{ value: 7 }, { value: 59 }, { value: 1 }, { value: '够用' }, { value: '原文' }, { value: true }] }] })
  expect(inspectOfficeContent(bytes, 'xlsx')).toEqual(observed)
}, 30000)

it('reports the circular reference and never reuses old values as trial results', async () => {
  const bytes = await workbook('60-C1')
  const result = await trialXlsx(bytes, { sheet: '试算', inputs: { A1: 8 }, read: ['C1', 'D1'] })
  expect(result.status).toBe('partial')
  expect(result.diagnostics.some(issue => issue.code === 'formula-circular-not-supported')).toBe(true)
  expect(result.read).toMatchObject([{ cell: 'C1', formula: '60-C1', before: 1, after: null }, { cell: 'D1', before: '够用', after: null }])
}, 30000)

it('keeps invalid addresses local to the trial diagnostic', async () => {
  const result = await trialXlsx(await workbook(), { sheet: '试算', inputs: { A1: 8 }, read: ['XFE1'] })
  expect(result).toMatchObject({ status: 'partial', diagnostics: [{ message: expect.stringContaining('XFE1') }] })
})
