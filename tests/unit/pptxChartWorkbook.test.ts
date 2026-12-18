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

it('checks the visible category even when swapped rows have identical numbers', async () => {
  const initial = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title: '两班人数', chart: { type: 'column', categories: ['一班', '二班'], series: [{ name: '实到', values: [41, 41] }] } },
  ] })
  const { file, sheet, chart } = read(initial.bytes)
  const embedded = chart.embeddedWorkbook!
  const swapped = await applyOfficeContent(file.parts[embedded], { format: 'xlsx', operation: 'edit', edits: [
    { sheet: sheet.name, cell: 'A2', value: '二班' }, { sheet: sheet.name, cell: 'A3', value: '一班' },
  ] })
  file.setBinary(embedded, swapped.bytes)
  const stale = read(file.save())
  expect(stale.chart.series[0].categories).toEqual(['一班', '二班'])
  await expect(stale.update(0, 0, 49)).rejects.toThrow(/一班.*!A2.*二班/)
})

it('preserves a workbook-only correction while editing a different point', async () => {
  const { file, sheet, chart } = await mixedChart()
  const embedded = chart.embeddedWorkbook!
  const corrected = await applyOfficeContent(file.parts[embedded], { format: 'xlsx', operation: 'edit', edits: [
    { sheet: sheet.name, cell: 'B2', value: 17 },
  ] })
  file.setBinary(embedded, corrected.bytes)
  const stale = read(file.save())
  await expect(stale.update(0, 0, 9)).rejects.toThrow(/数值.*!B2.*17/)
  const updated = read((await stale.update(0, 1, 4)).bytes)
  expect(updated.sheet.cells.find(c => c.cell === 'B2')?.value).toBe(17)
  expect(updated.chart.series[0].name).toBe('人工图例')
  expect(updated.sheet.cells.find(c => c.cell === 'C3')).toMatchObject({ formula: 'B3*2', value: 8 })
})

it('keeps named series and linked notes attached to their columns when two headers swap', async () => {
  const made = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', chartText: 'linked', slides: [
    { title: '活动', notes: '实到 {{实到.sum}}，预约 {{预约.sum}}', chart: { type: 'column', categories: ['上午', '下午'],
      series: [{ name: '预约', values: [48, 72] }, { name: '实到', values: [48, 61] }] } },
  ] })
  const { file, sheet, chart } = read(made.bytes)
  const path = chart.embeddedWorkbook!
  const swapped = await applyOfficeContent(file.parts[path], { format: 'xlsx', operation: 'edit',
    edits: Object.entries({ B1: '实到', C1: '预约', B3: 61, C3: 72 }).map(([cell, value]) => ({ sheet: sheet.name, cell, value })) })
  file.setBinary(path, swapped.bytes)
  const bytes = file.save()
  await expect(read(bytes).update(1, 0, 45)).rejects.toThrow(/实到.*C1.*预约/)
  const inspect = (input: Uint8Array) => {
    const data = inspectOfficeContent(input, 'pptx')
    if (data.format !== 'pptx') throw Error(data.format)
    const slide = data.slides[0], shape = slide.shapes.find(s => s.chart)!
    return { slide, target: { part: slide.part, partVersion: slide.partVersion, slide: 0, shapeId: shape.shapeId,
      chartPart: shape.chart!.part, chartVersion: shape.chart!.partVersion } }
  }
  const aligned = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', chartText: 'linked',
    edits: [{ type: 'chartRefresh', ...inspect(bytes).target }] })
  const edited = await applyOfficeContent(aligned.bytes, { format: 'pptx', operation: 'edit', chartText: 'linked',
    edits: [{ type: 'chartValue', ...inspect(aligned.bytes).target, series: 1, point: 0, value: 45 }] })
  const result = read(edited.bytes)
  expect(result.sheet.cells.find(c => c.cell === 'B2')?.value).toBe(45)
  expect(result.sheet.cells.find(c => c.cell === 'C2')?.value).toBe(48)
  expect(inspect(edited.bytes).slide.notes).toBe('实到 106，预约 120')
})
