// @vitest-environment node
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { compileWorkflowPlan, workflowTaskIdentity, type WorkflowPlan } from '../../src/core/tools/WorkflowIntent'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { artifactDeliverySource, delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { AgentFileContext } from '../../src/core/tools/AgentFileTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelChatMessage, ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall, ToolRunGrant } from '../../src/shared/workbench/tools'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ExecutionEvent } from '../../src/shared/workbench/executionEvents'
import type { SkillServicePort } from '../../src/shared/workbench/toolPorts'
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import { interactionBehavior, interactionRules } from '../../src/shared/componentInteractionData'
import { ComponentNavigationOwner } from '../../src/renderer/components/ComponentNavigationOwner'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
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
function messageText(message: ModelChatMessage): string {
  return typeof message.content === 'string' ? message.content
    : Array.isArray(message.content) ? message.content.flatMap(part => part && typeof part === 'object' && !Array.isArray(part)
      && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n') : ''
}
function briefFor(request: ModelRequest): Brief | undefined {
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const message = request.messages.map(messageText).find(text => text.includes(marker))
  return message ? JSON.parse(message.slice(message.indexOf(marker) + marker.length)) as Brief : undefined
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
function latestResult(request: ModelRequest) {
  const message = request.messages.filter(value => value.role === 'tool').at(-1)!
  return JSON.parse(String(message.content)).data
}

/** Real Engine, Gateway, file/source owners, native child, job sealing and durable artifact writer. Only the provider is deterministic. */
async function fixture(childStep: (request: ModelRequest, brief: Brief, turn: number) => Reply | Promise<Reply>,
  options: { skills?: SkillServicePort; initialCompiler?: PayloadCompiler; parent?: Pick<ExecutionStart, 'instruction' | 'context'>; maxChildTurns?: number } = {}) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-intent-native-'))
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const grants = new Map<string, ToolRunGrant>(), signals = new Map<string, AbortController>()
  const requests: Array<{ request: ModelRequest; brief: Brief }> = [], providerErrors: unknown[] = [], turns = new Map<string, number>()
  let engine!: ExecutionEngine, parentRequests = 0
  let parentStep: ((request: ModelRequest, turn: number) => Reply | Promise<Reply>) | undefined
  let parentTurn = 0
  const provider: ModelProvider = { async *stream(request) {
    try {
      const brief = briefFor(request)
      if (!brief) {
        parentRequests++
        yield completed(request, await parentStep?.(request, ++parentTurn) ?? { content: '已核对运行回执；未完成的节点及保存按实际结果保留。' })
        return
      }
      requests.push({ request: structuredClone(request), brief: structuredClone(brief) })
      const turn = (turns.get(brief.replyToParentJob) ?? 0) + 1; turns.set(brief.replyToParentJob, turn)
      if (turn > (options.maxChildTurns ?? 4)) throw new Error('Fixture child exceeded its declared tool sequence')
      yield completed(request, await childStep(request, brief, turn))
    } catch (error) { providerErrors.push(error); throw error }
  } }
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const readArtifact = vi.spyOn(delegation, 'readArtifact')
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => null,
    build: { build: async () => { throw new Error('No export expected') } },
    writer: { writeNew: async () => { throw new Error('No export expected') }, inspect: async () => null },
  })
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
  host.tools.configureHostServices({ jobs, deliveries, ...(options.skills ? { skills: options.skills } : {}),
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
      preflight: ({ grant, destination, prepareParent }) => host.artifactDeliveries.preflight({ workspaceRoot: grant.fileAccess!.workspaceRoot!,
        assemblyRoot: grant.fileAccess!.assemblyRoot, readOnlyRoots: grant.fileAccess!.assemblyReadRoots,
        permission: grant.fileAccess!.permission, destination, prepareParent }),
      save: ({ grant, operationId, source, bytes, approvedPaths, assertActive, prepareParent }) => host.artifactDeliveries.deliver({
        runId: grant.runId, operationId, workspaceRoot: grant.fileAccess!.workspaceRoot!, assemblyRoot: grant.fileAccess!.assemblyRoot,
        readOnlyRoots: grant.fileAccess!.assemblyReadRoots, permission: grant.fileAccess!.permission,
        destination: source.destination, ...artifactDeliverySource(source), bytes, prepareParent,
        approvedTargetPath: approvedPaths?.find(value => path.resolve(value) === path.resolve(grant.fileAccess!.workspaceRoot!, source.destination)), assertActive }),
    },
    delegation: { availability: () => ({ ready: false, reason: 'No external model or Codex runner is used' }),
      nativeAvailable: () => delegation.nativeAvailable(), startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), resumeNative: input => delegation.resumeNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), message: (...args) => delegation.message(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) },
  })
  const makeEngine = (store: ExecutionRunStore) => new ExecutionEngine({ registry: host.registry, gateway: host.tools,
    files, provider, runs: store, events, artifacts: host.artifactDeliveries, initialCompiler: options.initialCompiler,
    collaborationPeers: runId => delegation.collaborationPeers(runId) })
  engine = makeEngine(runs)
  cleanups.push(() => engine.shutdown())
  return { directory, workspaceRoot, host, runs, events, delegation, readArtifact, requests, get parentRequests() { return parentRequests },
    artifactDeliveryDirectory: path.join(directory, 'documents', 'artifact-deliveries'),
    artifactReceipt: (runId: string, callId: string) => host.artifactDeliveries.lookup(host.tools.operationIdentity(runId, callId), runId),
    seed: (name: string, content: string) => fs.writeFile(path.join(workspaceRoot, name), content),
    text: (name: string) => fs.readFile(path.join(workspaceRoot, name), 'utf8'),
    exists: (name: string) => fs.stat(path.join(workspaceRoot, name)).then(() => true, () => false),
    async run(plan: WorkflowPlan, throughTool = false, follow?: (request: ModelRequest, turn: number) => Reply | Promise<Reply>,
      onQuestion?: (event: ExecutionEvent) => Promise<void>) {
      const definition = throughTool ? undefined : compileWorkflowPlan(plan)
      parentTurn = 0
      parentStep = throughTool ? (request, turn) => turn === 1 ? { calls: [{ name: 'workflow', input: { action: 'start', plan } }] }
        : follow?.(request, turn - 1) ?? {} : undefined
      const unsubscribe = onQuestion && engine.subscribe(event => {
        if (event.type !== 'tool' || event.data.toolName !== 'ask_user' || event.data.status !== 'waiting') return
        void onQuestion(event).then(async () => {
          const currentDraft = await Promise.all((event.data.question?.currentDraft ?? []).map(async ({ documentId }) => {
            const current = await host.internalAPI.read(documentId)
            return { documentId, epoch: current.epoch, revision: current.revision }
          }))
          await engine.answer({ runId: event.runId, callId: event.itemId, answer: { choices: [0] }, currentDraft })
        }).catch(error => { providerErrors.push(error); void engine.stop(event.runId) })
      })
      try {
        const record = await engine.start({ conversationId: 'parent', taskId: 'parent-task', instruction: 'Complete the declared tasks with the explicit materials.', ...options.parent,
          selection, documents: [], permission: 'workspace', workspaceRoot, capabilityProfile: 'general', nativeConcurrencyLimit: 2,
          ...(definition ? { workflow: definition } : {}) })
        const ended = await engine.wait(record.runId)
        if (providerErrors.length) throw providerErrors[0]
        return ended
      } finally { unsubscribe?.() }
    },
    async resume(previous: ExecutionRunRecord, retry?: ModelToolCall) {
      await engine.shutdown()
      engine = makeEngine(new ExecutionRunStore(path.join(directory, 'runs')))
      parentTurn = 0
      parentStep = (_request, turn) => turn === 1 ? { calls: [{ name: 'workflow', input: { action: 'resume' } }] }
        : turn === 2 && retry ? { calls: [retry] } : {}
      const record = await engine.resume(previous.runId, { ...previous.input, taskId: 'resume-parent' })
      const ended = await engine.wait(record.runId)
      if (providerErrors.length) throw providerErrors[0]
      return ended
    },
  }
}

it('compiles a business plan, freezes real materials, validates the complete JSON, saves the named original and passes it downstream', async () => {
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
  expect(ended.tools.some(tool => tool.call.name === 'delegate.read')).toBe(false)
  expect(consumed[0]!.path).toBe(`jobs/${prepare.jobId}/report.json`)
  const child = await h.runs.read(consume.childRunId!)
  expect(await fs.readFile(path.join(child!.input.workspaceRoot!, consumed[0]!.path), 'utf8')).toBe(report)
  expect(ended.requests).toHaveLength(1); expect(h.parentRequests).toBe(1)
}, 25_000)

it('isolates content planning and presentation workers while handing off and publishing the complete Markdown through after', async () => {
  const contentPath = '证据与判断/01-内容策划.md', presentationPath = '证据与判断/02-呈现脚本.md'
  const contentText = '# 内容策划\n\n学习目标：依据证据解释判断如何改变。\n\n'
    + '先提出问题，再比较证据，让学习者说明判断依据，并保留自己的解释空间。\n'.repeat(600)
    + '\n## 最后一个内容约束\nCONTENT_PLAN_COMPLETE_TAIL：最后让学习者提出仍未解决的问题。\n'
  const pageSize = 6_000, pageCount = Math.ceil(contentText.length / pageSize), presentationTurns = pageCount + 2
  const summary = 'CONTENT_PLAN_SUMMARY_ONLY：内容策划已写入声明文件。'
  const presentationText = '# 呈现脚本\n\n从问题进入，比较两组证据后允许回看；每次判断显示对应解释。\n'
    + '\n## 结束交互\n保留 CONTENT_PLAN_COMPLETE_TAIL 要求的开放问题，并提供返回比较的入口。\n'
  const parentGoal = 'PARENT_TECHNICAL_GOAL：使用 course-v10、Vue 和 project.apply 制作整件作品。'
  const parentHistory = 'PARENT_PRIVATE_HISTORY：之前讨论了 GLX schema、surface.add 和全局媒体接口。'
  const skills = new BundledSkillService(bundledSkills), skillReads = vi.spyOn(skills, 'read')
  const initialCompiler = new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
    serializePayload: serializeModelPayload })
  const consumed: FrozenSource[] = []
  const receivedPages: string[] = []
  let readVersion: string | undefined
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    if (brief.goal.startsWith('CONTENT_PLAN')) {
      expect(brief.outputs).toEqual([contentPath])
      expect(brief.sources).toEqual([])
      if (turn === 1) return { calls: [{ name: 'file.write', input: { path: contentPath, mode: 'create', content: contentText } }] }
      expect(turn).toBe(2)
      return { content: summary }
    }
    expect(brief.goal).toMatch(/^PRESENTATION_SCRIPT/)
    expect(brief.outputs).toEqual([presentationPath])
    const sources = brief.sources.filter(source => source.source.startsWith('delegate-'))
    expect(sources).toHaveLength(1)
    if (turn === 1) {
      consumed.push(...sources)
      return { calls: [{ name: 'file.read', input: { path: sources[0]!.path, limit: pageSize } }] }
    }
    if (turn <= pageCount + 1) {
      // Consume each fresh delivered page. Older messages may be legitimately archived later;
      // an owner's nextCursor must never skip text omitted by a model-delivery budget.
      const message = request.messages.filter(value => value.role === 'tool').at(-1)!
      const result = JSON.parse(messageText(message)), page = result.data
      expect(result.kind).toBe('read')
      expect(result.modelDelivery).toBeUndefined()
      expect(receivedPages).toHaveLength(turn - 2)
      expect(page.offset).toBe(receivedPages.join('').length)
      expect(page.total).toBe(contentText.length)
      expect(page.version).toEqual(expect.any(String))
      readVersion ??= page.version
      expect(page.version).toBe(readVersion)
      expect(page.text).toBe(contentText.slice(page.offset, page.offset + pageSize))
      receivedPages.push(page.text)
      const remaining = receivedPages.join('').length < contentText.length
      expect(page.truncated).toBe(remaining)
      if (remaining) {
        expect(page.nextCursor).toEqual(expect.any(String))
        return { calls: [{ name: 'file.read', input: { path: sources[0]!.path, cursor: page.nextCursor, limit: pageSize } }] }
      }
      expect(page.nextCursor).toBeUndefined()
      expect(receivedPages.join('')).toBe(contentText)
      expect(receivedPages.join('')).not.toBe(summary)
      return { calls: [{ name: 'file.write', input: { path: presentationPath, mode: 'create', content: presentationText } }] }
    }
    expect(turn).toBe(presentationTurns)
    return {}
  }, { skills, initialCompiler, maxChildTurns: presentationTurns,
    parent: { instruction: parentGoal, context: [{ role: 'assistant', content: parentHistory }] } })
  const stages = [
    { name: '内容策划', task: 'CONTENT_PLAN：围绕证据与判断写完整内容策划。', reference: 'references/creation-plan.md', path: contentPath, text: contentText },
    { name: '呈现脚本', task: 'PRESENTATION_SCRIPT：读取完整内容策划，设计导航、推进、交互、素材与视觉表达。', reference: 'references/presentation-script.md', path: presentationPath, text: presentationText },
  ]
  const ended = await h.run({ name: '内容策划到呈现脚本', tasks: stages.map((stage, index) => ({
    name: stage.name, task: stage.task, capabilityProfile: 'general', skills: [`orchestrate-courseware#${stage.reference}`],
    ...(index ? { after: [stages[0]!.name] } : {}), output: { path: stage.path },
  })) }, true)
  expect(ended.status, JSON.stringify({ failure: ended.failure, workflow: ended.workflow })).toBe('completed')
  expect(ended.input.instruction).toBe(parentGoal)
  expect(ended.input.context).toEqual([{ role: 'assistant', content: parentHistory }])
  expect(Object.values(ended.workflow!.nodes).every(node => node.status === 'succeeded')).toBe(true)
  const workers = stages.map(stage => ended.workflow!.nodes[workflowTaskIdentity(stage.name)]!)
  expect(ended.workflow!.definition.nodes.filter(node => node.kind === 'worker')).toHaveLength(2)
  expect(new Set(workers.map(worker => worker.childRunId)).size).toBe(2)
  expect(new Set(workers.map(worker => worker.jobId)).size).toBe(2)
  const children = await Promise.all(workers.map(worker => h.runs.read(worker.childRunId!)))
  expect(new Set(children.map(child => child!.input.conversationId)).size).toBe(2)
  expect(new Set(children.map(child => child!.input.workspaceRoot)).size).toBe(2)
  for (const [index, stage] of stages.entries()) {
    const worker = workers[index]!, child = children[index]!
    expect(child!.input.capabilityProfile).toBe('general')
    expect(child!.input.skills).toEqual([`orchestrate-courseware#${stage.reference}`])
    expect(child!.input.context).toBeUndefined()
    const requests = h.requests.filter(entry => entry.brief.replyToParentJob === worker.jobId).map(entry => entry.request)
    expect(requests).toHaveLength(index ? presentationTurns : 2)
    const first = requests[0]!
    const methods = first.messages.filter(message => typeof message.content === 'string' && message.content.startsWith('本任务明确指定的 Skill（'))
      .map(message => JSON.parse(String(message.content).slice(String(message.content).indexOf('\n') + 1)))
    const key = `skills/orchestrate-courseware/${stage.reference}`
    const body = (bundledSkills.files as Record<string, string>)[key]!
    const version = `sha256:${createHash('sha256').update(key).update(body).digest('hex')}`
    expect(methods).toEqual([{ skill: 'orchestrate-courseware', path: stage.reference, result: { kind: 'read', data: {
      status: 'read', skill: 'orchestrate-courseware', path: stage.reference, version, content: body, truncated: false,
    } } }])
    expect(child!.initialPayload!.automaticContext.filter(context => context.provenance.id.startsWith('task-skill:'))
      .map(context => context.provenance.id)).toEqual([`task-skill:orchestrate-courseware:${stage.reference}@${version}`])
    expect(first.tools!.map(tool => tool.name)).not.toContain('project.apply')
    expect(first.tools!.map(tool => tool.name)).not.toContain('surface.add')
    const absentReferences = ['references/production.md', stages[index ? 0 : 1]!.reference]
    for (const request of requests) {
      const text = request.messages.map(messageText).join('\n')
      expect(text).not.toContain(parentGoal); expect(text).not.toContain(parentHistory)
      for (const reference of absentReferences) {
        const absentBody = (bundledSkills.files as Record<string, string>)[`skills/orchestrate-courseware/${reference}`]!
        expect(absentBody).toBeTruthy()
        expect(text).not.toContain(absentBody)
        expect(text).not.toContain(JSON.stringify(absentBody))
      }
    }
    expect(await h.text(stage.path)).toBe(stage.text)
    const save = ended.workflow!.nodes[`${workflowTaskIdentity(stage.name)}:save`]!
    expect(await h.artifactReceipt(ended.runId, save.callId!)).toMatchObject({ status: 'written', sourceKind: 'delegation',
      sourceId: `${worker.jobId}@${stage.path}`, path: path.join(h.workspaceRoot, stage.path) })
  }
  expect(children[0]!.tools.map(tool => tool.call.name)).toEqual(['file.write'])
  expect(children[1]!.tools.map(tool => tool.call.name)).toEqual([...Array.from({ length: pageCount }, () => 'file.read'), 'file.write'])
  expect(consumed[0]).toMatchObject({ path: `jobs/${workers[0]!.jobId}/${contentPath}`, version: expect.any(String) })
  expect(await fs.readFile(path.join(children[1]!.input.workspaceRoot!, consumed[0]!.path), 'utf8')).toBe(contentText)
  expect(skillReads.mock.calls.map(([input]) => ({ skill: input.skill, path: input.path }))).toEqual(stages.map(stage => ({
    skill: 'orchestrate-courseware', path: stage.reference,
  })))
  expect(ended.tools.filter(tool => tool.call.name === 'artifact.save')).toHaveLength(2)
  expect(ended.tools.some(tool => tool.call.name === 'delegate.read')).toBe(false)
}, 25_000)

const planningPath = '最后一帧/01-创作策划.md'
const planningText = '# 最后一帧\n\n玩家第一次选择后，镜头停在窗边。\n'
const planning = (): WorkflowPlan => ({ tasks: [{ name: '策划', task: 'WRITE_PLAN', output: { path: planningPath } }] })
const planNode = workflowTaskIdentity('策划')

async function planningFixture() {
  return fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    expect(brief.outputs).toEqual([planningPath])
    expect(brief.sources.some(source => source.source.startsWith('task-requirements:'))).toBe(false)
    if (turn === 1) return { calls: [{ name: 'file.write', input: { path: planningPath, mode: 'create', content: planningText } }] }
    expect(turn).toBe(2)
    return {}
  })
}

it('publishes a child Markdown output to a missing parent directory through the actual workflow tool', async () => {
  const h = await planningFixture()
  expect(await h.exists('最后一帧')).toBe(false)
  const ended = await h.run(planning(), true)
  const worker = ended.workflow?.nodes[planNode], save = ended.workflow?.nodes[`${planNode}:save`]
  expect(ended.status, JSON.stringify({ failure: ended.failure, workflow: ended.workflow })).toBe('completed')
  expect(worker?.status).toBe('succeeded'); expect(save?.status).toBe('succeeded')
  const child = await h.runs.read(worker!.childRunId!)
  expect(child?.tools.map(tool => tool.call.name)).toEqual(['file.write'])
  expect(ended.tools.filter(tool => tool.origin !== 'host').map(tool => tool.call.name)).toEqual(['workflow'])
  expect(ended.tools.some(tool => tool.call.name === 'delegate.read' || tool.call.name === 'file.mkdir')).toBe(false)
  expect(h.readArtifact.mock.calls).toEqual([[ended.runId, worker!.jobId, planningPath]])
  expect(await h.text(planningPath)).toBe(planningText)
  expect(await h.artifactReceipt(ended.runId, save!.callId!)).toMatchObject({ status: 'written', sourceKind: 'delegation',
    sourceId: `${worker!.jobId}@${planningPath}`, path: path.join(h.workspaceRoot, planningPath) })
  const published = (await h.events.snapshot('parent')).items.find(item => item.itemId === save!.callId)
  expect(published?.data.delegationPublication).toMatchObject({ jobId: worker!.jobId, name: planningPath,
    path: path.join(h.workspaceRoot, planningPath) })
  expect(h.parentRequests).toBe(2)
}, 25_000)

it('keeps the planning receipt and saves independently produced native narrative scenes with a playable named branch connected by the host', async () => {
  const filename = '最后一帧.glx', approvedText = '用户确认：档案室保留原始帧，信号室显示证据已保全。'
  const archiveTitle = '第一幕｜雨夜档案室', signalTitle = '第二幕｜信号控制室'
  const archiveText = '保留原始帧', signalText = '你已抵达信号控制室', ending = '证据已保全'
  let project = '', archivePath = '', signalPath = '', signalId = '', endingId = ''
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    if (brief.goal.startsWith('WRITE_PLAN')) {
      if (turn === 1) return { calls: [{ name: 'file.write', input: { path: planningPath, mode: 'create', content: planningText } }] }
      expect(turn).toBe(2)
      return {}
    }
    expect(brief.goal).toMatch(/^PRODUCE_(ARCHIVE|SIGNAL)/u)
    const archive = brief.goal.startsWith('PRODUCE_ARCHIVE')
    const marker = '本次固定文档与权限（切换界面不改变它们）：'
    const message = request.messages.find(value => typeof value.content === 'string' && value.content.startsWith(marker))!
    const writable = JSON.parse(String(message.content).slice(marker.length))[0].writable[0].target
    if (turn === 1) {
      if (archive) expect(request.messages.map(message => message.content).join('\n')).toContain('宿主接线的出口')
      return { calls: [{ name: 'object.insert', input: { target: writable, kind: 'text', text: archive ? archiveText : signalText,
        ...(archive ? { label: archiveText } : {}),
        width: 700, height: 100, x: 60, y: 80 } }] }
    }
    if (!archive && turn === 2) {
      expect(request.messages.map(message => message.content).join('\n')).toContain('宿主接线使用的命名入口')
      return { calls: [{ name: 'presentation.update', input: { target: writable, action: 'add', title: ending } }] }
    }
    expect(turn).toBe(archive ? 2 : 3)
    return {}
  }, { skills: new BundledSkillService(bundledSkills) })
  const ended = await h.run(planning(), true, async (request, turn) => {
    assertNoToolFailure(request)
    if (turn === 1) {
      const guidance = request.messages.find(value => value.role === 'system' && String(value.content).includes('references/production.md'))
      expect(guidance?.content).toEqual(expect.stringContaining('orchestrate-courseware'))
      expect(await h.text(planningPath)).toBe(planningText)
      return { calls: [{ name: 'skills.read', input: { skill: 'orchestrate-courseware', path: 'references/production.md', limit: 64_000 } }] }
    }
    if (turn === 2) {
      expect(latestResult(request)).toMatchObject({ status: 'read', skill: 'orchestrate-courseware', path: 'references/production.md',
        content: bundledSkills.files['skills/orchestrate-courseware/references/production.md'], truncated: false })
      expect(latestResult(request).content).toContain('presentation.update')
      return { calls: [{ name: 'file.open', input: { path: planningPath } }] }
    }
    if (turn === 3) return { calls: [{ name: 'ask_user', input: { question: '是否确认当前策划？', options: [{ label: '确认' }],
      responseKind: 'confirm', currentDraft: [{ target: latestResult(request).target }] } }] }
    if (turn === 4) {
      const answer = latestResult(request)
      expect(answer.status).toBe('answered')
      expect(answer.currentDraft[0].content).toContain(approvedText)
      return { calls: [{ name: 'file.create', input: { name: filename, kind: 'course-v10' } }] }
    }
    if (turn === 5) {
      const created = latestResult(request)
      project = created.target
      return { calls: [{ name: 'project.list', input: { project } }] }
    }
    if (turn === 6) {
      archivePath = (latestResult(request).files as Array<{ path: string; type: string }>).find(file => file.type === 'structure'
        && /^pages\/\d+-.+\.json$/u.test(file.path))!.path
      return { calls: [{ name: 'project.apply', input: { project, path: archivePath, intent: 'surface.title', title: archiveTitle } }] }
    }
    if (turn === 7) {
      archivePath = latestResult(request).path
      return { calls: [{ name: 'project.apply', input: { project, path: 'pages', intent: 'surface.add', pages: [{ kind: 'slide', title: signalTitle }] } }] }
    }
    if (turn === 8) {
      const [signal] = latestResult(request).targets
      signalPath = signal.path; signalId = signal.surfaceId
      return { calls: [{ name: 'workflow', input: { action: 'start', preset: 'creation', project,
        design: { mode: 'designed', summary: approvedText }, units: [
          { name: '档案室', task: 'PRODUCE_ARCHIVE 制作档案室的可编辑正文与出口', paths: [archivePath] },
          { name: '信号室', task: 'PRODUCE_SIGNAL 制作信号室的可编辑正文', paths: [signalPath] },
        ], links: [{ from: { path: archivePath, control: archiveText }, to: { path: signalPath, state: ending } }] } }] }
    }
    expect(turn).toBe(9)
    return {}
  }, async event => {
    expect(event.data.question?.currentDraft).toHaveLength(1)
    const draft = event.data.question!.currentDraft![0]!, current = await h.host.internalAPI.read(draft.documentId)
    if (current.model.kind !== 'markdown') throw new Error('Expected the published Markdown draft')
    const updated = await h.host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: 'fixture-teacher-updates-current-draft', actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: planningText + approvedText } } })
    expect(updated.status).toBe('applied')
  })
  expect(ended.status, JSON.stringify({ failure: ended.failure, workflow: ended.workflow })).toBe('completed')
  expect(ended.workflow?.nodes[`${planNode}:save`]?.status).toBe('succeeded')
  expect(ended.workflow?.nodes['delivery:connect']?.status).toBe('succeeded')
  const connected = ended.tools.find(tool => tool.callId === ended.workflow!.nodes['delivery:connect']!.callId)!
  expect(connected).toMatchObject({ origin: 'host', call: { name: 'batch' }, result: { kind: 'document-operation', result: { status: 'applied' } } })
  expect(ended.workflow?.nodes['delivery:save']?.status).toBe('succeeded')
  expect(ended.tools.filter(tool => tool.call.name === 'artifact.save')).toHaveLength(1)
  expect(ended.tools.some(tool => tool.call.name === 'delegate.read' || tool.call.name === 'project.apply'
    && (tool.call.input as { intent?: string }).intent === 'program.set')).toBe(false)
  const producerRuns = await Promise.all(['档案室', '信号室'].map(async name => {
    const node = ended.workflow!.nodes[workflowTaskIdentity(name)]!
    expect(node).toMatchObject({ status: 'succeeded', childRunId: expect.any(String), jobId: expect.any(String) })
    const child = await h.runs.read(node.childRunId!)
    expect(child?.delegatedBy).toEqual({ runId: ended.runId, jobId: node.jobId })
    return child!.runId
  }))
  expect(new Set(producerRuns).size).toBe(2)
  const cold = new DocumentHostService(path.join(h.directory, 'cold-documents'))
  const snapshot = await cold.open(path.join(h.workspaceRoot, filename))
  expect(snapshot.dirty).toBe(false)
  if (snapshot.model.kind !== 'course-v10') throw new Error('Expected a saved GLX project')
  const saved = snapshot.model.project, [archive, signal] = componentSurfaces(saved)
  endingId = signal?.presentation?.states.find(state => state.title === ending)?.id ?? ''
  expect(endingId).not.toBe('')
  expect(saved.rootIds).toEqual([archive!.id, signalId])
  expect(componentSurfaces(saved).map(surface => [surface.kind, surface.title])).toEqual([['slide', archiveTitle], ['slide', signalTitle]])
  expect(signal?.presentation?.states).toContainEqual(expect.objectContaining({ id: endingId, title: ending }))
  expect(JSON.stringify(archive!.childIds.map(id => saved.instances[id]?.data))).toContain(archiveText)
  expect(JSON.stringify(signal!.childIds.map(id => saved.instances[id]?.data))).toContain(signalText)
  const [rule] = interactionRules(interactionBehavior(saved, { kind: 'surface', surfaceId: archive!.id }))
  expect(rule?.trigger).toMatchObject({ type: 'node.click', nodeId: archive!.childIds.find(id => JSON.stringify(saved.instances[id]?.data).includes(archiveText)) })
  const action = rule?.actions[0]?.action
  expect(action).toMatchObject({ type: 'scene.go', sceneId: signalId, targetStateId: endingId })
  if (action?.type !== 'scene.go') throw new Error('Expected an authored scene branch')
  let root = archive!.id
  const navigation = new ComponentNavigationOwner({ project: () => saved, surfaceId: () => root,
    select: (id, _signal, onCommit) => { root = id; onCommit?.(); return true } })
  try {
    expect(await navigation.execute(action)).toBe(true)
    expect(root).toBe(signalId)
    expect(navigation.currentStateId(signalId)).toBe(endingId)
  } finally { navigation.dispose() }
}, 25_000)

it('preserves an existing nested Markdown file and settles the original publication as a conflict', async () => {
  const h = await planningFixture()
  await fs.mkdir(path.join(h.workspaceRoot, '最后一帧'))
  await h.seed(planningPath, '用户现有策划')
  const ended = await h.run(planning())
  const save = ended.workflow?.nodes[`${planNode}:save`]
  expect(ended.status).toBe('partial')
  expect(save?.status).toBe('failed')
  expect(await h.artifactReceipt(ended.runId, save!.callId!)).toMatchObject({ status: 'conflict' })
  expect(await h.text(planningPath)).toBe('用户现有策划')
  expect(ended.tools.filter(tool => tool.call.name === 'artifact.save')).toHaveLength(1)
}, 25_000)

it('retries the original planned output after a historical preflight refusal without rerunning the child', async () => {
  const h = await planningFixture(), saveId = `${planNode}:save`, blockedParent = path.join(h.workspaceRoot, '最后一帧')
  await h.seed('最后一帧', '占用了目录名的用户文件')
  const first = await h.run(planning(), true)
  const original = first.workflow!.nodes[saveId]!, refused = first.tools.find(tool => tool.callId === original.callId)!
  expect(original.status).toBe('failed')
  expect(refused.result).toMatchObject({ kind: 'error', code: 'artifact-not-published' })
  expect(await h.artifactReceipt(first.runId, refused.callId)).toBeNull()
  expect(h.readArtifact).not.toHaveBeenCalled()
  expect(await h.text('最后一帧')).toBe('占用了目录名的用户文件')
  // Earlier builds recorded this identical preflight refusal under the generic code.
  if (refused.result?.kind !== 'error') throw new Error('Missing preflight error')
  refused.result.code = 'file-tool-failed'
  await h.runs.save(first)
  await fs.rename(blockedParent, path.join(h.workspaceRoot, '用户原文件.txt'))
  const ended = await h.resume(first, { name: 'workflow', input: { action: 'retry', node: saveId, reason: '已移开占用目录名的文件' } })
  const delivered = ended.workflow?.nodes[saveId]
  expect(ended.status).toBe('completed')
  expect(delivered?.status).toBe('succeeded')
  expect(delivered?.callId).not.toBe(refused.callId)
  expect(ended.tools.filter(tool => tool.call.name === 'delegate.agent')).toHaveLength(0)
  expect(h.readArtifact).toHaveBeenCalledTimes(1)
  expect(await h.text(planningPath)).toBe(planningText)
  expect(await h.text('用户原文件.txt')).toBe('占用了目录名的用户文件')
}, 25_000)

it('settles an original rejection using the durable receipt for the exact same sealed output and destination', async () => {
  const h = await planningFixture(), saveId = `${planNode}:save`
  const open = fs.open.bind(fs), destination = path.join(h.workspaceRoot, planningPath)
  const failBeforePublication = vi.spyOn(fs, 'open').mockImplementation(async (filename, ...args) => {
    if (path.dirname(String(filename)) === path.dirname(destination)
      && path.basename(String(filename)).startsWith(`.${path.basename(destination)}.`)) throw new Error('Fixture local write refusal')
    return open(filename, ...args)
  })
  const ended = await h.run(planning(), true, (_request, turn) => {
    if (turn === 1) {
      failBeforePublication.mockRestore()
      const [, job, name] = h.readArtifact.mock.calls[0]!
      return { calls: [{ name: 'artifact.save', input: { source: delegationArtifactSource(job, name), destination: planningPath } }] }
    }
    if (turn === 2) return { calls: [{ name: 'workflow', input: { action: 'retry', node: saveId, reason: '核对同一成果的正式保存回执' } }] }
    expect(turn).toBe(3)
    return {}
  })
  const [original, adopted] = ended.tools.filter(tool => tool.call.name === 'artifact.save')
  expect(original?.origin).toBe('host')
  expect(adopted).toBeDefined()
  expect(adopted?.origin).not.toBe('host')
  const rejected = await h.artifactReceipt(ended.runId, original!.callId)
  expect(rejected).toMatchObject({ status: 'rejected' })
  expect(await h.artifactReceipt(ended.runId, adopted!.callId)).toMatchObject({ status: 'written', path: destination,
    sourceId: rejected?.sourceId, version: rejected?.version })
  expect(ended.workflow?.nodes[saveId]).toMatchObject({ status: 'succeeded', callId: original!.callId, resultCallId: adopted!.callId })
  expect(ended.status, JSON.stringify({ workflow: ended.workflow, failure: ended.failure, tools: ended.tools.map(tool => [tool.call.name, tool.result]) })).toBe('completed')
  expect(h.readArtifact).toHaveBeenCalledTimes(2)
  expect(await h.text(planningPath)).toBe(planningText)
}, 25_000)

it('projects a durable original publication after the Engine acknowledgement is lost', async () => {
  const h = await planningFixture(), saveId = `${planNode}:save`
  const rename = fs.rename.bind(fs)
  let journalCommitted = false
  const lost = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (path.dirname(String(to)) !== h.artifactDeliveryDirectory) return rename(from, to)
    if (!journalCommitted) { await rename(from, to); journalCommitted = true }
    throw new Error('Lost acknowledgement after committing the original journal')
  })
  const first = await h.run(planning(), true)
  lost.mockRestore()
  const save = first.workflow!.nodes[saveId]!, worker = first.workflow!.nodes[planNode]!
  expect(save).toMatchObject({ status: 'running', failureKind: 'unknown' })
  expect(await h.artifactReceipt(first.runId, save.callId!)).toMatchObject({ status: 'written' })
  const cursor = (await h.events.snapshot('parent')).cursor
  const ended = await h.resume(first)
  const projected = (await h.events.readPage({ conversationId: 'parent', after: cursor })).events
    .find(event => event.itemId === save.callId && event.data.delegationPublication)
  expect(projected?.data.delegationPublication).toMatchObject({ jobId: worker.jobId, name: planningPath,
    path: path.join(h.workspaceRoot, planningPath) })
  expect(ended.workflow?.nodes[saveId]).toMatchObject({ status: 'succeeded', runId: first.runId, callId: save.callId })
  expect(h.readArtifact).toHaveBeenCalledTimes(1)
}, 25_000)

it('does not publish or reread the original child output when a lost final acknowledgement leaves the original operation unknown', async () => {
  const h = await planningFixture()
  const rename = fs.rename.bind(fs)
  const lost = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (path.dirname(String(to)) === h.artifactDeliveryDirectory) throw new Error('Lost final publication acknowledgement')
    await rename(from, to)
  })
  const first = await h.run(planning(), true)
  lost.mockRestore()
  const saveId = `${planNode}:save`, save = first.workflow?.nodes[saveId]
  expect(first.status).toBe('partial')
  expect(save).toMatchObject({ status: 'running', failureKind: 'unknown' })
  expect(await h.text(planningPath)).toBe(planningText)
  expect(await h.artifactReceipt(first.runId, save!.callId!)).toMatchObject({ status: 'unknown', observed: 'matching' })
  expect(h.readArtifact).toHaveBeenCalledTimes(1)

  const continued = await h.resume(first)
  expect(continued.status).toBe('partial')
  expect(continued.workflow?.nodes[saveId]).toMatchObject({ status: 'running', failureKind: 'unknown',
    runId: first.runId, callId: save?.callId })
  expect(h.readArtifact).toHaveBeenCalledTimes(1)
  expect(continued.tools.some(tool => tool.call.name === 'artifact.save' || tool.call.name === 'delegate.agent')).toBe(false)
  expect(await h.text(planningPath)).toBe(planningText)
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
  const workerId = workflowTaskIdentity('Invalid'), node = ended.workflow!.nodes[workerId]!
  const save = ended.workflow!.nodes[`${workerId}:save`]!
  expect(node.status).toBe('succeeded')
  expect(save.status).toBe('failed'); expect(save.error).toMatch(error); expect(save.failureKind).toBe('business')
  expect(await h.delegation.status(ended.runId, node.jobId!)).toMatchObject({ status: 'ready', outputNames: ['report.json'] })
  const sealed = await h.delegation.readArtifact(ended.runId, node.jobId!, 'report.json')
  expect(new TextDecoder().decode(sealed.bytes)).toBe(content)
  expect(h.requests).toHaveLength(2)
  expect(ended.tools.filter(tool => tool.call.name === 'artifact.save')).toHaveLength(1)
  expect(ended.tools.some(tool => tool.call.name === 'delegate.read')).toBe(false)
  expect(await h.exists('report.json')).toBe(false); expect(await h.exists('later.json')).toBe(false)
}, 25_000)
