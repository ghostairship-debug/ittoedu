import { chartDataSchema, createChartData, type ChartData } from '../../components/chart/data'
import { cellName } from '../../shared/workbench/xlsxCoordinates'
import type { XlsxTableCoordinates } from '../../shared/workbench/xlsxTableMatch'
import type { XlsxTrialSeries } from '../../shared/workbench/xlsxTrialSeries'

export interface TrialSelection {
  rows: string[][]
  coordinates: XlsxTableCoordinates
}

/** Presentation owns no formula results. Point and category IDs are source cell
 * names in the selected range. Keep literal cells only when they are not part of
 * the trial series. The original category is retained separately from its alias. */
export interface TrialPresentation {
  coordinates: XlsxTableCoordinates
  label: string
  value?: number
  title: string
  chartType: ChartData['chartType']
  style: ChartData['style']
  series: { id: string; name: string; color: string }
  points: { id: string; categoryId: string; source: string; alias?: string; literal?: string }[]
  accent: string
  feedback: { result: string; text: string }[]
  showThreshold: boolean
  takeaway: boolean
}

export interface TrialColumns {
  category: number
  value: number
  headers: number
  reading: number
  readerInputLabel?: string
  takeaway?: boolean
}

function outcomes(series: XlsxTrialSeries) {
  const values = series.cells.find(c => c.cell === series.decision?.cell)?.values
  if (!values?.length || !series.decision) throw Error('选区里没有与读数关联的判定。')
  return values
}

export function trialFeedback(view: TrialPresentation, series: XlsxTrialSeries) {
  const results = outcomes(series)
  return view.feedback.map(entry => ({
    ...entry, values: results.flatMap((result, i) => result === entry.result ? [i + series.minimum] : []),
  }))
}

export function createTrialPresentation(table: TrialSelection, options: TrialColumns, series: XlsxTrialSeries): TrialPresentation {
  const { coordinates, rows } = table
  const ref = (r: number, c: number) => cellName({ row: coordinates.rows[r], column: coordinates.columns[c] })
  const points = rows.slice(options.headers).map((row, i) => {
    const r = i + options.headers, id = ref(r, options.value)
    const point = series.cells.find(c => c.cell === id)
    return { id, categoryId: ref(r, options.category), source: row[options.category],
      ...(!point && { literal: row[options.value] }) }
  })
  const results = outcomes(series), decision = series.decision!
  const reading = series.cells.find(c => c.cell === decision.reading)
  if (!reading || !points.some(p => p.id === decision.reading)) throw Error('请选择包含判断依据的数值列。')
  const percent = /[%％]$/.test(reading.values[0].trim())
  const style = createChartData().style
  const heading = options.headers ? rows[options.headers - 1][options.value] : ''
  const name = heading && ref(options.headers - 1, options.value) !== decision.cell ? heading : percent ? '百分比' : '数值'
  return {
    coordinates, label: options.readerInputLabel?.trim() || decision.inputLabel || series.input,
    title: name + '对比', chartType: 'bar', style: { ...style, fontFamily: 'system-ui, sans-serif',
      fontSize: 18, textColor: '#1c3548', showLegend: false, showCategoryAxis: true, showValueAxis: true,
      showGridLines: true, barDirection: 'horizontal', ...(percent && { valueMin: 0, valueMax: 100 }) },
    series: { id: ref(0, options.value), name, color: '#466ab1' }, accent: '#08745d',
    points, feedback: [...new Set(results)].map(result => ({
      result, text: decision.achieved[results.indexOf(result)] ? '已达到原表要求。' : '还没达到要求，可以调整输入再试。',
    })),
    showThreshold: true, takeaway: !!options.takeaway,
  }
}

/** Self-contained so the saved HTML and the professional inspector use the
 * same data projection. A reader value is never written into the presentation. */
export function trialProjection(view: TrialPresentation, series: XlsxTrialSeries, value: number) {
  const index = value - series.minimum, decision = series.decision!
  const cells = new Map(series.cells.map(c => [c.cell, c.values[index]]))
  const result = cells.get(decision.cell)!
  const focus = view.points.find(p => p.id === decision.reading)!
  const labels: Record<string, string> = {}
  const percent = /[%％]$/.test(cells.get(focus.id)!.trim())
  const points = view.points.map(p => {
    const raw = (cells.get(p.id) ?? p.literal ?? '').trim()
    const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([%％]?)$/i.exec(raw)
    if (!match || !!match[2] !== percent || !Number.isFinite(Number(match[1])))
      throw Error('请核对 ' + p.id + ' 的数字与单位。')
    labels[p.id] = raw
    return { id: p.id, categoryId: p.categoryId, value: Number(match[1]) }
  })
  const chart = { chartType: view.chartType, style: view.style, title: view.title,
    categories: view.points.map(p => ({ id: p.categoryId, label: p.alias ?? p.source })),
    series: [{ ...view.series, points }] } as ChartData
  const threshold = decision.threshold.value
  const reference = Number((threshold * (percent ? 100 : 1)).toPrecision(12))
  const numerator = decision.numerator?.[index], denominator = decision.denominator
  const target = denominator === undefined ? undefined : Number((threshold * denominator).toPrecision(12))
  const required = target === undefined ? undefined : decision.strict ? Math.floor(target) + 1 : Math.ceil(target)
  const difference = numerator !== undefined && required !== undefined ? required - numerator : undefined
  return { chart, labels, value, result, achieved: decision.achieved[index], percent, reference,
    referenceLabel: decision.threshold.label + (decision.strict ? ' > ' : ' ') + reference + (percent ? '%' : ''),
    focus, reading: labels[focus.id], numerator, denominator, required, difference,
    feedbackIndex: view.feedback.findIndex(f => f.result === result) }
}

export function checkedTrialChart(view: TrialPresentation, series: XlsxTrialSeries) {
  return chartDataSchema.parse(trialProjection(view, series, view.value ?? series.original).chart)
}

/** Value edits must go through the workbook. The native linked chart editor
 * can still change its type, axes, direction, legend, series and labels. */
export function applyTrialChart(view: TrialPresentation, series: XlsxTrialSeries, next: ChartData) {
  const chart = chartDataSchema.parse(next)
  const base = checkedTrialChart(view, series)
  if (chart.series.length !== 1 || chart.series[0].id !== view.series.id
    || chart.categories.length !== view.points.length || chart.categories.some((c, i) =>
      c.id !== view.points[i].categoryId || chart.series[0].points[i].id !== view.points[i].id
      || chart.series[0].points[i].value !== base.series[0].points[i].value))
    throw Error('试算图的数值来自原表。请在工作簿中修改，再从原选区刷新。')
  if (chart.chartType === 'pie' || chart.chartType === 'donut') {
    // All reader inputs must remain renderable, including the minimum.
    for (let n = series.minimum; n <= series.maximum; n++) {
      const values = trialProjection(view, series, n).chart.series[0].points
      if (values.some(p => p.value < 0) || !values.some(p => p.value > 0))
        throw Error('输入 ' + n + ' 时无法绘制饼图或环形图，请保留直角坐标图。')
    }
  }
  view.chartType = chart.chartType
  view.style = chart.style
  view.title = chart.title
  view.series.name = chart.series[0].name
  view.series.color = chart.series[0].color
  view.points.forEach((p, i) => {
    const label = chart.categories[i].label
    if (label === p.source) delete p.alias
    else p.alias = label
  })
}

export function refreshTrialPresentation(view: TrialPresentation, before: XlsxTrialSeries,
  table: TrialSelection, series: XlsxTrialSeries) {
  const { coordinates, rows } = table
  if (before.input !== series.input || !series.decision || before.decision?.cell !== series.decision.cell
    || before.decision?.reading !== series.decision.reading
    || (['rows', 'columns'] as const).some(axis => view.coordinates[axis].length !== coordinates[axis].length
      || view.coordinates[axis].some((n, i) => coordinates[axis][i] !== n)))
    throw Error('原选区、试算输入或判断依据已变化，请核对原表。当前试算未改动。')
  if (view.value !== undefined && (view.value < series.minimum || view.value > series.maximum))
    throw Error('开场值超出原表新的允许范围，请选择范围内的开场值再刷新。')
  const cells = new Map(rows.flatMap((row, r) => row.map((text, c) =>
    [cellName({ row: coordinates.rows[r], column: coordinates.columns[c] }), text] as const)))
  for (const p of view.points) {
    if (cells.get(p.categoryId) !== p.source) throw Error('原表 ' + p.categoryId + ' 的分类已变化，请核对后再导入。')
    if (series.cells.some(c => c.cell === p.id)) delete p.literal
    else p.literal = cells.get(p.id)
  }
  // Keep each previously edited result at its original DOM identity. If it
  // becomes unreachable it must not be shown for a different outcome.
  const results = outcomes(series)
  for (const result of new Set(results)) if (!view.feedback.some(f => f.result === result))
    view.feedback.push({ result, text: series.decision.achieved[results.indexOf(result)] ? '已达到原表要求。' : '还没达到要求，可以调整输入再试。' })
  applyTrialChart(view, series, checkedTrialChart(view, series))
}
