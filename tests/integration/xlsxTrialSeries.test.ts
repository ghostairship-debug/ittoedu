// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { calculateXlsxTrialSeriesOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectXlsx } from '../../src/main/workbench/office/xlsxContent'
import { calculateXlsxTrialSeries } from '../../src/main/workbench/office/xlsxTrialSeries'
import { bindTableTrial, setTableTrial } from '../../src/core/course/tableTrial'
import { createTableContentData } from '../../src/components/table/content'

function whole(max: number): ExcelJS.DataValidation {
  return { type: 'whole', operator: 'between', formulae: [0, max], showErrorMessage: true }
}

it('recalculates the complete 0–40 series in one worker without publishing the input or using old formula caches', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('报名')
  sheet.addRows([['班级', '人数', '报名'], ['甲班', 20, 18], ['乙班', 40, 23]])
  sheet.getCell('C3').dataValidation = whole(40)
  sheet.getCell('F1').value = 0.7
  sheet.getCell('H1').value = '班级'
  sheet.getCell('I1').value = { formula: 'IF(I4>=$F$1,"成行","暂缓")', result: '旧标题' }
  for (const [index, [label, formula]] of [['甲班', 'C2/B2'], ['乙班', 'C3/B3'], ['合计', 'SUM(C2:C3)/SUM(B2:B3)']].entries()) {
    sheet.getCell('H' + (index + 2)).value = label
    const rate = sheet.getCell('I' + (index + 2))
    rate.value = { formula, result: 0.123 }
    rate.numFmt = '0.0%'
  }
  const bytes = new Uint8Array(await book.xlsx.writeBuffer())
  const trial = await calculateXlsxTrialSeriesOffThread(bytes, { sheet: '报名', input: 'C3', range: 'H1:I4' })
  expect(trial).toMatchObject({ input: 'C3', original: 23, minimum: 0, maximum: 40 })
  expect(trial.cells.map(item => item.cell)).toEqual(['I1', 'I2', 'I3', 'I4'])
  expect(trial.cells.every(item => item.values.length === 41)).toBe(true)
  const row = (input: number) => trial.cells.map(item => item.values[input])
  expect(row(0)).toEqual(['暂缓', '90.0%', '0.0%', '30.0%'])
  expect(row(23)).toEqual(['暂缓', '90.0%', '57.5%', '68.3%'])
  expect(row(24)).toEqual(['成行', '90.0%', '60.0%', '70.0%'])
  expect(row(40)).toEqual(['成行', '90.0%', '100.0%', '96.7%'])
  const bound = bindTableTrial(createTableContentData({ rows: [
    ['班级', '旧标题'], ['甲班', '12.3%'], ['乙班', '12.3%'], ['合计', '12.3%'],
  ] }), { series: trial, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] } })
  const results = (value: number) => setTableTrial(bound, value).rows.map(row => row.cells[1].text)
  for (let n = 0; n <= 40; n++) expect(results(n)).toEqual(row(n))
  expect(bound.rows.map(row => row.cells[1].text)).toEqual(row(23))
  expect(() => setTableTrial(bound, 41)).toThrow('整数')
  expect(() => setTableTrial(bound, 23.5)).toThrow('整数')
  const original = inspectXlsx(new OfficePackage(bytes)).sheets[0].cells
  expect(original.find(item => item.cell === 'C3')?.value).toBe(23)
  expect(original.find(item => item.cell === 'I1')?.value).toBe('旧标题')
  expect(original.find(item => item.cell === 'I4')?.value).toBe(0.123)
}, 30000)

async function sample(formula: string, maximum = 2) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('表')
  sheet.addRow([1, { formula, result: 9 }, { formula: 'A1*10', result: 10 }])
  sheet.addRow([{ formula: 'A1+1', result: 2 }])
  sheet.getCell('A1').dataValidation = whole(maximum)
  sheet.getCell('A1').numFmt = '0.00'
  sheet.getRow(2).hidden = true
  sheet.getColumn(3).hidden = true
  return new OfficePackage(new Uint8Array(await book.xlsx.writeBuffer()))
}

const selection = { sheet: '表', input: 'A1', range: 'A1:C2' }

it('includes the formatted input only when selected and omits hidden results', async () => {
  const trial = await calculateXlsxTrialSeries(await sample('A1*3'), selection)
  expect(trial.cells).toEqual([{ cell: 'A1', values: ['0.00', '1.00', '2.00'] }, { cell: 'B1', values: ['0', '3', '6'] }])
}, 15000)

it('rejects invalid bounds, disconnected output, volatile output and errors even with old cached values', async () => {
  await expect(calculateXlsxTrialSeries(await sample('A1*3', 101), selection)).rejects.toThrow('整数范围')
  await expect(calculateXlsxTrialSeries(await sample('1+1'), selection)).rejects.toThrow('没有随 A1 变化')
  await expect(calculateXlsxTrialSeries(await sample('RAND()'), selection)).rejects.toThrow('随机数')
  await expect(calculateXlsxTrialSeries(await sample('1/(2-A1)'), selection)).rejects.toThrow(/A1 = 2.*B1.*#DIV\/0!/)
}, 15000)
