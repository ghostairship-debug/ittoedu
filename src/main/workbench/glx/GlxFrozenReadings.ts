import { freezeTrial, precomputeWorkbook, type WorkbookAdapter } from '../../../core/delivery/workbook'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { OfficePackage } from '../office/officePackage'
import { projectXlsxCalculation } from '../office/xlsxContent'
import { calculateXlsxHeadless } from '../office/xlsxHeadlessCalculation'

const adapter: WorkbookAdapter = {
  project: bytes => projectXlsxCalculation(new OfficePackage(bytes)), calculate: calculateXlsxHeadless,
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
