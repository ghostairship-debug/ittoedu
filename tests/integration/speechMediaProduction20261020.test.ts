// @vitest-environment node
import { createServer, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { MediaCapabilityService, type MediaConnectionCapability } from '../../src/main/workbench/media/MediaCapabilityService'
import { SpeechMediaJobAdapter } from '../../src/main/workbench/media/SpeechMediaJobAdapter'
import { prepareMediaResource } from '../../src/main/workbench/admittedMediaResource'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { mediaDeliveries, wavFixture } from '../helpers/glxMediaResources'
import type { ModelConnectionSnapshot } from '../../src/shared/workbench/modelProvider'

const roots: string[] = [], servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('fixture outside temp')
    await fs.rm(root, { recursive: true, force: true })
  }
})

const capability: MediaConnectionCapability = { kind: 'speech', connectionId: 'speech-connection', connectionRevision: 1,
  model: 'fixture-speech', verified: true, billing: 'unknown',
  speech: { voices: ['fixture-narrator', 'fixture-friend'], defaultVoice: 'fixture-narrator', formats: ['wav'], defaultFormat: 'wav' } }

async function fixture(handler: RequestListener) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'speech-production-')); roots.push(directory)
  const server = createServer(handler); servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Fixture did not bind TCP')
  const connection: ModelConnectionSnapshot = { id: capability.connectionId, revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: `http://127.0.0.1:${address.port}/v1`, accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
    billing: { kind: 'unknown' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } }
  const options = { directory, resolveConnection: async () => connection, credentialResolver: vi.fn(async () => 'fixture-key') }
  const service = new MediaCapabilityService([new SpeechMediaJobAdapter(options)])
  service.beginRun('author', { writable: true, capabilities: [capability] })
  return { directory, options, service, connection }
}

it('routes one real local HTTP response through durable audio, GLX placement, save and extraction from a fresh archive', async () => {
  const requests: { path: string; body: unknown }[] = [], audio = wavFixture()
  const f = await fixture(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    requests.push({ path: request.url!, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
    response.writeHead(200, { 'Content-Type': 'audio/wav', 'x-request-id': 'fixture-request-1' }); response.end(audio)
  })
  const result = await f.service.start('author', { kind: 'speech', engine: 'remote', prompt: 'Hello, my friend.', voice: 'fixture-friend', format: 'wav', language: 'en' })
  expect(result).toMatchObject({ status: 'started', job: { status: 'ready', providerRequestId: 'fixture-request-1',
    resources: [{ source: expect.stringMatching(/^media:speech_/), mimeType: 'audio/wav', durationSeconds: 1 }] } })
  expect(requests).toEqual([{ path: '/v1/audio/speech', body: { model: 'fixture-speech', input: 'Hello, my friend.', voice: 'fixture-friend', response_format: 'wav' } }])
  if (result.status !== 'started') throw new Error('Expected ready fixture audio')
  const resource = result.job.resources![0]!
  const reopenedService = new MediaCapabilityService([new SpeechMediaJobAdapter(f.options)])
  reopenedService.beginRun('author', { writable: true, capabilities: [capability] })
  const file = await reopenedService.readResource('author', resource.resourceId)
  expect(file).toMatchObject({ mimeType: 'audio/wav', filename: 'speech.wav' })
  const prepared = await prepareMediaResource(file, () => 'speech-fixture')
  expect(prepared.meta).toMatchObject({ kind: 'audio', mimeType: 'audio/wav' })
  const host = new DocumentHostService(path.join(f.directory, 'documents'))
  const cold = new DocumentHostService(path.join(f.directory, 'cold'))
  host.tools.configureHostServices({ media: reopenedService, artifacts: mediaDeliveries(host) })
  try {
    const initial = await host.createGlx(createGlxModel({ title: 'Fixed audio software verification' }))
    await host.tools.beginRun({ runId: 'author', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: f.directory } })
    const saved = await host.tools.execute('author', 'save-speech', { name: 'file.save', input: { source: resource.source, destination: 'speech.wav' } })
    const speech = path.join(f.directory, 'speech.wav')
    expect(saved).toMatchObject({ kind: 'read', data: { status: 'written', path: speech, byteLength: audio.length } })
    const session = host.registry.get(initial.documentId)
    const inserted = await insertGlxFile(session, speech, { epoch: initial.epoch, baseRevision: initial.revision, pageId: 'start' })
    expect(inserted.undoDepth).toBe(1)
    await fs.unlink(speech)
    const archivePath = path.join(f.directory, 'fixture.glx')
    await host.saveGlx(initial.documentId, archivePath)
    const loaded = await cold.open(archivePath)
    const blocks = modelToProjectData(loaded.model).canvas.blocks
    expect(blocks).toHaveLength(1)
    const original = blocks[0]!.path
    expect(loaded.model.resources.glx!.media[original]).toMatchObject({ mime: 'audio/wav', size: 16_044 })
    const extracted = path.join(f.directory, 'extracted.wav')
    await exportGlxOriginal(cold.registry.get(loaded.documentId), loaded, original, extracted)
    expect(await fs.readFile(extracted)).toEqual(Buffer.from(audio))
    expect(await session.execute({ documentId: initial.documentId, epoch: initial.epoch, actor: 'human',
      operationId: 'undo', baseRevision: session.read().revision, mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    expect(session.read().model).toEqual(initial.model)
  } finally {
    await host.tools.stop('author')
    await closeTestDocuments(cold)
    await closeTestDocuments(host)
  }
  reopenedService.beginRun('other', { writable: true })
  await expect(reopenedService.readResource('other', resource.resourceId)).rejects.toThrow('不属于当前任务')
  await reopenedService.stopRun('author')
  await expect(reopenedService.readResource('author', resource.resourceId)).rejects.toThrow('已停止')
})

it('does not enable an unverified route or send OAuth, unsupported voice or reference requests', async () => {
  let requests = 0
  const f = await fixture((_request, response) => { requests++; response.end(wavFixture()) })
  expect((await f.service.start('author', { kind: 'speech', engine: 'remote', prompt: 'Hi', voice: 'unknown' })).status).toBe('rejected')
  expect((await f.service.start('author', { kind: 'speech', engine: 'remote', prompt: 'Hi', referenceResources: ['voice-clone'] })).status).toBe('rejected')
  f.connection.auth.kind = 'oauth'; f.connection.protocol = 'chatgpt-responses'
  expect(await f.service.start('author', { kind: 'speech', engine: 'remote', prompt: 'Hi' })).toMatchObject({ status: 'rejected', reason: expect.stringContaining('登录不支持') })
  f.service.beginRun('unconfigured', { writable: true })
  expect(await f.service.start('unconfigured', { kind: 'speech', engine: 'remote', prompt: 'Hi' })).toMatchObject({ status: 'not-configured' })
  f.service.beginRun('missing-voice-facts', { writable: true, capabilities: [{ ...capability, speech: undefined }] })
  expect((await f.service.discover('missing-voice-facts')).find(entry => entry.engine === 'remote')).toMatchObject({ kind: 'speech', status: 'not-configured', reason: expect.stringContaining('声音角色或格式') })
  expect(await f.service.start('missing-voice-facts', { kind: 'speech', engine: 'remote', prompt: 'Hi' })).toMatchObject({ status: 'not-configured' })
  expect(requests).toBe(0); expect(f.options.credentialResolver).not.toHaveBeenCalled()
})

it('preserves rejection and unknown response diagnostics without retrying or storing invalid audio', async () => {
  let requests = 0
  const f = await fixture((_request, response) => {
    requests++; response.writeHead(requests === 1 ? 400 : 200, { 'Content-Type': 'application/json' }); response.end('{"error":"fixture"}')
  })
  expect(await f.service.start('author', { kind: 'speech', engine: 'remote', prompt: 'Hi' })).toMatchObject({ status: 'rejected', reason: expect.stringContaining('HTTP 400') })
  expect(await f.service.start('author', { kind: 'speech', engine: 'remote', prompt: 'Hi' })).toMatchObject({ status: 'unknown', reason: expect.stringContaining('完整音频') })
  expect(requests).toBe(2)
  expect(await fs.readdir(f.directory)).toEqual([])
})
