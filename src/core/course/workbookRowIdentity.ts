import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import type { RowPermutation } from '../../shared/workbench/workbookStructure'
import { WorkspaceViewConflict } from './embeddedSourceLink'

// A file saved outside the workbench has no operation log. A permutation of
// unique row labels is a proposal for the author, not a change to the file.
function index(sheet: Worksheet) {
  const labels = new Map<string, number>(), columns = new Map<string, Map<number, unknown>>()
  for (const cell of sheet.cells) {
    const address = /^([A-Z]+)(\d+)$/.exec(cell.cell)
    if (!address) continue
    const col = address[1], row = Number(address[2])
    if (col === 'A' && typeof cell.value === 'string' && cell.value.trim() && !cell.formula)
      labels.set(cell.value, labels.has(cell.value) ? 0 : row)
    let values = columns.get(col)
    if (!values) columns.set(col, values = new Map())
    values.set(row, cell.value)
  }
  for (const [label, row] of labels) if (!row) labels.delete(label)
  return { labels, columns }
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

// A permutation needs at least two unique labels on the same sheet.
// Index the incoming sheets first, before opening and recalculating the old file.
export function workbookRowCandidates(after: Worksheet[], sheets: Set<string>) {
  const candidates = new Map<string, ReturnType<typeof index>>()
  for (const sheet of after) {
    if (!sheets.has(sheet.name)) continue
    const next = index(sheet)
    if (next.labels.size > 1) candidates.set(sheet.name, next)
  }
  return candidates
}

export function confirmWorkbookRows(before: Worksheet[], candidates: ReturnType<typeof workbookRowCandidates>,
  versions: string[], confirmation?: string): RowPermutation[] {
  const edits: RowPermutation[] = [], summary: string[] = []
  for (const sheet of before) {
    const b = candidates.get(sheet.name)
    if (!b) continue
    const a = index(sheet)
    const moves: [number, number][] = [], labels: string[] = []
    for (const [label, from] of a.labels) {
      const to = b.labels.get(label)
      if (!from || !to || from === to) continue
      moves.push([from, to])
      if (labels.length < 4) labels.push(label + ' ' + from + '→' + to)
    }
    const rows = new Set(moves.map(([from]) => from))
    if (!moves.length || moves.some(([, to]) => !rows.has(to))) continue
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
  if (!edits.length) return []
  const token = 'rows:' + JSON.stringify(versions)
  if (confirmation === token) return edits
  if (confirmation === 'address:' + token) return []
  throw new WorkspaceViewConflict('来源表 A 列的名称换了行。请选择让单格引用跟随名称，或仍按原地址读取。整片区域显示来源顺序。\n' +
    summary.join('\n'), token)
}
