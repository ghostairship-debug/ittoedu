import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import type { WorksheetShift } from '../../../shared/workbench/officeFiles'
import { cellName, position, type CellPosition } from '../../../shared/workbench/xlsxCoordinates'
import { shiftA1Range, shiftAxisInterval } from '../../../shared/workbench/xlsxReferenceSyntax'
import { xlsxTrialInputs } from '../../../shared/workbench/xlsxTrialSeries'
import { xlsxTrialDecision } from '../../../shared/workbench/xlsxTrialDecision'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import type { LessonFileTab } from '../../lessonWorkspace/controller/useDocumentTabsController'
import { focusPathKey, officeFocus } from '../../workbench/officeFocus'

const tabsContext = createContext<readonly LessonFileTab[]>([])
export const XlsxChartSourceTabs = tabsContext.Provider

class MissingWorksheet extends Error {}

interface Selection {
  path: string
  sheet: string
  part?: string
  sheetId?: string
  original?: string
  addedBy?: string
  sheetHistoryBreak?: string
  shifts?: WorksheetShift[]
  externalBase?: string
  extent?: CellPosition
  range: string
}

function sheetExtent(sheet: Worksheet): CellPosition {
  const end = { row: 0, column: 0 }
  for (const cell of sheet.cells) {
    if (cell.value === null && cell.formula === undefined) continue
    const point = position(cell.cell)
    if (point) {
      end.row = Math.max(end.row, point.row)
      end.column = Math.max(end.column, point.column)
    }
  }
  return end
}

function worksheetSource(tab: LessonFileTab, name: string) {
  const origin = tab.officeSnapshot?.history.sheetOrigins?.find(item => item.name === name)
  return { original: origin?.original ?? name, addedBy: origin?.addedBy, sheetHistoryBreak: tab.officeSnapshot?.history.sheetHistoryBreak,
    shifts: origin?.shifts ?? [] }
}

// The local selection may have been made on an undo branch. First walk
// back to the common edit, then follow the current worksheet's branch.
function selectionShifts(before: WorksheetShift[], after: WorksheetShift[]) {
  let common = 0
  while (common < before.length && before[common].id === after[common]?.id) common++
  return [...before.slice(common).reverse().map(change => ({ ...change, deleting: !change.deleting })), ...after.slice(common)]
}

function currentPosition(index: number, axis: WorksheetShift['axis'], shifts: WorksheetShift[]) {
  for (const change of shifts) {
    if (change.axis !== axis) continue
    const next = shiftAxisInterval(index, index, change)
    if (!next) return
    index = next[0]
  }
  return index
}

function unavailable(tab: LessonFileTab) {
  if (tab.officeInputDirty) return '请在 Excel 中按 Enter 确认当前输入，再读取选区。'
  if (tab.officePending || tab.officeSaveAsPending) return '工作簿正在更新，请稍后再试。'
  if (tab.officeStale || !tab.officeSnapshot) return '请先在 Excel 中重新载入工作簿。'
}

function readRows(sheet: Worksheet, range: string, shifts: WorksheetShift[]) {
  const { first, last } = parseXlsxSelectionRange(range)
  const hidden = new Set(sheet.hiddenRows)
  // Read moved cells at their current positions. Matchers compare in the
  // original selection's coordinates, including gaps from hidden/deleted cells.
  const columns: number[] = [], columnNumbers: number[] = []
  for (let col = first.column; col <= last.column; col++) {
    const current = currentPosition(col, 'column', shifts)
    if (current === undefined || sheet.hiddenColumns?.some(area => current >= area.min && current <= area.max)) continue
    columns.push(current)
    columnNumbers.push(col)
  }
  if (!columns.length) throw new Error('Excel 选区中没有可见的单元格。')
  const cells = new Map(sheet.cells.map(cell => [cell.cell, cell]))
  const rows: string[][] = [], rowNumbers: number[] = []
  for (let original = first.row; original <= last.row; original++) {
    const row = currentPosition(original, 'row', shifts)
    if (row === undefined || hidden.has(row)) continue
    if ((rows.length + 1) * columns.length > 20000) throw new Error('一次最多读取 20,000 个单元格，请缩小 Excel 选区。')
    rowNumbers.push(original)
    rows.push(columns.map(column => {
      const ref = cellName({ row, column }), cell = cells.get(ref)
      if (cell?.formula !== undefined && cell.value === null && cell.display === undefined)
        throw new Error(`${sheet.name}!${ref} 的公式还没有计算结果，请在 Excel 中完成计算后再读取。`)
      return cell?.display ?? String(cell?.value ?? '')
    }))
  }
  if (!rows.length) throw new Error('Excel 选区中没有可见的单元格。')
  return { rows, coordinates: { rows: rowNumbers, columns: columnNumbers } }
}

/** Workbook tabs are replaced on reopen and reused by Save As. Only the local
 * selection ID carries the address. Consumers receive visible values and a label. */
export function useXlsxChartSources() {
  const tabs = useContext(tabsContext)
  const version = useSyncExternalStore(officeFocus.subscribe, officeFocus.readVersion)
  return useMemo(() => {
    const files = officeFocus.capture()
    const sources = tabs.flatMap(tab => {
      if (tab.kind !== 'spreadsheet') return []
      const path = focusPathKey(tab.path)
      const file = files.find(file => focusPathKey(file.path) === path)
      const focus = file?.focus
      if (!file || !focus?.sheet || !focus.range?.includes(':') || focus.ranges?.length) return []
      const inspection = tab.officeSnapshot?.inspection
      const sheet = inspection?.format === 'xlsx' && inspection.sheets.find(item => item.name === focus.sheet)
      if (sheet && focus.part && sheet.part !== focus.part) return []
      const id = JSON.stringify({ path, sheet: focus.sheet, part: focus.part, range: focus.range,
        sheetId: sheet ? sheet.sheetId : undefined, ...worksheetSource(tab, focus.sheet),
        externalBase: tab.officeSnapshot?.history.sheetExternalBase, extent: sheet ? sheetExtent(sheet) : undefined } satisfies Selection)
      return [{ id, label: `${tab.name} · ${focus.sheet}!${focus.range}`, active: file.active, disabledReason: unavailable(tab) }]
    })
    function resolve(id: string) {
      let selection: Selection
      try { selection = JSON.parse(id) }
      catch { throw new MissingWorksheet('原选区地址不可用，请重新选择 Excel 数据。') }
      const tab = tabs.find(item => item.kind === 'spreadsheet' && focusPathKey(item.path) === selection?.path)
      if (!tab) throw new MissingWorksheet('原工作簿已关闭，请重新打开原工作簿后刷新。')
      const reason = unavailable(tab)
      if (reason) throw new Error(reason)
      const inspection = tab.officeSnapshot?.inspection
      const sheets = inspection?.format === 'xlsx' ? inspection.sheets : []
      const matches = sheets.filter(item => {
        if (selection.sheetId && item.sheetId !== selection.sheetId) return false
        const source = worksheetSource(tab, item.name)
        return source.original === (selection.original ?? selection.sheet) && source.addedBy === selection.addedBy
          && source.sheetHistoryBreak === selection.sheetHistoryBreak
      })
      const sheet = matches.length === 1 ? matches[0] : undefined
      // Old local links have only a name and a part. Never infer a rename
      // from the part alone, or follow an externally reassigned address.
      if (sheet && selection.part && sheet.part !== selection.part)
        throw new MissingWorksheet('原工作表名称和文件记录指向了两张表。已保留当前内容，请重新选择 Excel 数据。')
      if (!sheet) throw new MissingWorksheet('无法确认原工作表。已保留当前内容，请重新选择 Excel 数据。')
      if (sheet.state) throw new Error('原工作表已隐藏，请先在 Excel 中取消隐藏。')
      const current = worksheetSource(tab, sheet.name).shifts
      const { last } = parseXlsxSelectionRange(selection.range)
      const history = tab.officeSnapshot!.history
      const recorded = history.sheetShifts?.filter(change =>
        [sheet.name, selection.sheet, selection.original].includes(change.sheet))
      if (selection.shifts?.length && !current.length && !recorded?.length)
        throw new MissingWorksheet('无法确认原选区的行列变更。已保留当前内容，请重新选择 Excel 数据。')
      if (!selection.shifts && (current.some(change => change.index <= last[change.axis])
        || recorded?.some(change => change.index <= last[change.type.endsWith('Rows') ? 'row' : 'column'])))
        throw new MissingWorksheet('旧选区缺少行列变更记录。已保留当前内容，请重新选择 Excel 数据。')
      const shifts = selectionShifts(selection.shifts ?? [], current)
      if (selection.externalBase !== history.sheetExternalBase && selection.extent) {
        const actual = sheetExtent(sheet)
        if (currentPosition(selection.extent.row, 'row', shifts) !== actual.row ||
            currentPosition(selection.extent.column, 'column', shifts) !== actual.column)
          throw new MissingWorksheet('外部编辑后工作表范围已变化。已保留当前内容，请重新选择 Excel 数据。')
      }
      let range = selection.range
      for (const change of shifts) {
        range = shiftA1Range(range, { ...change, sheet: sheet.name })
        if (range === '#REF!') throw new MissingWorksheet('原选区已删除。已保留当前内容，请重新选择 Excel 数据。')
      }
      return { tab, sheet, selection, shifts, range }
    }
    function replacements(id: string) {
      if (!sources.length) return []
      try { resolve(id) }
      catch (error) {
        if (error instanceof MissingWorksheet) return sources.filter(item => item.id !== id && !item.disabledReason)
      }
      return []
    }
    function read(id: string) {
      const { tab, sheet, selection, shifts, range } = resolve(id)
      const visible = readRows(sheet, selection.range, shifts)
      return { ...visible, label: `${tab.name} · ${sheet.name}!${range}` }
    }
    function trials(id: string) {
      const { tab, sheet, selection, shifts } = resolve(id)
      const binding = tab.officeSnapshot!.binding
      // Trial series address actual input/output cells. Retain the existing
      // calculation when an edit would substitute a different address.
      const { last } = parseXlsxSelectionRange(selection.range)
      if (shifts.some(change => change.index <= last[change.axis])) return []
      return xlsxTrialInputs(sheet).filter(choice => {
        const input = position(choice.input)!
        return currentPosition(input.row, 'row', shifts) === input.row && currentPosition(input.column, 'column', shifts) === input.column
      }).map(choice => ({
        ...choice,
        preview() {
          return xlsxTrialDecision(sheet, parseXlsxSelectionRange(selection.range), choice)?.facts
        },
        async calculate() {
          const calculate = window.desktopAPI?.xlsxTrialSeries
          if (!calculate) throw new Error('当前环境无法试算，请打开桌面工作台。')
          return calculate({ binding, range: selection.range, sheet: sheet.name, input: choice.input })
        },
      }))
    }
    return { sources, read, trials, replacements }
  }, [tabs, version])
}
