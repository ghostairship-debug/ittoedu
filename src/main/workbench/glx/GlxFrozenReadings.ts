import { freezeTrial, nextSnapshot, precomputeWorkbook, retainFrozenReports, type WorkbookAdapter } from '../../../core/delivery/workbook'
import { randomUUID } from 'node:crypto'
import { addReadings } from '../../../core/v2/glxTransfer'
import type { ProjectEditInput } from '../../../core/v2/projectEdit'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { OfficePackage } from '../office/officePackage'
import { projectXlsxCalculation } from '../office/xlsxContent'
import { calculateXlsxHeadless } from '../office/xlsxHeadlessCalculation'

const adapter: WorkbookAdapter = {
  project: bytes => projectXlsxCalculation(new OfficePackage(bytes)), calculate: calculateXlsxHeadless,
}

// Freeze the physical cells of each grant, including a chart hidden by a
// higher-priority copy on this page. Neither script aliases nor chart lookup
// order can identify the value that belongs to the other copy.
async function freezeCells(project: ProjectData, grants: NonNullable<ProjectData['bindings']['publicCells']>) {
  const live = grants.filter(row => !row.frozen)
  if (!live.length) return
  const publicCells = live.map(({ path, sheet, cells }) => ({ path, sheet, cells }))
  const readings = await precomputeWorkbook({ ...project, bindings: { links: [], publicCells } }, adapter)
  const snapshots = new Map([...new Set(live.map(row => row.path))].map(path => [path, nextSnapshot(project.bindings, path)]))
  for (const row of live) {
    const values = readings.get(row.path)?.find(view => view.placement.name === row.sheet)?.placement.cells
    if (!values) throw new Error('无法保留读数 ' + row.path + ' · ' + row.sheet)
    delete row.frozenReports
    if (!row.figureId) row.snapshot = snapshots.get(row.path)
    row.frozen = Object.fromEntries(row.cells.map(cell => [cell, values[cell]]))
  }
}

/** Freeze the currently published scalars and trials together. Keep each web
 * file's own scope and aliases. Unrelated books are never recalculated. */
export async function freezeWorkbookReadings(project: ProjectData, path: string) {
  const publicCells = structuredClone(project.bindings.publicCells ?? [])
  const trials = structuredClone(project.bindings.trials ?? [])
  await freezeCells(project, publicCells.filter(row => row.path === path))
  for (const trial of trials) {
    if (trial.path === path && !trial.frozen) trial.frozen = await freezeTrial(project, path, trial.id, adapter)
  }
  retainFrozenReports({ links: [], publicCells, trials }, path)
  return { publicCells, trials }
}

/** A normal paste preserves placements and gestures from project.edit. Give
 * just the linked originals independent paths and use the cross-project
 * reading rules to transfer live sources or keep a detached snapshot. */
export async function copyWorkbookViews(base: ProjectData, next: ProjectData, operations: ProjectEditInput['operations']) {
  const { publicCells = [], trials = [], links } = base.bindings
  if (!publicCells.length && !trials.length && !links.length) return
  for (const op of operations) {
    if (op.op !== 'block.copy') continue
    const pairs = op.copies.flatMap(({ blockId, newBlockId }) => {
      const origin = base.canvas.blocks.find(b => b.id === blockId)
      const copy = next.canvas.blocks.find(b => b.id === newBlockId)
      return origin && copy ? [{ origin, copy }] : []
    })
    const paths = new Set(pairs.map(({ origin }) => origin.path))
    const views = [...publicCells, ...trials]
    const affected = [...paths].filter(file => typeof base.files[file] === 'string' &&
      (links.some(link => link.to.path === file && /\.xlsx$/i.test(link.from.path)) ||
        /\.html?$/i.test(file) && views.some(row => row.pages ? row.pages.includes(file) : /\bworkbook\b/.test(base.files[file] as string))))
    if (!affected.length) continue
    const html = affected.filter(path => /\.html?$/i.test(path))
    const files = new Set([...affected, ...[...paths].filter(path => /\.xlsx$/i.test(path))])
    const names = new Map<string, string>()
    const rename = (path: string) => {
      if (!names.has(path)) names.set(path, path.replace(/[^/]+$/, name => randomUUID() + '-' + name))
      return names.get(path)!
    }
    for (const { origin, copy } of pairs) {
      if (!files.has(origin.path)) continue
      if (copy.path !== origin.path) {
        // The core already gave this private placement a file. Reuse it
        // and restrict any copied publications to the new web placements.
        names.set(origin.path, copy.path)
        if (next.bindings.publicCells)
          next.bindings.publicCells = next.bindings.publicCells.filter(row => row.path !== copy.path)
      } else {
        copy.path = rename(origin.path)
        next.files[copy.path] ??= structuredClone(base.files[origin.path])
      }
    }
    const fixed = html.length ? await freezeReadings(base, html, files) : undefined
    addReadings(base.bindings, next.bindings, files, html, rename, () => randomUUID(), fixed?.bindings)
  }
}

/** Only the copied web originals receive their old readings. Originals
 * travelling with the selection retain their live links in glxTransfer. */
export async function freezeReadings(source: ProjectData, pages: string[], paths: Set<string>): Promise<ProjectData> {
  function selected<T extends { path: string; pages?: string[] }>(rows: T[] = []) {
    return rows.flatMap(row => {
      if (paths.has(row.path)) return []
      const visible = pages.filter(page => !row.pages || row.pages.includes(page))
      return visible.length ? [{ ...structuredClone(row), pages: visible }] : []
    })
  }
  const publicCells = selected(source.bindings.publicCells)
  const trials = selected(source.bindings.trials)
  const copy = { ...source, bindings: { links: [], publicCells, trials } }
  for (const trial of trials) trial.frozen ??= await freezeTrial(copy, trial.path, trial.id, adapter)
  await freezeCells(copy, publicCells)
  retainFrozenReports(copy.bindings)
  return copy
}
