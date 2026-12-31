// @vitest-environment node
import { readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import sharp from 'sharp'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { writtenPages } from '../../src/main/workbench/execution/ordinaryReply'
import { ExecutionEngine, type ExecutionEngineOptions } from '../../src/main/workbench/execution/ExecutionEngine'
import { UnifiedSessionRuntime } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import { conversationHistoryIndex } from '../../src/main/workbench/execution/ConversationHistoryIndex'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { resolveExportDestination, resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'

const originalStart = ExecutionEngine.prototype.start

function trace() {
  const steps: string[] = []
  const run = UnifiedSessionRuntime.prototype.run
  const spy = vi.spyOn(UnifiedSessionRuntime.prototype, 'run').mockImplementation(function (this: UnifiedSessionRuntime, options) {
    return run.call(this, { ...options, onStreamEvent(event) {
      if (event.phase === 'start') steps.push(event.nodeId)
      options.onStreamEvent?.(event)
    } })
  })
  onTestFinished(() => { spy.mockRestore() })
  return steps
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

const preview = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No screenshot requested') },
} satisfies HostToolServices['htmlActions']

const scene = '<!doctype html><meta charset="utf-8"><main data-video-stage>朝霞</main><script>requestAnimationFrame(()=>document.body.dataset.frame="1")</script>'
const create = { name: 'produce', input: { action: 'create', animation: true, to: 'scene.html' } }
const playback = { destination: 'player.html', duration: 2 }
const mp4 = { destination: 'film.mp4', duration: 2 }
const speak = { name: 'speak', input: { content: '早上好', path: 'line.wav' } }
const spoken = scene + '<audio data-at="0" src="line.wav"></audio>'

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

// Replace just the native synthesizer and renderer. Publication, leases, graph, journals and file operations are real.
async function studio(answer: Parameters<typeof creationWorkspace>[0], configureServices?: (services: HostToolServices) => void,
  sample?: ExecutionEngineOptions['samplePageFrames'], creationCoordination = true) {
  const steps = trace()
  const configure = vi.spyOn(DocumentToolGateway.prototype, 'configureHostServices').mockImplementation(() => {})
  const start = vi.spyOn(ExecutionEngine.prototype, 'start')
  onTestFinished(() => { start.mockRestore(); configure.mockRestore() })
  const f = await creationWorkspace(answer, undefined, creationCoordination, preview, false, sample)
  const { host, workspaceRoot } = f
  const services = configure.mock.calls.at(-1)![0]
  configure.mockRestore()
  const voice = { filename: 'speech.wav', mimeType: 'audio/wav', bytes: wav(1) }
  const synth = vi.fn(async () => ({ status: 'started', kind: 'speech', job: { status: 'ready', voice: 'Pat',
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
  configureServices?.(services)
  host.tools.configureHostServices({ ...services, media: {
    discover: async () => ({ ready: true }), start: synth, readResource: async () => voice,
  }, deliveries: new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host), lookupSave: host.lookupSave.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(file('../delivery')), authorize: async () => {},
    workspaceRoot: () => workspaceRoot,
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, access),
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, access),
    buildHtml: async (_, draft) => ({ bytes: Buffer.from(String(draft.model.source)), warnings: [] }),
    buildVideo: async (draft, input, _signal, render) => {
      renderedSources.push(String(draft.model.source))
      renders.push(input.format)
      if (input.format === 'playback-html') return player()
      const path = file('../render.tmp')
      await writeFile(path, 'movie')
      return { path, dispose: () => rm(path, { force: true }), warnings: [], playback: render?.paired ? player : undefined,
        captureStatus: () => 'saved' as const }
    }, writer: workbenchExportWriter,
  }) })
  return { ...f, file, renders, renderedSources, synth, steps, start, failPlayer(value: boolean) { fail = value },
    async resume(run: ExecutionRunRecord) {
      const engine = start.mock.contexts[0] as ExecutionEngine
      const next = await engine.resume(run.runId, run.input)
      return engine.wait(next.runId)
    } }
}

it.each([false, true])('creates an editable page in the creation subgraph with no open agent (animation=%s)', async animation => {
  const f = await studio(step => step === 1 ? { ...create, input: { ...create.input, animation } } : step === 2 ? scene : '完成')
  const run = await f.send(animation ? '创作一段动画原稿' : '创作普通网页')
  expect(run.status, report(run)).toBe('completed')
  expect(f.steps).toContain('author')
  expect(f.steps).toContain('host_apply_and_check')
  expect(writtenPages(run)).toEqual([f.file('scene.html')])
  expect(f.steps).not.toContain('open_agent')
  expect(await readFile(f.file('scene.html'), 'utf8')).toBe(scene)
  expect(f.renders).toEqual([])
  expect(await readdir(f.workspaceRoot)).toEqual(['scene.html'])
  expect(run.tools.some(t => t.call.name === 'document.export')).toBe(false)
})

it('saves a spoken draft and refreshes measured timing after a manual WAV replacement', async () => {
  let editing = false, turn = 0
  const f = await studio(() => {
    ++turn
    if (turn === 1) return editing ? { ...create, input: { ...create.input, action: 'edit' } } : create
    if (turn === 2) return editing ? JSON.stringify([{ old: '朝霞', text: '暮色' }]) : speak
    if (turn === 3 && !editing) return spoken
    return '完成'
  })
  const first = await f.send('为动画原稿配音')
  expect(first.status, report(first)).toBe('completed')
  expect(await readFile(f.file('scene.html'), 'utf8'), report(first)).toContain('data-duration="1"')
  await writeFile(f.file('line.wav'), wav(3))
  const { documentId, epoch, revision } = await f.host.open(f.file('scene.html'))
  editing = true
  turn = 0
  const edit = await f.send('将朝霞改为暮色', [], [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }], [], await history(first))
  expect(edit.status, report(edit)).toBe('completed')
  const saved = await readFile(f.file('scene.html'), 'utf8')
  expect(saved, report(edit)).toContain('暮色')
  expect(saved).toContain('data-duration="3"')
  expect(f.synth).toHaveBeenCalledTimes(1)
  expect(f.renders).toEqual([])
})

it.each(['single', 'single-retry', 'pair-retry'])('publishes only requested, unfinished parts (%s)', async mode => {
  const pair = mode === 'pair-retry'
  const f = await studio(step => step === 1 ? { ...create, input: { ...create.input, playback, ...pair && { mp4 } } }
    : step === 2 ? scene : '交付完成')
  f.failPlayer(mode !== 'single')
  const run = await f.send(pair ? '交付 MP4 和播放页' : '仅交付播放页')
  const exports = run.tools.filter(t => t.call.name === 'document.export')
  expect(exports.length, report(run)).toBeGreaterThan(0)
  expect(new Set(exports.map(t => t.callId)).size).toBe(exports.length)
  if (pair) expect(await readFile(f.file('film.mp4'), 'utf8')).toBe('movie')
  if (mode !== 'single') {
    expect(run.status, report(run)).not.toBe('completed')
    f.failPlayer(false)
    const next = await f.resume(run)
    expect(next.status, report(next)).toBe('completed')
    expect(next.tools.map(t => t.call.name)).toEqual(['document.export'])
    expect(next.tools[0].call.input).toMatchObject({ format: 'playback-html' })
  } else expect(run.status, report(run)).toBe('completed')
  expect(await readFile(f.file('player.html'), 'utf8')).toContain('播放页')
  expect(writtenPages(run)).toEqual([f.file('scene.html')])
  expect(f.renders.filter(x => x === 'mp4')).toHaveLength(pair ? 1 : 0)
})

it('resumes the author after a stream failure and reuses the confirmed local take', async () => {
  let interrupted = false
  let resumed = false, repeated = false
  const f = await studio((step, request) => {
    if (step === 1) return create
    if (step === 2) return speak
    if (!resumed) { interrupted = true; throw new Error('录音后连接中断') }
    if (request.tools?.some(t => t.name === 'speak')) {
      if (!repeated) { repeated = true; return speak }
      const result = request.messages.findLast(m => m.role === 'tool')
      if (!JSON.stringify(result).includes('durationSeconds')) throw Error('缺少已确认的录音回执')
      return spoken
    }
    return '完成'
  })
  const first = await f.send('配音并创作动画')
  expect(interrupted).toBe(true)
  expect(first.status, report(first)).not.toBe('completed')
  expect(await readdir(f.workspaceRoot)).toEqual(['line.wav'])
  resumed = true
  const next = await f.resume(first)
  expect(next.status, report(next)).toBe('completed')
  expect(repeated).toBe(true)
  expect(f.synth).toHaveBeenCalledTimes(1)
  expect(await readFile(f.file('scene.html'), 'utf8')).toContain('data-duration="1"')
})

it('publishes a ready but unsaved take before resuming the author without another synthesis', async () => {
  let resumed = false
  const f = await studio((step, request) => {
    if (step === 1) return create
    if (step === 2) return speak
    if (!resumed) throw Error('补存前中断')
    const context = JSON.stringify(request.messages)
    if (!context.includes('line.wav') || !context.includes('durationSeconds')) throw Error('缺少补存时长')
    return spoken
  })
  const execute = ExecutionEngine.prototype['executeHost']
  const spy = vi.spyOn(ExecutionEngine.prototype as unknown as { executeHost: typeof execute }, 'executeHost').mockImplementation(
    (async function (this: ExecutionEngine, ...args: Parameters<typeof execute>) {
      if (args[3].name === 'file.save') throw Error('已生成，尚未派发保存')
      return execute.apply(this, args)
    }))
  onTestFinished(() => { spy.mockRestore() })
  const first = await f.send('配音并创作动画')
  spy.mockRestore()
  expect(first.status, report(first)).not.toBe('completed')
  expect(first.tools.find(t => t.call.name === 'media.start')?.result).toMatchObject({ kind: 'read', data: { job: { status: 'ready' } } })
  await expect(readFile(f.file('line.wav'))).rejects.toMatchObject({ code: 'ENOENT' })
  resumed = true
  const next = await f.resume(first)
  expect(next.status, report(next)).toBe('completed')
  expect(next.tools.filter(t => t.call.name === 'file.save' && (t.call.input as { source?: string }).source === 'media:voice-1')).toHaveLength(1)
  expect(f.synth).toHaveBeenCalledTimes(1)
  expect(await readFile(f.file('line.wav'))).toEqual(wav(1))
  expect(await readFile(f.file('scene.html'), 'utf8')).toContain('data-duration="1"')
})

const load = (...names: string[]) => ({ name: 'tools.load', input: { names } })
const resources = { assets: {}, components: {} }
const grant = ({ documentId, epoch, revision }: { documentId: string; epoch: string; revision: number }, pinned = true) =>
  ({ documentId, epoch, revision, pinned, writable: [{ kind: 'document' as const }] })

it('reads a GLX sibling script alongside pinned Markdown', async () => {
  const f = await studio(step => step === 1 ? { name: 'file.read', input: { source: 'project', path: 'main.js' } } : '已读取')
  const project = await f.host.createGlx(createGlxModel({ title: '展台', entry: 'entry.html',
    files: { 'entry.html': Buffer.from('<script src="main.js"></script>'), 'main.js': Buffer.from('window.shows=835') } }))
  const note = await f.host.internalAPI.create({ kind: 'markdown', source: '备注', resources }, 'note.md')
  const run = await f.send('查看工程脚本', [], [grant(project), grant(note)])
  expect(run.tools[0]?.result, report(run)).toMatchObject({ kind: 'read' })
  expect(JSON.stringify(run.tools[0].result)).toContain('shows=835')
})

it('reads a real attachment from a prior message through the material directory', async () => {
  let phase = 0
  const f = await studio((_, request) => {
    if (phase === 1) { phase++; return { name: 'file.list', input: { source: 'material' } } }
    if (phase === 2) {
      phase++
      const data = JSON.parse(String(request.messages.findLast(m => m.role === 'tool')?.content)).data
      return { name: 'file.read', input: { source: 'material', sourceId: data.sources[0].sourceId } }
    }
    return '已收到'
  })
  const text = '松树共有 172 棵'
  const a = await f.materials.receiveBytes({ name: '调查.txt', bytes: Buffer.from(text), source: { kind: 'paste' } })
  const first = await f.send('记下附件', [], [], [{ attachmentId: a.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }])
  phase = 1
  const bind = vi.spyOn(f.host.tools, 'bindMaterialSources')
  const next = await f.send('重读上条消息的调查附件', [], [], [], await history(first))
  expect(bind).toHaveBeenCalledWith(next.runId, [a.id])
  expect(next.tools.map(t => t.result?.kind), report(next)).toEqual(['read', 'read'])
  expect(JSON.stringify(next.tools[1].result)).toContain(text)
})

it('allows a trial in ordinary chat without a preceding edit', async () => {
  const f = await studio(step => step === 1 ? load('view.check') : step === 2 ? { name: 'view.check',
    input: { path: 'index.html', detail: 'state', steps: [{ action: 'click', target: { label: '计数' }, expect: { text: '1' } }] } } : '已试用',
  services => {
    services.htmlActions = { ...preview, execute: async (runId, identity, action) => {
      const state = await preview.execute(runId, identity)
      const clicked = action.name === 'html.click'
      const text = clicked ? '1' : '计数'
      return { ...state, elements: [{ handle: 'counter', role: 'button', label: text, text }],
        ...clicked && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } } }
    } }
  })
  const html = scene + '<button onclick="this.textContent=1">计数</button>'
  await writeFile(f.file('index.html'), html)
  const page = await f.host.open(f.file('index.html'))
  const run = await f.send('只试用计数按钮，不改稿', [], [grant(page, false)])
  expect(run.tools.find(t => t.call.name === 'view.check')?.result, report(run)).toMatchObject({ kind: 'read',
    data: { check: { status: 'passed', appliedSteps: [0] } } })
  expect(run.tools.some(t => ['file.save', 'file.patch', 'file.write'].includes(t.call.name))).toBe(false)
  expect(await readFile(f.file('index.html'), 'utf8')).toBe(html)
})

it('keeps the pinned unsaved note as the only save target next to an active page', async () => {
  const f = await studio((step, request) => {
    if (step !== 1) return '已保存笔记'
    const refs = request.messages.flatMap(message => {
      if (typeof message.content !== 'string') return []
      for (const line of message.content.split('\n')) {
        try {
          const data = JSON.parse(line.slice(line.indexOf('[')))
          if (Array.isArray(data) && data.some(item => item.target)) return data
        } catch { /* not a target list */ }
      }
      return []
    })
    const target = refs.find(ref => ref.name?.includes('note.md'))?.target
    if (!target) throw Error('缺少笔记目标 ' + JSON.stringify(request.messages).slice(0, 900))
    return { name: 'file.save', input: { target } }
  })
  await writeFile(f.file('scene.html'), scene)
  await writeFile(f.file('note.md'), '旧笔记')
  const page = await f.host.open(f.file('scene.html'))
  const note = await f.host.open(f.file('note.md'))
  for (const doc of [note, page]) await f.host.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch,
    actor: 'human', baseRevision: doc.revision, operationId: 'note-' + doc.documentId,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: doc === note ? '手写笔记' : scene + '手改' } } })
  f.start.mockImplementationOnce(function (this: ExecutionEngine, input, ...args) {
    input.fileContext = { references: [], openFiles: [{ path: f.file('scene.html'), documentId: page.documentId, active: true, format: 'html' }] }
    return originalStart.call(this, input, ...args)
  })
  const run = await f.send('只保存笔记', [], [grant({ ...page, revision: page.revision + 1 }, false), grant({ ...note, revision: note.revision + 1 })])
  expect(run.tools[0]?.result, report(run)).toMatchObject({ kind: 'read', data: { documentId: note.documentId } })
  expect(await readFile(f.file('note.md'), 'utf8')).toBe('手写笔记')
  expect(await readFile(f.file('scene.html'), 'utf8')).toBe(scene)
  expect((await f.host.internalAPI.read(page.documentId)).dirty).toBe(true)
})

it('writes the first text into a blank document', async () => {
  const f = await studio((step, request) => {
    if (step > 1) return '已写入'
    const target = JSON.stringify(request.messages.map(m => m.content)).replaceAll('\\"', '"').match(/"target":"([^"]+)"/)?.[1]
    return { name: 'file.write', input: { target, mode: 'replace', content: '第一行' } }
  })
  const draft = await f.host.internalAPI.create({ kind: 'text', source: '', resources }, 'blank.txt')
  const run = await f.send('写入第一行', [], [grant(draft, false)])
  expect(await f.host.internalAPI.read(draft.documentId), report(run)).toMatchObject({ model: { source: '第一行' }, dirty: true })
})

it('saves an independent image resource to its requested path', async () => {
  const source = 'workspace-image:' + 'a'.repeat(64) + ':image_' + 'b'.repeat(64)
  const bytes = await sharp({ create: { width: 7, height: 5, channels: 3, background: '#ff1133' } }).png().toBuffer()
  const never = async (): Promise<never> => { throw Error('不应重新生成配图') }
  const f = await studio(step => step === 1 ? load('file.save') : step === 2
    ? { name: 'file.save', input: { source, destination: '独立配图.png' } } : '已保存', services => {
    services.images = { selection: never, run: never, read: never, stop: never, readResource: never,
      readWorkspaceResource: async (_, ref) => {
        if (ref !== source) throw Error('图片来源不一致')
        return { filename: 'original.png', bytes, mimeType: 'image/png' }
      } }
  })
  const run = await f.send('将配图保存到独立配图.png')
  expect(run.tools.at(-1)?.result, report(run)).toMatchObject({ kind: 'read', data: { status: 'written' } })
  expect(await sharp(f.file('独立配图.png')).metadata()).toMatchObject({ format: 'png', width: 7, height: 5 })
})

it('recovers original command output after the final response disconnects, without a second approval or launch', async () => {
  const launch = vi.fn(async ({ jobId }: { jobId: string }) => ({
    jobId, status: 'running', executionKind: 'local', terminal: false, stopped: false, artifacts: [],
  }))
  const completed = async ({ jobId, runId }: { jobId: string; runId: string }) => ({
    jobId, kind: 'delegation' as const, terminal: true, status: 'ready',
    snapshot: { jobId, runId, executionKind: 'local', status: 'ready', terminal: true, stopped: false, artifacts: [],
      exitCode: 0 },
  })
  let resumed = false, retrieved = false, approvals = 0
  const f = await studio((step, request) => {
    if (step === 1) return load('local.run')
    if (step === 2) return { name: 'local.run', input: { command: process.execPath, args: ['--version'] } }
    if (!resumed) throw new Error('末答断流')
    if (!retrieved) {
      const sourceId = JSON.stringify(request.messages).match(/run:[^"\\ ]+:tool:[^"\\ ]+/)?.[0]
      if (!sourceId) throw new Error('未提供原作业结果引用')
      retrieved = true
      return { name: 'file.read', input: { source: 'history', sourceId } }
    }
    return '原输出已取回'
  }, services => {
    services.delegation!.prepareLocal = async ({ intent }) => ({ executable: intent.command, args: intent.args ?? [],
      cwd: 'workspace', stdinByteLength: 0, sources: [], outputs: [] })
    services.delegation!.authorizeLocal = async () => {}
    services.delegation!.startLocal = launch
    services.jobs!.logs = async () => ({ entries: [{ cursor: 1, time: 1, stream: 'stdout', message: 'original-answer-537' }], nextCursor: 1 })
    services.jobs!.wait = completed
    services.jobs!.status = async ref => {
      if (!launch.mock.calls.some(([job]) => job.jobId === ref.jobId)) throw Object.assign(Error('未开始'), { code: 'unknown-job' })
      return completed(ref)
    }
  }, undefined, false) // Existing command-capable author. The production session cannot launch commands.
  const unsubscribe = f.events.subscribe(event => {
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    const engine = f.start.mock.contexts[0] as ExecutionEngine
    approvals++
    void engine.decide({ runId: event.runId, callId: event.itemId, decision: 'allow' })
  })
  onTestFinished(unsubscribe)
  const first = await f.send('运行一次本机命令并汇报输出')
  expect(launch, report(first)).toHaveBeenCalledTimes(1)
  expect(first.status).not.toBe('completed')
  expect(JSON.stringify(first.tools), report(first)).toContain('original-answer-537')
  resumed = true
  const next = await f.resume(first)
  expect(next.status, report(next)).toBe('completed')
  expect(next.tools.map(t => t.call.name)).toEqual(['file.read'])
  expect(JSON.stringify(next.tools[0].result)).toContain('original-answer-537')
  expect(approvals).toBe(1)
  expect(launch).toHaveBeenCalledTimes(1)
})

it('exports the existing page without an edit or save, and uses distinct operation IDs for the two outputs', async () => {
  const f = await studio(step => {
    if (step !== 1) throw Error('现稿直交不应再调模型')
    return { ...create, input: { ...create.input, action: 'deliver', playback, mp4 } }
  })
  await writeFile(f.file('scene.html'), scene)
  const draft = await f.host.open(f.file('scene.html'))
  const source = spoken.replace('朝霞', '手改朝霞')
  await writeFile(f.file('line.wav'), wav(1))
  await f.host.internalAPI.dispatch({ documentId: draft.documentId, epoch: draft.epoch, baseRevision: draft.revision,
    actor: 'human', operationId: 'manual', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  const live = f.host.registry.get(draft.documentId)
  const run = await f.send('按现稿交付视频和播放页', [], [grant(live.read(), false)])
  expect(f.renderedSources, report(run)).toEqual([source])
  expect(live.read()).toMatchObject({ dirty: true, model: { source } })
  expect(run.status, report(run)).toBe('completed')
  expect(run.tools.map(t => t.call.name)).toEqual(['produce', 'document.export', 'document.export'])
  expect(run.requests.filter(r => r.kind === 'file-author')).toHaveLength(0)
  expect(f.requests).toHaveLength(1)
  expect(f.steps).toEqual(['session', 'mechanical'])
  expect(f.synth).not.toHaveBeenCalled()
  expect(await readFile(f.file('scene.html'), 'utf8')).toBe(scene)
  expect(run.messages[run.deliveryReplyIndex!].content).toContain('film.mp4')
  expect(run.messages[run.deliveryReplyIndex!].content).toContain('player.html')
  expect(new Set(run.tools.slice(1).map(t => t.callId)).size).toBe(2)
  expect(f.renders).toEqual(['mp4'])
  expect(await readFile(f.file('player.html'), 'utf8')).toContain('播放页')
  expect(await readFile(f.file('film.mp4'), 'utf8')).toBe('movie')
})

it('resumes only the unfinished playback of a direct two-part delivery', async () => {
  const f = await studio(step => step === 1 ? { name: 'produce',
    input: { action: 'deliver', to: 'scene.html', playback, mp4 } } : '播放页交付失败。')
  await writeFile(f.file('scene.html'), scene)
  const draft = await f.host.open(f.file('scene.html'))
  f.failPlayer(true)
  const run = await f.send('按现稿导出视频和播放页', [], [grant(draft, false)])
  expect(run.status, report(run)).toBe('partial')
  expect(await readFile(f.file('film.mp4'), 'utf8')).toBe('movie')
  await expect(readFile(f.file('player.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  f.failPlayer(false)
  const next = await f.resume(run)
  expect(next.status, report(next)).toBe('completed')
  expect(next.requests).toHaveLength(0)
  expect(next.tools.map(t => t.call.name)).toEqual(['document.export'])
  expect(next.tools[0].call.input).toMatchObject({ format: 'playback-html' })
  expect(f.renders).toEqual(['mp4', 'playback-html'])
  expect(f.steps).not.toContain('author')
  expect(f.synth).not.toHaveBeenCalled()
  expect(await readFile(f.file('player.html'), 'utf8')).toContain('播放页')
})

it('exports the current offline page without a model rewrite or an implicit save', async () => {
  const f = await studio(() => ({ name: 'produce', input: { action: 'deliver', to: 'scene.html', offline: 'copy.html' } }))
  await writeFile(f.file('scene.html'), scene)
  const { documentId, epoch, revision } = await f.host.open(f.file('scene.html'))
  const source = scene.replace('朝霞', '手改晚霞')
  await f.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: 'manual',
    mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  const live = f.host.registry.get(documentId)
  const run = await f.send('按现稿导出独立网页', [], [grant(live.read(), false)])
  expect(run.status, report(run)).toBe('completed')
  expect(run.tools.map(t => t.call.name)).toEqual(['produce', 'document.export'])
  expect(f.requests).toHaveLength(1)
  expect(f.steps).toEqual(['session', 'mechanical'])
  expect(await readFile(f.file('copy.html'), 'utf8')).toBe(source)
  expect(await readFile(f.file('scene.html'), 'utf8')).toBe(scene)
  expect(live.read().dirty).toBe(true)
})

it.each([false, true])('reviews animation edits at the committed revision with effective replacements (runtime error=%s)', async fault => {
  const url = 'data:image/png;base64,' + (await sharp({ create: { width: 4, height: 4, channels: 3, background: '#112233' } }).png().toBuffer()).toString('base64')
  const observed: { epoch: string; revision: number; source: string }[] = []
  const f = await studio(step => step === 1 ? { ...create, input: { ...create.input, action: 'edit' } }
    : step === 2 ? '<delivery-note frames="0.4">改景</delivery-note>\n[{"old":"朝霞","text":"暮色"}]'
      : fault ? '[{"old":"暮色","text":"暮景"}]' : '已核对',
  services => {
    if (fault) services.htmlActions = { ...preview, execute: async (id, identity) => ({
      ...await preview.execute(id, identity),
      errors: identity.revision === 1 ? [{ level: 'error', message: '场景名未匹配' }] : [],
    }) }
  }, async (draft, seconds) => {
    observed.push({ epoch: draft.epoch, revision: draft.revision, source: String(draft.model.source) })
    return { frames: seconds.map(seconds => ({ seconds, url })), warnings: [] }
  })
  f.start.mockImplementationOnce(function (this: ExecutionEngine, input, ...args) {
    input.selection.connection.capabilities.vision = 'supported'
    return originalStart.call(this, input, ...args)
  })
  await writeFile(f.file('scene.html'), scene)
  const page = await f.host.open(f.file('scene.html'))
  const run = await f.send('将朝霞改为暮色并复看动作', [], [grant(page, false)])
  expect(observed, report(run)).toEqual([{ epoch: page.epoch, revision: page.revision + 1, source: scene.replace('朝霞', '暮色') }])
  const review = JSON.stringify(fault ? f.requests[2]?.messages : f.requests[2]?.messages.at(-1))
  if (fault) {
    expect(review).toContain('场景名未匹配')
    expect(await readFile(f.file('scene.html'), 'utf8')).toBe(scene.replace('朝霞', '暮景'))
  }
  expect(review).toContain('实际替换')
  expect(review).toContain('暮色')
  expect(review).toContain(url)
  expect(f.steps).toEqual(['session', 'author', 'host_apply_and_check', 'author', 'host_apply_and_check'])
  expect(run.status, report(run)).toBe('completed')
  expect(f.renders).toEqual([])
})
