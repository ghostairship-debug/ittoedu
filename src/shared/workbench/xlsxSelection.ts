import { xlsxRuleRange } from './xlsxRules'

export const MAX_XLSX_SELECTION_AREAS = 32
export type XlsxSelectionRectangle = ReturnType<typeof xlsxRuleRange>
const validRectangle = (area: XlsxSelectionRectangle): boolean => {
  const { first, last } = area
  return [first.row, first.column, last.row, last.column].every(Number.isSafeInteger)
    && first.row >= 1 && first.column >= 1 && last.row >= first.row && last.column >= first.column
    && last.row <= 1048576 && last.column <= 16384
}

/** A complete A1 rectangle, never a sheet/name expression or a bounding box of areas. */
export function parseXlsxSelectionRange(value: string): XlsxSelectionRectangle {
  if (!/^\$?[A-Z]{1,3}\$?[1-9]\d*(?::\$?[A-Z]{1,3}\$?[1-9]\d*)?$/i.test(value)) throw new Error('无效的 Excel 选区。')
  const area = xlsxRuleRange(value)
  if (!validRectangle(area)) throw new Error('Excel 选区超出工作表边界。')
  return area
}

export function xlsxSelectionRectangles(selection: { range?: string; ranges?: readonly string[] }): XlsxSelectionRectangle[] {
  if ((selection.range === undefined) === (selection.ranges === undefined)) throw new Error('Excel 选区必须是单一区域或区域集合。')
  const values = selection.ranges ?? [selection.range!]
  if (!values.length || values.length > MAX_XLSX_SELECTION_AREAS) throw new Error('Excel 选区数量超出支持范围。')
  return values.map(parseXlsxSelectionRange)
}

export function xlsxSelectionContains(areas: readonly XlsxSelectionRectangle[], cell: string): boolean {
  let point: XlsxSelectionRectangle
  try { point = parseXlsxSelectionRange(cell) } catch { return false }
  if (point.first.row !== point.last.row || point.first.column !== point.last.column) return false
  return areas.some(area => validRectangle(area) && point.first.row >= area.first.row && point.first.row <= area.last.row
    && point.first.column >= area.first.column && point.first.column <= area.last.column)
}

/** Prove full union coverage using row bands and column intervals, without enumerating cells. */
export function xlsxSelectionCovers(areas: readonly XlsxSelectionRectangle[], requested: string | XlsxSelectionRectangle): boolean {
  let target: XlsxSelectionRectangle
  try { target = typeof requested === 'string' ? parseXlsxSelectionRange(requested) : requested } catch { return false }
  if (!validRectangle(target) || !areas.length || areas.length > MAX_XLSX_SELECTION_AREAS || areas.some(area => !validRectangle(area))) return false
  const clipped = areas.map(area => ({
    top: Math.max(area.first.row, target.first.row), bottom: Math.min(area.last.row, target.last.row),
    left: Math.max(area.first.column, target.first.column), right: Math.min(area.last.column, target.last.column),
  })).filter(area => area.top <= area.bottom && area.left <= area.right)
  const boundaries = [...new Set([target.first.row, target.last.row + 1, ...clipped.flatMap(area => [area.top, area.bottom + 1])])].sort((a, b) => a - b)
  for (const row of boundaries.slice(0, -1)) {
    const intervals = clipped.filter(area => area.top <= row && row <= area.bottom).sort((a, b) => a.left - b.left)
    let next = target.first.column
    for (const interval of intervals) {
      if (interval.left > next) return false
      next = Math.max(next, interval.right + 1)
      if (next > target.last.column) break
    }
    if (next <= target.last.column) return false
  }
  return true
}
