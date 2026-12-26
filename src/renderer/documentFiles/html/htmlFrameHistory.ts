import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlPreviewEditOutcome } from '../../../shared/workbench/htmlPreview'
import type { ImageChange } from './useHtmlImageDrop'

type Position = Pick<DocumentSnapshot, 'undoDepth' | 'undoHead' | 'revision'>
type Patch = Extract<HtmlPreviewEditOutcome, { status: 'applied' }>['patch']
type TextChange = { patch: Patch; beforeValue: string }
type Change = { before: string; after?: string } & (
  | (TextChange & { operationId?: string; revision?: number })
  | { image: ImageChange['image']; expectedSource?: string }
)
type Submission = { before: string; observed?: { after: string; revision: number } }

// The frame is scoped to one document epoch and load. Undo and redo produce
// new revisions but revisit the same history heads. Depth alone aliases forks.
export function framePosition(snapshot: Position): string {
  if (snapshot.undoDepth === 0) return 'root'
  return snapshot.undoHead ? snapshot.undoDepth + ':' + snapshot.undoHead.operationId : 'revision:' + snapshot.revision
}

/** Only retain the frame patches. The document session already owns the source history. */
export class HtmlFrameHistory {
  private changes: Change[] = []
  private submitting = new Map<string, Submission>()

  clear() {
    this.changes = []
    this.submitting.clear()
  }

  private add(change: Change) {
    this.changes.push(change)
    if (this.changes.length > 100) this.changes.shift()
  }

  place(before: string, change: ImageChange) {
    const item = { before, image: structuredClone(change.image), expectedSource: change.afterSource }
    this.add(item)
    return () => { this.changes = this.changes.filter(entry => entry !== item) }
  }

  remember(before: string, after: string | undefined, { patch, beforeValue }: TextChange, operationId?: string, revision?: number) {
    // A slice can retain the full original string. Replay uses the destination's
    // authoring metadata, so keep only independent copies of the changed values.
    const { authoringRecords, ...fields } = patch
    this.add({ before, after, operationId, revision, ...structuredClone({ patch: fields, beforeValue }) })
  }

  begin(operationId: string, before: string) {
    this.submitting.set(operationId, { before })
  }

  applied(operationId: string, revision: number, change: TextChange) {
    const pending = this.submitting.get(operationId)
    if (pending) this.remember(pending.before, pending.observed?.revision === revision ? pending.observed.after : undefined,
      change, operationId, revision)
  }

  /** A committed snapshot may precede the receipt, or arrive after settlement. */
  observe(before: string, snapshot: Position): boolean {
    const id = snapshot.undoHead?.operationId
    if (!id) return false
    const pending = this.submitting.get(id)
    const applied = this.changes.find(entry => 'patch' in entry && entry.operationId === id &&
      entry.before === before && entry.revision === snapshot.revision && !entry.after)
    // Target resolution may still be running after the user undoes and redoes
    // the same edit. Only the first observation belongs to the submission.
    const first = pending?.before === before && !pending.observed
    if (!first && !applied) return false
    const after = framePosition(snapshot)
    if (first) pending.observed = { after, revision: snapshot.revision }
    if (applied) applied.after = after
    return true
  }

  needsRefreshOnSettle(operationId: string): boolean {
    const observed = this.submitting.get(operationId)?.observed
    this.submitting.delete(operationId)
    return !!observed && !this.changes.some(entry => 'patch' in entry && entry.operationId === operationId &&
      entry.revision === observed.revision && entry.after === observed.after)
  }

  replay(before: string, after: string, source: string) {
    if (before === after) return {}
    for (let i = this.changes.length - 1; i >= 0; i--) {
      const change = this.changes[i]!
      if (change.after === before && change.before === after) return { reverse: change }
      if (change.before !== before) continue
      if ('image' in change && change.expectedSource === source) {
        change.after = after
        delete change.expectedSource
      }
      if (change.after === after) return { forward: change }
    }
    return {}
  }
}
