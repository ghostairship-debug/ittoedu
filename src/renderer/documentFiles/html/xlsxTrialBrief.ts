import { cellName, position, serializeTsv } from '../office/xlsxGridModel'
import type { XlsxTableCoordinates } from '../../../shared/workbench/xlsxTableMatch'
import type { XlsxTrialSeries } from '../../../shared/workbench/xlsxTrialSeries'
import { xlsxTrialDataName } from '../../../shared/workbench/xlsxTrialData'

interface VisibleSelection {
  label: string
  rows: string[][]
  coordinates: XlsxTableCoordinates
}

// The worker returns formatted values. A changing amount such as “23 人” is
// useful alongside a decision, but does not by itself show a change in wording.
function wording(display: string) {
  return display.replace(/[+-]?(?:\d[\d,.]*|\.\d+)(?:e[+-]?\d+)?/gi, '').trim()
}

export const trialPercent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 12 })

/** Show the original and both sides of a monotone IF boundary.
 * Other decisions retain the adjacent outcomes below. */
function decisionBrief(selection: VisibleSelection, series: XlsxTrialSeries, label: string) {
  const { input, original, minimum, maximum, decision } = series
  if (!decision) return
  const { cell, reading, threshold, numerator, denominator, achieved, unit } = decision
  const first = achieved.indexOf(true), at = original - minimum
  if (first < 0 || achieved.slice(first).includes(false)) return
  const { rows, columns } = selection.coordinates
  const byCell = new Map(series.cells.map(item => [item.cell, item.values]))
  const values = (ref: string) => {
    const point = position(ref)
    return point && rows.includes(point.row) && columns.includes(point.column) && byCell.get(ref)
  }
  const results = values(cell), readings = values(reading)
  if (!results || !readings) return
  const indices = [...new Set([at, Math.max(0, first - 1), first])].sort((a, b) => a - b)
  const gap = numerator && at < first
    ? '，分子比分界值 ' + numerator[first] + ' 少 ' + (numerator[first] - numerator[at]) + (unit ? ' ' + unit : '') : ''
  const index = columns.indexOf(position(reading)!.column)
  const groups = index > 0 && rows.length <= 6 ? rows.flatMap((row, r) => {
    const id = cellName({ row, column: columns[index] })
    const label = byCell.get(cellName({ row, column: columns[index - 1] }))?.[at] ?? selection.rows[r][index - 1]
    const rates = byCell.get(id)
    return label && rates && id !== reading && id !== cell && /[%％]$/.test(rates[at]) ? [label + ' ' + id + ' ' + rates[at]] : []
  }) : []
  return [
    selection.label.split(/[\\/]/).pop() + ' · ' + label,
    '试算输入 ' + input + '，原值 ' + original + '，整数 ' + minimum + '–' + maximum + '。'
      + threshold.label + (decision.strict ? ' > ' : ' ') + trialPercent.format(threshold.value) + gap + '。',
    ...(groups.length && groups.length <= 4 ? [groups.join('，')] : []),
    serializeTsv(indices.map(i => [
      String(minimum + i), results[i], ...(numerator && denominator ? [numerator[i] + '/' + denominator] : []), readings[i],
    ])),
  ].join('\n')
}

export function xlsxTrialAttachmentBrief(name: string, series: XlsxTrialSeries, professional: boolean, points?: number) {
  const offer = '可直接嵌入“' + name + '”作为试算区'
  const decision = series.decision
  if (!professional || !decision) return offer + '，支持输入、拖动和恢复原值。'
  const explanation = decision.achieved.includes(true) && decision.achieved.includes(false) ? '两种判定的可改说明' : '可改判定说明'
  const counts = decision.numerator ? ',numerator,denominator' : ''
  return offer + '。含实报与试算、' + (points ? points + ' 个图表读数、' : '') + '参考线、'
    + (counts ? '差额、' : '') + explanation + '，可输入、拖动、恢复。' + xlsxTrialDataName(name)
    + ' 的 window.trialData 含 original、threshold（0–1）、' + (decision.strict ? 'strict、' : '') + 'rows[{value,' + decision.cell + ',' + decision.reading
    + counts + ',achieved}]。' + decision.cell + ' 是原表判定，achieved 表示读数 ' + decision.reading
    + (decision.strict ? ' > ' : ' ≥ ') + 'threshold。'
}

/** Plain, editable message text. Use only cells still in the visible selection. */
export function xlsxTrialBrief(selection: VisibleSelection, series: XlsxTrialSeries, label = series.decision?.inputLabel) {
  const summary = decisionBrief(selection, series, label || '试算')
  if (summary) return summary
  const { input, original, minimum, maximum } = series
  const { coordinates } = selection
  const at = original - minimum
  const byCell = new Map(series.cells.map(item => [item.cell, item]))
  const changing: XlsxTrialSeries['cells'] = []
  const rows = selection.rows.map((row, r) => row.map((cached, c) => {
    const item = byCell.get(cellName({ row: coordinates.rows[r], column: coordinates.columns[c] }))
    if (!item) return cached
    if (item.cell !== input && item.values.some(value => value !== item.values[at])) changing.push(item)
    return item.values[at]
  }))
  const brief = [
    selection.label.split(/[\\/]/).pop(),
    `试算输入 ${input}，原值 ${original}，允许整数 ${minimum} 到 ${maximum}。`,
    '按原值重算',
    serializeTsv(rows),
  ]
  if (!changing.length) return brief.join('\n')

  // Keep both sides of each observed change, even for non-monotonic results.
  const pairs = new Map<number, XlsxTrialSeries['cells'][number]>()
  for (const item of changing) {
    const { values } = item
    for (let i = 1; i < values.length; i++) {
      if (!pairs.has(i) && wording(values[i - 1]) !== wording(values[i])) pairs.set(i, item)
    }
  }
  const distance = (i: number) => Math.abs(i - 0.5 - at)
  const nearest = [...pairs.keys()].sort((a, b) => distance(a) - distance(b) || a - b).slice(0, 4)
  const samples = nearest.length
    ? [...new Set(nearest.flatMap(i => [i - 1, i]))].sort((a, b) => a - b)
    : [0, maximum - minimum]
  const changed = changing.filter(item => samples.some(i => item.values[i] !== item.values[at]))
  const columns = [...new Set([...nearest.map(i => pairs.get(i)!), ...changed])].slice(0, 8)
  if (!columns.length) return brief.join('\n')
  brief.push('', pairs.size ? '相邻输入的文字变化' : '输入范围两端的重算结果')
  if (pairs.size > nearest.length) brief.push(`共 ${pairs.size} 处，仅列出离原值最近的 ${nearest.length} 处。`)
  if (changed.length > columns.length) brief.push(`仅列出 ${columns.length} 个变化的单元格。`)
  brief.push(serializeTsv([
    [input, ...columns.map(item => item.cell)],
    ...samples.map(i => [String(i + minimum), ...columns.map(item => item.values[i])]),
  ]))
  return brief.join('\n')
}
