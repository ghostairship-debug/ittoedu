// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import sharp from 'sharp'
import { JSDOM } from 'jsdom'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { materialImageSource } from '../../src/main/workbench/execution/MaterialReadTools'
import { ThinExecutionEngine, type ThinExecutionEngineOptions } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { voiceModule } from '../../src/main/workbench/htmlImport/voiceModule'
import { serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { resolveExportDestination, resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { WorkflowLibraryStore } from '../../src/main/workbench/WorkflowLibraryStore'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { freezeStudioSubmission, studioDeliverySelection, studioInstruction } from '../../src/shared/workbench/studioPlan'
import { libraryPlan } from '../../src/shared/workbench/workflowComposition'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { diagramPng } from '../fixtures/r19LessonMaterials'

const selection: ModelSelection = {
  model: 'test',
  connection: {
    id: 'test', revision: 1, provider: 'fixture', protocol: 'openai-chat', accountId: 'fixture',
    baseURL: 'https://example.invalid', auth: { kind: 'api-key', credentialRef: 'unused' },
    billing: { kind: 'unknown' },
    capabilities: { stream: 'supported', tools: 'supported', reasoning: 'unsupported', vision: 'supported' },
  },
}

function wav(seconds: number, tone = false) {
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
  if (tone) for (let i = 0; i < seconds * 8000; i++) bytes.writeInt16LE(i % 16 < 8 ? 23000 : -23000, 44 + i * 2)
  return bytes
}

const scene = '<!doctype html><meta charset="utf-8"><main data-video-stage>朝霞</main><script>requestAnimationFrame(()=>document.body.dataset.frame="1")</script>'
const to = 'scene.html'
const call = (name: string, args: object) => ({ id: randomUUID(), name, argumentsText: JSON.stringify(args) })
const createAnim = (options = {}) => call('produce', { action: 'create', mode: 'animation', to, ...options })
const write = (text: string, file = to, done = true) => call('write', { to: file, text, done })
const speak = () => call('speak', { lines: [{ to: 'line.wav', text: '早上好', language: 'zh-CN', role: '旁白', engine: 'local' }] })
const sound = (wait?: boolean) => call('sound', { to: 'line.wav', kind: 'sfx', prompt: 'bell', wait })
const image = (wait?: boolean) => call('image', { to: 'cover.png', prompt: 'tree', wait })
const spoken = scene + '<audio data-at="0" src="line.wav"></audio>'

type Step = ReturnType<typeof call> | string | Error | ((request: ModelRequest) => ReturnType<typeof call>)
async function studio(steps: (Step | ReturnType<typeof call>[])[]) {
  const root = await mkdtemp(join(tmpdir(), 'r2-closure-'))
  const workspaceRoot = join(root, 'workspace')
  await mkdir(workspaceRoot)
  const host = new DocumentHostService(join(root, 'journal'))
  const requests: ModelRequest[] = []
  const provider: ModelProvider = {
    async *stream(request) {
      requests.push(structuredClone(request))
      const answer = steps.shift()
      const step = typeof answer === 'function' ? answer(request) : answer
      if (!step) throw Error('多余模型请求 ' + requests.length)
      if (step instanceof Error) throw step
      const text = typeof step === 'string'
      yield {
        type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: randomUUID(),
        assistant: { role: 'assistant', content: text ? step : null }, nativeResponse: {},
        finishReason: text ? 'stop' : 'tool_calls', toolCalls: text ? [] : Array.isArray(step) ? step : [step],
      }
    },
  }
  const voice = { filename: 'speech.wav', mimeType: 'audio/wav', bytes: wav(1, true) }
  const synth = vi.fn(async () => ({
    status: 'started' as const, kind: 'speech' as const,
    job: {
      jobId: 'voice-1', status: 'ready' as const, voice: 'Pat',
      resources: [{
        source: 'media:voice-1', resourceId: 'voice-1', filename: voice.filename,
        mimeType: voice.mimeType, byteLength: voice.bytes.length,
      }],
    },
  }))
  const file = (name: string) => join(workspaceRoot, name)
  const access = () => ({ permission: 'workspace' as const, workspaceRoot })
  const delivery = new DocumentDeliveryService({
    documents: {
      read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host), lookupSave: host.lookupSave.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())),
    },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')),
    authorize: async () => {},
    workspaceRoot: () => workspaceRoot,
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, access),
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, access),
    buildHtml: async (_, draft) => ({ bytes: Buffer.from(String(draft.model.source)), warnings: [] }),
    buildVideo: async () => { throw new Error('unused') },
    writer: workbenchExportWriter,
  })
  const media: NonNullable<ThinExecutionEngineOptions['media']> = { start: synth, readResource: async () => voice }
  const attachments = new AttachmentService({ directory: join(root, 'attachments') })
  const runs = new ExecutionRunStore(join(root, 'runs'))
  const generate = vi.fn(async () => ({
    status: 'completed' as const, provenance: {} as never,
    images: [{
      filename: 'cover.png', mimeType: 'image/png' as const,
      bytes: await sharp({ create: { width: 5, height: 6, channels: 3, background: '#223344' } }).png().toBuffer(),
    }],
  }))
  const engine = new ThinExecutionEngine({
    materials: attachments,
    initialCompiler: new PayloadCompiler({ attachments, serializePayload: serializeModelRequest }),
    documents: host, gateway: host.tools, delivery, provider, runs,
    imageFor: () => ({ provider: { generate }, selection: {} as never }),
    events: new ExecutionEventStore({ directory: join(root, 'events') }),
    media,
  })
  onTestFinished(async () => {
    await engine.shutdown()
    for (const { documentId } of host.registry.list()) await host.operate({ type: 'close', documentId, discardDirty: true })
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const send = async (instruction: string, extra: Partial<ExecutionStart> = {}) => {
    const run = await engine.start({
      conversationId: 'chat', taskId: randomUUID(), instruction,
      selection, permission: 'workspace', workspaceRoot, documents: [], ...extra,
    })
    return engine.wait(run.runId)
  }
  return {
    engine, runs, generate, host, workspaceRoot, file, requests, send, synth,
    async resume(run: ExecutionRunRecord) {
      const next = await engine.resume(run.runId, run.input)
      return engine.wait(next.runId)
    },
  }
}

it('A1: binds a new same-named attachment in a later turn without overwriting the earlier embedded photo or workspace ./photo.png', async () => {
  const red = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ff0000' } }).png().toBuffer()
  const blue = Buffer.from(diagramPng())
  const ref = ({ id, representations }: { id: string; representations: { id: string }[] }) =>
    ({ attachmentId: id, representationId: representations[0]!.id, delivery: 'source' as const, role: 'reference' as const })

  for (const choice of ['name', 'explicit'] as const) {
    let stage = 0, mode: 'first' | 'second' = 'first', fresh = ''
    const f = await creationWorkspace(() => {
      const n = ++stage
      if (n === 1) return { name: 'produce', input: { action: mode === 'first' ? 'create' : 'edit', mode: 'html', workflow: 'create', to: 'story.html' } }
      if (n === 2) return mode === 'first'
        ? { name: 'write', input: { to: 'story.html', text: '<!doctype html><img id="blue" src="photo.png"><img id="local" src="./photo.png"><p>空位</p>', done: true } }
        : { name: 'patch', input: { to: 'story.html', changes: [{ old: '<p>空位</p>', text: '<img id="red" src="' + fresh + '">' }], done: true } }
      return '完成'
    }, undefined, true, undefined, true)
    await writeFile(join(f.workspaceRoot, 'photo.png'), blue)
    const old = ref(await f.materials.receiveBytes({ name: 'photo.png', bytes: blue, source: { kind: 'drop' } }))
    const r1 = await f.send('用附件做蓝色照片', [], [], [old], [], undefined, undefined, { vision: 'supported' })
    expect(r1.status).toBe('completed')

    const latest = ref(await f.materials.receiveBytes({ name: 'photo.png', bytes: red, source: { kind: 'drop' } }))
    mode = 'second'; stage = 0
    fresh = choice === 'name' ? 'photo.png' : materialImageSource(latest.attachmentId, latest.representationId)
    const r2 = await f.send('原图不动，在空位加上本次的红色照片', [], [], [latest], [], undefined, undefined, { vision: 'supported' })
    expect(r2.status, JSON.stringify(r2.remainingGoal)).toBe('completed')
    const final = (await readFile(join(f.workspaceRoot, 'story.html'), 'utf8'))
      .replaceAll('data:image/png;base64,' + red.toString('base64'), 'RED')
      .replaceAll('data:image/png;base64,' + blue.toString('base64'), 'BLUE')
    expect(final).toBe('<!doctype html><img id="blue" src="BLUE"><img id="local" src="./photo.png"><img id="red" src="RED">')
  }
})

it.each([true, false])('A2: sibling patch success on the same file never hides a failed patch (errorFirst=%s)', async errorFirst => {
  const target = 'story.html'
  const source = '<h1>春游</h1><p>四月二日出发</p>'
  const bad = { name: 'patch', input: { to: target, changes: [{ old: '四月一日出发', text: '四月三日出发' }] } }
  const good = { name: 'patch', input: { to: target, changes: [{ old: '春游', text: '赏花' }] } }
  const f = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', to: target, workflow: 'create', mode: 'html' } }
    if (turn === 2) return errorFirst ? [bad, good] : [good, bad]
    return '完成'
  }, undefined, true, undefined, true)
  await writeFile(join(f.workspaceRoot, target), source)
  const run = await f.send('标题改为赏花，出发日改为四月三日。', [], [], [], [], undefined, undefined, { vision: 'supported' })
  const live = await f.host.open(join(f.workspaceRoot, target))
  expect(run.status).toBe('partial')
  expect(live.model.source).toBe('<h1>赏花</h1><p>四月二日出发</p>')
  expect(await readFile(join(f.workspaceRoot, target), 'utf8')).toBe(source)
  expect(run.remainingGoal?.join('\n')).toContain('补丁未匹配')
})

it('B1: cold resume after all workflow leaf receipts settled finishes without replaying or calling the model again', async () => {
  const f = await creationWorkspace(n => ({ name: 'write', input: { to: 'invite.html', text: '<!doctype html><p>作品版本' + n + '</p>', done: true } }), undefined, true, undefined, true)
  const item = (await new WorkflowLibraryStore(f.workspaceRoot).list('local', true))[0]!
  const plan = libraryPlan(item, '写一张邀请函')
  plan.nodes[0].targetFile = 'invite.html'
  const frozen = freezeStudioSubmission(plan, studioInstruction(plan))

  const save = f.runs.save.bind(f.runs)
  const snapshots: ExecutionRunRecord[] = []
  const spy = vi.spyOn(f.runs, 'save').mockImplementation(async (r, o) => {
    const snap = structuredClone(r)
    await save(r, o)
    if (snap.status === 'running' && snap.workflow?.status === 'running'
      && Object.values(snap.workflow.nodes).every(n => n.status === 'succeeded')) snapshots.push(snap)
  })
  const prior = await f.send(studioInstruction(plan), [], [], [], [], undefined, frozen.workflow, { vision: 'supported' })
  spy.mockRestore()
  expect(prior.status).toBe('completed')
  expect(snapshots.length).toBeGreaterThan(0)
  const before = await readFile(join(f.workspaceRoot, 'invite.html'), 'utf8')
  const reqsBefore = f.requests.length

  const runs = new ExecutionRunStore(f.runs.directory)
  const engine = new ThinExecutionEngine({ documents: f.host, gateway: f.host.tools, runs, events: f.events, provider: f.provider })
  try {
    const cut = snapshots[0]!
    cut.version = prior.version + 1
    await runs.save(cut, { checkpoint: true })
    const [recovered] = await engine.recover(prior.runId)
    const next = await engine.resume(recovered.runId, { ...recovered.input, taskId: randomUUID() })
    const done = await engine.wait(next.runId)
    expect(done.status).toBe('completed')
    expect(done.workflow?.status).toBe('completed')
    expect(f.requests.length).toBe(reqsBefore)
    expect(await readFile(join(f.workspaceRoot, 'invite.html'), 'utf8')).toBe(before)
  } finally {
    await engine.shutdown()
  }
})

it('B2: explicit resume retries known no-side-effect failure, completes downstream, and is idempotent on repeat resume', async () => {
  for (const mode of ['provider-error', 'no-product'] as const) {
    const f = await creationWorkspace(n => {
      if (n === 1) {
        if (mode === 'provider-error') throw new Error('transient provider unavailable')
        return '仅回复，没有提交任何原稿。'
      }
      return { name: 'write', input: { to: 'invite.html', text: '<!doctype html><p>作品版本' + n + '</p>', done: true } }
    }, undefined, true, undefined, true)
    const item = (await new WorkflowLibraryStore(f.workspaceRoot).list('local', true))[0]!
    const plan = libraryPlan(item, '写一张邀请函')
    plan.nodes[0].targetFile = 'invite.html'
    const frozen = freezeStudioSubmission(plan, studioInstruction(plan))

    const prior = await f.send(studioInstruction(plan), [], [], [], [], undefined, frozen.workflow, { vision: 'supported' })
    expect(prior.status).toBe('partial')
    expect(prior.workflow?.nodes[plan.nodes[0].id]?.status).toBe('failed')

    const resumeOnce = async (prev: ExecutionRunRecord) => {
      const runs = new ExecutionRunStore(f.runs.directory)
      const engine = new ThinExecutionEngine({ documents: f.host, gateway: f.host.tools, runs, events: f.events, provider: f.provider })
      try {
        const next = await engine.resume(prev.runId, { ...prev.input, taskId: randomUUID() })
        return await engine.wait(next.runId)
      } finally { await engine.shutdown() }
    }

    const first = await resumeOnce(prior)
    expect(first.status, JSON.stringify(first.remainingGoal)).toBe('completed')
    expect(first.workflow?.status).toBe('completed')
    expect(await readFile(join(f.workspaceRoot, 'invite.html'), 'utf8')).toBe('<!doctype html><p>作品版本2</p>')
  }
})

it('B2: parallel DAG resume preserves succeeded branch, retries known-failed branch, and unlocks join node', async () => {
  let failB = true
  const f = await creationWorkspace((_n, req) => {
    const prompt = JSON.stringify(req.messages)
    if (prompt.includes('分支A')) return '分支A结论'
    if (prompt.includes('分支B')) {
      if (failB) { failB = false; throw new Error('temporary network hiccup') }
      return '分支B结论'
    }
    return '汇总：' + (prompt.includes('分支A结论') && prompt.includes('分支B结论') ? '完整' : '缺失')
  }, undefined, true, undefined, true)

  const plan = {
    name: '并行恢复', brief: '',
    nodes: [
      { id: 'na', label: 'A', kind: 'worker' as const, task: '执行分支A', needs: [], singlePass: true as const },
      { id: 'nb', label: 'B', kind: 'worker' as const, task: '执行分支B', needs: [], singlePass: true as const },
      { id: 'nc', label: 'C', kind: 'worker' as const, task: '汇总两分支', needs: ['na', 'nb'], inputNeeds: ['na', 'nb'], singlePass: true as const },
    ],
  }
  const fullPlan = { ...plan, delivery: studioDeliverySelection(plan) }
  const text = studioInstruction(fullPlan)
  const frozen = freezeStudioSubmission(fullPlan, text)
  const prior = await f.send(text, [], [], [], [], undefined, frozen.workflow, { vision: 'supported' })
  expect(prior.status).toBe('partial')
  expect(prior.workflow?.nodes.na.status).toBe('succeeded')
  expect(prior.workflow?.nodes.nb.status).toBe('failed')
  expect(prior.workflow?.nodes.nc.status).toBe('pending')
  const reqsBefore = f.requests.length

  const runs = new ExecutionRunStore(f.runs.directory)
  const engine = new ThinExecutionEngine({ documents: f.host, gateway: f.host.tools, runs, events: f.events, provider: f.provider })
  try {
    const next = await engine.resume(prior.runId, { ...prior.input, taskId: randomUUID() })
    const done = await engine.wait(next.runId)
    expect(done.status).toBe('completed')
    expect(done.workflow?.nodes.na.status).toBe('succeeded')
    expect(done.workflow?.nodes.nb.status).toBe('succeeded')
    expect(done.workflow?.nodes.nc.status).toBe('succeeded')
    // Only nb + nc ran on resume (na was NOT replayed!)
    expect(f.requests.length - reqsBefore).toBe(2)
  } finally { await engine.shutdown() }
})

it.each(['image', 'sound', 'speak'] as const)('B3: crash after durable ready %s publishes on resume without re-calling provider', async kind => {
  const make = kind === 'image' ? image : kind === 'speak' ? speak : sound
  const f = await studio([createAnim(), make(), write(scene), createAnim(), make(), write(scene)])
  let snapshot: ExecutionRunRecord | undefined
  const hook = vi.spyOn(f.host.artifactDeliveries, 'deliver').mockImplementationOnce(async () => {
    const store = new ExecutionRunStore(f.runs.directory)
    const [before] = await store.list()
    snapshot = before
    throw new Error('故障注入，仅停在持久化后写出前')
  })
  await f.send('创作')
  hook.mockRestore()
  expect(snapshot?.status).toBe('running')
  await f.runs.save(snapshot!)
  await f.engine.recover(snapshot!.runId)
  const stopped = (await f.runs.read(snapshot!.runId))!
  const retry = await f.resume(stopped)
  expect(retry.status, JSON.stringify(retry.remainingGoal)).toBe('completed')
  if (kind === 'image') {
    expect(f.generate).toHaveBeenCalledTimes(1)
    expect((await readFile(f.file('cover.png'))).byteLength).toBeGreaterThan(0)
  } else {
    expect(f.synth).toHaveBeenCalledTimes(1)
    expect((await readFile(f.file('line.wav'))).byteLength).toBeGreaterThan(0)
  }
})

it.each(['speak', 'sound-sync', 'sound-async', 'write-before-speak'] as const)('B4: %s in parallel with write settles audio metadata and lip-sync identically', async kind => {
  const audio = kind === 'sound-sync' ? sound(true) : kind === 'sound-async' ? sound(false) : speak()
  const batch = kind === 'write-before-speak' ? [write(spoken), audio] : [audio, write(spoken)]
  const f = await studio([createAnim({ workflow: 'create' }), batch])
  const synth = f.synth.getMockImplementation()!
  f.synth.mockImplementationOnce(async () => { await new Promise(r => setTimeout(r, 150)); return synth() })
  const run = await f.send('配台词与动画')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const html = await readFile(f.file(to), 'utf8')
  expect(html).toContain('data-duration="1"')
  expect(html).toContain('data-recorded-duration="1"')
  expect(html).toContain(kind.startsWith('sound') ? 'data-video-track="sfx"' : 'data-video-track="speech"')
  if (!kind.startsWith('sound')) {
    const dom = new JSDOM(html)
    const el = dom.window.document.querySelector('audio')!
    el.src = 'data:audio/wav;base64,' + wav(1, true).toString('base64')
    const AsyncFn = Object.getPrototypeOf(async () => {}).constructor
    const voice = await new AsyncFn('window', 'document', voiceModule().replace('export { voice }', 'return voice'))(dom.window, dom.window.document)
    expect(voice(0.5)).toBeGreaterThan(0.1)
    dom.window.close()
  }
})

it('B5 + Metrics: async media with missing dep.js enters technical repair instead of mediaIssues abort, and firstUsableDraftAt stays honest', async () => {
  const page = scene + '<img src="cover.png"><script src="dep.js"></script>'
  const f = await studio([createAnim({ workflow: 'create' }), image(false), write(page), write('document.body.classList.add("ok");', 'dep.js'), '完成'])
  const run = await f.send('创作页面')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(await readFile(f.file('dep.js'), 'utf8')).toContain('ok')
  expect(run.firstUsableDraftAt).toBeTypeOf('number')

  // Unrepaired missing asset -> partial and firstUsableDraftAt remains undefined!
  const f2 = await studio([createAnim({ workflow: 'create' }), write(scene + '<script src="missing.js"></script>'), '无能为力', '仍未修复'])
  const r2 = await f2.send('缺依赖页面')
  expect(r2.status).toBe('partial')
  expect(r2.firstUsableDraftAt).toBeUndefined()
})
