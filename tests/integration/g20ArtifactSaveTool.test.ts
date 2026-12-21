import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { requireWorkspaceRoot } from '../helpers/workspaceGrant'
// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import { OpenImageService } from '../../src/main/workbench/assetSources/OpenImageService'
import { MediaCapabilityService } from '../../src/main/workbench/media/MediaCapabilityService'
import { SpeechMediaJobAdapter } from '../../src/main/workbench/media/SpeechMediaJobAdapter'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import type { ToolResult } from '../../src/shared/workbench/tools'

const selection: ImageModelSelection = { imageModel: 'offline-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture',
  auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }
const data = (result: ToolResult): any => {
  if (result.kind !== 'read') throw new Error(JSON.stringify(result))
  return result.data
}

it('saves the returned ready speech source through its media owner and rejects unknown, foreign and stopped media sources', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-speech-artifact-'))
  // Fixed PCM bytes exercise resource delivery; no voice process or model is called.
  const wav = Buffer.alloc(44 + 160)
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(160, 40)
  const synthesize = vi.fn(async () => new Uint8Array(wav))
  const adapter = new SpeechMediaJobAdapter({ directory: path.join(root, 'media'), local: {
    voices: async () => [{ name: 'Fixed voice fixture', culture: 'en-US' }], synthesize,
  } })
  const capability = (await adapter.discoverLocal()).capability!
  const media = new MediaCapabilityService([adapter]), readResource = vi.spyOn(media, 'readResource')
  const host = new DocumentHostService(path.join(root, 'documents'))
  host.tools.configureHostServices({ media,
    beginRun: async grant => media.beginRun(grant.runId, { writable: true, capabilities: [capability] }),
    stopRun: runId => media.stopRun(runId),
    artifacts: { lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
      save: ({ grant, operationId, source, bytes, assertActive }) => host.artifactDeliveries.deliver({ runId: grant.runId, operationId,
        workspaceRoot: requireWorkspaceRoot(grant.fileAccess), permission: grant.fileAccess!.permission,
        destination: source.destination, ...artifactDeliverySource(source), bytes, assertActive }) },
  })
  const begin = (runId: string) => host.tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  try {
    await begin('speech-owner')
    const generated = data(await host.tools.execute('speech-owner', 'generate', { name: 'media.start', input: { kind: 'speech', engine: 'local', prompt: 'Fixed delivery fixture' } }))
    expect(generated).toMatchObject({ status: 'started', job: { status: 'ready' } })
    const resource = generated.job.resources[0]
    const receipt = data(await host.tools.execute('speech-owner', 'save', { name: 'file.save', input: { source: resource.source, destination: 'speech.wav' } }))
    expect(receipt).toMatchObject({ status: 'written', sourceKind: 'media', sourceId: resource.source, byteLength: wav.byteLength, path: path.join(root, 'speech.wav') })
    expect(await fs.readFile(receipt.path)).toEqual(wav)
    expect(readResource).toHaveBeenCalledWith('speech-owner', resource.resourceId)
    expect(await host.tools.execute('speech-owner', 'unknown', { name: 'file.save', input: { source: 'media:unknown', destination: 'unknown.wav' } }))
      .toMatchObject({ kind: 'error', message: '媒体资源不存在或类型不受支持' })
    expect(readResource).toHaveBeenCalledWith('speech-owner', 'unknown')
    await begin('unrelated')
    expect(await host.tools.execute('unrelated', 'foreign', { name: 'file.save', input: { source: resource.source, destination: 'foreign.wav' } }))
      .toMatchObject({ kind: 'error', message: '语音资源不属于当前任务' })
    await host.tools.stop('speech-owner')
    expect(await host.tools.execute('speech-owner', 'late', { name: 'file.save', input: { source: resource.source, destination: 'late.wav' } }))
      .toMatchObject({ kind: 'error' })
    for (const filename of ['unknown.wav', 'foreign.wav', 'late.wav']) await expect(fs.stat(path.join(root, filename))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(synthesize).toHaveBeenCalledOnce()
  } finally {
    await Promise.allSettled(['speech-owner', 'unrelated'].map(runId => host.tools.stop(runId)))
    readResource.mockRestore()
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('g20-speech-artifact-'))
      throw new Error('Unexpected speech fixture directory')
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('preflights without writing, then saves a cold-opened ready image to a new workspace folder without regeneration or overwrite', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-artifact-save-tool-'))
  try {
    const journalDirectory = path.join(root, 'documents'), filename = path.join(root, 'source.glx')
    let host = new DocumentHostService(journalDirectory)
    const document = await host.createGlx(createGlxModel({ title: 'Ready image delivery' }))
    await host.saveGlx(document.documentId, filename)
    const bytes = await fs.readFile(path.resolve('tests/fixtures/g20M17/local-media.png'))
    const directory = path.join(root, 'images')
    // Persist an existing local PNG as a completed source. No network provider is used.
    const seed = new ImageGenerationService({ directory, provider: { generate: async (request, references) => ({
      status: 'completed', images: [{ bytes, mimeType: 'image/png', filename: 'existing.png' }],
      provenance: imageProvenance(request, references),
    }) } })
    const ready = await seed.run({ jobId: 'image-document-ready', runId: 'source-run', documentId: document.documentId,
      operation: 'generate', prompt: 'Existing offline PNG', selection })
    expect(ready).toMatchObject({ status: 'ready', stopped: false, documentId: document.documentId })
    const port = createGlxProjectSession(host.registry.get(document.documentId), { actor: 'human' })
    const next = port.snapshot()
    next.manifest.title = 'Unsaved source edit'
    await port.commit(next, port.revision)
    expect(await host.internalAPI.read(document.documentId)).toMatchObject({ dirty: true })
    const generate = vi.fn(async (): Promise<never> => { throw new Error('Saving must not generate an image') })
    const images = new ImageGenerationService({ directory, provider: { generate } })
    const configure = (currentHost: DocumentHostService) => currentHost.tools.configureHostServices({
      matchesSavedDocument: (sourceDocumentId, currentDocumentId) => currentHost.matchesSavedDocument(sourceDocumentId, currentDocumentId),
      images: { selection: () => selection, run: images.run.bind(images), read: images.read.bind(images),
      stop: images.stop.bind(images), readResource: images.readResource.bind(images),
      readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) },
      artifacts: { lookup: (runId, operationId) => currentHost.artifactDeliveries.lookup(operationId, runId),
        preflight: ({ grant, destination, prepareParent }) => currentHost.artifactDeliveries.preflight({
          workspaceRoot: requireWorkspaceRoot(grant.fileAccess), permission: grant.fileAccess!.permission, destination, prepareParent,
        }),
        save: ({ grant, operationId, source, bytes: supplied, prepareParent, assertActive }) => currentHost.artifactDeliveries.deliver({
          runId: grant.runId, operationId, workspaceRoot: requireWorkspaceRoot(grant.fileAccess), permission: grant.fileAccess!.permission,
          destination: source.destination, ...artifactDeliverySource(source),
          bytes: supplied, prepareParent, assertActive,
        }) },
    })
    const begin = (currentHost: DocumentHostService, runId: string, documentId?: string, permission: 'workspace' | 'read-only' = 'workspace') => currentHost.tools.beginRun({
      runId, actor: 'agent', documents: documentId ? [{ documentId, writable: [{ kind: 'document' }] }] : [],
      fileAccess: { permission, workspaceRoot: root },
    })
    const openRun = async (currentHost: DocumentHostService, runId: string, sourcePath: string) => {
      await begin(currentHost, runId)
      const opened = await currentHost.agentFiles.execute({ runId, workspaceRoot: root, permission: 'workspace' },
        'file.open', { path: sourcePath }, `${runId}-open`)
      if (!opened.opened) throw new Error('Expected file.open to open the course')
      await currentHost.tools.completeOpenedDocument(runId, opened.opened)
      return opened.opened.documentId
    }
    // Ordinary cold file.open creates a new session identity, without restoring the source draft.
    host = new DocumentHostService(journalDirectory)
    configure(host)
    const currentDocumentId = await openRun(host, 'current', filename)
    expect(currentDocumentId).not.toBe(document.documentId)
    const source = { source: `${ready.jobId}@${ready.resources[0]!.resourceId}` }
    const input = { ...source, destination: '制作素材/纸雕舞台.png' }
    const target = path.join(root, input.destination)
    expect(await host.tools.preflightArtifactSave('current', input))
      .toMatchObject({ path: target, parent: path.dirname(target), outsideWorkspace: false, approvalRequired: false })
    await expect(fs.stat(path.dirname(target))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await host.tools.preflightArtifactSave('current', { ...source, destination: '../outside.png' }))
      .toMatchObject({ outsideWorkspace: true, approvalRequired: true })
    const saved = data(await host.tools.execute('current', 'save-ready', { name: 'file.save', input }))
    expect(saved).toMatchObject({ status: 'written', sourceKind: 'image', path: target })
    const pixels = await sharp(await fs.readFile(saved.path)).raw().toBuffer({ resolveWithObject: true })
    expect(pixels).toEqual(await sharp(bytes).raw().toBuffer({ resolveWithObject: true }))
    await fs.writeFile(target, 'user edit')
    expect(data(await host.tools.execute('current', 'save-again', { name: 'file.save', input })))
      .toMatchObject({ status: 'conflict', path: target })
    expect(await fs.readFile(target, 'utf8')).toBe('user edit')
    const reopened = createGlxProjectSession(host.registry.get(currentDocumentId))
    expect(reopened.snapshot().manifest.title).toBe('Ready image delivery')
    const resource = await host.tools.readImageResource('current', currentDocumentId, source.source)
    expect(await sharp(resource.bytes).raw().toBuffer({ resolveWithObject: true })).toEqual(pixels)

    await begin(host, 'no-document')
    expect(await host.tools.execute('no-document', 'deny-document', { name: 'file.save',
      input: { ...source, destination: 'denied-document.png' } })).toMatchObject({ kind: 'error', message: expect.stringContaining('已授权文档') })
    expect(await host.tools.execute('current', 'deny-source', { name: 'file.save',
      input: { source: source.source.replace(ready.resources[0]!.resourceId, 'image_' + '0'.repeat(64)), destination: 'denied-source.png' } }))
      .toMatchObject({ kind: 'error', message: expect.stringContaining('已完成任务') })
    await begin(host, 'read-only', currentDocumentId, 'read-only')
    expect(await host.tools.execute('read-only', 'deny-write', { name: 'file.save',
      input: { ...source, destination: 'denied-write/image.png' } })).toMatchObject({ kind: 'error' })
    const clonePath = path.join(root, 'clone.glx')
    await fs.copyFile(filename, clonePath)
    await openRun(host, 'other-path', clonePath)
    expect(await host.tools.execute('other-path', 'deny-path', { name: 'file.save',
      input: { ...source, destination: 'denied-path.png' } }))
      .toMatchObject({ kind: 'error', message: expect.stringContaining('已授权文档') })

    const replacementPath = path.join(root, 'replacement.glx')
    const replacement = await host.createGlx(createGlxModel({ title: 'Different project' }))
    await host.saveGlx(replacement.documentId, replacementPath)
    await fs.copyFile(replacementPath, filename)
    const replacementHost = new DocumentHostService(journalDirectory)
    configure(replacementHost)
    await openRun(replacementHost, 'other-project', filename)
    expect(await replacementHost.tools.execute('other-project', 'deny-project', { name: 'file.save',
      input: { ...source, destination: 'denied-project.png' } }))
      .toMatchObject({ kind: 'error', message: expect.stringContaining('已授权文档') })
    for (const name of ['denied-document.png', 'denied-source.png', 'denied-write', 'denied-path.png', 'denied-project.png'])
      await expect(fs.stat(path.join(root, name))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(generate).not.toHaveBeenCalled()
    expect(await images.read(ready.jobId)).toMatchObject({ runId: 'source-run', documentId: document.documentId, status: 'ready', stopped: false })
    await host.tools.stop('current'); await host.tools.stop('no-document'); await host.tools.stop('read-only')
    await host.tools.stop('other-path'); await replacementHost.tools.stop('other-project')
    await closeTestDocuments(replacementHost)
    await closeTestDocuments(host)
  } finally {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('g20-artifact-save-tool-'))
      throw new Error('Unexpected test directory')
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('saves a fetched workspace image through the existing artifact writer and retains resource, workspace, stop, and overwrite boundaries', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-fetched-artifact-'))
  const host = new DocumentHostService(path.join(root, 'documents'))
  const bytes = await fs.readFile(path.resolve('tests/fixtures/g20M17/local-media.png'))
  const getBytes = vi.fn(async () => ({ url: 'https://example.com/fixture.png', contentType: 'image/png', bytes }))
  const openImages = new OpenImageService({ http: { getJson: async () => { throw new Error('Offline library fixture') }, getBytes },
    libraries: [['openverse', async () => ({ library: 'openverse', excluded: 0, hasMore: false, candidates: [{
      library: 'openverse', providerId: 'fixture', title: 'Offline fixture', license: { code: 'cc0', id: 'CC0 1.0', attributionRequired: false },
      sourceName: 'Offline fixture', pageUrl: 'https://example.com/fixture', fileUrl: 'https://example.com/fixture.png',
    }] })]] })
  const generate = vi.fn(async (): Promise<never> => { throw new Error('Fetched delivery must not generate an image') })
  const images = new ImageGenerationService({ directory: path.join(root, 'images'), provider: { generate } })
  host.tools.configureHostServices({ openImages,
    images: { selection: () => selection, run: images.run.bind(images), read: images.read.bind(images), stop: images.stop.bind(images),
      readResource: images.readResource.bind(images), registerWorkspaceResource: images.registerWorkspaceResource.bind(images),
      readWorkspaceResource: images.readWorkspaceResource.bind(images) },
    beginRun: async grant => { openImages.beginRun(grant.runId) }, stopRun: runId => { openImages.stopRun(runId) },
    artifacts: { lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
      save: ({ grant, operationId, source, bytes: supplied, assertActive }) => host.artifactDeliveries.deliver({
        runId: grant.runId, operationId, workspaceRoot: requireWorkspaceRoot(grant.fileAccess), permission: grant.fileAccess!.permission,
        destination: source.destination, ...artifactDeliverySource(source), bytes: supplied, assertActive,
      }) },
  })
  try {
    const document = await host.createGlx(createGlxModel({ title: 'Fetched image' }))
    await host.saveGlx(document.documentId, path.join(root, 'source.glx'))
    const begin = (runId: string, workspaceRoot = root) => host.tools.beginRun({ runId, actor: 'agent',
      documents: [{ documentId: document.documentId, writable: [{ kind: 'document' }] }], fileAccess: { permission: 'workspace', workspaceRoot } })
    await begin('fetch-owner')
    const found = data(await host.tools.execute('fetch-owner', 'search', { name: 'image.search', input: { query: 'fixture', limit: 1 } }))
    const fetched = data(await host.tools.execute('fetch-owner', 'fetch', { name: 'image.fetch', input: { image: found.candidates[0].image } }))
    expect(fetched).toMatchObject({ status: 'ready', source: { kind: 'open-library', title: 'Offline fixture' } })
    const original = await host.tools.readOpenImagePreview('fetch-owner', fetched.resource)
    const receipt = data(await host.tools.execute('fetch-owner', 'save', { name: 'file.save',
      input: { source: fetched.resource, destination: 'download.png' } }))
    expect(receipt).toMatchObject({ status: 'written', sourceKind: 'image', sourceId: fetched.resource, path: path.join(root, 'download.png') })
    expect(await fs.readFile(receipt.path)).toEqual(Buffer.from(original.bytes))
    expect(data(await host.tools.execute('fetch-owner', 'overwrite', { name: 'file.save',
      input: { source: fetched.resource, destination: 'download.png' } }))).toMatchObject({ status: 'conflict' })
    expect(await fs.readFile(receipt.path)).toEqual(Buffer.from(original.bytes))
    await begin('same-workspace')
    expect(data(await host.tools.execute('same-workspace', 'reuse', { name: 'file.save',
      input: { source: fetched.resource, destination: 'reused.png' } }))).toMatchObject({ status: 'written' })
    expect(await fs.readFile(path.join(root, 'reused.png'))).toEqual(Buffer.from(original.bytes))
    const unrelatedRoot = path.join(root, 'unrelated-workspace'); await fs.mkdir(unrelatedRoot)
    await begin('unrelated', unrelatedRoot)
    expect(await host.tools.execute('unrelated', 'foreign', { name: 'file.save',
      input: { source: fetched.resource, destination: 'foreign.png' } })).toMatchObject({ kind: 'error' })
    await host.tools.stop('fetch-owner')
    expect(await host.tools.execute('fetch-owner', 'late', { name: 'file.save',
      input: { source: fetched.resource, destination: 'late.png' } })).toMatchObject({ kind: 'error' })
    await expect(fs.stat(path.join(unrelatedRoot, 'foreign.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(path.join(root, 'late.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(getBytes).toHaveBeenCalledOnce()
    expect(generate).not.toHaveBeenCalled()
    await host.tools.stop('unrelated'); await host.tools.stop('same-workspace')
    await closeTestDocuments(host)
  } finally {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('g20-fetched-artifact-'))
      throw new Error('Unexpected test directory')
    await fs.rm(root, { recursive: true, force: true })
  }
})
