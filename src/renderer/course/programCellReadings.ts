import { programWorkbooks, type ComponentInstance, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { displayCell } from '../../shared/workbench/officeCellValue'
import { columnName, parsedMergedRanges, position, rangeContains } from '../../shared/workbench/xlsxCoordinates'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import type { ProgramCell } from '../../shared/html/programDataRows'
import { splitWorkbookAddress, workbookAddress, workbookReadings } from '../../shared/workbench/workbookRuntime'

export type ProgramReading = {
  reading: ProgramCell
  address: string
  assetId?: string
  current?: ProgramCell
  value: number | boolean | string
}

/** Display the current grid address but read by the same original address the
 * player uses after a move or a worksheet rename. Never consult unopened cells. */
export function programCellReadings(project: CourseProjectV10, instance: ComponentInstance): ProgramReading[] {
  const data = workbookReadings(instance.authoring)
  if (!data) return []
  type Sheet = { name: string; originalName?: string; cells: Record<string, unknown> }
  const first: Sheet & { additional?: Sheet[]; error?: string } = JSON.parse(data)
  if (first.error) return []
  const locations = new Map<string, { assetId: string; address: string; current: ProgramCell }>()
  const links = programWorkbooks(instance.authoring)
  for (const link of links) {
    const prefix = links.length > 1 ? (project.assets[link.assetId]?.filename || '工作簿') + ' · ' : ''
    for (const ref of [...link.read, ...(link.input ? [link.input] : [])]) {
      const current = splitWorkbookAddress(ref, link.sheet)
      const original = splitWorkbookAddress(link.aliases?.[ref] ?? ref, link.sheetAlias ?? link.sheet)
      locations.set(workbookAddress(original.sheet, original.cell), {
        assetId: link.assetId, current, address: prefix + workbookAddress(current.sheet, current.cell),
      })
    }
  }
  const result: ProgramReading[] = []
  for (const sheet of [first, ...first.additional ?? []]) {
    const name = sheet.originalName ?? sheet.name
    for (const [cell, value] of Object.entries(sheet.cells)) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue
      const key = workbookAddress(name, cell)
      result.push({ reading: { sheet: name, cell }, value, ...locations.get(key) ?? { address: '快照 · ' + key } })
    }
  }
  return result
}

export function selectedProgramCell(cells: ProgramReading[], ref?: ProgramCell) {
  return ref && cells.find(({ reading }) => reading.sheet === ref.sheet && reading.cell === ref.cell)
}

/** Only expose readings with a current, editable address. The same program
 * can also carry detached snapshots, which must not open an unrelated book. */
export function linkedWorkbookCells(project: CourseProjectV10, instance: ComponentInstance) {
  return programCellReadings(project, instance).flatMap(({ address, assetId, current, value, reading }) =>
    assetId && current ? [{ assetId, current, address, value, reading, version: project.assets[assetId]?.workbookVersion }] : [])
}

/** A matching number suggests where to look, never where to write. */
export function matchingWorkbookCells(project: CourseProjectV10, instance: ComponentInstance, caption: string) {
  const numbers = new Set(caption.match(/[+-]?\d+(?:\.\d+)?/g)?.map(Number))
  return linkedWorkbookCells(project, instance).filter(({ value }) =>
    typeof value === 'number' ? numbers.has(value) : String(value) === caption.trim())
}

/** Only the local inspector sees this context. A column or row can be identified
 * by its first visible text at the edge without assuming that text is a header. */
export function workbookCellContext(sheets: readonly Worksheet[]) {
  const labels = new Map<string, string>()
  for (const sheet of sheets) {
    if (sheet.state) continue
    const merged = parsedMergedRanges(sheet.mergedRanges)
    for (const entry of sheet.cells) {
      if (typeof entry.value !== 'string') continue
      const point = position(entry.cell)
      if (!point || point.column !== 1 && point.row !== 1 || merged.some(area => rangeContains(area, point))) continue
      const text = displayCell(sheet, entry)?.trim()
      if (text && !/[\r\n\t]/.test(text)) labels.set(workbookAddress(sheet.name, entry.cell), entry.cell + ' ' + text)
    }
  }
  return ({ sheet, cell }: ProgramCell) => {
    const point = position(cell)
    if (!point) return ''
    return ['A' + point.row, columnName(point.column) + '1'].filter(ref => ref !== cell)
      .map(ref => labels.get(workbookAddress(sheet, ref))).filter(Boolean).join(' · ')
  }
}
