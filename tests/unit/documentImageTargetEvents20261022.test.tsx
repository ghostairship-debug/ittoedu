import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ImageResultCard } from '../../src/renderer/workbench/ImageResultCard'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { DocumentHostEvent, DocumentSnapshot, DocumentSnapshotHead } from '../../src/shared/workbench/document'
import type { ImageResultView, ImageResultsDesktopAPI } from '../../src/shared/workbench/imageResultsDesktop'

afterEach(cleanup)
const head = (snapshot: DocumentSnapshot): DocumentSnapshotHead => {
  const { model, ...facts } = snapshot
  return { ...facts, sequence: snapshot.sequence ?? 0, kind: model.kind,
    ...(model.resources.glx && { projectId: JSON.parse(model.source).projectId }) }
}

it('updates image target facts without full state reads and ignores a late list or closed epoch', async () => {
  const owner = { workspaceId: 'w', conversationId: 'c', runId: 'r', jobId: 'j' }
  const original: DocumentSnapshot = { documentId: 'document', epoch: 'epoch', sequence: 0, revision: 0,
    model: createGlxModel({ title: 'Image target' }), binding: { kind: 'untitled', suggestedName: 'before.glx' },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  let current = { ...original, sequence: 1, binding: { kind: 'untitled' as const, suggestedName: 'after.glx' } }
  const view: ImageResultView = { ...owner, source: 'builtin', applications: [], job: { version: 1, ...owner, documentId: 'document',
    requestDigest: 'digest', stopped: false, createdAt: '2026-10-22', updatedAt: '2026-10-22', operation: 'generate', status: 'ready',
    resources: [{ resourceId: 'image', digest: 'digest', width: 32, height: 24, byteLength: 3, mimeType: 'image/png' }],
    provenance: { executor: 'guoling-direct-chatgpt-images', endpoint: 'https://chatgpt.com/backend-api/codex/images/generations', connectionId: 'connection', connectionRevision: 1,
      accountId: 'account', authKind: 'oauth', billing: { kind: 'subscription' }, references: [], querySupport: 'unavailable', charge: 'unknown', requestedImageModel: 'chosen-image' } } }
  const api: ImageResultsDesktopAPI = { read: vi.fn(async () => view), list: vi.fn(async () => [view]), subscribe: () => () => {}, preview: vi.fn(), apply: vi.fn(), edit: vi.fn(), stop: vi.fn() }
  let finishList!: (values: DocumentSnapshot[]) => void, emit: (event: DocumentHostEvent) => void = () => {}
  const read = vi.fn(async () => structuredClone(current))
  const documents = { list: () => new Promise<DocumentSnapshot[]>(done => { finishList = done }), read,
    subscribe(listener: typeof emit) { emit = listener; return () => {} } } as unknown as DocumentHostAPI
  render(<ImageResultCard api={api} owner={owner} documents={documents} />)
  await screen.findByText('图片已生成')
  act(() => emit({ type: 'state', head: head(current) }))
  await screen.findByRole('option', { name: 'after.glx' })
  fireEvent.change(screen.getByLabelText('应用到文档'), { target: { value: current.documentId } })
  current = { ...current, sequence: 2, revision: 1, model: createGlxModel({ title: 'New page title' }) }
  act(() => emit({ type: 'changed', snapshot: current }))
  await screen.findByRole('option', { name: '1 · New page title' })
  const web: DocumentSnapshot = { ...original, documentId: 'web', epoch: 'web-epoch', binding: { kind: 'untitled', suggestedName: 'test.html' },
    model: { kind: 'text', source: '<p>a</p>', resources: { assets: {}, components: {} } } }
  act(() => emit({ type: 'changed', snapshot: web }))
  act(() => emit({ type: 'updated', head: head({ ...web, sequence: 1, revision: 1, binding: { kind: 'untitled', suggestedName: 'updated.html' } }),
    baseSequence: 0, baseRevision: 0, model: { kind: 'source', documentKind: 'text', edits: [{ from: 3, removed: 'a', text: 'b' }],
      resources: { assets: {}, components: {} } } }))
  await screen.findByRole('option', { name: 'updated.html' })
  act(() => emit({ type: 'closed', documentId: current.documentId, epoch: 'old-epoch' }))
  expect(screen.getByRole('option', { name: 'after.glx' })).toBeInTheDocument()
  act(() => emit({ type: 'closed', documentId: current.documentId, epoch: current.epoch }))
  await waitFor(() => expect(screen.queryByRole('option', { name: 'after.glx' })).not.toBeInTheDocument())
  await act(async () => { finishList([original]); await Promise.resolve() })
  expect(screen.queryByRole('option', { name: 'before.glx' })).not.toBeInTheDocument()
  act(() => emit({ type: 'changed', snapshot: { ...current, epoch: 'reopened' } }))
  expect(screen.getByLabelText('应用到文档')).toHaveValue('')
  expect(read).toHaveBeenCalledTimes(1)
  expect(api.apply).not.toHaveBeenCalled()
})
