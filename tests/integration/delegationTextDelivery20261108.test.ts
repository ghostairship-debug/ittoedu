// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HostToolCoordinator, type HostToolServices } from '../../src/core/tools/HostToolServices'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { childRequirementsBrief, createNativeTaskRequirementsSource, nativeBriefMarker } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { nativeTaskDelivery } from '../../src/core/tools/NativeTaskDelivery'
import type { DelegationExecutionResult } from '../../src/main/workbench/delegation/CodexDelegationRunner'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'

const roots: string[] = [], services: DelegationJobService[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.cancelRun('parent')))
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })))
})
const input = { runId: 'parent', jobId: 'native-text', taskId: 'text-delivery', permission: 'workspace' as const,
  intent: { goal: '使用工具核对来源，只交付文字', delivery: 'text' as const } }
const result: DelegationExecutionResult = { taskId: input.taskId, status: 'verified', artifacts: [],
  candidateComplete: true, childRunId: 'child', summary: 'A compact summary is not a final deliverable.',
  reason: 'child completed', externalChangesPossible: true }
async function fixture(run: NativeTaskRunner['run'], requirements?: NativeTaskRunner['requirements']) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-text-delivery-'))
  roots.push(root)
  const locations = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies') }
  const options = { ...locations, nativeRunner: { run, requirements, available: () => true, message: async () => {} } }
  const service = new DelegationJobService(options)
  services.push(service)
  return { service, options }
}

/** Exercise real Job copies, references and artifact sealing with a journal-only child engine. */
async function isolatedTask(options: { files?: boolean; truncated?: boolean; textProduct?: string }) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-frozen-resume-'))
  roots.push(root)
  const selection = { model: 'fixture', connection: { id: 'fixture', capabilities: { vision: 'unsupported' } } } as ModelSelection
  const parent: ExecutionRunRecord = { schemaVersion: 1, runId: 'parent', version: 1, status: 'running',
    createdAt: 0, updatedAt: 0, messages: [], tools: [], requests: [], initialMessageCount: 0,
    input: { conversationId: 'fixture', taskId: 'fixture', instruction: 'PARENT_PRIVATE', selection, permission: 'workspace', documents: [] } }
  const runs = new Map([[parent.runId, parent]])
  const body = '~~~html\n<p>交付正文</p>\n~~~'
  const start: NativeExecutionEnginePort['start'] = async (request, _, prepared, startOptions) => {
    const child: ExecutionRunRecord = { ...parent, input: request, runId: 'child-' + runs.size, status: 'completed',
      delegatedBy: startOptions?.delegatedBy, messages: [{ role: 'assistant', content: body }],
      requests: [{ requestId: 'final', state: 'completed', finishReason: 'stop', assistantMessageIndex: 0 }] }
    runs.set(child.runId, child)
    await prepared?.(child)
    if (options.files) await fs.writeFile(path.join(request.workspaceRoot!, 'result.md'), '正文')
    return child
  }
  const engine: NativeExecutionEnginePort = {
    read: async id => runs.get(id) ?? null, wait: async id => runs.get(id)!, start,
    resume: async (id, request, prepared, settings) => {
      const child = await start(request, undefined, prepared, settings)
      child.continuedFrom = id
      return child
    },
    stop: vi.fn(), subscribe: () => () => {}, message: vi.fn(),
    workflowHandoff: vi.fn(async () => ({ context: { mode: 'isolated', shared: 'ORIGINAL' },
      current: { id: 'worker', task: input.intent.goal, textProduct: options.textProduct,
        singlePass: !options.files, inputs: { provided: 'x'.repeat(options.truncated ? 24000 : 4) } } })),
  }
  const runner = new NativeTaskRunner({ engine: () => engine })
  const service = new DelegationJobService({ directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'), nativeRunner: runner })
  services.push(service)
  const intent = options.files ? { ...input.intent, delivery: 'files' as const, outputs: ['result.md'] } : input.intent
  await service.startNative({ ...input, intent, sources: [] })
  const first = await service.wait(input.runId, input.jobId, 5000)
  expect(first.status, first.reason).toBe('ready')
  const child = runs.get(first.childRunId!)!
  const brief = childRequirementsBrief(child, input.runId)!
  const resume = async (user: boolean) => {
    const opened = user
      ? await service.resumeFromUser({ runId: input.runId, jobId: input.jobId, submissionId: 'follow-up', text: '续接', permission: 'workspace' })
      : await service.resumeNative({ ...input, jobId: 'continued', taskId: 'next', sourceRunId: input.runId,
        sourceJobId: input.jobId, intent: { ...intent, goal: '续接' }, sources: [] })
    return service.wait(input.runId, opened.jobId, 5000)
  }
  return { body, service, engine, child, brief, runs, resume }
}

it.each(['short', 'legacy', 'truncated'])('continues a %s file handoff from both parent and child views', async mode => {
  const { brief, child, runs, engine, resume } = await isolatedTask({ files: true, truncated: mode === 'truncated' })
  const [reference] = brief.requirements as Array<{ source: string; path: string; version: string; byteLength: number;
    advisory: { workflow: { modelDelivery?: unknown } } }>
  expect(!!reference!.advisory.workflow.modelDelivery).toBe(mode === 'truncated')
  expect(brief.sources).toEqual([{ source: 'task-requirements:parent', path: reference!.path, version: reference!.version,
    byteLength: reference!.byteLength, mimeType: 'application/json' }])
  if (mode === 'legacy') {
    brief.sources = []
    child.input.instruction = child.input.instruction.split(nativeBriefMarker)[0] + nativeBriefMarker + JSON.stringify(brief)
  }
  for (const user of [false, true]) {
    const continued = await resume(user)
    expect(continued, continued.reason).toMatchObject({ status: 'ready', resumedFrom: { childRunId: child.runId } })
    const current = runs.get(continued.childRunId!)!
    expect(childRequirementsBrief(current, input.runId)).toMatchObject({ sharedBrief: 'ORIGINAL', goal: expect.stringContaining('续接') })
    expect(JSON.stringify(current.input)).not.toContain('PARENT_PRIVATE')
  }
  expect(engine.workflowHandoff).toHaveBeenCalledOnce()
})

it('rejects changed frozen bytes even with a historical inline reference and the same file length', async () => {
  const { brief, child, runs, resume } = await isolatedTask({ files: true })
  brief.sources = []
  child.input.instruction = child.input.instruction.split(nativeBriefMarker)[0] + nativeBriefMarker + JSON.stringify(brief)
  const filename = path.join(child.input.workspaceRoot!, (brief.requirements as { path: string }[])[0]!.path)
  await fs.writeFile(filename, (await fs.readFile(filename, 'utf8')).replace('ORIGINAL', 'MODIFIED'))
  expect(await resume(true)).toMatchObject({ status: 'failed', executionStarted: false, reason: expect.stringContaining('冻结需求') })
  expect(runs.size).toBe(2)
})

it.each(['site/lesson.html', 'notes/report.md', undefined])('keeps text product %s across continuation without singlePass', async textProduct => {
  const { service, runs, resume, body } = await isolatedTask({ textProduct })
  const continued = await resume(false), entry = textProduct ?? 'report.md'
  expect(continued, continued.reason).toMatchObject({ status: 'ready', outputNames: [entry] })
  const brief = childRequirementsBrief(runs.get(continued.childRunId!)!, input.runId)!
  const [reference] = brief.requirements as Record<string, unknown>[]
  expect(reference!.singlePass).toBeUndefined()
  expect(reference!.textProduct).toBe(textProduct)
  const artifact = await service.readArtifact(input.runId, continued.jobId, entry)
  expect(new TextDecoder().decode(artifact.bytes)).toBe(entry.endsWith('.html') ? '<p>交付正文</p>' : body)
})

it('requires explicit text delivery and resumes it through the original child owner', async () => {
  const task = { goal: 'one unit' }
  expect(nativeTaskDelivery.safeParse({ ...task, delivery: 'text' }).success).toBe(true)
  expect(nativeTaskDelivery.safeParse({ ...task, outputs: ['candidate.html'] }).success).toBe(true)
  expect(nativeTaskDelivery.safeParse(task).success).toBe(false)
  expect(nativeTaskDelivery.safeParse({ ...task, outputs: [] }).success).toBe(false)
  expect(nativeTaskDelivery.safeParse({ ...task, delivery: 'text', outputs: ['missing.html'] }).success).toBe(false)
  const h = await fixture(async request => ({ ...result, taskId: request.taskId,
    textDelivery: { text: request.taskId, complete: true } }))
  await h.service.startNative(input)
  expect((await h.service.wait(input.runId, input.jobId, 5000)).status).toBe('ready')
  const resume = { ...input, sourceRunId: input.runId, sourceJobId: input.jobId, jobId: 'continued', taskId: 'revised' }
  // Exercise the runtime owner with a malformed external request outside the typed contract.
  const invalid = { ...resume, intent: { ...input.intent, outputs: ['missing.html'] } }
  await expect(h.service.resumeNative(invalid as unknown as typeof resume))
    .rejects.toMatchObject({ code: 'invalid-input' })
  await h.service.resumeNative(resume)
  expect(await h.service.wait(input.runId, resume.jobId, 5000)).toMatchObject({ status: 'ready',
    resumedFrom: { runId: input.runId, jobId: input.jobId, childRunId: result.childRunId } })
  for (const { jobId, taskId } of [input, resume])
    expect(new TextDecoder().decode((await h.service.readArtifact(input.runId, jobId, 'report.md')).bytes)).toBe(taskId)
})

it('seals the full final body with incomplete status and keeps a frozen report.md source intact', async () => {
  const text = '完整保留目前正文，任务仍有未完部分。'.repeat(700)
  let workspace = ''
  const run = vi.fn<NativeTaskRunner['run']>(async request => {
    workspace = request.copyRoot
    expect(request.sources[0].name).toBe('report.md')
    return { ...result, textDelivery: { text, complete: false } }
  })
  const h = await fixture(run)
  await h.service.startNative({ ...input, sources: [{ source: 'report.md', name: 'report.md', mimeType: 'text/markdown',
    bytes: new TextEncoder().encode('原始材料，不可被宿主报告覆盖'), version: 'frozen' }] })
  const ready = await h.service.wait('parent', input.jobId, 5000)
  expect(ready).toMatchObject({ status: 'ready', candidateComplete: false, childRunId: 'child',
    artifacts: [{ name: 'report.md', byteLength: Buffer.byteLength(text) }] })
  expect(ready.summary).toContain('文字成果已封存（不完整）')
  expect(ready.summary).toContain(`${input.jobId}@report.md`)
  expect(ready.summary).not.toContain(text.slice(0, 30))
  expect(ready.summary).not.toContain(result.summary)
  expect(await fs.readFile(path.join(workspace, 'report.md'), 'utf8')).toBe('原始材料，不可被宿主报告覆盖')
  const restored = new DelegationJobService(h.options)
  expect((await restored.status('parent', input.jobId)).summary).toBe(ready.summary)
  const sealed = await restored.readArtifact('parent', input.jobId, 'report.md')
  expect(Buffer.from(sealed.bytes).toString()).toBe(text)
  expect(sealed.candidateComplete).toBe(false)
})

it.each(['pages/index.html', 'report.md'])('carries referenced originals with the sealed %s body to a downstream reader', async entry => {
  const image = 'jobs/delegate-photos/assets/原图 1.png'
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
  const relative = path.posix.relative(path.posix.dirname(entry), image)
  const url = relative.replace(' ', '%20')
  const text = entry === 'report.md' ? `![原图](${url})` : `<img src="${url}"><img src="../../outside.png">`
  let workspace = ''
  const { service, options } = await fixture(async request => {
    workspace = request.copyRoot
    return { ...result, textDelivery: { text, complete: true } }
  }, entry === 'report.md' ? undefined : async runId => createNativeTaskRequirementsSource({ runId, input: { instruction: '' } },
    { context: { mode: 'isolated' }, current: { id: 'page', task: '制作网页', textProduct: entry } }))
  const jobId = 'delegate-page'
  await service.startNative({ ...input, jobId, sources: [image, 'unused.png'].map(name => ({ name, bytes: png,
    source: delegationArtifactSource('delegate-photos', name), mimeType: 'image/png', version: 'frozen' })) })
  const ready = await service.wait(input.runId, jobId, 5000)
  expect(ready).toMatchObject({ status: 'ready', outputNames: [entry], artifacts: [{ name: entry }, { name: image }] })
  await fs.unlink(path.join(workspace, image))

  const restored = new DelegationJobService(options)
  const status: NonNullable<HostToolServices['jobs']>['status'] = async ref => {
    const snapshot = await restored.status(ref.runId, ref.jobId)
    return { kind: 'delegation', jobId: ref.jobId, status: snapshot.status, terminal: snapshot.terminal, snapshot }
  }
  const host = new HostToolCoordinator({ jobs: { status, wait: status, logs: vi.fn(), cancel: vi.fn() },
    delegation: { availability: vi.fn(), startManaged: vi.fn(), cancel: vi.fn(), cancelRun: vi.fn(),
      readArtifact: (...args) => restored.readArtifact(...args) } }, {} as never, {} as never)
  await host.beginRun({ runId: input.runId, actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: workspace } })
  const group = await host.readArtifactGroup(input.runId, delegationArtifactSource(jobId, entry))
  expect(group?.text).toEqual(text)
  expect(group?.siblingFiles?.get(relative)).toEqual(new Uint8Array(png))
})

it('does not seal a progress summary when the executor has no authoritative final text', async () => {
  const h = await fixture(async () => result)
  await h.service.startNative(input)
  const failed = await h.service.wait('parent', input.jobId, 5000)
  expect(failed).toMatchObject({ status: 'failed', childRunId: 'child', artifacts: [] })
  expect(failed.summary).toContain('无可交付的封存正文')
  expect(failed.summary).not.toContain(result.summary)
  expect(failed.reason).toContain('没有可封存的最终正文')
  await expect(h.service.readArtifact('parent', input.jobId, 'report.md')).rejects.toMatchObject({ code: 'artifact-not-ready' })
})

async function settleChild(journal: Pick<ExecutionRunRecord, 'status' | 'requests' | 'messages'> & { tools?: ExecutionRunRecord['tools'] }) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-text-final-'))
  roots.push(root)
  const selection = { model: 'fixture', connection: { id: 'fixture' } } as ModelSelection
  const parent: ExecutionRunRecord = { schemaVersion: 1, runId: 'parent', version: 1, status: 'running',
    createdAt: 0, updatedAt: 0, messages: [], tools: [], requests: [], initialMessageCount: 0,
    input: { conversationId: 'fixture', taskId: 'fixture', instruction: 'fixture', selection, permission: 'workspace', documents: [] } }
  const child: ExecutionRunRecord = { ...parent, runId: 'child', ...journal }
  const port = { read: async () => parent, start: async () => child, wait: async () => child,
    subscribe: () => () => {}, stop: async () => child } as unknown as NativeExecutionEnginePort
  const runner = new NativeTaskRunner({ engine: () => port })
  return runner.run({ ...input, copyRoot: root, sources: [] })
}

it('seals the Responses final_answer body and preserves the original public commentary in history', async () => {
  const notice = '我会先梳理馆方记录。'
  const beginning = '我会怎样解释这张照片？\n', ending = '\n这是展签的第一句。\n'
  const message = { role: 'assistant' as const, content: notice + beginning + ending, nativeResponses: {
    protocol: 'chatgpt-responses', responseId: 'response', output: [
      { type: 'message', phase: 'commentary', content: [{ type: 'output_text', text: notice }] },
      { type: 'message', phase: 'final_answer', content: [{ type: 'output_text', text: beginning }, { type: 'output_text', text: ending }] },
    ],
  } }
  const request = { requestId: 'final', state: 'completed' as const, finishReason: 'stop', assistantMessageIndex: 0 }
  const settled = await settleChild({ status: 'completed', messages: [message], requests: [request] })
  expect(settled.textDelivery).toEqual({ text: beginning + ending, complete: true })
  expect(message.content).toBe(notice + beginning + ending)
  const commentary = { ...message, content: notice, nativeResponses: { ...message.nativeResponses, output: message.nativeResponses.output.slice(0, 1) } }
  expect((await settleChild({ status: 'completed', messages: [commentary], requests: [request] })).textDelivery).toBeUndefined()
})

it.each(['progress', 'truncated', 'failed'] as const)('does not promote %s child text into a completed text delivery', async mode => {
  const settled = await settleChild({ status: mode === 'failed' ? 'failed' : 'completed',
    messages: [{ role: 'assistant', content: '仅进度或截断正文' }],
    requests: [{ requestId: 'request', state: 'completed', finishReason: mode === 'truncated' ? 'length' : 'stop',
      ...(mode !== 'progress' ? { assistantMessageIndex: 0 } : {}) }] })
  expect(settled).toMatchObject({ status: 'failed', candidateComplete: false, childRunId: 'child' })
  expect(settled.textDelivery).toBeUndefined()
})

it.each(['suffix', 'complete', 'tool-arguments'] as const)('settles a %s continuation against the original length stop', async mode => {
  const prefix = '# 呈现脚本\n第 1 页到第 10 页\n'
  const final = (mode === 'complete' ? prefix : '') + '第 11 页到第 12 页\n'
  const settled = await settleChild({ status: 'completed', messages: [
    { role: 'assistant', content: prefix }, { role: 'assistant', content: final },
  ], requests: [
    { requestId: 'limited', state: 'completed', finishReason: 'length', assistantMessageIndex: 0,
      ...(mode === 'tool-arguments' ? { argumentDrafts: [{ state: 'incomplete-prefix' as const,
        toolName: 'file.read', argumentsText: '{"path":' }] } : {}) },
    { requestId: 'final', state: 'completed', finishReason: 'stop', assistantMessageIndex: 1 },
  ] })
  expect(settled).toMatchObject({ status: 'verified', candidateComplete: mode !== 'suffix',
    textDelivery: { text: final, complete: mode !== 'suffix' } })
  if (mode === 'suffix') expect(settled.reason).toContain('文件交付')
})

it('accepts the full manuscript after a tool call even when earlier process text was truncated', async () => {
  const final = '# 呈现脚本\n经资料核对后的全稿。'
  const settled = await settleChild({ status: 'completed', messages: [
    { role: 'assistant', content: '接下来需要确认这份材料的' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'lookup', type: 'function',
      function: { name: 'file.read', arguments: '{"path":"source.md"}' } }] },
    { role: 'tool', tool_call_id: 'lookup', content: 'verified source' },
    { role: 'assistant', content: final },
  ], requests: [
    { requestId: 'planning', state: 'completed', finishReason: 'length', assistantMessageIndex: 0 },
    { requestId: 'lookup', state: 'completed', finishReason: 'tool_calls', assistantMessageIndex: 1 },
    { requestId: 'final', state: 'completed', finishReason: 'stop', assistantMessageIndex: 3 },
  ], tools: [{ callId: 'lookup:0', providerCallId: 'lookup', requestId: 'lookup', state: 'returned',
    call: { name: 'file.read', input: { path: 'source.md' } }, result: { kind: 'read', data: { text: 'verified source' } } }] })
  expect(settled).toMatchObject({ status: 'verified', candidateComplete: true, textDelivery: { text: final, complete: true } })
})
