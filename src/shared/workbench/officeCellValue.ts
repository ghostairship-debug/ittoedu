import { cellName, parsedMergedRanges, position, rangeContains } from './xlsxCoordinates'
import type { OfficeRangeReading } from './officeFields'
import { parseXlsxSelectionRange } from './xlsxSelection'
import type { Worksheet } from './xlsxProductivity'

// 1904-01-01 is day 1462 in Excel's 1900 system, including the leap-day
// compatibility offset. Preserve fractional days and time-only numbers.
export const excel1904Offset = 1462
export function excel1900Value(cell?: Worksheet['cells'][number]) {
  return typeof cell?.value === 'number' && cell.dateSystem === 1904
    ? cell.value + excel1904Offset : cell?.value ?? null
}

export function visiblePoint(sheet: Worksheet, cell: string) {
  const point = position(cell)
  if (point && !sheet.hiddenRows?.includes(point.row)
    && !sheet.hiddenColumns?.some(col => col.min <= point.column && point.column <= col.max)) return point
}

export function displayCell(sheet: Worksheet, entry: Worksheet['cells'][number]) {
  if (!visiblePoint(sheet, entry.cell)) return
  const value = entry.display ?? String(entry.value ?? '')
  return value || undefined
}

export function readCellEntry(sheet: Worksheet, entry: Worksheet['cells'][number] | undefined) {
  const value = entry && displayCell(sheet, entry)
  if (!value) throw new Error(entry?.formula && entry.value == null
    ? '公式未能重算，请检查原表。' : '请选择可见且有内容的单元格。')
  if (/[\r\n\t]/.test(value)) throw new Error('请选择单行读数。')
  return value
}

type Cell = { sheet: string; cell: string }

function locateCell(sheets: readonly Worksheet[], source: Cell) {
  const sheet = sheets.find(item => !item.state && item.name === source.sheet)
  if (!sheet) throw new Error('工作表不存在或已隐藏。')
  return { sheet, entry: sheet.cells.find(item => item.cell === source.cell) }
}

export function readCell(sheets: readonly Worksheet[], source: Cell) {
  const { sheet, entry } = locateCell(sheets, source)
  return readCellEntry(sheet, entry)
}

// An existing field needs visible text even while its input is empty. Keep
// the field in place so a later fill updates the same span, including in Word.
export function readLinkedCell(sheets: readonly Worksheet[], source: Cell, notices?: string[]) {
  const { sheet, entry } = locateCell(sheets, source)
  if (entry?.formula === undefined && (entry?.value == null || entry.value === '') && !entry?.display) {
    const point = visiblePoint(sheet, source.cell)
    if (point && !parsedMergedRanges(sheet.mergedRanges).some(area => rangeContains(area, point))) {
      notices?.push(source.sheet + '!' + source.cell + ' 暂空，关联读数显示“待填”。')
      return '待填'
    }
  }
  return readCellEntry(sheet, entry)
}

/** Keep the original offsets even when a source cell cannot be linked. */
export function rangeReadings(sheets: readonly Worksheet[], source: { sheet: string; range: string }): OfficeRangeReading[][] {
  const { first, last } = parseXlsxSelectionRange(source.range)
  const height = last.row - first.row + 1, width = last.column - first.column + 1
  if (height * width > 20000) throw new Error('单次范围操作最多支持 20,000 个单元格，请缩小选择范围。')
  const sheet = sheets.find(item => !item.state && item.name === source.sheet)
  if (!sheet) throw new Error('工作表不存在或已隐藏。')
  const merged = parsedMergedRanges(sheet.mergedRanges).filter(area => area.first.row <= last.row && area.last.row >= first.row
    && area.first.column <= last.column && area.last.column >= first.column)
  const entries = new Map(sheet.cells.map(entry => [entry.cell, entry]))
  return Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => {
    const point = { row: first.row + row, column: first.column + column }
    const cell = cellName(point)
    if (merged.some(area => rangeContains(area, point))) return { cell, reason: 'Excel 合并单元格' }
    if (sheet.hiddenRows?.includes(point.row) || sheet.hiddenColumns?.some(col => col.min <= point.column && point.column <= col.max))
      return { cell, reason: 'Excel 已隐藏的行或列' }
    const entry = entries.get(cell)
    if (!entry || !entry.formula && !displayCell(sheet, entry)) return { cell, reason: 'Excel 空白单元格' }
    try {
      const value = readCellEntry(sheet, entry)
      return value.trim() ? { cell, value } : { cell, reason: 'Excel 空白单元格' }
    } catch (error) { return { cell, reason: error instanceof Error ? error.message : '无法读取单元格。' } }
  }))
}
