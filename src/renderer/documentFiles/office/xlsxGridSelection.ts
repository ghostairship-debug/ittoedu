import { MAX_XLSX_SELECTION_AREAS, parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import { cellName, type CellRange } from './xlsxGridModel'

export interface XlsxGridSelection { areas: readonly string[]; active: number; anchor: string; end: string }
export interface XlsxSelectionChange { selection: XlsxGridSelection; message?: string }
export function xlsxAreaLabel(area: CellRange): string {
  const first = cellName(area.first), last = cellName(area.last)
  return first === last ? first : first + ':' + last
}
export function singleXlsxGridSelection(anchor: string, end = anchor): XlsxGridSelection {
  const first = parseXlsxSelectionRange(anchor).first, last = parseXlsxSelectionRange(end).first
  return { areas: [xlsxAreaLabel(parseXlsxSelectionRange(cellName(first) + ':' + cellName(last)))], active: 0, anchor: cellName(first), end: cellName(last) }
}
const intersects = (a: CellRange, b: CellRange) => a.first.row <= b.last.row && a.last.row >= b.first.row && a.first.column <= b.last.column && a.last.column >= b.first.column

/** Selection is transient UI state. It never supplies a bounding rectangle as a write range. */
export function addXlsxGridSelection(selection: XlsxGridSelection, anchor: string, end = anchor): XlsxSelectionChange {
  const addition = singleXlsxGridSelection(anchor, end), next = parseXlsxSelectionRange(addition.areas[0])
  const overlap = selection.areas.findIndex(area => intersects(parseXlsxSelectionRange(area), next))
  if (anchor === end && overlap >= 0) {
    if (selection.areas.length === 1) return { selection, message: '至少保留一个选区；可普通单击选择其他单元格。' }
    const areas = selection.areas.filter((_, index) => index !== overlap)
    const active = selection.active === overlap ? Math.min(overlap, areas.length - 1) : selection.active - (selection.active > overlap ? 1 : 0)
    const area = parseXlsxSelectionRange(areas[active])
    return { selection: { areas, active, anchor: selection.active === overlap ? cellName(area.first) : selection.anchor, end: selection.active === overlap ? cellName(area.last) : selection.end }, message: '已移除所在区域；保留 ' + areas.length + ' 个选区。' }
  }
  if (overlap >= 0) return { selection, message: '新增区域与已有选区重叠，已保留原选择。请另选不重叠区域，或 Ctrl/Command 单击移除所在区域。' }
  if (selection.areas.length >= MAX_XLSX_SELECTION_AREAS) return { selection, message: '同一工作表最多选择 ' + MAX_XLSX_SELECTION_AREAS + ' 个区域，已保留原选择。' }
  return { selection: { ...addition, areas: [...selection.areas, addition.areas[0]], active: selection.areas.length }, message: '已选择 ' + (selection.areas.length + 1) + ' 个区域；格式修改同时应用，普通单击可恢复单区。' }
}

export function extendXlsxGridSelection(selection: XlsxGridSelection, end: string): XlsxSelectionChange {
  const extended = singleXlsxGridSelection(selection.anchor, end), area = parseXlsxSelectionRange(extended.areas[0])
  if (selection.areas.some((value, index) => index !== selection.active && intersects(parseXlsxSelectionRange(value), area)))
    return { selection, message: '扩展区域会与其他选区重叠，已保留原选择。' }
  return { selection: { ...selection, end: extended.end, areas: selection.areas.map((value, index) => index === selection.active ? extended.areas[0] : value) } }
}

export function xlsxGridSelectionLabel(areas: readonly string[]): string {
  return areas.length === 1 ? areas[0] : areas.length + ' 个区域：' + areas.slice(0, 3).join('；') + (areas.length > 3 ? '…' : '')
}
