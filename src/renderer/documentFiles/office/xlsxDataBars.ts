import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { position, rangeContains } from '../../../shared/workbench/xlsxCoordinates'
import { xlsxRuleRange } from '../../../shared/workbench/xlsxRules'

// Use the same committed numeric values as the grid, including formula results.
// Build one scale per rule so equal values on different rows share a length.
export function xlsxDataBarBackgrounds(sheet?: Worksheet) {
  const result = new Map<string, string>()
  if (!sheet) return result
  for (const { dataBar, ranges } of sheet.conditionalFormats ?? []) {
    if (!dataBar) continue
    const area = xlsxRuleRange(ranges[0])
    const numbers: { cell: string; value: number }[] = []
    let low = 0, high = 0
    for (const { cell, value } of sheet.cells) {
      if (typeof value !== 'number') continue
      const point = position(cell)
      if (!point || !rangeContains(area, point)) continue
      numbers.push({ cell, value })
      low = Math.min(low, value)
      high = Math.max(high, value)
    }
    const min = dataBar.minimum ?? low, max = dataBar.maximum ?? high
    if (max <= min) continue
    const offset = (value: number) => 100 * (Math.max(min, Math.min(max, value)) - min) / (max - min)
    const zero = offset(0)
    const gradient = (from: number, to: number, rgb: string) => {
      const color = '#' + rgb.slice(-6)
      return `linear-gradient(90deg, transparent ${from}%, ${color} ${from}%, ${color} ${to}%, transparent ${to}%)`
    }
    const axis = zero > 0 && zero < 100 ? gradient(zero - 0.3, zero + 0.3, dataBar.axisColor) : ''
    for (const { cell, value } of numbers) {
      const mark = offset(value)
      const from = Math.min(mark, zero), to = Math.max(mark, zero)
      const bar = from === to ? '' : gradient(from, to, value < 0 ? dataBar.negativeColor : dataBar.color)
      if (axis || bar) result.set(cell, [axis, bar].filter(Boolean).join(', '))
    }
  }
  return result
}
