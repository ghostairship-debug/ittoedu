import { parseTableData, tableCellContent, TABLE_TRIAL_STATE, type TableData, type TableTrial } from '../../components/table/data'
import { resolveTableLinkData } from './tableLinks'
import { componentDefinitionBuiltinKey, type CourseProjectV10, type JsonValue } from '../../shared/contracts/component-platform/project'
import { plainDocumentText } from '../../shared/document/content'
import { editTableCellText } from '../../components/table/edit'
import { position } from '../../shared/workbench/xlsxCoordinates'
import type { XlsxTableCoordinates } from '../../shared/workbench/xlsxTableMatch'
import type { XlsxTrialSeries } from '../../shared/workbench/xlsxTrialSeries'

export interface TableTrialSource { series: XlsxTrialSeries; coordinates: XlsxTableCoordinates; readerLabel?: string }

/** Resolve worksheet coordinates once, before insertion. Later table edits use stable cell IDs. */
export function bindTableTrial(table: TableData, { series, coordinates, readerLabel = table.trial?.readerLabel }: TableTrialSource,
  sourceCellIds = table.rows.map(row => row.cells.map(cell => cell.id)), refreshedRows?: string[][]): TableData {
  const { input, minimum, maximum, original } = series
  const cells = series.cells.flatMap(({ cell, values }) => {
    const point = position(cell)
    if (!point) throw new Error('工作簿试算结果的位置无效。')
    const id = sourceCellIds[coordinates.rows.indexOf(point.row)]?.[coordinates.columns.indexOf(point.column)]
    return id ? [{ id, values }] : []
  })
  if (!cells.some(({ values }) => values.some(text => text !== values[0])))
    throw new Error('选区内没有随试算变化的可见结果。')
  const previous = table.trial
  const ids = new Set(cells.map(cell => cell.id))
  if (previous) {
    if (previous.input !== input || previous.cells.length !== cells.length || previous.cells.some(cell => !ids.has(cell.id)))
      throw new Error('试算输入或公式位置变化，原试算已保留。')
  }
  // A finite series is valid for one input only. Other visible cells may
  // participate indirectly (including through names and formulas on other sheets).
  const fixed = sourceCellIds.flatMap((row, r) => row.flatMap((id, c) => ids.has(id) ? [] : [{
    id, text: refreshedRows ? refreshedRows[r][c] : plainDocumentText(tableCellContent(table.rows[r].cells[c])),
  }]))
  const value = previous && previous.value !== previous.original ? previous.value : original
  return projectValues(table, { input, minimum, maximum, original, value, cells, ...(fixed.length && { fixed }), ...(readerLabel && { readerLabel }) })
}

/** A transient projection of the current presentation. It never enters the author transaction. */
export function projectReaderTrials(source: CourseProjectV10, state: ReadonlyMap<string, JsonValue>) {
  let project = source
  const changed = new Set<string>()
  for (const [key, value] of state) {
    if (!key.startsWith(TABLE_TRIAL_STATE) || typeof value !== 'number' || !Number.isSafeInteger(value)) continue
    const id = key.slice(TABLE_TRIAL_STATE.length), table = source.instances[id]
    if (!table || componentDefinitionBuiltinKey(source.definitions[table.definitionId]) !== 'guoling.table') continue
    const data = parseTableData(table.data), trial = data.trial
    if (!trial?.readerLabel || value < trial.minimum || value > trial.maximum || value === trial.value) continue
    const updated = { ...table, data: setTableTrial(data, value) as unknown as JsonValue }
    if (project === source) project = { ...source, instances: { ...source.instances } }
    project.instances[id] = updated
    changed.add(id)
    for (const target of Object.values(source.instances)) if (target.tableLink?.tableId === id) {
      project.instances[target.id] = { ...target, data: resolveTableLinkData(target, updated) }
      changed.add(target.id)
    }
  }
  return { project, changed }
}

/** Authored changes use the same data transaction as the native table, chart and readout. */
export function setTableTrial(table: TableData, value: number | null): TableData {
  const { trial, ...plain } = table
  if (!trial) throw new Error('此表格已解除试算。')
  if (value === null) return plain
  return projectValues(table, { ...trial, value })
}

function projectValues(table: TableData, trial: TableTrial): TableData {
  if (!Number.isSafeInteger(trial.value) || trial.value < trial.minimum || trial.value > trial.maximum)
    throw new Error(`请输入 ${trial.minimum} 到 ${trial.maximum} 之间的整数。`)
  const values = new Map(trial.cells.map(cell => [cell.id, cell.values[trial.value - trial.minimum]]))
  for (const cell of trial.fixed ?? []) values.set(cell.id, cell.text)
  const rows = table.rows.map(row => ({ ...row, cells: row.cells.map(cell => {
    const text = values.get(cell.id)
    if (text === undefined) return cell
    if (!cell.content) return { ...cell, text }
    const [run] = cell.content.inlines
    const content = cell.content.inlines.length === 1 && run.type === 'text'
      ? { ...cell.content, inlines: [{ ...run, text }] }
      : editTableCellText(cell.content, text)
    return { ...cell, content }
  }) }))
  return parseTableData({ ...table, trial, rows })
}
