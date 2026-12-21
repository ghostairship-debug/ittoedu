// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { inputValue, parseTsv, cellName } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import { createChartData } from '../../src/shared/nativeChartData'
import { replaceChartTableData } from '../../src/shared/nativeChartOperations'
import { buildNativeChartView } from '../../src/shared/nativeChartView'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))
const sheet = '进度', path = 'data/进度.xlsx'
const add = { type: 'chartAdd', sheet, kind: 'line', range: 'A1:C3', title: '对比' }
async function workbook(chart = false) {
  const source = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['月份', '计划', '完成'], ['一月', 20, 40], ['二月', 35, 18]] }] })
  const bytes = chart ? (await applyOfficeContent(source.bytes, { operation: 'edit', format: 'xlsx',
    edits: [{ type: 'chartAdd', sheet, kind: 'line', range: 'A1:C3', title: '对比' }] })).bytes : source.bytes
  return glxOfficeSession({ [path]: bytes })
}
function inspect(bytes: Uint8Array) {
  const book = inspectOfficeContent(bytes, 'xlsx')
  if (book.format !== 'xlsx') throw Error('Expected a workbook')
  return book.sheets[0]
}
function paste(values: string) {
  return parseTsv(values).flatMap((row, r) => row.map((text, c) => ({
    sheet, cell: cellName({ row: r + 2, column: c + 2 }), value: inputValue(text),
  })))
}
const values = (bytes: Uint8Array) => inspect(bytes).charts![0].content!.series.map(s => s.points.map(p => p.value))

it('keeps both workbook series distinguishable through a GLX save and cold open, with one chart undo', async () => {
  const scope = await workbook()
  const before = inspect(scope.bytes(path))
  await scope.edit(path, [add])
  expect(scope.owner.read().undoDepth).toBe(1)
  const reopened = await scope.save()
  const chart = inspect(reopened.files[path] as Uint8Array).charts![0].content!
  const view = buildNativeChartView(chart, { width: 600, height: 360 })
  expect(view.chartType).toBe('line')
  expect(view.title).toBe('对比')
  expect(view.cartesianSeries?.map(s => [s.name, ...s.points.map(p => p.value)])).toEqual([['计划', 20, 35], ['完成', 40, 18]])
  expect(view.legend?.items.map(s => s.color)).toEqual(view.cartesianSeries?.map(s => s.color))
  expect(new Set(view.legend?.items.map(s => s.color)).size).toBe(2)
  await scope.history('undo')
  expect(inspect(scope.bytes(path))).toEqual(before)
})

it('preserves surviving series identities and colors, allowing an intentional shared color', () => {
  const chart = createChartData()
  Object.assign(chart.series[0], { name: '系列 2', color: '#DC2626' })
  const next = replaceChartTableData(chart, { categories: chart.categories, series: [
    { name: '系列 2', values: [20, 35] }, { name: '系列 3', values: [8, 9] },
  ] })
  expect(next.series[0]).toEqual(chart.series[0])
  expect(next.series[1].id).not.toBe(next.series[0].id)
  expect(next.series[1].color.toLowerCase()).not.toBe('#dc2626')
  const edited = replaceChartTableData(next, { categories: next.categories,
    series: next.series.map(s => ({ id: s.id, name: s.name, color: '#123456', values: [8, 9] })) })
  expect(edited.series.map(s => s.color)).toEqual(['#123456', '#123456'])
})

it('applies the two values in a pasted column to separate chart categories in one history step', async () => {
  const scope = await workbook(true)
  await scope.edit(path, paste('12\r\n34.5\r\n'))
  expect(values(scope.bytes(path))).toEqual([[12, 34.5], [40, 18]])
  expect(scope.owner.read().undoDepth).toBe(1)
  await scope.history('undo')
  expect(values(scope.bytes(path))).toEqual([[20, 35], [40, 18]])
})

it('rejects a ragged series without partial changes and lets an author correct a pasted gap with zero', async () => {
  const scope = await workbook(true)
  const original = inspect(scope.bytes(path)).charts![0].content!
  expect(() => replaceChartTableData(original, { categories: original.categories,
    series: [{ name: '超出的值', values: [10, 20, 30] }] })).toThrow('分类数')
  expect(scope.owner.read().undoDepth).toBe(0)
  const pending = paste('-1.25\t5\n\t10')
  expect(pending.map(edit => edit.value)).toEqual([-1.25, 5, null, 10])
  expect(values(scope.bytes(path))).toEqual([[20, 35], [40, 18]])
  pending[2].value = inputValue('0')
  await scope.edit(path, pending)
  expect(scope.owner.read().undoDepth).toBe(1)
  expect(values(scope.bytes(path))).toEqual([[-1.25, 0], [5, 10]])
})
