// @vitest-environment node
import { requireWorkspaceRoot } from '../helpers/workspaceGrant'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { HostToolCoordinator, type HostToolServices } from '../../src/core/tools/HostToolServices'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { ordinaryJobCall } from '../../src/core/tools/ordinaryJobs'
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'
import type { ComputeBackend, ComputeProcessResult } from '../../src/main/workbench/compute/ComputeBackend'
import { HostArtifactDeliveryService } from '../../src/main/workbench/execution/HostArtifactDeliveryService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import type { ImageGenerationRequest } from '../../src/shared/workbench/images'
import type { ImageProviderReference } from '../../src/main/workbench/images/ImageProviderPort'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { importGlxMedia } from '../../src/main/workbench/glx/GlxInsert'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { dispatchMaterialTool, readMaterialImageSource } from '../../src/main/workbench/execution/MaterialReadTools'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { createMcpSdkClient, McpClientService } from '../../src/main/workbench/externalTools/McpClientService'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('ni02-'))
      throw new Error('Unexpected test directory')
    await fs.rm(root, { recursive: true, force: true })
  }
})
const selection: ImageModelSelection = { imageModel: 'offline-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture',
  auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }
function data(result: ToolResult): any {
  if (result.kind !== 'read') throw new Error(JSON.stringify(result))
  return result.data
}
async function fixture(pending = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ni02-recovered-')); roots.push(root)
  const bytes = await fs.readFile(path.resolve('tests/fixtures/g20M17/local-media.png'))
  const generate = vi.fn(async (request: ImageGenerationRequest, references: readonly ImageProviderReference[]) => ({ status: 'completed' as const,
    images: [{ bytes, mimeType: 'image/png', filename: 'existing.png' }], provenance: imageProvenance(request, references) }))
  const images = new ImageGenerationService({ directory: path.join(root, 'images'), provider: { generate } })
  const done: Promise<ComputeProcessResult> = pending ? new Promise(() => undefined) : Promise.resolve({
    exitCode: 0, stdout: 'ready', stderr: '', truncated: false, cancelled: false,
    outputs: [{ name: '统计 表.csv', bytes: Buffer.from('label,value\n正确,42\n') }],
  })
  // Only computation is controlled; durable job ownership, ready checks and byte integrity are real.
  const execute = vi.fn(async () => ({ done, cancel: async () => true }))
  const backend: ComputeBackend = { kind: 'pyodide', availability: async () => ({ available: true }), start: execute }
  const computeDirectory = path.join(root, 'compute')
  let compute = new ComputeJobService({ directory: computeDirectory, backend })
  const deliveries = new HostArtifactDeliveryService({ journalDirectory: path.join(root, 'deliveries'), withFileOperation: work => work() })
  const registry = new DocumentRegistry({ drivers: [], createId: () => 'unused', bindingKey: binding => binding.path,
    persistence: { async append() { throw new Error('No document writes') }, async save() { throw new Error('No document saves') } } })
  const never = (): never => { throw new Error('No document authority') }
  const services = (): HostToolServices => ({ compute, jobs: new HostJobService({ images, compute }),
    images: { selection: () => selection, run: images.run.bind(images), read: images.read.bind(images), stop: images.stop.bind(images),
      readResource: images.readResource.bind(images), readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) },
    artifacts: { lookup: (runId, operationId) => deliveries.lookup(operationId, runId),
      save: ({ grant, operationId, source, bytes: supplied, assertActive }) => deliveries.deliver({
        runId: grant.runId, operationId, workspaceRoot: requireWorkspaceRoot(grant.fileAccess), permission: grant.fileAccess!.permission,
        destination: source.destination, ...artifactDeliverySource(source),
        bytes: supplied, assertActive,
      }) },
  })
  const coordinator = new HostToolCoordinator(services(), registry,
    { resolveImage: never, active: never, ownsDocument: () => false, provideImage: never, readImage: never })
  const begin = (runId: string, permission: 'workspace' | 'read-only' = 'workspace', workspaceRoot = root) => coordinator.beginRun({
    runId, actor: 'agent', documents: [], fileAccess: { permission, workspaceRoot },
  })
  const call = async (runId: string, name: string, input: unknown): Promise<any> =>
    data(await ordinaryJobCall(coordinator, runId, `${runId}:${name}`, '', { name, input }))
  const save = async (runId: string, source: string, destination: string) =>
    data(await ordinaryJobCall(coordinator, runId, `${runId}:${destination}`, destination,
      { name: 'file.save', input: { source, destination } }))
  return { root, bytes, images, generate, coordinator, begin, call, save, execute, deliveries,
    compute: () => compute, coldCompute: () => { compute = new ComputeJobService({ directory: computeDirectory, backend }); coordinator.configure(services()) } }
}

it('reads original ready computation through verified continuation, then saves with the current grant without recomputing', async () => {
  const f = await fixture()
  await f.begin('original')
  const created = await f.call('original', 'compute.run', { code: 'result = 42' })
  const initial = await f.call('original', 'file.read', { source: 'jobs', job: created.job, waitMs: 1000 })
  expect(initial).toMatchObject({ status: 'ready', snapshot: { runId: 'original', stopped: false,
    artifacts: [{ name: '统计 表.csv', source: expect.any(String) }] } })
  expect(await f.call('original', 'compute.run', { job: created.job, cancel: true })).toMatchObject({
    status: 'ready', snapshot: { runId: 'original', stopped: false },
  })
  await f.coordinator.stop('original')
  f.coldCompute()
  const cancelled = vi.spyOn(f.compute(), 'cancel')
  await f.begin('continued')
  await expect(f.call('continued', 'file.read', { source: 'jobs', job: created.job })).rejects.toMatchObject({ code: 'job-not-authorized' })
  f.coordinator.authorizeContinuationReads('continued', ['original'])
  const status = await f.call('continued', 'file.read', { source: 'jobs', job: created.job })
  const waited = await f.call('continued', 'file.read', { source: 'jobs', job: created.job, waitMs: 0 })
  expect(waited).toMatchObject({ ...status, output: { complete: true, entries: [{ stream: 'stdout', message: 'ready' }] } })
  const listed = await f.call('continued', 'file.list', { source: 'jobs' })
  expect(listed.entries).toEqual([{ job: created.job, kind: 'compute', status: 'ready', historical: true }])
  expect(await f.call('continued', 'file.list', { source: 'jobs', query: 'delegate-' })).toMatchObject({ entries: [] })
  const first = await f.call('continued', 'file.read', { source: 'artifact', sourceId: initial.snapshot.artifacts[0].source, limit: 6 })
  expect(first).toMatchObject({ text: 'label,', nextOffset: 6, version: initial.snapshot.artifacts[0].digest })
  const rest = await f.call('continued', 'file.read', { source: 'artifact', sourceId: first.source, offset: first.nextOffset, version: first.version })
  expect(first.text + rest.text).toBe('label,value\n正确,42\n')
  await expect(f.call('continued', 'file.read', { source: 'artifact', sourceId: first.source, version: 'changed' })).rejects.toThrow('版本已变化')
  expect(await f.call('continued', 'file.read', { source: 'jobs', job: created.job, after: 0, limit: 1 }))
    .toMatchObject({ entries: [{ stream: 'stdout', message: 'ready' }], nextCursor: 1 })
  expect(status.snapshot.runId).toBe('original')
  expect(status.snapshot.artifacts[0].source).toBe(initial.snapshot.artifacts[0].source)
  const receipt = await f.save('continued', status.snapshot.artifacts[0].source, 'report.csv')
  expect(receipt).toMatchObject({ status: 'written', sourceKind: 'compute', path: path.join(f.root, 'report.csv') })
  expect(await f.deliveries.lookup('continued:report.csv', 'continued')).toEqual(receipt)
  expect(await fs.readFile(receipt.path, 'utf8')).toBe('label,value\n正确,42\n')
  await expect(f.call('continued', 'compute.run', { job: created.job, cancel: true })).rejects.toMatchObject({ code: 'job-not-authorized',
    message: '当前任务只能读取其他任务的作业（包括只读和接续访问），不能取消；取消须由原所属任务发起' })
  await f.begin('unrelated')
  expect(await f.call('unrelated', 'file.list', { source: 'jobs' })).toMatchObject({ entries: [] })
  await expect(f.call('unrelated', 'compute.run', { job: created.job, cancel: true })).rejects.toMatchObject({ code: 'job-not-authorized' })
  await expect(f.save('unrelated', status.snapshot.artifacts[0].source, 'foreign.csv')).rejects.toMatchObject({ code: 'job-not-authorized' })
  await f.begin('reader', 'read-only')
  await expect(f.call('reader', 'compute.run', { job: created.job, cancel: true })).rejects.toMatchObject({ code: 'job-not-authorized' })
  f.coordinator.authorizeContinuationReads('reader', ['original'])
  expect(await f.call('reader', 'file.read', { source: 'jobs', job: created.job })).toMatchObject({ status: 'ready' })
  await expect(f.call('reader', 'compute.run', { job: created.job, cancel: true })).rejects.toMatchObject({ code: 'job-not-authorized',
    message: '当前任务只能读取其他任务的作业（包括只读和接续访问），不能取消；取消须由原所属任务发起' })
  expect(cancelled).not.toHaveBeenCalled()
  await expect(f.save('reader', status.snapshot.artifacts[0].source, 'denied.csv')).rejects.toThrow('只读')
  await f.coordinator.stop('continued')
  await expect(f.save('continued', status.snapshot.artifacts[0].source, 'late.csv')).rejects.toThrow('停止')
  expect(await f.compute().status('original', created.job)).toMatchObject({ status: 'ready', stopped: false, runId: 'original' })
  expect(f.execute).toHaveBeenCalledOnce()
  for (const name of ['foreign.csv', 'denied.csv', 'late.csv']) await expect(fs.stat(path.join(f.root, name))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('does not recover a stopped or unfinished original computation even with same-task lineage', async () => {
  const f = await fixture(true)
  await f.begin('original')
  const created = await f.call('original', 'compute.run', { code: 'wait_for_result()' })
  await f.begin('continued')
  f.coordinator.authorizeContinuationReads('continued', ['original'])
  await expect(f.call('continued', 'file.read', { source: 'jobs', job: created.job })).rejects.toThrow('已完成成果')
  await f.coordinator.stop('original')
  await expect(f.call('continued', 'file.read', { source: 'jobs', job: created.job, waitMs: 0 })).rejects.toThrow('已完成成果')
})

it('lets read-only tasks inspect a same-workspace ready image without generation, editing, cancellation or saving', async () => {
  const f = await fixture()
  await f.begin('original')
  const created = data(await f.coordinator.invoke('original', 'ready-image', '', 'image.generate', { prompt: 'Existing offline image' }))
  await f.coordinator.stop('original')
  await f.begin('reader', 'read-only')
  const status = await f.call('reader', 'file.read', { source: 'jobs', job: created.job })
  expect(await f.call('reader', 'file.read', { source: 'jobs', job: created.job, waitMs: 0 })).toEqual(status)
  const source = status.snapshot.resources[0].source
  expect(source).toBe(created.resources[0].source)
  const preview = await f.coordinator.imagePreview('reader', { images: [source] })
  expect(data(preview)).toMatchObject({ status: 'prepared', previews: [{ resourceId: source }] })
  const prepared = await f.coordinator.prepareResultImages('reader', preview)
  expect(prepared[0]).toMatchObject({ source, mimeType: 'image/png' })
  expect(prepared[0]!.bytes.byteLength).toBe(f.bytes.byteLength)
  await expect(f.coordinator.invoke('reader', 'generate-denied', '', 'image.generate', { prompt: 'Denied' })).rejects.toThrow('只读')
  await expect(f.coordinator.invoke('reader', 'edit-denied', '', 'image.edit', { prompt: 'Denied', references: [source] })).rejects.toThrow('只读')
  await expect(f.coordinator.jobCancel('reader', { kind: 'image', jobId: created.job })).rejects.toThrow('只读')
  await expect(f.save('reader', source, 'denied.png')).rejects.toThrow('只读')
  await f.begin('foreign', 'read-only', path.join(f.root, 'other-workspace'))
  await expect(f.call('foreign', 'file.read', { source: 'jobs', job: created.job })).rejects.toThrow('工作空间')
  expect(f.generate).toHaveBeenCalledOnce()
  expect(await f.images.read(created.job)).toMatchObject({ runId: 'original', status: 'ready', stopped: false })
})

it('returns directly consumable image sources from durable lookup without rebuilding the stopped run or requesting status again', async () => {
  const f = await fixture()
  await f.begin('original')
  const created = data(await f.coordinator.invoke('original', 'lookup-ready', '', 'image.generate', { prompt: 'Existing offline image' }))
  await f.coordinator.stop('original')
  const recovered = data((await f.coordinator.lookup('original', 'lookup-ready', '', 'image.generate'))!)
  expect(recovered.resources[0].source).toBe(created.resources[0].source)
  expect(f.coordinator.runtimeCounts('original')).toMatchObject({ runs: 0, imageJobs: 0, imageResources: 0 })
  await f.begin('current')
  expect(data(await f.coordinator.imagePreview('current', { images: [recovered.resources[0].source] }))).toMatchObject({ status: 'prepared' })
  expect(await f.save('current', recovered.resources[0].source, 'lookup-result.png')).toMatchObject({ status: 'written', sourceKind: 'image' })
  expect(f.generate).toHaveBeenCalledOnce()
  expect(await f.images.read(created.job)).toMatchObject({ runId: 'original', status: 'ready', stopped: false })
})

const pageId = 'start', blockId = 'cover'
const frame = { x: 43, y: 71, w: 619, h: 311, z: 2 }
const windowStub = {} as Parameters<typeof operateGlx>[1]
const imageDocument = (host: DocumentHostService) => host.createGlx(createGlxModel({ title: '封面', files: {
  'cover.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'),
  '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [{ id: blockId, pageId, path: 'cover.svg', frame }], cameras: [], states: [] })),
} }))

// Pass the admitted original to the same desktop image command as an explicit replacement.
async function replaceImage(host: DocumentHostService, doc: DocumentSnapshot, runId: string, source: string) {
  const { filename, mimeType, bytes } = await host.tools.readImageResource(runId, doc.documentId, source)
  await operateGlx(host, windowStub, { type: 'image', documentId: doc.documentId, epoch: doc.epoch,
    baseRevision: doc.revision, pageId, blockId, change: { kind: 'replace', filename, mimeType, bytes } })
  const applied = await host.internalAPI.read(doc.documentId)
  expect(applied.undoDepth).toBe(doc.undoDepth + 1)
  expect(applied.revision).toBe(doc.revision + 1)
  const block = modelToProjectData(applied.model).canvas.blocks[0]
  expect(block).toMatchObject({ id: blockId, pageId, frame })
  expect(block.path).not.toBe('cover.svg')
  expect(applied.model.resources.assets['cover.svg']).toEqual(doc.model.resources.assets['cover.svg'])
  return { applied, path: block.path }
}

it('uses the immutable material image directory entry, respects revoked access and reopens the changed GLX cover', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ni02-material-')); roots.push(root)
  const host = new DocumentHostService(path.join(root, 'documents'))
  const attachments = new AttachmentService({ directory: path.join(root, 'attachments') })
  const original = await attachments.receiveBytes({ name: 'material.png',
    bytes: await fs.readFile(path.resolve('tests/fixtures/g20M17/local-media.png')), source: { kind: 'paste' } })
  const ids = new Set([original.id])
  host.tools.configureHostServices({ materials: {
    admit: async (_runId, sources) => { for (const source of sources) { await attachments.readSnapshot(source); ids.add(source) } },
    read: async (_runId, name, input) => ({ kind: 'read', data: (await dispatchMaterialTool(attachments, ids, name, input)).data }),
    readResource: ({ resourceId }) => readMaterialImageSource(attachments, ids, resourceId),
  } })
  const doc = await imageDocument(host)
  await host.tools.beginRun({ runId: 'material', actor: 'agent', documents: [{ documentId: doc.documentId, writable: [{ kind: 'document' }] }],
    materialIds: [original.id], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  const listed = data(await host.tools.execute('material', 'list', { name: 'file.list', input: { source: 'material', sourceId: original.id } }))
  const source = listed.representations.find((item: { kind: string }) => item.kind === 'image').source
  const cold = new DocumentHostService(path.join(root, 'cold'))
  try {
    const { applied, path: name } = await replaceImage(host, doc, 'material', source)
    expect(applied.model.resources.assets[name]!.byteLength).toBe(original.byteLength)
    ids.clear()
    await expect(replaceImage(host, applied, 'material', source)).rejects.toThrow()
    expect((await host.internalAPI.read(doc.documentId)).revision).toBe(applied.revision)
    const filename = path.join(root, 'material.glx')
    await host.internalAPI.save(doc.documentId, filename)
    const reopened = await cold.open(filename)
    expect(modelToProjectData(reopened.model).canvas.blocks[0].path).toBe(name)
    expect(reopened.model.resources.assets[name]!.byteLength).toBe(original.byteLength)
  } finally { await host.tools.stop('material'); await closeTestDocuments(cold); await closeTestDocuments(host) }
})

it('imports authorized media originals and retains manual placement and both video streams through replacement and reopen', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ni02-video-')); roots.push(root)
  const host = new DocumentHostService(path.join(root, 'documents'))
  for (const name of ['motion.webm', 'motion-blue.webm']) await fs.copyFile(path.resolve('tests/fixtures/r18CommonTasks/materials', name), path.join(root, name))
  const cold = new DocumentHostService(path.join(root, 'cold'))
  const doc = await host.createGlx(createGlxModel({ title: '原视频导入' }))
  const session = host.registry.get(doc.documentId)
  const scope = { documentId: doc.documentId, epoch: doc.epoch }
  const importVideo = async (name: string) => {
    const file = await host.agentFiles.readAuthorizedFile({ runId: 'video', workspaceRoot: root, permission: 'workspace' }, name)
    return importGlxMedia(session, file.path, { epoch: doc.epoch, baseRevision: session.read().revision, pageId })
  }
  try {
    const first = await importVideo('motion.webm')
    const original = modelToProjectData(first.model).canvas.blocks[0]
    await operateGlx(host, windowStub, { type: 'project', ...scope, baseRevision: first.revision, operations: [
      { op: 'block.move', blockId: original.id, x: frame.x, y: frame.y, z: frame.z },
      { op: 'block.resize', blockId: original.id, w: frame.w, h: frame.h },
    ] })
    const second = await importVideo('motion-blue.webm')
    const [placed, replacement] = modelToProjectData(second.model).canvas.blocks
    expect(placed.frame).toEqual(frame)
    expect(replacement.path).not.toBe(original.path)
    await operateGlx(host, windowStub, { type: 'project', ...scope, baseRevision: second.revision, operations: [
      { op: 'block.remove', blockId: replacement.id }, { op: 'block.remove', blockId: placed.id },
      { op: 'block.place', block: { ...placed, path: replacement.path } },
    ] })
    expect(session.read().undoDepth).toBe(second.undoDepth + 1)
    const filename = path.join(root, 'video.glx')
    await host.internalAPI.save(doc.documentId, filename)
    const reopened = await cold.open(filename)
    expect(modelToProjectData(reopened.model).canvas.blocks).toEqual([{ ...placed, path: replacement.path }])
    const media = reopened.model.resources.glx!.media
    expect(media[original.path]).toMatchObject({ size: 4021, mime: 'video/webm' })
    expect(media[replacement.path]).toMatchObject({ size: 4044, mime: 'video/webm' })
    await cold.tools.beginRun({ runId: 'page', actor: 'agent', documents: [
      { documentId: reopened.documentId, writable: [{ kind: 'course-surface', surfaceId: pageId }] },
    ] })
    try {
      const frozen = await cold.tools.prepareTaskTargetInputs('page', { path: 'index.html' })
      expect(frozen.context.inputs.media).toEqual([{ projectPath: replacement.path, size: 4044,
        mimeType: 'video/webm', access: 'metadata-only' }])
      expect(frozen.sources.map(item => item.name)).toEqual(['__task_target/index.html'])
      expect(JSON.stringify(frozen.context)).not.toContain(media[replacement.path].storageRef)
    } finally { await cold.tools.stop('page') }
  } finally { await closeTestDocuments(cold); await closeTestDocuments(host) }
})

it('applies the source recovered by actual MCP success lookup without replay and retains its run boundary', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ni02-mcp-')); roots.push(root)
  const bytes = await fs.readFile(path.resolve('tests/fixtures/g20M17/local-media.png'))
  const server = new Server({ name: 'media-fixture', version: '1.0' }, { capabilities: { tools: {} } })
  const client = createMcpSdkClient(), [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'image', inputSchema: { type: 'object' as const } }] }))
  const remoteCalls = vi.fn(async () => ({ content: [{ type: 'image' as const, data: bytes.toString('base64'), mimeType: 'image/png' }] }))
  server.setRequestHandler(CallToolRequestSchema, remoteCalls)
  await server.connect(serverTransport); await client.connect(clientTransport)
  const mcp = new McpClientService({ connection: { namespace: 'fixture',
    transport: { kind: 'streamable-http', endpoint: 'https://example.test/mcp' }, tools: [{ name: 'image', effect: 'read' }] },
    connect: async () => ({ listTools: (params, options) => client.listTools(params, options),
      callTool: async (params, _schema, options) => {
        const result = await client.callTool(params, undefined, options)
        if (!Array.isArray(result.content)) throw new Error('MCP fixture returned no content')
        return { content: result.content, structuredContent: result.structuredContent, isError: result.isError === true }
      }, close: () => client.close() }) })
  const host = new DocumentHostService(path.join(root, 'documents'))
  host.tools.configureHostServices({ mcp, beginRun: async grant => mcp.beginRun(grant.runId, { allowedTools: ['image'], writeAllowed: false }),
    stopRun: runId => mcp.stopRun(runId) })
  try {
    const doc = await imageDocument(host)
    for (const runId of ['mcp', 'unrelated']) await host.tools.beginRun({ runId, actor: 'agent',
      documents: [{ documentId: doc.documentId, writable: [{ kind: 'document' }] }], fileAccess: { permission: 'workspace', workspaceRoot: root } })
    const call = { name: 'mcp.invoke', input: { name: 'mcp.fixture.image', arguments: {} } } as const
    const response = data(await host.tools.execute('mcp', 'remote', call))
    expect(response.content[0].source).toBe(`mcp:${response.content[0].resourceId}`)
    // Simulate checking a lost reply: lookup reads the owner's committed response, without invoking the tool again.
    const recovered = data((await host.tools.lookup('mcp', 'remote', call))!)
    const source = recovered.content[0].source
    expect(source).toBe(response.content[0].source)
    expect(await host.tools.lookup('unrelated', 'remote', call)).toBeNull()
    const { applied, path: name } = await replaceImage(host, doc, 'mcp', source)
    expect(Buffer.from(applied.model.resources.assets[name]!)).toEqual(bytes)
    await expect(replaceImage(host, applied, 'unrelated', source)).rejects.toThrow()
    expect((await host.internalAPI.read(doc.documentId)).revision).toBe(applied.revision)
    expect(remoteCalls).toHaveBeenCalledOnce()
  } finally {
    await host.tools.stop('mcp'); await host.tools.stop('unrelated')
    await closeTestDocuments(host)
    await mcp.endRun('mcp'); await mcp.endRun('unrelated'); await server.close()
  }
})
