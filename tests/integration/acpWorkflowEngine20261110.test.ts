// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { AcpDelegationRunner } from '../../src/main/workbench/delegation/AcpDelegationRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { artifactDeliverySource, delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { emptyAcpHandoff } from '../../src/main/workbench/external/acp/AcpHandoff'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { workflowSaveNode, type WorkflowDefinition } from '../../src/shared/workbench/workflow'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import { fakeAcpProgram } from '../fixtures/fakeAcpExecutable20261110'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks() })
const selection: ModelSelection = { model: 'mixed-workflow-fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
function response(request: ModelRequest, calls: ModelToolCall[] = [], content = '已完成本工作单元'): ModelEvent {
  const toolCalls = calls.map((call, index) => ({ id: request.requestId + '-call-' + index, name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId, actualModel: selection.model,
    finishReason: calls.length ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls,
    assistant: { role: 'assistant', content, ...(calls.length ? { tool_calls: toolCalls.map(call => ({ id: call.id, type: 'function' as const,
      function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}
const ref = (node: string, ...segments: string[]) => ({ $ref: { node, path: segments } })

async function fixture() {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'mixed-acp-workflow-'))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const executable = path.join(directory, 'fake-acp.mjs'), auditPath = path.join(directory, 'audit.jsonl')
  await fs.writeFile(executable, fakeAcpProgram)
  let host!: DocumentHostService, files!: AgentFileService
  const runsDirectory = path.join(directory, 'runs'), eventsDirectory = path.join(directory, 'events')
  const nativeRequests: ModelRequest[] = [], parentRequests: ModelRequest[] = [], errors: unknown[] = []
  let engine!: ThinExecutionEngine, delegation!: DelegationJobService, parentId = '', resumeRequested = false
  const provider: ModelProvider = { async *stream(request) {
    try {
      const marker = '共享约定、目标、来源版本和成果如下：\n'
      const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
      if (!message) {
        parentRequests.push(structuredClone(request))
        if (resumeRequested) { resumeRequested = false; yield response(request, [{ name: 'workflow', input: { action: 'resume' } }], '查询原回执'); return }
        yield response(request, [], '按原回执核对工作，未重放未知操作'); return
      }
      nativeRequests.push(structuredClone(request))
      expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
      const text = String(message.content), brief = JSON.parse(text.slice(text.indexOf(marker) + marker.length))
      expect(brief.goal).toBe('NATIVE_SOURCE')
      if (nativeRequests.length === 1) yield response(request, [{ name: 'file.write', input: { path: 'native.txt', mode: 'create', content: 'NATIVE_ORIGINAL_BYTES' } }])
      else yield response(request)
    } catch (error) { errors.push(error); throw error }
  } }
  const acp = new AcpDelegationRunner({
    discover: async () => ({ agents: [], launches: (['codex', 'opencode', 'antigravity'] as const).map(id => ({ id, command: process.execPath, nativeCommand: process.execPath, args: [executable, auditPath, id] })) }),
    createBinding: async request => ({ cwd: request.copyRoot, mcpServers: [], handoff: emptyAcpHandoff(),
      activate: async () => undefined, revoke: async () => undefined, settle: async () => undefined, dispose: async () => undefined }),
  })
  const jobOptions = { directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'), acpRunner: acp,
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) }
  const engines: ThinExecutionEngine[] = [], services: DelegationJobService[] = []
  const connect = () => {
    host = new DocumentHostService(path.join(directory, 'documents')); files = new AgentFileService(host)
    delegation = new DelegationJobService(jobOptions); services.push(delegation)
    const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
    host.tools.configureHostServices({ jobs, artifacts: {
      lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
      preflight: ({ grant, destination, prepareParent }) => host.artifactDeliveries.preflight({
        workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission, destination, prepareParent }),
      save: ({ grant, operationId, source, bytes, assertActive, prepareParent }) => host.artifactDeliveries.deliver({
        runId: grant.runId, operationId, workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission,
        destination: source.destination, ...artifactDeliverySource(source), bytes, assertActive, prepareParent }),
    }, delegation: {
      availability: () => ({ ready: true, reason: 'fixture ACP' }), acpAvailability: executor => delegation.acpAvailability(executor),
      nativeAvailable: () => delegation.nativeAvailable(), startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), startAcp: input => delegation.startAcp(input),
      startSnapshot: input => delegation.startSnapshot(input), resumeNative: input => delegation.resumeNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args),
      cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: runId => delegation.cancelRun(runId),
    } })
    engine = new ThinExecutionEngine({ documents: host, gateway: host.tools, provider, runs: new ExecutionRunStore(runsDirectory), events: new ExecutionEventStore({ directory: eventsDirectory }) })
    engines.push(engine)
    return engine
  }
  connect()
  cleanups.push(async () => {
    await Promise.all(engines.map(value => value.shutdown()))
    await Promise.all(services.map(value => value.cancelRun(parentId)))
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  })
  const audit = async (): Promise<Array<Record<string, any>>> => (await fs.readFile(auditPath, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const input = (workflow?: WorkflowDefinition): ExecutionStart => ({ conversationId: 'parent-conversation', taskId: 'parent-task',
    instruction: 'PARENT_PRIVATE_GOAL', selection, documents: [], workspaceRoot, permission: 'workspace', nativeConcurrencyLimit: 2,
    context: [{ role: 'assistant', content: 'PARENT_PRIVATE_HISTORY' }], skills: ['PARENT_PRIVATE_SKILL'], ...(workflow ? { workflow } : {}) })
  return { directory, workspaceRoot, host, files, nativeRequests, parentRequests, errors, audit, input, connect,
    get engine() { return engine }, get delegation() { return delegation },
    async start(workflow: WorkflowDefinition) {
      return engine.start(input(workflow), undefined, async record => { parentId = record.runId })
    },
    async finish(record: ExecutionRunRecord) {
      const ended = await engine.wait(record.runId); if (errors.length) throw errors[0]; return ended
    },
    async resume(record: ExecutionRunRecord) {
      const cold = connect(); resumeRequested = true
      const started = await cold.resume(record.runId, { ...input(), taskId: 'resume-check' })
      return this.finish(started)
    },
  }
}

it('mixes native work, independent Codex/OpenCode ACP workers and a mechanical join on original sealed sources', async () => {
  const h = await fixture()
  const workflow: WorkflowDefinition = { schemaVersion: 2, name: 'mixed executors', nodes: [
    { id: 'native', kind: 'worker', task: 'NATIVE_SOURCE', delegation: { outputs: ['native.txt'] } },
    { id: 'nativeRead', kind: 'tool', needs: ['native'], call: { name: 'file.read', input: { source: 'artifact', sourceId: { $artifact: { node: 'native', name: 'native.txt' } } } } },
    { id: 'codex', kind: 'worker', needs: ['nativeRead'], task: 'CODEX_BRANCH', shared: 'preserve native input', capabilityProfile: 'general', skills: ['codex-skill'],
      inputs: { upstream: ref('nativeRead', 'data', 'source'), scalar: 'CODEX_SCALAR' }, executor: { kind: 'acp', agentId: 'codex', modelId: 'fixture-small' },
      delegation: { outputs: ['answer.json'] } },
    { id: 'open', kind: 'worker', needs: ['nativeRead'], task: 'OPENCODE_BRANCH', capabilityProfile: 'office', skills: ['open-skill'],
      inputs: { upstream: ref('nativeRead', 'data', 'source'), scalar: 'OPEN_SCALAR' }, executor: { kind: 'acp', agentId: 'opencode' }, delegation: { outputs: ['answer.json'] } },
    { id: 'codexRead', kind: 'tool', needs: ['codex'], call: { name: 'file.read', input: { source: 'artifact', sourceId: { $artifact: { node: 'codex', name: 'answer.json' } } } } },
    { id: 'openRead', kind: 'tool', needs: ['open'], call: { name: 'file.read', input: { source: 'artifact', sourceId: { $artifact: { node: 'open', name: 'answer.json' } } } } },
    { id: 'join', kind: 'tool', needs: ['codexRead', 'openRead'], call: { name: 'file.write', input: { mode: 'create', path: 'joined.json', content: ref('codexRead', 'data', 'text') } } },
  ] }
  const ended = await h.finish(await h.start(workflow))
  expect(ended.status, JSON.stringify({ failure: ended.failure, workflow: ended.workflow })).toBe('completed')
  expect(ended.workflow?.status).toBe('completed')
  expect(ended.tools.filter(tool => tool.call.name === 'delegate.agent')).toHaveLength(1)
  expect(ended.tools.filter(tool => tool.call.name === 'delegate.acp')).toHaveLength(2)
  expect(h.nativeRequests).toHaveLength(2); expect(h.parentRequests).toHaveLength(1)
  const native = await h.delegation.status(ended.runId, ended.workflow!.nodes.native.jobId!)
  expect(native).toMatchObject({ executionKind: 'native', status: 'ready' })
  expect(native.childRunId).toBeTruthy()
  const snapshots = await Promise.all(['codex', 'open'].map(id => h.delegation.status(ended.runId, ended.workflow!.nodes[id].jobId!)))
  expect(new Set(snapshots.map(value => value.acpSession?.nativeSessionId)).size).toBe(2)
  const outputs = await Promise.all(snapshots.map(async value => JSON.parse(Buffer.from((await h.delegation.readArtifact(ended.runId, value.jobId, 'answer.json')).bytes).toString())))
  expect(new Set(outputs.map(value => value.cwd)).size).toBe(2)
  for (const output of outputs) {
    expect(Object.values(output.inputs)).toContain('NATIVE_ORIGINAL_BYTES')
    const requirements = Object.values(output.inputs).find(value => typeof value === 'string' && value.includes('"mode":"isolated"')) as string
    expect(requirements).toBeTruthy()
    expect(requirements).not.toContain('PARENT_PRIVATE_')
    const captured = JSON.parse(requirements)
    expect(captured.advisory.workflow.current.inputs.provided.scalar).toBe(output.goal === 'CODEX_BRANCH' ? 'CODEX_SCALAR' : 'OPEN_SCALAR')
  }
  const accepted = (await h.audit()).filter(value => value.method === 'accepted')
  expect(new Set(accepted.map(value => value.agentId))).toEqual(new Set(['codex', 'opencode']))
  expect(accepted.every(value => value.handoff?.current?.inputs?.provided?.upstream)).toBe(true)
  expect(accepted.find(value => value.agentId === 'codex')?.skills).toEqual(['codex-skill'])
  expect(accepted.find(value => value.agentId === 'opencode')?.capabilityProfile).toBe('office')
  expect(ended.workflow!.nodes.join.startedAt!).toBeGreaterThanOrEqual(ended.workflow!.nodes.openRead.finishedAt!)
  expect(JSON.parse(await fs.readFile(path.join(h.workspaceRoot, 'joined.json'), 'utf8')).goal).toBe('CODEX_BRANCH')
}, 20_000)

it.each(['codex', 'antigravity'] as const)('publishes a named %s ACP manuscript, passes its exact text and version, and retains a truncated successor as partial', async agentId => {
  const h = await fixture(), planPath = '稿件/内容策划.md', scriptPath = '稿件/呈现脚本.md'
  const opening = { file: planPath, format: 'text' as const }, successor = { file: scriptPath, format: 'text' as const }
  const definition: WorkflowDefinition = { schemaVersion: 2, name: '文稿交接', nodes: [
    { id: 'plan', kind: 'worker', task: 'write-opening', product: opening, delegation: { delivery: 'text' },
      executor: { kind: 'acp', agentId, modelId: 'fixture-small' } },
    workflowSaveNode('plan', '策划', opening),
    { id: 'script', kind: 'worker', task: 'truncated-manuscript', needs: ['plan', 'plan:save'], product: successor,
      delegation: { delivery: 'text' }, executor: { kind: 'acp', agentId: 'opencode' } },
    workflowSaveNode('script', '脚本', successor),
  ] }
  const ended = await h.finish(await h.start(definition))
  expect(ended.status, JSON.stringify(ended.workflow)).toBe('partial')
  const prompts = (await h.audit()).filter(value => value.method === 'accepted')
  expect(prompts.map(value => value.agentId)).toEqual([agentId, 'opencode'])
  const plan = ended.workflow!.nodes.plan!, script = ended.workflow!.nodes.script!
  const written = await fs.readFile(path.join(h.workspaceRoot, planPath), 'utf8')
  expect(written).toBe('final:' + prompts[0]!.goal)
  const first = await h.delegation.status(ended.runId, plan.jobId!)
  expect(first).toMatchObject({ executionKind: 'acp', delivery: 'text', candidateComplete: true, configuredModel: 'fixture-small',
    acpSession: { modelId: 'fixture-small', stopReason: 'end_turn' }, outputNames: [planPath], artifacts: [{ name: planPath }] })
  expect(first.actualModel).toBeUndefined()
  expect(prompts[1]!.inputs).toContainEqual(expect.objectContaining({ name: `jobs/${plan.jobId}/${planPath}`,
    source: delegationArtifactSource(plan.jobId!, planPath), version: first.artifacts[0]!.digest, text: written }))
  expect(await h.delegation.status(ended.runId, script.jobId!)).toMatchObject({ status: 'failed', delivery: 'text',
    candidateComplete: false, acpSession: { stopReason: 'max_tokens' }, outputNames: [scriptPath], artifacts: [] })
  expect((await h.delegation.logs(ended.runId, script.jobId!)).entries).toContainEqual(
    expect.objectContaining({ kind: 'message', message: 'final:' + prompts[1]!.goal }))
  await expect(h.delegation.readArtifact(ended.runId, script.jobId!, scriptPath)).rejects.toThrow('尚未完成')
  expect(script.status).toBe('failed')
  await expect(fs.stat(path.join(h.workspaceRoot, scriptPath))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(ended.tools.some(tool => tool.call.name === 'delegate.read')).toBe(false)
}, 20_000)

it('cancels the original ACP job through Engine stop and never admits its successor', async () => {
  const h = await fixture()
  const started = await h.start({ schemaVersion: 2, name: 'cancel ACP', nodes: [
    { id: 'external', kind: 'worker', task: 'wait-for-cancel', executor: { kind: 'acp', agentId: 'codex' }, delegation: { outputs: ['answer.json'] } },
    { id: 'later', kind: 'tool', needs: ['external'], call: { name: 'file.write', input: { mode: 'create', path: 'must-not-exist.txt', content: 'late' } } },
  ] })
  await vi.waitFor(async () => expect((await h.audit()).some(value => value.method === 'accepted')).toBe(true), { timeout: 8000 })
  await h.engine.stop(started.runId)
  const ended = await h.engine.wait(started.runId), job = ended.workflow!.nodes.external.jobId!
  expect(await h.delegation.wait(started.runId, job, 5000)).toMatchObject({ status: 'cancelled', stopped: true, artifacts: [] })
  expect((await h.audit()).filter(value => value.method === 'session/cancel')).toHaveLength(1)
  await expect(fs.stat(path.join(h.workspaceRoot, 'must-not-exist.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 20_000)

it('reopens the real Engine and Job owners without replaying an unacknowledged ACP side effect', async () => {
  const h = await fixture()
  const first = await h.finish(await h.start({ schemaVersion: 2, name: 'unknown ACP', nodes: [
    { id: 'external', kind: 'worker', task: 'unknown-after-write', executor: { kind: 'acp', agentId: 'opencode' }, delegation: { outputs: ['answer.json'] } },
    { id: 'later', kind: 'tool', needs: ['external'], call: { name: 'file.write', input: { mode: 'create', path: 'must-not-exist.txt', content: 'late' } } },
  ] }))
  expect(first.status).toBe('partial')
  expect(first.workflow!.nodes.external.status).not.toBe('succeeded')
  const original = structuredClone(first.workflow!.nodes.external)
  const resumed = await h.resume(first)
  expect(resumed.status).toBe('partial')
  expect(resumed.workflow!.nodes.external.callId).toBe(original.callId)
  expect(resumed.workflow!.nodes.external.jobId).toBe(original.jobId)
  expect(resumed.workflow!.nodes.external.attempt).toBe(original.attempt)
  expect((await h.audit()).filter(value => value.method === 'session/prompt')).toHaveLength(1)
  expect((await h.audit()).filter(value => value.method === 'session/new')).toHaveLength(1)
  await expect(fs.stat(path.join(h.workspaceRoot, 'must-not-exist.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 20_000)
