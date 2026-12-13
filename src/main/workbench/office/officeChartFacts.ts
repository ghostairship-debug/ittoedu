import type { OfficeContentInspection, OfficeDiagnostic, OfficeRequest, PptxChartInspection } from '../../../shared/workbench/officeFiles'

type Series = PptxChartInspection['series'][number]
type Inspection = Extract<OfficeContentInspection, { format: 'pptx' }>

function summarize(points: Series['values'], span = 0) {
  if (!points.length) return
  const values = new Float64Array(points.length)
  let count = 0, sum = 0, correction = 0
  for (const { index, value } of points) {
    span = Math.max(span, index + 1)
    if (!Number.isFinite(value)) continue
    values[count++] = value
    // Keep small contributions when a series mixes large positive and negative values.
    const next = sum + value
    correction += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum
    sum = next
  }
  if (!count) return
  sum += correction
  const sorted = values.subarray(0, count).sort()
  const middle = Math.floor(count / 2)
  const a = sorted[middle - 1], b = sorted[middle]
  const median = count % 2 ? b : Number.isFinite(a + b) ? (a + b) / 2 : a / 2 + b / 2
  return {
    count, sum, mean: sum / count, median, min: sorted[0], max: sorted[count - 1],
    ...(span > count ? { missing: span - count, basis: '仅统计显式数值，缺失点未补零' } : {}),
  }
}

/** Keep the slide index, shape ID and series index accepted by chartValue. */
export function chartFacts(inspection: Inspection) {
  const facts: Array<NonNullable<ReturnType<typeof summarize>> & {
    slide: number; shapeId: string; series: number; name: string; axis?: 'x' | 'y'
  }> = []
  for (const slide of inspection.slides) for (const { shapeId, chart } of slide.shapes) {
    if (!chart) continue
    for (const series of chart.series) {
      const address = { slide: slide.index, shapeId, series: series.index, name: series.name }
      const add = (points: Series['values'] | undefined, span?: number, axis?: 'x' | 'y') => {
        const stats = points && summarize(points, span)
        if (stats) facts.push({ ...address, ...(axis && { axis }), ...stats })
      }
      add(series.values, series.pointCount)
      add(series.xValues, series.xPointCount, 'x')
      add(series.yValues, series.yPointCount, 'y')
    }
  }
  return facts.length ? facts : undefined
}

type Deck = OfficeRequest<'pptx', 'create'>
type TextSeries = Pick<Series, 'name' | 'categories' | 'values' | 'pointCount'>
type RecordValue = (token: string, name: string, value: string, offset: number) => void

function textFields({ values, pointCount, categories }: TextSeries) {
  const stats = summarize(values, pointCount)
  if (!stats || stats.missing) return
  // XML order may differ from chart order. Neither should follow the median sort.
  const ordered: number[] = []
  for (const { index, value } of values) {
    if (ordered[index] !== undefined) return
    ordered[index] = value
  }
  const fields = new Map<string, string | number | undefined>()
  for (const stat of ['sum', 'mean', 'median', 'min', 'max', 'count'] as const) fields.set('.' + stat, stats[stat])
  fields.set('.delta', ordered[ordered.length - 1] - ordered[0])
  const min: string[] = [], max: string[] = []
  for (const [index, value] of ordered.entries()) {
    const label = categories?.[index]?.trim() ?? ''
    if (value === stats.min) min.push(label)
    if (value === stats.max) max.push(label)
    const key = '[' + label + ']'
    if (label) fields.set(key, fields.has(key) ? undefined : value)
  }
  if (min.every(Boolean)) fields.set('.minLabel', min.join('、'))
  if (max.every(Boolean)) fields.set('.maxLabel', max.join('、'))
  // In-range one-based positions take precedence over numeric category names.
  ordered.forEach((value, i) => fields.set('[' + (i + 1) + ']', value))
  return fields
}

/** Author-selected values become ordinary native text, never a second chart cache. */
function writerFor(series: TextSeries[], diagnostics: OfficeDiagnostic[]) {
  const unique = new Map<string, ReturnType<typeof textFields>>()
  for (const item of series) {
    const key = item.name.trim()
    // Do not silently choose an axis, impute a missing observation or pick a namesake.
    unique.set(key, !key || unique.has(key) ? undefined : textFields(item))
  }
  return (text: string, slide: number, record?: RecordValue) => text.replace(/\{\{([^{}\r\n]+)\}\}/g, (token, field: string, offset: number) => {
    const point = /^(.+)\[([^\[\]]+)\]$/.exec(field.trim()), dot = field.lastIndexOf('.')
    const name = point ? point[1].trim() : dot > 0 ? field.slice(0, dot).trim() : ''
    const key = point ? '[' + point[2].trim() + ']' : '.' + field.slice(dot + 1).trim()
    const value = unique.get(name)?.get(key)
    if (typeof value === 'string' || Number.isFinite(value)) {
      record?.(token, name, String(value), offset)
      return String(value)
    }
    diagnostics.push({ code: 'unresolved-chart-text', location: 'slide ' + slide,
      message: '第 ' + (slide + 1) + ' 页保留了 ' + token + '，请核对全稿唯一、无缺值的普通图表系列名，以及统计项、唯一分类名或从 1 起的序号。' })
    return token
  })
}

export function chartTextWriter(inspection: Inspection, diagnostics: OfficeDiagnostic[]) {
  return writerFor(inspection.slides.flatMap(slide => slide.shapes.flatMap(shape => shape.chart?.series ?? [])), diagnostics)
}

export function composeChartText(request: Deck, diagnostics: OfficeDiagnostic[]) {
  if (!request.chartText) return request.slides
  const series = request.slides.flatMap(({ chart }) => chart?.series.map(({ name, values }) =>
    ({ name, categories: chart.categories, values: values.map((value, index) => ({ index, value })) })) ?? [])
  const write = writerFor(series, diagnostics)
  return request.slides.map((page, slide) => ({
    ...page, title: write(page.title, slide), body: page.body?.map(line => write(line, slide)),
    notes: page.notes && write(page.notes, slide),
    table: page.table && { ...page.table, rows: page.table.rows.map(row => row.map(cell => write(cell, slide))) },
    labels: page.labels?.map(item => ({ ...item, text: write(item.text, slide) })),
    highlights: page.highlights?.map(({ label, value }) => ({ label: label && write(label, slide), value: write(value, slide) })),
  }))
}
