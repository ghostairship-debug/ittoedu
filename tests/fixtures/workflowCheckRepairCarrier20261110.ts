import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { app } from 'electron'
import { ProgrammaticToolRunner } from '../../src/main/workbench/execution/ProgrammaticToolRunner'
import { ChromiumProgrammaticRuntime } from '../../src/main/workbench/execution/ProgrammaticToolRuntime'
import { AgentFileOutcomeUnknown } from '../../src/core/tools/AgentFileTools'
import { validateWorkflowState } from '../../src/main/workbench/execution/workflowGraph'
import { LangGraphWorkflowHost } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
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

async function verify(mode: 'safe' | 'write' | 'unknown' | 'stale' | 'stop' | 'permission') {
  const task = '制作雨水情境', id = workflowTaskIdentity(task), oldCheck = `${id}:check`
  const expected = 'real-child:context.txt'
  const goodCode = mode === 'permission'
    ? "return await tools.call('file.read',{path:'../outside.txt'});"
    : `const row = await tools.call('file.read',{path:'context.txt'}); if(row.data.text!==${JSON.stringify(expected)})throw new Error('Wrong final saved bytes'); return {checked:true};`
  const badCode = ['write', 'unknown'].includes(mode)
    ? "await tools.call('file.write',{path:'side-effect.txt',mode:'create',content:'kept-original'}); require('fs');"
    : "const fs = require('fs'); return fs.readFileSync('context.txt','utf8');"
  let before!: ExecutionRunRecord, stop: Promise<unknown> | undefined, sideEffects = 0
  const h = await fixture(async (_request, turn) => {
    const record = (await h.runs.read(h.runId))!
    if (turn === 1) {
      before = structuredClone(record)
      assert.equal(before.workflow!.nodes[oldCheck].status, 'failed')
      assert.equal(before.workflow!.nodes[id].status, 'succeeded')
      assert.equal(before.workflow!.nodes[`${id}:save`].status, 'succeeded')
      const original = before.tools.find(tool => tool.callId === before.workflow!.nodes[oldCheck].callId)!
      assert.equal(original.result?.kind, 'error')
      if (mode !== 'unknown') assert.match((original.result as { message: string }).message, /require is not defined/)
      return { calls: [{ name: 'workflow', input: { action: 'revise', revision: mode === 'stale' ? 0 : 1,
        reason: 'Use tools.call and retain successful native work', repairs: [{ task, check: { name: 'programmatic.execute', input: { code: goodCode } } }] } }] }
    }
    if (mode === 'stale' && turn === 2) {
      assert.equal(record.workflow!.revision, 1); assert.equal(record.workflow!.replacements, undefined)
      assert.equal(record.tools.filter(tool => tool.call.name === 'artifact.save').length, 2)
      return { calls: [{ name: 'workflow', input: { action: 'revise', revision: 1, reason: 'Use the current accepted revision',
        repairs: [{ task, check: { name: 'programmatic.execute', input: { code: goodCode } } }] } }] }
    }
    return { content: 'The successful saved work and original failure remain; the requested check outcome is reported from its receipt.' }
  })
  if (['write', 'unknown'].includes(mode)) {
    const execute = h.files.execute.bind(h.files)
    h.files.execute = async (...args) => {
      const result = await execute(...args)
      if (args[1] === 'file.write' && (args[2] as { path?: string }).path === 'side-effect.txt') {
        sideEffects++
        if (mode === 'unknown') throw new AgentFileOutcomeUnknown('Lost original receipt after the write')
      }
      return result
    }
  }
  if (mode === 'stop') {
    const boundary = h.engine as unknown as { validateWorkflowCapabilities(...args: any[]): Promise<void> }
    const validate = boundary.validateWorkflowCapabilities.bind(boundary)
    boundary.validateWorkflowCapabilities = async (...args) => {
      await validate(...args)
      if (args[1].nodes.some((node: { id: string }) => node.id.startsWith('repair:'))) {
        stop = h.engine.stop(h.runId); await Promise.resolve()
      }
    }
  }
  if (mode === 'permission') await fs.writeFile(path.join(h.directory, 'outside.txt'), 'UNAUTHORIZED_SOURCE_BODY_45f9')
  const ended = await h.run({ tasks: [
    { name: task, task: 'Write the context page', output: { path: 'context.txt', format: 'text' },
      check: { name: 'programmatic.execute', input: { code: badCode } } },
    { name: '制作方案比较', task: 'Write the comparison page', output: { path: 'comparison.txt', format: 'text' } },
  ] })
  await stop
  assert.deepEqual(ended.workflow!.nodes[oldCheck], before.workflow!.nodes[oldCheck])
  assert.deepEqual(ended.workflow!.nodes[id], before.workflow!.nodes[id])
  assert.deepEqual(ended.workflow!.nodes[`${id}:save`], before.workflow!.nodes[`${id}:save`])
  assert.equal(ended.tools.filter(tool => tool.call.name === 'delegate.agent').length, 2)
  assert.equal(ended.tools.filter(tool => tool.call.name === 'artifact.save').length, 2)
  assert.equal(await h.text('context.txt'), expected)
  for (const node of Object.values(ended.workflow!.nodes).filter(node => node.childRunId)) {
    const child = (await h.runs.read(node.childRunId!))!
    assert.equal(child.tools.filter(tool => tool.call.name === 'file.write').length, 1)
  }
  const originalCall = before.workflow!.nodes[oldCheck].callId
  assert.deepEqual(ended.tools.find(tool => tool.callId === originalCall), before.tools.find(tool => tool.callId === originalCall))
  const replacement = ended.workflow!.replacements?.[oldCheck]
  if (mode === 'safe' || mode === 'stale') {
    assert.ok(replacement); assert.equal(ended.status, 'completed'); assert.equal(ended.workflow!.status, 'completed')
    const successor = ended.workflow!.nodes[replacement]
    assert.equal(successor.status, 'succeeded'); assert.notEqual(successor.callId, originalCall)
    const actualRead = ended.tools.find(tool => tool.callId === `${successor.callId}:ptc:1`)!
    assert.equal(actualRead.call.name, 'file.read'); assert.equal(actualRead.result?.kind, 'read')
    const cold = await new ExecutionRunStore(path.join(h.directory, 'runs')).read(ended.runId)
    assert.deepEqual(validateWorkflowState(cold!.workflow), ended.workflow)
    const again = await new LangGraphWorkflowHost(new ExecutionRunStore(path.join(h.directory, 'runs'))).run({ workflow: cold!.workflow!,
      checkpointOwnerRunId: cold!.workflow!.runtime!.ownerRunId, threadId: cold!.workflow!.runtime!.threadId,
      signal: new AbortController().signal, resolveOutput: () => undefined,
      executeNode: async () => { throw new Error('Cold completion must not replay any tool or child') },
      skipNode: async () => { throw new Error('Cold completion must not relabel historical failure') },
    })
    assert.equal(again.status, 'completed')
  } else if (mode === 'permission') {
    assert.ok(replacement); assert.equal(ended.workflow!.nodes[replacement].status, 'failed')
    assert.notEqual(ended.status, 'completed')
    const actualRead = ended.tools.find(tool => tool.callId === `${ended.workflow!.nodes[replacement].callId}:ptc:1`)!
    assert.equal(actualRead.result?.kind, 'error'); assert.doesNotMatch(JSON.stringify(actualRead.result), /UNAUTHORIZED_SOURCE_BODY_45f9/)
  } else {
    assert.equal(replacement, undefined); assert.equal(ended.workflow!.revision, 1); assert.notEqual(ended.status, 'completed')
    if (mode === 'write' || mode === 'unknown') { assert.equal(sideEffects, 1); assert.equal(await h.text('side-effect.txt'), 'kept-original') }
  }
  await h.engine.shutdown()
  return { mode, status: ended.status, revision: ended.workflow!.revision, originalFailure: ended.workflow!.nodes[oldCheck].status,
    childRuns: 2, saves: 2, replacement: !!replacement }
}

async function main() {
  await app.whenReady()
  const results = []
  try {
    for (const mode of ['safe', 'write', 'unknown', 'stale', 'stop', 'permission'] as const) results.push(await verify(mode))
    await fs.writeFile(process.argv[3], JSON.stringify({ status: 'WORKFLOW_CHECK_REPAIR_OK', results }))
  } finally {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  }
}
app.on('window-all-closed', () => undefined)
main().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
function briefFor(request: ModelRequest): Brief | undefined {
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
  return message ? JSON.parse(String(message.content).slice(String(message.content).indexOf(marker) + marker.length)) as Brief : undefined
}
/** Real Engine, Gateway, file/source owners, native child, job sealing and durable artifact writer. Only the provider is deterministic. */
async function fixture(parentStep: (request: ModelRequest, turn: number) => Reply | Promise<Reply>) {
  const childStep = (_request: ModelRequest, brief: Brief, turn: number): Reply => turn === 1
    ? { calls: [{ name: 'file.write', input: { path: brief.outputs![0], mode: 'create', content: `real-child:${brief.outputs![0]}` } }] }
    : { content: 'Native child produced its declared file.' }
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-intent-native-'))
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const grants = new Map<string, ToolRunGrant>(), signals = new Map<string, AbortController>()
  const requests: Array<{ request: ModelRequest; brief: Brief }> = [], providerErrors: unknown[] = [], turns = new Map<string, number>()
  let engine!: ExecutionEngine, parentRequests = 0, runId = ''
  const provider: ModelProvider = { async *stream(request) {
    try {
      const brief = briefFor(request)
      if (!brief) { if (++parentRequests > 5) throw new Error('Parent did not terminate'); yield completed(request, await parentStep(request, parentRequests)); return }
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
    collaborationPeers: runId => delegation.collaborationPeers(runId), programmatic: new ProgrammaticToolRunner(new ChromiumProgrammaticRuntime({ preloadPath: process.argv[2] })) })
  cleanups.push(() => engine.shutdown())
  return { directory, workspaceRoot, runs, engine, files, delegation, requests, get runId() { return runId }, get parentRequests() { return parentRequests },
    seed: (name: string, content: string) => fs.writeFile(path.join(workspaceRoot, name), content),
    text: (name: string) => fs.readFile(path.join(workspaceRoot, name), 'utf8'),
    exists: (name: string) => fs.stat(path.join(workspaceRoot, name)).then(() => true, () => false),
    async run(plan: WorkflowPlan) {
      const definition = compileWorkflowPlan(plan)
      const record = await engine.start({ conversationId: 'parent', taskId: 'parent-task', instruction: 'Complete the declared tasks with the explicit materials.',
        selection, documents: [], permission: 'workspace', workspaceRoot, capabilityProfile: 'general', nativeConcurrencyLimit: 2, workflow: definition }, undefined, prepared => { runId = prepared.runId })
      const ended = await engine.wait(record.runId)
      if (providerErrors.length) throw providerErrors[0]
      return ended
    },
  }
}
