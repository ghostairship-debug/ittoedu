// @vitest-environment node
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { HostDeliveryCoordinator } from '../../src/main/workbench/execution/thin/HostDeliveryCoordinator'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { validateWorkflowDefinition } from '../../src/main/workbench/execution/workflowGraph'
import type { FrameSampler } from '../../src/main/workbench/execution/hostObserveService'
import { TurnJournal } from '../../src/main/workbench/execution/thin/TurnJournal'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { RunStoreCheckpointSaver } from '../../src/main/workbench/execution/RunStoreCheckpointSaver'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { WorkflowLibraryStore } from '../../src/main/workbench/WorkflowLibraryStore'
import { libraryPlan } from '../../src/shared/workbench/workflowComposition'
import { compileStudioPlan, freezeStudioSubmission, studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { diagramPng } from '../fixtures/r19LessonMaterials'

const goal = '制作课堂投票'
const html = '<!doctype html><button onclick="this.textContent=1">投票</button>'
const write = (to: string, text: string) => ({ name: 'write', input: { to, text, done: true } })
const quick = async (root: string) => (await new WorkflowLibraryStore(root).list('local', true))[0]!
function freeze(plan: StudioPlan) {
  return freezeStudioSubmission(plan, studioInstruction(plan)).workflow!
}

async function coldResume(f: Awaited<ReturnType<typeof creationWorkspace>>, previous: ExecutionRunRecord) {
  const runs = new ExecutionRunStore(f.runs.directory)
  const engine = new ThinExecutionEngine({ documents: f.host, gateway: f.host.tools, runs, events: f.events, provider: f.provider })
  try {
    const next = await engine.resume(previous.runId, { ...previous.input, workflow: undefined, instruction: '继续' })
    return await engine.wait(next.runId)
  } finally { await engine.shutdown() }
}

it('cold-resumes a native Studio workflow on the original thread and never repeats an unacknowledged write', async () => {
  const f = await creationWorkspace(() => '原稿内容')
  const save = (id: string, needs: string[]) => ({ id, needs, kind: 'tool' as const,
    call: { name: 'file.write', input: { mode: 'create', path: id + '.txt', content: { $ref: { node: 'author', path: ['data', 'text'] } } } } })
  const returned = TurnJournal.prototype.returned
  let receipt: ToolResult | undefined
  const cut = vi.spyOn(TurnJournal.prototype, 'returned').mockImplementation(async function (this: TurnJournal, tool, result) {
    if (tool.call.name !== 'file.write') return returned.call(this, tool, result)
    receipt = result
    throw new Error('lost write acknowledgement')
  })
  const first = await f.send(goal, [], [], [], [], undefined, { name: '原稿交付', schemaVersion: 2, nodes: [
    { id: 'author', kind: 'worker', task: goal, singlePass: true, delegation: { delivery: 'text' } },
    save('first', ['author']), save('last', ['first']),
  ] }, { tools: 'unsupported' }).finally(() => cut.mockRestore())
  expect(first.workflow?.nodes, JSON.stringify(first.failure)).toMatchObject({
    author: { status: 'succeeded' }, first: { status: 'running' }, last: { status: 'pending' },
  })
  expect(await readFile(join(f.workspaceRoot, 'first.txt'), 'utf8')).toBe('原稿内容')
  const runtime = first.workflow!.runtime!
  const head = () => new RunStoreCheckpointSaver(new ExecutionRunStore(f.runs.directory), first.runId, runtime.threadId, 1)
    .getTuple({ configurable: { thread_id: runtime.threadId } })
  expect((await head())?.pendingWrites?.some(([, key]) => key === '__interrupt__')).toBe(true)
  const waiting = await coldResume(f, first)
  expect(waiting.status, JSON.stringify(waiting.failure)).toBe('partial')
  expect(waiting.workflow?.runtime).toEqual(runtime)
  expect(waiting.tools).toEqual([])
  expect(waiting.workflow?.nodes.last.status).toBe('pending')

  // The original owner receives the missing receipt after the first restart.
  const store = new ExecutionRunStore(f.runs.directory), original = (await store.read(first.runId))!
  const write = original.tools.find(t => t.callId === original.workflow!.nodes.first.callId)!
  Object.assign(write, { state: 'returned', result: receipt })
  delete write.observationFailure
  original.version++
  await store.save(original)
  const done = await coldResume(f, waiting)
  expect(done.status, JSON.stringify([done.failure, done.remainingGoal])).toBe('completed')
  expect(done.workflow?.runtime).toEqual(runtime)
  expect(done.workflow?.nodes.first).toMatchObject({ status: 'succeeded', callId: write.callId, runId: first.runId })
  expect(done.tools.map(t => t.call.name)).toEqual(['file.write'])
  expect(await readFile(join(f.workspaceRoot, 'last.txt'), 'utf8')).toBe('原稿内容')
  expect(f.requests).toHaveLength(1)
  expect((await head())?.pendingWrites).toEqual([])
  expect(await store.readWorkflowCheckpoints(done.runId, 'studio:' + done.runId)).toBeNull()
  expect((await coldResume(f, done)).workflow).toBeUndefined()
})

it('reconciles all terminal jobs on the task lineage before dispatching their join', async () => {
  const f = await creationWorkspace(() => { throw new Error('unexpected replay') })
  const jobs = new DelegationJobService({ directory: join(f.workspaceRoot, '..', 'jobs'), copyRootBase: join(f.workspaceRoot, '..', 'copies') })
  const original = langGraphHostRecord(f.workspaceRoot, [
    { id: 'a', kind: 'worker', task: 'a' }, { id: 'b', kind: 'worker', task: 'b' },
    { id: 'join', kind: 'tool', needs: ['a', 'b'], call: { name: 'file.write', input: {
      mode: 'create', path: 'join.txt', content: { $ref: { node: 'a', path: ['data', 'status'] } },
    } } },
  ])
  original.status = 'partial'
  original.workflow!.status = 'paused'
  for (const id of ['a', 'b']) {
    const jobId = 'delegate-' + id, runId = original.runId
    await jobs.startSnapshot({ runId, jobId, taskId: jobId, sources: [
      { name: 'draft.txt', source: 'draft.txt', version: '1', mimeType: 'text/plain', bytes: Buffer.from(id) },
    ] })
    expect((await jobs.wait(runId, jobId, 5000)).status).toBe('ready')
    original.workflow!.nodes[id] = { runId, callId: id, jobId, status: id === 'a' ? 'running' : 'failed' }
  }
  await f.runs.save(original)
  const done = await coldResume(f, original)
  expect(done.status, JSON.stringify([done.failure, done.remainingGoal, done.tools])).toBe('completed')
  expect(done.tools.map(t => t.call.name)).toEqual(['file.read', 'file.read', 'file.write'])
  for (const id of ['a', 'b']) expect(done.workflow?.nodes[id]).toMatchObject({
    callId: id, runId: original.runId, resultRunId: done.runId, status: 'succeeded',
  })
  expect(await readFile(join(f.workspaceRoot, 'join.txt'), 'utf8')).toBe('ready')
})

it.each(['supported', 'unsupported'] as const)('delivers direct HTML with no provider tool declaration (%s)', async tools => {
  const f = await creationWorkspace(() => html)
  const picture = await f.materials.receiveBytes({ name: '参考.png', bytes: diagramPng(), source: { kind: 'drop' } })
  const plan: StudioPlan = { name: '直出', brief: goal, nodes: [
    { id: 'npage', kind: 'html', label: '投票', needs: [], singlePass: true, task: goal, targetFile: 'vote.html' },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  const run = await f.send(goal, [], [], [{ attachmentId: picture.id, representationId: picture.representations[0].id,
    delivery: 'inline', role: 'reference' }], [], undefined, freeze(plan), { tools, vision: 'supported' })
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe('completed')
  expect(f.requests).toHaveLength(1)
  expect(run.requests).toHaveLength(1)
  expect(run.initialPayload?.delivery.status).toBe('sent')
  expect(f.requests[0].tools).toEqual([])
  expect(JSON.parse(serializeModelPayload(f.requests[0]))).not.toHaveProperty('tools')
  expect(JSON.stringify(f.requests[0].messages)).toContain('data:image/png;base64,')
  expect(await readFile(join(f.workspaceRoot, 'vote.html'), 'utf8')).toContain('投票')
})

it.each(['syntax', 'asset', 'report', 'fixed'])('bounds technical repair and never grants observation (%s)', async kind => {
  const frames = vi.fn()
  const f = await creationWorkspace(n => {
    if (n > 3) throw Error('超过两次重修')
    const bad = kind === 'asset' ? '<img src="missing.png">' : '<script>let x = ;</script>'
    return write('work.html', kind === 'fixed' && n === 3 ? html : '<main>' + n + '</main>' + bad)
  }, undefined, true, undefined, true, frames)
  const plan = libraryPlan(await quick(f.workspaceRoot), goal)
  plan.nodes[0].targetFile = 'work.html'
  if (kind === 'report') plan.nodes[0].author!.reportOnly = true
  const run = await f.send(goal, [], [], [], [], undefined, compileStudioPlan(plan), { vision: 'supported' })
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe(kind === 'fixed' ? 'completed' : 'partial')
  expect(f.requests, JSON.stringify(run.remainingGoal)).toHaveLength(kind === 'report' ? 1 : 3)
  expect(run.requests.length).toBe(f.requests.length)
  for (const request of f.requests) expect(request.tools?.map(t => t.name)).not.toContain('observe')
  for (const request of f.requests.slice(1)) expect(JSON.stringify(request.messages)).toContain('按宿主事实修复')
  expect(frames).not.toHaveBeenCalled()
  if (kind === 'fixed') expect(await readFile(join(f.workspaceRoot, 'work.html'), 'utf8')).toBe(html)
})

it.each(['missing-duration', 'write-conflict', 'missing-audio'] as const)('only returns technical delivery errors to the author (%s)', async failureCode => {
  const f = await creationWorkspace(n => write('work.html', html + n))
  const plan = libraryPlan(await quick(f.workspaceRoot), goal)
  plan.nodes[0].targetFile = 'work.html'
  const deliver = vi.spyOn(HostDeliveryCoordinator.prototype, 'deliver').mockResolvedValue({
    status: 'partial', missing: ['source'], targets: [{ kind: 'source', destination: 'work.html',
      status: 'failed', error: failureCode, failureCode }],
  })
  try {
    const run = await f.send(goal, [], [], [], [], undefined, freeze(plan))
    expect(run.status).toBe('partial')
    expect(f.requests).toHaveLength(failureCode === 'missing-duration' ? 3 : 1)
    expect(deliver).toHaveBeenCalledTimes(f.requests.length)
  } finally { deliver.mockRestore() }
})

it('keeps the work history and the user’s latest edits across two frozen author runs', async () => {
  const f = await creationWorkspace(n => n === 1 ? write('work.html', html) : {
    name: 'patch', input: { to: 'work.html', changes: [{ old: '投票', text: '举手' }], done: true },
  })
  const plan = libraryPlan(await quick(f.workspaceRoot), goal)
  plan.nodes[0].targetFile = 'work.html'
  const send = () => f.send(plan.brief, [], [], [], [], undefined, freeze(plan))
  expect((await send()).status).toBe('completed')
  const path = join(f.workspaceRoot, 'work.html')
  const doc = await f.host.open(path)
  const manual = html + '<footer>教师手改</footer>'
  await f.host.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
    operationId: crypto.randomUUID(), baseRevision: doc.revision, mutation: { type: 'command',
      command: { type: 'markdown.replace', source: manual } } })
  plan.brief = '只修改按钮文字'
  plan.nodes[0].author!.action = 'edit'
  const edited = await send()
  expect(edited.status, JSON.stringify(edited.remainingGoal)).toBe('completed')
  expect(f.requests).toHaveLength(2)
  expect(JSON.stringify(f.requests[1].messages)).toContain(goal)
  expect(JSON.stringify(f.requests[1].messages.at(-1))).toContain('教师手改')
  expect(await readFile(path, 'utf8')).toBe(manual.replace('投票', '举手'))
})

it.each(['draft', 'single'] as const)('keeps inline syntax validation for draft-only and single-review compiled authors (%s)', async mode => {
  const frameUrl = 'data:image/png;base64,' + Buffer.from(diagramPng()).toString('base64')
  const frames = vi.fn(async (_snapshot: unknown, times: number[], _signal?: AbortSignal, _timing?: unknown, options?: { views?: string[] }) => ({
    warnings: [],
    frames: (options?.views ?? times).map((_, i) => ({ seconds: i, width: 4, height: 3, url: frameUrl, pixelHash: 'fixture' })),
  }))
  const f = await creationWorkspace(n => n === 1
    ? write('work.html', '<script>let x = ;</script>')
    : n === 2 ? write('work.html', html) : '核查无误', undefined, true, undefined, true, frames)
  const plan = libraryPlan(await quick(f.workspaceRoot), goal)
  plan.nodes[0].targetFile = 'work.html'
  if (mode === 'draft') {
    plan.nodes[0].deliver = false
    plan.delivery = { key: 'a'.repeat(12), nodes: [] }
  } else {
    plan.nodes[0].author!.observation = 'single'
  }
  const run = await f.send(goal, [], [], [], [], undefined, compileStudioPlan(plan), { vision: 'supported' })
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe('completed')
  expect(f.requests).toHaveLength(mode === 'draft' ? 2 : 3)
  expect(JSON.stringify(f.requests[1].messages)).toContain('syntaxErrors')
  expect(frames).toHaveBeenCalledTimes(mode === 'draft' ? 0 : 1)
})

it('leaves a discussion on the one-request main session', async () => {
  const f = await creationWorkspace(() => '可以先讨论。')
  const run = await f.send('只讨论快速创作的利弊，不制作网页')
  expect(run.status).toBe('completed')
  expect(run.workflow).toBeUndefined()
  expect(run.requests.map(r => r.role)).toEqual(['main_session'])
  expect(run.tools).toEqual([])
})

const stage = { width: 360, height: 640, fps: 24, duration: 8, renderMode: 'absolute', assetsReady: true }
const region = { x: 10, y: 400, width: 120, height: 80 }
const portraitFrames = () => vi.fn<FrameSampler>(async (_, times, _signal, _timing, options) => {
  const url = 'data:image/png;base64,' + Buffer.from(diagramPng()).toString('base64')
  const selected = options?.selectTimes?.(stage.duration) ?? times
  return { stage, warnings: ['字体延迟'], errors: ['示例运行异常'],
    frames: selected.map(seconds => ({ seconds, width: options?.region?.width ?? stage.width,
      height: options?.region?.height ?? stage.height, url, pixelHash: 'same' })),
    tracks: [{ id: 'voice', track: 'speech', at: 0, duration: 1, loop: false, playbackRate: 1 }],
    levels: [{ seconds: 1, from: .9, to: 1.1, sound: '对白', measurement: { rms: .15, peak: .3, sound: '对白', partial: false } }] }
})

async function reviewPlan(root: string, mode: 'single' | 'multi') {
  const item = (await new WorkflowLibraryStore(root).list('local', true)).find(item => item.id === 'builtin:' + mode)!
  const plan = libraryPlan(item, goal)
  plan.nodes[0].targetFile = 'work.html'
  return plan
}

it('runs builtin:single through a portrait range, author read, one multi-file repair and delivery', async () => {
  const sample = portraitFrames()
  const f = await creationWorkspace(n => {
    if (n === 1) return [{ name: 'write', input: { to: 'detail.txt', text: '说明一' } },
      { name: 'write', input: { to: 'work.html', text: html, done: true,
        check: { range: [1, 3], count: 3, region, duration: 10, fps: 25, includeAudio: true } } }]
    if (n === 2) return { name: 'read', input: { from: 'detail.txt', start: 0, end: 3 } }
    if (n === 3) return [{ name: 'patch', input: { to: 'detail.txt', changes: [{ old: '说明一', text: '说明二' }] } },
      { name: 'patch', input: { to: 'work.html', changes: [{ old: '投票', text: '举手' }], done: true } }]
    throw Error('不应再次核查')
  }, undefined, true, undefined, true, sample)
  const plan = await reviewPlan(f.workspaceRoot, 'single')
  const run = await f.send(goal, [], [], [], [], undefined, freeze(plan), { vision: 'supported' })
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(run.workflow?.runtime?.kind).toBe('langgraph')
  expect(run.workflow?.nodes).toMatchObject({ nauthor: { status: 'succeeded' }, 'nauthor:save': { status: 'succeeded' } })
  expect(sample).toHaveBeenCalledOnce()
  expect(sample.mock.calls[0][1]).toEqual([1, 2, 3])
  expect(sample.mock.calls[0][4]).toMatchObject({ autoSize: true, region, fps: 25, duration: 10, includeAudio: true })
  expect(f.requests[1].tools?.map(t => t.name)).toEqual(['read', 'patch'])
  const message = f.requests[1].messages.at(-1)!.content as { text?: string; type: string }[]
  const facts = JSON.parse(message.find(p => p.text?.includes('本轮稿件画面'))!.text!.split('\n').at(-1)!)
  expect(facts).toMatchObject({ revision: sample.mock.calls[0][0].revision, stage, region, times: [1, 2, 3],
    coordinates: expect.stringContaining('左上'), errors: ['示例运行异常'], warnings: ['字体延迟'], audioTags: [],
    audio: { notice: expect.stringContaining('未听取真实音频'), tracks: [{ track: 'speech' }], levels: [{ measurement: { rms: .15 } }] } })
  expect(facts.frames[2].duplicateOf).toBe(1)
  expect(JSON.stringify(message)).toContain('data:image/jpeg')
  expect(JSON.stringify(f.requests[2].messages.at(-1))).toContain('说明一')
  expect(await readFile(join(f.workspaceRoot, 'detail.txt'), 'utf8')).toBe('说明二')
  expect(await readFile(join(f.workspaceRoot, 'work.html'), 'utf8')).toContain('举手')
})

it('runs builtin:multi with normalized cache hits and re-observes a new revision', async () => {
  const sample = portraitFrames()
  const f = await creationWorkspace(n => {
    if (n === 1) return { name: 'write', input: { to: 'work.html', text: html } }
    if (n === 4) return { name: 'patch', input: { to: 'work.html', changes: [{ old: '投票', text: '举手' }] } }
    if (n === 6) return '已复看'
    return { name: 'observe', input: { times: n === 2 ? [3, 1, 3] : [1, 3], includeAudio: true } }
  }, undefined, true, undefined, true, sample)
  const plan = await reviewPlan(f.workspaceRoot, 'multi')
  plan.nodes[0].author!.rounds = 2
  const run = await f.send(goal, [], [], [], [], undefined, freeze(plan), { vision: 'supported' })
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(sample.mock.calls.map(([doc]) => doc.model.source)).toEqual([html, html.replace('投票', '举手')])
  expect(f.requests[2].messages.filter(m => m.role === 'tool').at(-1)?.content).toContain('未听取真实音频')
  expect(f.requests[3].messages.filter(m => m.role === 'tool').at(-1)?.content)
    .toEqual(f.requests[2].messages.filter(m => m.role === 'tool').at(-1)?.content)
  expect(await readFile(join(f.workspaceRoot, 'work.html'), 'utf8')).toContain('举手')
})

it.each(['single', 'multi'] as const)('keeps builtin:%s reportOnly read-only after submission, including failed delivery', async mode => {
  const sample = portraitFrames()
  const f = await creationWorkspace(n => n === 1 ? write('work.html', html + '<img src="missing.png">')
    : n === 2 ? { name: 'read', input: { start: 0, end: 20 } } : '缺少图片', undefined, true, undefined, true, sample)
  const plan = await reviewPlan(f.workspaceRoot, mode)
  Object.assign(plan.nodes[0].author!, { reportOnly: true, rounds: 2 })
  const run = await f.send(goal, [], [], [], [], undefined, freeze(plan), { vision: 'supported' })
  expect(run.status).toBe('partial')
  expect(run.workflow?.nodes.nauthor.status).toBe('succeeded')
  expect(run.workflow?.nodes['nauthor:save'].status).toBe('failed')
  expect(run.remainingGoal?.join()).toContain('缺少图片')
  expect(sample).toHaveBeenCalledOnce()
  expect(sample.mock.calls[0][4]?.views).toBeUndefined()
  expect(sample.mock.calls[0][4]?.selectTimes?.(8)).toEqual([1, 3, 5, 7])
  expect(f.requests).toHaveLength(3)
  for (const req of f.requests.slice(1))
    expect(req.tools?.map(t => t.name)).toEqual(mode === 'multi' ? ['read', 'observe'] : ['read'])
  expect(run.tools.filter(t => ['patch', 'write'].includes(t.call.name))).toHaveLength(1)
})

it.each([[], ['n1'], undefined].map(inputNeeds => ({ inputNeeds })))('waits for both dependencies and selects worker and author context $inputNeeds', async ({ inputNeeds }) => {
  const f = await creationWorkspace((_n, req) => {
    const body = JSON.stringify(req.messages)
    if (body.includes('左侧任务')) return 'LEFT-PAYLOAD'
    if (body.includes('右侧任务')) return 'RIGHT-PAYLOAD'
    return body.includes('下游作者') ? write('work.html', html) : '汇总完成'
  })
  const plan = await reviewPlan(f.workspaceRoot, 'single')
  const author = plan.nodes[0]
  author.author!.observation = 'none'
  const edges = { needs: ['n1', 'n2'], ...(inputNeeds && { inputNeeds }) }
  plan.nodes = [{ id: 'n1', label: '左', task: '左侧任务', kind: 'worker', needs: [] },
    { id: 'n2', label: '右', task: '右侧任务', kind: 'worker', needs: [] },
    { id: 'n3', label: '汇总', task: '下游汇总', kind: 'worker', ...edges },
    { ...author, task: '下游作者', ...edges }]
  const run = await f.send(goal, [], [], [], [], undefined, freeze(plan))
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const nodes = run.workflow!.nodes
  for (const id of ['n3', 'nauthor']) expect(nodes[id].startedAt!).toBeGreaterThanOrEqual(Math.max(nodes.n1.finishedAt!, nodes.n2.finishedAt!))
  const requests = f.requests.map(req => JSON.stringify(req.messages)).filter(text => text.includes('下游'))
  expect(requests).toHaveLength(2)
  for (const body of requests) {
    expect(body.includes('LEFT-PAYLOAD')).toBe(inputNeeds === undefined || inputNeeds.includes('n1'))
    expect(body.includes('RIGHT-PAYLOAD')).toBe(inputNeeds === undefined)
  }
})

it('rejects invalid inputNeeds at both plan and workflow boundaries', () => {
  const node = { id: 'n1', label: '任务', task: goal, kind: 'worker' as const, needs: [], inputNeeds: ['n2'] }
  expect(() => compileStudioPlan({ name: goal, brief: '', nodes: [node] })).toThrow(/inputNeeds/)
  expect(() => validateWorkflowDefinition({ schemaVersion: 2, name: goal, nodes: [node] })).toThrow(/inputNeeds/)
})
