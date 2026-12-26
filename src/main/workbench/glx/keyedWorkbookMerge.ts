import { isDeepStrictEqual } from 'node:util'
import type { WorkbookRunner } from '../../../core/office/linkage'
import { trackWorkbookReferences } from '../../../core/v2/guolingWorkbookReferences'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { cacheIssues, locateScheduleRecord } from '../../../core/v2/tableDrivenUpdate'
import type { EmbeddedWorkbookResult } from '../../../shared/workbench/embeddedWorkbook'
import { cellName, position } from '../../../shared/workbench/xlsxCoordinates'
import { inspectXlsx } from '../office/xlsxContent'
import { OfficePackage } from '../office/officePackage'

type Link = ProjectData['bindings']['links'][number]
type Book = ReturnType<typeof inspectXlsx>
type ColumnKey = { sheet: string; keyColumn: string }

function keyedTables(links: Link[]) {
  const tables = new Map<string, ColumnKey>()
  for (const { from } of links) if (from.keyColumn) tables.set(JSON.stringify([from.sheet, from.keyColumn]),
    { sheet: from.sheet!, keyColumn: from.keyColumn })
  return tables.values()
}

// Decode shared strings before comparing. Row numbers and column letters only
// tell us whether the native XML merger can still address the proven owner.
function table(book: Book, { sheet, keyColumn }: ColumnKey) {
  const matches = book.sheets.filter(s => s.name === sheet)
  const fail = (why: string): never => { throw new Error('业务键合并冲突：' + sheet + ' · ' + why) }
  if (matches.length !== 1) return fail('工作表无法唯一定位')
  const cells = matches[0].cells.map(c => ({ ...c, ...position(c.cell)! }))
  const headers = cells.filter(c => c.value === keyColumn)
  if (headers.length !== 1 || headers[0].formula !== undefined) return fail('键列无法唯一定位')
  const header = headers[0]
  const columns = new Map<number, string>(), keys = new Map<number, string>()
  for (const c of cells) {
    if (c.row === header.row) {
      if (typeof c.value !== 'string' || !c.value.trim() || c.formula !== undefined || columns.has(c.column))
        return fail('列名缺失或不明确')
      columns.set(c.column, c.value)
    } else if (c.row > header.row && c.column === header.column) {
      const key = String(c.value ?? '').trim()
      if (!key || c.formula !== undefined || keys.has(c.row)) return fail('键值缺失或不明确')
      keys.set(c.row, key)
    }
  }
  const columnByName = new Map([...columns].map(([index, name]) => [name, index]))
  const rowByKey = new Map([...keys].map(([row, key]) => [key, row]))
  if (columnByName.size !== columns.size || rowByKey.size !== keys.size) return fail('键值或列名重复')
  const fields = new Map<string, { address: string; column: string; content: unknown }>()
  for (const c of cells) {
    if (c.row <= header.row) continue
    const key = keys.get(c.row), column = columns.get(c.column)
    if (!key || !column) return fail('无法确认单元格归属 ' + c.cell)
    const id = JSON.stringify([key, column])
    if (fields.has(id)) return fail('单元格重复 ' + c.cell)
    // Cached results are checked on the original, independently of authored edits.
    const { formula, value, numberFormat, numberFormatId, style } = c
    fields.set(id, { address: c.cell, column, content: { formula, value: formula === undefined ? value : undefined,
      numberFormat, numberFormatId, style } })
  }
  return { keys, columns, rowByKey, columnByName, fields }
}

function sameKeys(a: Map<string, number>, b: Map<string, number>) {
  return a.size === b.size && [...a.keys()].every(key => b.has(key))
}

export function checkCaches(book: EmbeddedWorkbookResult, links: Link[], before: Uint8Array) {
  if (!links.length || !book.cacheMismatches?.length) return
  const path = links[0].from.path
  const coordinates = structuredClone(links.filter(link => !link.from.keyColumn))
  const refs = trackWorkbookReferences({ links: coordinates }, path, before, book.snapshot.bytes, { format: 'xlsx', edits: [] })
  const conflicts = links.flatMap(({ id, from, to }) => {
    const ref = refs.get(id)
    const issues = ref ? cacheIssues(book, ref.sheet, ref.cell, ref.cell)
      : locateScheduleRecord(book, { sheet: from.sheet!, keyColumn: from.keyColumn!, keyValue: from.keyValue! })
        .issues.filter(issue => issue.code === 'cache-mismatch' &&
          (issue.column === from.valueColumn || from.valueColumn === '余位' && ['容量', '已报'].includes(issue.column)))
    return issues.length ? [{ ...to, status: 'conflict', issues }] : []
  })
  if (conflicts.length) {
    const issue = conflicts[0].issues[0]
    throw Object.assign(new Error('换表未采用：cache-mismatch · ' + issue.sheet + '!' + issue.cell),
      { adoptSource: false, conflicts })
  }
}

/** Use the final bindings even when the synchronous review saw only coordinate
 * links. Always inspect the returned bytes before checking the combined grid. */
export async function checkedWorkbookMerge(read: WorkbookRunner, selected: Link[], local: Uint8Array,
  incoming: Uint8Array, merge: () => Uint8Array) {
  if (!selected.length) return merge()
  const id = selected[0].from.path
  const raw = await read({ id, bytes: incoming })
  if (!raw.cacheMismatches?.length) return merge()
  checkCaches(raw, selected, local)
  const merged = merge()
  const book = await read({ id, bytes: merged })
  // A stale result belongs to the same business key and column, even if a
  // local reorder put a different record at its incoming address.
  const mismatches = [...raw.cacheMismatches]
  for (const source of keyedTables(selected)) {
    if (!raw.cacheMismatches.some(item => item.sheet === source.sheet)) continue
    const returned = table(raw.snapshot.inspection, source)
    const result = table(book.snapshot.inspection, source)
    for (const [index, item] of raw.cacheMismatches.entries()) {
      if (item.sheet !== source.sheet) continue
      const point = position(item.cell)!
      const key = returned.keys.get(point.row)
      if (!key) continue // Outside the data rows.
      const row = result.rowByKey.get(key), column = result.columnByName.get(returned.columns.get(point.column)!)
      if (!row || !column) throw new Error('业务键合并冲突：无法确认缓存归属 ' + item.sheet + '!' + item.cell)
      mismatches[index] = { sheet: item.sheet, cell: cellName({ row, column }) }
    }
  }
  checkCaches({ ...book, cacheMismatches: mismatches }, selected, local)
  return merged
}

/** Check ownership during review, but defer combining XML until merged is selected. */
export function planKeyedMerge(packages: OfficePackage[], links: Link[], merge: () => Uint8Array) {
  const books = packages.map(inspectXlsx)
  const checks = Array.from(keyedTables(links), source => {
    const [before, draft, returned] = books.map(book => table(book, source))
    // Only concurrent edits of this table require stable positions. An edit to
    // another sheet can still accompany a reordered schedule.
    for (const side of [draft, returned]) {
      if (isDeepStrictEqual(side.rowByKey, before.rowByKey) && isDeepStrictEqual(side.columnByName, before.columnByName)) continue
      if (!sameKeys(side.rowByKey, before.rowByKey) || !sameKeys(side.columnByName, before.columnByName))
        throw new Error('业务键合并冲突：' + source.sheet + ' 的键值或列有增删，请核对原稿。')
      const other = side === draft ? returned : draft
      if (!isDeepStrictEqual(other, before))
        throw new Error('业务键合并冲突：' + source.sheet + ' 的行或列已移动，请核对原稿。')
    }
    const expected = new Map<string, unknown>()
    for (const id of new Set([...before.fields.keys(), ...draft.fields.keys(), ...returned.fields.keys()])) {
      const old = before.fields.get(id), left = draft.fields.get(id), right = returned.fields.get(id)
      const edited = !isDeepStrictEqual(old?.content, left?.content)
      const changed = !isDeepStrictEqual(old?.content, right?.content)
      if (edited && changed) {
        const cell = (old ?? left ?? right)!
        throw new Error('业务键合并冲突：' + source.sheet + '!' + cell.address + '（' + cell.column + '），双方修改了同一业务键的同一列。')
      }
      const selected = edited ? left : right
      if (selected) expected.set(id, selected.content)
    }
    return { source, expected }
  })
  return () => {
    const merged = merge()
    // Shared-string indices can be reassigned even when the cell XML is unchanged.
    const result = inspectXlsx(new OfficePackage(merged))
    for (const { source, expected } of checks) {
      const { fields } = table(result, source)
      if (fields.size !== expected.size || [...expected].some(([id, value]) => !isDeepStrictEqual(fields.get(id)?.content, value)))
        throw new Error('业务键合并冲突：' + source.sheet + ' 的合并结果与原单元格归属不一致。')
    }
    return merged
  }
}
