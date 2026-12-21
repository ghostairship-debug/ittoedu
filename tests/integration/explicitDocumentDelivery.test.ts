// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { executeTaskFinishDelivery, executeDocumentDeliveryTool } from '../../src/core/tools/DocumentDeliveryTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveExportDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'

const hosts: DocumentHostService[] = []
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of hosts.splice(0)) await closeTestDocuments(host)
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

it('keeps save-only finish separate from the interactive default and resolves explicit export paths from the frozen workspace', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'explicit-export-root-')); roots.push(root)
  await fs.mkdir(path.join(root, 'lesson'))
  const host = new DocumentHostService(path.join(root, 'journal'))
  hosts.push(host)
  const document = await host.createGlx(createGlxModel({ title: '互动' }))
  const filename = path.join(root, 'lesson', 'lesson.glx')
  await host.internalAPI.save(document.documentId, filename)
  const current = await host.internalAPI.read(document.documentId)
  expect(await resolveExportDestination('run', current, 'lesson/课堂演示.html', '默认.html', 'html-offline',
    () => ({ permission: 'workspace', workspaceRoot: root }))).toBe(path.join(root, 'lesson', '课堂演示.html'))
  expect(await resolveExportDestination('run', current, undefined, '默认.html', 'html-offline',
    () => ({ permission: 'workspace', workspaceRoot: root }))).toBe(path.join(root, 'lesson', '默认.html'))
  const save = vi.fn(async () => ({ status: 'saved', documentId: current.documentId, epoch: current.epoch, savedRevision: 0, currentRevision: 0, dirty: false, warnings: [] }))
  const exportDocument = vi.fn(async () => ({ status: 'generated', documentId: current.documentId, epoch: current.epoch, format: 'html-offline', warnings: [] }))
  const service = { lookup: async () => null, save, export: exportDocument } as unknown as Parameters<typeof executeTaskFinishDelivery>[0]
  const context = { runId: 'run', operationId: 'finish', requestDigest: 'finish', current: async () => current }
  expect(await executeTaskFinishDelivery(service, context, {})).toMatchObject({ kind: 'read', data: { status: 'saved' } })
  expect(exportDocument).not.toHaveBeenCalled()
  await executeDocumentDeliveryTool(service, { ...context, operationId: 'export', requestDigest: 'export', resolveHandle: async () => current }, 'document.export', { target: 'document' })
  expect(exportDocument).toHaveBeenCalledWith(expect.objectContaining({ format: 'html-offline' }))
  expect(save).toHaveBeenCalledOnce()
})

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'explicit-delivery-')); roots.push(root)
  const host = new DocumentHostService(path.join(root, 'journal'))
  hosts.push(host)
  const document = await host.createGlx(createGlxModel({ title: '明确交付', files: {
    'index.html': Buffer.from('<h1>当前正式正文</h1>'), 'next.html': Buffer.from('<p>第二页</p>'),
  } }))
  const operations = new DocumentDeliveryOperationStore(path.join(root, 'operations')), stop = new AbortController()
  const saveWithFact = vi.fn(host.saveWithFact.bind(host)), authorize = vi.fn(async () => {})
  const glxSession = vi.fn((id: string) => host.registry.get(id))
  const service = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, glxSession, saveWithFact, lookupSave: host.lookupSave.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations, authorize, signalForRun: () => stop.signal,
    resolveSaveDestination: async ({ requested, snapshot }) => requested
      ?? (snapshot.binding.kind === 'file' ? snapshot.binding.path : path.join(root, '明确交付.glx')),
    resolveExportDestination: async ({ requested }) => requested ?? null,
    writer: workbenchExportWriter,
  })
  const current = vi.fn(async (_target?: string) => host.internalAPI.read(document.documentId))
  const context = (operationId: string) => ({ runId: 'run', operationId, requestDigest: operationId, signal: stop.signal, current })
  return { root, host, document, service, operations, stop, current, context, saveWithFact, authorize, glxSession }
}

it('saves the current GLX target once and reopens its real archive through the formal save owner', async () => {
  const f = await fixture(), destination = path.join(f.root, '选择的文件.glx')
  const first = await executeTaskFinishDelivery(f.service, f.context('finish:delivery'), { destination })
  expect(first).toMatchObject({ kind: 'read', data: { status: 'saved', path: destination, savedRevision: 0, dirty: false } })
  expect(f.current).toHaveBeenCalledWith(undefined)
  const reopened = modelToProjectData(await readGlxModel(destination))
  expect(reopened.manifest.title).toBe('明确交付')
  expect(reopened.files['index.html']).toContain('当前正式正文')
  f.current.mockRejectedValueOnce(new Error('stale current target must not be resolved on lookup'))
  expect(await executeTaskFinishDelivery(f.service, f.context('finish:delivery'), { destination })).toEqual(first)
  expect(await executeDocumentDeliveryTool(f.service, { ...f.context('finish:delivery'), resolveHandle: async () => { throw new Error('stale handle') } },
    'file.save', { target: 'existing-handle', destination })).toEqual(first)
  expect(f.saveWithFact).toHaveBeenCalledTimes(1)
})

it('exports a GLX reader package and preserves generated versus written and rejected facts', async () => {
  const f = await fixture(), options = { readerProfile: 'safe' as const }
  const generated = await executeTaskFinishDelivery(f.service, f.context('generated'), { format: 'web-package', options })
  expect(generated).toMatchObject({ kind: 'read', data: { status: 'generated', exportedRevision: 0, format: 'web-package' } })
  const destination = path.join(f.root, '交付.zip')
  expect(await executeTaskFinishDelivery(f.service, f.context('written'), { target: '选择的课件', format: 'web-package', destination, options }))
    .toMatchObject({ kind: 'read', data: { status: 'written', path: destination, exportedRevision: 0 } })
  expect(f.current).toHaveBeenLastCalledWith('选择的课件')
  const files = unzipSync(await fs.readFile(destination))
  expect(strFromU8(files['index.html']!)).toContain('当前正式正文')
  expect(await executeTaskFinishDelivery(f.service, f.context('obsolete'), { format: 'pptx' }))
    .toMatchObject({ kind: 'error', code: 'invalid-input' })
  f.authorize.mockRejectedValueOnce(new Error('当前任务只读'))
  expect(await executeTaskFinishDelivery(f.service, f.context('rejected'), {})).toMatchObject({ kind: 'error', data: {
    status: 'rejected', documentId: f.document.documentId, reason: '当前任务只读',
  } })
})

it('queries a lost save acknowledgement without replay, leaves unknown pending, and starts no new operation after Stop', async () => {
  const f = await fixture(), context = f.context('lost-ack')
  f.saveWithFact.mockImplementationOnce(async (id, filename, identity) => {
    await f.host.saveWithFact(id, filename, identity)
    throw new Error('lost acknowledgement')
  })
  await expect(executeTaskFinishDelivery(f.service, context, {})).rejects.toMatchObject({ code: 'tool-outcome-unknown' })
  f.stop.abort(new Error('Stopped'))
  expect(await executeTaskFinishDelivery(f.service, context, {})).toMatchObject({ kind: 'read', data: { status: 'saved' } })
  expect(f.saveWithFact).toHaveBeenCalledTimes(1)
  await f.operations.start({ runId: 'run', operationId: 'unknown', requestDigest: 'unknown', kind: 'save' })
  await expect(executeTaskFinishDelivery(f.service, f.context('unknown'), {})).rejects.toMatchObject({ code: 'tool-outcome-unknown' })
  await expect(executeTaskFinishDelivery(f.service, f.context('after-stop'), {})).rejects.toThrow('Stopped')
  await expect(f.service.save({ ...f.context('direct-save-after-stop'), documentId: f.document.documentId, epoch: f.document.epoch, baseRevision: 0 })).rejects.toThrow('Stopped')
  await expect(f.service.export({ ...f.context('direct-export-after-stop'), documentId: f.document.documentId, epoch: f.document.epoch, revision: 0, format: 'web-package' })).rejects.toThrow('Stopped')
  expect(f.current).toHaveBeenCalledTimes(1)
  expect(await f.operations.lookup('run', 'after-stop')).toBeNull()
  expect(await f.operations.lookup('run', 'direct-save-after-stop')).toBeNull()
  expect(await f.operations.lookup('run', 'direct-export-after-stop')).toBeNull()
  expect(f.glxSession).not.toHaveBeenCalled()
})

it('drains human input before delivering current GLX content while retaining edit CAS and cross-run authorization', async () => {
  const f = await fixture(), gateway = f.host.tools, { documentId } = f.document
  gateway.configureHostServices({ deliveries: f.service })
  const documents = [{ documentId, writable: [{ kind: 'document' as const }] }]
  await gateway.beginRun({ runId: 'run', actor: 'agent', documents, fileAccess: { permission: 'workspace', workspaceRoot: f.root } })
  const target = await gateway.issueTarget('run', documentId, { kind: 'document' })
  const destination = path.join(f.root, '最新.glx')
  const rename = { op: 'page.update', pageId: 'start', patch: { title: '最新内容' } }
  const edit = await gateway.execute('run', 'edit', { name: 'project.edit', input: {
    operationId: 'edit', expectedRevision: 0, operations: [rename],
  } })
  expect(edit).toMatchObject({ kind: 'read', data: { revision: 1 } })
  const session = f.host.registry.get(documentId)
  await applyProjectEditToSession(session, { operationId: 'human', expectedRevision: 1, operations: [
    { op: 'page.update', pageId: 'start', patch: { title: '人工确认' } },
  ] }, { actor: 'human' })
  expect(await gateway.execute('run', 'stale', { name: 'project.edit', input: {
    operationId: 'stale', expectedRevision: 0, operations: [rename],
  } })).toMatchObject({ kind: 'error' })
  expect(session.read().revision).toBe(2)
  f.host.setDocumentInputPreparer(async id => {
    f.host.setDocumentInputPreparer(undefined)
    await applyProjectEditToSession(f.host.registry.get(id), { operationId: 'human-confirm', expectedRevision: 2, operations: [
      { op: 'page.add', page: { id: 'next', path: 'next.html', title: '已确认第二页', width: 1280, height: 720 } },
    ] }, { actor: 'human' })
  })
  expect(await gateway.execute('run', 'save', { name: 'file.save', input: { target, destination } }))
    .toMatchObject({ kind: 'read', data: { status: 'saved', savedRevision: 3, currentRevision: 3, dirty: false } })
  expect(await gateway.execute('run', 'save-current', { name: 'file.save', input: { target } }))
    .toMatchObject({ kind: 'read', data: { status: 'saved', savedRevision: 3 } })
  const exported = path.join(f.root, '最新.html')
  expect(await gateway.execute('run', 'export', { name: 'document.export', input: { target, destination: exported } }))
    .toMatchObject({ kind: 'read', data: { status: 'written', exportedRevision: 3, currentRevision: 3 } })
  expect(await gateway.completeTaskDelivery('run', 'finish:delivery', { target, destination }, f.stop.signal))
    .toMatchObject({ kind: 'read', data: { status: 'saved', savedRevision: 3, currentRevision: 3, dirty: false } })
  expect(modelToProjectData(await readGlxModel(destination)).deck.pages.map(page => page.title)).toEqual(['人工确认', '已确认第二页'])
  expect(await fs.readFile(exported, 'utf8')).toContain('第二页')
  await gateway.beginRun({ runId: 'other-run', actor: 'agent', documents })
  expect(await gateway.completeTaskDelivery('other-run', 'foreign-target', { target }))
    .toMatchObject({ kind: 'error', code: 'invalid-target' })
  await gateway.beginRun({ runId: 'readonly-run', actor: 'agent', documents: [{ documentId, writable: [] }],
    fileAccess: { permission: 'read-only', workspaceRoot: f.root } })
  const readTarget = await gateway.issueTarget('readonly-run', documentId, { kind: 'document' })
  expect(await gateway.completeTaskDelivery('readonly-run', 'read-target', { target: readTarget }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(session.read().revision).toBe(3)
  expect(f.saveWithFact).toHaveBeenCalledTimes(3)
  expect(f.glxSession).toHaveBeenCalledTimes(1)
  for (const id of ['run', 'other-run', 'readonly-run']) await gateway.stop(id)
})
