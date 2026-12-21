// @vitest-environment node
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { compileWorkflowPlan, workflowTaskIdentity, type WorkflowPlan } from '../../src/core/tools/WorkflowIntent'
import { freezeStudioPlan, studioDeliveryName, studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { artifactDeliverySource, delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { AgentFileContext } from '../../src/core/tools/AgentFileTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { projectEntryDirectory } from '../../src/core/projectFiles/componentPlatform'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { LangGraphWorkflowHost } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import { workflowContextData } from '../../src/main/workbench/execution/workflowExecution'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, resolveExportDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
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
interface FrozenSource { source: string; path: string; version?: string; text?: string }
interface Brief { goal: string; replyToParentJob: string; sources: FrozenSource[]; outputs?: string[]; delivery?: string }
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
function publishesArtifact({ call }: ExecutionRunRecord['tools'][number]) {
  return call.name === 'file.save' && typeof (call.input as { source?: unknown })?.source === 'string'
}
function readsArtifact({ call }: ExecutionRunRecord['tools'][number]) {
  return call.name === 'delegate.read' || call.name === 'file.read' && (call.input as { source?: unknown })?.source === 'artifact'
}

/** Real Engine, Gateway, file/source owners, native child, job sealing and durable artifact writer. Only the provider is deterministic. */
async function fixture(childStep: (request: ModelRequest, brief: Brief, turn: number) => Reply | Promise<Reply>,
  options: { openingCall?: ModelToolCall; inlineProgram?: { create: string; html: string | string[]; finish: true }; office?: boolean; skills?: SkillServicePort; initialCompiler?: PayloadCompiler; parent?: Pick<ExecutionStart, 'instruction' | 'context' | 'skills'>; maxChildTurns?: number;
    current?: { documents: ExecutionStart['documents']; firstReply(request: ModelRequest): Reply }
    askApproval?: (event: ExecutionEvent) => Promise<'allow' | 'deny'>
    childVision?: ModelSelection['connection']['capabilities']['vision']; imageFixture?: Uint8Array;
    onExport?: (request: import('../../src/shared/workbench/toolPorts').ExportBuildRequest) => Promise<void> } = {}) {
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
    nativeRunner: new NativeTaskRunner({ engine: () => engine, ...(options.childVision ? {
      resolveSelection: async (_model, parent) => ({ ...parent, connection: { ...parent.connection,
        capabilities: { ...parent.connection.capabilities, vision: options.childVision! } } }),
    } : {}) }) })
  const readArtifact = vi.spyOn(delegation, 'readArtifact')
  const images = options.imageFixture && new ImageGenerationService({ directory: path.join(directory, 'images'),
    provider: { generate: async request => ({ status: 'completed', provenance: imageProvenance(request),
      images: [{ bytes: options.imageFixture!, mimeType: 'image/png', filename: 'fixture.png' }] }) } })
  const jobs = new HostJobService({ delegation, images: images ?? {} as ImageGenerationService })
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      readRevision: (id, revision) => host.registry.get(id).readRevision(revision),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, id => host.tools.runFileAccess(id)),
    build: { build: async request => {
      if (!options.onExport) throw new Error('No export expected')
      await options.onExport(request)
      return { requestId: request.requestId, identity: request.identity, status: 'generated', warnings: [],
        files: [{ relativePath: 'index.html', mimeType: 'text/html', bytes: new TextEncoder().encode('r' + request.identity.revision) }] }
    } },
    writer: workbenchExportWriter,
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
    ...(images ? { images: {
      selection: () => ({ imageModel: 'fixture-image', connection: { ...selection.connection, baseURL: 'https://fixture.invalid', imageProtocol: 'openai-images' as const } }),
      run: images.run.bind(images), read: images.read.bind(images), stop: images.stop.bind(images),
      readResource: images.readResource.bind(images), readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images),
    } } : {}),
    office: options.office ? { execute: async ({ grant, operationId, name, input, candidateBytes, approvedPaths, readImage }) => {
      const result = await files.executeOffice({ ...fileContext(grant.runId), approvedOutsidePaths: approvedPaths },
        name, input, operationId, candidateBytes, readImage)
      return { kind: 'read', data: result.data }
    } } : undefined,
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
      portableHtml: group => preparePortableHtml(group, host.compilation),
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
    async run(plan: WorkflowPlan | StudioPlan, throughTool = false, follow?: (request: ModelRequest, turn: number) => Reply | Promise<Reply>,
      onQuestion?: (event: ExecutionEvent) => Promise<void>) {
      const studio = 'nodes' in plan ? { instruction: studioInstruction(plan), orchestration: 'workflow' as const } : undefined
      const definition = throughTool ? undefined : 'nodes' in plan ? freezeStudioPlan(plan, studio!.instruction) : compileWorkflowPlan(plan)
      parentTurn = 0
      parentStep = throughTool ? (request, turn) => turn === 1 ? options.current?.firstReply(request) ?? { calls: [options.openingCall ?? { name: 'workflow', input: options.inlineProgram ? { action: 'start', program: options.inlineProgram } : { action: 'start', plan } }] }
        : follow?.(request, turn - 1) ?? {} : undefined
      const unsubscribe = (onQuestion || options.askApproval) && engine.subscribe(event => {
        if (event.type !== 'tool') return
        if (options.askApproval && event.data.status === 'approval') {
          void options.askApproval(event).then(decision => engine.decide({ runId: event.runId, callId: event.itemId, decision }))
            .catch(error => { providerErrors.push(error); void engine.stop(event.runId) })
          return
        }
        if (!onQuestion || event.data.toolName !== 'ask_user' || event.data.status !== 'waiting') return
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
          selection, documents: options.current?.documents ?? [], permission: options.askApproval ? 'ask' : 'workspace', workspaceRoot,
          capabilityProfile: options.current ? 'glx' : 'general', nativeConcurrencyLimit: 2,
          ...studio, ...(definition ? { workflow: definition } : { orchestration: 'workflow' }) })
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
  const saves = ended.tools.filter(publishesArtifact)
  expect(saves).toHaveLength(2)
  expect(saves[0]!.call.input).toEqual({ source: delegationArtifactSource(prepare.jobId!, 'report.json'), destination: 'report.json' })
  expect(ended.tools.some(readsArtifact)).toBe(false)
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
  expect(ended.tools.filter(publishesArtifact)).toHaveLength(2)
  expect(ended.tools.some(readsArtifact)).toBe(false)
}, 25_000)

const planningPath = '最后一帧/01-创作策划.md'
const planningText = '# 最后一帧\n\n玩家第一次选择后，镜头停在窗边。\n'
it.each(['unknown', 'unsupported'] as const)('sends only named image thumbnails on the first presentation request with child vision %s', async vision => {
  const photo = await sharp({ create: { width: 960, height: 480, channels: 3, background: 'navy' } }).png().toBuffer()
  const overlay = await sharp({ create: { width: 64, height: 32, channels: 4, background: '#33669980' } }).png().toBuffer()
  const names = ['b.png', 'a.png', 'bad.png', 'c.png', 'd.png', 'e.png', 'f.png']
  const h = await fixture(async (request, brief, turn) => {
    expect(turn).toBe(1)
    const parts = request.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
    const images = parts.filter(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url')
    if (brief.goal.startsWith('CONTENT_PLAN') || vision === 'unsupported') expect(images).toHaveLength(0)
    else {
      expect(images).toHaveLength(5)
      const paths = images.map(image => JSON.parse((parts[parts.indexOf(image) - 1] as { text: string }).text).path)
      expect(paths).toEqual(['b.png', 'a.png', 'c.png', 'd.png', 'e.png'])
      const urls = images.map(image => (image as { image_url: { url: string } }).image_url.url)
      expect(urls[0]).toMatch(/^data:image\/jpeg;base64,/)
      expect(await sharp(Buffer.from(urls[0]!.split(',')[1]!, 'base64')).metadata()).toMatchObject({ format: 'jpeg', width: 480, height: 240 })
      expect(urls[1]).toMatch(/^data:image\/png;base64,/)
      expect(await sharp(Buffer.from(urls[1]!.split(',')[1]!, 'base64')).metadata()).toMatchObject({ format: 'png', hasAlpha: true })
    }
    expect(brief.sources.map(item => item.path)).toEqual(expect.arrayContaining([...names, 'folder/inside.png']))
    return { content: planningText }
  }, { childVision: vision, initialCompiler: new PayloadCompiler({
    attachments: { readRepresentation: async () => { throw new Error('Not an attachment') } }, serializePayload: serializeModelPayload }) })
  await fs.mkdir(path.join(h.workspaceRoot, 'folder'))
  for (const name of [...names, 'folder/inside.png'])
    await fs.writeFile(path.join(h.workspaceRoot, name), name === 'bad.png' ? 'broken' : name === 'a.png' ? overlay : photo)
  const ended = await h.run({ materials: ['folder', ...names], tasks: [
    { name: '策划', task: 'CONTENT_PLAN', output: { path: planningPath, format: 'text' },
      skills: ['orchestrate-courseware#references/creation-plan.md'] },
    { name: '脚本', task: 'PRESENTATION_SCRIPT', after: ['策划'], output: { path: 'script.md', format: 'text' },
      skills: ['orchestrate-courseware#references/presentation-script.md'] },
  ] })
  expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
  expect(h.requests).toHaveLength(2)
  expect(await h.text('script.md')).toBe(planningText)
})

it('publishes both named terminal manuscripts and supplies the complete short plan with its version on the script’s first turn', async () => {
  const scriptPath = '最后一帧/02-呈现脚本.md'
  const scriptText = '# 呈现脚本\n\n开场让观众先看窗外。\n'.repeat(1100) + '## 尾声\n请观众解释最后一次选择。\n'
  let consumed: FrozenSource | undefined
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    expect(turn).toBe(1)
    expect(brief.delivery).toBe('text')
    expect(brief.outputs).toBeUndefined()
    if (brief.goal.startsWith('WRITE_PLAN')) return { content: planningText }
    consumed = brief.sources.find(source => source.path.endsWith(planningPath))
    expect(consumed?.text).toBe(planningText)
    return { content: scriptText }
  })
  const ended = await h.run({ tasks: [
    { name: '策划', task: 'WRITE_PLAN', output: { path: planningPath, format: 'text' },
      skills: ['orchestrate-courseware#references/creation-plan.md'] },
    { name: '脚本', task: 'WRITE_SCRIPT', after: ['策划'], output: { path: scriptPath, format: 'text' },
      skills: ['orchestrate-courseware#references/presentation-script.md'] },
  ] }, true)
  expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
  for (const [name, file, body] of [['策划', planningPath, planningText], ['脚本', scriptPath, scriptText]]) {
    const id = workflowTaskIdentity(name), worker = ended.workflow!.nodes[id]!, save = ended.workflow!.nodes[id + ':save']!
    expect(save.status).toBe('succeeded')
    expect(await h.text(file)).toBe(body)
    const receipt = await h.artifactReceipt(ended.runId, save.callId!)
    expect(receipt).toMatchObject({ sourceId: worker.jobId + '@' + file, status: 'written' })
    if (file === planningPath) expect(consumed).toMatchObject({ source: delegationArtifactSource(worker.jobId!, file),
      version: receipt!.version.slice('sha256:'.length) })
  }
  expect(ended.tools.some(readsArtifact)).toBe(false)
})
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
  expect(ended.tools.some(tool => readsArtifact(tool) || tool.call.name === 'file.mkdir')).toBe(false)
  expect(h.readArtifact.mock.calls).toEqual([[ended.runId, worker!.jobId, planningPath]])
  expect(await h.text(planningPath)).toBe(planningText)
  expect(await h.artifactReceipt(ended.runId, save!.callId!)).toMatchObject({ status: 'written', sourceKind: 'delegation',
    sourceId: `${worker!.jobId}@${planningPath}`, path: path.join(h.workspaceRoot, planningPath) })
  const published = (await h.events.snapshot('parent')).items.find(item => item.itemId === save!.callId)
  expect(published?.data.delegationPublication).toMatchObject({ jobId: worker!.jobId, name: planningPath,
    path: path.join(h.workspaceRoot, planningPath) })
  expect(h.parentRequests).toBe(2)
}, 25_000)

it('keeps the planning receipt and a shared runtime when scoped producers assemble and connect native narrative scenes', async () => {
  const filename = '最后一帧.glx', approvedText = '用户确认：档案室保留原始帧，信号室显示证据已保全。'
  const archiveTitle = '第一幕｜雨夜档案室', signalTitle = '第二幕｜信号控制室'
  const archiveText = '保留原始帧', signalText = '你已抵达信号控制室', ending = '证据已保全'
  const runtimeMarker = 'fixtureSharedRain'
  const shared = '沿用主任务已提交的同一片雨幕，供两幕原生正文叠加。'
  const productionPath = 'references/production.md'
  const production = bundledSkills.files['skills/orchestrate-courseware/references/production.md']
  let project = '', archivePath = '', signalPath = '', signalId = '', endingId = '', underlayPath = ''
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
    const [writable, ...extraGrants] = JSON.parse(String(message.content).slice(marker.length))[0].writable
    expect(extraGrants).toEqual([])
    if (turn === 1) {
      const contents = request.messages.map(messageText)
      const skill = contents.find(text => text.startsWith('本任务明确指定的 Skill（') && text.includes(productionPath))!
      expect(JSON.parse(skill.slice(skill.indexOf('\n') + 1))).toMatchObject({ result: { data: { path: productionPath, content: production } } })
      expect(contents.join('\n')).toContain(shared)
      if (archive) expect(contents.join('\n')).toContain('宿主接线的出口')
      return { calls: [{ name: 'tools.load', input: { names: archive ? ['object.insert'] : ['object.insert', 'presentation.update'] } }] }
    }
    if (turn === 2) {
      expect(request.tools?.map(tool => tool.name)).toContain('object.insert')
      return { calls: [{ name: 'object.insert', input: { target: writable.target, kind: 'text', text: archive ? archiveText : signalText,
        ...(archive ? { label: archiveText } : {}),
        width: 700, height: 100, x: 60, y: 80 } }] }
    }
    if (!archive && turn === 3) {
      expect(request.messages.map(message => message.content).join('\n')).toContain('宿主接线使用的命名入口')
      return { calls: [{ name: 'presentation.update', input: { target: writable.target, action: 'add', title: ending } }] }
    }
    expect(turn).toBe(archive ? 3 : 4)
    return {}
  }, { skills: new BundledSkillService(bundledSkills),
    parent: { instruction: '按策划制作场景并连接两幕。', skills: ['orchestrate-courseware'] } })
  const ended = await h.run(planning(), true, async (request, turn) => {
    assertNoToolFailure(request)
    if (turn === 1) {
      const guidance = request.messages.find(value => value.role === 'system' && String(value.content).includes('references/production.md'))
      expect(guidance?.content).toEqual(expect.stringContaining('orchestrate-courseware'))
      expect(await h.text(planningPath)).toBe(planningText)
      return { calls: [{ name: 'file.read', input: { source: 'skill', sourceId: 'orchestrate-courseware', path: productionPath, limit: 64_000 } }] }
    }
    if (turn === 2) {
      expect(latestResult(request)).toMatchObject({ status: 'read', skill: 'orchestrate-courseware', path: 'references/production.md',
        content: bundledSkills.files['skills/orchestrate-courseware/references/production.md'], truncated: false })
      expect(JSON.stringify(request.tools!.find(tool => tool.name === 'file.write')!.inputSchema)).toContain('course-v10')
      return { calls: [{ name: 'file.read', input: { path: planningPath, detail: 'object' } }] }
    }
    if (turn === 3) {
      const draft = latestResult(request)
      expect(draft).toMatchObject({ target: expect.any(String), text: planningText })
      return { calls: [{ name: 'ask_user', input: { question: '是否确认当前策划？', options: [{ label: '确认' }],
        responseKind: 'confirm', currentDraft: [{ target: draft.target }] } }] }
    }
    if (turn === 4) {
      const answer = latestResult(request)
      expect(answer.status).toBe('answered')
      expect(answer.currentDraft[0].content).toContain(approvedText)
      return { calls: [{ name: 'file.write', input: { mode: 'create', name: filename, kind: 'course-v10', content: '' } }] }
    }
    if (turn === 5) {
      const created = latestResult(request)
      project = created.target
      return { calls: [{ name: 'tools.load', input: { names: ['project.apply'] } },
        { name: 'file.list', input: { source: 'project', project } }] }
    }
    if (turn === 6) {
      expect(request.tools?.map(tool => tool.name)).toContain('project.apply')
      const files = latestResult(request).files as Array<{ path: string; type: string }>
      archivePath = files.find(file => file.type === 'structure' && /^pages\/\d+-.+\.json$/u.test(file.path))!.path
      underlayPath = files.find(file => file.path === 'global/underlay.json')!.path
      return { calls: [{ name: 'project.apply', input: { project, path: archivePath, intent: 'surface.title', title: archiveTitle } }] }
    }
    if (turn === 7) {
      archivePath = latestResult(request).path
      return { calls: [{ name: 'project.apply', input: { project, path: 'pages', intent: 'surface.add', pages: [{ kind: 'slide', title: signalTitle }] } }] }
    }
    if (turn === 8) {
      const [signal] = latestResult(request).targets
      signalPath = signal.path; signalId = signal.surfaceId
      return { calls: [{ name: 'project.apply', input: { project, path: underlayPath, intent: 'insert',
        content: '<canvas></canvas><script>window.' + runtimeMarker + '=true</script>',
        region: { width: 1600, height: 900, transform: [1, 0, 0, 1, 0, 0] } } }] }
    }
    if (turn === 9) {
      expect(latestResult(request)).toMatchObject({ commit: 'committed' })
      return { calls: [{ name: 'workflow', input: { action: 'start', preset: 'creation', project,
        design: { mode: 'designed', summary: approvedText, shared }, units: [
          { name: '档案室', task: 'PRODUCE_ARCHIVE 制作档案室的可编辑正文与出口', paths: [archivePath] },
          { name: '信号室', task: 'PRODUCE_SIGNAL 制作信号室的可编辑正文', paths: [signalPath] },
        ], links: [{ from: { path: archivePath, control: archiveText }, to: { path: signalPath, state: ending } }] } }] }
    }
    expect(turn).toBe(10)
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
  expect(ended.tools.filter(publishesArtifact)).toHaveLength(1)
  expect(ended.tools.some(tool => readsArtifact(tool) || tool.call.name === 'project.apply'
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
  expect(saved.global.underlay).toHaveLength(1)
  expect(JSON.stringify(saved.instances[saved.global.underlay[0]!]?.data)).toContain(runtimeMarker)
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
  expect(ended.tools.filter(publishesArtifact)).toHaveLength(1)
}, 25_000)

it('retries the original planned output after a historical preflight refusal without rerunning the child', async () => {
  const h = await planningFixture(), saveId = `${planNode}:save`, blockedParent = path.join(h.workspaceRoot, '最后一帧')
  await h.seed('最后一帧', '占用了目录名的用户文件')
  const run = LangGraphWorkflowHost.prototype.run
  vi.spyOn(LangGraphWorkflowHost.prototype, 'run').mockImplementationOnce(async function (this: LangGraphWorkflowHost, options) {
    const publication = options.workflow.definition.nodes.find(node => node.id === saveId)
    if (publication?.kind !== 'tool') throw new Error('Missing original publication')
    expect(publication.call.name).toBe('file.save')
    publication.call.name = 'artifact.save'
    return run.call(this, options)
  })
  const first = await h.run(planning(), true)
  const original = first.workflow!.nodes[saveId]!, refused = first.tools.find(tool => tool.callId === original.callId)!
  expect(original.status).toBe('failed')
  expect(refused.call.name).toBe('artifact.save')
  expect(first.workflow!.definition.nodes.find(node => node.id === saveId)).toMatchObject({ call: { name: 'artifact.save' } })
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
  expect(ended.status, JSON.stringify({ failure: ended.failure, delivered })).toBe('completed')
  expect(delivered?.status).toBe('succeeded')
  expect(delivered?.callId).not.toBe(refused.callId)
  expect(ended.workflow!.definition.nodes.find(node => node.id === saveId)).toMatchObject({ call: { name: 'artifact.save' } })
  expect(ended.tools.find(tool => tool.callId === delivered?.callId)?.call).toEqual({ name: 'file.save', input: refused.call.input })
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
      return { calls: [{ name: 'file.save', input: { source: delegationArtifactSource(job, name), destination: planningPath } }] }
    }
    if (turn === 2) return { calls: [{ name: 'workflow', input: { action: 'retry', node: saveId, reason: '核对同一成果的正式保存回执' } }] }
    expect(turn).toBe(3)
    return {}
  })
  const [original, adopted] = ended.tools.filter(publishesArtifact)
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
  expect(continued.tools.some(tool => publishesArtifact(tool) || readsArtifact(tool)
    || tool.call.name === 'artifact.save' || tool.call.name === 'delegate.agent')).toBe(false)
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
  expect(ended.tools.filter(publishesArtifact)).toHaveLength(1)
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
  const wait = ended.tools.find(({ call }) => {
    const input = call.input as { source?: string; job?: string; waitMs?: number }
    return call.name === 'file.read' && input.source === 'jobs' && input.job === node.jobId && !!input.waitMs
  })
  expect(wait?.result).toMatchObject({ kind: 'read', data: { snapshot: { failure: job.failure } } })
  expect(ended.tools.some(publishesArtifact)).toBe(false)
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
  expect(ended.tools.filter(publishesArtifact)).toHaveLength(1)
  expect(ended.tools.some(readsArtifact)).toBe(false)
  expect(await h.exists('report.json')).toBe(false); expect(await h.exists('later.json')).toBe(false)
}, 25_000)

it('creates, assembles and saves named Slides without asking the model for handles or page paths', async () => {
  const manuscript = ['## 第一幕', '```html', '<h1>花开</h1>', '```',
    '## 第二幕', '```html', '<h1>结果</h1>', '```'].join('\n')
  const h = await fixture(() => ({ content: manuscript }))
  const result = await h.run({ tasks: [{ name: '呈现', task: '两幕讲演',
    output: { path: '呈现稿.md', slides: { create: '成品/植物.glx', save: true } } }] }, true)
  expect(result.workflow?.status, JSON.stringify(result.workflow?.nodes)).toBe('completed')
  expect(result.tools.filter(t => t.call.name === 'file.write')).toMatchObject([{ origin: 'host', call: { input: {
    mode: 'create', kind: 'course-v10', content: '', path: '成品', name: '植物.glx', prepareParent: true } } }])
  const saves = result.tools.filter(t => t.call.name === 'file.save')
  expect(saves.filter(publishesArtifact)).toHaveLength(1)
  expect(saves.filter(t => !publishesArtifact(t))).toHaveLength(1)
  expect(h.parentRequests).toBe(2)
  const cold = await new DocumentHostService(path.join(h.directory, 'cold')).open(path.join(h.workspaceRoot, '成品', '植物.glx'))
  if (cold.model.kind !== 'course-v10') throw new Error('Expected saved GLX')
  expect(componentSurfaces(cold.model.project).map(page => page.title)).toEqual(['第一幕', '第二幕'])
  expect(JSON.stringify(cold.model.project.instances)).toContain('结果')
}, 30_000)

it('saves Slides without an observer and still rejects an explicitly requested playback check', async () => {
  const filename = '无观察器.glx', script = '显色实验.md'
  const manuscript = ['## 观察水色', '```html', '<!doctype html><html><body><h1>观察水色</h1>',
    '<button onclick="this.textContent=\'绿色\'">显示颜色</button></body></html>', '```'].join('\n')
  const h = await fixture((_request, brief, turn) => {
    expect(turn).toBe(1)
    expect(brief.delivery).toBe('text')
    return { content: manuscript }
  })
  const tools = h.host.tools.ordinaryTools().map(tool => tool.name)
  expect(tools).toContain('file.save')
  expect(tools).not.toContain('view.check')

  const rejected = { tasks: [{ name: '必须检查', task: '根据要求检查播放', check: {
    name: 'view.check', input: { purpose: 'required', steps: [{ action: 'click', target: { label: '显示颜色' } }] },
  } }] }
  let project = ''
  const ended = await h.run(rejected, true, (request, turn) => {
    if (turn === 1) {
      const reason = JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)?.content))
      expect(reason).toMatchObject({ kind: 'error', message: expect.stringContaining('view.check') })
      return { calls: [{ name: 'file.write', input: { mode: 'create', name: filename, kind: 'course-v10', content: '' } }] }
    }
    if (turn === 2) {
      project = latestResult(request).target
      expect(project).toEqual(expect.any(String))
      return { calls: [{ name: 'file.list', input: { source: 'project', project } }] }
    }
    if (turn === 3) {
      const files = latestResult(request).files as Array<{ path: string; type: string }>
      const firstPage = files.find(file => file.type === 'structure' && /^pages\/\d+-.+\.json$/u.test(file.path))!.path
      return { calls: [{ name: 'workflow', input: { action: 'start', plan: { tasks: [{
        name: '显色实验', task: '写出可运行的显色观察页',
        output: { path: script, slides: { project, firstPage, save: true } },
      }] } } }] }
    }
    return {}
  })
  const id = workflowTaskIdentity('显色实验')
  const saved = ended.workflow?.definition.nodes.find(node => node.id === id + ':save-slides')
  expect(saved, JSON.stringify(ended.tools.map(tool => [tool.call.name, tool.result?.kind]))).toMatchObject({
    kind: 'tool', call: { name: 'file.save' }, label: expect.stringContaining('未执行播放检查'),
  })
  expect(ended.workflow!.status).toBe('completed')
  expect(ended.workflow!.nodes[saved!.id]!.status).toBe('succeeded')
  expect(ended.workflow!.definition.nodes.some(node => node.kind === 'tool' && node.call.name === 'view.check')).toBe(false)
  expect(ended.tools.some(tool => tool.call.name === 'view.check')).toBe(false)
  expect(await h.text(script)).toBe(manuscript)
  const cold = await new DocumentHostService(path.join(h.directory, 'reopen')).open(path.join(h.workspaceRoot, filename))
  if (cold.model.kind !== 'course-v10') throw new Error('Expected saved GLX')
  expect(componentSurfaces(cold.model.project).map(page => page.title)).toEqual(['观察水色'])
  expect(JSON.stringify(cold.model.project.instances)).toContain('显示颜色')
}, 30_000)

it('Studio publishes editable Office files without a parent tool call after the writers finish', async () => {
  const sources = {
    docx: { format: 'docx', blocks: [{ type: 'paragraph', text: '展馆讲义' }] },
    xlsx: { format: 'xlsx', sheets: [{ name: '访客', rows: [['展馆统计'], [56]] }] },
    pptx: { format: 'pptx', slides: [{ title: '展馆演示', body: ['当天 56 人'] }] },
  }
  const plan: StudioPlan = { name: '展馆', brief: '参观记录', nodes:
    (['docx', 'xlsx', 'pptx'] as const).map((kind, index) => ({ id: 'n' + index, label: kind, task: '根据记录创作', needs: [], kind })) }
  plan.delivery = studioDeliverySelection(plan)!
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    const file = brief.outputs![0]!, content = sources[path.extname(file).slice(1) as keyof typeof sources]
    if (turn === 1) {
      expect(request.tools?.some(tool => tool.name === 'office.create')).toBe(true)
      return { calls: [{ name: 'office.create', input: { name: file, content } }] }
    }
    return { content: '已完成。' }
  }, { office: true })
  const ended = await h.run(plan)
  expect(ended.status, JSON.stringify(ended.workflow?.nodes)).toBe('completed')
  expect(h.parentRequests).toBe(1)
  expect(ended.tools.filter(tool => publishesArtifact(tool) && tool.origin === 'host')).toHaveLength(3)
  for (const [index, node] of plan.nodes.entries()) {
    const bytes = await fs.readFile(path.join(h.workspaceRoot, studioDeliveryName(node, index, plan.delivery!.key)))
    const reopened = inspectOfficeContent(bytes, node.kind as keyof typeof sources)
    expect(JSON.stringify(reopened)).toContain(['展馆讲义', '展馆统计', '展馆演示'][index])
  }
}, 35_000)

it('Studio publishes the reviewed HTML from its sealed job and retains an existing destination on conflict', async () => {
  const plan: StudioPlan = { name: '互动讲义', brief: '', nodes: [
    { id: 'n1', label: '入门 / 示例', task: '制作讲义', needs: [], kind: 'html' },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  const file = studioDeliveryName(plan.nodes[0]!, 0, plan.delivery!.key)
  const content = '<!doctype html><title>入门示例</title><p>第一课</p>'
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    expect(brief.goal).toBe('制作讲义')
    expect(brief.outputs).toEqual([file])
    return turn === 1 ? { calls: [{ name: 'file.write', input: { path: file, mode: 'create', content } }] } : {}
  })
  const ended = await h.run(plan)
  expect(ended.status, JSON.stringify(ended.workflow)).toBe('completed')
  const worker = ended.workflow!.nodes.n1!, save = ended.workflow!.nodes['n1:save']!
  expect(save.status).toBe('succeeded')
  expect(ended.tools.find(tool => tool.callId === save.callId)).toMatchObject({
    origin: 'host', call: { name: 'file.save', input: { source: delegationArtifactSource(worker.jobId!, file), destination: file } },
    result: { kind: 'read', data: { status: 'written' } },
  })
  expect(await h.text(file)).toBe(content)
  expect(h.parentRequests).toBe(1)
  await h.seed(file, '人工作品')
  const conflict = await h.run(plan)
  expect(conflict.status).toBe('partial')
  expect(conflict.workflow!.nodes['n1:save']!.status).toBe('failed')
  expect(await h.text(file)).toBe('人工作品')
}, 25_000)

it('Studio passes a candidate to its reviewer without requiring a parent save or repeated read', async () => {
  const plan: StudioPlan = { name: '审阅', brief: '', nodes: [
    { id: 'n1', label: '示例', task: '制作页面', needs: [], kind: 'html' },
    { id: 'n2', label: '复核', task: '复核页面', needs: ['n1'], kind: 'worker' },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    if (brief.outputs?.length) {
      expect(brief.goal).toBe('制作页面')
      return turn === 1 ? { calls: [{ name: 'file.write',
        input: { path: brief.outputs[0], mode: 'create', content: '<!doctype html><p>待复核</p>' } }] } : {}
    }
    expect(brief.sources.some(source => source.path.endsWith('/n1.html'))).toBe(true)
    return { content: '审阅意见' }
  })
  const ended = await h.run(plan)
  expect(ended.workflow?.nodes.n2?.status).toBe('succeeded')
  expect(ended.tools.some(publishesArtifact)).toBe(false)
  expect(await h.exists('n1.html')).toBe(false)
  expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
  expect(h.parentRequests).toBe(1)
}, 25_000)

it('Studio delivers the original linked image in HTML after showing the web author its thumbnail and path', async () => {
  const plan: StudioPlan = { name: '图文', brief: '', nodes: [
    { id: 'n1', label: '配图', task: '固定测试图片', needs: [], kind: 'image' },
    { id: 'n2', label: '页面', task: '引用上游配图', needs: ['n1'], kind: 'html' },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  const file = studioDeliveryName(plan.nodes[1]!, 1, plan.delivery!.key)
  const original = await sharp({ create: { width: 960, height: 480, channels: 4, background: '#3699cc80' } }).png().toBuffer()
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    if (turn !== 1) return {}
    expect(brief.outputs).toEqual([file])
    const image = brief.sources.find(source => source.source.includes('@image_'))!
    expect(image).toMatchObject({ path: 'assets/image-1.png', version: createHash('sha256').update(original).digest('hex') })
    const parts = request.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
    expect(parts).toContainEqual({ type: 'text', text: JSON.stringify({ path: image.path, width: 480, height: 240 }) })
    expect(parts.filter(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url'))
      .toMatchObject([{ image_url: { url: expect.stringMatching(/^data:image\//) } }])
    return { calls: [
      { name: 'file.write', input: { path: 'items.json', mode: 'create', content: JSON.stringify({ title: '原图说明' }) } },
      { name: 'file.write', input: { path: file, mode: 'create',
        content: `<!doctype html><img alt="配图" src="${image.path}"><output></output>
          <script>fetch('./items.json').then(r => r.json()).then(item => document.querySelector('output').textContent = item.title)</script>` } },
    ] }
  }, { childVision: 'supported', imageFixture: original, initialCompiler: new PayloadCompiler({
    attachments: { readRepresentation: async () => { throw new Error('Not an attachment') } }, serializePayload: serializeModelPayload }) })
  const ended = await h.run(plan)
  expect(ended.status, JSON.stringify(ended.workflow)).toBe('completed')
  expect(ended.workflow!.nodes['n2:save']!.status).toBe('succeeded')
  expect(h.requests).toHaveLength(2)
  const html = await h.text(file)
  expect(html).toContain('data:image/png;base64,' + original.toString('base64'))
  expect(await h.exists('assets/image-1.png')).toBe(false)
  expect(await h.exists('items.json')).toBe(false)
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(path.join(h.workspaceRoot, file)).href)
    await expect.poll(() => page.locator('output').textContent()).toBe('原图说明')
    expect(await page.locator('img').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(960)
  } finally { await browser.close() }
}, 25_000)

it('Studio opens a single published HTML with its sealed styles, image, deferred script and ES modules offline', async () => {
  const plan: StudioPlan = { name: '独立页面', brief: '', nodes: [
    { id: 'n1', label: '离线演示', task: '制作页面', needs: [], kind: 'html' },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  const file = studioDeliveryName(plan.nodes[0]!, 0, plan.delivery!.key)
  const files = {
    [file]: '<!doctype html><html><head><link rel="stylesheet" href="app.css"><script defer src="app.js"></script>'
      + '<script type="module" src="main.js"></script></head><body><button>开始</button><img src="icon.svg"></body></html>',
    'app.css': 'button{color:rgb(1, 2, 3);background-image:url(icon.svg)}',
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="12"><rect width="16" height="12"/></svg>',
    'app.js': 'document.querySelector("button").onclick = e => e.target.textContent = document.body.dataset.message',
    'main.js': 'import { message } from "./message.js"; document.body.dataset.message = message',
    'message.js': 'export const message = "模块已加载"',
  }
  const h = await fixture((request, _brief, turn) => {
    assertNoToolFailure(request)
    return turn === 1 ? { calls: Object.entries(files).map(([path, content]) =>
      ({ name: 'file.write', input: { path, mode: 'create', content } })) } : {}
  })
  const ended = await h.run(plan)
  expect(ended.status, JSON.stringify(ended.workflow)).toBe('completed')
  const published = path.join(h.workspaceRoot, file)
  expect(await h.exists('app.js')).toBe(false)
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(3500)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('requestfailed', request => errors.push(request.url()))
    await page.goto(pathToFileURL(published).href)
    await page.locator('button').click()
    expect(errors).toEqual([])
    expect(await page.locator('button').innerText()).toBe('模块已加载')
    expect(await page.locator('button').evaluate(element => getComputedStyle(element).color)).toBe('rgb(1, 2, 3)')
    expect(await page.locator('img').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(16)
  } finally { await browser.close() }
}, 25_000)

it('Studio reports the missing local script and never publishes an incomplete HTML', async () => {
  const plan: StudioPlan = { name: '缺失脚本', brief: '', nodes: [
    { id: 'n1', label: '示例', task: '制作页面', needs: [], kind: 'html' },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  const file = studioDeliveryName(plan.nodes[0]!, 0, plan.delivery!.key)
  const h = await fixture((request, _brief, turn) => {
    assertNoToolFailure(request)
    return turn === 1 ? { calls: [{ name: 'file.write', input: { path: file, mode: 'create',
      content: '<!doctype html><script src="lost.js"></script>' } }] } : {}
  })
  const ended = await h.run(plan)
  expect(ended.status).toBe('partial')
  expect(ended.workflow?.nodes['n1:save']?.error).toContain('lost.js')
  expect(await h.exists(file)).toBe(false)
}, 25_000)

it('keeps image jobs and manuscript delivery available in the workflow toolset', async () => {
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'tools.load', input: { names: ['image.generate', 'image.preview'] } },
    imageFixture: await sharp({ create: { width: 64, height: 64, channels: 3, background: '#063' } }).png().toBuffer(),
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  const result = await h.run({ tasks: [] }, true, (request, turn) => {
    const names = request.tools!.map(tool => tool.name)
    expect(names).toContain('image.generate')
    if (turn === 1) return { calls: [{ name: 'image.generate', input: { prompt: '纸雕月亮' } }] }
    expect(names).toEqual(expect.arrayContaining(['tools.load', 'image.preview', 'file.read', 'file.save']))
    for (const retired of ['artifact.save', 'job.wait', 'job.status']) expect(names).not.toContain(retired)
    expect(JSON.stringify(request.tools!.find(tool => tool.name === 'workflow')!.inputSchema)).toContain('"offline"')
    return {}
  })
  expect(result.tools.find(tool => tool.call.name === 'image.generate')?.result).toMatchObject({ kind: 'read' })
  expect(h.parentRequests).toBe(3)
}, 20000)

it('finds a workspace source by name and hands it to an explicitly requested workflow', async () => {
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'file.list', input: { query: '山路' } },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  await h.seed('山路.html', '<main>山路</main>')
  const result = await h.run({ tasks: [] }, true, (request, turn) => {
    expect(turn).toBe(1)
    const { matches } = latestResult(request)
    expect(matches).toEqual([path.join(h.workspaceRoot, '山路.html')])
    expect(JSON.stringify(request.tools!.find(t => t.name === 'workflow')!.inputSchema)).toContain('plan')
    return { calls: [{ name: 'workflow', input: { action: 'start', program: {
      create: '山路.glx', from: path.basename(matches[0]), finish: true } } }] }
  })
  expect(result.status).toBe('completed')
  expect(h.parentRequests).toBe(2)
  expect(await h.exists('山路.glx')).toBe(true)
}, 20000)

it.runIf(process.env.GLX_REPLAY_PAGES && process.env.GLX_REPLAY_OUTPUT && process.env.GLX_REPLAY_PROMPT)(
  'reassembles a recorded independent slide draft without another model call', async () => {
    const html: string[] = JSON.parse(await fs.readFile(process.env.GLX_REPLAY_PAGES!, 'utf8'))
    const output = process.env.GLX_REPLAY_OUTPUT!, create = path.basename(output)
    const h = await fixture(() => { throw new Error('Unexpected worker') }, {
      parent: { instruction: process.env.GLX_REPLAY_PROMPT! },
      inlineProgram: { create, html, finish: true },
      initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
        serializePayload: serializeModelPayload }),
    })
    const result = await h.run({ tasks: [] }, true)
    expect(result.status, JSON.stringify(result.remainingGoal ?? result.failure)).toBe('completed')
    expect(h.parentRequests).toBe(1)
    const file = path.join(h.workspaceRoot, create), cold = await h.host.internalAPI.open(file)
    if (cold.model.kind !== 'course-v10') throw new Error('Missing course')
    const pages = componentSurfaces(cold.model.project)
    expect(pages).toHaveLength(html.length)
    console.log(pages.map(p => ({ title: p.title, states: p.presentation?.states.map(s => s.title) })))
    await fs.writeFile(output, await fs.readFile(file), { flag: 'wx' })
  }, 25_000)

it('assembles and saves independent slides from a single workflow reply with no follow-up authoring turn', async () => {
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    inlineProgram: { create: '课堂.glx', html: [
      '<html><body><h1>猜一猜</h1><button onclick="this.textContent=42">揭晓</button></body></html>',
      '<html><body><button onclick="this.textContent=24">试一试</button></body></html>',
    ], finish: true },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  const result = await h.run({ tasks: [] }, true)
  expect(result.status, JSON.stringify(result.workflow?.nodes ?? result.failure)).toBe('completed')
  expect(h.parentRequests).toBe(1)
  expect(result.tools.map(t => t.call.name)).toEqual(['workflow','file.write','project.apply','file.save'])
  const file = await h.host.internalAPI.open(path.join(h.workspaceRoot, '课堂.glx'))
  if (file.model.kind !== 'course-v10') throw new Error('Missing course')
  const { project } = file.model
  expect(project.rootIds.map(id => project.instances[id]?.container?.kind)).toEqual(['slide','slide'])
}, 25_000)

it('keeps the direct GLX handoff after opening a web draft and still saves a separate offline copy', async () => {
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'file.read', input: { path: '邀请.html', detail: 'object' } },
    onExport: async request => { expect(request.snapshot.model.kind).toBe('course-v10') },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  const draft = '<main>亲子套印</main>'
  await h.seed('邀请.html', draft)
  const result = await h.run({ tasks: [] }, true, (request, turn) => {
    if (turn !== 1) return { content: '未能直接交付。' }
    const tool = request.tools?.find(tool => tool.name === 'workflow')
    expect(JSON.stringify(tool?.inputSchema)).toContain('"from"')
    expect(JSON.stringify(tool?.inputSchema)).toContain('"offline"')
    return { calls: [{ name: 'workflow', input: { from: '邀请.html', offline: true } }] }
  })
  expect(result.status, JSON.stringify(result.failure)).toBe('completed')
  expect(await h.text('邀请.html')).toBe(draft)
  expect(await h.exists('邀请-2.glx')).toBe(true)
  expect(await h.exists('邀请-2.html')).toBe(true)
}, 20000)

it('binds an editable XLSX and the program as one first draft before saving and exporting', async () => {
  const html = '<title>晚场余位</title><output></output><script>document.querySelector("output").value=workbook.sheet("场次").cell("C2")</script>'
  const workbook = { from: '场次.xlsx', sheet: '场次', read: ['C2'] }
  let exported: unknown
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'workflow', input: { html, workbook, offline: true } },
    onExport: async ({ snapshot }) => {
      if (snapshot.model.kind !== 'course-v10') throw new Error('Expected GLX')
      const { project } = snapshot.model
      exported = project.instances[project.rootIds[0]].authoring?.workbookProgram
    },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  const bytes = await createXlsx({ format: 'xlsx', operation: 'create',
    sheets: [{ name: '场次', rows: [['计划', '已报', '余位'], [20, 18, { formula: 'A2-B2' }]] }] })
  await fs.writeFile(path.join(h.workspaceRoot, workbook.from), bytes)
  const result = await h.run({ tasks: [] }, true)
  expect(result.status, JSON.stringify(result.workflow?.nodes ?? result.failure)).toBe('completed')
  expect(h.parentRequests).toBe(1)
  expect(result.tools.map(t => t.call.name)).toEqual(['workflow','file.write','project.apply','file.save','document.export'])
  const file = await h.host.internalAPI.open(path.join(h.workspaceRoot, '晚场余位.glx'))
  if (file.model.kind !== 'course-v10') throw new Error('Expected GLX')
  const { project } = file.model
  expect(Object.keys(project.instances)).toEqual(project.rootIds)
  const program = project.instances[project.rootIds[0]].authoring!.workbookProgram!
  expect(exported).toEqual(program)
  expect(JSON.parse(program.values)).toEqual({ name: '场次', cells: { C2: 2 } })
  expect(project.assets[program.assetId].filename).toBe('场次.xlsx')
  expect(await h.exists('晚场余位.html')).toBe(true)
}, 25000)

it('keeps the author source available for inspection and repair after a workflow delivery', async () => {
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'workflow', input: { action: 'start', program: {
      create: '开场.glx', from: '入口.html', offline: '开场.html' } } },
    onExport: async request => { expect(request.snapshot.model.kind).toBe('course-v10') },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  await h.seed('入口.html', '<!doctype html><button>换位</button>')
  const result = await h.run({ tasks: [] }, true, (request, turn) => {
    const names = request.tools!.map(tool => tool.name)
    expect(names).toEqual(expect.arrayContaining(['file.read', 'file.patch', 'file.save', 'document.export', 'workflow']))
    if (turn === 1) {
      return { calls: [{ name: 'file.read', input: { source: 'project', path: 'entry.html' } }] }
    }
    expect(turn).toBe(2)
    expect(latestResult(request).content).toContain('换位')
    return {}
  })
  expect(result.status, JSON.stringify(result.failure)).toBe('completed')
  expect(h.parentRequests).toBe(3)
}, 20000)

it('accepts just the manuscript from opening chat and saves next to an existing namesake', async () => {
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'workflow', input: { html: '<title>亲子 &amp; 春游</title><main>出发吧</main>' } },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  const old = path.join(h.workspaceRoot, '亲子 _ 春游.glx')
  await fs.writeFile(old, '已有原件')
  const result = await h.run({ tasks: [] }, true)
  expect(result.status, JSON.stringify(result.workflow?.nodes ?? result.failure)).toBe('completed')
  expect(h.parentRequests).toBe(1)
  expect(await fs.readFile(old, 'utf8')).toBe('已有原件')
  expect(await h.exists('亲子 _ 春游-2.glx')).toBe(true)
  expect(result.tools.map(t => t.call.name)).toEqual(['workflow','file.write','project.apply','file.save'])
}, 20000)

it('saves the referenced author files from a chat entry and reuses the advertised source directory after reopen', async () => {
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'workflow', input: { title: '排期', from: 'web/index.html' } },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  await fs.mkdir(path.join(h.workspaceRoot, 'web'))
  await h.seed('web/index.html', '<main>夜读</main><script src="../schedule.js"></script>')
  await h.seed('schedule.js', 'document.title = "原场次"')
  await h.seed('web/private.txt', '非公开资料')
  const result = await h.run({ tasks: [] }, true)
  expect(result.status, JSON.stringify(result.workflow?.nodes ?? result.failure)).toBe('completed')
  expect(h.parentRequests).toBe(1)
  const host = new DocumentHostService(path.join(h.directory, 'cold'))
  const { documentId, model } = await host.open(path.join(h.workspaceRoot, '排期.glx'))
  const directory = projectEntryDirectory(model)
  expect(directory).toMatchObject({ path: 'entry.html', original: { entry: 'web/index.html', files: ['web/index.html', 'schedule.js'] } })
  await host.tools.beginRun({ runId: 'new', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  try {
    const entry = await host.tools.executeOrdinary('new', 'read', { name: 'file.read', input: { source: 'project', path: 'entry.html' } })
    expect(entry).toMatchObject({ kind: 'read', data: { programOriginal: { entry: 'web/index.html', files: ['web/index.html', 'schedule.js'] } } })
    const member = (entry as { data: { programOriginal: { directory: string } } }).data.programOriginal.directory + 'schedule.js'
    expect(directory?.original).toMatchObject({ directory: member.slice(0, -'schedule.js'.length) })
    expect(await host.tools.executeOrdinary('new', 'source', { name: 'file.read', input: { source: 'project', path: member } }))
      .toMatchObject({ kind: 'read', data: { content: 'document.title = "原场次"' } })
    expect(await host.tools.execute('new', 'edit', { name: 'project.apply', input: { path: member, edits: [{ old: '原场次', new: '新场次' }] } }))
      .toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    const snapshot = await host.internalAPI.read(documentId)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected GLX')
    const project = snapshot.model.project
    expect(JSON.stringify(project.instances[project.entry!.rootInstanceId]!.data)).toContain('新场次')
    expect(await h.text('schedule.js')).toContain('原场次')
  } finally { await host.tools.stop('new') }
}, 20000)

it('hands off a selected field in one request, keeping human edits on each side of the saved revision', async () => {
  const { createBlankProgramProject } = await import('../../src/core/course/createCourseProjectV10')
  const { loadBuiltinComponentSource } = await import('../../src/core/components/source/builtinSources')
  const { captureCourseAuthorFields } = await import('../../src/renderer/workbench/SelectionContextController')
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject(), instanceId = project.rootIds[0]!
  const html = '<button id="east">出发</button><button id="west">出发</button>'
  const edited = { [instanceId]: { data: { html: html.replace('id="west">出发', 'id="west">带信赴约') } } }
  project.instances[instanceId]!.data = { html }
  const documents: Array<ExecutionStart['documents'][number]> = []
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    parent: { instruction: '将这个按钮改成带信赴约，保留刚改的标题，另存新工程和断网网页。' },
    current: { documents, firstReply(request) {
      const message = request.messages.map(messageText).find(value => value.startsWith('本次固定文档与权限（'))!
      const [ref] = JSON.parse(message.slice(message.indexOf('[')))
      expect(ref.selection[0].writableTarget).toEqual(expect.any(String))
      expect(JSON.stringify(request.tools?.find(tool => tool.name === 'workflow')?.inputSchema)).toContain('"delivery"')
      return { calls: [
        { name: 'text.replace', input: { target: ref.selection[0].writableTarget, content: '带信赴约' } },
        { name: 'workflow', input: { action: 'start', delivery: { target: ref.target, saveAs: '夜读.glx', offline: true } } },
      ] }
    } },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    onExport: async ({ snapshot }) => {
      expect(snapshot.model).toMatchObject({ project: { title: '送出前改的标题', instances: edited } })
    },
  })
  const doc = await h.host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '夜读.glx')
  await h.host.internalAPI.save(doc.documentId, path.join(h.workspaceRoot, '夜读.glx'))
  const changeTitle = async (title: string) => {
    const current = await h.host.internalAPI.read(doc.documentId)
    if (current.model.kind !== 'course-v10') throw new Error('Expected GLX')
    expect(await h.host.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, baseRevision: current.revision,
      operationId: title, actor: 'human', mutation: { type: 'command',
        command: captureComponentOperation(current.model.project, [{ type: 'project.title.set', title }]) } }))
      .toMatchObject({ status: 'applied' })
    return h.host.internalAPI.read(doc.documentId)
  }
  const before = await changeTitle('送出前改的标题'), start = html.lastIndexOf('出发')
  const manual = captureCourseAuthorFields(before, instanceId, { instanceId, fields: [
    { kind: 'text', initialValue: '出发', authorKey: 'west', bindingStatus: 'bound',
      sourceRegion: { kind: 'data', path: ['html'], start, end: start + 2, encoding: 'html-text' },
      binding: { kind: 'dom', baseline: '出发', textIndex: 0, path: [{ tag: 'body', index: 1 },
        { tag: 'button', index: 1, attributes: { id: 'west' } }] } },
  ] })
  const targets = manual.targets
  documents.push({ documentId: doc.documentId, epoch: before.epoch, revision: before.revision,
    writable: [{ kind: 'document' }, ...targets], selection: targets })
  const result = await h.run({ tasks: [] }, true)
  const summary = JSON.stringify(result.tools.map(tool => [tool.call.name, tool.result?.kind === 'error' && tool.result.message]))
  expect(result.status, summary).toBe('completed')
  expect(h.parentRequests).toBe(1)
  expect(result.tools.map(tool => tool.call.name)).toEqual(['text.replace', 'workflow', 'file.save', 'document.export'])
  expect(await h.text('夜读-2.html')).toBe('r' + (before.revision + 1))
  // A professional workflow holds the full document until settlement.
  const settled = await h.host.internalAPI.read(doc.documentId)
  expect(settled.humanEditingBlocked).not.toBe(true)
  expect(settled).toMatchObject({ epoch: before.epoch, revision: before.revision + 1, dirty: false })
  const later = await changeTitle('另存后才改的标题')
  expect(later).toMatchObject({ epoch: before.epoch, revision: settled.revision + 1, dirty: true,
    model: { project: { title: '另存后才改的标题', instances: edited } } })
  const delivered = await new DocumentHostService(path.join(h.directory, 'recipient')).open(path.join(h.workspaceRoot, '夜读-2.glx'))
  expect(delivered.model).toMatchObject({ project: { title: '送出前改的标题', instances: edited } })
}, 20_000)

it.each(['pair', 'retry', 'rejected-edit', 'early-delivery', 'dynamic', 'remote'] as const)('hands off an existing GLX from a single edit and delivery turn (%s)', async mode => {
  const { createBlankCourseProjectV10 } = await import('../../src/core/course/createCourseProjectV10')
  let builds = 0
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'file.read', input: { path: '夜读.glx', detail: 'object' } },
    onExport: async ({ snapshot }) => {
      builds++
      if (mode === 'retry' && builds === 1) throw new Error('导出暂时不可用，尚未写盘')
      if (snapshot.model.kind !== 'course-v10') throw new Error('Expected GLX')
      expect(JSON.stringify(snapshot.model.project)).toContain('带信赴约')
      expect(await h.host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
        operationId: 'after-save-as', actor: 'agent', mutation: { type: 'command',
          command: captureComponentOperation(snapshot.model.project, [{ type: 'project.title.set', title: '下周再用' }]) } }))
        .toMatchObject({ status: 'applied' })
    },
  })
  const doc = await h.host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10('夜读'),
    resources: { assets: {}, components: {} } }, '夜读.glx')
  await h.host.tools.beginRun({ runId: 'seed', actor: 'agent', documents: [{ documentId: doc.documentId, writable: [{ kind: 'document' }] }] })
  try {
    expect(await h.host.tools.execute('seed', 'apply', { name: 'project.apply', input: {
      path: 'entry.html', intent: 'program.set', content: '<main><button>旧约</button></main>' } }))
      .toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  } finally { await h.host.tools.stop('seed') }
  await h.host.internalAPI.save(doc.documentId, path.join(h.workspaceRoot, '夜读.glx'))
  await h.seed('夜读-改版.html', '保留')
  let delivery: ModelToolCall
  const result = await h.run({ tasks: [] }, true, async (request, turn) => {
    if (turn === 2 && mode === 'early-delivery') {
      expect(await h.exists('夜读-改版-2.glx')).toBe(false)
      return { calls: [delivery] }
    }
    if (turn === 2 && mode === 'retry') return { calls: [{ name: 'workflow',
      input: { action: 'retry', node: 'existing:export', reason: '只补交未写盘的网页' } }] }
    if (turn !== 1) return { content: '按已有结果结束。' }
    const { target } = latestResult(request)
    delivery = { name: 'workflow', input: { action: 'start', delivery: { target, saveAs: true, offline: true } } }
    return { calls: [
      { name: 'file.read', input: { source: 'project', project: target, path: 'entry.html' } },
      ...(mode === 'early-delivery' ? [delivery] : []),
      { name: 'project.apply', input: { project: target, path: 'entry.html',
        edits: [{ old: mode === 'rejected-edit' ? '未找到' : '旧约', new: '带信赴约' + (
          mode === 'remote' ? '<script src="https://example.invalid/click.js"></script>'
          : mode === 'dynamic' ? '<script>function show(image,url){image.src=url}</script>' : '') }] } },
      ...(mode === 'early-delivery' ? [] : [delivery]),
    ] }
  })
  const original = await new DocumentHostService(path.join(h.directory, 'old')).open(path.join(h.workspaceRoot, '夜读.glx'))
  expect(JSON.stringify(original.model)).toContain('旧约')
  expect(await h.text('夜读-改版.html')).toBe('保留')
  if (mode === 'rejected-edit') {
    expect(result.tools.find(tool => tool.call.name === 'workflow')?.result).toMatchObject({ kind: 'error' })
    expect(result.tools.some(tool => tool.call.name === 'file.save' || tool.call.name === 'document.export')).toBe(false)
    return
  }
  const summary = JSON.stringify(result.tools.map(tool => [tool.call.name, tool.result?.kind === 'error' && tool.result.message]))
  expect(result.status, summary).toBe('completed')
  expect(result.tools.filter(tool => tool.call.name === 'file.save'), summary).toHaveLength(1)
  expect(builds).toBe(mode === 'retry' ? 2 : 1)
  expect(h.parentRequests).toBe(mode === 'retry' || mode === 'early-delivery' || mode === 'remote' ? 3 : 2)
  const saved = await new DocumentHostService(path.join(h.directory, 'recipient')).open(path.join(h.workspaceRoot, '夜读-改版-2.glx'))
  expect(JSON.stringify(saved.model)).toContain('带信赴约')
  expect(JSON.stringify(saved.model)).not.toContain('下周再用')
  const save = result.tools.find(tool => tool.call.name === 'file.save')
  expect(await h.text('夜读-改版-2.html')).toBe('r' + save!.hostExpectedDocument!.revision)
  expect(await h.host.internalAPI.read(doc.documentId)).toMatchObject({ dirty: true, model: { project: { title: '下周再用' } },
    binding: { path: path.join(h.workspaceRoot, '夜读-改版-2.glx') } })
}, 20_000)

it.each(['program', 'slides', 'continue'] as const)('retries only a rejected offline export for a new GLX (%s)', async mode => {
  const create = '读书会.glx', offline = '读书会.html'
  const html = mode === 'slides' ? ['<main>读书会</main>', '<main>来信</main>'] : '<main>读书会</main>'
  const builds: number[] = []
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'workflow', input: mode === 'program' ? { html: '<title>读书会</title>' + html, offline: true } : { action: 'start',
      program: { create, html, offline, ...(mode !== 'continue' && { finish: true }) } } },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    onExport: async ({ identity }) => {
      builds.push(identity.revision)
      if (builds.length === 1) throw new Error('导出暂时不可用，尚未写盘')
    },
  })
  const result = await h.run({ tasks: [] }, true, async (request, turn) => {
    if (turn !== 1) return { content: '按原结果结束。' }
    expect(await h.exists(create)).toBe(true)
    expect(await h.exists(offline)).toBe(false)
    expect(JSON.stringify(request.tools?.find(tool => tool.name === 'workflow')?.inputSchema)).toContain('"retry"')
    const message = request.messages.map(messageText).find(text => text.startsWith('当前 Workflow 结果'))!
    const { nodes } = JSON.parse(message.slice(message.indexOf('\n') + 1)) as { nodes: { id: string; status: string }[] }
    const node = nodes.find(value => value.status === 'failed')!.id
    return { calls: [{ name: 'workflow', input: { action: 'retry', node, reason: '只补未写盘的离线网页' } }] }
  })
  const history = result.tools.map(tool => [tool.call.name, tool.result?.kind === 'error' ? tool.result.code : 'ok'])
  expect(history).toEqual([['workflow', 'ok'], ['file.write', 'ok'], ['project.apply', 'ok'], ['file.save', 'ok'],
    ['document.export', 'delivery-rejected'], ['workflow', 'ok'], ['document.export', 'ok']])
  const saved = result.tools.find(tool => tool.call.name === 'file.save')!.hostExpectedDocument!
  expect(builds).toEqual([saved.revision, saved.revision])
  expect(await h.text(offline)).toBe('r' + saved.revision)
  expect(result.status, JSON.stringify(result.remainingGoal ?? result.failure)).toBe('completed')
  expect(h.parentRequests).toBe(mode === 'continue' ? 3 : 2)
}, 20_000)

it('delivers the saved pair once and leaves a concurrent writer’s edits during its offline build unsaved', async () => {
  let id = ''
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    openingCall: { name: 'workflow', input: { html: '<title>夜读</title><main>开场</main>', offline: true } },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    onExport: async ({ snapshot }) => {
      if (snapshot.model.kind !== 'course-v10') throw new Error('Expected GLX')
      id = snapshot.documentId
      // Normal creation holds human editing until settlement. Exercise an
      // independent commit, as in the post-assembly writer case below.
      expect(await h.host.internalAPI.dispatch({ documentId: id, epoch: snapshot.epoch, baseRevision: snapshot.revision,
        operationId: 'concurrent-during-export', actor: 'agent', mutation: { type: 'command',
          command: captureComponentOperation(snapshot.model.project, [{ type: 'project.title.set', title: '下周再用' }]) } }))
        .toMatchObject({ status: 'applied', revision: 2 })
    },
  })
  await h.seed('夜读.html', '保留')
  const result = await h.run({ tasks: [] }, true)
  expect(result.status, JSON.stringify(result.remainingGoal ?? result.failure)).toBe('completed')
  expect(h.parentRequests).toBe(1)
  expect(await h.text('夜读.html')).toBe('保留')
  expect(await h.text('夜读-2.html')).toBe('r1')
  expect(result.tools.find(t => t.call.name === 'document.export')?.result).toMatchObject({
    kind: 'read', data: { status: 'written', exportedRevision: 1, currentRevision: 2 } })
  expect(await h.host.internalAPI.read(id)).toMatchObject({ dirty: true, model: { project: { title: '下周再用' } } })
  const cold = await new DocumentHostService(path.join(h.directory, 'recipient')).open(path.join(h.workspaceRoot, '夜读-2.glx'))
  expect(JSON.stringify(cold.model)).not.toContain('下周再用')
}, 20_000)

it('asks before a workflow creates a GLX and leaves no file after denial', async () => {
  const create = '未批准.glx', approvals: string[] = []
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    inlineProgram: { create, html: '<main>未授权</main>', finish: true },
    askApproval: async event => {
      expect(event.data.toolName).toBe('file.write')
      expect(await h.exists(create)).toBe(false)
      approvals.push(event.itemId)
      return 'deny'
    },
  })
  const result = await h.run({ tasks: [] }, true)
  const write = result.tools.find(tool => tool.call.name === 'file.write')
  expect(write).toMatchObject({ origin: 'host', result: { kind: 'error', code: 'user-denied' } })
  expect(approvals).toEqual([write!.callId])
  expect(result.tools.some(tool => ['project.apply', 'file.save'].includes(tool.call.name))).toBe(false)
  expect(await h.exists(create)).toBe(false)
}, 20_000)

it('hands off a fresh inline GLX on its save receipt without a second model request', async () => {
  const h = await fixture(() => { throw new Error('Unexpected worker') }, {
    inlineProgram: {create:'乐园.glx',html:'<main><button>打开</button></main>',finish:true},
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
  })
  const result = await h.run({ tasks: [] }, true)
  expect(result.status, JSON.stringify(result.workflow?.nodes ?? result.failure)).toBe('completed')
  expect(result.tools.map(tool => [tool.call.name,tool.result?.kind === 'error' ? tool.result.message : 'ok'])).toEqual([
    ['workflow','ok'],['file.write','ok'],['project.apply','ok'],['file.save','ok']])
  expect(await h.exists('乐园.glx')).toBe(true)
  expect(h.parentRequests).toBe(1)
}, 20000)

it('assembles a continuous GLX program from sealed HTML, script and frozen artwork without publishing or reading a workspace HTML', async () => {
  const entry = 'scene.html', filename = '成品/晚班船.glx', id = workflowTaskIdentity('互动作品')
  const original = await sharp({ create: { width: 240, height: 120, channels: 4, background: '#375f9b' } }).png().toBuffer()
  const h = await fixture((request, brief, turn) => {
    assertNoToolFailure(request)
    if (turn !== 1) return {}
    expect(brief.outputs).toEqual([entry])
    const image = brief.sources.find(item => item.path.endsWith('harbor.png'))!
    const html = `<!doctype html><html><body><img src="${image.path}"><button><span>☾</span>月亮</button><output></output>
      <script type="module" src="./route.js"></script></body></html>`
    return { calls: [
      { name: 'file.write', input: { path: entry, mode: 'create', content: html } },
      { name: 'file.write', input: { path: 'route.js', mode: 'create',
        content: 'document.querySelector("button").onclick=()=>document.querySelector("output").textContent="已登船"' } },
    ] }
  })
  await fs.writeFile(path.join(h.workspaceRoot, 'harbor.png'), original)
  await h.seed(entry, '保留同名手稿')
  const result = await h.run({ materials: ['harbor.png'], tasks: [{ name: '互动作品', task: '用原图制作可继续编辑的互动作品',
    output: { path: entry, program: { create: filename, save: true } } }] }, true)
  expect(result.status, JSON.stringify(result.workflow?.nodes)).toBe('completed')
  const worker = result.workflow!.nodes[id]!
  expect(result.tools.filter(tool => tool.call.name === 'project.apply').map(tool => tool.call.input)).toMatchObject([
    { path: 'entry.html', intent: 'program.set', from: delegationArtifactSource(worker.jobId!, entry) },
  ])
  expect(result.tools.some(tool => publishesArtifact(tool) || ['artifact.save', 'course.createFromHtml'].includes(tool.call.name))).toBe(false)
  expect(result.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  const receipt = workflowContextData(result, new Map([[result.runId, result]]), false)
  expect(receipt?.results?.[id + ':program']?.output).toMatchObject({
    path: 'entry.html', commit: 'committed', rootCount: 1, containerCount: 0, replacedFactoryEmptyRoot: true,
  })
  expect(await h.text(entry)).toBe('保留同名手稿')
  expect(await h.exists('route.js')).toBe(false)
  expect(await fs.readFile(path.join(h.workspaceRoot, 'harbor.png'))).toEqual(original)
  const cold = await new DocumentHostService(path.join(h.directory, 'cold')).open(path.join(h.workspaceRoot, filename))
  if (cold.model.kind !== 'course-v10') throw new Error('Expected saved GLX')
  const { project, resources } = cold.model
  expect(componentSurfaces(project)).toEqual([])
  expect(project.rootIds).toEqual([project.entry!.rootInstanceId])
  const program = project.instances[project.entry!.rootInstanceId]!
  expect(program.data).toMatchObject({ html: expect.stringContaining('月亮') })
  expect(JSON.stringify(program.data)).toContain('已登船')
  expect(Object.values(resources.assets).some(bytes => Buffer.from(bytes).equals(original))).toBe(true)
}, 30_000)

it('preserves an existing GLX when creating a new program at the same path', async () => {
  const h = await fixture((_request, _brief, turn) => turn === 1 ? { calls: [
    { name: 'file.write', input: { path: 'scene.html', mode: 'create', content: '<main>新作品</main>' } },
  ] } : {})
  await h.seed('原件.glx', '原有文件')
  const ended = await h.run({ tasks: [{ name: '作品', task: '创建互动作品',
    output: { path: 'scene.html', program: { create: '原件.glx', save: true } } }] }, true)
  expect(ended.status).toBe('partial')
  expect(ended.tools.some(tool => ['project.apply', 'file.save', 'artifact.save'].includes(tool.call.name))).toBe(false)
  expect(await h.text('原件.glx')).toBe('原有文件')
  expect(await h.exists('scene.html')).toBe(false)
}, 25_000)

it.each([
  ['slides', 'created'], ['slides', 'assembled'], ['slides', 'replaced'],
  ['program', 'created'], ['program', 'legacy-created'], ['program', 'assembled'], ['program', 'replaced'],
  ['program', 'dirty'], ['program', 'changed-on-disk'], ['program', 'edited-after-assembly'],
] as const)('continues the original %s project after a workflow interruption (%s)', async (kind, stage) => {
  const h = await fixture((_request, _brief, turn) => kind === 'slides'
    ? { content: ['## 开场', '```html', '<h1>来自原稿</h1>', '```'].join('\n') }
    : turn === 1 ? { calls: [
      { name: 'file.write', input: { path: '原稿.html', mode: 'create', content: '<main>来自原稿</main>' } },
    ] } : {})
  const id = workflowTaskIdentity(kind), filename = '原课件.glx', file = path.join(h.workspaceRoot, filename)
  const createId = id + ':create-' + kind
  const legacyCall = { name: 'file.create', input: { kind: 'course-v10', path: '.', name: filename } }
  const assembled = stage === 'assembled' || stage === 'edited-after-assembly'
  const boundary = id + (assembled ? ':' : ':create-') + kind
  // Interrupt only after the real host has persisted the node receipt, before the next node starts.
  const run = LangGraphWorkflowHost.prototype.run
  vi.spyOn(LangGraphWorkflowHost.prototype, 'run').mockImplementationOnce(async function (this: LangGraphWorkflowHost, options) {
    if (stage === 'legacy-created') {
      // Execute the old plan from its first checkpoint. Its receipt and persisted topology must agree.
      const creation = options.workflow.definition.nodes.find(node => node.id === createId)
      if (creation?.kind !== 'tool') throw new Error('Missing original creation node')
      creation.call = structuredClone(legacyCall)
    }
    const stop = new AbortController()
    await run.call(this, { ...options, signal: AbortSignal.any([stop.signal, options.signal]), executeNode: async (node, signal) => {
      await options.executeNode(node, signal)
      if (node.id === boundary) stop.abort()
    } })
    throw new Error('Fixture interrupted at ' + boundary)
  })
  const first = await h.run({ tasks: [{ name: kind, task: '制作可编辑作品', output: kind === 'slides'
    ? { path: '原稿.md', slides: { create: filename, save: true } }
    : { path: '原稿.html', program: { create: filename, save: true } } }] }, true)
  expect(first.workflow?.nodes[boundary]?.status).toBe('succeeded')
  expect(first.workflow?.nodes[id + ':save-' + kind]?.status).toBe('pending')
  const original = first.tools.find(tool => tool.callId === first.workflow!.nodes[createId]!.callId)!
  expect(original).toMatchObject({ origin: 'host', call: stage === 'legacy-created' ? legacyCall : { name: 'file.write',
    input: { mode: 'create', kind: 'course-v10', content: '', path: '.', name: filename } } })
  if (original.result?.kind !== 'read') throw new Error('Missing creation receipt')
  const created = original.result.data as { documentId: string; target: string }
  const binding = first.documentBindings![created.documentId]!
  if (!assembled && stage !== 'dirty') {
    const current = h.host.registry.get(created.documentId).read()
    expect(await h.host.closeIdleDocument(created.documentId, current, false, () => false)).toBe(true)
  }
  const dirty = stage === 'dirty' || stage === 'edited-after-assembly'
  if (dirty || stage === 'changed-on-disk') {
    const editor = dirty ? h.host : new DocumentHostService(path.join(h.directory, 'external-editor'))
    const current = dirty ? await editor.internalAPI.read(created.documentId) : await editor.open(file)
    if (current.model.kind !== 'course-v10') throw new Error('Expected original GLX')
    expect(await editor.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      actor: 'human', operationId: 'edit-before-resume', mutation: { type: 'command',
        command: captureComponentOperation(current.model.project, [{ type: 'project.title.set', title: '人工改稿' }]) } }))
      .toMatchObject({ status: 'applied' })
    if (stage === 'changed-on-disk') await editor.internalAPI.save(current.documentId)
  }
  if (stage === 'replaced') {
    const { createBlankCourseProjectV10 } = await import('../../src/core/course/createCourseProjectV10')
    const { createCourseProjectV10Archive } = await import('../../src/core/drivers/codecs/courseProjectV10Archive')
    await fs.writeFile(file, createCourseProjectV10Archive({ project: createBlankCourseProjectV10('另一份课件'),
      resources: { assets: {}, components: {} } }))
  }
  const ended = await h.resume(first)
  expect(ended.tools.some(tool => publishesArtifact(tool) || ['delegate.agent', 'file.create', 'file.write', 'artifact.save'].includes(tool.call.name))).toBe(false)
  const cold = await new DocumentHostService(path.join(h.directory, 'verify')).open(file)
  if (cold.model.kind !== 'course-v10') throw new Error('Expected GLX')
  if (stage === 'replaced' || dirty || stage === 'changed-on-disk') {
    expect(ended.status).toBe('partial')
    expect(ended.tools.some(tool => ['project.apply', 'file.save'].includes(tool.call.name))).toBe(false)
    if (stage === 'replaced') expect(cold.model.project.id).not.toBe(binding.projectId)
    else {
      expect(cold.model.project.id).toBe(binding.projectId)
      if (dirty) {
        expect(cold.model.project.title).not.toBe('人工改稿')
        expect(await h.host.internalAPI.read(created.documentId)).toMatchObject({
          dirty: true, undoDepth: assembled ? 2 : 1, model: { project: { title: '人工改稿' } },
        })
      } else expect(cold.model.project.title).toBe('人工改稿')
    }
    expect(JSON.stringify(cold.model.project.instances)).not.toContain('来自原稿')
    return
  }
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(ended.tools.filter(tool => tool.call.name === 'project.apply')).toHaveLength(stage === 'assembled' ? 0 : 1)
  const saves = ended.tools.filter(tool => tool.call.name === 'file.save')
  expect(saves).toHaveLength(1)
  expect((saves[0]!.call.input as { target: string }).target).not.toBe(created.target)
  expect(cold.model.project.id).toBe(binding.projectId)
  expect(componentSurfaces(cold.model.project).map(page => page.title)).toEqual(kind === 'slides' ? ['开场'] : [])
  expect(JSON.stringify(cold.model.project.instances)).toContain('来自原稿')
}, 25_000)

it('does not automatically save a concurrent writer’s revision after GLX program assembly', async () => {
  const h = await fixture((_request, _brief, turn) => turn === 1 ? { calls: [
    { name: 'file.write', input: { path: 'index.html', mode: 'create', content: '<button>开始</button>' } },
  ] } : {})
  const run = LangGraphWorkflowHost.prototype.run
  let documentId = ''
  let editResult: unknown
  vi.spyOn(LangGraphWorkflowHost.prototype, 'run').mockImplementationOnce(async function (this: LangGraphWorkflowHost, options) {
    return run.call(this, { ...options, executeNode: async (node, signal) => {
      await options.executeNode(node, signal)
      if (!node.id.endsWith(':program')) return
      const current = h.host.registry.list().find(s => s.model.kind === 'course-v10' && s.dirty)!
      if (current.model.kind !== 'course-v10') throw new Error('Expected an assembled course')
      documentId = current.documentId
      editResult = await h.host.internalAPI.dispatch({ documentId, epoch: current.epoch, baseRevision: current.revision,
        actor: 'agent', operationId: 'after-assembly', mutation: { type: 'command',
          command: captureComponentOperation(current.model.project, [{ type: 'project.title.set', title: '人工未存' }]) } })
    } })
  })
  const ended = await h.run({ tasks: [{ name: '连续', task: '制作可编辑作品',
    output: { path: 'index.html', program: { create: '连续.glx', save: true } } }] }, true)
  expect(documentId).toBeTruthy()
  expect(editResult).toMatchObject({ status: 'applied' })
  expect(ended.status).toBe('partial')
  expect(ended.tools.some(tool => ['file.save', 'task.delivery'].includes(tool.call.name))).toBe(false)
  expect(await h.host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { project: { title: '人工未存' } } })
  const cold = await new DocumentHostService(path.join(h.directory, 'cold')).open(path.join(h.workspaceRoot, '连续.glx'))
  expect(JSON.stringify(cold.model)).not.toContain('人工未存')
}, 30_000)

it('protects the GLX program when the project changes during sealed source preparation', async () => {
  const h = await fixture((_request, _brief, turn) => turn === 1 ? { calls: [
    { name: 'file.write', input: { path: 'entry.html', mode: 'create', content: '<button>观察</button>' } },
  ] } : {})
  const read = DelegationJobService.prototype.readArtifact.bind(h.delegation)
  let documentId = ''
  let mutation: unknown
  h.readArtifact.mockImplementation(async (...args) => {
    const current = h.host.registry.list().find(s => s.model.kind === 'course-v10')
    if (!documentId && current?.model.kind === 'course-v10') {
      documentId = current.documentId
      mutation = await h.host.internalAPI.dispatch({ documentId, epoch: current.epoch, baseRevision: current.revision,
        actor: 'agent', operationId: 'concurrent-edit', mutation: { type: 'command',
          command: captureComponentOperation(current.model.project, [{ type: 'project.title.set', title: '并发修改' }]) } })
    }
    return read(...args)
  })
  const ended = await h.run({ tasks: [{ name: '观察', task: '制作可编辑作品',
    output: { path: 'entry.html', program: { create: '观察.glx', save: true } } }] }, true)
  expect(mutation).toMatchObject({ status: 'applied' })
  expect(ended.status).toBe('partial')
  expect(ended.tools.some(t => t.call.name === 'file.save' || t.call.name === 'task.delivery')).toBe(false)
  expect(await h.host.internalAPI.read(documentId)).toMatchObject({
    dirty: true, undoDepth: 1, model: { project: { title: '并发修改' } },
  })
}, 30_000)

it('uses only the delivered GLX program as a publication and binds later tasks to the save', () => {
  const task = (name: string, create: string) => ({ name, task: '制作', output: { path: 'index.html', program: { create, save: true as const } } })
  const first = task('甲', '成品/甲.glx'), other = task('乙', '乙.glx')
  const dependent = { name: '丙', task: '核实', after: ['甲'] }
  const id = workflowTaskIdentity('甲')
  const graph = compileWorkflowPlan({ tasks: [first, other, dependent] })
  for (const plan of [graph, compileWorkflowPlan({ tasks: [dependent] }, graph)]) {
    expect(plan.nodes.find(node => node.id === workflowTaskIdentity('丙'))?.needs).toEqual([id, id + ':save-program'])
  }
  expect(() => compileWorkflowPlan({ tasks: [first, task('乙', '成品/甲.GLX')] })).toThrow(/same output/)
  for (const output of [{ ...first.output, path: 'index.md' }, { ...first.output, format: 'json' as const },
    { ...first.output, slides: { create: '讲演.glx', save: true as const } }, { ...task('甲', '成品.html').output }])
    expect(() => compileWorkflowPlan({ tasks: [{ ...first, output }] })).toThrow()
})
