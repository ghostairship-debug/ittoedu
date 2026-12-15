import { tableCellContent, type TableData } from '../../components/table/data'
import { bindTableTrial } from '../../core/course/tableTrial'
import { equalComponentValue } from '../../shared/componentValue'
import type { XlsxTrialSeries } from '../../shared/workbench/xlsxTrialSeries'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { plainDocumentText } from '../../shared/document/content'
import { tableCellSpan } from '../../shared/tableMerge'
import { matchXlsxCoordinates, matchXlsxTableLabels, xlsxDataStart, type XlsxTableCoordinates } from '../../shared/workbench/xlsxTableMatch'

export interface CourseTableSource {
  id: string
  label: string
  header: boolean
  rows: string[][]
  coordinates?: XlsxTableCoordinates
  cellIds: string[][]
}

/** A series is a single calculation. Do not mix a changed worksheet layout with old outputs. */
export function refreshTableTrial(table: TableData, base: CourseTableSource, incoming: {
  rows: string[][]; coordinates: XlsxTableCoordinates
}, series: XlsxTrialSeries) {
  const bound = new Set(table.trial?.cells.map(cell => cell.id))
  const fixed = new Set(table.trial?.fixed?.map(cell => cell.id))
  const current = new Map(table.rows.flatMap(row => row.cells.map(cell => [cell.id, cell] as const)))
  if (!bound.size || !equalComponentValue(base.coordinates, incoming.coordinates)
    || base.rows.some((row, r) => row.some((value, c) => {
      const id = base.cellIds[r][c], cell = current.get(id)
      if (bound.has(id)) return false
      if (!cell || (!fixed.has(id) && value !== plainDocumentText(tableCellContent(cell)))) return true
      return (base.header && r === 0 || c === 0 && row.length > 1) && value !== incoming.rows[r]?.[c]
    })))
    throw new Error('原选区的可见范围、分类或固定内容存在冲突，试算已保留。请核对后重新插入。')
  return bindTableTrial(table, { coordinates: incoming.coordinates, series }, base.cellIds, incoming.rows)
}

/** Match Excel records by their original labels. On the slide, stable cell IDs
 * survive local sorting and renaming, so the teacher's labels are never lookup keys. */
export function planXlsxTableRefresh(instanceId: string, table: TableData, base: CourseTableSource, incoming: string[][],
  coordinates?: XlsxTableCoordinates) {
  const conflicts = new Set<string>(), edits: ComponentEdit[] = []
  const headers = Number(base.header), first = base.rows[0]
  const start = xlsxDataStart(headers, base.coordinates, coordinates)
  const columns = base.header
    ? matchXlsxTableLabels('表头', first, first, incoming[start - 1], conflicts)
    : matchXlsxCoordinates('列', base.coordinates?.columns, coordinates?.columns, conflicts)
  const category = columns[0]?.source
  if (category === undefined && first.length > 1) throw new Error('无法确定原分类列。' + [...conflicts].join('、'))
  const labels = base.rows.slice(headers).map(row => row[0])
  const rows = first.length > 1
    ? matchXlsxTableLabels('分类', labels, labels, incoming.slice(start).map(row => row[category!]), conflicts)
    : matchXlsxCoordinates('行', base.coordinates?.rows.slice(headers), coordinates?.rows.slice(start), conflicts)
  const cells = new Map(table.rows.flatMap((row, r) => row.cells.map((cell, c) => [cell.id, { cell, r, c }] as const)))
  const updated = base.rows.map(row => [...row])
  rows.forEach((row, index) => {
    if (!row) return
    const r = index + headers
    columns.forEach((column, c) => {
      if (!column || first.length > 1 && c === 0) return
      const text = incoming[row.source + start][column.source], before = base.rows[r][c]
      if (text === before) return
      const target = cells.get(base.cellIds[r][c])
      if (!target) { conflicts.add(`原表第 ${r + 1} 行第 ${c + 1} 列已移除`); return }
      const { cell } = target
      const current = plainDocumentText(tableCellContent(cell))
      if (current !== text) {
        const span = tableCellSpan(table, table.rows[target.r].id, cell.columnId)
        if (current !== before || cell.content || span.rowSpan > 1 || span.columnSpan > 1) {
          conflicts.add(`第 ${target.r + 1} 行第 ${target.c + 1} 列已手改`)
          return
        }
        edits.push({ type: 'data.set', instanceId, path: ['rows', String(target.r), 'cells', String(target.c), 'text'], value: text })
      }
      updated[r][c] = text
    })
  })
  return { edits, rows: updated, conflicts: [...conflicts] }
}
