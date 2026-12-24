import { freezeTrial, precomputeWorkbook, type WorkbookAdapter } from '../../../core/delivery/workbook'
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

/** Freeze the currently published scalars and trials together. Keep each web
 * file's own scope and aliases. Unrelated books are never recalculated. */
export async function freezeWorkbookReadings(project: ProjectData, path: string) {
  const publicCells = structuredClone(project.bindings.publicCells ?? [])
  const trials = structuredClone(project.bindings.trials ?? [])
  const live = publicCells.filter(row => row.path === path && !row.frozen)
  if (live.length) {
    // Calculate by physical address. Script aliases in disjoint page scopes
    // can legitimately reuse the same key for different addresses.
    const readings = await precomputeWorkbook({ ...project, bindings: { links: [],
      publicCells: live.map(({ path, sheet, cells }) => ({ path, sheet, cells })) } }, adapter)
    for (const row of live) {
      const values = readings.get(path)?.find(view => view.placement.name === row.sheet)?.placement.cells
      if (!values) throw new Error('无法保留读数 ' + path + ' · ' + row.sheet)
      row.frozen = Object.fromEntries(row.cells.map(cell => [cell, values[cell]]))
    }
  }
  for (const trial of trials) {
    if (trial.path === path && !trial.frozen) trial.frozen = await freezeTrial(project, path, trial.id, adapter)
  }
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
    const inserted: ProjectData['bindings'] = { links: [] }
    addReadings(base.bindings, inserted, files, html, rename, () => randomUUID(), fixed?.bindings)
    next.bindings.links.push(...inserted.links)
    if (inserted.workbookMoves) (next.bindings.workbookMoves ??= []).push(...inserted.workbookMoves)
    // Scoped copies retain the same sheet(name, occurrence) order even when
    // a project also has a global publication of the source worksheet.
    if (inserted.publicCells) (next.bindings.publicCells ??= []).unshift(...inserted.publicCells)
    if (inserted.trials) (next.bindings.trials ??= []).unshift(...inserted.trials)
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
  if (publicCells.some(row => !row.frozen)) {
    // Evaluate real formulas rather than reading cached OOXML results. Take
    // physical addresses here: script aliases are applied on publication.
    const sheets = await precomputeWorkbook({ ...copy, bindings: { links: [], publicCells } }, adapter)
    for (const row of publicCells) {
      if (row.frozen) continue
      const values = sheets.pages?.get(row.pages[0])?.get(row.path)
        ?.find(view => view.placement.name === row.sheet)?.placement.cells
      if (!values) throw new Error('无法保留读数 ' + row.path + ' · ' + row.sheet)
      row.frozen = Object.fromEntries(row.cells.map(cell => [cell, values[cell]]))
    }
  }
  for (const trial of trials) trial.frozen ??= await freezeTrial(copy, trial.path, trial.id, adapter)
  return copy
}
