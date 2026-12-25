// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { workflowNeedsReview } from '../../src/main/workbench/execution/workflowExecution'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { WorkflowDefinition } from '../../src/shared/workbench/workflow'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import { compileStudioPlan, studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { libraryDraft } from '../../src/shared/workbench/workflowComposition'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { makeNode, researchPlan } from '../../src/renderer/workbench/studio/board'

const selection: ModelSelection = { model: 'isolated-native-fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const gate = () => { let release!: () => void; const promise = new Promise<void>(done => { release = done }); return { promise, release } }
function complete(request: ModelRequest, calls: ModelToolCall[] = [], content = '本子任务已完成'): ModelEvent {
  const toolCalls = calls.map((call, index) => ({ id: `${request.requestId}-call-${index}`, name: call.name,
    argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, finishReason: calls.length ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls,
    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, raw: { fixture: true } },
    assistant: { role: 'assistant', content, ...(calls.length ? { tool_calls: toolCalls.map(call => ({ id: call.id,
      type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}
const ref = (node: string, ...segments: string[]) => ({ $ref: { node, path: segments } })

it.each(['studio', 'chat', 'chat-steer', 'chat-fill', 'chat-omit'])('uses one tool-free generation per worker, returning control for steering or missing deliveries (%s)', async entry => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'studio-single-'))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const runs = new ExecutionRunStore(path.join(directory, 'runs'))
  const goal = '艺博会展台'
  const plan: StudioPlan = { name: goal, brief: goal, nodes: [
    { id: 'n1', label: '摘要', task: 'SUMMARIZE', needs: [], kind: 'worker', singlePass: true },
    { id: 'n2', label: '页面', task: 'MAKE_PAGE', needs: ['n1'], kind: 'html', singlePass: true },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  const byChat = entry !== 'studio', steer = entry === 'chat-steer'
  const mixed = entry === 'chat-fill' || entry === 'chat-omit'
  const missing = { goal: '独立入场须知', kind: 'html', targetFile: 'notice.html' }
  const adjustment = '保持原方案继续，不需要增加其他作品。'
  let needsReview = false
  const enabled = vi.fn(async (_space: string) => Array.from({ length: 500 }, (_, i) => ({
    ...libraryDraft(i === 410 ? plan : { name: 'DECOY_' + i, brief: '',
      nodes: [{ id: 'n0', label: 'OTHER_' + i, kind: 'html', needs: [], task: 'UNRELATED_' + i }] }),
    id: 'def_' + i, enabled: true, revision: 1, updatedAt: 1,
  })))
  const html = '<!doctype html><html><body><button>PAYLOAD_RESULT</button></body></html>'
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    if (byChat && requests.length === 1) {
      yield complete(request, [{ name: 'workflow', input: { goals: [{ goal, kind: 'html' }, ...(mixed ? [missing] : [])] } }], '')
      return
    }
    if (mixed && request.tools?.length) {
      if (entry === 'chat-fill' && requests.length === 4) yield complete(request, [
        { name: 'file.write', input: { mode: 'create', path: missing.targetFile, content: '<p>NOTICE</p>' } },
      ], '')
      else yield complete(request, [], '全部交付。')
      return
    }
    if (steer && requests.length === 3) {
      yield complete(request, [{ name: 'workflow', input: { action: 'resume' } }], '')
      return
    }
    if (steer && request.tools?.length) { yield complete(request, [], '已按原方案交付。'); return }
    yield complete(request, [], requests.length === (byChat ? 2 : 1) ? 'PAYLOAD_RESULT' : '```html\n' + html + '\n```')
  } }
  let engine!: ExecutionEngine
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  host.tools.configureHostServices({ jobs, artifacts: {
    lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
    portableHtml: group => preparePortableHtml(group),
    preflight: ({ grant, destination, prepareParent }) => host.artifactDeliveries.preflight({
      workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission, destination, prepareParent }),
    save: ({ grant, operationId, source, bytes, assertActive, prepareParent }) => host.artifactDeliveries.deliver({
      runId: grant.runId, operationId, workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission,
      destination: source.destination, ...artifactDeliverySource(source), bytes, assertActive, prepareParent }),
  }, delegation: {
    availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => true,
    startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
    async readArtifact(...args) {
      const result = await delegation.readArtifact(...args)
      // The first worker has sealed its report but the graph has not dispatched the HTML worker yet.
      if (steer && !needsReview && args[2] === 'report.md')
        needsReview = workflowNeedsReview(await engine.steer(args[0], 'keep-plan', adjustment))
      return result
    }, cancel: (...args) => delegation.cancel(...args),
    cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: runId => delegation.cancelRun(runId),
  } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: new AgentFileService(host), provider, runs,
    workflowLibrary: { hasEnabled: async space => space === 'local', enabled },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  try {
    const instruction = byChat ? '请帮我制作一份' + goal + (mixed ? '，另做一份独立入场须知 notice.html。' : '') : studioInstruction(plan)
    const started = await engine.start({ conversationId: 'studio', taskId: 'single', instruction,
      documents: [], workspaceRoot, workspaceId: 'local', selection, permission: 'workspace',
      ...(byChat ? { selectionSource: { role: 'conversation' as const, reason: 'fixture' },
        inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } }
        : { orchestration: 'workflow' as const, workflow: compileStudioPlan(plan),
          context: [{ role: 'assistant' as const, content: 'PRIVATE_HISTORY' }] }) })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify({ failure: ended.failure, tools: ended.tools.map(t => t.result) }))
      .toBe(entry === 'chat-omit' ? 'partial' : 'completed')
    expect(enabled).toHaveBeenCalledTimes(byChat ? 2 : 0)
    if (byChat) {
      expect(enabled).toHaveBeenCalledWith('local')
      expect(requests[0].tools?.filter(t => t.name === 'workflow')).toHaveLength(1)
      expect(JSON.stringify(requests[0].messages)).toContain('按需求选择直接制作或复用')
      expect(JSON.stringify(requests[0])).not.toMatch(/SUMMARIZE|MAKE_PAGE/)
    }
    expect(JSON.stringify(requests)).not.toMatch(/DECOY_|UNRELATED_|OTHER_|def_410/)
    if (mixed) {
      expect(ended.tools[0].result).toMatchObject({ kind: 'read', data: { gaps: [{ index: 1, ...missing }] } })
      expect(requests[3].tools?.some(t => t.name === 'file.write')).toBe(true)
      expect(JSON.stringify(requests[3].messages)).toContain('PAYLOAD_RESULT')
      if (entry === 'chat-fill') {
        expect(await fs.readFile(path.join(workspaceRoot, missing.targetFile), 'utf8')).toContain('NOTICE')
        expect(ended.remainingGoal ?? []).toEqual([])
      } else {
        expect(ended.remainingGoal?.join(' ')).toContain(missing.targetFile)
        expect(await fs.readdir(workspaceRoot)).not.toContain(missing.targetFile)
        const resumed = structuredClone(ended)
        resumed.steering = [{ submissionId: 'keep-plan', acceptedAt: 1, text: adjustment, messageIndex: 1 }]
        resumed.workflow!.reviewedInput = { runId: resumed.runId, steeringCount: 1 }
        const remaining = () => executionCompletionIssues(resumed).filter(item => item.code === 'workflow-file-pending')
        expect(remaining()).toHaveLength(1)
        resumed.tools.push({ ...ended.tools[0], callId: 'save-patch', call: { name: 'file.patch', input: {} },
          result: { kind: 'read', data: { saved: true, status: 'written', path: path.join(workspaceRoot, missing.targetFile) } } })
        expect(remaining()).toHaveLength(0)
      }
    } else if (steer) {
      expect(needsReview).toBe(true)
      expect(JSON.stringify(requests[2].messages)).toContain(adjustment)
      const controls = requests[2].tools?.filter(t => t.name === 'workflow')
      expect(controls).toHaveLength(1)
      expect(JSON.stringify(controls![0].inputSchema)).toContain('"resume"')
      expect(JSON.stringify(controls![0].inputSchema)).toContain('"revise"')
      expect(requests[2].tools?.some(t => t.name === 'html.create')).toBe(false)
      expect(ended.workflow?.reviewedInput).toEqual({ runId: started.runId, steeringCount: 1 })
      expect(workflowNeedsReview(ended)).toBe(false)
      expect(ended.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['workflow', 'workflow'])
    } else {
      expect(ended.requests).toHaveLength(byChat ? 1 : 0)
      expect(requests).toHaveLength(byChat ? 3 : 2)
    }
    const workers = ended.workflow!.definition.nodes.filter(n => n.kind === 'worker')
    expect(workers).toHaveLength(2)
    for (const node of workers) {
      const child = (await runs.read(ended.workflow!.nodes[node.id].childRunId!))!
      expect(child.requests).toHaveLength(1)
      expect(child.tools).toHaveLength(0)
      const request = requests.find(r => r.requestId === child.requests[0].requestId)!
      expect(request.tools ?? []).toHaveLength(0)
      const payload = JSON.stringify(request.messages)
      expect(payload).toContain(goal)
      expect(payload).toContain(node.task)
      expect(payload).not.toMatch(/PRIVATE_HISTORY|task-requirements|delegate\.agent/)
      if (node.task === 'SUMMARIZE') expect(payload).not.toContain('MAKE_PAGE')
      else { expect(payload).toContain('PAYLOAD_RESULT'); expect(payload).not.toContain('SUMMARIZE') }
    }
    const [file] = (await fs.readdir(workspaceRoot)).filter(file => file !== missing.targetFile)
    expect(file).toMatch(/\.html$/)
    const saved = await fs.readFile(path.join(workspaceRoot, file), 'utf8')
    expect(saved).toContain('<button>PAYLOAD_RESULT</button>')
    expect(saved).not.toContain('```')
  } finally {
    await engine.shutdown()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
}, 25000)

it.each(['inline', 'paged', 'failed'])('passes only search evidence through the Studio research join (%s)', async mode => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'studio-research-'))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const runs = new ExecutionRunStore(path.join(directory, 'runs'))
  const { plan } = researchPlan(['TOPIC_A', 'TOPIC_B'], 'SHARED_BRIEF')
  const join = plan.nodes.at(-1)!
  if (mode === 'inline') plan.nodes.push(makeNode('worker', 'Follow-up', [join.id]))
  const provider: ModelProvider = { async *stream(request) { yield complete(request, [], 'RESEARCH_REPORT') } }
  let engine!: ExecutionEngine
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  const snippet = mode === 'paged' ? '证据'.repeat(4000) : '短摘要'
  host.tools.configureHostServices({ jobs,
    web: { search: async ({ query }) => mode === 'failed' && query === 'TOPIC_B' ? { status: 'failed', reason: 'search failed' }
      : { status: 'results', query, searchedAt: '2026-01-01', provider: 'fixture', summary: '检索摘要',
          results: [{ title: query, url: 'https://fixture.invalid/' + query, snippet, publishedAt: '2025-11-01', extra: 'PRIVATE_HIT' }],
          citations: [{ title: query, url: 'https://fixture.invalid/' + query, extra: 'PRIVATE_CITATION' }],
          execution: { connectionId: 'PRIVATE_CONNECTION' }, nextCursor: 'PRIVATE_CURSOR', providerRequestId: 'PRIVATE_REQUEST',
          attempts: [{ connectionId: 'PRIVATE_ATTEMPT' }], charge: { amount: 4, currency: 'USD' } },
      open: async () => { throw new Error('Only searches are expected') } },
    delegation: { availability: () => ({ ready: false, reason: 'External models are not used by this fixture' }),
      nativeAvailable: () => delegation.nativeAvailable(), startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), resumeNative: input => delegation.resumeNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), message: (...args) => delegation.message(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: new AgentFileService(host), provider, runs,
    events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  try {
    const started = await engine.start({ conversationId: 'studio', taskId: 'research', instruction: studioInstruction(plan),
      documents: [], workspaceRoot, selection, permission: 'workspace', orchestration: 'workflow', workflow: compileStudioPlan(plan),
      context: [{ role: 'assistant', content: 'PRIVATE_HISTORY' }] })
    const ended = await engine.wait(started.runId)
    const searches = ended.tools.filter(tool => tool.call.name === 'web.search')
    expect(searches).toHaveLength(2)
    expect(JSON.stringify(searches)).toContain('PRIVATE_CONNECTION')
    if (mode === 'failed') {
      expect(ended.status).toBe('partial')
      expect(ended.workflow?.nodes[join.id].status).toBe('pending')
      expect(ended.tools.some(tool => tool.call.name === 'delegate.agent')).toBe(false)
      return
    }
    expect(ended.status).toBe('completed')
    const child = (await runs.read(ended.workflow!.nodes[join.id].childRunId!))!
    const frozen = await fs.readFile(path.join(child.input.workspaceRoot!, '__task_requirements.json'), 'utf8')
    expect(JSON.stringify(child.messages) + frozen).not.toContain('PRIVATE_')
    const inputs = JSON.parse(frozen).advisory.workflow.current.inputs.dependencies
    for (const id of join.needs) {
      const query = plan.nodes.find(node => node.id === id)!.task, url = 'https://fixture.invalid/' + query
      expect(inputs[id].output.data).toEqual({ status: 'results', query, searchedAt: '2026-01-01', summary: '检索摘要',
        results: [{ title: query, url, snippet, publishedAt: '2025-11-01' }], citations: [{ title: query, url }] })
      if (mode === 'inline') expect(child.input.instruction).toContain(url)
    }
    if (mode === 'paged') {
      expect(child.input.instruction).toContain('"tool":"file.read","input":{"path":"__task_requirements.json"}')
      expect(child.input.instruction).not.toContain(snippet)
    } else {
      const downstream = (await runs.read(ended.workflow!.nodes[plan.nodes.at(-1)!.id].childRunId!))!
      expect(downstream.input.instruction).toContain('report.md')
      expect(downstream.input.instruction).toContain('RESEARCH_REPORT')
      expect(downstream.input.instruction).not.toContain('fixture.invalid')
    }
  } finally {
    await engine.shutdown()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
}, 25000)

it('runs independent native workers through LangGraph, checks fast output before slow finishes, and freezes sealed files into the join', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'isolated-workflow-native-'))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const slowEntered = gate(), releaseSlow = gate(), timeline: string[] = [], providerErrors: unknown[] = []
  const requests = new Map<string, ModelRequest[]>(), joinSources: Array<{ source: string; path: string; version: string }> = []
  let engine!: ExecutionEngine, parentId = '', fastChecked = false, parentRequests = 0
  const provider: ModelProvider = { async *stream(request, options) {
    try {
      const marker = '共享约定、目标、来源版本和成果如下：\n'
      const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
      if (!message) { parentRequests++; yield complete(request, [], '已核对全部分支及汇合结果'); return }
      const text = String(message.content), brief = JSON.parse(text.slice(text.indexOf(marker) + marker.length))
      const history = requests.get(brief.goal) ?? []; history.push(structuredClone(request)); requests.set(brief.goal, history)
      expect(JSON.stringify(request.messages)).not.toContain('PARENT_INSTRUCTION_SENTINEL')
      expect(JSON.stringify(request.messages)).not.toContain('PARENT_HISTORY_SENTINEL')
      expect(JSON.stringify(request.messages)).not.toContain('PARENT_SKILL_SENTINEL')
      expect(brief.sources.some((source: { source: string }) => source.source.startsWith('task-target:'))).toBe(false)
      if (brief.goal === 'FAST_WORKER' || brief.goal === 'SLOW_WORKER') {
        const fast = brief.goal === 'FAST_WORKER', name = fast ? 'fast.txt' : 'slow.txt'
        expect(brief.capabilityProfile).toBe(fast ? 'general' : 'office')
        expect(brief.skills).toEqual([fast ? 'worker-fast' : 'worker-slow'])
        expect(brief.requirements[0].advisory.workflow.current.inputs.provided).toEqual({ marker: fast ? 'FAST_INPUT' : 'SLOW_INPUT' })
        if (history.length === 1) {
          timeline.push(fast ? 'fast-start' : 'slow-start')
          if (!fast) {
            slowEntered.release(); options?.signal?.addEventListener('abort', releaseSlow.release, { once: true })
            await releaseSlow.promise; options?.signal?.throwIfAborted()
          }
          yield complete(request, [{ name: 'file.write', input: { path: name, mode: 'create', content: fast ? 'FAST_BODY' : 'SLOW_BODY' } }])
        } else {
          expect(history).toHaveLength(2); timeline.push(fast ? 'fast-finish' : 'slow-finish')
          yield complete(request)
        }
        return
      }
      expect(brief.goal).toBe('JOIN_WORKER')
      expect(brief.capabilityProfile).toBe('general'); expect(brief.skills).toEqual(['worker-join'])
      const sources = brief.sources.filter((source: { source: string }) => source.source.startsWith('delegate-'))
      expect(sources).toHaveLength(2)
      if (history.length === 1) {
        timeline.push('join-start'); joinSources.push(...sources)
        expect(sources.every((source: { path: string; version?: string }) => source.path.startsWith('jobs/delegate-') && !!source.version)).toBe(true)
        yield complete(request, sources.map((source: { path: string }) => ({ name: 'file.read', input: { path: source.path } })))
      } else {
        expect(history).toHaveLength(2)
        const receipts = request.messages.filter(value => value.role === 'tool').map(value => JSON.parse(String(value.content)))
        expect(receipts.map(value => value.data?.text).filter(Boolean).sort()).toEqual(['FAST_BODY', 'SLOW_BODY'])
        yield complete(request, [], 'JOIN_DONE: FAST_BODY + SLOW_BODY')
      }
    } catch (error) { providerErrors.push(error); throw error }
  } }
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  host.tools.configureHostServices({ jobs,
    skills: { catalog: async (_runId, selected) => (selected?.skills ?? []).map(name => ({ name, description: `Fixture skill ${name}` })),
      read: async input => ({ status: 'read', skill: input.skill, path: input.path, version: 'fixture', content: 'Fixture skill instructions', truncated: false }) },
    delegation: { availability: () => ({ ready: false, reason: 'External models are not used by this fixture' }),
      nativeAvailable: () => delegation.nativeAvailable(), startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), resumeNative: input => delegation.resumeNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), message: (...args) => delegation.message(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files, provider, runs, events,
    collaborationPeers: runId => delegation.collaborationPeers(runId) })
  const readArtifact = delegation.readArtifact.bind(delegation)
  vi.spyOn(delegation, 'readArtifact').mockImplementation(async (...args) => {
    if (args[2] === 'fast.txt' && !fastChecked) {
      fastChecked = true; await slowEntered.promise
      expect((await engine.read(parentId))?.workflow?.nodes.slow.status).toBe('running')
      expect(timeline).not.toContain('slow-finish')
      timeline.push('fast-check'); releaseSlow.release()
    }
    return readArtifact(...args)
  })
  const definition: WorkflowDefinition = { schemaVersion: 2, name: 'independent native pipeline', nodes: [
    { id: 'fast', kind: 'worker', task: 'FAST_WORKER', capabilityProfile: 'general', skills: ['worker-fast'],
      shared: 'EXPLICIT_SHARED_RULE', inputs: { marker: 'FAST_INPUT' }, delegation: { outputs: ['fast.txt'] } },
    { id: 'fastCheck', kind: 'tool', needs: ['fast'], call: { name: 'file.read', input: { source: 'artifact', sourceId: { $artifact: { node: 'fast', name: 'fast.txt' } } } } },
    { id: 'slow', kind: 'worker', task: 'SLOW_WORKER', capabilityProfile: 'office', skills: ['worker-slow'],
      inputs: { marker: 'SLOW_INPUT' }, delegation: { outputs: ['slow.txt'] } },
    { id: 'slowCheck', kind: 'tool', needs: ['slow'], call: { name: 'file.read', input: { source: 'artifact', sourceId: { $artifact: { node: 'slow', name: 'slow.txt' } } } } },
    { id: 'join', kind: 'worker', task: 'JOIN_WORKER', needs: ['fastCheck', 'slowCheck'], capabilityProfile: 'general', skills: ['worker-join'],
      inputs: { fast: ref('fastCheck', 'data', 'source'), slow: ref('slowCheck', 'data', 'source') } },
  ] }
  const timeout = setTimeout(() => { slowEntered.release(); releaseSlow.release(); void engine.shutdown() }, 18_000)
  try {
    const started = await engine.start({ conversationId: 'parent-conversation', taskId: 'parent-task', instruction: 'PARENT_INSTRUCTION_SENTINEL',
      selection, documents: [], permission: 'workspace', workspaceRoot, nativeConcurrencyLimit: 2, capabilityProfile: 'general',
      skills: ['PARENT_SKILL_SENTINEL'], context: [{ role: 'assistant', content: 'PARENT_HISTORY_SENTINEL' }], orchestration: 'workflow', workflow: definition },
    undefined, async record => { parentId = record.runId })
    const ended = await engine.wait(started.runId)
    if (providerErrors.length) throw providerErrors[0]
    expect(ended.status, JSON.stringify({ failure: ended.failure, workflow: ended.workflow })).toBe('completed')
    expect(ended.workflow?.status).toBe('completed')
    expect(Object.values(ended.workflow!.nodes).every(node => node.status === 'succeeded')).toBe(true)
    expect(timeline.indexOf('fast-check')).toBeLessThan(timeline.indexOf('slow-finish'))
    expect(timeline.indexOf('join-start')).toBeGreaterThan(timeline.indexOf('slow-finish'))
    expect(parentRequests).toBe(1)
    expect(requests.size).toBe(3)
    const childIds = ['fast', 'slow', 'join'].map(id => ended.workflow!.nodes[id].childRunId!)
    expect(new Set(childIds).size).toBe(3)
    expect(childIds).not.toContain(ended.runId)
    const children = await Promise.all(childIds.map(id => runs.read(id)))
    expect(children.every(child => child?.delegatedBy?.runId === ended.runId && child.status === 'completed')).toBe(true)
    expect(new Set(children.map(child => child?.input.conversationId)).size).toBe(3)
    const join = children.find(child => child?.input.instruction.includes('JOIN_WORKER'))!
    for (const source of joinSources)
      expect(await fs.readFile(path.join(join!.input.workspaceRoot!, source.path), 'utf8')).toBe(source.path.endsWith('fast.txt') ? 'FAST_BODY' : 'SLOW_BODY')
    expect((await new ExecutionRunStore(path.join(directory, 'runs')).read(ended.runId))?.workflow).toEqual(ended.workflow)
    expect(ended.tools.filter(tool => tool.call.name === 'delegate.agent')).toHaveLength(3)
    expect(ended.requests).toHaveLength(1)
  } finally {
    clearTimeout(timeout); slowEntered.release(); releaseSlow.release()
    await engine.shutdown(); vi.restoreAllMocks()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
}, 25_000)

it('cancels an admitted native child on real user steering and keeps the parent available for the new task', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'isolated-workflow-native-steer-'))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const childEntered = gate(), releaseChild = gate(), providerErrors: unknown[] = []
  let engine!: ExecutionEngine, parentId = '', childId = '', childJob = '', childRoot = '', parentTurns = 0
  const provider: ModelProvider = { async *stream(request, options) {
    try {
      const marker = '共享约定、目标、来源版本和成果如下：\n'
      const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
      if (message) {
        const text = String(message.content), brief = JSON.parse(text.slice(text.indexOf(marker) + marker.length))
        expect(brief.goal).toBe('OBSOLETE_WORKER')
        childJob = brief.replyToParentJob
        childId = (await delegation.status(parentId, childJob)).childRunId!
        childRoot = (await engine.read(childId))!.input.workspaceRoot!
        childEntered.release()
        options?.signal?.addEventListener('abort', releaseChild.release, { once: true })
        await releaseChild.promise
        // A late provider final is deliberately returned after cancellation. The
        // existing Engine must not dispatch this tool using withdrawn child rights.
        yield complete(request, [{ name: 'file.write', input: { path: 'late-child.txt', mode: 'create', content: 'obsolete' } }])
        return
      }
      expect(JSON.stringify(request.messages)).toContain('NEW_REQUIREMENT')
      if (++parentTurns === 1) yield complete(request, [{ name: 'file.write', input: { path: 'new-task.txt', mode: 'create', content: 'NEW_REQUIREMENT_DONE' } }])
      else { expect(parentTurns).toBe(2); yield complete(request, [], '新任务已完成；旧分支已取消') }
    } catch (error) { providerErrors.push(error); throw error }
  } }
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  host.tools.configureHostServices({ jobs,
    delegation: { availability: () => ({ ready: false, reason: 'No external models' }),
      nativeAvailable: () => delegation.nativeAvailable(), startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), readArtifact: (...args) => delegation.readArtifact(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files, provider, runs, events })
  const cancellation = vi.spyOn(delegation, 'cancelPending')
  const definition: WorkflowDefinition = { schemaVersion: 2, name: 'obsolete branch', nodes: [
    { id: 'old', kind: 'worker', task: 'OBSOLETE_WORKER', capabilityProfile: 'general', delegation: { outputs: ['late-child.txt'] } },
    { id: 'oldCheck', kind: 'tool', needs: ['old'], call: { name: 'file.write', input: { path: 'obsolete-check.txt', mode: 'create', content: 'must not run' } } },
  ] }
  const timeout = setTimeout(() => { childEntered.release(); releaseChild.release(); void engine.shutdown() }, 18_000)
  try {
    const opened = await engine.start({ conversationId: 'parent', taskId: 'task', instruction: 'original parent task', selection,
      documents: [], workspaceRoot, permission: 'workspace', capabilityProfile: 'general', orchestration: 'workflow', workflow: definition },
    undefined, async record => { parentId = record.runId })
    await childEntered.promise
    await engine.steer(opened.runId, 'user-replaces-old-worker', 'NEW_REQUIREMENT：取消旧子任务和旧检查，只新建 new-task.txt。')
    const ended = await engine.wait(opened.runId)
    if (providerErrors.length) throw providerErrors[0]
    expect(cancellation).toHaveBeenCalledWith(parentId, childJob)
    expect(await delegation.status(parentId, childJob)).toMatchObject({ status: 'cancelled', stopped: true, childRunId: childId })
    const child = await runs.read(childId)
    expect(child?.status).toBe('stopped')
    expect(child?.delegatedBy).toEqual({ runId: parentId, jobId: childJob })
    expect(await fs.stat(path.join(childRoot, 'late-child.txt')).then(() => true, () => false)).toBe(false)
    expect(await fs.stat(path.join(workspaceRoot, 'obsolete-check.txt')).then(() => true, () => false)).toBe(false)
    const newTask = await fs.readFile(path.join(workspaceRoot, 'new-task.txt'), 'utf8').catch(() => '<missing>')
    expect(newTask, JSON.stringify({ status: ended.status, parentTurns, failure: ended.failure, workflow: ended.workflow,
      tools: ended.tools.map(tool => ({ call: tool.call, state: tool.state, result: tool.result, notInvokedReason: tool.notInvokedReason })) }))
      .toBe('NEW_REQUIREMENT_DONE')
    expect(ended.status).not.toBe('stopped')
    expect(ended.workflow?.nodes.oldCheck.status).toBe('pending')
    expect(ended.tools.some(tool => tool.callId.includes(':workflow:oldCheck:'))).toBe(false)
    expect(ended.tools.some(tool => tool.call.name === 'file.write' && (tool.call.input as { path?: string }).path === 'new-task.txt' && tool.state === 'returned')).toBe(true)
  } finally {
    clearTimeout(timeout); childEntered.release(); releaseChild.release()
    await engine.shutdown(); vi.restoreAllMocks()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
}, 25_000)
