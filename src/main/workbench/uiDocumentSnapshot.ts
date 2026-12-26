import { cloneDocumentResources } from '../../core/drivers/resources'
import type { DocumentEvent, DocumentHostEvent, DocumentModel, DocumentModelUpdate, DocumentSnapshot } from '../../shared/workbench/document'
import type { DocumentFileObservation, DocumentHostRequest, DocumentTabInfo } from '../../shared/workbench/desktop'

export function uiDocumentModel(model: DocumentModel): DocumentModel {
  // V8 recovery can return small views into one large journal buffer. Electron's
  // contextBridge copies that backing per view, so send only each resource's bytes.
  return { ...model, resources: cloneDocumentResources(model.resources) }
}

/** Transport only: canonical models and the detached snapshot's identity remain unchanged. */
export function uiDocumentSnapshot(snapshot: DocumentSnapshot): DocumentSnapshot {
  return { ...snapshot, model: uiDocumentModel(snapshot.model) }
}

export function uiDocumentEvent(event: DocumentEvent): DocumentHostEvent {
  if (event.type === 'changed' && event.head && event.update) {
    const bytes = (value: Uint8Array | null) => value === null ? null : Uint8Array.from(value)
    const model: DocumentModelUpdate = { ...event.update.model, resources: {
      assets: Object.fromEntries(Object.entries(event.update.model.resources.assets).map(([id, value]) => [id, bytes(value)])),
      components: Object.fromEntries(Object.entries(event.update.model.resources.components).map(([id, files]) => [id,
        files === null ? null : Object.fromEntries(Object.entries(files).map(([name, value]) => [name, bytes(value)]))])) } }
    return { type: 'updated', head: event.head, baseRevision: event.update.baseRevision, baseSequence: event.update.baseSequence, model,
      ...(event.operationId ? { operationId: event.operationId } : {}) }
  }
  return event.type === 'changed' ? { ...event, snapshot: uiDocumentSnapshot(event.snapshot) } : event
}

/** These are the document API's declared carriers, not an arbitrary JSON walk. */
export function uiDocumentResult(input: DocumentHostRequest, result: unknown): unknown {
  if (input.type === 'open' && input.forTab && result) {
    const { documentId, binding, dirty, model } = result as DocumentSnapshot
    return { documentId, binding, dirty, glx: !!model.resources.glx } satisfies DocumentTabInfo
  }
  if (input.type === 'save' && input.known) {
    const snapshot = result as DocumentSnapshot
    if (!snapshot.dirty && snapshot.sequence !== undefined && snapshot.epoch === input.known.epoch &&
      snapshot.documentId === input.documentId && snapshot.revision === input.known.revision) {
      const { model, ...head } = snapshot
      return { ...head, kind: model.kind }
    }
  }
  switch (input.type) {
    case 'list':
    case 'recoverable':
      return (result as DocumentSnapshot[]).map(uiDocumentSnapshot)
    case 'create':
    case 'open':
    case 'read':
    case 'rename':
    case 'save':
    case 'save-dialog':
    case 'reconcile-file':
    case 'restore':
      return result === null ? null : uiDocumentSnapshot(result as DocumentSnapshot)
    case 'observe-file': {
      const observation = result as DocumentFileObservation
      return { ...observation, model: observation.model ? uiDocumentModel(observation.model) : null }
    }
    case 'read-head':
    case 'read-original-html':
    case 'inspect-course-sources':
    case 'preview-office-copy':
    case 'independent-course-copy':
    case 'reveal':
    case 'recovery-summaries':
    case 'read-authoring-drafts':
    case 'write-authoring-drafts':
    case 'claim-authoring-drafts':
    case 'clear-authoring-drafts':
    case 'dispatch':
    case 'lookup':
    case 'close':
    case 'close-dialog':
    case 'input-owner':
    case 'discard-recovery':
      return result
  }
  const exhaustive: never = input
  return exhaustive
}
