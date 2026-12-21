// @vitest-environment node
import { expect, it } from 'vitest'
import { reboundSavedDocumentBinding, type ReboundDocumentIdentity } from '../../src/main/workbench/execution/savedDocumentBinding'
import type { SavedCourseIdentity } from '../../src/shared/workbench/documentSave'

it('updates a formal file location while preserving the original save proof for a dirty recovered session', () => {
  const saved: SavedCourseIdentity = { kind: 'glx-v2', path: 'old.glx', projectId: 'project',
    epoch: 'saved-session', savedRevision: 3, fileVersion: 'saved-file' }
  const snapshot: ReboundDocumentIdentity = {
    binding: { kind: 'file', path: 'renamed.glx', version: 'saved-file', bindingVersion: 2 },
    model: { kind: 'text', project: { id: 'project' } } }
  expect(reboundSavedDocumentBinding(snapshot, saved)).toEqual({ ...saved, path: 'renamed.glx' })
  expect(reboundSavedDocumentBinding({ ...snapshot,
    binding: { ...snapshot.binding, kind: 'file', path: 'moved.glx', version: 'external-change', bindingVersion: 3 } }, saved))
    .toEqual({ ...saved, path: 'moved.glx' })
  expect(reboundSavedDocumentBinding({ ...snapshot, binding: { kind: 'untitled', suggestedName: 'copy' } }, saved)).toBeUndefined()
  expect(reboundSavedDocumentBinding({ ...snapshot, model: { ...snapshot.model,
    project: { id: 'another-project' } } }, saved)).toBeUndefined()
})
