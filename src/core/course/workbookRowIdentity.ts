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
