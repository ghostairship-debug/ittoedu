import { fileEntryKey as key } from '../fileEntry'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import type { OfficeCardTarget } from '../../../shared/workbench/fileContext'
import type { RowPermutation, WorkbookStructureEdit } from '../../../shared/workbench/workbookStructure'
import { position } from '../../../shared/workbench/xlsxCoordinates'
import { xlsxSelectionRectangles } from '../../../shared/workbench/xlsxSelection'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import type { OfficeFieldEdit } from '../../../shared/workbench/officeFields'
import type { ArtifactHistoryChange, ArtifactHistorySnapshot } from '../FileArtifactHistory'

export type OfficeDraftChange = ArtifactHistoryChange & {
  liveRefresh?: Extract<OfficeFieldEdit, { type: 'refresh' }>
  partialSorts?: RowPermutation[]
}

/** Only unsaved edits belonging to one undo group are combined here. A
 * structural step next to an unknown edit cannot safely move a reference. */
export function appendWorkbookEdits(previous: OfficeDraftChange['workbookEdits'], next: OfficeDraftChange['workbookEdits']) {
  if (previous === null || next === null) return null
  if (previous && next) return [...previous, ...next]
  return previous?.length || next?.length ? null : undefined
}

export interface OfficeDraft {
  sessionId: string
  base: FileArtifactBinding
  baseVersion: string
  binding: FileArtifactBinding
  bytes?: Uint8Array
  original?: Uint8Array
  dirty: boolean
  saving: boolean
  saveOutcomeUnknown?: boolean
  recoveryBinding?: FileArtifactBinding
  recoveryVersion?: string
  offset: number
  branchOffset: number
  history: Map<number, ArtifactHistorySnapshot>
  observations: Map<string, WeakRef<Uint8Array>>
  past: OfficeDraftChange[]
  future: OfficeDraftChange[]
}

function compatibleWorkbookHistory(draft: OfficeDraft, original: Uint8Array, accepts: (change: OfficeDraftChange) => boolean) {
  let cursor = draft.bytes
  for (let i = draft.past.length - 1; cursor !== original && i >= 0; --i) {
    const step = draft.past[i]
    if (step.after !== cursor || !accepts(step)) return false
    cursor = step.before
  }
  return cursor === original
}

/** A three-way XML merge can coalesce an insertion made by both sides.
 * A continuous run of ordinary edits leaves the proposed shift unambiguous. */
export function mergedWorkbookEdits(draft: OfficeDraft, original: Uint8Array, edits: OfficeDraftChange['workbookEdits']) {
  if (!edits?.length) return edits
  return compatibleWorkbookHistory(draft, original, step => step.workbookEdits?.length === 0) ? edits : null
}

/** Equal values do not prove that the same records still occupy the selected cells. */
export function retainsWorkbookSelection(draft: OfficeDraft, original: Uint8Array,
  selection: Extract<OfficeCardTarget['selection'], { format: 'xlsx' }>) {
  const areas = xlsxSelectionRectangles(selection)
  const unrelated = (move: WorkbookStructureEdit) => !areas.some(({ first, last }) => {
    if (move.type === 'rangeMove') {
      const overlaps = (at: typeof first) => first.row < at.row + move.rows && last.row >= at.row
        && first.column < at.column + move.columns && last.column >= at.column
      return move.sheet === selection.sheet && overlaps(move.from) || move.targetSheet === selection.sheet && overlaps(move.to)
    }
    if (move.type === 'sheetAdd' || move.sheet !== selection.sheet) return false
    if (move.type === 'rowPermutation') {
      if ('columns' in move && (last.column < move.columns[0] || first.column > move.columns[1])) return false
      return move.rows.some(([from]) => first.row <= from && from <= last.row)
    }
    if (move.type === 'columnPermutation') return move.columns.some(([from]) => {
      const column = position(from + '1')!.column
      return first.column <= column && column <= last.column
    })
    if ('index' in move) return move.index <= (move.type.endsWith('Rows') ? last.row : last.column)
    return true // the selected sheet was deleted or renamed
  })
  return compatibleWorkbookHistory(draft, original, ({ workbookEdits, partialSorts }) =>
    !!workbookEdits?.every(unrelated) && (!partialSorts || partialSorts.every(unrelated)))
}

const same = (a: FileArtifactBinding, b: FileArtifactBinding) =>
  key(a.path) === key(b.path) && a.fileVersion === b.fileVersion && a.bindingVersion === b.bindingVersion
const owners = new WeakMap<object, Map<string, OfficeDraft>>()
type DraftOwner = object & { nextOfficeDraftVersion?(): number }
const observedKey = (binding: FileArtifactBinding) => `${binding.fileVersion}:${binding.bindingVersion}`
const cleanup = new FinalizationRegistry<{ observations: OfficeDraft['observations']; key: string; reference: WeakRef<Uint8Array> }>(
  ({ observations, key, reference }) => { if (observations.get(key) === reference) observations.delete(key) },
)

export function officeDraftSession(fileVersion: string | undefined): string | undefined {
  const parts = fileVersion?.split(':')
  return parts?.length === 3 && parts[0] === 'office-draft' ? parts[1] : undefined
}

function draftBinding(owner: DraftOwner, base: FileArtifactBinding, sessionId: string, previous = base.bindingVersion): FileArtifactBinding {
  return { ...base, fileVersion: `office-draft:${sessionId}:${randomUUID()}`,
    bindingVersion: owner.nextOfficeDraftVersion?.() ?? Math.max(previous, base.bindingVersion) + 1 }
}

export function officeDrafts(owner: object) {
  let drafts = owners.get(owner)
  if (!drafts) { drafts = new Map(); owners.set(owner, drafts) }
  return drafts
}

export function findOfficeDraft(owner: object, filename: string) {
  return officeDrafts(owner).get(key(filename))
}

export function openOfficeDraft(owner: DraftOwner, base: FileArtifactBinding) {
  const existing = findOfficeDraft(owner, base.path)
  if (existing) {
    if (existing.dirty || existing.saving || same(existing.base, base)) return existing
  }
  const sessionId = randomUUID(), binding = draftBinding(owner, base, sessionId)
  const draft: OfficeDraft = { sessionId, base, baseVersion: base.fileVersion, binding, dirty: false, saving: false,
    offset: 0, branchOffset: 0, history: new Map(), observations: new Map(), past: [], future: [] }
  officeDrafts(owner).set(key(base.path), draft)
  return draft
}

export function assertOfficeDraft(owner: object, draft: OfficeDraft, binding: FileArtifactBinding) {
  if (findOfficeDraft(owner, binding.path) !== draft || !same(draft.binding, binding) || draft.saving)
    throw new OfficeDraftUpdatedError()
}

export class OfficeDraftUpdatedError extends Error {
  constructor() { super('Office 草稿已更新，请重新读取后修改。') }
}

export function assertOfficeDraftSession(owner: object, draft: OfficeDraft, binding: FileArtifactBinding) {
  if (findOfficeDraft(owner, binding.path) !== draft || officeDraftSession(binding.fileVersion) !== draft.sessionId)
    throw new Error('Office 草稿会话已改变，请重新打开或读取后修改。')
  if (draft.saving) throw new Error('Office 草稿正在保存，请等待保存结束后继续。')
}

export function readOfficeDraftObservation(draft: OfficeDraft, binding: FileArtifactBinding): Uint8Array | undefined {
  return same(draft.binding, binding) ? draft.bytes : draft.observations.get(observedKey(binding))?.deref()
}

export function advanceOfficeDraft(owner: DraftOwner, draft: OfficeDraft, bytes: Uint8Array,
  dirty = !draft.original || !Buffer.from(draft.original).equals(bytes)) {
  if (draft.bytes) {
    const key = observedKey(draft.binding), reference = new WeakRef(draft.bytes)
    draft.observations.set(key, reference)
    cleanup.register(draft.bytes, { observations: draft.observations, key, reference })
  }
  draft.binding = draftBinding(owner, draft.base, draft.sessionId, draft.binding.bindingVersion)
  draft.bytes = bytes
  // Undoing to the original opened version is clean only while it is still the disk base.
  draft.dirty = draft.base.fileVersion !== draft.baseVersion || dirty
}

export function closeOfficeDraft(owner: object, filename: string) {
  const draft = findOfficeDraft(owner, filename)
  if (draft?.saving) throw new Error('Office 文件仍在保存，请等待完成。')
  officeDrafts(owner).delete(key(filename))
}

export function relocateOfficeDraft(owner: object, previous: FileArtifactBinding, base: FileArtifactBinding) {
  const draft = findOfficeDraft(owner, previous.path)
  if (!draft) return
  officeDrafts(owner).delete(key(previous.path))
  const before = draft.binding
  draft.base = base
  draft.binding = { ...base, fileVersion: before.fileVersion, bindingVersion: Math.max(base.bindingVersion, before.bindingVersion + 1) }
  if (draft.recoveryBinding && key(draft.recoveryBinding.path) === key(previous.path))
    draft.recoveryBinding = { ...base }
  officeDrafts(owner).set(key(base.path), draft)
  return { before, binding: draft.binding }
}
