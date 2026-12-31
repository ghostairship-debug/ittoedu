// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { PayloadCompiler, regionAttachmentCount, retainedAttachments } from '../../src/core/execution/PayloadCompiler'
import { applyTextPatches, type LocatedEdit } from '../../src/core/tools/textPatchMatch'
import { reanchorChanges } from '../../src/core/tools/patchCorrection'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import { playbackSourceVersion } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { readDocumentFileVersion } from '../../src/main/workbench/documentJournal'
import { wavDuration } from '../../src/main/workbench/admittedMediaResource'
import { completeSoloAudioSource, completeSoloAudioEdits, recordSoloAudio, type SoloAudio } from '../../src/main/workbench/execution/soloAudio'
import { currentRecording, HostArtifactDeliveryService, recordedAudio } from '../../src/main/workbench/execution/HostArtifactDeliveryService'
import { speechCastSources } from '../../src/main/workbench/execution/speechCast'
import { interruptedMovieBrief } from '../../src/main/workbench/execution/movieBrief'
import { movieObservation } from '../../src/main/workbench/execution/movieChange'
import { filmReview } from '../../src/main/workbench/execution/filmReview'
import { movieDeliveryIntent, movieRecovery, resumeMovie } from '../../src/main/workbench/execution/movieRecovery'
import { conversationHistoryIndex, readHistoryOperation } from '../../src/main/workbench/execution/ConversationHistoryIndex'
import { continueManuscript, productionChoice, productionInput } from '../../src/main/workbench/execution/productionWorkflow'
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

it('measures a hand-replaced WAV at the same URL, refreshes only owned durations and composes one undo', async () => {
  const root = await workspace(), file = join(root, 'film.html'), record = await recording(root)
  const html = '<audio src="line.wav" data-at="0"></audio><audio src="line.wav" data-at="5" data-duration="7"></audio>'
  const initial = await completeSoloAudioSource(record, file, html)
  expect(initial).toContain('data-duration="1" data-recorded-duration="1"')
  const manual = initial.replace('data-at="5"', 'data-at="5" data-recorded-duration="1"')
  await writeFile(join(root, 'line.wav'), wav(3))
  const refreshed = await completeSoloAudioSource(record, file, manual)
  expect(refreshed).toContain('data-duration="3" data-recorded-duration="3"')
  expect(refreshed).toContain('data-recorded-duration="1" data-duration="7"')
  expect(await currentRecording(recordedAudio(record.tools, root)[0]!.data)).toMatchObject({ original: false, durationSeconds: 3 })
  const edits: LocatedEdit[] = [{ from: 0, to: 0, text: '<title>手改</title>' }]
  await completeSoloAudioEdits(record, file, manual, edits)
  expect(applyTextPatches(manual, edits)).toBe('<title>手改</title>' + refreshed)
})

it('reuses graph receipts across an interrupted author handoff and invalidates stale speech after a file swap', async () => {
  const root = await workspace(), record = await recording(root)
  record.status = 'interrupted'
  record.tools.unshift(tool('graph-parent', { name: 'produce', input: { to: 'film.html', animation: true } }))
  const prior = await history(record)
  const input = { ...record.input, instruction: '继续', inputContext: { id: 'next', capturedAt: 1, instruction: '继续',
    attachments: [], context: prior.context } }
  expect(readHistoryOperation(prior.context, prior.context[0]!.provenance.id, 0)).toMatchObject({ callId: 'graph-node-57d1' })
  const brief = () => interruptedMovieBrief(input, { to: 'film.html', animation: true }, async () => record)
  expect(await brief()).toContain(take.content)
  const cast = speechCastSources(input, 'film.html', '<audio src="line.wav"></audio>')
  expect((await cast.resolve([record])).hint).toContain('voice-a')
  const synthesize = vi.fn()
  const result = await recordSoloAudio('speak', take, 'different-node', [], synthesize, { record })
  expect(JSON.parse(result).data).toMatchObject({ relativePath: 'line.wav', durationSeconds: 1 })
  const changed = wav(1)
  changed[47] = 2
  await writeFile(join(root, 'line.wav'), changed)
  expect(await brief()).not.toContain(take.content)
  expect((await cast.resolve([record])).hint).toBe('')
  await expect(recordSoloAudio('speak', take, 'new-node', [], synthesize, { record })).rejects.toThrow('未重录')
  expect(synthesize).not.toHaveBeenCalled()
  await writeFile(join(root, 'line.wav'), wav(3))
  const next = graph(root)
  next.input.inputContext = input.inputContext
  const refreshed = await completeSoloAudioSource(next, join(root, 'film.html'),
    '<audio src="line.wav" data-at="0" data-recorded-duration="1" data-duration="1"></audio>', async () => record)
  expect(refreshed).toContain('data-duration="3"')
})

it('preserves a ready media resource and never resynthesizes or republishes unknown operations', async () => {
  const root = await workspace(), record = graph(root)
  const resource = { source: 'media:voice-1', resourceId: 'voice-1', filename: 'speech.wav', mimeType: 'audio/wav', byteLength: wav(1).length }
  const start = tool('task-a', { name: 'media.start', input: { kind: 'speech', prompt: take.content } },
    { kind: 'read', data: { status: 'started', kind: 'speech', job: { status: 'ready', voice: 'Pat', resources: [resource] } } })
  record.tools.push(start)
  const write = vi.fn(), saveResource = vi.fn().mockResolvedValue({ kind: 'read',
    data: { status: 'written', relativePath: take.path, durationSeconds: 1 } })
  const resume = () => recordSoloAudio('speak', take, 'node', [], write, { record, jobCallIds: [start.callId], saveResource })
  await resume()
  expect(saveResource).toHaveBeenCalledWith(expect.objectContaining({ path: take.path }), resource, 0)
  const service = new HostArtifactDeliveryService({ journalDirectory: join(root, 'native'), withFileOperation: work => work() })
  const data = await service.deliver({ runId: record.runId, operationId: randomUUID(), workspaceRoot: root,
    permission: 'workspace', destination: take.path, sourceKind: 'media', sourceId: resource.source, bytes: wav(1), assertActive() {} })
  expect(data).toMatchObject({ status: 'written', relativePath: take.path, durationSeconds: 1 })
  const save = tool('task-b', { name: 'file.save', input: { source: resource.source, destination: take.path } },
    { kind: 'read', data })
  record.tools.push(save)
  expect(recordedAudio(record.tools, root)[0]).toMatchObject({ kind: 'speech', data: { voice: 'Pat' } })
  save.result = { kind: 'read', data: { status: 'unknown' } }
  await expect(resume()).rejects.toThrow('待核对')
  record.tools.pop()
  start.state = 'executing'
  await expect(resume()).rejects.toThrow('待核对')
  start.state = 'returned'
  start.result = { kind: 'error', code: 'media-outcome-unknown', message: '断流' }
  await expect(resume()).rejects.toThrow('待核对')
  expect(saveResource).toHaveBeenCalledOnce()
  await expect(recordSoloAudio('speak', take, 'node', [], write, { record })).rejects.toThrow('未重发')
  expect(write).not.toHaveBeenCalled()
})

it('does not repeat a take after a thrown transport failure, even with no file receipt', async () => {
  const recordings: SoloAudio[] = []
  const synthesize = vi.fn().mockRejectedValue(new Error('stream lost'))
  await expect(recordSoloAudio('speak', take, 'node', recordings, synthesize)).rejects.toThrow('stream lost')
  await expect(recordSoloAudio('speak', take, 'node', recordings, synthesize)).rejects.toThrow('未重发')
  expect(synthesize).toHaveBeenCalledOnce()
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

it('observes a matching unsaved snapshot with only the final reanchored edit and drops a late capture', async () => {
  const snap = { ...draft('work'), dirty: true }
  const failed = tool('failed', { name: 'file.patch', input: { path: 'film.html', edits: [{ oldText: '失败引文', newText: '新对白' }] } },
    { kind: 'error', code: 'patch-mismatch', message: '', data: { retry: 'retry', failed: [1], version: 'document:film:epoch:3' } })
  delete failed.origin
  const anchored = reanchorChanges('retry', ['真实旧文'], [failed])
  const commit = { data: { afterVersion: sourceDocumentVersion(snap), status: 'applied' },
    replacementPairs: anchored.input.edits.map(e => [e.oldText, e.newText] as [string, string]) }
  const capture = vi.fn(async () => ({ frames: [{ seconds: 1, url: 'data:image/png;base64,AAAA' }] }))
  const evidence = await filmReview(snap, () => snap, capture, { seconds: [1] }, commit)
  expect(evidence?.replacements).toEqual([['真实旧文', '新对白']])
  expect(JSON.stringify(evidence?.message)).toContain('真实旧文')
  expect(JSON.stringify(evidence?.message)).not.toContain('失败引文')
  expect(await filmReview(snap, () => ({ ...snap, epoch: 'reopened' }), capture, {})).toBeUndefined()
  expect(capture).toHaveBeenCalledOnce()
  const live = { ...snap }
  expect(await filmReview(snap, () => live, async () => { live.revision++; return capture() }, {})).toBeUndefined()
})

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

it('preserves exact text continuation, including whitespace, and refuses an inexact seam', () => {
  const text = '片头\n' + '正文文本'.repeat(22) + ' 🎥\n '
  const resume = continueManuscript(text + '\ud800')!
  const seam = Array.from(text).slice(-48).join('').trimStart()
  expect(resume.finish(seam + '结尾')).toBe(text + '结尾')
  expect(resume.finish(seam.trimEnd() + '结尾')).toBeUndefined()
  expect(resume.unfinishedBody({ action: 'create', to: 'film.html' })).toBe(text)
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
  const worker = await productionInput({ record, permission: 'workspace', controller: new AbortController() },
    { execute: vi.fn(), preflightCreate: vi.fn(), preflightMutation: vi.fn() }, { action: 'create', animation: true, to: 'film.html' })
  expect(worker.retainedAttachments).toEqual(ids)
  expect(worker.regionAttachmentCount).toBe(2)
  expect(worker.messages.at(-1)!.content).toHaveLength(4)
  expect(JSON.stringify(worker.messages)).toContain('同范围对照图')
  const prior = await history(record)
  expect(new Set(prior.retainedAttachments)).toEqual(new Set(ids))
  expect(JSON.parse(String(prior.context[0]!.message.content)).attachmentCount).toBe(2)
})

it('feeds a current timeline selection and WAV metadata without exposing ordinary exports as video jobs', async () => {
  const root = await workspace(), record = graph(root)
  const source = '<audio data-at="2" data-video-track="speech" data-duration="2" src="line.wav"></audio>'
  const tools = ['file.read', 'file.patch', 'document.export'].map(name => ({ name, inputSchema: {}, description: '' }))
  const job = productionChoice({ action: 'edit', to: 'film.html', playback: { destination: 'play.html', duration: 8 },
    sources: ['line.wav'] }, root, tools, true)
  const worker = await productionInput({ record, permission: 'workspace', controller: new AbortController() }, {
    execute: vi.fn(), preflightCreate: vi.fn(), preflightMutation: vi.fn(),
    readCurrentMaterial: async (_, file) => ({ name: file, path: join(root, file.endsWith('wav') ? 'line.wav' : 'film.html'),
      version: 'v1', bytes: file.endsWith('wav') ? wav(3) : Buffer.from(source) }),
  }, job, tools)
  expect(JSON.stringify(worker.messages)).toContain('durationSeconds')
  expect(await worker.reader?.read({ time: 3 })).toContain(source)
  expect(await worker.reader?.read({ time: 4 })).toContain('未找到')
  expect(await worker.reader?.read({ from: '../outside.wav' })).toContain('只能读当前工程')
})
