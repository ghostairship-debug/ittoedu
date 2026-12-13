// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectXlsx } from '../../src/main/workbench/office/xlsxContent'

const chartNS = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const sheet = '销售'
const inspect = (pkg: OfficePackage) => inspectXlsx(pkg).sheets[0].charts![0]

async function workbook() {
  const source = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['月份', '预算', '实际'], ['一月', 10, 15], ['二月', 20, 18]] },
  ] })
  const result = await applyOfficeContent(source.bytes, { operation: 'edit', format: 'xlsx', edits: [
    { type: 'chartAdd', kind: 'column', range: 'A1:C3', sheet, title: '北区' },
  ] })
  const pkg = new OfficePackage(result.bytes), part = inspect(pkg).chartPart!, doc = pkg.xml(part)
  const series = descendants(doc, chartNS, 'ser')
  pkg.write(part)
  return { pkg, doc, series }
}

it('keeps the plot order, series names and data references together on reopening a reordered chart', async () => {
  const { pkg, series } = await workbook()
  children(series[0], chartNS, 'order')[0].setAttribute('val', '1')
  children(series[1], chartNS, 'order')[0].setAttribute('val', '0')
  const result = await applyOfficeContent(pkg.save(), { operation: 'edit', format: 'xlsx', edits: [
    { sheet, cell: 'C1', value: '实收' }, { sheet, cell: 'C3', value: 24 },
  ] })
  const chart = inspect(new OfficePackage(result.bytes))
  expect(chart.content?.series.map(s => [s.name, ...s.points.map(p => p.value)])).toEqual([['实收', 15, 24], ['预算', 10, 20]])
  expect(chart.sources.filter(s => s.role === 'values').map(s => [s.seriesIndex, s.range])).toEqual([[0, 'C2:C3'], [1, 'B2:B3']])
})

it('uses the shared category axis when only one series declares its labels and still detects conflicts', async () => {
  const { pkg, series } = await workbook()
  const cat = children(series[0], chartNS, 'cat')[0]
  descendants(cat, chartNS, 'f')[0].textContent = '销售!B2:B3'
  expect(inspect(pkg).status).toBe('unsupported')
  series[0].removeChild(cat)
  const result = await applyOfficeContent(pkg.save(), { operation: 'edit', format: 'xlsx', edits: [{ sheet, cell: 'A3', value: '三月' }] })
  const chart = inspect(new OfficePackage(result.bytes))
  expect(chart.content?.categories.map(c => c.label)).toEqual(['一月', '三月'])
  expect(chart.content?.series.map(s => s.points[1].value)).toEqual([20, 18])
})

it('keeps word boundaries across soft breaks and paragraphs in rich chart titles', async () => {
  const { pkg, doc } = await workbook()
  const rich = descendants(doc, chartNS, 'rich')[0], paragraph = children(rich, NS.drawing, 'p')[0]
  const run = children(paragraph, NS.drawing, 'r')[0].cloneNode(true) as Element
  children(run, NS.drawing, 't')[0].textContent = '预算'
  paragraph.appendChild(doc.createElementNS(NS.drawing, 'a:br'))
  paragraph.appendChild(run)
  const second = doc.createElementNS(NS.drawing, 'a:p')
  const next = run.cloneNode(true) as Element
  children(next, NS.drawing, 't')[0].textContent = '2026'
  second.appendChild(next)
  rich.appendChild(second)
  expect(inspect(new OfficePackage(pkg.save())).content?.title).toBe('北区\n预算\n2026')
})
