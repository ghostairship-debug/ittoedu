// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { calculateXlsxTrialSeriesOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectXlsx } from '../../src/main/workbench/office/xlsxContent'
import { calculateXlsxTrialSeries } from '../../src/main/workbench/office/xlsxTrialSeries'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { projectModel, openReadings } from '../helpers/glxOfficeSession'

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
  expect(trial.decision).toMatchObject({
    cell: 'I1', reading: 'I4', threshold: { cell: 'F1', value: .7 },
    denominator: 60, inputLabel: '乙班 · 报名',
  })
  expect(trial.decision?.unit).toBeUndefined()
  expect(trial.decision?.numerator?.slice(23, 25)).toEqual([41, 42])
  expect(trial.decision?.achieved.indexOf(true)).toBe(24)
  const project = modelToProjectData(projectModel({ '报名.xlsx': bytes }, {
    links: [], trials: [{ id: '报名', path: '报名.xlsx', sheet: '报名', input: 'C3', minimum: 0, maximum: 40, outputs: ['I1', 'I2', 'I3', 'I4'] }],
  }))
  const reader = (await openReadings(project)).sheet('报名')
  const results = (value: number) => {
    const output = reader.trial({ C3: value })
    return [output.I1, ...['I2', 'I3', 'I4'].map(key => (Number(output[key]) * 100).toFixed(1) + '%')]
  }
  for (let n = 0; n <= 40; n++) expect(results(n)).toEqual(row(n))
  expect(() => reader.cell('C3')).toThrow('未开放')
  expect(() => results(41)).toThrow(RangeError)
  expect(() => results(23.5)).toThrow(RangeError)
  const original = inspectXlsx(new OfficePackage(bytes)).sheets[0].cells
  expect(original.find(item => item.cell === 'C3')?.value).toBe(23)
  expect(original.find(item => item.cell === 'I1')?.value).toBe('旧标题')
  expect(original.find(item => item.cell === 'I4')?.value).toBe(0.123)
}, 30000)

it('uses workbook results for shifted references, a changed threshold and row-dependent calculations', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('组别')
  sheet.addRows([['组别', '人数', '已到', null, '底线', .75, null, '组别', { formula: 'IF($F1<=I$3,"到齐 A1","等待")' }],
    ['东区', 4, 2, null, null, null, null, '东区', { formula: 'C2/B2' }],
    [null, null, null, null, null, null, null, '总计', { formula: 'SUM(C$2:$C2)/SUM(B2:$B$2)' }]])
  sheet.getCell('C2').dataValidation = whole(4)
  sheet.getCell('I3').numFmt = '0%'
  const run = async () => calculateXlsxTrialSeries(new OfficePackage(new Uint8Array(await book.xlsx.writeBuffer())),
    { sheet: '组别', input: 'C2', range: 'H1:I3' })
  const result = await run()
  expect(result.decision).toMatchObject({
    achieved: [false, false, false, true, true], numerator: [0, 1, 2, 3, 4], denominator: 4,
    inputLabel: '东区 · 已到', threshold: { cell: 'F1', value: .75, label: '底线' },
  })
  expect(result.cells[0].values).toEqual(['等待', '等待', '等待', '到齐 A1', '到齐 A1'])
  sheet.getCell('I2').value = { formula: 'ROW()+C2' }
  expect((await run()).cells[1].values).toEqual(['2', '3', '4', '5', '6'])
  sheet.getCell('I1').value = { formula: 'IF($F1<I$3,"到齐 A1","等待")' }
  expect((await run()).decision).toMatchObject({ strict: true, achieved: [false, false, false, false, true] })
  sheet.getColumn(6).hidden = true
  expect((await run()).decision).toBeUndefined()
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
