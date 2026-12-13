import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
export * from '../../../shared/workbench/xlsxProductivity'
import { cellName, columnName, columnWidthPixels, parsedMergedRanges, position, rangeContains, XLSX_COLUMN_LIMIT, XLSX_DEFAULT_COLUMN_PIXELS, XLSX_ROW_LIMIT, type CellRange } from './xlsxGridModel'
import { xlsxAreaLabel } from './xlsxGridSelection'
import { canvasTextLines } from '../../workbench/studio/canvasText'

type Cell = Worksheet['cells'][number]
type CellMap = ReadonlyMap<string, Cell>
export const quickFunctions = { SUM: '求和', AVERAGE: '平均值', COUNT: '数字计数', MAX: '最大值', MIN: '最小值', SUBTOTAL: '可见行求和' }
export type QuickFunction = keyof typeof quickFunctions

/** Index immutable inspection once. Draft typing and focus moves do not rebuild the sheet. */
export function indexWorksheet(sheet?: Worksheet) {
  const cells = new Map<string, Cell>(), heights = new Map<number, number>(), invalid: Cell[] = []
  const merged = parsedMergedRanges(sheet?.mergedRanges)
  let measure: CanvasRenderingContext2D | null = null
  let rows = 100, columns = 26
  for (const cell of sheet?.cells ?? []) {
    cells.set(cell.cell, cell)
    if (cell.validation?.state === 'invalid') invalid.push(cell)
    const point = position(cell.cell)
    if (!point) continue
    rows = Math.max(rows, point.row + 30); columns = Math.max(columns, point.column + 8)
    const style = cell.style
    if (style?.fontSize) heights.set(point.row, Math.max(heights.get(point.row) ?? 30, Math.ceil(style.fontSize * 4 / 3 * 1.35 + 6)))
    // Measure only wrapped text on inspection. Explicit row heights below take precedence.
    if (!style?.wrapText || typeof cell.value !== 'string' || !cell.value || typeof CanvasRenderingContext2D === 'undefined') continue
    measure ??= document.createElement('canvas').getContext('2d')
    if (!measure) continue
    const span = merged.find(area => area.first.row === point.row && area.first.column === point.column)
    let width = 0
    for (let column = point.column; column <= (span?.last.column ?? point.column); column++) {
      if (sheet?.hiddenColumns?.some(area => area.min <= column && area.max >= column)) continue
      const size = sheet?.columnWidths?.find(area => area.min <= column && area.max >= column)?.width
      width += size === undefined ? XLSX_DEFAULT_COLUMN_PIXELS : Math.max(36, columnWidthPixels(size))
    }
    const pt = style.fontSize ?? 11
    measure.font = `${style.italic ? 'italic' : 'normal'} ${style.bold ? 700 : 400} ${pt}pt ${style.fontFamily ?? 'Calibri, Arial, sans-serif'}`
    let lines = 0
    for (const _ of canvasTextLines(measure, cell.value, Math.max(1, width - 16))) {
      if (++lines * pt * 1.35 >= 409) break
    }
    heights.set(point.row, Math.max(heights.get(point.row) ?? 30, Math.ceil(Math.min(409, lines * pt * 1.35) * 4 / 3 + 8)))
  }
  for (const row of sheet?.rowHeights ?? []) heights.set(row.row, row.height * 4 / 3)
  const rowHeight = heights.size ? (row: number) => heights.get(row) ?? 30 : undefined
  return { cells, rowHeight, invalid, rows, columns, merged, hidden: new Set(sheet?.hiddenRows) }
}

export function selectionStats(cells: CellMap, areas: readonly string[], hidden: ReadonlySet<number>) {
  if (areas.length === 1 && !areas[0].includes(':')) return ''
  const ranges = parsedMergedRanges(areas)
  let count = 0, numeric = 0, sum = 0
  const add = (cell: Cell | undefined) => {
    if (!cell || cell.value === null || cell.value === '') return
    count++
    if (typeof cell.value === 'number') { sum += cell.value; numeric++ }
  }
  // Small selections are cheaper to look up. Selecting XFD1048576 must never
  // expand a sparse workbook into a dense temporary array.
  const area = ranges.reduce((size, r) => size + (r.last.row - r.first.row + 1) * (r.last.column - r.first.column + 1), 0)
  if (area < cells.size) {
    for (const { first, last } of ranges) for (let row = first.row; row <= last.row; row++) {
      if (hidden.has(row)) continue
      for (let col = first.column; col <= last.column; col++) add(cells.get(columnName(col) + row))
    }
  } else {
    for (const cell of cells.values()) {
      const point = position(cell.cell)
      if (point && !hidden.has(point.row) && ranges.some(range => rangeContains(range, point))) add(cell)
    }
  }
  const format = (value: number) => value.toLocaleString('zh-CN', { maximumSignificantDigits: 12 })
  return (hidden.size ? '可见行 · ' : '') + '计数 ' + count + (numeric ? ' · 平均 ' + format(sum / numeric) + ' · 求和 ' + format(sum) : '')
}

export function quickFormula(sheet: Worksheet, cells: CellMap, area: CellRange, operation: QuickFunction) {
  const { first, last } = area
  const occupied = (name: string) => {
    const cell = cells.get(name)
    return cell?.formula !== undefined || cell?.value != null
  }
  let source = area, target = { row: last.row + 1, column: first.column }
  if (first.row === last.row && first.column === last.column && !occupied(cellName(first))) {
    // An empty active cell takes a contiguous numeric run above, then left.
    target = first
    const numeric = (row: number, column: number) => typeof cells.get(cellName({ row, column }))?.value === 'number'
    let row = first.row, column = first.column
    while (row > 1 && numeric(row - 1, column)) row--
    if (row === first.row) while (column > 1 && numeric(row, column - 1)) column--
    if (row === first.row && column === first.column) throw new Error('请先选择要汇总的数据，或选中连续数字下方、右侧的空白单元格。')
    source = { first: { row, column }, last: row < first.row ? { row: first.row - 1, column } : { row, column: first.column - 1 } }
  } else if (first.row === last.row && first.column !== last.column) target = { row: first.row, column: last.column + 1 }
  if (target.row > XLSX_ROW_LIMIT || target.column > XLSX_COLUMN_LIMIT) throw new Error('汇总目标超出工作表边界。')
  const cell = cellName(target)
  if (occupied(cell)) throw new Error(`${cell} 已有内容，请先选择空白位置，或手动输入公式。`)
  if (sheet.hiddenRows?.includes(target.row) || sheet.hiddenColumns?.some(range => target.column >= range.min && target.column <= range.max)
    || parsedMergedRanges(sheet.mergedRanges).some(range => rangeContains(range, target))) throw new Error(`${cell} 是隐藏或合并的单元格，请重新选择汇总位置。`)
  const ref = xlsxAreaLabel(source)
  return { cell, sheet: sheet.name, value: { formula: operation === 'SUBTOTAL' ? `SUBTOTAL(109,${ref})` : `${operation}(${ref})` } }
}
