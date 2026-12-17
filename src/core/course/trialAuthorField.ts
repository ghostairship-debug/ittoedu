import type { ComponentAuthorField } from '../../shared/contracts/component-platform/runtime'
import { editGlxTrialFigure, readGlxTrialFigure, trialFeedbackForField, type GlxTrialFigure, type GlxTrialFigurePatch } from './trialFigure'

type TrialText = {
  id: string
  value: string
  trial: GlxTrialFigure
  feedback?: NonNullable<GlxTrialFigure['feedback']>[number]
  calculated?: boolean
}

/** The worksheet chart painter gives ticks a role, not a persistent text ID.
 * A tick selects the scale. Its displayed value is never a writable label. */
export function trialFieldId(field?: ComponentAuthorField) {
  const path = field?.binding?.path
  const last = path?.at(-1)
  if (last?.tag === 'text' && last.attributes?.['data-chart-value-tick'] === 'true'
    && path?.some(step => step.attributes?.id === 'trial-chart')) return 'trial-value-axis'
  return last?.attributes?.id
}

/** The workbook owns results. Only the rendered names and authored explanations
 * have writable text fields. Never infer a target by comparing displayed values. */
export function readTrialAuthorField(html: string, field: ComponentAuthorField): TrialText | undefined {
  const id = trialFieldId(field)
  if (field.kind !== 'text' || !id?.startsWith('trial-') || !html.includes('data-trial-table')) return
  const trial = readGlxTrialFigure(html, field.scope?.['document:path'] ?? '')
  if (!trial?.chart || !Object.entries(field.scope ?? {}).some(([key, value]) =>
    /^dom:\d+:data-id$/.test(key) && value === trial.id)) return
  const chart = trial.chart
  if (id === 'trial-title') return { id, trial, value: chart.title }
  if (id === 'trial-label') return { id, trial, value: trial.label }
  const category = chart.categories.find(c => id === 'trial-category-' + c.id)
  if (category) return { id, trial, value: category.label }
  const series = chart.series.find(s => id === 'trial-series-' + s.id)
  if (series) return { id, trial, value: series.name }
  const feedback = trialFeedbackForField(trial, id)
  if (feedback) return { id, trial, value: feedback.text, feedback }
  if (/^trial-(reading|threshold|result|facts|state|gap|ratio|min|max|notice|value-axis)$/.test(id)
    || chart.series.some(s => s.points.some(point => id === 'trial-point-' + point.id))) {
    return { id, trial, value: String(field.initialValue), calculated: true }
  }
}

/** Canvas editing and assistant replacement use the same fields as the chart inspector. */
export function applyTrialFieldEdit(html: string, field: ComponentAuthorField, value: string): string | undefined {
  const selected = readTrialAuthorField(html, field)
  if (!selected) return
  const { trial, id, feedback } = selected
  if (selected.value !== field.initialValue) throw new Error('这处试算文字已变化，请重新选择。')
  if (value === selected.value) return html
  if (id === 'trial-value-axis') throw new Error('数值轴刻度来自图表范围，请在属性中调整数值轴最小值或最大值。')
  if (selected.calculated) throw new Error('读数和判定来自工作簿。请调整试算输入，或在原表修改后刷新。')
  const path = field.scope?.['document:path'] ?? ''
  if (feedback) return editGlxTrialFigure(html, path, trial.id, { feedback: { result: feedback.result, text: value } })
  if (id === 'trial-label') return editGlxTrialFigure(html, path, trial.id, { label: value })
  const chart = structuredClone(trial.chart!)
  if (id === 'trial-title') chart.title = value
  else {
    if (!value.trim()) throw new Error('分类与系列名称不能为空。')
    for (const category of chart.categories) if (id === 'trial-category-' + category.id) category.label = value
    for (const series of chart.series) if (id === 'trial-series-' + series.id) series.name = value
  }
  return editGlxTrialFigure(html, path, trial.id, { chart })
}

/** A buffered inspector action carries a whole chart. Retain only the fields
 * that action actually changed, using the live trial for every numeric point. */
export function rebaseTrialPatch(before: GlxTrialFigure, current: GlxTrialFigure | undefined,
  patch: GlxTrialFigurePatch): GlxTrialFigurePatch {
  const conflict = () => new Error('试算图的同一处内容已变化，请核对当前值后再修改。')
  if (!current || current.id !== before.id) throw conflict()
  const merge = <T>(old: T, next: T, live: T) => {
    if (old === next || live === next) return live
    if (old !== live) throw conflict()
    return next
  }
  for (const key of ['color', 'accent', 'value', 'label', 'showThreshold'] as const) {
    if (patch[key] !== undefined && before[key] !== current[key] && patch[key] !== current[key]) throw conflict()
  }
  if (patch.feedback) {
    const find = (trial: GlxTrialFigure) => trial.feedback?.find(item => item.result === patch.feedback!.result)?.text
    if (find(before) !== find(current) && find(current) !== patch.feedback.text) throw conflict()
  }
  const base = before.chart, next = patch.chart
  if (!next) return patch
  if (!base || !current.chart || current.chart.chartType !== base.chartType) throw conflict()
  const chart = structuredClone(current.chart)
  chart.title = merge(base.title, next.title, chart.title)
  const series = chart.series[0]
  if (base.series[0].id !== series.id || next.series[0].id !== series.id
    || chart.categories.length !== base.categories.length || chart.categories.length !== next.categories.length) throw conflict()
  series.name = merge(base.series[0].name, next.series[0].name, series.name)
  series.color = merge(base.series[0].color, next.series[0].color, series.color)
  for (const [i, category] of chart.categories.entries()) {
    if (base.categories[i].id !== category.id || next.categories[i].id !== category.id) throw conflict()
    category.label = merge(base.categories[i].label, next.categories[i].label, category.label)
  }
  chart.chartType = next.chartType
  for (const key of new Set([...Object.keys(base.style), ...Object.keys(next.style)])) {
    const value = merge(Reflect.get(base.style, key), Reflect.get(next.style, key), Reflect.get(chart.style, key))
    if (value === undefined) Reflect.deleteProperty(chart.style, key)
    else Reflect.set(chart.style, key, value)
  }
  return { ...patch, chart }
}
