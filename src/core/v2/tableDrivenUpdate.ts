import { parse, type DefaultTreeAdapterMap } from 'parse5'
import type { EmbeddedWorkbookResult, ScheduleKey } from '../../shared/workbench/embeddedWorkbook'
import { visiblePoint } from '../../shared/workbench/officeCellValue'
import { cellName, position, rangeContains } from '../../shared/workbench/xlsxCoordinates'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import { controlledTextOverwritten, textTarget } from './guolingLinkageTargets'

export type { ScheduleKey }
type Value = string | number
const columns = { 日期: 'date', 容量: 'capacity', 已报: 'registered', 余位: 'remaining' } as const
type Field = typeof columns[keyof typeof columns]
type Issue = { code: string; column: string; sheet?: string; cell?: string; message?: string }
type ScheduleRecord = {
  row?: number
  cells: Partial<Record<Field, string>>
  fields: Partial<Record<Field, Value>>
  issues: Issue[]
  persistentDerivation: boolean
}

// Univer can omit dynamic edges. Consume quoted strings and sheet labels whole
// so function-looking text is never treated as a call.
const dynamicCall = /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{N}_.])(?:_xlfn\.(?:_xlws\.)?)?(INDIRECT|OFFSET)\s*\(/giu
const nameReference = /"(?:[^"]|"")*"|(?<![\p{L}\p{N}_.$\\])(?:('(?:[^']|'')*'|[^\s\\/*+\-^&=<>%:,;()\[\]{}"'!]+)!)?([\p{L}_\\][\p{L}\p{N}_.\\]*)(?![\p{L}\p{N}_.$\\!]|\s*\()|'(?:[^']|'')*'/gu

function addDynamicInputs(book: EmbeddedWorkbookResult, sheet: string, formula: string, inputs: Set<string>,
  names: Map<string, 'visiting' | 'done'>): boolean {
  for (const match of formula.matchAll(dynamicCall)) {
    if (!match[1]) continue
    if (match[1].toUpperCase() === 'OFFSET') return false
    // Only a complete literal A1 argument and an optional true A1 flag are exact.
    const literal = /^\s*"((?:[^"]|"")*)"\s*(?:,\s*(?:TRUE|1)\s*)?\)/i.exec(formula.slice(match.index + match[0].length))
    if (!literal) return false
    const ref = /^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?([^!]+)$/.exec(literal[1].replaceAll('""', '"'))
    if (!ref) return false
    const name = ref[1]?.replaceAll("''", "'") ?? ref[2] ?? sheet
    const target = book.snapshot.inspection.sheets.find(tab => tab.name.toUpperCase() === name.toUpperCase())
    if (!target) return false
    let area
    try { area = parseXlsxSelectionRange(ref[3].trim().replace(/\s*:\s*/, ':')) }
    catch { return false }
    const { first, last } = area
    if (first.row === last.row && first.column === last.column) inputs.add(target.name + '!' + cellName(first))
    else {
      // Only formula cells can lead to a stale cache. Avoid enumerating empty grid positions.
      for (const entry of target.cells) if (entry.formula !== undefined && rangeContains(area, position(entry.cell)!))
        inputs.add(target.name + '!' + entry.cell)
    }
  }
  // For cross-sheet names Univer may use the workbook definition despite a
  // local one, and resolve unqualified references on the calling sheet.
  if (book.definedNames?.size) for (const [, qualifier, name] of formula.matchAll(nameReference)) {
    if (!name) continue
    const scope = qualifier?.startsWith("'") ? qualifier.slice(1, -1).replaceAll("''", "'") : qualifier ?? sheet
    const crossSheet = scope.toUpperCase() !== sheet.toUpperCase()
    const suffix = '!' + name.toUpperCase()
    for (const defKey of [scope.toUpperCase() + suffix, suffix]) {
      const expression = book.definedNames.get(defKey)
      if (expression === undefined) continue
      if (!expression.trim()) return false
      for (const evalSheet of crossSheet ? [scope, sheet] : [sheet]) {
        const key = defKey + '\0' + evalSheet.toUpperCase()
        if (names.get(key) === 'done') continue
        if (names.has(key)) return false
        names.set(key, 'visiting')
        if (!addDynamicInputs(book, evalSheet, expression, inputs, names)) return false
        names.set(key, 'done')
      }
      if (!crossSheet) break // Local names shadow workbook names on the same sheet.
    }
  }
  return true
}

// Each worker projection owns its inspection and mismatch set. The old and
// new books in one transaction may have the same path and different contents.
const records = new WeakMap<EmbeddedWorkbookResult, Map<string, ScheduleRecord>>()
const indexes = new WeakMap<EmbeddedWorkbookResult, {
  cells: Map<string, Worksheet['cells'][number]>
  stale: Set<string>
}>()

/** Follow every consumed formula, including dynamic references reached through
 * static edges. An unresolved target can read a cache on any worksheet. */
export function cacheIssues(book: EmbeddedWorkbookResult, sheet: string, cell: string, column: string) {
  if (!book.cacheMismatches?.length) return []
  let index = indexes.get(book)
  if (!index) {
    const cells = new Map<string, Worksheet['cells'][number]>()
    for (const tab of book.snapshot.inspection.sheets) for (const entry of tab.cells) {
      const address = tab.name + '!' + entry.cell
      if (!cells.has(address)) cells.set(address, entry)
    }
    index = { cells, stale: new Set(book.cacheMismatches.map(item => item.sheet + '!' + item.cell)) }
    indexes.set(book, index)
  }
  const inputs = new Set([sheet + '!' + cell])
  const names = new Map<string, 'visiting' | 'done'>()
  let unresolved = false, stale = false
  for (const address of inputs) {
    if (index.stale.has(address)) stale = true
    for (const input of book.formulaInputs?.get(address) ?? []) inputs.add(input)
    const separator = address.lastIndexOf('!')
    const name = address.slice(0, separator), point = address.slice(separator + 1)
    const formula = index.cells.get(name + '!' + point.trim().replaceAll('$', '').toUpperCase())?.formula
    if (formula && !addDynamicInputs(book, name, formula, inputs, names)) {
      unresolved = true
      break
    }
  }
  if (!unresolved && !stale) return []
  return book.cacheMismatches.filter(item => unresolved || inputs.has(item.sheet + '!' + item.cell))
    .map(item => ({ code: 'cache-mismatch', column, ...item }))
}

/** Read the worker's complete, recalculated inspection. Only the public projection leaves this function. */
export function locateScheduleRecord(book: EmbeddedWorkbookResult, key: ScheduleKey): ScheduleRecord {
  let byKey = records.get(book)
  if (!byKey) records.set(book, byKey = new Map())
  const id = JSON.stringify([key.sheet, key.keyColumn, key.keyValue])
  const cached = byKey.get(id)
  if (cached) return cached
  const record = readScheduleRecord(book, key)
  byKey.set(id, record)
  return record
}

function readScheduleRecord(book: EmbeddedWorkbookResult, key: ScheduleKey): ScheduleRecord {
  const record: ScheduleRecord = { fields: {}, cells: {}, issues: [], persistentDerivation: false }
  const { fields, cells, issues } = record
  const fail = (code: string, column: string, cell?: string) => {
    issues.push({ code, column, cell })
    return record
  }
  const sheets = book.snapshot.inspection.sheets.filter(item => item.name === key.sheet)
  const sheet = sheets[0]
  if (sheets.length !== 1 || sheet.state) return fail('missing-sheet', key.sheet)
  if (!key.keyValue.trim() || !key.keyColumn.trim() || Object.hasOwn(columns, key.keyColumn))
    return fail('invalid-key', key.keyColumn)
  const entries = sheet.cells.map(cell => ({ ...cell, ...position(cell.cell)! }))
  const headers = entries.filter(c => c.value === key.keyColumn)
  if (headers.length !== 1) return fail(headers.length ? 'ambiguous-column' : 'missing-column', key.keyColumn)
  const header = headers[0]
  if (!visiblePoint(sheet, header.cell) || header.formula !== undefined) return fail('invalid-key', key.keyColumn)
  const rows = entries.filter(c => c.column === header.column && c.row > header.row)
  if (rows.some(c => c.formula !== undefined && (c.value == null || String(c.value).startsWith('#') ||
    cacheIssues(book, key.sheet, c.cell, key.keyColumn).length)))
    return fail('invalid-key', key.keyColumn)
  const matches = rows.filter(c => c.value != null && String(c.value).trim() === key.keyValue)
  if (matches.length !== 1) return fail(matches.length ? 'duplicate-key' : 'missing-key', key.keyColumn)
  const row = record.row = matches[0].row
  if (!visiblePoint(sheet, matches[0].cell)) return fail('hidden-key', key.keyColumn)
  const headings = entries.filter(c => c.row === header.row)
  const values = entries.filter(c => c.row === row)
  const seats: Partial<Record<Exclude<Field, 'date'>, number>> = {}
  let raw = false
  let invalidSeats = false
  for (const [column, field] of Object.entries(columns)) {
    const hits = headings.filter(c => c.value === column)
    if (!hits.length && field === 'remaining') {
      if (headings.some(c => String(c.value).startsWith(column))) fail('unknown-unit', column)
      else raw = true
      continue
    }
    if (hits.length !== 1 || hits[0].formula !== undefined || !visiblePoint(sheet, hits[0].cell)) {
      fail(hits.length ? 'ambiguous-column' : 'missing-column', column)
      continue
    }
    const cell = cellName({ row, column: hits[0].column })
    const found = values.filter(c => c.cell === cell)
    const entry = found[0]
    if (found.length !== 1 || !visiblePoint(sheet, cell) || entry.value == null || entry.value === '') {
      fail(entry?.formula !== undefined ? 'formula-error' : 'missing-value', column, cell)
      continue
    }
    const value = entry.value
    if (entry.formula !== undefined && typeof value === 'string' && value.startsWith('#')) {
      fail('formula-error', column, cell)
      continue
    }
    // Validate the recalculated numbers even when a stale cache prevents projection.
    if (field !== 'date' && typeof value === 'number') {
      seats[field] = value
      if (value < 0 || !Number.isSafeInteger(value)) {
        invalidSeats = true
        fail(value < 0 ? 'negative-seats' : 'non-integer-seats', column, cell)
      }
    }
    const stale = cacheIssues(book, key.sheet, cell, column)
    if (stale.length) {
      issues.push(...stale)
      continue
    }
    if (field === 'date') {
      const iso = typeof value === 'string' ? value : entry.dateSystem && entry.display
      if (!iso || !/^\d{4}-\d\d-\d\d$/.test(iso) || !Number.isFinite(Date.parse(iso)) ||
          new Date(iso).toISOString().slice(0, 10) !== iso) {
        fail('invalid-date', column, cell)
        continue
      }
      fields.date = iso
    } else {
      if (typeof value !== 'number' || entry.dateSystem ||
        (!entry.numberFormat && entry.numberFormatId) ||
        entry.numberFormat && !/^(?:General|(?:#,##)?0(?:\.0+)?(?:"[人席]")?)$/i.test(entry.numberFormat)) {
        fail('unknown-unit', column, cell)
        continue
      }
      fields[field] = value
    }
    cells[field] = cell
  }
  if (seats.capacity !== undefined && seats.registered !== undefined && seats.registered > seats.capacity) {
    invalidSeats = true
    fail('over-capacity', '余位', cells.remaining ?? cells.registered)
  }
  const { capacity, registered, remaining } = fields
  // A consumer may bind just one operand. Never expose part of an impossible seat count.
  if (invalidSeats) {
    delete fields.capacity
    delete fields.registered
    delete fields.remaining
  } else if (typeof capacity !== 'number' || typeof registered !== 'number') {
    delete fields.remaining
  } else if (raw) {
    fields.remaining = capacity - registered
    issues.push({ code: 'non-persistent-derivation', column: '余位' })
  } else if (remaining !== undefined) {
    if (remaining !== capacity - registered) {
      fail('result-mismatch', '余位', cells.remaining)
      delete fields.remaining
    } else record.persistentDerivation = true
  }
  return record
}

export function scheduleValue(record: ScheduleRecord, column: string) {
  if (!Object.hasOwn(columns, column)) return
  const field = columns[column as keyof typeof columns]
  const value = record.fields[field]
  if (value !== undefined) return { value, cell: record.cells[field] }
}

const quantityCopy = /[零〇一二两三四五六七八九十百千万]+(?:席|个名额|名|人|位)/
type Comparison = { current?: Value; baseline?: Value; expected?: Value; freeform?: boolean }
export function reconcileFieldUpdate({ baseline, current, expected, freeform }: Comparison) {
  if (freeform || typeof current === 'string' && quantityCopy.test(current)) return 'needs-review'
  if (expected === undefined || current === undefined) return 'unlinked'
  if (current === expected) return 'noop'
  if (baseline === undefined) return 'unlinked'
  return current === baseline ? 'update' : 'conflict'
}

type Target = Comparison & { path: string; field: string; issues?: Issue[]; prefix?: string; suffix?: string; badge?: string }
type Difference = Target & { status: ReturnType<typeof reconcileFieldUpdate> }
type Review = { path: string; field: string; current: Value; status: 'needs-review' }
export type HtmlTablePlan = {
  documentId: string; epoch: string; revision: number; bindingVersion: number; original: string; sourceVersion: string
  status: 'candidate' | 'conflict' | 'noop' | 'update'; source?: string
  candidates: Difference[]; conflicts: Difference[]; reviews: Review[]; issues: Issue[]
}

/** Unmapped prose is a review hint only. Never manufacture a binding from a matching caption. */
function reviewCopy(path: string, source: string, reviews: Review[]) {
  function visit(node: DefaultTreeAdapterMap['node']) {
    if ('tagName' in node) {
      if (/^(?:script|style|noscript|template)$/.test(node.tagName)) return
      const field = node.attrs.find(attr => attr.name === 'id')?.value ?? ''
      for (const child of node.childNodes) {
        if ('value' in child && quantityCopy.test(child.value) &&
            !reviews.some(item => item.path === path && item.field === field && item.current === child.value))
          reviews.push({ path, field, current: child.value, status: 'needs-review' })
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(parse(source))
}

/** Resolve every span on the same draft. A conflict keeps the source and all its consumers together. */
export function planTableFields(files: Record<string, string | Uint8Array>, targets: Target[]) {
  const safeUpdates: Difference[] = [], conflicts: Difference[] = [], reviews: Review[] = []
  const patches = new Map<string, { start: number; end: number; value: string }[]>()
  const pages = new Set<string>()
  for (const input of targets) {
    const { path, field, prefix = '', suffix = '' } = input
    const source = files[path]
    let span: ReturnType<typeof textTarget> | undefined
    if (typeof source === 'string') {
      if (/\.html?$/i.test(path)) pages.add(path)
      try { span = textTarget(path, field, source, input.badge, files) } catch { /* missing, hidden or ambiguous field */ }
    }
    const current = span?.current
    // The live value cannot change the adopted type. Only DOM text and explicit captions stringify.
    const format = (value?: Value) => value === undefined || span?.kind === 'record' && !prefix && !suffix
      ? value : prefix + value + suffix
    const baseline = format(input.baseline), expected = format(input.expected)
    if (span?.kind === 'text' && pages.has(path) && controlledTextOverwritten(files, path, field, span.start)) {
      conflicts.push({ ...input, baseline, current, expected, status: 'conflict', issues: [...input.issues ?? [],
        { code: 'script-overwrite', column: field, message: '页面脚本会覆写此处文本，请重新定位实际数据来源。' }] })
      continue
    }
    const status = reconcileFieldUpdate({ baseline, current, expected, freeform: input.freeform })
    const difference: Difference = { ...input, baseline, current, expected, status }
    if (status === 'needs-review' && current !== undefined) {
      reviews.push({ path, field, current, status })
      // A previously mapped number replaced by prose is a hand edit, unlike a separate review note.
      if (!input.freeform) conflicts.push(difference)
    } else if (status === 'update' && span && expected !== undefined) {
      const list = patches.get(path) ?? []
      list.push({ start: span.start, end: span.end, value: span.encode(expected) })
      patches.set(path, list)
      safeUpdates.push(difference)
    } else if (status !== 'noop') conflicts.push(difference)
  }
  for (const path of pages) reviewCopy(path, files[path] as string, reviews)
  const adoptSource = !conflicts.length
  const changes: Record<string, string> = {}
  if (adoptSource) for (const [path, list] of patches) {
    let source = files[path] as string
    for (const { start, end, value } of list.sort((a, b) => b.start - a.start))
      source = source.slice(0, start) + value + source.slice(end)
    changes[path] = source
  }
  return { safeUpdates, conflicts, reviews, adoptSource, changes }
}
