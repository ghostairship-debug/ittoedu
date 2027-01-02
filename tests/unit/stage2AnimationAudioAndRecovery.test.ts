// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { PayloadCompiler, regionAttachmentCount, retainedAttachments } from '../../src/core/execution/PayloadCompiler'
import { applyTextPatches, type LocatedEdit } from '../../src/core/tools/textPatchMatch'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import { playbackSourceVersion } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { readDocumentFileVersion } from '../../src/main/workbench/documentJournal'
import { wavDuration } from '../../src/main/workbench/admittedMediaResource'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HostNodeTools, mediaKey, type ThinHost } from '../../src/main/workbench/execution/thin'
import { MediaSubmissionError } from '../../src/main/workbench/media/MediaCapabilityService'
import { completeSoloAudio } from '../../src/main/workbench/execution/soloAudio'
import { currentRecording, HostArtifactDeliveryService, recordedAudio } from '../../src/main/workbench/execution/HostArtifactDeliveryService'
import { speechCastSources } from '../../src/main/workbench/execution/speechCast'
import { movieObservation } from '../../src/main/workbench/execution/movieChange'
import { movieDeliveryIntent, movieRecovery, resumeMovie } from '../../src/main/workbench/execution/movieRecovery'
import { conversationHistoryIndex, readHistoryOperation } from '../../src/main/workbench/execution/ConversationHistoryIndex'
import { MediaCapabilityService, type MediaLocalSpeechCapability } from '../../src/main/workbench/media/MediaCapabilityService'
import { LocalSoundMediaJobAdapter } from '../../src/main/workbench/media/LocalSoundMediaJobAdapter'

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'stage2b-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}
function wav(seconds: number) {
  const bytes = Buffer.alloc(44 + seconds * 16000)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(16000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  return bytes
}
function tool(callId: string, call: ModelToolCall, result?: ExecutionToolRecord['result']): ExecutionToolRecord {
  return { origin: 'host', callId, providerCallId: callId, requestId: 'author', call,
    state: result ? 'returned' : 'executing', result }
}
function graph(root: string) { return langGraphHostRecord(root, [hostTool('animate')]) }
const take = { path: 'line.wav', content: '快走！', role: '小狗' }

async function recording(root: string) {
  const record = graph(root)
  const service = new HostArtifactDeliveryService({ journalDirectory: join(root, 'journal'), withFileOperation: work => work() })
  const operationId = randomUUID()
  await service.deliver({ runId: record.runId, operationId, workspaceRoot: root, permission: 'workspace',
    destination: take.path, bytes: wav(1), sourceKind: 'media', sourceId: 'media:voice-7',
    sound: { relativePath: take.path, voice: 'voice-a', role: take.role, soundKind: 'speech' }, assertActive() {} })
  const data = await service.lookup(operationId, record.runId)
  expect(data).toMatchObject({ status: 'written', voice: 'voice-a', durationSeconds: 1 })
  record.tools.push(tool('graph-node-57d1', { name: 'file.write', input: { ...take, kind: 'speech', mode: 'create' } },
    { kind: 'read', data }))
  return record
}

async function history(record: ExecutionRunRecord) {
  const { conversationId, instruction } = record.input
  record.initialUserMessageIndex = 0
  if (!record.messages.length) record.messages = [{ role: 'user', content: instruction }]
  const conversation = { conversationId, messages: [{ messageId: 'u', runId: record.runId, role: 'user',
    text: instruction, attachmentIds: [], createdAt: 1 }] } as unknown as ConversationRecord
  return conversationHistoryIndex(conversation, async () => record)
}

function audioHost(root: string) {
  const start = vi.fn(), readResource = vi.fn(async () => ({ bytes: wav(1), mimeType: 'audio/wav', filename: 'line.wav' }))
  const host: ThinHost = { workspaceRoot: root, documents: new DocumentHostService(join(root, 'documents')),
    delivery: { save: vi.fn(), export: vi.fn() }, authorize: async () => {}, media: { start, readResource },
    priorAudio: new Map(), priorUnknownMedia: new Set() }
  const key = mediaKey(root, 'speak', take.path)
  const tools = new HostNodeTools(host, 'next', 'author', 'film.html')
  const clip = { kind: 'speech' as const, path: take.path, durationSeconds: 1, requestDigest: documentDigest({
    kind: 'speech', prompt: take.content, role: take.role, engine: 'local', format: 'wav' }) }
  const speak = () => tools.brain.execute({ callId: randomUUID(), name: 'speak',
    input: { lines: [{ to: take.path, text: take.content, role: take.role, engine: 'local' }] } }, new AbortController().signal)
  return { host, tools, start, readResource, key, clip, speak }
}

it('measures a hand-replaced WAV at the same URL and refreshes only owned durations', async () => {
  const root = await workspace(), record = await recording(root)
  const html = '<audio src="line.wav" data-at="0"></audio><audio src="line.wav" data-at="5" data-duration="7"></audio>'
  const data = recordedAudio(record.tools, root)[0]!.data
  const measure = async () => new Map([[take.path, { kind: 'speech' as const, duration: (await currentRecording(data))!.durationSeconds! }]])
  const initial = completeSoloAudio(html, 'film.html', await measure()).source
  expect(initial).toContain('data-duration="1" data-recorded-duration="1"')
  const manual = initial.replace('data-at="5"', 'data-at="5" data-recorded-duration="1"')
  await writeFile(join(root, 'line.wav'), wav(3))
  const refreshed = completeSoloAudio(manual, 'film.html', await measure()).source
  expect(refreshed).toContain('data-duration="3" data-recorded-duration="3"')
  expect(refreshed).toContain('data-recorded-duration="1" data-duration="7"')
  expect(await currentRecording(data)).toMatchObject({ original: false, durationSeconds: 3 })
  const edits: LocatedEdit[] = [{ from: 0, to: 0, text: '<title>手改</title>' }]
  const composed = completeSoloAudio(applyTextPatches(manual, edits), 'film.html', await measure(), [{ from: 0, to: edits[0]!.text.length }])
  expect(composed.source).toBe('<title>手改</title>' + refreshed)
  expect(composed.tags).toHaveLength(1)
})

it('reuses graph receipts across an interrupted author handoff and invalidates stale speech after a file swap', async () => {
  const root = await workspace(), record = await recording(root)
  record.status = 'interrupted'
  record.tools.unshift(tool('graph-parent', { name: 'produce', input: { to: 'film.html', animation: true } }))
  const prior = await history(record)
  const input = { ...record.input, instruction: '继续', inputContext: { id: 'next', capturedAt: 1, instruction: '继续',
    attachments: [], context: prior.context } }
  expect(readHistoryOperation(prior.context, prior.context[0]!.provenance.id, 0)).toMatchObject({ callId: 'graph-node-57d1' })
  const cast = speechCastSources(input, 'film.html', '<audio src="line.wav"></audio>')
  expect((await cast.resolve([record])).hint).toContain('voice-a')
  const { host, key, clip, speak, tools, start } = audioHost(root)
  const { data } = [...cast.referenced([record])][0]!
  host.priorAudio!.set(key, { ...clip, version: data.version })
  expect(JSON.parse((await speak()).text)[0]).toMatchObject({ path: 'line.wav', durationSeconds: 1 })
  const changed = wav(1)
  changed[47] = 2
  await writeFile(join(root, 'line.wav'), changed)
  expect((await cast.resolve([record])).hint).toBe('')
  expect((await speak()).text).toContain('未重录')
  expect(start).not.toHaveBeenCalled()
  await writeFile(join(root, 'line.wav'), wav(3))
  const text = '<audio src="line.wav" data-at="0" data-recorded-duration="1" data-duration="1"></audio>'
  await tools.brain.execute({ callId: randomUUID(), name: 'write', input: { to: 'film.html', text } }, new AbortController().signal)
  const refreshed = await readFile(join(root, 'film.html'), 'utf8')
  expect(refreshed).toContain('data-duration="3"')
})

it('preserves a ready media resource and never resynthesizes or republishes unknown operations', async () => {
  const root = await workspace(), record = graph(root)
  const resource = { source: 'media:voice-1', resourceId: 'voice-1', filename: 'speech.wav', mimeType: 'audio/wav', byteLength: wav(1).length }
  const start = tool('task-a', { name: 'media.start', input: { kind: 'speech', prompt: take.content } },
    { kind: 'read', data: { status: 'started', kind: 'speech', job: { status: 'ready', voice: 'Pat', resources: [resource] } } })
  record.tools.push(start)
  const { host, key, clip, speak, start: synthesize, readResource } = audioHost(root)
  const ready = { ...clip, resourceId: resource.resourceId, runId: record.runId }
  host.priorAudio!.set(key, ready)
  expect((await speak()).isError).toBeFalsy()
  expect(readResource).toHaveBeenCalledWith('next', resource.resourceId, record.runId)
  expect(await readFile(join(root, take.path))).toEqual(wav(1))
  await rm(join(root, take.path))
  const service = new HostArtifactDeliveryService({ journalDirectory: join(root, 'native'), withFileOperation: work => work() })
  const data = await service.deliver({ runId: record.runId, operationId: randomUUID(), workspaceRoot: root,
    permission: 'workspace', destination: take.path, sourceKind: 'media', sourceId: resource.source, bytes: wav(1), assertActive() {} })
  expect(data).toMatchObject({ status: 'written', relativePath: take.path, durationSeconds: 1 })
  const save = tool('task-b', { name: 'file.save', input: { source: resource.source, destination: take.path } },
    { kind: 'read', data })
  record.tools.push(save)
  expect(recordedAudio(record.tools, root)[0]).toMatchObject({ kind: 'speech', data: { voice: 'Pat' } })
  // An unknown publication takes precedence even over a ready recording.
  host.priorUnknownMedia!.add(key)
  host.priorAudio!.set(key, ready)
  expect((await speak()).text).toContain('待核对')
  host.priorAudio!.delete(key)
  expect((await speak()).text).toContain('待核对')
  expect(readResource).toHaveBeenCalledOnce()
  expect(synthesize).not.toHaveBeenCalled()
})

it('does not repeat a take after a thrown transport failure, even with no file receipt', async () => {
  const { speak, start } = audioHost(await workspace())
  start.mockRejectedValue(new MediaSubmissionError('unknown', 'stream lost'))
  expect((await speak()).text).toContain('stream lost')
  expect((await speak()).text).toContain('未重发')
  expect(start).toHaveBeenCalledOnce()
})

it('locates only explicit tracks, selected seconds, quotes or committed ranges, ignoring JS numeric conditions', async () => {
  const script = '<script>function draw(t){if(t>=21 && t<25) paint(t)}</script>'
  const track = '<audio id="a" data-at="2" data-video-track="speech" data-duration="1" data-content="出发"></audio>'
  const before = script + track
  const source = before.replace('21', '20')
  expect(movieObservation({ before, source }).windows).toEqual([])
  const nearby = '<script>const x=["a","假的台词"]</script>' + track
  expect(movieObservation({ source: nearby, quotes: ['假的台词'] }).windows).toEqual([])
  const moved = movieObservation({ before, source: source.replace('data-at="2"', 'data-at="5"'),
    seconds: [9], timing: { duration: 30, fps: 25 } })
  expect(moved.windows.map(w => [w.start, w.end])).toEqual([[5, 6], [2, 3]])
  expect(moved.seconds).toContain(9)
  expect(movieObservation({ source, quotes: ['出发'] }).windows[0]?.start).toBe(2)
  expect(movieObservation({ source, ranges: [{ from: script.length, to: source.length }] }).windows[0]?.start).toBe(2)
  expect(await readFile(join(process.cwd(), 'src/main/workbench/execution/movieChange.ts'), 'utf8')).not.toContain('movieSourceTimes')
})

function draft(root: string): DocumentSnapshot {
  return { documentId: 'film', epoch: 'epoch', revision: 4, dirty: false, saving: false, recoverable: true,
    undoDepth: 0, redoDepth: 0, binding: { kind: 'file', path: join(root, 'film.html'), version: 'v1', bindingVersion: 1 },
    model: { kind: 'text', source: '<h1>新对白</h1>', resources: { assets: {}, components: {} } } }
}
const settings = { width: 640, height: 360, fps: 25, duration: 6, audio: true } as const
const targets = { mp4: 'video.mp4', 'playback-html': 'watch.html' } as const
type Format = keyof typeof targets

async function delivery(onlyPlayer: boolean) {
  const root = await workspace(), record = graph(root), snap = draft(root)
  const source = playbackSourceVersion(snap)!
  const { documentId, epoch, revision } = snap
  const expected = { documentId, epoch, revision }
  const intent = movieDeliveryIntent(snap, settings, { mp4: onlyPlayer ? undefined : targets.mp4,
    playback: targets['playback-html'] })!
  const owner = tool('submit', { name: 'file.patch', input: { path: intent.path } }, { kind: 'read', data: { status: 'applied' } })
  owner.revisionDelivery = intent
  record.tools.push(owner)
  async function step(format: Format, status: 'written' | 'rejected' | 'unknown', id: string = randomUUID()) {
    const destination = targets[format]
    const call = { name: 'document.export', input: { format, destination, options: settings } }
    const path = join(root, destination)
    const data = { documentId, epoch, format, currentRevision: revision, status, warnings: [] }
    if (status === 'written') await writeFile(path, format)
    const result = status === 'written' ? { kind: 'read' as const, data: { ...data, path, video: settings, exportedRevision: revision,
      fileVersion: await readDocumentFileVersion(path, 'text'), playbackSourceVersion: source } }
      : { kind: 'error' as const, code: status === 'rejected' ? 'delivery-rejected' : 'delivery-outcome-unknown', message: '断流', data }
    const op = tool(id, call, result)
    op.hostExpectedDocument = expected
    op.requestId = 'node-' + id
    record.tools.push(op)
    return op
  }
  const host = { registry: { findOpenFile: () => ({ readIdentity: () => snap, drain: async () => snap }) },
    gateway: { attachRunDocument: async () => true },
    files: { pageSource: async () => ({ version: sourceDocumentVersion(snap), source: snap.model.source }) },
  } as unknown as Parameters<typeof resumeMovie>[2]
  const send = vi.fn(async (id: string, call: ModelToolCall) => step((call.input as { format: Format }).format, 'written', id))
  const resume = () => resumeMovie(movieRecovery([record])!, record, host, send, () => true)
  return { record, step, resume, send, snap, intent }
}

it('recovers a standalone playback page in LangGraph without requesting MP4 or rewriting the manuscript', async () => {
  const { record, step, resume, send } = await delivery(true)
  await step('playback-html', 'rejected')
  expect(record.workflow?.runtime?.kind).toBe('langgraph')
  expect(movieRecovery([record])?.film).toBeUndefined()
  expect(await resume()).toContain('已补交')
  expect(send).toHaveBeenCalledWith('submit:playback:resume', expect.objectContaining({ input: expect.objectContaining({
    format: 'playback-html', destination: 'watch.html' }) }), expect.objectContaining({ revision: 4 }))
  expect(await resume()).toContain('上次已写入')
  expect(send).toHaveBeenCalledOnce()
})

it.each(['mp4', 'playback-html'] as const)('only publishes the missing companion when %s succeeded', async format => {
  const { step, resume, send } = await delivery(false)
  const missing = format === 'mp4' ? 'playback-html' : 'mp4'
  await step(format, 'written')
  if (missing === 'mp4') await step(missing, 'rejected')
  expect(await resume()).toContain('已补交')
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]![1].input).toMatchObject({ format: missing, destination: targets[missing] })
  await resume()
  expect(send).toHaveBeenCalledOnce()
})

it('does not replay an unknown export or a submission with changed sources or overlapping targets', async () => {
  const { record, step, resume, send, intent, snap } = await delivery(true)
  await step('playback-html', 'unknown')
  expect(await resume()).toContain('未重放')
  record.tools.pop()
  await step('playback-html', 'rejected')
  if (snap.binding.kind === 'file') snap.binding.version = 'hand-edit'
  expect(await resume()).toContain('未重放')
  intent.destination = intent.path
  expect(movieRecovery([record])).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

const capability: MediaLocalSpeechCapability = { kind: 'speech', route: 'windows-local', model: 'Windows.SystemSpeech',
  billing: 'local', verified: true, speech: { voices: ['A'], defaultVoice: 'A', formats: ['wav'], defaultFormat: 'wav' } }

it('forgets a steered approval even when the old deny resolves late, but honors an explicit refusal', async () => {
  const submit = vi.fn().mockResolvedValue({ jobId: 'new', status: 'ready' })
  const service = new MediaCapabilityService([{ kind: 'speech', submit, cancelRun: vi.fn() }])
  const input = { kind: 'speech' as const, prompt: '继续配音' }
  const turn = new AbortController()
  let finish!: () => void
  const prompt = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ reason: '未批准' }) }))
    .mockResolvedValue({ capability })
  service.beginRun('ask', { writable: true, loadLocalSpeech: prompt })
  const interrupted = service.start('ask', input, { signal: turn.signal })
  turn.abort()
  expect(await service.start('ask', input)).toMatchObject({ status: 'started' })
  finish()
  expect(await interrupted).toMatchObject({ status: 'rejected' })
  expect(prompt).toHaveBeenCalledTimes(2)
  expect(submit).toHaveBeenCalledOnce()
  const denied = vi.fn().mockResolvedValue({ approval: 'denied', reason: '用户拒绝' })
  service.beginRun('denied', { writable: true, loadLocalSpeech: denied })
  await service.start('denied', input)
  expect(await service.start('denied', input)).toMatchObject({ status: 'not-configured', reason: '用户拒绝' })
  expect(denied).toHaveBeenCalledOnce()
  const adjusted = vi.fn().mockResolvedValueOnce({ approval: 'interrupted', reason: '未批准' }).mockResolvedValue({ capability })
  service.beginRun('adjusted', { writable: true, loadLocalSpeech: adjusted })
  expect(await service.start('adjusted', input)).toMatchObject({ status: 'rejected' })
  expect(await service.start('adjusted', input)).toMatchObject({ status: 'started' })
})

it('renders local effects through the existing media job and reads the admitted WAV by resource id', async () => {
  const root = await workspace()
  const service = new MediaCapabilityService([new LocalSoundMediaJobAdapter('sfx', root)])
  service.beginRun('job', { writable: true })
  const media = await service.start('job', { kind: 'sfx', prompt: 'click', durationSeconds: 0.25 })
  if (media.status !== 'started') throw Error(media.reason)
  const resource = media.job.resources![0]!
  const audio = await service.readResource('job', resource.resourceId)
  expect(resource.durationSeconds).toBe(0.25)
  expect(wavDuration(audio.bytes)).toBe(0.25)
})

it('keeps paired frames in order and retains the drawing separately in payload, author and history', async () => {
  const record = graph(await workspace())
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  const refs = [{ attachmentId: ids[0]!, representationId: 'img', drawing: { attachmentId: ids[1]!, representationId: 'img', layers: { width: 2, height: 2, items: [] } },
    region: { documentId: 'film', revision: 4, replayView: { epoch: 'epoch', viewport: { width: 2, height: 2 }, box: { x: 0, y: 0, width: 2, height: 2 } }, number: 1, candidates: [],
      mode: 'rectangle' as const, crop: { x: 0, y: 0, width: 1, height: 1 }, viewport: { width: 2, height: 2 }, capturedAt: 1,
      comparison: { source: 'playback' as const, start: 1, end: 2,
        frames: [{ attachmentId: ids[2]!, representationId: 'img', seconds: 2 }] } } }]
  expect(regionAttachmentCount(refs)).toBe(2)
  expect(regionAttachmentCount([{ ...refs[0]!, delivery: 'source' }])).toBe(1)
  expect(retainedAttachments([{ ...refs[0]!, delivery: 'source' }])).toEqual(ids)
  const compiler = new PayloadCompiler({ serializePayload: JSON.stringify, attachments: {
    async readRepresentation(id) {
      const bytes = Buffer.from(id), byteLength = bytes.length, digest = createHash('sha256').update(bytes).digest('hex')
      const blobRef = { digest, byteLength }, mediaType = 'image/png'
      const representation = { id: 'img', kind: 'image' as const, mediaType, blobRef, width: 1, height: 1, provenance: {
        originalDigest: digest, originalByteLength: byteLength, producer: 'original-v1' as const, complete: true, downsampled: false } }
      return { bytes, representation, snapshot: { schemaVersion: 1, id, capturedAt: 1, name: 'image.png', digest,
        blobRef, byteLength, mediaType, state: 'added', gaps: [], source: { kind: 'paste', readOnly: true }, representations: [representation] } }
    },
  } })
  const input = { id: 'attachments', context: [], attachments: refs, capturedAt: 1, instruction: '续作' }
  const selection = structuredClone(record.input.selection)
  selection.connection.capabilities.vision = 'supported'
  const payload = await compiler.compile({ input, selection, tools: [], documents: [{ documentId: 'film', revision: 4, epoch: 'epoch' }] })
  expect(payload.retainedAttachments).toEqual(ids)
  expect(payload.manifest.explicitAttachments.map(a => a.attachmentId)).toEqual([ids[0], ids[2]])
  record.input.inputContext = input
  const finalized = compiler.finalize({ selection, tools: [], messages: payload.messages, manifest: payload.manifest })
  expect(finalized.retainedAttachments).toEqual(ids)
  expect(finalized.manifest.regionAttachmentCount).toBe(2)
  record.messages = finalized.messages
  record.initialPayload = finalized.manifest
  const prior = await history(record)
  expect(new Set(prior.retainedAttachments)).toEqual(new Set(ids))
  expect(JSON.parse(String(prior.context[0]!.message.content)).attachmentCount).toBe(2)
})
