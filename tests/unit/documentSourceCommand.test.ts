// @vitest-environment node
import { expect, it } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { retainDocumentResourceBytes } from '../../src/core/drivers/resources'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import type { DocumentOperation } from '../../src/shared/workbench/document'

it('commits only the changed HTML span, preserving complete Unicode characters, resources and undo', async () => {
  const prefix = '<!--' + 'a'.repeat(65536) + '--><p>'
  const source = prefix + '😇' + '</p><!--' + 'x'.repeat(65536) + '-->'
  const identity = { documentId: 'doc', epoch: 'epoch', leaseId: 'lease', loadId: 'load', bindingVersion: 0 }
  const bytes = new Uint8Array([1, 2])
  const driver = new TextDriver()
  const session = await DocumentSession.create({ ...identity, saved: true,
    model: { kind: 'text', source, resources: { assets: { image: bytes }, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'demo.html' } },
  driver, { async append() {}, async save() { throw new Error('Unexpected save') } })
  const from = prefix.length, to = from + 2
  bytes[0] = 9
  const snapshot = session.read()
  snapshot.model.resources.assets.image[0] = 8
  session.readSavedModel()!.resources.assets.image[0] = 7
  session.readRevision(0)!.model.resources.assets.image[0] = 6
  const dispatched: DocumentOperation[] = []
  const service = new HtmlSourceEditService({
    async readDocument() { return session.read() },
    execute(op) { dispatched.push(op); return session.execute(op) },
    withFileAccess() { throw new Error('Unexpected file access') },
  })
  const edit = await service.editSource({ ...identity, type: 'html-preview.edit-source', baseRevision: 0, operationId: 'face',
    command: { type: 'text', target: { kind: 'text', from, to }, text: '😉' } }, {
    lease: { ...identity, revision: 0, url: 'https://preview.invalid' }, snapshot, tabId: 'tab',
    rootRealPath: '', entryRealPath: '', bindingPath: '',
  })
  expect(edit.status).toBe('applied')
  expect(dispatched[0].mutation).toEqual({ type: 'command', command: { type: 'markdown.splice', from, to, text: '😉' } })
  expect((await session.execute(dispatched[0])).status).toBe('applied')
  expect(session.read()).toMatchObject({ revision: 1, undoDepth: 1, model: { source: source.replace('😇', '😉') } })
  await session.execute({ ...identity, baseRevision: 1, actor: 'human', operationId: 'undo', mutation: { type: 'undo' } })
  const restored = session.read().model
  expect(restored.source).toBe(source)
  expect(restored.resources.assets.image[0]).toBe(1)
  for (const cut of [{ from: from + 1, to }, { from, to: to - 1 }])
    expect(() => driver.applyValidated(restored, { type: 'markdown.splice', ...cut, text: '' })).toThrow('Unicode')
})

it('compares only the resource byte view and detaches changed bytes', () => {
  const bytes = new Uint8Array([8, 1, 2, 3, 9]).subarray(1, 4)
  const before = { assets: { image: bytes }, components: {} }
  const after = { assets: { image: Uint8Array.from(bytes) }, components: {} }
  expect(retainDocumentResourceBytes(after, before).assets.image).toBe(bytes)
  after.assets.image[2] = 4
  const next = retainDocumentResourceBytes(after, before)
  after.assets.image[2] = 5
  expect(next.assets.image).toEqual(new Uint8Array([1, 2, 4]))
  expect(before.assets.image).toEqual(new Uint8Array([1, 2, 3]))
})
