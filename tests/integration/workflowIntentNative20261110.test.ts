// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { compileWorkflowPlan, workflowTaskIdentity, type WorkflowPlan } from '../../src/core/tools/WorkflowIntent'
import { artifactDeliverySource, delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { AgentFileContext } from '../../src/core/tools/AgentFileTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall, ToolRunGrant } from '../../src/shared/workbench/tools'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const selection: ModelSelection = { model: 'workflow-intent-fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
interface FrozenSource { source: string; path: string; version?: string }
interface Brief { goal: string; replyToParentJob: string; sources: FrozenSource[]; outputs?: string[] }
interface Reply { calls?: ModelToolCall[]; content?: string }
function completed(request: ModelRequest, reply: Reply = {}): ModelEvent {
  const calls = reply.calls ?? [], toolCalls = calls.map((call, index) => ({ id: `${request.requestId}-call-${index}`,
    name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, finishReason: calls.length ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls,
    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, raw: { fixture: true } },
    assistant: { role: 'assistant', content: reply.content ?? '已完成本项候选；以宿主回执为准。',
      ...(calls.length ? { tool_calls: toolCalls.map(call => ({ id: call.id, type: 'function' as const,
        function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}
function briefFor(request: ModelRequest): Brief | undefined {
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
  return message ? JSON.parse(String(message.content).slice(String(message.content).indexOf(marker) + marker.length)) as Brief : undefined
}
function readTexts(request: ModelRequest): string[] {
  return request.messages.filter(value => value.role === 'tool').flatMap(value => {
    const result = JSON.parse(String(value.content)) as { kind: string; data?: { text?: unknown } }
    return typeof result.data?.text === 'string' ? [result.data.text] : []
  })
}
function assertNoToolFailure(request: ModelRequest): void {
  for (const message of request.messages.filter(value => value.role === 'tool')) {
    const result = JSON.parse(String(message.content)) as { kind: string }
    expect(result.kind, String(message.content)).not.toBe('error')
  }
}

/** Real Engine, Gateway, file/source owners, native child, job sealing and durable artifact writer. Only the provider is deterministic. */
async function fixture(childStep: (request: ModelRequest, brief: Brief, turn: number) => Reply | Promise<Reply>) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-intent-native-'))
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const grants = new Map<string, ToolRunGrant>(), signals = new Map<string, AbortController>()
  const requests: Array<{ request: ModelRequest; brief: Brief }> = [], providerErrors: unknown[] = [], turns = new Map<string, number>()
  let engine!: ExecutionEngine, parentRequests = 0
  const provider: ModelProvider = { async *stream(request) {
    try {
      const brief = briefFor(request)
      if (!brief) { parentRequests++; yield completed(request, { content: '已核对运行回执；未完成的节点及保存按实际结果保留。' }); return }
      requests.push({ request: structuredClone(request), brief: structuredClone(brief) })
      const turn = (turns.get(brief.replyToParentJob) ?? 0) + 1; turns.set(brief.replyToParentJob, turn)
      if (turn > 4) throw new Error('Fixture child exceeded its declared tool sequence')
      yield completed(request, await childStep(request, brief, turn))
    } catch (error) { providerErrors.push(error); throw error }
  } }
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  const fileContext = (runId: string): AgentFileContext => {
    const grant = grants.get(runId)?.fileAccess
    if (!grant?.workspaceRoot) throw new Error('No active authorized workspace')
    return { runId, workspaceRoot: grant.workspaceRoot, permission: grant.permission,
      assemblyRoot: grant.assemblyRoot, readOnlyRoots: grant.assemblyReadRoots,
      boundPaths: Object.values(grant.boundPaths ?? {}), assertActive: () => {
        signals.get(runId)?.signal.throwIfAborted()
        if (!grants.has(runId)) throw new Error('Source run stopped')
      } }
  }
  host.tools.configureHostServices({ jobs,
    beginRun: async grant => { grants.set(grant.runId, structuredClone(grant)); signals.set(grant.runId, new AbortController()) },
    stopRun: runId => { signals.get(runId)?.abort(); grants.delete(runId); files.releaseRun(runId) },
    taskInputs: { freeze: (runId, sources, options = {}) => freezeTaskInputs(sources, {
      assertActive: () => fileContext(runId).assertActive?.(), isMaterial: () => false,
      material: async () => { throw new Error('Fixture does not admit attachments') },
      authorize: source => files.authorizeTaskInput(fileContext(runId), source),
      directory: (source, signal) => files.taskInputDirectory(fileContext(runId), source, signal),
      opened: filename => host.readOpenedTaskInput(filename), disk: source => files.readAuthorizedFile(fileContext(runId), source),
    }, options) },
    artifacts: {
      lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
      preflight: ({ grant, destination }) => host.artifactDeliveries.preflight({ workspaceRoot: grant.fileAccess!.workspaceRoot!,
        assemblyRoot: grant.fileAccess!.assemblyRoot, readOnlyRoots: grant.fileAccess!.assemblyReadRoots,
        permission: grant.fileAccess!.permission, destination }),
      save: ({ grant, operationId, source, bytes, approvedPaths, assertActive }) => host.artifactDeliveries.deliver({
        runId: grant.runId, operationId, workspaceRoot: grant.fileAccess!.workspaceRoot!, assemblyRoot: grant.fileAccess!.assemblyRoot,
        readOnlyRoots: grant.fileAccess!.assemblyReadRoots, permission: grant.fileAccess!.permission,
        destination: source.destination, ...artifactDeliverySource(source), bytes,
        approvedTargetPath: approvedPaths?.find(value => path.resolve(value) === path.resolve(grant.fileAccess!.workspaceRoot!, source.destination)), assertActive }),
    },
    delegation: { availability: () => ({ ready: false, reason: 'No external model or Codex runner is used' }),
      nativeAvailable: () => delegation.nativeAvailable(), startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), resumeNative: input => delegation.resumeNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), message: (...args) => delegation.message(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) },
  })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files, provider, runs, events,
    collaborationPeers: runId => delegation.collaborationPeers(runId) })
  cleanups.push(() => engine.shutdown())
  return { directory, workspaceRoot, runs, delegation, requests, get parentRequests() { return parentRequests },
    seed: (name: string, content: string) => fs.writeFile(path.join(workspaceRoot, name), content),
    text: (name: string) => fs.readFile(path.join(workspaceRoot, name), 'utf8'),
    exists: (name: string) => fs.stat(path.join(workspaceRoot, name)).then(() => true, () => false),
    async run(plan: WorkflowPlan) {
      const definition = compileWorkflowPlan(plan)
      const record = await engine.start({ conversationId: 'parent', taskId: 'parent-task', instruction: 'Complete the declared tasks with the explicit materials.',
        selection, documents: [], permission: 'workspace', workspaceRoot, capabilityProfile: 'general', nativeConcurrencyLimit: 2, workflow: definition })
      const ended = await engine.wait(record.runId)
      if (providerErrors.length) throw providerErrors[0]
      return ended
    },
  }
}

it('compiles a business plan, freezes real materials, validates all JSON pages, saves the named original and passes it downstream', async () => {
  const report = JSON.stringify({ source: 'ACCEPTED_INPUT', summary: 'content-'.repeat(3000), tail: 'SEALED_TAIL' })
  const consumed: FrozenSource[] = []
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    if (brief.goal.startsWith('BUILD_REPORT')) {
      const input = brief.sources.find(source => source.source === 'input.txt')!
      expect(input).toBeDefined(); expect(input.version).toBeTruthy(); expect(brief.outputs).toEqual(['report.json'])
      if (turn === 1) return { calls: [{ name: 'file.read', input: { path: input.path } }] }
      if (turn === 2) {
        expect(readTexts(request)).toContain('ACCEPTED_INPUT')
        return { calls: [{ name: 'file.write', input: { path: 'report.json', mode: 'create', content: report } }] }
      }
      expect(turn).toBe(3); return {}
    }
    expect(brief.goal).toMatch(/^CONSUME_REPORT/)
    const sources = brief.sources.filter(source => source.source.startsWith('delegate-'))
    expect(sources).toHaveLength(1)
    expect(brief.sources.some(source => source.source === 'input.txt')).toBe(false)
    if (turn === 1) { consumed.push(...sources); return { calls: [{ name: 'file.read', input: { path: sources[0]!.path, limit: 16000 } }] } }
    if (turn === 2) {
      const last = request.messages.filter(value => value.role === 'tool').at(-1)!
      const read = JSON.parse(String(last.content)) as { data: { nextCursor?: string } }
      expect(read.data.nextCursor).toEqual(expect.any(String))
      return { calls: [{ name: 'file.read', input: { path: sources[0]!.path, cursor: read.data.nextCursor, limit: 16000 } }] }
    }
    if (turn === 3) {
      expect(readTexts(request).join('')).toBe(report)
      return { calls: [{ name: 'file.write', input: { path: 'merged.json', mode: 'create', content: JSON.stringify({ seen: 'SEALED_TAIL' }) } }] }
    }
    expect(turn).toBe(4); return {}
  })
  await h.seed('input.txt', 'ACCEPTED_INPUT')
  const ended = await h.run({ name: 'Business intent pipeline', materials: ['input.txt'], tasks: [
    { name: 'Prepare', task: 'BUILD_REPORT', output: { path: 'report.json', format: 'json', requiredKeys: ['source', 'tail'] } },
    { name: 'Consume', task: 'CONSUME_REPORT', after: ['Prepare'], materials: [], output: { path: 'merged.json', format: 'json', requiredKeys: ['seen'] } },
  ] })
  expect(ended.status, JSON.stringify({ failure: ended.failure, workflow: ended.workflow })).toBe('completed')
  expect(Object.values(ended.workflow!.nodes).every(node => node.status === 'succeeded')).toBe(true)
  expect(await h.text('report.json')).toBe(report)
  expect(JSON.parse(await h.text('merged.json'))).toEqual({ seen: 'SEALED_TAIL' })
  const prepare = ended.workflow!.nodes[workflowTaskIdentity('Prepare')]!, consume = ended.workflow!.nodes[workflowTaskIdentity('Consume')]!
  const saves = ended.tools.filter(tool => tool.call.name === 'artifact.save')
  expect(saves).toHaveLength(2)
  expect(saves[0]!.call.input).toEqual({ source: delegationArtifactSource(prepare.jobId!, 'report.json'), destination: 'report.json' })
  const reads = ended.tools.filter(tool => tool.call.name === 'delegate.read' && tool.callId.includes(':product:')
    && (tool.call.input as { job?: string }).job === prepare.jobId)
  expect(reads).toHaveLength(2)
  expect(reads[0]!.call.input).toMatchObject({ offset: 0, name: 'report.json' })
  expect(reads[1]!.call.input).toMatchObject({ offset: 20000, name: 'report.json', version: expect.any(String) })
  expect(consumed[0]!.path).toBe(`jobs/${prepare.jobId}/report.json`)
  const child = await h.runs.read(consume.childRunId!)
  expect(await fs.readFile(path.join(child!.input.workspaceRoot!, consumed[0]!.path), 'utf8')).toBe(report)
  expect(ended.requests).toHaveLength(1); expect(h.parentRequests).toBe(1)
}, 25_000)

it('keeps same-named reports from different jobs distinct during automatic downstream materialization', async () => {
  const consumed: FrozenSource[] = []
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    if (brief.goal === 'LEFT_ANALYSIS' || brief.goal === 'RIGHT_ANALYSIS') {
      expect(turn).toBe(1)
      return { content: brief.goal === 'LEFT_ANALYSIS' ? 'LEFT_RESULT' : 'RIGHT_RESULT' }
    }
    expect(brief.goal).toMatch(/^JOIN_ANALYSES/)
    const sources = brief.sources.filter(source => source.source.startsWith('delegate-'))
    expect(sources).toHaveLength(2)
    if (turn === 1) { consumed.push(...sources); return { calls: sources.map(source => ({ name: 'file.read', input: { path: source.path } })) } }
    if (turn === 2) {
      expect(readTexts(request).sort()).toEqual(['LEFT_RESULT', 'RIGHT_RESULT'])
      return { calls: [{ name: 'file.write', input: { path: 'joined.json', mode: 'create', content: '{"joined":["LEFT_RESULT","RIGHT_RESULT"]}' } }] }
    }
    expect(turn).toBe(3); return {}
  })
  const ended = await h.run({ tasks: [
    { name: 'Left', task: 'LEFT_ANALYSIS' }, { name: 'Right', task: 'RIGHT_ANALYSIS' },
    { name: 'Join', task: 'JOIN_ANALYSES', after: ['Left', 'Right'], output: { path: 'joined.json', requiredKeys: ['joined'] } },
  ] })
  expect(ended.status, JSON.stringify(ended.workflow)).toBe('completed')
  expect(new Set(consumed.map(source => source.source)).size).toBe(2)
  expect(new Set(consumed.map(source => source.path)).size).toBe(2)
  expect(consumed.every(source => source.path.endsWith('/report.md') && source.version)).toBe(true)
  expect(JSON.parse(await h.text('joined.json'))).toEqual({ joined: ['LEFT_RESULT', 'RIGHT_RESULT'] })
  expect(ended.tools.filter(tool => tool.call.name === 'artifact.save')).toHaveLength(1)
}, 25_000)

it.each(['missing', 'outside'] as const)('rejects a %s source before any child model request or delivery', async kind => {
  const h = await fixture(() => { throw new Error('Source failure must prevent every child provider request') })
  const outside = path.join(h.directory, 'outside.txt'); await fs.writeFile(outside, 'NOT_AUTHORIZED')
  const ended = await h.run({ materials: [kind === 'missing' ? 'missing-source.txt' : outside], tasks: [
    { name: 'Blocked', task: 'BLOCKED_WORKER', output: { path: 'report.json' } },
    { name: 'Dependent', task: 'MUST_NOT_START', after: ['Blocked'] },
  ] })
  const node = ended.workflow!.nodes[workflowTaskIdentity('Blocked')]!
  expect(node.status).toBe('failed'); expect(node.childRunId).toBeUndefined()
  expect(h.requests).toHaveLength(0)
  const job = await h.delegation.status(ended.runId, node.jobId!)
  expect(job).toMatchObject({ status: 'failed', executionStarted: false,
    failure: { phase: 'preparation', code: kind === 'missing' ? 'ENOENT' : 'file-not-authorized' } })
  expect(job.reason).toEqual(expect.any(String))
  expect(node.failureKind).toBe(kind === 'missing' ? 'protocol' : 'permission')
  const wait = ended.tools.find(tool => tool.call.name === 'job.wait'
    && (tool.call.input as { job?: string }).job === node.jobId)
  expect(wait?.result).toMatchObject({ kind: 'read', data: { snapshot: { failure: job.failure } } })
  expect(ended.tools.some(tool => tool.call.name === 'artifact.save')).toBe(false)
  expect(await h.exists('report.json')).toBe(false)
}, 25_000)

it.each([
  { label: 'invalid JSON', content: '{"required":', error: /不是有效 JSON/ },
  { label: 'missing required keys', content: '{"other":true}', error: /JSON 顶层字段/ },
])('keeps $label as the original sealed candidate and blocks saving and downstream work', async ({ content, error }) => {
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    expect(brief.goal).toMatch(/^INVALID_PRODUCT/)
    if (turn === 1) return { calls: [{ name: 'file.write', input: { path: 'report.json', mode: 'create', content } }] }
    expect(turn).toBe(2); return {}
  })
  const ended = await h.run({ tasks: [
    { name: 'Invalid', task: 'INVALID_PRODUCT', output: { path: 'report.json', format: 'json', requiredKeys: ['required'] } },
    { name: 'Downstream', task: 'MUST_NOT_START', after: ['Invalid'], output: { path: 'later.json' } },
  ] })
  const node = ended.workflow!.nodes[workflowTaskIdentity('Invalid')]!
  expect(node.status).toBe('failed'); expect(node.error).toMatch(error); expect(node.failureKind).toBe('business')
  expect(await h.delegation.status(ended.runId, node.jobId!)).toMatchObject({ status: 'ready', outputNames: ['report.json'] })
  const sealed = await h.delegation.readArtifact(ended.runId, node.jobId!, 'report.json')
  expect(new TextDecoder().decode(sealed.bytes)).toBe(content)
  expect(h.requests).toHaveLength(2)
  expect(ended.tools.some(tool => tool.call.name === 'artifact.save')).toBe(false)
  expect(await h.exists('report.json')).toBe(false); expect(await h.exists('later.json')).toBe(false)
}, 25_000)
