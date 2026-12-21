// @vitest-environment node
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ImageResultsDesktopService } from '../../src/main/workbench/images/ImageResultsDesktopService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { committedFact, serviceToolOutcome } from '../../src/core/tools/modelToolResult'
import * as imagePreparation from '../../src/main/workbench/admittedImageResource'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import type { ToolResult } from '../../src/shared/workbench/tools'

const evidence = path.resolve(process.env.AI_SCRATCH ?? 'output', 'repair-image-composition')
const selection: ImageModelSelection = { imageModel: 'controlled-png-no-network', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture',
  auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }
type ImageResult = { job: string; status: string; stopped?: boolean;
  resources: { resource?: string; source: string; resourceId: string }[];
  generation?: { status: string }; application?: { status: string; code?: string; reason?: string; receipt?: { operationId: string } };
  save?: { status: string } }
function read(result: ToolResult): ImageResult {
  if (result.kind !== 'read') throw new Error(JSON.stringify(result))
  return result.data as ImageResult
}
function jobSnapshot(result: ToolResult): ImageResult {
  if (result.kind !== 'read') throw new Error(JSON.stringify(result))
  const data = result.data as { kind: string; snapshot: ImageResult }
  expect(data.kind).toBe('image')
  return data.snapshot
}
const project = (snapshot: DocumentSnapshot) => modelToProjectData(snapshot.model)
async function record(name: string, value: unknown) {
  await fs.mkdir(evidence, { recursive: true })
  await fs.writeFile(path.join(evidence, `${name}.json`), JSON.stringify(value, null, 2), 'utf8')
}
async function fixture(withImage = false, deferred = false, background = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'software-image-composition-'))
  const png = async (color: string, width: number, height: number) => new Uint8Array(await sharp({ create: {
    width, height, channels: 4, background: color,
  } }).png().toBuffer())
  const original = await png('#336699', 12, 8), generated = await png('#e6a02b', 32, 24)
  const frame = { w: 312, h: 208, x: 73, y: 91, z: 1 }
  const blocks = [
    { id: 'picture', pageId: 'start', path: 'files/original.png', shared: true, groupId: 'pair', frame },
    { id: 'neighbor', pageId: 'start', path: 'files/original.png', shared: true, groupId: 'pair', frame: { w: 100, h: 70, x: 550, y: 80, z: 2 } },
  ]
  const documents = new DocumentHostService(path.join(root, 'documents'))
  const initial = await documents.createGlx(createGlxModel({ title: '图片自动组合验收', files: withImage ? {
    'files/original.png': original,
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] })),
  } : {} }))
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  let calls = 0
  const references: Uint8Array[][] = []
  const images = new ImageGenerationService({ directory: path.join(root, 'images'), provider: { async generate(request, refs) {
    calls++; references.push(refs.map(ref => Uint8Array.from(ref.bytes))); entered()
    if (deferred) await gate
    return { status: 'completed', images: [{ bytes: generated, mimeType: 'image/png', filename: 'generated.png' }], provenance: imageProvenance(request, refs) }
  } } })
  const gateway = documents.tools
  gateway.configureHostServices({ jobs: new HostJobService({ images }),
    images: { selection: () => selection, run: background ? images.start.bind(images) : images.run.bind(images), read: images.read.bind(images),
    stop: images.stop.bind(images), readResource: images.readResource.bind(images), readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) } })
  await gateway.beginRun({ runId: 'author', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  const page = await gateway.issueTarget('author', initial.documentId, { kind: 'course-surface', surfaceId: 'start' })
  const picture = withImage ? await gateway.issueTarget('author', initial.documentId,
    { kind: 'course-instance', surfaceId: 'start', instanceId: 'picture' }) : undefined
  let sequence = 0
  const call = (name: string, input: unknown, id = `call-${++sequence}`) => gateway.execute('author', id, { name, input })
  const current = () => documents.internalAPI.read(initial.documentId)
  const movePicture = async (x: number, y: number) => applyProjectEditToSession(documents.registry.get(initial.documentId), {
    operationId: `human-${++sequence}`, expectedRevision: (await current()).revision, operations: [{ op: 'block.move', blockId: 'picture', x, y }],
  }, { actor: 'human' })
  const history = async (type: 'undo' | 'redo') => {
    const snapshot = await current()
    return documents.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
      actor: 'human', operationId: `${type}-${++sequence}`, mutation: { type } })
  }
  const persist = async (filename: string) => {
    await fs.mkdir(evidence, { recursive: true })
    const saved = path.join(root, filename)
    await documents.internalAPI.save(initial.documentId, saved)
    const cold = new DocumentHostService(path.join(root, 'cold'))
    try {
      await fs.copyFile(saved, path.join(evidence, filename))
      return await cold.internalAPI.open(saved)
    } finally { await closeTestDocuments(cold) }
  }
  const cleanup = async () => {
    release(); await gateway.stop('author'); await closeTestDocuments(documents)
    const resolved = path.resolve(root), allowed = path.resolve(os.tmpdir()) + path.sep
    if (!resolved.startsWith(allowed)) throw new Error('Fixture cleanup escaped temp directory')
    await fs.rm(resolved, { recursive: true, force: true })
  }
  return { root, original, generated, initial, frame, documents, images, gateway, page, picture, call, current, movePicture, history, persist,
    started, release, calls: () => calls, references, cleanup }
}

it('keeps ordinary target-bound generation as a candidate without a document or History write', async () => {
  const f = await fixture()
  try {
    const result = read(await f.call('image.generate', { target: f.page, prompt: '只生成候选' }))
    expect(result.status).toBe('ready'); expect(result.resources).toHaveLength(1)
    expect(result.application).toBeUndefined()
    const after = await f.current()
    expect(after.revision).toBe(f.initial.revision); expect(after.undoDepth).toBe(0)
    expect(after.model).toEqual(f.initial.model); expect(f.calls()).toBe(1)
    await record('candidate', { result, documentRevision: after.revision, undoDepth: after.undoDepth, providerCalls: f.calls() })
  } finally { await f.cleanup() }
})

it('automatically inserts once, replays without generation or application, and survives undo, redo, save and cold open', async () => {
  const f = await fixture()
  try {
    const input = { prompt: '生成并插入原页面', application: { mode: 'insert', target: f.page } }
    const result = read(await f.call('image.generate', input, 'insert-once'))
    expect(result).toMatchObject({ status: 'ready', generation: { status: 'ready' }, application: { status: 'applied' }, save: { status: 'not_requested' } })
    const applied = await f.current(), model = project(applied)
    expect(applied.revision).toBe(f.initial.revision + 1); expect(applied.undoDepth).toBe(1)
    expect(model.canvas.blocks).toHaveLength(1)
    const block = model.canvas.blocks[0]
    expect(block.pageId).toBe('start')
    const assetId = block.path
    expect((await sharp(applied.model.resources.assets[assetId]).metadata())).toMatchObject({ format: 'png', width: 32, height: 24 })
    expect(read(await f.call('image.generate', input, 'insert-once')).application).toEqual(result.application)
    const observed = await f.call('file.read', { source: 'jobs', job: result.job })
    expect(jobSnapshot(observed).application).toEqual(result.application)
    expect(committedFact('file.read', observed)).toMatchObject({ documentId: f.initial.documentId, revision: applied.revision })
    expect((await f.current()).revision).toBe(applied.revision); expect(f.calls()).toBe(1)
    expect(await f.history('undo')).toMatchObject({ status: 'applied' })
    expect((await f.current()).model).toEqual(f.initial.model)
    expect(await f.history('redo')).toMatchObject({ status: 'applied' })
    expect((await f.current()).model).toEqual(applied.model)
    const final = await f.current()
    const cold = await f.persist('auto-insert.glx')
    expect(cold.model).toEqual(final.model)
    const decoded = await sharp(cold.model.resources.assets[assetId]).raw().toBuffer({ resolveWithObject: true })
    expect(decoded.info).toMatchObject({ width: 32, height: 24 }); expect(Array.from(decoded.data.subarray(0, 3))).toEqual([230, 160, 43])
    await record('insert', { result, appliedRevision: applied.revision, appliedUndoDepth: applied.undoDepth, finalRevision: final.revision,
      coldRevision: cold.revision, block, assetId, decoded: decoded.info, providerCalls: f.calls() })
  } finally { await f.cleanup() }
})

it('automatically applies an image edit to its original full target while preserving authored display, frame, identity and neighbor', async () => {
  const f = await fixture(true)
  try {
    const before = project(f.initial), old = before.canvas.blocks[0]
    const result = read(await f.call('image.edit', { prompt: '只替换来源', references: [f.picture],
      application: { mode: 'replace', target: f.picture } }))
    expect(result).toMatchObject({ status: 'ready', application: { status: 'applied' }, save: { status: 'not_requested' } })
    expect(f.references).toHaveLength(1); expect(f.references[0]).toHaveLength(1)
    expect((await sharp(f.references[0][0]).metadata()).width).toBe(12)
    const after = await f.current(), model = project(after), replaced = model.canvas.blocks[0]
    expect(after.undoDepth).toBe(1); expect(after.revision).toBe(f.initial.revision + 1)
    expect({ ...replaced, path: old.path }).toEqual(old)
    expect(replaced.path).not.toBe(old.path)
    expect(model.canvas.blocks).toEqual([replaced, before.canvas.blocks[1]])
    expect(await sharp(after.model.resources.assets[old.path]).metadata()).toMatchObject({ width: 12, height: 8 })
    expect(await sharp(after.model.resources.assets[replaced.path]).metadata()).toMatchObject({ width: 32, height: 24 })
    expect(await f.history('undo')).toMatchObject({ status: 'applied' }); expect((await f.current()).model).toEqual(f.initial.model)
    expect(await f.history('redo')).toMatchObject({ status: 'applied' }); expect((await f.current()).model).toEqual(after.model)
    const final = await f.current(), cold = await f.persist('auto-replace.glx')
    expect(cold.model).toEqual(final.model)
    await record('replace', { result, beforeBlock: old, afterBlock: replaced, neighbor: model.canvas.blocks[1],
      appliedRevision: after.revision, appliedUndoDepth: after.undoDepth, coldRevision: cold.revision, providerCalls: f.calls() })
  } finally { await f.cleanup() }
})

it('retains a ready candidate when a human changes the same target during generation, without retrying or overwriting, and allows explicit fresh application', async () => {
  const f = await fixture(true, true)
  try {
    const pending = f.call('image.generate', { prompt: '替换原图片但保全人工后续改动', application: { mode: 'replace', target: f.picture } })
    await f.started
    const humanFrame = { ...f.frame, x: 900, y: 440 }
    expect(await f.movePicture(humanFrame.x, humanFrame.y)).toMatchObject({ status: 'applied' })
    const manual = await f.current(); f.release()
    const result = read(await pending)
    expect(result).toMatchObject({ status: 'ready', generation: { status: 'ready' }, application: { status: 'not_applied' }, save: { status: 'not_requested' } })
    expect(result.application?.reason).toBeTruthy(); expect(result.resources).toHaveLength(1)
    expect((await f.current()).model).toEqual(manual.model); expect((await f.current()).undoDepth).toBe(1)
    const observed = await f.call('file.read', { source: 'jobs', job: result.job })
    expect(jobSnapshot(observed).resources[0].resourceId).toBe(result.resources[0].resourceId)
    expect(serviceToolOutcome('file.read', observed)).toMatchObject({ status: 'failed', message: result.application?.reason })
    expect((await f.current()).model).toEqual(manual.model); expect(f.calls()).toBe(1)
    const conversations = new ConversationStore({ directory: path.join(f.root, 'conversations') })
    const owner = { workspaceId: 'workspace', conversationId: 'chat', runId: 'author', jobId: result.job }
    await conversations.registerWorkspace({ workspaceId: owner.workspaceId, rootPath: f.root, managed: false, authorization: 'user-selected' })
    const conversation = await conversations.createConversation({ workspaceId: owner.workspaceId, conversationId: owner.conversationId })
    await conversations.updateConversation({ ...owner, expectedRevision: conversation.revision,
      patch: { runIndex: { builtinRunIds: [], externalRunIds: [owner.runId], externalPortIds: [] } } })
    const events = new ExecutionEventStore({ directory: path.join(f.root, 'events') })
    const service = new ImageResultsDesktopService({ directory: path.join(f.root, 'actions'), images: f.images, documents: f.documents, selection: () => selection,
      execution: { conversations, events, runs: new ExecutionRunStore(path.join(f.root, 'runs')), appendExternalEvent: async input => { await events.append(input) } } })
    try {
      expect(await service.operate({ type: 'apply', ...owner, actionId: crypto.randomUUID(), resourceId: result.resources[0].resourceId,
        target: { documentId: manual.documentId, epoch: manual.epoch, revision: manual.revision, label: '已移动图片',
          address: { kind: 'glx-block', pageId: 'start', blockId: 'picture' } } })).toMatchObject({ status: 'applied' })
    } finally { await service.flush(); service.dispose() }
    const final = await f.current(), picture = project(final).canvas.blocks[0]
    expect(final.undoDepth).toBe(2); expect(picture.frame).toEqual(humanFrame)
    expect(picture.path).not.toBe('files/original.png'); expect(f.calls()).toBe(1)
    await record('manual-conflict', { result, manualRevision: manual.revision, manualBlock: project(manual).canvas.blocks[0],
      finalRevision: final.revision, finalUndoDepth: final.undoDepth, finalBlock: picture, providerCalls: f.calls() })
  } finally { await f.cleanup() }
})

it('uses the original authorization for a background image even when the later job read has a fresh lease', async () => {
  const f = await fixture(false, true, true)
  try {
    const started = read(await f.call('image.generate', { prompt: '保留旧任务边界', application: { mode: 'insert', target: f.page } }))
    expect(started.application?.status).toBe('pending')
    await f.started
    await f.gateway.withWriteTaskBarrier([f.initial.documentId], () => undefined)
    f.release()
    await vi.waitFor(async () => expect((await f.images.read(started.job)).status).toBe('ready'))
    const status = jobSnapshot(await f.call('file.read', { source: 'jobs', job: started.job }))
    expect(status).toMatchObject({ status: 'ready', application: { status: 'not_applied', code: 'run-stopped' } })
    expect((await f.current()).model).toEqual(f.initial.model)
    expect(f.calls()).toBe(1)
  } finally { await f.cleanup() }
})

it('preserves the immutable late image source after Stop without restoring write authority or writing the document', async () => {
  const f = await fixture(false, true)
  try {
    const pending = f.call('image.generate', { prompt: '停止后保留晚到候选', application: { mode: 'insert', target: f.page } })
    await f.started; await f.gateway.stop('author'); f.release()
    const stopped = await pending
    expect(stopped).toMatchObject({ kind: 'error', code: 'run-stopped' })
    expect(await f.call('image.generate', { prompt: '不要恢复写入权限', application: { mode: 'insert', target: f.page } }))
      .toMatchObject({ kind: 'error', code: 'run-stopped' })
    const [late] = await f.images.list()
    expect(late.resources).toHaveLength(1)
    expect(late).toMatchObject({ status: 'unapplied', stopped: true })
    const bytes = await f.images.readResource(late.resources[0].resourceId)
    expect((await sharp(bytes.bytes).metadata())).toMatchObject({ width: 32, height: 24 })
    expect((await f.current()).model).toEqual(f.initial.model); expect((await f.current()).undoDepth).toBe(0); expect(f.calls()).toBe(1)
    await record('stopped-late', { stopped, late, documentRevision: (await f.current()).revision, undoDepth: (await f.current()).undoDepth, providerCalls: f.calls() })
  } finally { await f.cleanup() }
})

it('another run querying the same ready image during preparation cannot apply or overwrite its author run application', async () => {
  let enterPreparation!: () => void, releasePreparation!: () => void
  const preparing = new Promise<void>(resolve => { enterPreparation = resolve })
  const held = new Promise<void>(resolve => { releasePreparation = resolve })
  const originalPrepare = imagePreparation.prepareImageResource
  let imagePreparations = 0
  const spy = vi.spyOn(imagePreparation, 'prepareImageResource').mockImplementation(async (input, createId) => {
    // Generation admission uses generated.png. Hold the original run's immutable candidate
    // admission so another run's ready-status query arrives before its automatic application.
    if (input.filename.startsWith('image_')) {
      imagePreparations++
      if (imagePreparations === 1) { enterPreparation(); await held }
    }
    return originalPrepare(input, createId)
  })
  const f = await fixture(true)
  let pending: Promise<ToolResult> | undefined
  try {
    pending = f.call('image.generate', { prompt: '原任务生成并应用，另一任务只查询', application: { mode: 'replace', target: f.picture } }, 'author-owner')
    await preparing
    const job = (await f.images.list())[0]
    expect(job.status).toBe('ready')
    expect((await f.current()).revision).toBe(f.initial.revision)
    const lookup = { name: 'file.read', input: { source: 'jobs', job: job.jobId } }
    const diagnostic = await f.call('file.read', { ...lookup.input, detail: 'diagnostic' })
    expect(jobSnapshot(diagnostic).application).toBeUndefined()
    expect(committedFact('file.read', diagnostic)).toBeNull()
    expect(imagePreparations).toBe(1)
    await f.gateway.beginRun({ runId: 'unrelated', actor: 'agent', documents: [],
      fileAccess: { permission: 'read-only', workspaceRoot: f.root } })
    expect(await f.gateway.execute('unrelated', 'observe-ready', lookup)).toMatchObject({ kind: 'error' })
    await f.gateway.beginRun({ runId: 'readonly', actor: 'agent', documents: [{ documentId: f.initial.documentId, writable: [] }],
      fileAccess: { permission: 'read-only', workspaceRoot: f.root } })
    const readonly = jobSnapshot(await f.gateway.execute('readonly', 'observe-ready', lookup))
    expect(readonly.resources).toHaveLength(1)
    expect(readonly.application).toBeUndefined()
    await f.gateway.beginRun({ runId: 'observer', actor: 'agent', documents: [{ documentId: f.initial.documentId,
      writable: [{ kind: 'course-instance', surfaceId: 'start', instanceId: 'neighbor' }] }],
      fileAccess: { permission: 'read-only', workspaceRoot: f.root } })
    const observer = jobSnapshot(await f.gateway.execute('observer', 'observe-ready', lookup))
    expect(observer.status).toBe('ready'); expect(observer.resources).toHaveLength(1)
    expect(observer.application?.status).not.toBe('not_applied')
    expect(observer.application?.code).toBeUndefined()
    expect((await f.current()).model).toEqual(f.initial.model); expect((await f.current()).undoDepth).toBe(0)
    releasePreparation()
    const author = read(await pending)
    expect(author).toMatchObject({ status: 'ready', application: { status: 'applied' } })
    const applied = await f.current()
    expect(applied.revision).toBe(f.initial.revision + 1); expect(applied.undoDepth).toBe(1)
    expect(project(applied).canvas.blocks.map(block => block.id)).toEqual(['picture', 'neighbor'])
    expect(project(applied).canvas.blocks[0].path).not.toBe('files/original.png')
    expect(project(applied).canvas.blocks[1]).toEqual(project(f.initial).canvas.blocks[1])
    expect(jobSnapshot(await f.call('file.read', lookup.input)).application).toEqual(author.application)
    const observedComplete = jobSnapshot(await f.gateway.execute('observer', 'observe-complete', lookup))
    expect(observedComplete.application).toBeUndefined()
    expect(imagePreparations).toBe(1)
    expect((await f.current()).revision).toBe(applied.revision); expect(f.calls()).toBe(1)
    await record('readonly-status-owner', { readonly, observer, author, observedComplete, imagePreparations,
      appliedRevision: applied.revision, undoDepth: applied.undoDepth, providerCalls: f.calls() })
  } finally {
    releasePreparation(); await pending
    await f.gateway.stop('unrelated').catch(() => undefined)
    await f.gateway.stop('readonly').catch(() => undefined)
    await f.gateway.stop('observer').catch(() => undefined)
    await f.cleanup(); spy.mockRestore()
  }
})
