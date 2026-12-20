import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import type { RowPermutation } from '../../shared/workbench/workbookStructure'
import { WorkspaceViewConflict } from './embeddedSourceLink'

// A file saved outside the workbench has no operation log. A permutation of
// unique row labels is a proposal for the author, not a change to the file.
function index(sheet: Worksheet) {
  const labels = new Map<string, number>(), columns = new Map<string, Map<number, unknown>>()
  const names = new Map<number, string>()
  for (const cell of sheet.cells) {
    const address = /^([A-Z]+)(\d+)$/.exec(cell.cell)
    if (!address) continue
    const col = address[1], row = Number(address[2])
    if (col === 'A' && typeof cell.value === 'string' && cell.value.trim() && !cell.formula) {
      labels.set(cell.value, labels.has(cell.value) ? 0 : row)
      names.set(row, cell.value)
    }
    let values = columns.get(col)
    if (!values) columns.set(col, values = new Map())
    values.set(row, cell.value)
  }
  return { labels, columns, names }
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
export function workbookRowCandidates(after: Worksheet[], readings: Map<string, Set<string>>) {
  const candidates = new Map<string, ReturnType<typeof index> & { refs: Set<string> }>()
  for (const sheet of after) {
    const refs = readings.get(sheet.name)
    if (!refs) continue
    const next = index(sheet)
    if (next.names.size) candidates.set(sheet.name, { ...next, refs })
  }
  return candidates
}

export function confirmWorkbookRows(before: Worksheet[], candidates: ReturnType<typeof workbookRowCandidates>,
  versions: string[], confirmation?: string): RowPermutation[] {
  const edits: RowPermutation[] = [], summary: string[] = [], conflicts: string[] = []
  for (const sheet of before) {
    const b = candidates.get(sheet.name)
    if (!b) continue
    const a = index(sheet)
    const destinations = new Map<number, number>()
    const merged = new Map<string, number[]>()
    for (const [row, name] of b.names) if (b.labels.get(name) === 0) {
      const group = merged.get(name) ?? []
      group.push(row)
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
    const open = new Map<number, number[]>()
    const arrivals = new Set(destinations.values())
    for (const start of destinations.keys()) {
      if (arrivals.has(start)) continue
      const chain = [start]
      let row = start
      while (destinations.has(row)) {
        const next = destinations.get(row)!
        destinations.delete(row)
        chain.push(next)
        row = next
      }
      for (const item of chain) open.set(item, chain)
    }
    // Losing a previously unique label matters even if its numbers have not
    // changed yet: accepting it would erase the basis for the next refresh.
    const affected = new Map<number, string[]>()
    for (const ref of b.refs) {
      const match = /^([A-Z]+)(\d+)$/.exec(ref)
      if (!match || match[1] === 'A') continue
      const col = match[1], row = Number(match[2]), prior = a.names.get(row)
      if (!prior || a.labels.get(prior) !== row) continue
      const rows = open.get(row) ?? merged.get(prior) ?? merged.get(b.names.get(row) ?? '')
      if (!rows) continue
      const old = a.columns.get(col), current = b.columns.get(col)
      if (!rows.some(other => other !== row && (old?.get(other) != null || current?.get(other) != null))) continue
      const refs = affected.get(row) ?? []
      refs.push(ref)
      affected.set(row, refs)
    }
    for (const [row, refs] of affected) {
      const prior = a.names.get(row)!
      conflicts.push(sheet.name + ' · 原「' + prior + '」的 ' + refs.join('、') +
        (open.has(row) ? '，换行后无法完整对应' : '，来源表中「' + (merged.has(prior) ? prior : b.names.get(row)) + '」重名'))
    }
    if (!destinations.size) continue
    const moves = [...destinations]
    const labels = moves.slice(0, 4).map(([from, to]) => a.names.get(from) + ' ' + from + '→' + to)
    // Only a standalone parameter outside the repeated records can stay
    // put. Unchanged values in a populated column say nothing about identity.
    const fixed: string[] = []
    for (const [col, old] of a.columns) {
      const current = b.columns.get(col)
      const occupied = moves.filter(([row]) => old.get(row) != null || current?.get(row) != null)
      if (occupied.length === 1) {
        const row = occupied[0][0]
        if (old.get(row) != null && current?.get(row) != null) fixed.push(col)
      }
    }
    edits.push({ type: 'rowPermutation', sheet: sheet.name, rows: moves, fixed })
    summary.push(sheet.name + ' · ' + labels.join('，') + (moves.length > labels.length ? ' 等 ' + moves.length + ' 行' : '') +
      (fixed.length ? '。保持原地址的列为 ' + fixed.join('、') : ''))
  }
  if (!edits.length && !conflicts.length) return []
  const token = 'rows:' + JSON.stringify(versions)
  if (confirmation === 'address:' + token) return []
  if (conflicts.length) throw new WorkspaceViewConflict('来源表 A 列有重名或换行，无法按名称更新以下读数。已保留当前稿。' +
    '若按原地址更新，所有单格引用将读取对应位置的新值。\n' + conflicts.join('\n'), 'address:' + token)
  if (confirmation === token) return edits
  throw new WorkspaceViewConflict('来源表 A 列的名称换了行。请选择让单格引用跟随名称，或仍按原地址读取。整片区域显示来源顺序。\n' +
    summary.join('\n'), token)
}
