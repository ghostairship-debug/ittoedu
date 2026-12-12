import type { OfficeContentInspection, OfficeEditContent } from '../../../shared/workbench/officeFiles'
import { cellName, columnName, parsedMergedRanges, position, rangeContains, XLSX_COLUMN_LIMIT, XLSX_ROW_LIMIT, type CellRange } from './xlsxGridModel'
import { xlsxAreaLabel } from './xlsxGridSelection'

export type Worksheet = Extract<OfficeContentInspection, { format: 'xlsx' }>['sheets'][number]
export type SheetEdit = Extract<OfficeEditContent, { format: 'xlsx' }>['edits'][number]
export type ChartAdd = Extract<SheetEdit, { type: 'chartAdd' }>
type Cell = Worksheet['cells'][number]
type CellMap = ReadonlyMap<string, Cell>
export const quickFunctions = { SUM: '求和', AVERAGE: '平均值', COUNT: '数字计数', MAX: '最大值', MIN: '最小值', SUBTOTAL: '可见行求和' }
export type QuickFunction = keyof typeof quickFunctions

/** Index immutable inspection once. Draft typing and focus moves do not rebuild the sheet. */
export function indexWorksheet(sheet?: Worksheet) {
  const cells = new Map<string, Cell>(), heights = new Map<number, number>(), invalid: Cell[] = []
  let rows = 100, columns = 26
  for (const cell of sheet?.cells ?? []) {
    cells.set(cell.cell, cell)
    if (cell.validation?.state === 'invalid') invalid.push(cell)
    const point = position(cell.cell)
    if (!point) continue
    rows = Math.max(rows, point.row + 30); columns = Math.max(columns, point.column + 8)
    if (cell.style?.fontSize) heights.set(point.row, Math.max(heights.get(point.row) ?? 30, Math.ceil(cell.style.fontSize * 4 / 3 * 1.35 + 6)))
  }
  for (const row of sheet?.rowHeights ?? []) heights.set(row.row, row.height * 4 / 3)
  const rowHeight = heights.size ? (row: number) => heights.get(row) ?? 30 : undefined
  return { cells, rowHeight, invalid, rows, columns, merged: parsedMergedRanges(sheet?.mergedRanges), hidden: new Set(sheet?.hiddenRows) }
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

export interface FindQuery { text: string; caseSensitive: boolean; exact: boolean; formulas: boolean }
export interface FindMatch { sheet: string; cell: string; text: string; replaceable: boolean }
function literalPattern(query: FindQuery) {
  const escaped = query.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(query.exact ? '^' + escaped + '$' : escaped, query.caseSensitive ? 'gu' : 'giu')
}
export function findCells(sheets: readonly Worksheet[], query: FindQuery, areas?: readonly string[]): FindMatch[] {
  if (!query.text) return []
  const pattern = literalPattern(query), result: FindMatch[] = [], ranges = areas && parsedMergedRanges(areas)
  for (const sheet of sheets) {
    const hidden = new Set(sheet.hiddenRows)
    for (const cell of sheet.cells) {
      const text = query.formulas ? cell.formula !== undefined ? '=' + cell.formula : '' : cell.display ?? String(cell.value ?? '')
      pattern.lastIndex = 0
      if (!text || !pattern.test(text)) continue
      const point = position(cell.cell)
      if (!point || hidden.has(point.row) || sheet.hiddenColumns?.some(area => point.column >= area.min && point.column <= area.max)
        || ranges && !ranges.some(range => rangeContains(range, point))) continue
      result.push({ sheet: sheet.name, cell: cell.cell, text, replaceable: !cell.skipTextReplace && cell.formula === undefined && typeof cell.value === 'string' && text === cell.value })
    }
  }
  return result
}
export function replaceTextCells(matches: readonly FindMatch[], query: FindQuery, replacement: string): SheetEdit[] {
  if (!query.text || query.formulas) return []
  const pattern = literalPattern(query)
  const edits: SheetEdit[] = []
  for (const { sheet, cell, text, replaceable } of matches) {
    if (!replaceable) continue
    // Replacements remain literal strings, including leading = and $&.
    let size = text.length
    const value = text.replace(pattern, match => {
      size += replacement.length - match.length
      // Stop before constructing a potentially huge repeated replacement.
      if (size > 32767 && replacement.length > match.length) throw new Error('每个单元格最多 32,767 个字符。')
      return replacement
    })
    if (value === text) continue
    if (edits.length >= 20000 || value.length > 32767) throw new Error('一次最多替换 20,000 个单元格，每个单元格最多 32,767 个字符。')
    edits.push({ sheet, cell, value: value || null })
  }
  return edits
}

export const summaries = { sum: '求和', average: '平均值', count: '非空计数', max: '最大值', min: '最小值' }
type SummaryMethod = keyof typeof summaries
type Accumulator = { count: number; sum: number; min: number; max: number }
export function crossSummary(sheet: Worksheet, cells: CellMap, area: CellRange, group: number, split: number, measure: number, method: SummaryMethod) {
  const { first, last } = area
  if (first.row === last.row || first.column === last.column || (last.row - first.row + 1) * (last.column - first.column + 1) > 20000)
    throw new Error('请选择包含标题和数据的连续区域，至少两列，最多 20,000 个单元格。')
  if ([group, measure, ...(split ? [split] : [])].some(col => col < first.column || col > last.column) || group === split)
    throw new Error('请在选区中选择不同的行、列分组字段。')
  const hidden = new Set(sheet.hiddenRows)
  const groups = new Map<string, Map<string, Accumulator>>(), headers = new Set<string>()
  const read = (row: number, column: number) => {
    const source = cells.get(columnName(column) + row)
    if (source?.formula !== undefined && source.value === null) throw new Error(`${source.cell} 尚无计算结果，请先确认公式。`)
    return source
  }
  const label = (row: number, column: number) => {
    const field = read(row, column)
    return field?.display ?? (field?.value == null || field.value === '' ? '（空白）' : String(field.value))
  }
  for (let row = first.row + 1; row <= last.row; row++) {
    if (hidden.has(row)) continue
    const value = read(row, measure)?.value
    if (value == null || value === '') continue
    if (method !== 'count' && typeof value !== 'number') throw new Error(`${columnName(measure)}${row} 不是数值，请更换数值字段或使用非空计数。`)
    const key = label(row, group), category = split ? label(row, split) : summaries[method] + ' · ' + label(first.row, measure)
    const bucket = groups.get(key) ?? new Map<string, Accumulator>()
    const entry = bucket.get(category) ?? { count: 0, min: Infinity, max: -Infinity, sum: 0 }
    entry.count++
    if (typeof value === 'number') { entry.sum += value; entry.min = Math.min(entry.min, value); entry.max = Math.max(entry.max, value) }
    headers.add(category); bucket.set(category, entry); groups.set(key, bucket)
    if (headers.size >= XLSX_COLUMN_LIMIT || (headers.size + 1) * (groups.size + 1) > 20000) throw new Error('汇总结果过大，请缩小来源或减少分组。')
  }
  if (!groups.size) throw new Error('当前选区没有可汇总的可见数据。')
  const valueOf = (entry?: Accumulator) => {
    if (!entry) return null
    const value = method === 'average' ? entry.sum / entry.count : entry[method]
    if (!Number.isFinite(value)) throw new Error('汇总结果超出有效数字范围。')
    return value
  }
  return [[label(first.row, group), ...headers], ...Array.from(groups, ([key, bucket]) => [key, ...Array.from(headers, name => valueOf(bucket.get(name)))])]
}
export function summaryEdits(rows: ReturnType<typeof crossSummary>, names: string[]) {
  let sheet = '交叉汇总', suffix = 2
  while (names.includes(sheet)) sheet = '交叉汇总 ' + suffix++
  const edits: SheetEdit[] = [{ type: 'sheetAdd', name: sheet }]
  rows.forEach((row, i) => row.forEach((value, j) => {
    if (value !== null) edits.push({ sheet, cell: columnName(j + 1) + (i + 1), value })
  }))
  edits.push({ type: 'rangeStyle', sheet, range: 'A1:' + columnName(rows[0].length) + '1', style: { bold: true, fillColor: 'E0F0EE', fontColor: '105A53' } })
  return { sheet, edits }
}
