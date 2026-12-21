import { applyLinkagePlan, planProgramWorkbook, planWorkbookLink, prepareWorkbook,
  type LinkageProjectSnapshot, type ProgramReadings, type ReviewWorkbookReadings, type WorkbookProgramSelection,
  type WorkbookLinkInput, type WorkbookProjection } from '../../src/core/office/linkage'
import { confirmWorkbookReadings, workbookReadingCandidates } from '../../src/core/office/linkage/workbookRowIdentity'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

/** Small program host for testing the production linkage planner. Test pages
 * use a single frozen sheet and address other sheets through explicit aliases. */
export const program: ProgramReadings = {
  canBind: id => id === 'reader',
  validate: links => {
    const names = links.map(link => link.sheetAlias ?? link.sheet)
    if (new Set(names).size !== names.length) throw new Error('重名表')
  },
  hasSheet: (values, name) => JSON.parse(values).name === name,
  remaining: (snapshot, values) => snapshot && JSON.parse(snapshot).name !== JSON.parse(values).name ? snapshot : undefined,
  freeze: (snapshot, values) => {
    if (snapshot) throw Error('此用例只冻结一张表')
    return values
  },
}
const review: ReviewWorkbookReadings = async (next, readings, previous, id, path, confirmation) => {
  const candidates = workbookReadingCandidates(next.inspection.sheets, readings)
  if (!candidates.size) return
  const old = await previous()
  return confirmWorkbookReadings(old.inspection.sheets, candidates,
    [id, path, old.binding.fileVersion, next.binding.fileVersion], confirmation)
}
export async function linkedWorkbook(bytes: Uint8Array, selection: WorkbookProgramSelection, read: string[], range: string) {
  const path = '统计/报名明细.xlsx', version = resourceContentSha256(bytes)
  const empty: LinkageProjectSnapshot = { assets: {}, bytes: {}, placements: {} }
  const { id: assetId, edits } = await prepareWorkbook(empty, {
    name: '报名明细.xlsx', bytes, workspaceLink: { path, mode: 'live', version },
  }, run)
  const base = applyLinkagePlan(empty, edits).snapshot
  base.placements.grid = { id: 'grid', workbook: { assetId, sheet: selection.sheet, range } }
  base.placements.reader = { id: 'reader', html: '<main>试算</main>' }
  const model = applyLinkagePlan(base, await planProgramWorkbook(base, program, { assetId }, 'reader', selection, read, run)).snapshot
  return { model, assetId, version, path }
}
export const changeLink = async (model: LinkageProjectSnapshot, input: WorkbookLinkInput, host?: WorkbookProjection) =>
  applyLinkagePlan(model, await planWorkbookLink(model, 'grid', input, run, review, host)).snapshot
export const reading = (model: LinkageProjectSnapshot) => model.placements.reader.programs![0]
