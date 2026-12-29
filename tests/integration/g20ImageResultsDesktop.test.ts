// @vitest-environment node
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterEach, expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { ImageResultsDesktopService } from '../../src/main/workbench/images/ImageResultsDesktopService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { ImageModelSelection, ImageGenerationRequest } from '../../src/shared/workbench/images'
import type { ImageResultView, WorkspaceImageChoice } from '../../src/shared/workbench/imageResultsDesktop'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { acpImageResult, receiveAcpImage } from '../../src/main/workbench/external/acp/AcpImageResult'

const roots: string[] = [], services: ImageResultsDesktopService[] = [], hosts: DocumentHostService[] = []
function host(directory: string) {
  const documents = new DocumentHostService(directory)
  hosts.push(documents)
  return documents
}
afterEach(async () => {
  for (const service of services.splice(0)) { await service.flush(); service.dispose() }
  for (const documents of hosts.splice(0)) await closeTestDocuments(documents)
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})
const selection: ImageModelSelection = { imageModel: 'fixture-image', connection: { id: 'connection', revision: 1, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture', auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'subscription' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } } }
async function fixture(waitForEditorStop = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-image-results-')); roots.push(root)
  const documents = host(path.join(root, 'documents'))
  const snapshot = await documents.createGlx(createGlxModel({ title: 'Image results' }))
  const page = modelToProjectData(snapshot.model).deck.pages[0]!
  const conversations = new ConversationStore({ directory: path.join(root, 'conversations') })
  await conversations.registerWorkspace({ workspaceId: 'workspace', rootPath: root, managed: false, authorization: 'user-selected' })
  const conversation = await conversations.createConversation({ workspaceId: 'workspace', conversationId: 'conversation' })
  await conversations.updateConversation({ workspaceId: 'workspace', conversationId: 'conversation', expectedRevision: conversation.revision, patch: { runIndex: { builtinRunIds: [], externalRunIds: ['external-run'], externalPortIds: [] } } })
  await conversations.createConversation({ workspaceId: 'workspace', conversationId: 'other' })
  const runs = new ExecutionRunStore(path.join(root, 'runs')), events = new ExecutionEventStore({ directory: path.join(root, 'events') })
  const original = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#abcdff' } }).png().toBuffer()
  const edited = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#cc8800' } }).png().toBuffer()
  const requests: ImageGenerationRequest[] = [], references: Uint8Array[][] = []
  let release: (() => void) | undefined, entered: (() => void) | undefined
  const images = new ImageGenerationService({ directory: path.join(root, 'images'), resolveReference: (runId, documentId, resource) => documents.tools.readImageResource(runId, documentId, resource), provider: { async generate(request, refs, options) {
    requests.push(request); references.push(refs.map(ref => ref.bytes))
    if (waitForEditorStop && request.operation === 'edit') {
      entered?.()
      await new Promise<void>(resolve => options!.signal!.addEventListener('abort', () => resolve(), { once: true }))
      return { status: 'failed', failure: { outcome: 'unknown', kind: 'aborted', code: 'stopped', message: '已停止' }, provenance: imageProvenance(request, refs) }
    }
    if (request.jobId === 'late') { entered?.(); await new Promise<void>(resolve => { release = resolve }) }
    return { status: 'completed', images: [{ bytes: request.operation === 'edit' ? edited : original, mimeType: 'image/png', filename: 'image.png' }], provenance: imageProvenance(request, refs) }
  } } })
  const options = { directory: path.join(root, 'actions'), images, documents, execution: { conversations, runs, events, appendExternalEvent: async (input: Parameters<typeof events.append>[0]) => { await events.append(input) } }, selection: async () => ({ ...selection, imageModel: 'current-edit-model' }) }
  const service = new ImageResultsDesktopService(options); services.push(service)
  const owner = { workspaceId: 'workspace', conversationId: 'conversation', runId: 'external-run', jobId: 'original' }
  const request = (jobId: string): ImageGenerationRequest => ({ jobId, runId: owner.runId, documentId: snapshot.documentId, operation: 'generate', prompt: 'fixture', selection })
  const generated = await images.run(request('original'))
  return { root, options, service, conversations, documents, snapshot, page, images, events, original, edited, requests, references, owner, request, resourceId: generated.resources[0]!.resourceId,
    waitForLate: () => new Promise<void>(resolve => { entered = resolve }), release: () => release!() }
}

it('composes the painted area of an editor snapshot before preview, reuses the receipt and never commits the document', async () => {
  const h = await fixture()
  const { documentId, revision } = h.snapshot, workspaceId = h.owner.workspaceId
  const { conversationId } = await h.conversations.createConversation({ workspaceId, element: { kind: 'element', documentId, label: '插图' } })
  const mask = await sharp({ create: { width: 16, height: 24, channels: 4, background: '#fff' } })
    .extend({ left: 16, background: '#000' }).png().toBuffer()
  const input = { type: 'from-editor', workspaceId, conversationId, actionId: crypto.randomUUID(), documentId,
    route: { connectionId: 'connection', connectionRevision: 1, model: 'current-edit-model' },
    mode: 'remove', image: h.original, mask, prompt: '擦掉选区里的字', quality: 'medium' }
  const result = await h.service.operate(input) as ImageResultView
  expect(result.job.status).toBe('ready')
  expect(h.requests.at(-1)).toMatchObject({ operation: 'edit', selection: { imageModel: 'current-edit-model' }, output: { quality: 'medium' } })
  expect(h.references.at(-1)).toHaveLength(2)
  const owner = { workspaceId, conversationId, jobId: result.job.jobId, runId: result.runId, resourceId: result.job.resources[0]!.resourceId }
  const output = await h.service.preview(owner)
  const pixels = await sharp(output.bytes).removeAlpha().raw().toBuffer()
  expect([...pixels.subarray(0, 3)]).toEqual([171, 205, 255])
  expect([...pixels.subarray(-3)]).toEqual([204, 136, 0])
  await expect(h.service.preview({ ...owner, conversationId: 'other' })).rejects.toThrow()
  await expect(h.service.operate(input)).resolves.toMatchObject({ job: { jobId: result.job.jobId } })
  await expect(h.service.operate({ ...input, image: h.edited })).rejects.toThrow('同一操作编号')
  await expect(h.service.operate({ ...input, actionId: crypto.randomUUID(), mask: h.edited, route: { ...input.route, model: 'outdated' } })).rejects.toThrow('设置已变化')
  expect((await h.documents.registry.get(documentId).drain()).revision).toBe(revision)
  expect(h.requests).toHaveLength(2)
})

it('stops an in-flight editor job when its document-scoped conversation closes', async () => {
  const h = await fixture(true), workspaceId = h.owner.workspaceId, documentId = h.snapshot.documentId
  const { conversationId } = await h.conversations.createConversation({ workspaceId, element: { kind: 'element', documentId, label: '插图' } })
  const entered = h.waitForLate()
  const result = h.service.operate({ type: 'from-editor', workspaceId, conversationId, documentId, actionId: crypto.randomUUID(),
    route: { connectionId: 'connection', connectionRevision: 1, model: 'current-edit-model' },
    mode: 'style', image: h.original, quality: 'medium', prompt: '水彩' })
  await entered
  await h.service.prepareConversationDeletion({ workspaceId, conversationId, runIds: [] })
  await expect(result).resolves.toMatchObject({ job: { stopped: true, resources: [] } })
  expect(h.requests).toHaveLength(2)
})

it('extends the canvas around the original, derives transparency from a matte and generates from context without sending pixels', async () => {
  const h = await fixture(), workspaceId = h.owner.workspaceId, documentId = h.snapshot.documentId
  const { conversationId } = await h.conversations.createConversation({ workspaceId, element: { kind: 'element', documentId, label: '插图' } })
  async function render(mode: 'generate' | 'expand' | 'cutout') {
    const result = await h.service.operate({ type: 'from-editor', workspaceId, conversationId, documentId, actionId: crypto.randomUUID(),
      route: { connectionId: 'connection', connectionRevision: 1, model: 'current-edit-model' },
      mode, image: mode === 'generate' ? undefined : h.original, expandPercent: 25, quality: 'auto', prompt: '海报' }) as ImageResultView
    expect(result.job.status).toBe('ready')
    return h.service.preview({ workspaceId, conversationId, runId: result.runId, jobId: result.job.jobId, resourceId: result.job.resources[0]!.resourceId })
  }
  const expanded = await render('expand')
  expect(expanded).toMatchObject({ width: 48, height: 36 })
  const pixels = await sharp(expanded.bytes).removeAlpha().raw().toBuffer()
  expect([...pixels.subarray(0, 3)]).toEqual([204, 136, 0])
  const center = (48 * 18 + 24) * 3
  expect([...pixels.subarray(center, center + 3)]).toEqual([171, 205, 255])
  const matte = await sharp((await render('cutout')).bytes).raw().toBuffer()
  expect([...matte.subarray(0, 3)]).toEqual([171, 205, 255])
  expect(matte[3]).toBeGreaterThan(0)
  expect(matte[3]).toBeLessThan(255)
  await render('generate')
  expect(h.references.at(-1)).toEqual([])
  expect(h.requests.at(-1)).toMatchObject({ operation: 'generate', prompt: expect.stringContaining('海报') })
})

it('takes an Agent picture from reply bytes or an explicit local file and reuses the verified original without another image job', async () => {
  const h = await fixture()
  const { pathToFileURL } = await import('node:url')
  const bytes = await fs.readFile('tests/fixtures/g20M17/local-media.png')
  const filename = path.join(h.root, '春游.png')
  await fs.writeFile(filename, bytes)
  const options = { root: h.root, cwd: h.root, images: h.images, assertActive() {},
    readFile: (name: string) => h.documents.agentFiles.readAuthorizedFile({ runId: 'agent', workspaceRoot: h.root, permission: 'read-only' }, name) }
  const link = { type: 'resource_link', uri: pathToFileURL(filename).href }
  const resourceId = await receiveAcpImage(acpImageResult(link)!, options)
  await fs.unlink(filename)
  expect(await receiveAcpImage(acpImageResult({ type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' })!, options)).toBe(resourceId)
  await expect(receiveAcpImage(acpImageResult({ ...link, uri: 'https://example.com/photo.png' })!, options)).rejects.toThrow('本地图片')
  await expect(receiveAcpImage(acpImageResult({ type: 'image', data: 'AA==', mimeType: 'image/png' })!, options)).rejects.toThrow()
  const choices = await h.service.operate({ type: 'choices', workspaceId: 'workspace' }) as WorkspaceImageChoice[]
  const native = choices.filter(choice => choice.kind === 'agent')
  expect(native).toHaveLength(1)
  expect(native[0]).toMatchObject({ source: { title: '春游.png', kind: 'agent-result' }, ref: { resourceId } })
  const result = await h.service.operate({ type: 'read-choice', ref: native[0]!.ref, thumbnail: false }) as { bytes: Uint8Array }
  expect(Buffer.from(result.bytes)).toEqual(bytes)
  expect(h.requests).toHaveLength(1) // Original fixture job only.
})

it('lists completed generated, edited and downloaded images for the current workspace without requesting new output', async () => {
  const h = await fixture()
  await h.service.operate({ type: 'edit', ...h.owner, actionId: crypto.randomUUID(), resourceId: h.resourceId, prompt: 'fixture edit' })
  const workspaceId = h.owner.workspaceId
  const resourceId = await h.images.registerWorkspaceResource(`workspace:${documentDigest({ root: h.root })}`,
    { filename: 'sample.png', mimeType: 'image/png', bytes: h.original }, { kind: 'open-library', title: '样图' })
  await h.conversations.registerWorkspace({ workspaceId: 'elsewhere', rootPath: path.join(h.root, 'other'), managed: false, authorization: 'user-selected' })
  const choices = await h.service.operate({ type: 'choices', workspaceId }) as WorkspaceImageChoice[]
  expect(choices.map(item => item.kind).sort()).toEqual(['edit', 'generate', 'search'])
  const search = choices.find(item => item.kind === 'search')!
  expect(search).toMatchObject({ ref: { kind: 'workspace', workspaceId, resourceId }, source: { title: '样图' }, width: 32, height: 24 })
  await expect(h.service.operate({ type: 'read-choice', ref: search.ref, thumbnail: true })).resolves.toMatchObject({ width: 32, height: 24 })
  for (const choice of choices) {
    const image = await h.service.operate({ type: 'read-choice', ref: choice.ref, thumbnail: false }) as { bytes: Uint8Array }
    const pixel = await sharp(image.bytes).raw().toBuffer()
    expect([...pixel.subarray(0, 3)]).toEqual(choice.kind === 'edit' ? [204, 136, 0] : [171, 205, 255])
    await expect(h.service.operate({ type: 'read-choice', ref: { ...choice.ref, workspaceId: 'elsewhere' }, thumbnail: false })).rejects.toThrow()
  }
  await expect(h.service.operate({ type: 'choices', workspaceId: 'elsewhere' })).resolves.toEqual([])
  expect(h.requests).toHaveLength(2)
})

it('keeps images from files created or opened after an empty start and isolates a stale job in the picker', async () => {
  const h = await fixture()
  const { workspaceId, conversationId } = h.owner, runId = 'empty-start'
  const current = (await h.conversations.readConversation(h.owner))!
  await h.conversations.updateConversation({ workspaceId, conversationId, expectedRevision: current.revision,
    patch: { runIndex: { ...current.runIndex, builtinRunIds: [runId] } } })
  await h.options.execution.runs.save({ schemaVersion: 1, runId, version: 1, status: 'completed', createdAt: 1, updatedAt: 2,
    input: { conversationId, taskId: 'task', instruction: '创建课件并配图', documents: [], workspaceRoot: h.root,
      selection: { connection: selection.connection, model: 'fixture' } },
    messages: [], initialMessageCount: 0, requests: [],
    tools: ['created', 'opened', 'failed'].map(documentId => ({
      requestId: 'request', callId: documentId, providerCallId: documentId, state: 'returned' as const,
      call: { name: documentId === 'opened' ? 'file.open' : 'file.create', input: {} },
      result: { kind: 'read' as const, data: { documentId, path: path.join(h.root, documentId + '.glx'),
        operation: { status: documentId === 'failed' ? 'failed' : 'success' } } },
    })) })
  for (const documentId of ['created', 'opened', 'failed']) await h.images.run({ ...h.request(documentId), runId, documentId })
  await h.images.registerWorkspaceResource(`workspace:${documentDigest({ root: h.root })}`,
    { filename: 'sample.png', mimeType: 'image/png', bytes: h.original }, { kind: 'open-library' })
  const choices = await h.service.operate({ type: 'choices', workspaceId }) as WorkspaceImageChoice[]
  expect(choices.map(({ ref }) => ref.kind === 'job' ? ref.jobId : 'download').sort()).toEqual(['created', 'download', 'opened', 'original'])
  const created = choices.find(({ ref }) => ref.kind === 'job' && ref.jobId === 'created')!
  await expect(h.service.operate({ type: 'read-choice', ref: created.ref, thumbnail: false })).resolves.toMatchObject({ mimeType: 'image/png' })
  await expect(h.service.read({ ...h.owner, runId, jobId: 'failed' })).rejects.toThrow('不属于')
})

it('S14 results enforce conversation/job/resource ownership and retain real stopped-late bytes without model calls on preview', async () => {
  const h = await fixture()
  expect((await h.service.list(h.owner))[0]).toMatchObject({ source: 'external-mcp', job: { status: 'ready' }, applications: [] })
  expect(Buffer.from((await h.service.preview({ ...h.owner, resourceId: h.resourceId })).bytes)).toEqual(h.original)
  expect(h.requests).toHaveLength(1)
  await expect(h.service.read({ ...h.owner, conversationId: 'other' })).rejects.toThrow('不属于')
  await expect(h.service.preview({ ...h.owner, resourceId: 'image_' + '0'.repeat(64) })).rejects.toThrow('资源不属于')
  const entered = h.waitForLate(), promise = h.images.run(h.request('late'))
  await entered; await h.images.stop('late'); h.release(); const late = await promise
  expect(late.status).toBe('unapplied')
  const restored = new ImageResultsDesktopService(h.options); services.push(restored)
  expect(Buffer.from((await restored.preview({ ...h.owner, jobId: 'late', resourceId: late.resources[0]!.resourceId })).bytes)).toEqual(h.original)
  await h.service.flush()
  expect((await h.events.readPage({ conversationId: 'conversation', limit: 100 })).events.filter(event => event.type === 'image').every(event => event.source === 'external-mcp')).toBe(true)
  expect(h.documents.registry.get(h.snapshot.documentId).read().undoDepth).toBe(0)
  expect(h.requests).toHaveLength(2)
})

it('S14 applies and replaces a GLX image in single undoable steps, reuses receipts and keeps the original', async () => {
  const h = await fixture()
  const frame = { x: 812, y: 356, width: 360, height: 270 }
  const input = { type: 'apply' as const, ...h.owner, actionId: crypto.randomUUID(), resourceId: h.resourceId,
    frame,
    target: { documentId: h.snapshot.documentId, epoch: h.snapshot.epoch, revision: h.snapshot.revision, label: h.page.title, address: { kind: 'glx-page' as const, pageId: h.page.id } } }
  await expect(h.service.operate({ ...input, frame: { ...frame, width: 0 } })).rejects.toThrow()
  expect(h.documents.registry.get(h.snapshot.documentId).read().revision).toBe(h.snapshot.revision)
  const result = await h.service.operate(input)
  expect(result).toMatchObject({ status: 'applied' })
  expect(await h.service.operate(input)).toEqual(result)
  // The Session may commit just before the card's local receipt is saved.
  const filename = path.join(h.options.directory, input.actionId + '.json')
  const ticket = JSON.parse(await fs.readFile(filename, 'utf8'))
  delete ticket.result
  await fs.writeFile(filename, JSON.stringify(ticket))
  const restarted = new ImageResultsDesktopService(h.options); services.push(restarted)
  expect(await restarted.operate(input)).toEqual(result)
  let current = h.documents.registry.get(h.snapshot.documentId).read()
  expect(current.undoDepth).toBe(1)
  expect(Object.values(current.model.resources.assets).some(bytes => Buffer.from(bytes).equals(h.original))).toBe(true)
  await expect(h.service.operate({ ...input, actionId: crypto.randomUUID() })).rejects.toThrow('目标文档已改变')
  await h.documents.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision, operationId: crypto.randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  current = h.documents.registry.get(h.snapshot.documentId).read(); expect(current.model).toEqual(h.snapshot.model)
  const editing = { type: 'edit' as const, ...h.owner, actionId: crypto.randomUUID(), resourceId: h.resourceId, prompt: '明确继续修改颜色' }
  const child = await h.service.operate(editing) as ImageResultView
  expect(child.job).toMatchObject({ operation: 'edit', status: 'ready', provenance: { requestedImageModel: 'current-edit-model' } })
  expect(h.references[1]?.map(bytes => Buffer.from(bytes))).toEqual([h.original])
  expect(Buffer.from((await h.service.preview({ ...h.owner, resourceId: h.resourceId })).bytes)).toEqual(h.original)
  expect(await h.service.operate(editing)).toEqual(child)
  expect(h.requests).toHaveLength(2)
  expect(h.documents.registry.get(h.snapshot.documentId).read().revision).toBe(current.revision)
  await h.documents.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision, operationId: crypto.randomUUID(), actor: 'human', mutation: { type: 'redo' } })
  const beforeReplace = h.documents.registry.get(h.snapshot.documentId).read()
  const blocks = modelToProjectData(beforeReplace.model).canvas.blocks
  expect(blocks).toHaveLength(1)
  const inserted = blocks[0]!
  expect(inserted).toMatchObject({ pageId: h.page.id, frame: { w: frame.width, h: frame.height, x: frame.x, y: frame.y } })
  expect(Buffer.from(beforeReplace.model.resources.assets[inserted.path]!)).toEqual(h.original)
  const replace = { type: 'apply' as const, ...h.owner, jobId: child.job.jobId, runId: child.runId, actionId: crypto.randomUUID(), resourceId: child.job.resources[0]!.resourceId,
    target: { documentId: current.documentId, epoch: current.epoch, revision: beforeReplace.revision, label: '刚插入的图片', address: { kind: 'glx-block' as const, pageId: h.page.id, blockId: inserted.id } } }
  await expect(h.service.operate({ ...replace, actionId: crypto.randomUUID(), frame })).rejects.toThrow()
  expect(h.documents.registry.get(current.documentId).read().revision).toBe(beforeReplace.revision)
  expect(await h.service.operate(replace)).toMatchObject({ status: 'applied' })
  const replaced = h.documents.registry.get(current.documentId).read()
  expect(replaced.undoDepth).toBe(beforeReplace.undoDepth + 1)
  const updated = modelToProjectData(replaced.model).canvas.blocks
  expect(updated).toMatchObject([{ id: inserted.id, pageId: h.page.id, frame: inserted.frame }])
  expect(Buffer.from(replaced.model.resources.assets[updated[0]!.path]!)).toEqual(h.edited)
  expect(Buffer.from(replaced.model.resources.assets[inserted.path]!)).toEqual(h.original)
  const archive = path.join(h.root, 'saved.glx'); await h.documents.saveToPath(current.documentId, archive)
  const reopened = host(path.join(h.root, 'reopened'))
  expect((await reopened.open(archive)).model).toEqual(replaced.model)
  await h.documents.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: replaced.revision, operationId: crypto.randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(h.documents.registry.get(current.documentId).read().model).toEqual(beforeReplace.model)
})

it('S14 releases deleted-conversation image cache after durable deletion while shared results and document History survive', async () => {
  const h = await fixture()
  expect(await h.service.operate({ type: 'apply', ...h.owner, actionId: crypto.randomUUID(), resourceId: h.resourceId,
    frame: { x: 720, y: 330, width: 320, height: 240 },
    target: { documentId: h.snapshot.documentId, epoch: h.snapshot.epoch, revision: h.snapshot.revision,
      label: h.page.title, address: { kind: 'glx-page', pageId: h.page.id } } })).toMatchObject({ status: 'applied' })
  let current = h.documents.registry.get(h.snapshot.documentId).read()
  await h.documents.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    operationId: crypto.randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  const other = await h.conversations.readConversation({ workspaceId: 'workspace', conversationId: 'other' })
  if (!other) throw new Error('fixture')
  await h.conversations.updateConversation({ workspaceId: 'workspace', conversationId: 'other', expectedRevision: other.revision,
    patch: { runIndex: { builtinRunIds: [], externalRunIds: ['other-run'], externalPortIds: [] } } })
  const shared = await h.images.run({ ...h.request('other-job'), runId: 'other-run' })
  expect(shared.resources[0]!.resourceId).toBe(h.resourceId)

  // A prepared cleanup intent alone cannot remove a still-live conversation.
  const original = await h.conversations.readConversation(h.owner)
  if (!original) throw new Error('fixture')
  const ports = { stopBuiltinRuns: async () => {}, revokeExternalPorts: async () => {},
    prepareResourceRelease: (input: { workspaceId: string; conversationId: string; runIds: readonly string[] }) => h.service.prepareConversationDeletion(input) }
  await h.service.prepareConversationDeletion({ ...h.owner, runIds: original.runIndex.externalRunIds })
  const restarted = new ImageResultsDesktopService(h.options); services.push(restarted)
  await restarted.flush()
  expect((await h.images.read('original')).status).toBe('ready')

  await h.conversations.deleteConversation({ workspaceId: 'workspace', conversationId: 'conversation', expectedRevision: original.revision, ports })
  restarted.requestCollect(); await restarted.flush()
  await expect(h.images.read('original')).rejects.toThrow('图片任务不存在')
  await expect(h.images.run(h.request('original'))).rejects.toThrow('不能再次发送')
  expect(h.requests).toHaveLength(2)
  expect(Buffer.from((await h.images.readResource(h.resourceId)).bytes)).toEqual(h.original)
  current = h.documents.registry.get(h.snapshot.documentId).read()
  await h.documents.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    operationId: crypto.randomUUID(), actor: 'human', mutation: { type: 'redo' } })
  current = h.documents.registry.get(h.snapshot.documentId).read()
  expect(Object.values(current.model.resources.assets).some(bytes => Buffer.from(bytes).equals(h.original))).toBe(true)
  const archive = path.join(h.root, 'retained.glx'); await h.documents.saveToPath(current.documentId, archive)
  const reopened = host(path.join(h.root, 'retained-reopen'))
  expect((await reopened.open(archive)).model).toEqual(current.model)

  const remaining = await h.conversations.readConversation({ workspaceId: 'workspace', conversationId: 'other' })
  if (!remaining) throw new Error('fixture')
  await h.conversations.deleteConversation({ workspaceId: 'workspace', conversationId: 'other', expectedRevision: remaining.revision, ports })
  restarted.requestCollect(); await restarted.flush()
  await expect(h.images.read('other-job')).rejects.toThrow('图片任务不存在')
  await expect(h.images.readResource(h.resourceId)).rejects.toThrow()
  const reopenedAfterGc = host(path.join(h.root, 'retained-after-gc'))
  expect((await reopenedAfterGc.open(archive)).model).toEqual(current.model)
})
