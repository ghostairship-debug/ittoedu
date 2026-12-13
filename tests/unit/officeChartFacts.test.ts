// @vitest-environment node
import { expect, it } from 'vitest'
import { strToU8 } from 'fflate'
import { chartFacts, chartTextWriter } from '../../src/main/workbench/office/officeChartFacts'
import type { OfficeDiagnostic } from '../../src/shared/workbench/officeFiles'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { createPptx, inspectPptx } from '../../src/main/workbench/office/pptxContent'

async function presentation() {
  return new OfficePackage(await createPptx({ format: 'pptx', operation: 'create', slides: [
    { title: '取号机' },
    { title: '新版中位数为 4？', chart: { type: 'column', categories: ['1', '2', '3', '4', '5', '6', '7'], series: [
      { name: '旧版', values: [4, 5, 4, 6, 6, 5, 5] }, { name: '新版', values: [3, 3, 4, 22, 3, 4, 3] },
    ] } },
  ] }))
}

it('computes each series from its saved points and leaves the editable point order intact', async () => {
  const inspection = inspectPptx(await presentation())
  const { shapeId, chart } = inspection.slides[1].shapes.find(shape => shape.chart)!
  expect(chartFacts(inspection)).toEqual([
    { slide: 1, shapeId, series: 0, name: '旧版', count: 7, sum: 35, mean: 5, median: 5, min: 4, max: 6 },
    { slide: 1, shapeId, series: 1, name: '新版', count: 7, sum: 42, mean: 6, median: 3, min: 3, max: 22 },
  ])
  expect(chart!.series[1].values[3]).toEqual({ index: 3, value: 22 })
  expect(chartFacts({ ...inspection, slides: inspection.slides.slice(0, 1) })).toBeUndefined()
})

it('keeps explicit zeroes apart from blanks, errors and trailing gaps without treating categories as names', async () => {
  const file = await presentation()
  const { shapeId, chart } = inspectPptx(file).slides[1].shapes.find(shape => shape.chart)!
  file.setBinary(chart!.part, strToU8(`<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
    <c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="8"/>
      <c:cat><c:strLit><c:pt idx="0"><c:v>一月</c:v></c:pt></c:strLit></c:cat>
      <c:val><c:numRef><c:numCache><c:ptCount val="6"/>
        <c:pt idx="0"><c:v> </c:v></c:pt><c:pt idx="1"><c:v>0</c:v></c:pt>
        <c:pt idx="2"><c:v>#N/A</c:v></c:pt><c:pt idx="3"><c:v>-2.5E1</c:v></c:pt>
        <c:pt idx="4"><c:v/></c:pt>
      </c:numCache></c:numRef></c:val>
    </c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`))
  const inspection = inspectPptx(file)
  const series = inspection.slides[1].shapes.find(shape => shape.chart)!.chart!.series[0]
  expect(series.categories?.[0]).toBe('一月')
  expect(series.values).toEqual([{ index: 1, value: 0 }, { index: 3, value: -25 }])
  expect(chartFacts(inspection)).toEqual([{ slide: 1, shapeId, series: 8, name: '', count: 2, sum: -25, mean: -12.5,
    median: -12.5, min: -25, max: 0, missing: 4, basis: expect.stringContaining('未补零') }])
  series.values = []
  expect(chartFacts(inspection)).toBeUndefined()
})

it('joins disordered caches by index, without silently dropping a tied point without a label', async () => {
  const file = await presentation()
  const { chart } = inspectPptx(file).slides[1].shapes.find(shape => shape.chart)!
  file.setBinary(chart!.part, strToU8(`<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
    <c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:tx><c:v>A</c:v></c:tx>
      <c:cat><c:numLit><c:pt idx="2"><c:v>2026</c:v></c:pt><c:pt idx="0"><c:v>2024</c:v></c:pt></c:numLit></c:cat>
      <c:val><c:numLit><c:pt idx="2"><c:v>6</c:v></c:pt><c:pt idx="1"><c:v>6</c:v></c:pt>
        <c:pt idx="0"><c:v>9</c:v></c:pt></c:numLit></c:val>
    </c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`))
  const diagnostics: OfficeDiagnostic[] = []
  const write = chartTextWriter(inspectPptx(file), diagnostics)
  expect(write('{{A[2026]}} {{A[1]}} {{A.delta}} {{A.maxLabel}} {{A.minLabel}}', 0)).toBe('6 9 -3 2024 {{A.minLabel}}')
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0].message).toContain('{{A.minLabel}}')
})

it('computes scatter statistics and missing counts independently for each axis', async () => {
  const file = await presentation()
  const { shapeId, chart } = inspectPptx(file).slides[1].shapes.find(shape => shape.chart)!
  file.setBinary(chart!.part, strToU8(`<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
    <c:chart><c:plotArea><c:scatterChart><c:ser><c:idx val="3"/><c:tx><c:v>甲</c:v></c:tx>
      <c:xVal><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>12</c:v></c:pt><c:pt idx="2"><c:v>1</c:v></c:pt></c:numLit></c:xVal>
      <c:yVal><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1e16</c:v></c:pt><c:pt idx="1"><c:v>1</c:v></c:pt><c:pt idx="2"><c:v>-1e16</c:v></c:pt></c:numLit></c:yVal>
    </c:ser></c:scatterChart></c:plotArea></c:chart></c:chartSpace>`))
  expect(chartFacts(inspectPptx(file))).toEqual([
    { slide: 1, shapeId, series: 3, name: '甲', axis: 'x', count: 2, sum: 13, mean: 6.5, median: 6.5,
      min: 1, max: 12, missing: 1, basis: expect.any(String) },
    { slide: 1, shapeId, series: 3, name: '甲', axis: 'y', count: 3, sum: 1, mean: 1 / 3, median: 1, min: -1e16, max: 1e16 },
  ])
})
