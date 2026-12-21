import type { OfficeWordSource } from '../../../shared/workbench/officeFields'
import type { WorkbookStructureEdit } from '../../../shared/workbench/workbookStructure'
import type { EmbeddedWorkbookOrigin } from '../../../shared/workbench/workbookStructureSchema'

export type EmbeddedSourceAddress = string | { assetId: string }
export type { EmbeddedWorkbookOrigin }
export interface WorkspaceSourceLink {
  path: string
  mode: 'live' | 'manual' | 'pinned'
  version: string
  commit?: string
  embedded?: EmbeddedWorkbookOrigin
  workbookBase?: { moves: WorkbookStructureEdit[]; localCount: number }
}

export type OfficeCellReference = {
  assetId: string; sheet: string; cell: string
  text?: { prefix: string; suffix: string; lastValue: string }
}
export type OfficeWordReference = { assetId: string; target: OfficeWordSource['target'] }

export interface LinkageOriginalAsset {
  id: string
  path: string
  filename?: string
  byteLength?: number
  mimeType?: string
  kind?: 'image' | 'audio' | 'video' | 'font'
  workbookVersion?: string
  workbookMoves?: WorkbookStructureEdit[]
  officeVersion?: string
  officeCells?: Record<string, OfficeCellReference | OfficeWordReference>
  designVersion?: string
  width?: number
  height?: number
  workspaceLink?: WorkspaceSourceLink
}

export type WorkbookView = { assetId: string; sheet: string; range: string }
export type OfficeViewRange = { format: 'docx'; start?: number; end?: number } | { format: 'pptx'; slidePart: string; linkedDeck?: boolean }
export type OfficeView = OfficeViewRange & { assetId: string }
export type WorkbookProgramSelection =
  | { sheet: string; input: string; range: string }
  | { sheet: string; input?: undefined; range?: undefined }
export type WorkbookProgram = WorkbookProgramSelection & {
  assetId: string; read: string[]; aliases?: Record<string, string>; sheetAlias?: string
  calculatedAt?: Record<string, string>; values: string
}

export type LinkageTextField = { reference: OfficeCellReference; text?: string }
export interface LinkagePlacement {
  id: string
  name?: string
  html?: string
  workbook?: WorkbookView
  officeView?: OfficeView
  designId?: string
  programs?: WorkbookProgram[]
  workbookSnapshot?: string
  fields?: Record<string, LinkageTextField>
}

/** All inputs belong to one immutable authoring revision. Bytes are shared by
 * reference. Renderers and file readers receive no ambient path authority. */
export interface LinkageProjectSnapshot {
  assets: Record<string, LinkageOriginalAsset>
  bytes: Record<string, Uint8Array>
  placements: Record<string, LinkagePlacement>
  filesOf?: (id: string) => readonly { assetId: string }[] | undefined
  textStatus?: (id: string, key: string) => 'locked' | 'detached' | undefined
}

export type OriginalChange =
  | { kind: 'add'; asset: LinkageOriginalAsset; bytes: Uint8Array }
  | { kind: 'replace'; asset: LinkageOriginalAsset; bytes: Uint8Array; expectedAsset: LinkageOriginalAsset
      expectedBytes: Uint8Array; expectedConsumers?: readonly string[] }
export type LinkagePlanOperation = (OriginalChange
  | { kind: 'workbook'; placement: LinkagePlacement; view: WorkbookView; html: string }
  | { kind: 'office'; placement: LinkagePlacement; view: OfficeView; html: string }
  | { kind: 'design'; placement: LinkagePlacement; html: string }
  | { kind: 'program'; placement: LinkagePlacement; programs: WorkbookProgram[]; workbookSnapshot?: string }
  | { kind: 'text'; placement: LinkagePlacement; key: string; field: LinkageTextField }
) & { reads?: readonly { asset: LinkageOriginalAsset; bytes: Uint8Array }[] }

function referencingPlacements(snapshot: LinkageProjectSnapshot, assetId: string): string[] {
  return Object.values(snapshot.placements).filter(p =>
    p.workbook?.assetId === assetId || p.officeView?.assetId === assetId || p.designId === assetId ||
    p.programs?.some(program => program.assetId === assetId) ||
    Object.values(p.fields ?? {}).some(field => field.reference.assetId === assetId) ||
    snapshot.filesOf?.(p.id)?.some(file => file.assetId === assetId)
  ).map(p => p.id).sort()
}

function referencingAssets(snapshot: LinkageProjectSnapshot, assetId: string): string[] {
  return Object.values(snapshot.assets).filter(asset => asset.id !== assetId &&
    Object.values(asset.officeCells ?? {}).some(ref => ref.assetId === assetId)
  ).map(asset => asset.id).sort()
}

function consumers(snapshot: LinkageProjectSnapshot, assetId: string) {
  return [...referencingPlacements(snapshot, assetId).map(id => 'placement:' + id),
    ...referencingAssets(snapshot, assetId).map(id => 'asset:' + id)]
}

export function originalReads(snapshot: LinkageProjectSnapshot, ...ids: string[]) {
  return [...new Set(ids)].map(id => ({ asset: snapshot.assets[id], bytes: snapshot.bytes[id] }))
}

export function replaceOriginal(snapshot: LinkageProjectSnapshot, asset: LinkageOriginalAsset, bytes: Uint8Array,
  reads?: LinkagePlanOperation['reads']): LinkagePlanOperation {
  return { kind: 'replace', asset, bytes, expectedAsset: snapshot.assets[asset.id], expectedBytes: snapshot.bytes[asset.id],
    expectedConsumers: consumers(snapshot, asset.id), reads }
}

export class LinkageConflictError extends Error {}

/** Apply privately, then publish the entire revision. Capturing the previous
 * immutable revision also restores deleted metadata, aliases and rendered
 * views without recalculation or reverse-engineering the original files. */
export function applyLinkagePlan(base: LinkageProjectSnapshot, operations: readonly LinkagePlanOperation[]) {
  // Projections can read originals replaced earlier in this same batch.
  for (const op of operations) {
    for (const { asset, bytes } of op.reads ?? []) {
      if (base.assets[asset.id] !== asset || base.bytes[asset.id] !== bytes)
        throw new LinkageConflictError('来源原件已改变，请重新规划后再应用。')
    }
    if (op.kind === 'replace' && op.expectedConsumers) {
      const current = consumers(base, op.asset.id)
      const expected = new Set(op.expectedConsumers)
      if (current.length !== expected.size || current.some(id => !expected.has(id)))
        throw new LinkageConflictError('引用该原件的内容已变化，请重新规划后再应用。')
    }
  }
  const assets = { ...base.assets }, bytes = { ...base.bytes }, placements = { ...base.placements }
  for (const op of operations) {
    if (op.kind === 'add' || op.kind === 'replace') {
      const { id } = op.asset
      // Relocating or disconnecting a source changes only the metadata.
      if (op.kind === 'add' ? !!assets[id] : assets[id] !== op.expectedAsset || bytes[id] !== op.expectedBytes)
        throw new LinkageConflictError('原件已改变，请重新读取后再修改。')
      assets[id] = op.asset
      bytes[id] = op.bytes
      continue
    }
    // Multiple bindings on one placement compose against the same base.
    const { id } = op.placement
    if (base.placements[id] !== op.placement) throw new LinkageConflictError('原位置已改变。')
    const prior = placements[id]
    switch (op.kind) {
      case 'workbook': placements[id] = { ...prior, workbook: op.view, html: op.html }; break
      case 'office': placements[id] = { ...prior, officeView: op.view, html: op.html }; break
      case 'design': placements[id] = { ...prior, html: op.html }; break
      case 'program':
        placements[id] = { ...prior, programs: op.programs,
          ...('workbookSnapshot' in op && { workbookSnapshot: op.workbookSnapshot }) }
        break
      case 'text': placements[id] = { ...prior, fields: { ...prior.fields, [op.key]: op.field } }; break
    }
  }
  const snapshot = { ...base, assets, bytes, placements }
  return { snapshot, undo(current: LinkageProjectSnapshot) {
    if (current !== snapshot) throw new LinkageConflictError('工程已改变，请先撤销后续修改。')
    return base
  } }
}
