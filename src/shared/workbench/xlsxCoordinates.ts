export const XLSX_ROW_LIMIT = 1048576, XLSX_COLUMN_LIMIT = 16384
export interface CellPosition { row: number; column: number }
export interface CellRange { first: CellPosition; last: CellPosition }
export function columnName(value: number): string { let result = ''; for (; value > 0; value = Math.floor((value - 1) / 26)) result = String.fromCharCode(65 + (value - 1) % 26) + result; return result }
export function position(value: string): CellPosition | null {
  const match = /^([A-Z]{1,3})([1-9]\d*)$/i.exec(value.trim())
  if (!match) return null
  const row = Number(match[2]), column = [...match[1].toUpperCase()].reduce((result, char) => result * 26 + char.charCodeAt(0) - 64, 0)
  return row <= XLSX_ROW_LIMIT && column <= XLSX_COLUMN_LIMIT ? { row, column } : null
}
export function cellName(value: CellPosition): string { return columnName(value.column) + value.row }
export function rangeBetween(a: string, b = a): CellRange {
  const first = position(a)!, last = position(b)!
  return { first: { row: Math.min(first.row, last.row), column: Math.min(first.column, last.column) }, last: { row: Math.max(first.row, last.row), column: Math.max(first.column, last.column) } }
}
export function rangeContains(range: CellRange, cell: CellPosition): boolean { return cell.row >= range.first.row && cell.row <= range.last.row && cell.column >= range.first.column && cell.column <= range.last.column }
export function parsedMergedRanges(ranges: readonly string[] = []): CellRange[] {
  return ranges.flatMap(value => { const [first, last = first] = value.replaceAll('$', '').split(':'); return position(first) && position(last) ? [rangeBetween(first, last)] : [] })
}
