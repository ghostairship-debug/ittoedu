import { z } from 'zod'

const finite = z.number().finite()
const id = z.string().min(1)
const category = z.object({ id, label: z.string() }).strict()
// A short series omits trailing values. An explicit null is an authored gap.
const chartValue = finite.nullable()
const point = z.object({ id, categoryId: id, value: chartValue.optional() }).strict()
const series = z.object({ id, name: z.string(), color: z.string(), points: z.array(point).min(1),
  unassignedValues: z.array(chartValue).optional() }).strict()
const inputChartType = z.enum(['bar', 'line', 'area', 'pie', 'donut'])
/** Author table values; optional identities select already observed categories/series. */
export const chartTableDataSchema = z.object({
  type: inputChartType.optional().describe('短业务输入中的图表类型；显式外层chartType优先。类型仅用于准备正式chartType，不作为额外作者字段保存。'),
  categories: z.array(z.object({ id: id.optional(), label: z.string() }).strict()).min(1),
  series: z.array(z.object({ id: id.optional(), name: z.string(), color: z.string().optional(), values: z.array(chartValue).min(1) }).strict()).min(1),
}).strict()
/** Existing typed-HTML expression; identity allocation stays with the chart owner. */
export const chartExpressionSchema = z.object({
  chartType: inputChartType.optional(),
  title: z.string().optional(),
  categories: z.array(z.string()).min(1),
  series: z.array(z.object({ name: z.string(), color: z.string().optional(), values: z.array(chartValue) }).strict()).min(1),
  style: z.record(z.string(), z.unknown()).optional(),
}).strict()
const commonStyle = z.object({
  backgroundColor: z.string(), backgroundOpacity: finite.min(0).max(1),
  fontFamily: z.string().min(1), fontSize: finite.positive(), textColor: z.string(),
  showLegend: z.boolean(), legendPosition: z.enum(['top', 'right', 'bottom', 'left']), showDataLabels: z.boolean(),
}).strict()
const fields = { title: z.string(), categories: z.array(category).min(1) }
/** Professional chart data, independent of page/carrier and history. */
export const chartDataSchema = z.discriminatedUnion('chartType', [
  z.object({ ...fields, chartType: z.enum(['bar', 'line', 'area']), series: z.array(series).min(1),
    style: commonStyle.extend({ showCategoryAxis: z.boolean(), showValueAxis: z.boolean(), showGridLines: z.boolean(),
      barDirection: z.enum(['vertical', 'horizontal']).optional(), valueMin: finite.optional(), valueMax: finite.optional() }).strict() }).strict(),
  z.object({ ...fields, chartType: z.literal('pie'), series: z.tuple([series]), style: commonStyle }).strict(),
  z.object({ ...fields, chartType: z.literal('donut'), series: z.tuple([series]), style: commonStyle.extend({ holeSize: finite.min(10).max(90) }).strict() }).strict(),
]).superRefine((chart, ctx) => {
  const unique = (ids: string[], path: (string | number)[]) => {
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path, message: '图表内身份不能重复' })
  }
  unique(chart.categories.map(value => value.id), ['categories'])
  unique(chart.series.map(value => value.id), ['series'])
  unique(chart.series.flatMap(value => value.points.map(p => p.id)), ['series'])
  for (const [s, item] of chart.series.entries()) {
    if (item.points.length !== chart.categories.length || item.points.some((p, i) => p.categoryId !== chart.categories[i]?.id))
      ctx.addIssue({ code: 'custom', path: ['series', s, 'points'], message: '数据点应与分类身份和顺序对应' })
    if ((chart.chartType === 'pie' || chart.chartType === 'donut') &&
      (item.points.some(p => p.value != null && p.value < 0) || !item.points.some(p => p.value != null && p.value > 0)))
      ctx.addIssue({ code: 'custom', path: ['series', s, 'points'], message: '饼图和环形图需非负数据，且至少有一个正值' })
  }
  if ('valueMin' in chart.style && chart.style.valueMin !== undefined && chart.style.valueMax !== undefined && chart.style.valueMin >= chart.style.valueMax)
    ctx.addIssue({ code: 'custom', path: ['style', 'valueMin'], message: '坐标最小值应小于最大值' })
  if (chart.chartType !== 'bar' && 'barDirection' in chart.style && chart.style.barDirection !== undefined)
    ctx.addIssue({ code: 'custom', path: ['style', 'barDirection'], message: '横向方向仅用于条形图' })
})
export type ChartData = z.infer<typeof chartDataSchema>

/** Points are in category order. Keep positional gaps when later cells have data. */
export function chartSeriesValues(series: ChartData['series'][number]): (number | null)[] {
  const values = series.points.map(point => point.value)
  if (!series.unassignedValues?.length) {
    while (values.length && values[values.length - 1] === undefined) values.pop()
  }
  return values.map(value => value ?? null).concat(series.unassignedValues ?? [])
}

export function createChartData(): ChartData {
  return { chartType: 'bar', title: '数据比较', categories: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }],
    series: [{ id: 'series-1', name: '系列一', color: '#2563eb', points: [{ id: 'p-a', categoryId: 'a', value: 20 }, { id: 'p-b', categoryId: 'b', value: 35 }] }],
    style: { backgroundColor: '#ffffff', backgroundOpacity: 0, fontFamily: 'Noto Sans SC', fontSize: 20, textColor: '#1f2937',
      showLegend: true, legendPosition: 'bottom', showDataLabels: true, showCategoryAxis: true, showValueAxis: true, showGridLines: true } }
}
