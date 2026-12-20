import { programWorkbooks, type ComponentInstance, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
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

/** A rendered value can occur in several sheets. These are navigation hints,
 * never bindings. Snapshots have no editable original. */
export function matchingWorkbookCells(project: CourseProjectV10, instance: ComponentInstance, caption: string) {
  const numbers = new Set(caption.match(/[+-]?\d+(?:\.\d+)?/g)?.map(Number))
  return programCellReadings(project, instance).flatMap(({ address, assetId, current, value }) =>
    assetId && current && (typeof value === 'number' ? numbers.has(value) : String(value) === caption.trim())
      ? [{ assetId, current, address, value }] : [])
}
