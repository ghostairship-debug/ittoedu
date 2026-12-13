import { z } from 'zod'
import type { OfficeContentInspection, OfficeEditContent } from './officeFiles'
import { columnName, position, rangeContains, XLSX_COLUMN_LIMIT, type CellRange } from './xlsxCoordinates'
import { MAX_XLSX_SELECTION_AREAS, parseXlsxSelectionRange } from './xlsxSelection'

const column = z.number().int().min(1).max(XLSX_COLUMN_LIMIT).describe('工作表中的绝对列号，A 列为 1')
const area = z.string().regex(/^\$?[A-Z]{1,3}\$?[1-9]\d*(?::\$?[A-Z]{1,3}\$?[1-9]\d*)?$/i)
const targetSheets = z.union([z.literal('all'), z.array(z.string().min(1)).min(1)])
const matchOptions = {
  areas: z.array(area).min(1).max(MAX_XLSX_SELECTION_AREAS).optional().describe('在各指定表内限定一个或多个 A1 区域'),
  caseSensitive: z.boolean().optional(), exact: z.boolean().optional(),
}
const searchText = z.string().min(1).max(32767)
export const xlsxFindSchema = z.strictObject({
  text: searchText, sheets: targetSheets.optional().describe('工作表名称数组，默认查找整个工作簿'),
  ...matchOptions, formulas: z.boolean().optional().describe('查公式原文而非显示值，公式只读'),
})
type XlsxFind = z.infer<typeof xlsxFindSchema>
export const xlsxProductivityEditSchema = z.union([
  z.strictObject({
    type: z.literal('crossSummary'), sheet: z.string().min(1),
    range: area.describe('首行是字段名的连续区域。按可见行分组，汇总快照写入新工作表。'),
    groupColumn: column, splitColumn: column.optional(), valueColumn: column,
    method: z.enum(['sum', 'average', 'count', 'max', 'min']).describe('count 统计非空值，其余方法统计数值'),
  }),
  z.strictObject({
    type: z.literal('replaceText'),
    sheets: targetSheets.describe('指定工作表名称数组或 all。仅替换可见行列中的纯文本常量。'),
    oldText: searchText, text: z.string().max(32767), ...matchOptions,
  }),
])
export type XlsxProductivityEdit = z.infer<typeof xlsxProductivityEditSchema>
export type Worksheet = Extract<OfficeContentInspection, { format: 'xlsx' }>['sheets'][number]
export type SheetEdit = Extract<OfficeEditContent, { format: 'xlsx' }>['edits'][number]
export type XlsxPrimitiveEdit = Exclude<SheetEdit, XlsxProductivityEdit>
export type ChartAdd = Extract<SheetEdit, { type: 'chartAdd' }>
type Cell = Worksheet['cells'][number]
type CellMap = ReadonlyMap<string, Cell>
const hiddenColumn = (sheet: Worksheet, column: number) => sheet.hiddenColumns?.some(area => column >= area.min && column <= area.max)

export interface FindQuery { text: string; caseSensitive: boolean; exact: boolean; formulas: boolean }
export interface FindMatch { sheet: string; cell: string; text: string; replaceable: boolean }
function literalPattern(query: FindQuery) {
  const escaped = query.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(query.exact ? '^' + escaped + '$' : escaped, query.caseSensitive ? 'gu' : 'giu')
}
export function findCells(sheets: readonly Worksheet[], query: FindQuery, areas?: readonly string[]): FindMatch[] {
  if (!query.text) return []
  const pattern = literalPattern(query), result: FindMatch[] = [], ranges = areas?.map(parseXlsxSelectionRange)
  for (const sheet of sheets) {
    if (sheet.state) continue
    const hidden = new Set(sheet.hiddenRows)
    for (const cell of sheet.cells) {
      const text = query.formulas ? cell.formula !== undefined ? '=' + cell.formula : '' : cell.display ?? String(cell.value ?? '')
      pattern.lastIndex = 0
      if (!text || !pattern.test(text)) continue
      const point = position(cell.cell)
      if (!point || hidden.has(point.row) || hiddenColumn(sheet, point.column)
        || ranges && !ranges.some(range => rangeContains(range, point))) continue
      result.push({ sheet: sheet.name, cell: cell.cell, text, replaceable: !cell.skipTextReplace && cell.formula === undefined && typeof cell.value === 'string' && text === cell.value })
    }
  }
  return result
}
export function replaceTextCells(matches: readonly FindMatch[], query: FindQuery, replacement: string) {
  if (!query.text || query.formulas) return []
  const pattern = literalPattern(query)
  const edits: Extract<SheetEdit, { cell: string }>[] = []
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

type SummaryMethod = Extract<XlsxProductivityEdit, { type: 'crossSummary' }>['method']
export const summaries: Record<SummaryMethod, string> = { sum: '求和', average: '平均值', count: '非空计数', max: '最大值', min: '最小值' }
type Accumulator = { count: number; sum: number; min: number; max: number }
type GroupKey = string | null
const blankLabel = '（空白）'
function blankGroupLabel(keys: { has(key: string): boolean }) {
  if (!keys.has(blankLabel)) return blankLabel
  let label = '（空白单元格）', suffix = 2
  while (keys.has(label)) label = '（空白单元格 ' + suffix++ + '）'
  return label
}
export function crossSummary(sheet: Worksheet, cells: CellMap, area: CellRange, group: number, split: number, measure: number,
  method: SummaryMethod, onFormula?: () => void) {
  const { first, last } = area
  if (first.row === last.row || first.column === last.column || (last.row - first.row + 1) * (last.column - first.column + 1) > 20000)
    throw new Error('请选择包含标题和数据的连续区域，至少两列，最多 20,000 个单元格。')
  const fields = [group, measure, ...(split ? [split] : [])]
  if (fields.some(col => col < first.column || col > last.column) || group === split)
    throw new Error('请在选区中选择不同的行、列分组字段。')
  const hidden = new Set(sheet.hiddenRows)
  if (sheet.state || hidden.has(first.row) || fields.some(col => hiddenColumn(sheet, col)))
    throw new Error('请在可见工作表中选择可见的标题行、分组列和汇总列。')
  const groups = new Map<GroupKey, Map<GroupKey, Accumulator>>(), headers = new Set<GroupKey>()
  const read = (row: number, column: number) => {
    const source = cells.get(columnName(column) + row)
    if (source?.formula !== undefined) {
      onFormula?.()
      if (source.value === null) throw new Error(`${source.cell} 尚无计算结果，请先确认公式。`)
    }
    return source
  }
  const label = (row: number, column: number) => {
    const field = read(row, column)
    return field?.display ?? (field?.value == null || field.value === '' ? null : String(field.value))
  }
  for (let row = first.row + 1; row <= last.row; row++) {
    if (hidden.has(row)) continue
    const value = read(row, measure)?.value
    if (value == null || value === '') continue
    if (method !== 'count' && typeof value !== 'number') throw new Error(`${columnName(measure)}${row} 不是数值，请更换数值字段或使用非空计数。`)
    const key = label(row, group), category = split ? label(row, split) : summaries[method] + ' · ' + (label(first.row, measure) ?? blankLabel)
    const bucket = groups.get(key) ?? new Map<GroupKey, Accumulator>()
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
  // Assign placeholders after grouping so a literal label never absorbs blank cells.
  const blankRow = blankGroupLabel(groups), blankColumn = blankGroupLabel(headers)
  return [[label(first.row, group) ?? blankLabel, ...Array.from(headers, name => name ?? blankColumn)],
    ...Array.from(groups, ([key, bucket]) => [key ?? blankRow, ...Array.from(headers, name => valueOf(bucket.get(name)))])]
}
export function summarySheetName(names: string[]) {
  let sheet = '交叉汇总', suffix = 2
  while (names.includes(sheet)) sheet = '交叉汇总 ' + suffix++
  return sheet
}
export function summaryEdits(rows: ReturnType<typeof crossSummary>, names: string[]) {
  const sheet = summarySheetName(names)
  const edits: XlsxPrimitiveEdit[] = [{ type: 'sheetAdd', name: sheet }]
  rows.forEach((row, i) => row.forEach((value, j) => {
    if (value !== null) edits.push({ sheet, cell: columnName(j + 1) + (i + 1), value })
  }))
  edits.push({ type: 'rangeStyle', sheet, range: 'A1:' + columnName(rows[0].length) + '1', style: { bold: true, fillColor: 'E0F0EE', fontColor: '105A53' } })
  return { sheet, edits }
}

function findSheet(sheets: readonly Worksheet[], name: string) {
  const sheet = sheets.find(item => item.name === name)
  if (!sheet) throw new Error(`Excel 工作表不存在：${name}`)
  return sheet
}
function findQuery({ text, exact = false, caseSensitive = false, formulas = false }: XlsxFind): FindQuery {
  return { text, exact, caseSensitive, formulas }
}
export function findXlsxMatches(sheets: readonly Worksheet[], input: XlsxFind) {
  const targets = !input.sheets || input.sheets === 'all' ? sheets : Array.from(new Set(input.sheets), name => findSheet(sheets, name))
  return findCells(targets, findQuery(input), input.areas)
}

/** Resolve only against the current inspection, preserving literal values, display labels and visibility. */
export function planXlsxProductivity(sheets: readonly Worksheet[], edit: XlsxProductivityEdit): XlsxPrimitiveEdit[] {
  if (edit.type === 'crossSummary') {
    const sheet = findSheet(sheets, edit.sheet), area = parseXlsxSelectionRange(edit.range)
    const cells = new Map(sheet.cells.map(cell => [cell.cell, cell]))
    const rows = crossSummary(sheet, cells, area, edit.groupColumn, edit.splitColumn ?? 0, edit.valueColumn, edit.method)
    return summaryEdits(rows, sheets.map(item => item.name)).edits
  }
  const query = { ...edit, text: edit.oldText }
  return replaceTextCells(findXlsxMatches(sheets, query), findQuery(query), edit.text)
}
