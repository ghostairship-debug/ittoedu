import type { DocumentSnapshot } from '../../shared/workbench/document'

export type DocumentCloseSnapshot = Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision' | 'binding' | 'dirty'>

export interface DocumentClosePorts {
  /** A failed renderer draft can be discarded explicitly without first committing or saving it. */
  discardOnly?: boolean
  /** Complete or suspend this document's inputs; Main still owns the close decision. */
  prepareRenderer?(mode: 'save' | 'preserve' | 'discard', finalizeInputs?: boolean): Promise<boolean>
  rendererDirty?(): boolean
  read(): Promise<DocumentCloseSnapshot>
  hasTaskReferences(): boolean
  chooseDirty(snapshot: DocumentCloseSnapshot): Promise<'save' | 'discard' | 'cancel'>
  save(): Promise<DocumentCloseSnapshot | null>
  /** Retire the session only if it is still idle at the formal close boundary. */
  closeIfIdle(snapshot: DocumentCloseSnapshot, discardDirty: boolean): Promise<boolean>
}

/** A dialog decision applies only to the exact content the user saw. */
export async function closeDocumentFlow(ports: DocumentClosePorts): Promise<boolean> {
  if (!ports.discardOnly && ports.hasTaskReferences())
    return await ports.prepareRenderer?.('preserve', true) !== false
  if (!ports.discardOnly && await ports.prepareRenderer?.('preserve') === false) return false
  if (!ports.discardOnly && ports.hasTaskReferences())
    return await ports.prepareRenderer?.('preserve', true) !== false
  let snapshot = await ports.read()
  let discard = false
  if (snapshot.dirty || ports.rendererDirty?.() || ports.discardOnly) {
    const decision = await ports.chooseDirty(snapshot)
    if (decision === 'cancel') return false
    if (decision === 'save') {
      if (ports.discardOnly) return false
      if (await ports.prepareRenderer?.('save') === false) return false
      const saved = await ports.save()
      if (!saved || saved.dirty) return false
      snapshot = saved
    } else discard = true
  }
  // A task can attach while the save dialog is open. The view can still be
  // released with recovery, but an explicit discard must not target that run's draft.
  if (ports.hasTaskReferences()) return !discard && await ports.prepareRenderer?.('preserve', true) !== false
  // Discarding the page still preserves its independent, unsent card drafts.
  // Only the explicit escape from failed input skips renderer preservation.
  const preparation = ports.discardOnly ? 'discard' : discard ? 'preserve' : 'save'
  if (await ports.prepareRenderer?.(preparation, true) === false) return false
  if (ports.hasTaskReferences()) return !discard
  if (!discard) {
    const current = await ports.read()
    if (current.epoch !== snapshot.epoch || current.revision !== snapshot.revision || current.dirty !== snapshot.dirty) return false
  }
  const closed = await ports.closeIfIdle(snapshot, discard)
  return closed || !discard
}
