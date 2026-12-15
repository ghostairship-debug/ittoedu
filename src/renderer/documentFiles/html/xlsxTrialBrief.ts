import { cellName, serializeTsv } from '../office/xlsxGridModel'
import type { XlsxTableCoordinates } from '../../../shared/workbench/xlsxTableMatch'
import type { XlsxTrialSeries } from '../../../shared/workbench/xlsxTrialSeries'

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

/** Plain, editable message text. Use only cells still in the visible selection. */
export function xlsxTrialBrief(selection: VisibleSelection, series: XlsxTrialSeries): string {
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
