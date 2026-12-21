import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import type { ColumnPermutation, RowPermutation } from '../../shared/workbench/workbookStructure'
import { WorkspaceViewConflict } from './embeddedSourceLink'

// External saves carry no history. Compare exact authored labels on each
// axis, and offer a move only after the author sees which readings it changes.
function axis<T>() {
  const labels = new Map<string, T | null>(), names = new Map<T, string>()
  function add(at: T, name: string) {
    labels.set(name, labels.has(name) ? null : at)
    names.set(at, name)
  }
  return { labels, names, add }
}

function index(sheet: Worksheet) {
  const rows = axis<number>(), headers = axis<string>()
  const columns = new Map<string, Map<number, unknown>>()
  for (const cell of sheet.cells) {
    const address = /^([A-Z]+)(\d+)$/.exec(cell.cell)
    if (!address) continue
    const col = address[1], row = Number(address[2])
    if (typeof cell.value === 'string' && cell.value.trim() && !cell.formula) {
      if (col === 'A') rows.add(row, cell.value)
      if (row === 1) headers.add(col, cell.value)
    }
    let values = columns.get(col)
    if (!values) columns.set(col, values = new Map())
    values.set(row, cell.value)
  }
  return { rows, headers, columns }
}

function compareAxis<T extends number | string>(a: ReturnType<typeof axis<T>>, b: ReturnType<typeof axis<T>>) {
  const destinations = new Map<T, T>()
  const merged = new Map<string, T[]>()
  for (const [at, name] of b.names) if (b.labels.get(name) === null) {
    const group = merged.get(name) ?? []
    group.push(at)
    merged.set(name, group)
  }
  for (const [label, from] of a.labels) {
    if (!from) continue
    const to = b.labels.get(label)
    if (!to || from === to) continue
    destinations.set(from, to)
  }
  // A unique label has one source and one destination. Remove open chains
  // before proposing the remaining cycles. Both the moved label and the
  // record displaced at the end of a chain can have active readers.
  const open = new Map<T, T[]>()
  const arrivals = new Set(destinations.values())
  for (const start of destinations.keys()) {
    if (arrivals.has(start)) continue
    const chain = [start]
    let at = start
    while (destinations.has(at)) {
      const next = destinations.get(at)!
      destinations.delete(at)
      chain.push(next)
      at = next
    }
    for (const item of chain) open.set(item, chain)
  }
  return { destinations, open, merged }
}

type Cell = Worksheet['cells'][number]

function copyIndex(sheet: Worksheet) {
  // Calculated names can make a cell ambiguous on a returned copy. They
  // are not authored rows for the separate, explicit refresh-order choice.
  const labels = new Map<string, number>()
  const headers = new Map<string, string>(), cells = new Map<string, Cell>()
  for (const cell of sheet.cells) {
    cells.set(cell.cell, cell)
    const row = /^A(\d+)$/.exec(cell.cell)?.[1]
    if (row && typeof cell.value === 'string' && cell.value.trim())
      labels.set(cell.value, cell.formula !== undefined || labels.has(cell.value) ? 0 : Number(row))
    const column = /^([A-Z]+)1$/.exec(cell.cell)?.[1]
    if (column && typeof cell.value === 'string' && cell.value.trim())
      headers.set(cell.value, cell.formula !== undefined || headers.has(cell.value) ? '' : column)
  }
  return { labels, headers, cells }
}

// 1904-01-01 is day 1462 in Excel's 1900 system, including its leap-day
// compatibility offset. Retain fractional days for dates with times.
const epochDays = 1462
const comparable = (cell?: Cell) => typeof cell?.value === 'number' && cell.dateSystem === 1904
  ? cell.value + epochDays : cell?.value ?? null

// Re-saving a copy can rebuild the XML, shared strings and formula caches.
// Import only direct inputs identified by the same row label and column
// heading in all three copies. Never transplant a formula result as a value.
export function workbookCopyEdits(sent: Worksheet[], returned: Worksheet[], current: Worksheet[]) {
  const edits: { sheet: string; cell: string; value: Cell['value'] }[] = []
  const notices = new Set<string>()
  const same = (a?: Cell, b?: Cell) => a?.formula === b?.formula &&
    (a?.formula !== undefined || comparable(a) === comparable(b))
  for (const name of new Set([...sent, ...returned].map(sheet => sheet.name))) {
    const [base, incoming, local] = [sent, returned, current].map(sheets => sheets.find(sheet => sheet.name === name))
    if (!base || !incoming || !local || [incoming, local].some(s => s.sheetId !== base.sheetId || s.part !== base.part)) {
      notices.add('无法对应工作表「' + name + '」，已保留工程内容。')
      continue
    }
    const tables = [base, incoming, local].map(copyIndex)
    const [before, after, now] = tables
    for (const cell of new Set([...before.cells.keys(), ...after.cells.keys()])) {
      const old = before.cells.get(cell), next = after.cells.get(cell), here = now.cells.get(cell)
      if (same(old, next) || same(here, next)) continue
      const at = name + '!' + cell
      if (!same(old, here)) {
        notices.add(at + ' 双方均已修改，保留工程值。')
        continue
      }
      const [, col, row] = /^([A-Z]+)(\d+)$/.exec(cell)!
      const label = before.cells.get('A' + row)?.value, heading = before.cells.get(col + '1')?.value
      if (typeof label !== 'string' || typeof heading !== 'string' ||
        !tables.every(table => table.labels.get(label) === Number(row) && table.headers.get(heading) === col)) {
        notices.add(at + ' 行名或列标题不能唯一对应，保留工程值。')
        continue
      }
      if ([old, next, here].some(c => c?.formula !== undefined || c?.skipTextReplace)) {
        notices.add(at + ' 包含公式或特殊格式，保留工程值。')
        continue
      }
      let value = next?.value ?? null
      if (typeof value === 'number' && next?.dateSystem !== here?.dateSystem) {
        if (!next?.dateSystem || !here?.dateSystem || value < (next.dateSystem === 1904 ? 0 : epochDays)) {
          notices.add(at + ' 日期格式或起算日不能对应，保留工程值。')
          continue
        }
        value += next.dateSystem === 1904 ? epochDays : -epochDays
      }
      edits.push({ sheet: name, cell, value })
    }
  }
  return { edits, notices: [...notices] }
}

// Index the incoming sheets first, before opening and recalculating the old file.
export function workbookReadingCandidates(after: Worksheet[], readings: Map<string, Set<string>>) {
  const candidates = new Map<string, ReturnType<typeof index> & { refs: Set<string> }>()
  for (const sheet of after) {
    const refs = readings.get(sheet.name)
    if (!refs) continue
    const next = index(sheet)
    if (next.rows.names.size || next.headers.names.size) candidates.set(sheet.name, { ...next, refs })
  }
  return candidates
}

export function confirmWorkbookReadings(before: Worksheet[], candidates: ReturnType<typeof workbookReadingCandidates>,
  versions: string[], confirmation?: string): (RowPermutation | ColumnPermutation)[] {
  const edits: (RowPermutation | ColumnPermutation)[] = [], summary: string[] = [], conflicts: string[] = []
  for (const sheet of before) {
    const b = candidates.get(sheet.name)
    if (!b) continue
    const a = index(sheet)
    const { destinations, open, merged } = compareAxis(a.rows, b.rows)
    // Losing a previously unique label matters even if its numbers have not
    // changed yet: accepting it would erase the basis for the next refresh.
    const affected = new Map<number, string[]>()
    for (const ref of b.refs) {
      const match = /^([A-Z]+)(\d+)$/.exec(ref)
      if (!match || match[1] === 'A') continue
      const col = match[1], row = Number(match[2]), prior = a.rows.names.get(row)
      if (!prior || a.rows.labels.get(prior) !== row) continue
      const rows = open.get(row) ?? merged.get(prior) ?? merged.get(b.rows.names.get(row) ?? '')
      if (!rows) continue
      const old = a.columns.get(col), current = b.columns.get(col)
      if (!rows.some(other => other !== row && (old?.get(other) != null || current?.get(other) != null))) continue
      const refs = affected.get(row) ?? []
      refs.push(ref)
      affected.set(row, refs)
    }
    for (const [row, refs] of affected) {
      const prior = a.rows.names.get(row)!
      conflicts.push(sheet.name + ' · 原「' + prior + '」的 ' + refs.join('、') +
        (open.has(row) ? '，换行后无法完整对应' : '，来源表中「' + (merged.has(prior) ? prior : b.rows.names.get(row)) + '」重名'))
    }
    const moves = [...destinations]
    // Keep independent parameters outside a repeated set of records in place.
    const fixed: string[] = []
    if (moves.length) {
      for (const [col, old] of a.columns) {
        const current = b.columns.get(col)
        const occupied = moves.filter(([row]) => old.get(row) != null || current?.get(row) != null)
        if (occupied.length === 1) {
          const row = occupied[0][0]
          if (old.get(row) != null && current?.get(row) != null) fixed.push(col)
        }
      }
      edits.push({ type: 'rowPermutation', sheet: sheet.name, rows: moves, fixed })
      const labels = moves.slice(0, 4).map(([from, to]) => a.rows.names.get(from) + ' ' + from + '→' + to)
      summary.push(sheet.name + ' · ' + labels.join('，') + (moves.length > labels.length ? ' 等 ' + moves.length + ' 行' : '') +
        (fixed.length ? '。保持原地址的列为 ' + fixed.join('、') : ''))
    }

    const columns = compareAxis(a.headers, b.headers)
    const changed: string[] = []
    for (const ref of b.refs) {
      const match = /^([A-Z]+)(\d+)$/.exec(ref)
      if (!match) continue
      const col = match[1], row = Number(match[2])
      const prior = a.headers.names.get(col), here = b.headers.names.get(col)
      if (!prior || a.headers.labels.get(prior) !== col) continue
      const to = columns.destinations.get(col)
      if (to) {
        const newRow = fixed.includes(col) ? row : destinations.get(row) ?? row
        changed.push(ref + ' 的「' + prior + '」现位于 ' + to + newRow + '，' + ref + ' 变为「' + here + '」')
      } else if (columns.open.has(col) || columns.merged.has(prior) || here && columns.merged.has(here)) {
        conflicts.push(sheet.name + ' · ' + ref + ' 原为「' + prior + '」，列标题重名或换列后无法完整对应')
      }
    }
    if (changed.length) {
      edits.push({ type: 'columnPermutation', sheet: sheet.name, columns: [...columns.destinations] })
      summary.push(sheet.name + ' · ' + changed.slice(0, 4).join('、') + (changed.length > 4 ? ' 等 ' + changed.length + ' 处' : ''))
    }
  }
  if (!edits.length && !conflicts.length) return []
  // Preserve the existing workbook review protocol for both axes.
  const token = 'rows:' + JSON.stringify(versions)
  if (confirmation === 'address:' + token) return []
  if (conflicts.length) throw new WorkspaceViewConflict('来源表有重名或位置无法对应，已保留当前稿。' +
    '若按原地址更新，所有单格引用将读取对应位置的新值。\n' + conflicts.join('\n'), 'address:' + token)
  if (confirmation === token) return edits
  throw new WorkspaceViewConflict(summary.join('\n') +
    '\n请选择让单格引用跟随名称，或仍按原地址读取。整片区域显示来源顺序。', token)
}
