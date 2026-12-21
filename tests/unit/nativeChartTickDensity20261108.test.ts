// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { Browser, Page } from 'playwright'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { chartDataSchema, type ChartData } from '../../src/shared/nativeChartData'
import { buildNativeChartSvg } from '../../src/shared/nativeChartSvg'
import { buildNativeChartView } from '../../src/shared/nativeChartView'

// Exact early/final author data from named-business-reflow-LzXPIl: fontSize is 20, not the visually estimated 24.
const original = chartDataSchema.parse({"title":"数据比较","categories":[{"id":"cat_uRDi0ADMAU_hggG4wi5Az","label":"纸张"},{"id":"cat_mzwn3bzz62Sc-L8_fLGOA","label":"塑料"},{"id":"cat_kl1UHbqOUM-rao8iPjcOj","label":"金属"}],"chartType":"bar","series":[{"id":"ser_32dOToaS8nKnxZK7AMRop","name":"行动前","color":"#4387c7","points":[{"id":"pt_3PIrd4WZ7yETq_inOqmWy","categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","value":4},{"id":"pt_9-Xc_4vq4vJr9PUaot43j","categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","value":3},{"id":"pt_ei1-vOCwyP9EXiKfaC8Au","categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","value":1}]},{"id":"ser_ok7v0A4ymEYuTjsX-LQjA","name":"行动后","color":"#28a987","points":[{"id":"pt_58E_p5bxI9WuScOOO7YVR","categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","value":6},{"id":"pt_D8IoGBQYjdnFJ1LRBrvjR","categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","value":4},{"id":"pt_r7LKjyKnjsYTgu20RCaVj","categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","value":2}]}],"style":{"backgroundColor":"#ffffff","backgroundOpacity":0,"fontFamily":"Noto Sans SC","fontSize":20,"textColor":"#1f2937","showLegend":true,"legendPosition":"bottom","showDataLabels":true,"showCategoryAxis":true,"showValueAxis":true,"showGridLines":true}})
const normalGeometry = {"vertical":{"chartType":"bar","width":800,"height":500,"title":"数据比较","plotArea":{"x":50,"y":32,"width":730,"height":400},"legend":{"position":"bottom","items":[{"id":"ser_32dOToaS8nKnxZK7AMRop","label":"行动前","color":"#4387c7"},{"id":"ser_ok7v0A4ymEYuTjsX-LQjA","label":"行动后","color":"#28a987"}]},"accessibleDescription":"“数据比较”（柱状图），包含分类：纸张、塑料、金属，共 2 个系列。系列“行动前”（纸张 4，塑料 3，金属 1）；系列“行动后”（纸张 6，塑料 4，金属 2）。","categories":[{"id":"cat_uRDi0ADMAU_hggG4wi5Az","label":"纸张","x":50,"width":243.33333333333334,"y":32,"height":400},{"id":"cat_mzwn3bzz62Sc-L8_fLGOA","label":"塑料","x":293.33333333333337,"width":243.33333333333334,"y":32,"height":400},{"id":"cat_kl1UHbqOUM-rao8iPjcOj","label":"金属","x":536.6666666666667,"width":243.33333333333334,"y":32,"height":400}],"horizontal":false,"cartesianSeries":[{"id":"ser_32dOToaS8nKnxZK7AMRop","name":"行动前","color":"#4387c7","bars":[{"categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":86.5,"y":165.33333333333331,"width":83.16666666666667,"height":266.6666666666667,"value":4,"color":"#4387c7"},{"categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":329.83333333333337,"y":232,"width":83.16666666666667,"height":200,"value":3,"color":"#4387c7"},{"categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":573.1666666666667,"y":365.3333333333333,"width":83.16666666666667,"height":66.66666666666669,"value":1,"color":"#4387c7"}],"points":[{"id":"pt_3PIrd4WZ7yETq_inOqmWy","categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":171.66666666666669,"y":165.33333333333331,"value":4},{"id":"pt_9-Xc_4vq4vJr9PUaot43j","categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":415.00000000000006,"y":232,"value":3},{"id":"pt_ei1-vOCwyP9EXiKfaC8Au","categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":658.3333333333334,"y":365.3333333333333,"value":1}]},{"id":"ser_ok7v0A4ymEYuTjsX-LQjA","name":"行动后","color":"#28a987","bars":[{"categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":171.66666666666669,"y":32,"width":83.16666666666667,"height":400,"value":6,"color":"#28a987"},{"categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":415.00000000000006,"y":165.33333333333331,"width":83.16666666666667,"height":266.6666666666667,"value":4,"color":"#28a987"},{"categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":658.3333333333334,"y":298.66666666666663,"width":83.16666666666667,"height":133.33333333333337,"value":2,"color":"#28a987"}],"points":[{"id":"pt_58E_p5bxI9WuScOOO7YVR","categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":171.66666666666669,"y":32,"value":6},{"id":"pt_D8IoGBQYjdnFJ1LRBrvjR","categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":415.00000000000006,"y":165.33333333333331,"value":4},{"id":"pt_r7LKjyKnjsYTgu20RCaVj","categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":658.3333333333334,"y":298.66666666666663,"value":2}]}],"valueMin":0,"valueMax":6},"horizontal":{"chartType":"bar","width":640,"height":268,"title":"数据比较","plotArea":{"x":50,"y":32,"width":564.5,"height":168},"legend":{"position":"bottom","items":[{"id":"ser_32dOToaS8nKnxZK7AMRop","label":"行动前","color":"#4387c7"},{"id":"ser_ok7v0A4ymEYuTjsX-LQjA","label":"行动后","color":"#28a987"}]},"accessibleDescription":"“数据比较”（横向条形图），包含分类：纸张、塑料、金属，共 2 个系列。系列“行动前”（纸张 4000，塑料 3000，金属 1000）；系列“行动后”（纸张 6000，塑料 4000，金属 2000）。","categories":[{"id":"cat_uRDi0ADMAU_hggG4wi5Az","label":"纸张","x":50,"width":564.5,"y":32,"height":56},{"id":"cat_mzwn3bzz62Sc-L8_fLGOA","label":"塑料","x":50,"width":564.5,"y":88,"height":56},{"id":"cat_kl1UHbqOUM-rao8iPjcOj","label":"金属","x":50,"width":564.5,"y":144,"height":56}],"horizontal":true,"cartesianSeries":[{"id":"ser_32dOToaS8nKnxZK7AMRop","name":"行动前","color":"#4387c7","bars":[{"categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":50,"y":40.4,"width":376.3333333333333,"height":17.6,"value":4000,"color":"#4387c7"},{"categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":50,"y":96.4,"width":282.25,"height":17.6,"value":3000,"color":"#4387c7"},{"categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":50,"y":152.4,"width":94.08333333333331,"height":17.6,"value":1000,"color":"#4387c7"}],"points":[{"id":"pt_3PIrd4WZ7yETq_inOqmWy","categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":426.3333333333333,"y":60,"value":4000},{"id":"pt_9-Xc_4vq4vJr9PUaot43j","categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":332.25,"y":116,"value":3000},{"id":"pt_ei1-vOCwyP9EXiKfaC8Au","categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","seriesId":"ser_32dOToaS8nKnxZK7AMRop","x":144.08333333333331,"y":172,"value":1000}]},{"id":"ser_ok7v0A4ymEYuTjsX-LQjA","name":"行动后","color":"#28a987","bars":[{"categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":50,"y":60,"width":564.5,"height":17.6,"value":6000,"color":"#28a987"},{"categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":50,"y":116,"width":376.3333333333333,"height":17.6,"value":4000,"color":"#28a987"},{"categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":50,"y":172,"width":188.16666666666666,"height":17.6,"value":2000,"color":"#28a987"}],"points":[{"id":"pt_58E_p5bxI9WuScOOO7YVR","categoryId":"cat_uRDi0ADMAU_hggG4wi5Az","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":614.5,"y":60,"value":6000},{"id":"pt_D8IoGBQYjdnFJ1LRBrvjR","categoryId":"cat_mzwn3bzz62Sc-L8_fLGOA","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":426.3333333333333,"y":116,"value":4000},{"id":"pt_r7LKjyKnjsYTgu20RCaVj","categoryId":"cat_kl1UHbqOUM-rao8iPjcOj","seriesId":"ser_ok7v0A4ymEYuTjsX-LQjA","x":238.16666666666666,"y":172,"value":2000}]}],"valueMin":0,"valueMax":6000}}
let output: string
const phase = process.env.GUOLING_CHART_TICK_PHASE ?? 'current'
let browser: Browser, page: Page
beforeAll(async () => {
  browser = await launchTestChromium()
  page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
  output = await mkdtemp(join(tmpdir(), 'chart-ticks-'))
  await writeFile(`${output}/native-chart-tick-method.json`, JSON.stringify({
    source: 'output/layout-adoption-20261108/named-business-reflow-LzXPIl/evidence.json native.chart.data and layoutChange.chart',
    actualCase: { width: 570, height: 145, authorFontSize: 20, labelFontSize: 15 },
    correction: 'The initial screenshot estimate of fontSize 24 was incorrect; the actual author data is 20.',
    horizontalFixture: 'Separate long numeric labels fixture: original values expressed at 1000 times the scale, unchanged during rendering.',
    normalGeometry: 'Frozen from the unmodified nativeChartView before the density repair; excludes gridLines only.',
    boundary: 'Actual Chrome getBoundingClientRect intersections among value-axis tick labels only. No all-text clipping, category-label or data-label gate; no App/model calls.',
  }, null, 2))
})
afterAll(async () => {
  await browser?.close()
  if (output && resolve(output).startsWith(resolve(tmpdir()) + sep)) await rm(output, { recursive: true, force: true })
})

function horizontal(): ChartData {
  const value = structuredClone(original)
  if (value.chartType !== 'bar') throw new Error('The preserved fixture must be a bar chart')
  value.style.barDirection = 'horizontal'
  for (const series of value.series) for (const point of series.points) if (point.value != null) point.value *= 1000
  return value
}
async function measured(name: string, data: ChartData, width: number, height: number) {
  const before = structuredClone(data), view = buildNativeChartView(data, { width, height }), svg = buildNativeChartSvg(data, width, height)
  expect(data).toEqual(before)
  await page.setContent(`<!doctype html><html><head><style>html,body{margin:0}#chart{width:${width}px;height:${height}px}</style></head><body><div id="chart">${svg}</div></body></html>`)
  const labels = await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return [...document.querySelectorAll<SVGTextElement>('[data-chart-value-tick]')].map(element => {
      const box = element.getBoundingClientRect()
      return { text: element.textContent ?? '', x: box.x, y: box.y, width: box.width, height: box.height }
    })
  })
  const intersections: { a: string; b: string; width: number; height: number }[] = []
  labels.forEach((a, index) => labels.slice(index + 1).forEach(b => {
    const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
    const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
    if (width > .01 && height > .01) intersections.push({ a: a.text, b: b.text, width, height })
  }))
  const facts = { name, phase, size: { width, height }, fontSize: data.style.fontSize, plotArea: view.plotArea,
    values: view.cartesianSeries?.map(series => series.points.map(point => point.value)),
    ticks: view.gridLines, labels, intersections }
  await writeFile(`${output}/native-chart-ticks-${name}-${phase}.json`, JSON.stringify(facts, null, 2))
  if (name === 'actual-short-vertical') await page.screenshot({ path: `${output}/native-chart-ticks-${name}-${phase}.png` })
  console.info('native-chart-ticks', JSON.stringify(facts))
  return { view, labels, intersections }
}
function geometry(view: ReturnType<typeof buildNativeChartView>) { const { gridLines: _ticks, ...rest } = view; return rest }

it('keeps the actual 570 by 145 value-axis labels from overlapping at authored font size 20', async () => {
  const result = await measured('actual-short-vertical', original, 570, 145)
  expect(result.labels.length).toBeGreaterThan(0)
  expect(result.intersections).toEqual([])
})

it('keeps the normal large vertical chart five ticks and its original non-tick geometry', async () => {
  const result = await measured('normal-vertical', original, 800, 500)
  expect(result.labels.map(label => label.text)).toEqual(['0', '1.5', '3', '4.5', '6'])
  expect(geometry(result.view)).toEqual(normalGeometry.vertical)
  expect(result.intersections).toEqual([])
})

it('keeps long horizontal value ticks from overlapping when their available axis is narrow', async () => {
  const result = await measured('narrow-horizontal', horizontal(), 180, 268)
  expect(result.labels.length).toBeGreaterThan(0)
  expect(result.intersections).toEqual([])
})

it('keeps the normal horizontal chart five ticks and its original non-tick geometry', async () => {
  const result = await measured('normal-horizontal', horizontal(), 640, 268)
  expect(result.labels.map(label => label.text)).toEqual(['0', '1500', '3000', '4500', '6000'])
  expect(geometry(result.view)).toEqual(normalGeometry.horizontal)
  expect(result.intersections).toEqual([])
})
