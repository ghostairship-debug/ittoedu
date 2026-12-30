import path from 'node:path'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import type { DocumentSnapshot, DocumentSnapshotHead } from '../../../shared/workbench/document'
import type { SavedCourseIdentity } from '../../../shared/workbench/documentSave'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'

const pathKey = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)

function projectIdentity(snapshot: DocumentSnapshot | DocumentSnapshotHead) {
  const projectId = 'model' in snapshot
    ? isGlxV2Model(snapshot.model) && JSON.parse(snapshot.model.source).projectId
    : snapshot.kind === 'text' && snapshot.projectId
  if (typeof projectId === 'string' && projectId) return { kind: 'glx-v2' as const, projectId }
}

/** Clean file snapshots prove their save revision; dirty snapshots require the actual successful-save fact. */
export function savedDocumentBinding(snapshot: DocumentSnapshot): SavedCourseIdentity | undefined {
  if (snapshot.binding.kind !== 'file' || snapshot.dirty) return
  const identity = projectIdentity(snapshot)
  if (!identity) return
  return { ...identity, path: snapshot.binding.path,
    epoch: snapshot.epoch, savedRevision: snapshot.revision, fileVersion: snapshot.binding.version }
}
export function matchesSavedDocument(binding: SavedCourseIdentity, snapshot: DocumentSnapshot | DocumentSnapshotHead): boolean {
  if (snapshot.binding.kind !== 'file' || pathKey(binding.path) !== pathKey(snapshot.binding.path)) return false
  const identity = projectIdentity(snapshot)
  return binding.kind === identity?.kind && binding.projectId === identity.projectId
}
/** The rebind observer needs file/project identity, never a cloned document body or resources. */
export type ReboundDocumentIdentity = Pick<DocumentSnapshot, 'binding'> & {
  model: { kind: DocumentSnapshot['model']['kind']; project?: { id: string } }
}
/** A formal rename changes location, never the revision/epoch proved by the last save. */
export function reboundSavedDocumentBinding(snapshot: ReboundDocumentIdentity, binding: SavedCourseIdentity): SavedCourseIdentity | undefined {
  if (snapshot.binding.kind !== 'file' || snapshot.model.kind !== (binding.kind === 'glx-v2' ? 'text' : binding.kind)
    || snapshot.model.project?.id !== binding.projectId) return
  return { ...binding, path: snapshot.binding.path }
}
/** Only host-recorded bindings are consulted; documentPaths alone and model text confer no identity. */
export function continuationDocumentIds(lineage: readonly ExecutionRunRecord[], snapshots: readonly (DocumentSnapshot | DocumentSnapshotHead)[]): Map<string, string> {
  const bindings = Object.assign({}, ...lineage.map(run => run.documentBindings ?? {})) as Record<string, SavedCourseIdentity>
  const ids = new Map<string, string>()
  for (const [oldId, binding] of Object.entries(bindings)) {
    const live = snapshots.find(snapshot => matchesSavedDocument(binding, snapshot))
    if (live) ids.set(oldId, live.documentId)
  }
  return ids
}
