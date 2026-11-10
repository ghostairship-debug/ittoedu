// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { fileSaveInputSchema } from '../../src/core/tools/DocumentDeliveryTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import type { DocumentJournal } from '../../src/main/workbench/documentJournal'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import type { DocumentSaveExpectedDocument, DocumentSaveIdentity } from '../../src/shared/workbench/documentSave'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

function serviceFor(host: DocumentHostService, root: string, saveWithFact = host.saveWithFact.bind(host)) {
  return new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact, lookupSave: host.lookupSave.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(root, 'operations')),
    authorize: async () => {}, resolveSaveDestination: async () => path.join(root, 'accepted.md'),
    resolveExportDestination: async () => null,
    build: { build: async () => { throw new Error('unused export') } },
    writer: { writeNew: async () => { throw new Error('unused export') }, inspect: async () => null },
  })
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trusted-document-save-')); roots.push(root)
  const journalDirectory = path.join(root, 'journal'), host = new DocumentHostService(journalDirectory)
  const document = await host.internalAPI.create({ kind: 'markdown', source: '# accepted\n', resources: { assets: {}, components: {} } }, 'accepted.md')
  const saveWithFact = vi.fn((id: string, filename?: string, identity?: DocumentSaveIdentity) => host.saveWithFact(id, filename, identity))
  const service = serviceFor(host, root, saveWithFact), gateway = host.tools, runId = 'trusted-save-run'
  gateway.configureHostServices({ deliveries: service })
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: document.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  const target = await gateway.issueTarget(runId, document.documentId, { kind: 'document' })
  const call = { name: 'file.save', input: { target } }
  const expected: DocumentSaveExpectedDocument = { documentId: document.documentId, epoch: document.epoch, revision: document.revision }
  const input = (operationId: string) => ({ runId, operationId, requestDigest: operationId,
    documentId: document.documentId, epoch: document.epoch, baseRevision: document.revision })
  const edit = async (source: string) => {
    const before = await host.internalAPI.read(document.documentId)
    expect(await host.internalAPI.dispatch({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
      operationId: `edit-${before.revision}`, actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } }))
      .toMatchObject({ status: 'applied' })
  }
  return { root, journalDirectory, host, document, saveWithFact, service, gateway, runId, call, expected, input, edit,
    filename: path.join(root, 'accepted.md'), journal: (host as unknown as { journal: DocumentJournal }).journal }
}

it('binds host capture, execute and lookup to the accepted version while ordinary saves still use current content', async () => {
  const f = await fixture(), callId = 'gate-save'
  expect(fileSaveInputSchema.safeParse({ ...f.call.input, expected: f.expected }).success).toBe(false)
  f.gateway.captureHostOperation(f.runId, f.gateway.operationIdentity(f.runId, callId), f.call, f.expected)
  await f.edit('# later authorized edit\n')
  expect(await f.gateway.execute(f.runId, callId, f.call, f.expected)).toMatchObject({ kind: 'error', code: 'save-version-changed' })
  expect(f.saveWithFact).not.toHaveBeenCalled()
  await expect(fs.stat(f.filename)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await f.gateway.lookup(f.runId, callId, f.call, { ...f.expected, revision: 1 }))
    .toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
  expect(await f.gateway.execute(f.runId, 'ordinary-save', f.call)).toMatchObject({ kind: 'read', data: { status: 'saved', savedRevision: 1 } })
  expect(await fs.readFile(f.filename, 'utf8')).toBe('# later authorized edit\n')
})

it('rejects a change after delivery preflight inside the original Session capture without publishing', async () => {
  const f = await fixture(), input = f.input('change-at-capture')
  const publish = vi.spyOn(f.journal, 'savePrepared')
  f.saveWithFact.mockImplementationOnce(async (id, filename, identity) => {
    expect(identity?.expectedDocument).toEqual(f.expected)
    await f.edit('# changed between preflight and capture\n')
    return f.host.saveWithFact(id, filename, identity)
  })
  expect(await f.service.save(input)).toMatchObject({ status: 'rejected', reason: expect.stringContaining('文档版本已变化') })
  expect(await f.service.lookup(input)).toMatchObject({ status: 'rejected' })
  expect(publish).not.toHaveBeenCalled()
  await expect(fs.stat(f.filename)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await f.host.internalAPI.read(f.document.documentId)).toMatchObject({ revision: 1, dirty: true,
    model: { source: '# changed between preflight and capture\n' } })
})

it('publishes only the accepted captured revision and preserves a later edit as dirty', async () => {
  const f = await fixture()
  let entered!: () => void, release!: () => void
  const captured = new Promise<void>(resolve => { entered = resolve }), waiting = new Promise<void>(resolve => { release = resolve })
  const prepare = f.journal.prepareSave!.bind(f.journal)
  vi.spyOn(f.journal, 'prepareSave').mockImplementation(async input => {
    const prepared = await prepare(input); entered(); await waiting; return prepared
  })
  const saving = f.gateway.execute(f.runId, 'captured-save', f.call, f.expected)
  await captured
  try { await f.edit('# subsequent draft\n') } finally { release() }
  expect(await saving).toMatchObject({ kind: 'read', data: { status: 'saved', savedRevision: 0, currentRevision: 1, dirty: true } })
  expect(await fs.readFile(f.filename, 'utf8')).toBe('# accepted\n')
  expect(await f.host.internalAPI.read(f.document.documentId)).toMatchObject({ model: { source: '# subsequent draft\n' }, dirty: true })
})

it('recovers a lost acknowledgement through the same version-bound operation after a cold Gateway without another save', async () => {
  const f = await fixture(), callId = 'lost-ack'
  const publish = vi.spyOn(f.journal, 'savePrepared')
  f.saveWithFact.mockImplementationOnce(async (id, filename, identity) => {
    await f.host.saveWithFact(id, filename, identity)
    throw new Error('lost acknowledgement')
  })
  expect(await f.gateway.execute(f.runId, callId, f.call, f.expected)).toMatchObject({ kind: 'error', code: 'tool-outcome-unknown' })
  const coldHost = new DocumentHostService(f.journalDirectory), coldSave = vi.fn(coldHost.saveWithFact.bind(coldHost))
  coldHost.tools.configureHostServices({ deliveries: serviceFor(coldHost, f.root, coldSave) })
  await coldHost.tools.beginRun({ runId: f.runId, actor: 'agent', documents: [] })
  expect(await coldHost.tools.lookup(f.runId, callId, f.call, f.expected)).toMatchObject({ kind: 'read', data: { status: 'saved', savedRevision: 0 } })
  expect(await coldHost.tools.lookup(f.runId, callId, f.call, { ...f.expected, revision: 1 })).toMatchObject({ kind: 'error' })
  // A legacy read-only caller can still use the original three-field publication identity.
  expect(await coldHost.lookupSave(f.document.documentId, { runId: f.runId, operationId: f.gateway.operationIdentity(f.runId, callId),
    requestDigest: documentDigest({ call: f.call, hostExpectedDocument: f.expected }) })).toMatchObject({ status: 'saved', savedRevision: 0 })
  expect(coldSave).not.toHaveBeenCalled()
  expect(publish).toHaveBeenCalledOnce()
  expect(await fs.readFile(f.filename, 'utf8')).toBe('# accepted\n')
})

it('does not accept an owner reply claiming a different saved revision and resolves only the original publication proof', async () => {
  const f = await fixture(), input = f.input('inconsistent-ack')
  f.saveWithFact.mockImplementationOnce(async (id, filename, identity) => {
    const saved = await f.host.saveWithFact(id, filename, identity)
    return { ...saved, savedRevision: saved.savedRevision + 1 }
  })
  await expect(f.service.save(input)).rejects.toMatchObject({ code: 'tool-outcome-unknown' })
  expect(await f.service.lookup(input)).toMatchObject({ status: 'saved', savedRevision: 0 })
  expect(f.saveWithFact).toHaveBeenCalledOnce()
})
