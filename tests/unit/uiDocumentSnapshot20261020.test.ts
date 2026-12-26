// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { applyDocumentModelUpdate, createDocumentAcceptedChange, createDocumentModelUpdate } from '../../src/core/documents/documentStateEffects'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import type { DocumentModel, DocumentSnapshot } from '../../src/shared/workbench/document'
import { documentHostRequestSchema } from '../../src/shared/workbench/desktop'
import { uiDocumentEvent, uiDocumentResult, uiDocumentSnapshot } from '../../src/main/workbench/uiDocumentSnapshot'

function model(): DocumentModel {
  const backing = new Uint8Array(4096).fill(217)
  backing.set([1, 2, 3, 4], 31)
  backing.set([11, 12, 13], 99)
  return { kind: 'text', source: 'unchanged author source', resources: {
    assets: { asset: backing.subarray(31, 35) },
    components: { component: { 'entry.js': Buffer.from(backing.buffer, 99, 3) } },
  } }
}
function snapshot(): DocumentSnapshot {
  return { documentId: 'document', epoch: 'epoch', revision: 0, model: model(), binding: { kind: 'untitled', suggestedName: 'draft.txt' },
    dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
}
function bounded(value: DocumentModel) {
  const asset = value.resources.assets.asset, component = value.resources.components.component['entry.js']
  expect([...asset]).toEqual([1, 2, 3, 4])
  expect([...component]).toEqual([11, 12, 13])
  for (const bytes of [asset, component]) {
    expect(bytes.byteOffset).toBe(0)
    expect(bytes.buffer.byteLength).toBe(bytes.byteLength)
  }
}

describe('UI document resource backing', () => {
  it('opens a tab with the current binding and dirty state without transferring the model twice', () => {
    const opened = snapshot()
    opened.binding = { kind: 'file', path: 'C:/lesson.html', version: 'v1', bindingVersion: 1 }
    const request = { type: 'open' as const, path: opened.binding.path }
    const tab = documentHostRequestSchema.parse({ ...request, forTab: true })
    const facts = { documentId: opened.documentId, binding: opened.binding, dirty: true }
    expect(uiDocumentResult(tab, opened)).toEqual({ ...facts, glx: false })
    expect(uiDocumentResult(request, opened)).toHaveProperty('model.source', opened.model.source)
    opened.model.resources.glx = { media: {} }
    expect(uiDocumentResult(tab, opened)).toEqual({ ...facts, glx: true })
  })

  it('sends only changed GLX files while preserving the exact media map of the base', () => {
    const before = model()
    before.resources.glx = { media: {} }
    const asset = before.resources.assets.asset
    const after = { ...before, resources: { ...before.resources, glx: { media: {} },
      assets: { asset, 'page.html': new TextEncoder().encode('new') } } }
    const update = createDocumentModelUpdate(createDocumentAcceptedChange(before, after))!
    expect(Object.keys(update.resources.assets)).toEqual(['page.html'])
    const applied = applyDocumentModelUpdate(before, update)
    expect(applied.resources.assets.asset).toBe(asset)
    expect(applied).toEqual(after)
    const changed = { ...after, resources: { ...after.resources, glx: { media: {
      video: { digest: 'a'.repeat(64), size: 2, chunkSize: 65536 as const, mime: 'video/mp4', storageRef: 'a' },
    } } } }
    expect(createDocumentModelUpdate(createDocumentAcceptedChange(before, changed))).toBeUndefined()
  })

  it('acknowledges an unchanged saved revision without sending its source and assets back', () => {
    const saved = { ...snapshot(), sequence: 3, dirty: false }
    const known = { epoch: saved.epoch, revision: saved.revision }
    const request = { type: 'save' as const, documentId: saved.documentId, known }
    const reply = uiDocumentResult(request, saved)
    expect(reply).toMatchObject({ revision: 0, sequence: 3, kind: 'text', dirty: false })
    expect(reply).not.toHaveProperty('model')
    for (const change of [{ dirty: true }, { epoch: 'reopened' }, { revision: 1 }])
      expect(uiDocumentResult(request, { ...saved, ...change })).toHaveProperty('model.source', saved.model.source)
    expect(uiDocumentResult({ type: 'save', documentId: saved.documentId }, saved)).toHaveProperty('model')
  })

  it('copies exact view bytes from both resource containers without changing the Session or source snapshot', async () => {
    const session = await DocumentSession.create({ documentId: 'document', epoch: 'epoch', model: model(),
      binding: { kind: 'untitled', suggestedName: 'draft.txt' } }, new TextDriver(), {
      async append() {}, async save() { throw new Error('This transport check does not save files') },
    })
    const original = session.read(), output = uiDocumentSnapshot(original)
    bounded(output.model)
    expect(original.model.resources.assets.asset.buffer.byteLength).toBe(4096)
    expect(output.model.resources.assets.asset.buffer).not.toBe(original.model.resources.assets.asset.buffer)
    expect({ ...output, model: { ...output.model, resources: original.model.resources } }).toEqual(original)
    output.model.resources.assets.asset[0] = 42
    output.model.resources.components.component['entry.js'][0] = 43
    expect([...original.model.resources.assets.asset]).toEqual([1, 2, 3, 4])
    expect([...session.read().model.resources.assets.asset]).toEqual([1, 2, 3, 4])
    expect([...session.read().model.resources.components.component['entry.js']]).toEqual([11, 12, 13])
    expect(session.read()).toEqual(original)
  })

  it('serializes the document API’s declared snapshot, array, optional-save and disk-model carriers', () => {
    const original = snapshot()
    bounded((uiDocumentResult({ type: 'read', documentId: original.documentId }, original) as DocumentSnapshot).model)
    bounded((uiDocumentResult({ type: 'recoverable' }, [original]) as DocumentSnapshot[])[0]!.model)
    bounded((uiDocumentResult({ type: 'save-dialog', documentId: original.documentId }, original) as DocumentSnapshot).model)
    expect(uiDocumentResult({ type: 'save-dialog', documentId: original.documentId }, null)).toBeNull()
    const observation = { bindingVersion: 3, version: 'disk', baseSource: 'saved source', model: original.model }
    const disk = uiDocumentResult({ type: 'observe-file', documentId: original.documentId }, observation) as typeof observation
    bounded(disk.model)
    expect({ ...disk, model: observation.model }).toEqual(observation)
    const missing = { bindingVersion: 3, version: null, model: null }
    expect(uiDocumentResult({ type: 'observe-file', documentId: original.documentId }, missing)).toEqual(missing)
    const receipt = { status: 'applied', documentId: original.documentId, operationId: 'original-operation', beforeRevision: 0, revision: 1, persistence: 'recoverable' }
    expect(uiDocumentResult({ type: 'lookup', documentId: original.documentId, operationId: 'original-operation' }, receipt)).toBe(receipt)
  })

  it('uses the same snapshot owner for changed events without changing ACK identities', () => {
    const original = snapshot()
    const event = uiDocumentEvent({ type: 'changed', snapshot: original, operationId: 'operation' })
    if (event.type !== 'changed') throw new Error('Expected changed event')
    bounded(event.snapshot.model)
    expect(event.operationId).toBe('operation')
    expect(event.snapshot).toMatchObject({ documentId: original.documentId, epoch: original.epoch, revision: original.revision })
    const closed = { type: 'closed' as const, documentId: original.documentId, epoch: original.epoch }
    expect(uiDocumentEvent(closed)).toBe(closed)
    expect(original.model.resources.assets.asset.buffer.byteLength).toBe(4096)
  })
})
