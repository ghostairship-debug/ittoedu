import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import { cellName } from '../../../shared/workbench/xlsxCoordinates'
import { xlsxTrialInputs } from '../../../shared/workbench/xlsxTrialSeries'
import { xlsxTrialDecision } from '../../../shared/workbench/xlsxTrialDecision'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import type { LessonFileTab } from '../../lessonWorkspace/controller/useDocumentTabsController'
import { focusPathKey, officeFocus } from '../../workbench/officeFocus'

const tabsContext = createContext<readonly LessonFileTab[]>([])
export const XlsxChartSourceTabs = tabsContext.Provider

interface Selection {
  path: string
  sheet: string
  part?: string
  range: string
}

function unavailable(tab: LessonFileTab) {
  if (tab.officeInputDirty) return '请在 Excel 中按 Enter 确认当前输入，再读取选区。'
  if (tab.officePending || tab.officeSaveAsPending) return '工作簿正在更新，请稍后再试。'
  if (tab.officeStale || !tab.officeSnapshot) return '请先在 Excel 中重新载入工作簿。'
}

function readRows(sheet: Worksheet, range: string) {
  const { first, last } = parseXlsxSelectionRange(range)
  const hidden = new Set(sheet.hiddenRows)
  const columns: number[] = []
  for (let col = first.column; col <= last.column; col++) {
    if (!sheet.hiddenColumns?.some(area => col >= area.min && col <= area.max)) columns.push(col)
  }
  if (!columns.length) throw new Error('Excel 选区中没有可见的单元格。')
  const cells = new Map(sheet.cells.map(cell => [cell.cell, cell]))
  const rows: string[][] = [], rowNumbers: number[] = []
  for (let row = first.row; row <= last.row; row++) {
    if (hidden.has(row)) continue
    if ((rows.length + 1) * columns.length > 20000) throw new Error('一次最多读取 20,000 个单元格，请缩小 Excel 选区。')
    rowNumbers.push(row)
    rows.push(columns.map(column => {
      const ref = cellName({ row, column }), cell = cells.get(ref)
      if (cell?.formula !== undefined && cell.value === null && cell.display === undefined)
        throw new Error(`${sheet.name}!${ref} 的公式还没有计算结果，请在 Excel 中完成计算后再读取。`)
      return cell?.display ?? String(cell?.value ?? '')
    }))
  }
  if (!rows.length) throw new Error('Excel 选区中没有可见的单元格。')
  return { rows, coordinates: { rows: rowNumbers, columns } }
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
      const id = JSON.stringify({ path, sheet: focus.sheet, part: focus.part, range: focus.range } satisfies Selection)
      return [{ id, label: `${tab.name} · ${focus.sheet}!${focus.range}`, active: file.active, disabledReason: unavailable(tab) }]
    })
    function resolve(id: string) {
      let selection: Selection
      try { selection = JSON.parse(id) }
      catch { throw new Error('原选区地址不可用，请重新选择 Excel 数据。') }
      const tab = tabs.find(item => item.kind === 'spreadsheet' && focusPathKey(item.path) === selection?.path)
      if (!tab) throw new Error('原工作簿已关闭，请重新打开原工作簿后刷新。')
      const reason = unavailable(tab)
      if (reason) throw new Error(reason)
      const inspection = tab.officeSnapshot?.inspection
      const sheets = inspection?.format === 'xlsx' ? inspection.sheets : []
      const named = sheets.find(item => item.name === selection.sheet)
      const sheet = selection.part ? sheets.find(item => item.part === selection.part) : named
      // External spreadsheet editors may reassign sheet1.xml when reordering tabs.
      if (named && sheet && named !== sheet)
        throw new Error('原工作表名称和文件记录指向了两张表。已保留当前内容，请重新选择 Excel 数据。')
      if (!sheet) throw new Error('原工作表已不存在，请重新选择 Excel 数据。')
      if (sheet.state) throw new Error('原工作表已隐藏，请先在 Excel 中取消隐藏。')
      return { tab, sheet, selection }
    }
    function read(id: string) {
      const { tab, sheet, selection } = resolve(id)
      const visible = readRows(sheet, selection.range)
      return { ...visible, label: `${tab.name} · ${sheet.name}!${selection.range}` }
    }
    function trials(id: string) {
      const { tab, sheet, selection } = resolve(id)
      const binding = tab.officeSnapshot!.binding
      return xlsxTrialInputs(sheet).map(choice => ({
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
    return { sources, read, trials }
  }, [tabs, version])
}
