// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, OfficePackage } from '../../src/main/workbench/office/officePackage'

const chartNs = 'http://schemas.openxmlformats.org/drawingml/2006/chart'

function read(bytes: Uint8Array) {
  const data = inspectOfficeContent(bytes, 'pptx')
  if (data.format !== 'pptx') throw Error(data.format)
  const slide = data.slides[0], shape = slide.shapes.find(s => s.chart)!, chart = shape.chart!
  const file = new OfficePackage(bytes)
  const book = inspectOfficeContent(file.parts[chart.embeddedWorkbook!], 'xlsx')
  if (book.format !== 'xlsx') throw Error(book.format)
  const update = (series: number, point: number, value: number) => applyOfficeContent(bytes, {
    format: 'pptx', operation: 'edit', edits: [{
      type: 'chartValue', slide: 0, shapeId: shape.shapeId, part: slide.part, partVersion: slide.partVersion,
      chartPart: chart.part, chartVersion: chart.partVersion, series, point, value,
    }],
  })
  return { file, sheet: book.sheets[0], chart, update }
}

async function mixedChart(formula = 'B3*2') {
  const initial = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title: '两次读数', chart: { type: 'column', categories: ['甲', '多'], series: [
      { name: '原值', values: [2, 6] }, { name: '折算', values: [4, 12] },
    ] } },
  ] })
  const { file, sheet, chart } = read(initial.bytes)
  const embedded = chart.embeddedWorkbook!
  const book = await applyOfficeContent(file.parts[embedded], { format: 'xlsx', operation: 'edit', edits: [
    { sheet: sheet.name, cell: 'C3', value: { formula } },
    { sheet: sheet.name, cell: 'A3', value: { formula: 'IF(B3>5,"多","少")' } },
  ] })
  file.setBinary(embedded, book.bytes)
  // An author customised a legend entry independently of the worksheet header.
  const series = descendants(file.xml(chart.part), chartNs, 'ser')[0]
  const tx = descendants(series, chartNs, 'tx')[0]
  descendants(tx, chartNs, 'v')[0].textContent = '人工图例'
  file.write(chart.part)
  return read(file.save())
}

it('edits a constant next to a formula and refreshes dependent series and repeated category caches', async () => {
  const original = await mixedChart()
  const first = read((await original.update(0, 0, 3)).bytes)
  expect(first.chart.series[0].values[0].value).toBe(3)
  expect(first.sheet.cells.find(c => c.cell === 'C3')).toMatchObject({ formula: 'B3*2', value: 12 })
  const updated = read((await first.update(0, 1, 4)).bytes)
  expect(updated.chart.series.map(s => s.name)).toEqual(['人工图例', '折算'])
  expect(updated.chart.series.map(s => s.categories)).toEqual([['甲', '少'], ['甲', '少']])
  expect(updated.chart.series.map(s => s.values.map(p => p.value))).toEqual([[3, 4], [4, 8]])
  expect(updated.sheet.cells.find(c => c.cell === 'C3')).toMatchObject({ formula: 'B3*2', value: 8 })
})

it('keeps formula sources intact and reports failed recalculation without returning a partial edit', async () => {
  const original = await mixedChart('72/B3')
  await expect(original.update(1, 1, 10)).rejects.toThrow('C3 是公式')
  await expect(original.update(0, 1, 0)).rejects.toThrow('关联公式未能完整重算')
})
