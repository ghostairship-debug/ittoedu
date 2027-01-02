// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import sharp from 'sharp'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ThinExecutionEngine, type ThinExecutionEngineOptions } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { conversationHistoryIndex } from '../../src/main/workbench/execution/ConversationHistoryIndex'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { resolveExportDestination, resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelRequest, ModelSelection, ModelProvider } from '../../src/shared/workbench/modelProvider'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'

const selection: ModelSelection = { model: 'test', connection: { id: 'test', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', accountId: 'fixture', baseURL: 'https://example.invalid', auth: { kind: 'api-key', credentialRef: 'unused' },
  billing: { kind: 'unknown' }, capabilities: { stream: 'supported', tools: 'supported', reasoning: 'unsupported', vision: 'supported' } } }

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

const scene = '<!doctype html><meta charset="utf-8"><main data-video-stage>朝霞</main><script>requestAnimationFrame(()=>document.body.dataset.frame="1")</script>'
const to = 'scene.html', playback = 'player.html', mp4 = 'film.mp4'
const video = { duration: 2, width: 640, height: 360, audio: true, fps: 24 }
const call = (name: string, args: object) => ({ id: randomUUID(), name, argumentsText: JSON.stringify(args) })
const create = (options = {}) => call('produce', { action: 'create', mode: 'animation', to, ...options })
const write = (text: string, file = to) => call('write', { to: file, text, done: true })
const patch = (old: string, text: string) => call('patch', { to, changes: [{ old, text }], done: true })
const speak = () => call('speak', { lines: [{ to: 'line.wav', text: '早上好', language: 'zh-CN', role: '旁白', engine: 'local' }] })
const spoken = scene + '<audio data-at="0" src="line.wav"></audio>'
const grant = ({ documentId, epoch, revision }: { documentId: string; epoch: string; revision: number }, pinned = true) =>
  ({ documentId, epoch, revision, pinned, writable: [{ kind: 'document' as const }] })

function report(run: ExecutionRunRecord) {
  return JSON.stringify([run.status, run.failure, run.remainingGoal, run.tools.map(t =>
    [t.call.name, t.state, t.result?.kind === 'error' ? t.result.message : undefined])])
}

async function history(record: ExecutionRunRecord) {
  const { conversationId, instruction } = record.input
  const conversation = { conversationId, messages: [{ messageId: 'u', runId: record.runId, role: 'user',
    text: instruction, attachmentIds: record.input.inputContext?.attachments.map(a => a.attachmentId) ?? [], createdAt: 1 }] } as unknown as ConversationRecord
  return (await conversationHistoryIndex(conversation, async () => record)).context
}

// Only model responses, voice synthesis and frame/video rendering are scripted.
type Step = ReturnType<typeof call> | string | Error | ((request: ModelRequest) => ReturnType<typeof call>)
async function studio(steps: Step[], samplePageFrames?: ThinExecutionEngineOptions['samplePageFrames'], withAttachments = false) {
  const root = await mkdtemp(join(tmpdir(), 'thin-film-'))
  const workspaceRoot = join(root, 'workspace')
  await mkdir(workspaceRoot)
  const host = new DocumentHostService(join(root, 'journal'))
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    const answer = steps.shift()
    const step = typeof answer === 'function' ? answer(request) : answer
    if (!step) throw Error('多余模型请求 ' + requests.length)
    if (step instanceof Error) throw step
    const text = typeof step === 'string'
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: randomUUID(),
      assistant: { role: 'assistant', content: text ? step : null }, nativeResponse: {},
      finishReason: text ? 'stop' : 'tool_calls', toolCalls: text ? [] : [step] }
  } }
  const voice = { filename: 'speech.wav', mimeType: 'audio/wav', bytes: wav(1) }
  const synth = vi.fn(async () => ({ status: 'started' as const, kind: 'speech' as const,
    job: { jobId: 'voice-1', status: 'ready' as const, voice: 'Pat',
      resources: [{ source: 'media:voice-1', resourceId: 'voice-1', filename: voice.filename,
        mimeType: voice.mimeType, byteLength: voice.bytes.length }] } }))
  const renders: string[] = [], renderedSources: string[] = []
  let fail = false
  const player = async () => {
    if (fail) throw new Error('测试中断播放页构建')
    return { bytes: Buffer.from('<main>播放页</main>'), sourcePaths: [], warnings: [], hasAudio: true, matchesSavedSources: () => true }
  }
  const file = (name: string) => join(workspaceRoot, name)
  const access = () => ({ permission: 'workspace' as const, workspaceRoot })
  const delivery = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host), lookupSave: host.lookupSave.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')), authorize: async () => {},
    workspaceRoot: () => workspaceRoot,
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, access),
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, access),
    buildHtml: async (_, draft) => ({ bytes: Buffer.from(String(draft.model.source)), warnings: [] }),
    buildVideo: async (draft, input, _signal, render) => {
      renderedSources.push(String(draft.model.source))
      renders.push(input.format)
      if (input.format === 'playback-html') return player()
      const path = join(root, 'render.tmp')
      await writeFile(path, 'movie')
      return { path, dispose: () => rm(path, { force: true }), warnings: [], hasAudio: true,
        playback: render?.paired ? player : undefined, captureStatus: () => 'saved' as const }
    }, writer: workbenchExportWriter,
  })
  const media: NonNullable<ThinExecutionEngineOptions['media']> = { start: synth, readResource: async () => voice }
  const attachments = new AttachmentService({ directory: join(root, 'attachments') })
  const runs = new ExecutionRunStore(join(root, 'runs'))
  const generate = vi.fn(async () => ({ status: 'completed' as const, provenance: {} as never,
    images: [{ filename: 'cover.png', mimeType: 'image/png' as const, bytes: await sharp({ create: {
      width: 5, height: 6, channels: 3, background: '#223344' } }).png().toBuffer() }] }))
  const engine = new ThinExecutionEngine({ ...(withAttachments && { materials: attachments,
    initialCompiler: new PayloadCompiler({ attachments, serializePayload: serializeModelRequest }) }), documents: host, gateway: host.tools, delivery, provider, samplePageFrames,
    runs, imageFor: () => ({ provider: { generate }, selection: {} as never }), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    media })
  onTestFinished(async () => {
    await engine.shutdown()
    for (const { documentId } of host.registry.list()) await host.operate({ type: 'close', documentId, discardDirty: true })
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const send = async (instruction: string, extra: Partial<ExecutionStart> = {}) => {
    const run = await engine.start({ conversationId: 'chat', taskId: randomUUID(), instruction,
      selection, permission: 'workspace', workspaceRoot, documents: [], ...extra })
    return engine.wait(run.runId)
  }
  return { engine, runs, generate, host, attachments, workspaceRoot, file, requests, send, renders, renderedSources, synth, media, failPlayer(value: boolean) { fail = value },
    async resume(run: ExecutionRunRecord) {
      const next = await engine.resume(run.runId, run.input)
      return engine.wait(next.runId)
    } }
}

it.each(['html', 'animation'])('creates a saved editable %s page without exporting or dispatching an open agent', async mode => {
  const f = await studio([create({ mode }), write(scene)])
  const run = await f.send(mode === 'animation' ? '创作一段动画原稿' : '创作普通网页')
  expect(run.status, report(run)).toBe('completed')
  expect(run.requests.filter(r => r.kind === 'file-author')).toHaveLength(1)
  expect(run.tools.map(t => t.call.name)).toEqual(['produce', 'write', 'document.save'])
  expect(await readFile(f.file(to), 'utf8')).toBe(scene)
  expect((await f.host.open(f.file(to))).model.source).toBe(scene)
  expect(f.renders).toEqual([])
  expect(await readdir(f.workspaceRoot)).toEqual([to])
})

it('passes a pixel move through DesktopInput to the existing work author with its original image and time', async () => {
  const f = await studio([create(), write(scene), patch('朝霞', '暮色')], undefined, true)
  const first = await f.send('制作朝霞动画')
  expect(first.status, report(first)).toBe('completed')
  const doc = await f.host.open(f.file(to))
  const bytes = await sharp({ create: { width: 12, height: 10, channels: 3, background: '#ffee88' } }).png().toBuffer()
  const image = await f.attachments.receiveBytes({ name: '选区.png', bytes, source: { kind: 'paste' } })
  const instruction = '按选区调整'
  const moveTarget = { x: 80, y: 50, dx: 60, dy: -10 }
  const run = await f.send(instruction, { documents: [grant(doc)], inputContext: { id: 'move', capturedAt: 2, instruction,
    context: await history(first), attachments: [{ attachmentId: image.id, representationId: 'original-image',
      role: 'reference', delivery: 'inline', region: { mode: 'rectangle', capturedAt: 2, time: 1.5, moveTarget,
        documentId: doc.documentId, revision: doc.revision, candidates: [], viewport: { width: 360, height: 640 },
        replayView: { epoch: doc.epoch, viewport: { width: 360, height: 640 }, box: { x: 0, y: 0, width: 360, height: 640 } },
        crop: { x: 20, y: 60, width: 12, height: 10 } } }] } })
  expect(run.status, report(run)).toBe('completed')
  expect(run.requests.map(r => r.kind)).toEqual(['file-author'])
  expect((await f.host.internalAPI.read(doc.documentId)).model.source).toContain('暮色')
  expect(await readFile(f.file(to), 'utf8')).toBe(scene)
  const messages = JSON.stringify(f.requests.at(-1)!.messages)
  expect(messages).toContain('制作朝霞动画')
  expect(messages).toContain('移至 (80, 50)，位移 (60, -10)')
  expect(messages).toContain(bytes.toString('base64'))
  const text = f.requests.at(-1)!.messages.map(m => m.content).flat().map(p => typeof p === 'object' && p && 'text' in p ? p.text : '').join('')
  expect(text).toContain('"moveTarget":' + JSON.stringify(moveTarget))
  expect(text).toContain('"time":1.5')
})

it('refreshes only measured timing on a later edit after a manual WAV replacement', async () => {
  const manual = '<audio data-at="4" src="line.wav" data-duration="1" data-video-track="speech"></audio>'
  const f = await studio([create(), speak(), write(spoken + manual), create({ action: 'edit' }), patch('朝霞', '暮色')])
  const first = await f.send('为动画原稿配音')
  expect(first.status, report(first)).toBe('completed')
  expect(await readFile(f.file(to), 'utf8')).toContain('data-duration="1" data-recorded-duration="1"')
  await writeFile(f.file('line.wav'), wav(3))
  const instruction = '将朝霞改为暮色'
  const edit = await f.send(instruction, { documents: [grant(await f.host.open(f.file(to)))],
    inputContext: { id: 'edit', capturedAt: 2, instruction, attachments: [], context: await history(first) } })
  expect(edit.status, report(edit)).toBe('completed')
  const saved = await readFile(f.file(to), 'utf8')
  expect(saved).toContain('暮色')
  expect(saved).toContain('data-duration="3" data-recorded-duration="3"')
  expect(saved).toContain(manual)
  expect(f.synth).toHaveBeenCalledTimes(1)
  expect(f.renders).toEqual([])
})

it('resumes the author after a stream failure and reuses the confirmed local take', async () => {
  const f = await studio([create(), speak(), new Error('录音后连接中断'), create(), speak(), write(spoken)])
  const first = await f.send('配音并创作动画')
  expect(first.status, report(first)).not.toBe('completed')
  expect(await readdir(f.workspaceRoot)).toEqual(['line.wav'])
  const next = await f.resume(first)
  expect(next.status, report(next)).toBe('completed')
  expect(JSON.stringify(next.tools.find(t => t.call.name === 'speak')?.result)).toContain('durationSeconds')
  expect(f.synth).toHaveBeenCalledTimes(1)
  expect(await readFile(f.file(to), 'utf8')).toContain('data-duration="1"')
})

it('recovers the ready voice from the original run after a target collision without resubmitting', async () => {
  const f = await studio([create(), speak(), new Error('中断'), create(), speak(), write(spoken)])
  const read = f.media.readResource
  const access = vi.fn(async (run: string, id: string, owner?: string) => {
    if (access.mock.calls.length === 1) await writeFile(f.file('line.wav'), 'user')
    return read(run, id, owner)
  })
  f.media.readResource = access
  const first = await f.send('配音')
  const tool = first.tools.find(t => t.call.name === 'speak')!
  expect(tool).toMatchObject({ result: { kind: 'error' }, readyAudio: [{ path: 'line.wav', resourceId: 'voice-1' }] })
  expect(await readFile(f.file('line.wav'), 'utf8')).toBe('user')
  await rm(f.file('line.wav'))
  const next = await f.resume(first)
  expect(next.status, report(next)).toBe('completed')
  expect(access).toHaveBeenLastCalledWith(next.runId, 'voice-1', first.runId)
  expect(f.synth).toHaveBeenCalledOnce()
  expect(await readFile(f.file(to), 'utf8')).toContain('data-duration="1"')
})

it('sends only the rejected line of a partially published Sound batch on retry', async () => {
  const batch = () => call('speak', { lines: [
    { to: 'line.wav', text: '早上好', engine: 'codex' }, { to: 'end.wav', text: '再见', engine: 'codex' },
  ] })
  const f = await studio([create(), batch(), new Error('中断'), create(), batch(), write(spoken)])
  const submissions: string[][] = []
  f.media.startSpeechBatch = async (_, inputs) => {
    submissions.push(inputs.map(input => input.prompt))
    return Promise.all(inputs.map(async input => submissions.length === 1 && input.prompt === '再见'
      ? { status: 'rejected' as const, kind: 'speech' as const, reason: '未提交' } : f.synth()))
  }
  const first = await f.send('给动画录两句旁白')
  expect(await readdir(f.workspaceRoot)).toEqual(['line.wav'])
  const next = await f.resume(first)
  expect(next.status, report(next)).toBe('completed')
  expect(submissions).toEqual([['早上好', '再见'], ['再见']])
  expect(next.tools.find(t => t.call.name === 'speak')?.result).toMatchObject({
    kind: 'read', data: [{ path: 'line.wav', totalSpeechSeconds: 2 }, { path: 'end.wav' }],
  })
})

it.each(['take', 'request'])('does not relabel or resynthesize a changed %s on continuation', async changed => {
  const retry = changed === 'take' ? speak() : call('speak', { lines: [{ to: 'line.wav', text: '晚上好', engine: 'local' }] })
  const f = await studio([create(), speak(), new Error('录音后连接中断'), create(), retry, '请核对录音'])
  const first = await f.send('配音并创作动画')
  if (changed === 'take') await writeFile(f.file('line.wav'), wav(3))
  const next = await f.resume(first)
  expect(next.status, report(next)).toBe('partial')
  expect(next.tools.find(t => t.call.name === 'speak')?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('未重录') })
  expect(f.synth).toHaveBeenCalledTimes(1)
  expect((await readFile(f.file('line.wav'))).length).toBe(wav(changed === 'take' ? 3 : 1).length)
})

it.each(['single', 'single-retry', 'pair-retry', 'direct-retry'])('publishes only requested, unfinished parts (%s)', async mode => {
  const direct = mode === 'direct-retry', pair = direct || mode === 'pair-retry'
  const outputs = { playback, ...(pair && { mp4 }), video }
  const f = await studio([...(direct ? [] : [create(outputs), write(scene)]),
    call('deliver', { to, ...outputs, ...(pair && { video: { duration: 2 } }) })])
  if (direct) await writeFile(f.file(to), scene)
  f.failPlayer(mode !== 'single')
  const run = await f.send(pair ? '交付 MP4 和播放页' : '仅交付播放页',
    direct ? { directOutput: { action: 'deliver', to, ...outputs } } : {})
  const exports = run.tools.filter(t => t.call.name === 'document.export')
  expect(exports, report(run)).toHaveLength(pair ? 2 : 1)
  expect(new Set(exports.map(t => t.callId)).size).toBe(exports.length)
  if (pair) expect(await readFile(f.file(mp4), 'utf8')).toBe('movie')
  if (mode !== 'single') {
    expect(run.status, report(run)).toBe('partial')
    await expect(readFile(f.file(playback))).rejects.toMatchObject({ code: 'ENOENT' })
    f.failPlayer(false)
    const next = await f.resume(run)
    expect(next.status, report(next)).toBe('completed')
    const retried = next.tools.filter(t => t.call.name === 'document.export')
    expect(retried).toHaveLength(1)
    expect(retried[0].call.input).toMatchObject({ format: 'playback-html' })
    expect(retried[0].result).toMatchObject({ kind: 'read', data: { video } })
    expect(next.requests.filter(r => r.kind === 'file-author')).toHaveLength(0)
    if (direct) expect(f.requests).toHaveLength(0)
  } else expect(run.status, report(run)).toBe('completed')
  expect(await readFile(f.file(playback), 'utf8')).toContain('播放页')
  expect(await readFile(f.file(to), 'utf8')).toBe(scene)
  expect(f.renders.filter(x => x === 'mp4')).toHaveLength(pair ? 1 : 0)
  expect(f.synth).not.toHaveBeenCalled()
})

async function manuscript(f: Awaited<ReturnType<typeof studio>>, name: string, original: string, source: string) {
  await writeFile(f.file(name), original)
  const { documentId, epoch, revision } = await f.host.open(f.file(name))
  const edit = await f.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
    operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  expect(edit.status).toBe('applied')
  return f.host.registry.get(documentId)
}

it.each(['movie', 'offline'])('exports the live draft without a rewrite or implicit save (%s)', async mode => {
  const movie = mode === 'movie'
  const outputs = movie ? { playback, mp4, video } : { offline: 'copy.html' }
  const f = await studio([call('deliver', { to, save: false, ...outputs })])
  if (movie) await writeFile(f.file('line.wav'), wav(1))
  const source = (movie ? spoken : scene).replace('朝霞', '手改晚霞')
  const live = await manuscript(f, to, scene, source)
  const run = await f.send('只交付现稿，保留草稿', { documents: [grant(live.read(), false)] })
  expect(run.status, report(run)).toBe('completed')
  expect(f.requests).toHaveLength(1)
  expect(run.requests.filter(r => r.kind === 'file-author')).toHaveLength(0)
  expect(run.tools.some(t => t.call.name === 'document.save')).toBe(false)
  expect(live.read()).toMatchObject({ dirty: true, model: { source } })
  expect(await readFile(f.file(to), 'utf8')).toBe(scene)
  if (!movie) {
    expect(await readFile(f.file('copy.html'), 'utf8')).toBe(source)
    return
  }
  expect(f.renderedSources).toEqual([source])
  expect(f.synth).not.toHaveBeenCalled()
  expect(f.renders).toEqual(['mp4'])
  expect(await readFile(f.file(playback), 'utf8')).toContain('播放页')
  expect(await readFile(f.file(mp4), 'utf8')).toBe('movie')
  const exports = run.tools.filter(t => t.call.name === 'document.export')
  expect(new Set(exports.map(t => t.providerCallId)).size).toBe(2)
  for (const dest of [mp4, playback]) expect(run.messages[run.deliveryReplyIndex!].content).toContain(dest)
})

it('saves just the pinned note alongside an active, edited page', async () => {
  const f = await studio([call('deliver', { to: 'note.md' })])
  const live = await manuscript(f, to, scene, scene + '手改')
  const note = await manuscript(f, 'note.md', '旧笔记', '手写笔记')
  const run = await f.send('只保存笔记', { documents: [grant(live.read(), false), grant(note.read())],
    fileContext: { references: [{ path: f.file('note.md'), scope: 'file', pinned: true }],
      openFiles: [{ path: f.file(to), documentId: live.read().documentId, active: true, format: 'html' }] } })
  expect(run.status, report(run)).toBe('completed')
  expect(run.tools.filter(t => t.call.name === 'document.save')).toHaveLength(1)
  expect(await readFile(f.file('note.md'), 'utf8')).toBe('手写笔记')
  expect(await readFile(f.file(to), 'utf8')).toBe(scene)
  expect(live.read().dirty).toBe(true)
})

it.each([['blank.txt', '第一行'], ['blank.html', scene]])('writes the first text into a blank untitled %s without a selection', async (name, content) => {
  const f = await studio([request => {
    const target = JSON.stringify(request.messages).replaceAll('\\"', '"').match(/"target":"([^"]+)"/)?.[1]
    if (!target) throw Error('未提供空白文档的目标')
    return call('text.replace', { target, content })
  }, '完成'])
  const draft = await f.host.internalAPI.create({ kind: 'text', source: '', resources: { assets: {}, components: {} } }, name)
  const run = await f.send(name.endsWith('.html') ? '写入一段 HTML 动画' : '写入第一行', { documents: [grant(draft, false)] })
  expect(await f.host.internalAPI.read(draft.documentId), report(run)).toMatchObject({
    binding: { kind: 'untitled', suggestedName: name }, model: { kind: 'text', source: content }, dirty: true,
  })
  expect(await readdir(f.workspaceRoot)).toEqual([])
})

it.each([false, true])('returns the edited animation to its author for a check and optional repair (repair=%s)', async repair => {
  const url = 'data:image/png;base64,' + (await sharp({ create: { width: 4, height: 4, channels: 3, background: '#112233' } }).png().toBuffer()).toString('base64')
  const observed: { epoch: string; revision: number; source: string; times: readonly number[] }[] = []
  const f = await studio([create({ action: 'edit', workflow: 'create_review' }),
    call('patch', { to, changes: [{ old: '朝霞', text: '暮色' }], done: true, check: { times: [0.4] } }),
    repair ? patch('暮色', '暮景') : '已核对'],
  async (draft, times) => {
    observed.push({ epoch: draft.epoch, revision: draft.revision, source: String(draft.model.source), times })
    return { frames: times.map(seconds => ({ seconds, url, width: 4, height: 4, pixelHash: 'fixture' })), warnings: [] }
  })
  await writeFile(f.file(to), scene)
  const page = await f.host.open(f.file(to))
  const run = await f.send('将朝霞改为暮色并复看动作，有问题就修改', { documents: [grant(page, false)] })
  expect(run.status, report(run)).toBe('completed')
  expect(observed).toEqual([{ epoch: page.epoch, revision: page.revision + 1, source: scene.replace('朝霞', '暮色'), times: [0.4] }])
  expect(JSON.stringify(f.requests[2].messages)).toContain('data:image/jpeg')
  expect(f.requests[2].tools?.map(t => t.name)).toEqual(['read', 'patch'])
  expect(f.requests).toHaveLength(3)
  expect(await readFile(f.file(to), 'utf8')).toBe(scene.replace('朝霞', repair ? '暮景' : '暮色'))
  expect(f.renders).toEqual([])
})

const sound = (wait?: boolean) => call('sound', { to: 'line.wav', kind: 'sfx', prompt: 'bell', wait })
const image = (wait?: boolean) => call('image', { to: 'cover.png', prompt: 'tree', wait })

it('persists two in_progress receipts, writes while both run, then times the earlier HTML before delivery', async () => {
  const f = await studio([create(), image(), sound(), call('write', { to, text: spoken + '<img src="cover.png">' }), patch('朝霞', '晨光')])
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const audio = f.synth.getMockImplementation()!, picture = f.generate.getMockImplementation()!
  f.synth.mockImplementationOnce(async () => { await gate; return audio() })
  f.generate.mockImplementationOnce(async () => { await gate; return picture() })
  const pending = f.send('后台生成')
  try {
    await expect.poll(() => readFile(f.file(to), 'utf8').catch(() => '')).toContain('朝霞')
    expect(f.synth).toHaveBeenCalledOnce()
    expect(f.generate).toHaveBeenCalledOnce()
    expect(JSON.stringify(f.requests.at(-1)?.messages)).toContain('in_progress')
    const [record] = await new ExecutionRunStore(f.runs.directory).list()
    expect(record.tools.filter(t => t.mediaJob)).toMatchObject([{
      state: 'executing', mediaJob: { status: 'in_progress', path: 'cover.png', jobId: expect.any(String) },
    }, { state: 'executing', mediaJob: { status: 'in_progress', path: 'line.wav' } }])
    expect(record.tools.some(t => t.call.name === 'document.save')).toBe(false)
  } finally { release() }
  const run = await pending
  expect(run.status, report(run)).toBe('completed')
  expect(run.tools.filter(t => t.mediaJob).map(t => t.mediaJob?.status)).toEqual(['completed', 'completed'])
  const html = await readFile(f.file(to), 'utf8')
  expect(html).toContain('晨光')
  expect(html).toContain('data-duration="1"')
  expect(html).toContain('data-video-track="sfx"')
  expect(f.requests).toHaveLength(5)
})

it('waits for a background image before editing it and returns actual results for references and wait:true', async () => {
  const f = await studio([create(), image(),
    call('image', { to: 'edit.png', prompt: 'edit', references: ['cover.png'] }),
    call('image', { to: 'last.png', prompt: 'detail', wait: true }), write(scene)])
  const gate = Promise.withResolvers<void>()
  const generate = f.generate.getMockImplementation()!
  f.generate.mockImplementationOnce(async () => { await gate.promise; return generate() })
  const pending = f.send('链式改图')
  try {
    await expect.poll(() => f.requests.length).toBe(3)
    expect(f.generate).toHaveBeenCalledOnce()
  } finally { gate.resolve() }
  const run = await pending
  expect(run.status, report(run)).toBe('completed')
  const calls = run.tools.filter(t => t.call.name === 'image')
  expect(calls.map(t => t.mediaJob?.status)).toEqual(['completed', undefined, undefined])
  expect(calls.map(t => t.readyImage?.path)).toEqual(['cover.png', 'edit.png', 'last.png'])
  expect(f.generate.mock.calls[1]).toEqual(expect.arrayContaining([expect.objectContaining({ operation: 'edit' })]))
})

it('keeps wait:true synchronous and blocks delivery after a background failure', async () => {
  const f = await studio([create(), sound(true), image(), write(spoken)])
  f.generate.mockRejectedValueOnce(new Error('通道不可用'))
  const run = await f.send('检查失败')
  expect(run.status, report(run)).toBe('partial')
  expect(run.tools.find(t => t.call.name === 'sound')).toMatchObject({ state: 'returned', result: { data: { durationSeconds: 1 } } })
  expect(run.tools.find(t => t.call.name === 'sound')?.mediaJob).toBeUndefined()
  expect(run.remainingGoal?.join()).toContain('通道不可用')
  expect(run.tools.some(t => t.call.name === 'document.save')).toBe(false)
})

it('returns a definite rejection to the author and clears it only after the corrected target succeeds', async () => {
  const f = await studio([create(), sound(), write(spoken), call('sound', { to: 'line.wav', kind: 'sfx', prompt: 'short bell' }), patch('朝霞', '晨光')])
  f.media.start = vi.fn<NonNullable<typeof f.media.start>>(f.synth).mockResolvedValueOnce({
    status: 'rejected', kind: 'sfx', reason: '需要更短的描述',
  })
  const run = await f.send('修正拒绝')
  expect(run.status, report(run)).toBe('completed')
  expect(JSON.stringify(f.requests[3].messages)).toContain('需要更短的描述')
  expect(run.tools.filter(t => t.mediaJob).map(t => t.mediaJob?.status)).toEqual(['failed', 'completed'])
  expect(await readFile(f.file(to), 'utf8')).toContain('data-duration="1"')
})

it.each(['image', 'sound'])('recovers a persisted pending %s as unknown and never submits it a second time', async kind => {
  const make = kind === 'image' ? image : sound
  const f = await studio([create(), make(), write(scene), create(), make(), write(scene)])
  const original = await f.send('原请求')
  const pending = original.tools.find(t => t.mediaJob)!
  expect(pending.readyImage?.resourceId ?? pending.readyAudio?.[0].resourceId).toBeTruthy()
  await rm(f.file(pending.mediaJob!.path))
  original.status = 'running'
  pending.state = 'executing'
  pending.mediaJob!.status = 'in_progress'
  delete pending.result
  delete pending.readyAudio
  delete pending.readyImage
  await f.runs.save(original)
  await f.engine.recover(original.runId)
  const interrupted = (await f.runs.read(original.runId))!
  expect(interrupted.tools.find(t => t.mediaJob)?.mediaJob?.status).toBe('unknown')
  const continued = await f.resume(interrupted)
  expect(continued.status, report(continued)).not.toBe('completed')
  expect(kind === 'image' ? f.generate : f.synth).toHaveBeenCalledOnce()
  expect(continued.tools.find(t => t.mediaJob)?.mediaJob?.status).toBe('unknown')
})

it('re-publishes a ready image by request identity after a real write conflict without regenerating', async () => {
  const f = await studio([create(), image(), write(scene), create(), image(), write(scene)])
  const generate = f.generate.getMockImplementation()!
  f.generate.mockImplementationOnce(async () => {
    await writeFile(f.file('cover.png'), '人工作品')
    return generate()
  })
  const first = await f.send('生图')
  expect(first.status, report(first)).toBe('partial')
  const pending = first.tools.find(t => t.readyImage)!
  expect(pending.readyImage?.requestDigest).toBe(pending.mediaJob?.requestDigest)
  expect(await readFile(f.file('cover.png'), 'utf8')).toBe('人工作品')
  await rm(f.file('cover.png'))
  const retry = await f.resume(first)
  expect(retry.status, report(retry)).toBe('completed')
  expect(retry.tools.find(t => t.mediaJob)?.mediaJob?.jobId).toBe(pending.readyImage?.jobId)
  expect(f.generate).toHaveBeenCalledOnce()
  expect((await sharp(f.file('cover.png')).metadata()).width).toBe(5)
})

it('cancels during the media barrier even when the provider ignores abort', async () => {
  const f = await studio([create(), image(), write(scene)])
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof f.generate>>>()
  const generate = f.generate.getMockImplementation()!
  f.generate.mockImplementationOnce(() => gate.promise)
  const run = f.send('停止')
  await expect.poll(() => f.requests.length).toBe(3)
  expect(await readdir(f.workspaceRoot)).not.toContain(to)
  const [active] = await f.runs.list()
  try {
    await f.engine.stop(active.runId)
    const result = await run
    expect(result.status).toBe('stopped')
    expect(result.tools.find(t => t.mediaJob)?.mediaJob?.status).toBe('unknown')
  } finally { gate.resolve(await generate()) }
  await new Promise(resolve => setImmediate(resolve))
  expect(await readdir(f.workspaceRoot)).not.toContain('cover.png')
})
