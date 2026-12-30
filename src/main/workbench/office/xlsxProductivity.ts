import { isDeepStrictEqual } from 'node:util'
import { planXlsxProductivity, type SheetEdit, type XlsxPrimitiveEdit, type XlsxProductivityEdit } from '../../../shared/workbench/xlsxProductivity'
import type { WorkbookStructureEdit } from '../../../shared/workbench/workbookStructure'
import { OfficeDraftMergeConflict } from './officeDraftMergeError'
import { NS, type OfficePackage } from './officePackage'
import { editXlsx, inspectXlsx, recalculateXlsx, sheets } from './xlsxContent'

function isProductivity(edit: SheetEdit): edit is XlsxProductivityEdit {
  return 'type' in edit && (edit.type === 'replaceText' || edit.type === 'crossSummary')
}

// Moving tabs changes search order, not the cells to be written.
const replacementTargets = (edits: XlsxPrimitiveEdit[]) => new Map(
  edits.flatMap(edit => 'cell' in edit ? [[`${edit.sheet}!${edit.cell}`, edit.value] as const] : []),
)

async function plan(pkg: OfficePackage, batch: XlsxPrimitiveEdit[], edit: XlsxProductivityEdit, deletedSheetIds: Set<number>,
  workbookMoves?: WorkbookStructureEdit[]) {
  if (batch.length) editXlsx(pkg, { format: 'xlsx', operation: 'edit', edits: batch }, deletedSheetIds, workbookMoves)
  if (edit.type === 'crossSummary') {
    // Imported formula caches can already be stale before the first edit.
    const source = sheets(pkg).find(sheet => sheet.name === edit.sheet && !sheet.state)
    if (source?.xml.getElementsByTagNameNS(NS.sheet, 'f').length) await recalculateXlsx(pkg)
  }
  return planXlsxProductivity(inspectXlsx(pkg).sheets, edit)
}

/** Expand each command at its position in the batch. During a rebase both packages
 * are scratch copies. Only the existing Office merger publishes changes. */
export async function applyXlsxEdits(pkg: OfficePackage, edits: SheetEdit[], latest?: OfficePackage,
  workbookMoves?: WorkbookStructureEdit[]) {
  let batch: XlsxPrimitiveEdit[] = [], lastCommand = -1
  // Readers see one final snapshot, even when productivity commands split the edits.
  const deletedSheetIds = new Set<number>(), latestDeletedSheetIds = new Set<number>()
  for (const [index, edit] of edits.entries()) {
    if (!isProductivity(edit)) { batch.push(edit); continue }
    const expanded = await plan(pkg, batch, edit, deletedSheetIds, workbookMoves)
    if (latest) {
      const location = edit.type === 'crossSummary' ? `${edit.sheet}!${edit.range}` : edit.sheets === 'all' ? '工作簿' : edit.sheets.join('、')
      let current
      try { current = await plan(latest, batch, edit, latestDeletedSheetIds) }
      catch (reason) { throw new OfficeDraftMergeConflict(location, reason instanceof Error ? reason.message : String(reason)) }
      const same = edit.type === 'crossSummary' ? isDeepStrictEqual(expanded, current)
        : isDeepStrictEqual(replacementTargets(expanded), replacementTargets(current))
      if (!same)
        throw new OfficeDraftMergeConflict(location, edit.type === 'crossSummary' ? '可见数据的汇总结果已变更' : '可见文本的替换目标已变更')
    }
    lastCommand = index
    batch = expanded
  }
  if (!latest && batch.length) editXlsx(pkg, { format: 'xlsx', operation: 'edit', edits: batch }, deletedSheetIds, workbookMoves)
  return lastCommand < 0 ? undefined : edits.slice(0, lastCommand + 1)
}
