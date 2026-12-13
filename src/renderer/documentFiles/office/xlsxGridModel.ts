import type { OfficeCellValue } from '../../../shared/workbench/officeFiles'
import { isXlsxTimeFormat, xlsxTimePattern, xlsxTimeSerial } from '../../../shared/workbench/xlsxTime'
import { translateFormula } from '../../../shared/workbench/xlsxRelativeReferences'
export { translateFormula } from '../../../shared/workbench/xlsxRelativeReferences'

import { cellName, rangeContains, type CellRange } from '../../../shared/workbench/xlsxCoordinates'
export * from '../../../shared/workbench/xlsxCoordinates'

export const XLSX_DEFAULT_COLUMN_PIXELS = 128
export function inputValue(value: string, numberFormat?: string): Exclude<OfficeCellValue, { time: string }> {
  if (numberFormat === '@') return value || null
  if (/^[+-]?\d{16,}$/.test(value)) return value
  if (value.startsWith('=')) return { formula: value.slice(1) }
  if (value === '') return null
  if (value.startsWith("'")) return value.slice(1)
  if (isXlsxTimeFormat(numberFormat) && xlsxTimePattern.test(value)) return xlsxTimeSerial(value)
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === 'true'
  // Identifiers such as 00123 retain their visible spelling.
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value))) return Number(value)
  return value
}
/** Excel's tab-separated clipboard quotes embedded tabs/newlines and doubles quotes. */
export function parseTsv(text: string): string[][] {
  const source = text.replace(/\r\n?/g, '\n'), rows: string[][] = []
  // Only a closing quote immediately followed by a delimiter ends a quoted
  // field. A stray quote is literal in that field, not a reason to split others.
  let row: string[] = []
  for (const [raw, quoted, plain, delimiter] of source.matchAll(/(?:"((?:[^"]|"")*)"|([^\t\n]*))([\t\n]|$)/gy)) {
    if (!raw && !row.length && rows.length) break // final clipboard line terminator
    row.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'))
    if (delimiter !== '\t') { rows.push(row); row = [] }
  }
  return rows
}
export function serializeTsv(rows: readonly (readonly string[])[]): string {
  const text = rows.map(row => row.map(value => /[\t\r\n"]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join('\t')).join('\r\n')
  // Distinguish a trailing one-column blank from a clipboard line terminator.
  return text.endsWith('\r\n') ? text + '""' : text
}
// The grid uses a 7px digit and Excel's 5px cell padding; OOXML retains character units.
export function columnWidthPixels(width: number): number { return Math.max(0, Math.round(width * 7 + 5)) }
export function columnWidthCharacters(pixels: number): number { return Math.max(0, Math.min(255, Math.round((pixels - 5) / 7 * 256) / 256)) }

export function fillRange(range: CellRange, direction: 'down' | 'right', read: (cell: string) => OfficeCellValue, source?: CellRange): { cell: string; value: OfficeCellValue }[] {
  if ((range.last.row - range.first.row + 1) * (range.last.column - range.first.column + 1) > 20000) throw new Error('单次填充最多支持 20,000 个单元格，请缩小选择范围。')
  const seed = source ?? { first: range.first, last: { row: direction === 'down' ? range.first.row : range.last.row, column: direction === 'right' ? range.first.column : range.last.column } }
  if (seed.first.row !== range.first.row || seed.first.column !== range.first.column || !rangeContains(range, seed.last)
    || (direction === 'down' ? seed.last.column !== range.last.column : seed.last.row !== range.last.row)) throw new Error('填充只能沿来源区域向下或向右延伸。')
  const height = seed.last.row - seed.first.row + 1, width = seed.last.column - seed.first.column + 1
  if (height < 1 || width < 1) throw new Error('填充来源范围无效。')
  const result: { cell: string; value: OfficeCellValue }[] = []
  for (let row = range.first.row; row <= range.last.row; row++) for (let column = range.first.column; column <= range.last.column; column++) {
    if (rangeContains(seed, { row, column })) continue
    const origin = { row: seed.first.row + (row - seed.first.row) % height, column: seed.first.column + (column - seed.first.column) % width }
    const value = read(cellName(origin))
    result.push({ cell: cellName({ row, column }), value: typeof value === 'object' && value !== null && 'formula' in value ? { formula: translateFormula(value.formula, row - origin.row, column - origin.column) } : value })
  }
  return result
}
