// @vitest-environment node
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterEach, expect, it } from 'vitest'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { ImageGenerationRequest } from '../../src/shared/workbench/images'
import type { ToolResult } from '../../src/shared/workbench/tools'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => {
  const resolved = path.resolve(directory), temporaryRoot = path.resolve(os.tmpdir()) + path.sep
  if (!resolved.startsWith(temporaryRoot) || path.basename(resolved).startsWith('g20-image-continuation-') === false)
    throw new Error('测试清理目标超出临时目录')
  return fs.rm(resolved, { recursive: true, force: true })
})) })

const connection = { id: 'connection', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'account', auth: { kind: 'oauth', credentialRef: 'ref' },
  billing: { kind: 'subscription' }, capabilities: { tools: 'unknown', stream: 'unknown', vision: 'unknown', reasoning: 'unknown' } } as const
const request = (jobId: string): ImageGenerationRequest => ({ jobId, runId: 'ancestor-run', documentId: 'course',
  operation: 'generate', prompt: '蓝色铃铛', selection: { connection, imageModel: 'fixture-model' } })

it('recovers a ready document image after cold restore and applies its durable source without another provider call', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-image-continuation-'))
  directories.push(directory)
  const original = await sharp({ create: { width: 24, height: 16, channels: 4, background: '#234567' } }).png().toBuffer()
  const replacement = await sharp({ create: { width: 24, height: 16, channels: 4, background: '#abcdef' } }).png().toBuffer()
  const frame = { x: 45, y: 65, w: 120, h: 80, z: 1 }
  const block = { id: 'picture', pageId: 'start', path: 'picture.png', frame }
  let host = new DocumentHostService(path.join(directory, 'documents'))
  const document = await host.createGlx(createGlxModel({ title: 'Document image continuation', files: {
    'picture.png': original,
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
  } }))
  const filename = path.join(directory, 'document-image.glx')
  await host.saveGlx(document.documentId, filename)
  let calls = 0
  const createImages = () => new ImageGenerationService({ directory: path.join(directory, 'images'), provider: { generate: async (input, references) => {
    calls++
    return { status: 'completed', images: [{ bytes: replacement, mimeType: 'image/png', filename: 'replacement.png' }], provenance: imageProvenance(input, references) }
  } } })
  let images = createImages()
  const configure = () => host.tools.configureHostServices({ images: { selection: () => request('unused').selection,
    run: images.run.bind(images), read: images.read.bind(images), stop: images.stop.bind(images),
    readResource: images.readResource.bind(images), readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) },
    jobs: new HostJobService({ images }) })
  configure()
  const data = (result: ToolResult): any => { if (result.kind !== 'read') throw new Error(JSON.stringify(result)); return result.data }
  const begin = (runId: string, authorized = true) => host.tools.beginRun({ runId, actor: 'agent',
    documents: authorized ? [{ documentId: document.documentId, writable: [{ kind: 'document' }] }] : [],
    fileAccess: { permission: 'workspace', workspaceRoot: authorized ? directory : path.join(directory, 'other-workspace') } })
  const target = { kind: 'course-instance' as const, surfaceId: 'start', instanceId: 'picture' }
  await begin('original')
  const originalTarget = await host.tools.issueTarget('original', document.documentId, target)
  const ready = data(await host.tools.execute('original', 'create-image', { name: 'image.generate', input: { target: originalTarget, prompt: 'Controlled replacement' } }))
  expect(ready.status).toBe('ready')
  await host.tools.stop('original')
  // Product restart keeps the formal journal. Restore the exact saved document
  // before normal file.open so its durable identity survives with a fresh epoch.
  host = new DocumentHostService(path.join(directory, 'documents'))
  images = createImages()
  configure()
  const restored = await host.restoreGlx(document.documentId)
  expect(restored.documentId).toBe(document.documentId)
  expect(restored.epoch).not.toBe(document.epoch)
  expect(restored.dirty).toBe(false)
  expect(await host.internalAPI.open(filename)).toMatchObject({ documentId: restored.documentId, epoch: restored.epoch })
  const generatedReference = ready.resources[0].source
  expect(generatedReference).toBe(`${ready.job}@${ready.resources[0].resourceId}`)
  await begin('outside', false)
  await expect(host.tools.readImageResource('outside', document.documentId, generatedReference)).rejects.toThrow()
  await begin('continuation')
  expect(data(await host.tools.execute('continuation', 'job-read', { name: 'file.read', input: { source: 'jobs', job: ready.job } })))
    .toMatchObject({ status: 'ready', terminal: true })
  await expect(host.tools.readImageResource('continuation', document.documentId, ready.resources[0].resource)).rejects.toThrow()
  const preview = data(await host.tools.execute('continuation', 'preview-image', { name: 'image.preview', input: { images: [generatedReference] } }))
  expect(preview).toMatchObject({ status: 'prepared', previews: [{ resourceId: generatedReference, mimeType: 'image/png' }] })
  const previewed = await host.tools.readOpenImagePreview('continuation', preview.previews[0].resourceId)
  expect(await sharp(previewed.bytes).raw().toBuffer()).toEqual(await sharp(replacement).raw().toBuffer())
  const resultPixels = await host.tools.prepareResultImages('continuation', await host.tools.execute('continuation', 'preview-source',
    { name: 'image.preview', input: { images: [generatedReference] } }))
  expect(resultPixels).toHaveLength(1)
  expect(await sharp(resultPixels[0].bytes).raw().toBuffer()).toEqual(await sharp(replacement).raw().toBuffer())
  await expect(host.tools.readOpenImagePreview('outside', generatedReference)).rejects.toThrow()
  const fresh = await host.tools.readImageResource('continuation', document.documentId, generatedReference)
  const port = createGlxProjectSession(host.registry.get(document.documentId), { actor: 'agent', runId: 'continuation' })
  const next = port.snapshot()
  next.files['picture.png'] = fresh.bytes
  await port.commit(next, port.revision)
  const current = await host.internalAPI.read(document.documentId)
  expect(port.snapshot().canvas.blocks).toMatchObject([block])
  expect(current.undoDepth).toBe(1)
  expect(await sharp(current.model.resources.assets['picture.png']).raw().toBuffer()).toEqual(await sharp(replacement).raw().toBuffer())
  expect(await images.read(ready.job)).toMatchObject({ runId: 'original', documentId: document.documentId, status: 'ready', stopped: false })
  expect(calls).toBe(1)
  await host.tools.stop('outside'); await host.tools.stop('continuation')
  await expect(host.tools.readOpenImagePreview('continuation', generatedReference)).rejects.toThrow()
  await closeTestDocuments(host)
})

it('reopens only a ready resource of the exact durable job without another provider call', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-image-continuation-'))
  directories.push(directory)
  const bytes = await sharp({ create: { width: 24, height: 24, channels: 4, background: '#4682b4' } }).png().toBuffer()
  let calls = 0
  const provider = { generate: async (input: ImageGenerationRequest) => {
    calls++
    return { status: 'completed' as const, images: [{ bytes, mimeType: 'image/png', filename: 'fixture.png' }],
      provenance: { executor: 'guoling-direct-chatgpt-images' as const,
        endpoint: 'https://chatgpt.com/backend-api/codex/images/generations' as const,
        connectionId: input.selection.connection.id, connectionRevision: 1, accountId: 'account' as const,
        authKind: 'oauth' as const, billing: input.selection.connection.billing,
        requestedImageModel: input.selection.imageModel, references: [], querySupport: 'unavailable' as const, charge: 'unknown' as const } }
  } }
  const service = new ImageGenerationService({ directory, provider })
  const job = await service.run(request('original-job'))
  expect(job.status).toBe('ready')
  const resourceId = job.resources[0]!.resourceId
  const owner = { jobId: job.jobId, sourceRunId: job.runId, sourceDocumentId: job.documentId, resourceId }
  const reopened = new ImageGenerationService({ directory, provider })
  expect(Buffer.from((await reopened.readReadyResourceFromJob(owner)).bytes)).toEqual(bytes)
  expect(calls).toBe(1)
  for (const candidate of [
    { ...owner, sourceRunId: 'different-run' },
    { ...owner, sourceDocumentId: 'other-course' },
    { ...owner, resourceId: 'image_' + '0'.repeat(64) },
    { ...owner, jobId: 'other-job' },
  ]) await expect(reopened.readReadyResourceFromJob(candidate)).rejects.toThrow()
  expect(calls).toBe(1)

  const [jobFile] = await fs.readdir(path.join(directory, 'jobs'))
  const saved = JSON.parse(await fs.readFile(path.join(directory, 'jobs', jobFile!), 'utf8'))
  saved.status = 'unapplied'; saved.stopped = true
  await fs.writeFile(path.join(directory, 'jobs', jobFile!), JSON.stringify(saved))
  await expect(reopened.readReadyResourceFromJob(owner)).rejects.toMatchObject({ code: 'image-continuation-unavailable' })
  expect(await sharp((await reopened.readOwnedResultResourceFromJob(owner)).bytes).raw().toBuffer())
    .toEqual(await sharp(bytes).raw().toBuffer())
  await expect(reopened.readOwnedResultResourceFromJob({ ...owner, sourceRunId: 'different-run' })).rejects.toThrow()
  saved.status = 'ready'; saved.stopped = false
  await fs.writeFile(path.join(directory, 'jobs', jobFile!), JSON.stringify(saved))
  await fs.rm(path.join(directory, 'resources', `${job.resources[0]!.digest}.blob`))
  await expect(reopened.readReadyResourceFromJob(owner)).rejects.toMatchObject({ code: 'image-continuation-resource-missing' })
  expect(calls).toBe(1)
})

it('does not reissue a stopped, unknown, or unapplied image job', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-image-continuation-'))
  directories.push(directory)
  let calls = 0
  const service = new ImageGenerationService({ directory, provider: { generate: async () => {
    calls++
    return { status: 'failed' as const, failure: { outcome: 'unknown' as const, kind: 'transport' as const,
      code: 'interrupted', message: 'unknown' }, provenance: { executor: 'guoling-direct-chatgpt-images' as const,
      endpoint: 'https://chatgpt.com/backend-api/codex/images/generations' as const,
      connectionId: 'connection', connectionRevision: 1, accountId: 'account', authKind: 'oauth' as const,
      billing: connection.billing, requestedImageModel: 'fixture-model', references: [],
      querySupport: 'unavailable' as const, charge: 'unknown' as const } }
  } } })
  const unknown = await service.run(request('unknown-job'))
  expect(unknown.status).toBe('unknown')
  await expect(service.readReadyResourceFromJob({ jobId: unknown.jobId, sourceRunId: unknown.runId,
    sourceDocumentId: unknown.documentId, resourceId: 'image_' + '0'.repeat(64) })).rejects.toMatchObject({ code: 'image-continuation-unavailable' })
  expect(calls).toBe(1)
})
