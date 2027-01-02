import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { documentDigest } from '../../../../core/documents/documentDigest'
import { artifactGroupInput } from '../../../../core/tools/artifactGroup'
import { hasModuleEntry } from '../../htmlImport/packagedModules'
import { savedFilePath } from '../../../../core/tools/modelToolResult'
import { computeRunSchema } from '../../../../core/tools/ordinaryJobs'
import { sameWorkspacePath } from '../../../../shared/workspaceIdentity'
import { workflowArtifactSource, workflowDependencySources } from '../workflowArtifacts'
import { planSourceEdit, applySourceEdits } from '../../../../core/tools/sourceEdit'
import { compileWorkflowPlan, plannedWorkflowProduct, validateWorkflowProduct, workflowPlanSchema,
  workflowTextProduct } from '../../../../core/tools/WorkflowIntent'
import { pageSource } from '../../../../shared/html/htmlReplyCandidates'
import { recordedPermissionMode } from '../../../../shared/workbench/executionPermission'
import type { WorkflowDefinition, WorkflowNode } from '../../../../shared/workbench/workflow'
import type { ExecutionRunRecord } from '../../../../shared/workbench/execution'
import type { ToolResult } from '../../../../shared/workbench/tools'
import { LangGraphWorkflowHost } from '../LangGraphWorkflowHost'
import { createWorkflow, resolveWorkflowInput } from '../workflowGraph'
import { isolatedDependencyOutput, isolatedWorkflowHandoff, settleWorkflowTool, workflowOutputValue, workflowToolRecord, workflowUnfinished } from '../workflowExecution'
import { libraryInputSchema, libraryTool, resolveLibraryWorkflow, resolvePinnedStudioPlan, studioDeliveryReport,
  type Discovery } from '../studioExecution'
import { prepareWorkflowMaterials, selectedWorkflowItems } from '../workspaceWorkflowMaterials'
import { resolveJobArtifactSource } from '../../../../core/tools/HostArtifactTools'
import { errorMessage, isObject } from '../executors/types'
import { projectPath } from './HostDeliveryCoordinator'
import { HostNodeTools, result, tool } from './HostNodeTools'
import { candidatePatch, nodeSchemas } from './nodeSchemas'
import type { ThinExecutionGraph } from './ThinExecutionGraph'
import type { ThinExecutionEngineOptions } from './ThinExecutionEngine'
import type { TurnJournal } from './TurnJournal'
import type { Produce, SourceCommit, ThinHost, ThinRun } from './types'

async function definitionFor(options: ThinExecutionEngineOptions, graph: ThinExecutionGraph,
  log: TurnJournal, turn: ThinRun, signal: AbortSignal) {
  const { input, runId } = log.record
  if (input.workflow) return input.workflow
  const { workflowLibrary: library } = options
  const { workspaceId, workspaceRoot, fileContext } = input
  const materialLookup = async (items: Awaited<ReturnType<NonNullable<typeof library>['enabled']>>) => {
    if (!workspaceId || !workspaceRoot) return
    return prepareWorkflowMaterials(options.documents.agentFiles, { items, runId, signal, workspaceId,
      workspaceRoot, fileContext, permission: recordedPermissionMode(input.permission) })
  }
  if (input.pendingStudioPlan) {
    if (!library || !workspaceId) throw new Error('无法绑定当前工作区的流程库')
    const plan = input.pendingStudioPlan
    const items = (await library.list(workspaceId, true)).filter(item => plan.nodes.some(n =>
      n.origin?.id === item.id && n.origin.revision === item.revision))
    return resolvePinnedStudioPlan(plan, items, await materialLookup(items)).definition
  }

  // Legacy queued commands may predate frozen plans. Never plan a bare command.
  if (!input.instruction.trim()) throw new Error('请先从流程库选择工作流')
  let definition: WorkflowDefinition | undefined, discovery: Discovery | undefined
  const accept = (value: WorkflowDefinition) => {
    definition ??= value
    return { ...result('已接收工作流'), terminate: true }
  }
  const tools = [tool('plan', '按任务和依赖提交工作流，output.path 指定需要保存的文件。', workflowPlanSchema,
    request => accept(compileWorkflowPlan(request)))]
  if (library && workspaceId) tools.push(tool(libraryTool.name, libraryTool.description, libraryInputSchema,
    async ({ choices, ...request }) => {
      const items = selectedWorkflowItems(await library.enabled(workspaceId), request.goals, choices, discovery?.matched)
      const resolution = await resolveLibraryWorkflow(library, workspaceId, request, input.instruction,
        await materialLookup(items), choices && discovery ? { previous: discovery, choices } : undefined)
      if (resolution.status === 'ready') return accept(resolution.definition)
      discovery = resolution
      return result(resolution)
    }))
  await log.enter('main_session')
  const reply = await graph.worker(runId + ':plan', turn.userParts ? turn.context ?? '' : turn.instruction,
    '为用户显式要求的工作流选择已启用的流程或调用 plan。宿主按图执行。', tools, signal, turn, 'main_session')
  if (!definition) throw new Error(reply || '未收到可执行的工作流')
  return definition
}

type Worker = Extract<WorkflowNode, { kind: 'worker' }>
type Candidate = { name: string; text: string }

async function deliverHtml(host: ThinHost, runId: string, operationId: string, destination: string,
  entry: string, text: string, candidates: Candidate[], signal: AbortSignal): Promise<ToolResult> {
  const group = artifactGroupInput(entry, candidates.map(c => ({ name: c.name, bytes: Buffer.from(c.text) })))
  const assets = Object.fromEntries([...group.siblingFiles].filter(([path]) => path !== '' && !path.startsWith('../')))
  const { documentId, epoch, revision } = await host.documents.createSourceDraft('html', text, { assets, components: {} },
    runId, randomUUID(), () => signal.throwIfAborted())
  const request = { runId, documentId, epoch, revision, expectedRevision: revision, destination, format: 'html-offline' as const }
  const fact = await host.delivery.export({ ...request, operationId, requestDigest: documentDigest(request) })
  if (fact.status !== 'written') {
    await host.onCommit?.({ documentId, path: destination, revision, untitled: true })
    return { kind: 'error', code: fact.failureCode ?? fact.status,
      message: `${entry} 未交付，已保留可编辑草稿。${fact.reason ?? fact.status}`, data: fact }
  }
  await host.documents.operate({ type: 'close', documentId, discardDirty: true, expected: { epoch, revision } })
  return { kind: 'read', data: { ...fact, sourceKind: 'workflow', sourceId: documentId } }
}

function workerAttachments(host: ThinHost, node: WorkflowNode) {
  const sources = node.kind === 'worker' && isObject(node.delegation) && node.delegation.sources
  return host.attachments?.forSources(Array.isArray(sources) ? sources : [])
}

// Office candidates are sealed artifacts. Never write a worker's prose into
// an Office file or infer completion from a successful job submission.
async function officeCandidate(node: Worker, file: string, brief: unknown, graph: ThinExecutionGraph,
  host: ThinHost, runId: string, signal: AbortSignal, turn?: ThinRun, scope?: ThinHost['attachments']) {
  let candidate: ToolResult | undefined
  const jobs = new Set<string>()
  const execute = async (name: string, input: object) => {
    signal.throwIfAborted()
    const receipt = await host.documents.tools.execute(runId, randomUUID(), { name, input })
    if (receipt.kind !== 'read' || !isObject(receipt.data))
      throw new Error(receipt.kind === 'error' ? receipt.message : '未取得作业回执')
    const data = receipt.data
    if (name === 'compute.run' && typeof data.job === 'string') jobs.add(data.job)
    if (data.status === 'ready') {
      workflowArtifactSource(receipt, file)
      candidate = receipt
    }
    return { ...result(data), details: { receipt } }
  }
  const tools = [
    tool('compute.run', '用 Python 生成本节点声明的 Office 文件。宿主绑定 outputNames。', computeRunSchema,
      input => execute('compute.run', { ...input, outputNames: [file] })),
    tool('file.read', '等待本节点的作业返回封存成果。', z.strictObject({ job: z.string() }), ({ job }) => {
      if (!jobs.has(job)) throw new Error('请选择当前节点的作业')
      return execute('file.read', { source: 'jobs', job, waitMs: 30000 })
    }),
  ]
  await graph.worker(runId + ':' + node.id, JSON.stringify({ brief, file }),
    '调用 compute.run 生成指定文件。作业仍在执行时用 file.read 等待同一作业，取得成果后简答。', tools, signal, turn, 'worker', scope)
  if (!candidate) throw new Error('未产出指定文件 ' + file)
  return candidate
}

// A worker edits its own candidate. Only the declared save node can publish it.
async function produce(node: Worker, brief: unknown, graph: ThinExecutionGraph, host: ThinHost,
  runId: string, signal: AbortSignal, turn: ThinRun) {
  const delegation = isObject(node.delegation) ? node.delegation : undefined
  const outputs = Array.isArray(delegation?.outputs) ? delegation.outputs.map(String) : []
  const file = node.product?.file ?? outputs[0]
  const direct = node.singlePass || !!workflowTextProduct(node)
  const scoped = Array.isArray(delegation?.sources)
  const attachments = workerAttachments(host, node)
  const scope = scoped ? attachments : undefined
  const input = !node.materialHandoff && (scoped ? scope : direct) ? turn : undefined
  if (file && /\.(docx|xlsx|pptx)$/i.test(file))
    return officeCandidate(node, file, brief, graph, host, runId, signal, input, scope)
  const tools: HostNodeTools['tools'] = []
  const drafts = new Map<string, string>()
  if (!direct && (file || Array.isArray(delegation?.sources) && delegation.sources.length)) {
    const reader = new HostNodeTools({ ...host, attachments }, runId, 'worker', file, undefined, { drafts })
    tools.push(...reader.tools)
  }
  if (file && !direct) {
    const put = (to: string, text: string, done?: boolean) => {
      if (to !== file && !outputs.includes(to)) throw new Error('请写入本节点声明的文件 ' + file)
      drafts.set(to, text)
      return { ...result({ file: to }), details: { done } }
    }
    tools.push(tool('write', '写入候选文件，完成时传 done:true。', nodeSchemas.author.write,
      ({ to, text, done }) => put(to, text, done)),
    tool('patch', '按唯一原文局改本节点的候选文件。', candidatePatch, async ({ to, changes, done }) => {
      const source = drafts.get(to)
      if (source === undefined) throw new Error('尚未写入候选文件 ' + to)
      const plan = await planSourceEdit({ filename: to, source, base: source, operationId: randomUUID(), version: node.id,
        edit: { edits: changes.map(({ old, text }) => ({ oldText: old, newText: text })) } })
      return put(to, applySourceEdits(source, plan).source, done)
    }))
  }
  const guide = !file ? '根据本节点任务和上游材料直接回复正文。'
    : direct ? '直接返回指定文件的完整原文。' : '用 write 写入指定候选文件，完成时传 done:true。宿主负责保存。'
  const reply = await graph.worker(runId + ':' + node.id, JSON.stringify({ brief, file, outputs }), guide, tools, signal,
    input, 'worker', scope)
  if (!file && !reply.trim()) throw new Error('工作流节点未返回正文 ' + node.id)
  if (file && direct) drafts.set(file, /\.html?$/i.test(file) ? pageSource(reply) : reply)
  const candidates: Candidate[] = []
  for (const name of new Set([...(file ? [file] : []), ...outputs])) {
    const text = drafts.get(name)
    if (!text?.trim()) throw new Error('未产出指定文件 ' + name)
    if (node.product?.file === name) validateWorkflowProduct(node.product, text)
    candidates.push({ name, text })
  }
  return { kind: 'read' as const, data: { text: reply, candidates } }
}

function delegateCall(node: Worker, resolve: (id: string) => unknown) {
  const delegation = isObject(node.delegation) ? node.delegation : {}
  const inputs = (node.inputNeeds ?? node.needs ?? []).flatMap(id => workflowDependencySources(resolve(id)))
  const sources = [...new Set([...inputs, ...(Array.isArray(delegation.sources) ? delegation.sources : [])])]
  return { name: node.executor ? 'delegate.acp' : 'delegate.agent', input: {
    ...delegation, goal: node.task, sources,
    ...(node.shared && { sharedBrief: node.shared }), ...(node.executor && { executor: node.executor }),
    ...(node.skills && { skills: node.skills }), ...(node.capabilityProfile && { capabilityProfile: node.capabilityProfile }),
    ...(!delegation.delivery && !delegation.outputs && (node.product ? { outputs: [node.product.file] } : { delivery: 'text' })),
  } }
}

async function waitWorker(options: ThinExecutionEngineOptions, log: TurnJournal, id: string, launch: ToolResult, signal: AbortSignal) {
  const { runId, workflow } = log.record, state = workflow!.nodes[id]
  const data = launch.kind === 'read' && isObject(launch.data) ? launch.data : undefined
  if (typeof data?.job !== 'string') return
  state.jobId = data.job
  await log.save()
  for (;;) {
    signal.throwIfAborted()
    const wait = await log.call(randomUUID(), 'file.read', { source: 'jobs', job: state.jobId, waitMs: 30000 }, true)
    const result = await options.gateway.execute(runId, wait.callId, wait.call)
    await log.returned(wait, result)
    signal.throwIfAborted()
    const view = result.kind === 'read' && isObject(result.data) ? result.data : undefined
    if (view?.terminal === false) continue
    state.resultCallId = wait.callId
    if (isObject(view?.snapshot) && typeof view.snapshot.childRunId === 'string') state.childRunId = view.snapshot.childRunId
    return wait
  }
}

function nodeHasRecordedSideEffects(id: string, node: { runId?: string; callId?: string },
  sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const owner = node.runId ? sources.get(node.runId) : undefined
  if (!owner) return true
  const mutating = new Set(['write', 'patch', 'file.write', 'file.save', 'document.save', 'document.export', 'project.edit', 'speak', 'sound', 'image'])
  for (const tool of owner.tools) {
    if (tool.nodeId !== id || tool.callId === node.callId) continue
    if (tool.state === 'executing' || tool.observationFailure?.outcome === 'unknown'
      || tool.result?.kind === 'error' && tool.result.code === 'tool-outcome-unknown'
      || tool.mediaJob || tool.readyImage || tool.readyAudio?.length || tool.effectTargets?.length) return true
    if (mutating.has(tool.call.name) && tool.result?.kind !== 'error') return true
  }
  return false
}

/** A continuation can observe the original job, never dispatch it a second time. */
async function reconcileStudioWorkflow(options: ThinExecutionEngineOptions, log: TurnJournal, signal: AbortSignal,
  sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const { record } = log, workflow = record.workflow!
  for (const id of workflowUnfinished(workflow)) {
    const node = workflow.nodes[id]
    signal.throwIfAborted()
    // Explicit user continuation can retry a known no-side-effect failure (never external jobs or unknown effects).
    if (record.taskContinuedFrom && !node.jobId && node.status === 'failed' && node.failureKind !== 'unknown') {
      const def = workflow.definition.nodes.find(n => n.id === id)
      const retryable = def?.kind === 'worker' && !def.executor || def?.kind === 'host' && def.hostKind === 'author'
      if (retryable && !nodeHasRecordedSideEffects(id, node, sources)) {
        workflow.nodes[id] = { status: 'pending', attempt: (node.attempt ?? 0) + 1 }
        continue
      }
    }
    // log.returned persists the receipt before waitWorker / node settlement.
    if (!node.jobId && node.status === 'running') {
      const original = workflowToolRecord(node, sources)
      if (original?.state !== 'returned' || !original.result) continue
      const data = original.result.kind === 'read' && original.result.data
      if (['delegate.agent', 'delegate.acp'].includes(original.call.name) && isObject(data) && typeof data.job === 'string')
        node.jobId = data.job
      else settleWorkflowTool(node, original, Date.now())
    }
    if (!node.jobId) continue
    const query = await log.call(randomUUID(), 'file.read', { source: 'jobs', job: node.jobId }, true)
    const result = await options.gateway.execute(record.runId, query.callId, query.call)
    await log.returned(query, result)
    if (result.kind !== 'read' || !isObject(result.data) || result.data.terminal !== true) continue
    node.resultCallId = query.callId
    node.resultRunId = record.runId
    if (isObject(result.data.snapshot) && typeof result.data.snapshot.childRunId === 'string') node.childRunId = result.data.snapshot.childRunId
    settleWorkflowTool(node, query, Date.now())
  }
}

type Author = Extract<WorkflowNode, { hostKind: 'author' }>
function authorPlan({ payload }: Author): Produce {
  const { observation, memory, ...plan } = payload
  return { ...plan, action: plan.action ?? 'create', mode: plan.mode ?? 'html',
    workflow: observation === 'none' ? 'create' : observation === 'single' ? 'create_review' : 'create_refine' }
}

export async function runStudioWorkflow(options: ThinExecutionEngineOptions, graph: ThinExecutionGraph,
  host: ThinHost, log: TurnJournal, turn: ThinRun, signal: AbortSignal,
  sources: Map<string, ExecutionRunRecord>) {
  const { record } = log, { runId } = record
  if (record.workflow) {
    await reconcileStudioWorkflow(options, log, signal, sources)
    if (!workflowUnfinished(record.workflow).length) {
      finishWorkflow(log, sources)
      await log.save()
      return
    }
  }
  const workflow = record.workflow ??= createWorkflow(await definitionFor(options, graph, log, turn, signal), { allowHostNodes: true })
  workflow.status = 'running'
  const { definition } = workflow
  // Native child runs own their checkpoint thread. Don't inherit the parent LangGraph node's config.
  const outsideGraph = AsyncLocalStorage.snapshot()
  const mixed = definition.nodes.some(node => node.kind === 'worker' && node.executor)
  const runtime = workflow.runtime ??= { kind: 'langgraph', ownerRunId: runId, threadId: 'studio:' + runId }
  workflow.reviewedInput = { runId, steeringCount: record.steering?.length ?? 0 }
  const resolveOutput = (id: string) => workflowOutputValue(workflow, id, sources)
  await log.save()
  const outcome = await new LangGraphWorkflowHost(options.runs).run({
    workflow, signal, threadId: runtime.threadId, allowHostNodes: true, checkpointOwnerRunId: runtime.ownerRunId, resolveOutput, durability: 'sync',
    skipNode: async (node, reason) => {
      workflow.nodes[node.id] = { status: 'skipped', reason, finishedAt: Date.now() }
      await log.save()
    },
    executeNode: (node, local) => log.scope(node.kind === 'worker' ? 'worker'
      : node.kind === 'host' && node.hostKind === 'author' ? 'author' : 'host_deliver', node.id, async () => {
      const state = workflow.nodes[node.id]
      if (state.status !== 'pending') throw new Error('原操作尚无回执，未重放')
      const product = plannedWorkflowProduct(definition, node)
      const id = randomUUID()
      Object.assign(state, { status: 'running', startedAt: Date.now(), runId, callId: id })
      await log.enter()
      // A mixed graph freezes upstream files in the same job store used by the external workers.
      const delegated = node.kind === 'worker' && (node.executor || mixed && isObject(node.delegation) && node.delegation.outputs)
      const call = node.kind === 'tool' ? node.call : delegated && node.kind === 'worker'
        ? delegateCall(node, resolveOutput) : { name: 'workflow.' + (node.kind === 'host' ? node.hostKind : 'worker'), input: { id: node.id } }
      const task = await log.call(id, call.name, call.input, true)
      const invoke = async () => {
        task.call = { name: call.name, input: resolveWorkflowInput(call.input, resolveOutput) }
        await log.save()
        if (product && isObject(task.call.input) && typeof task.call.input.source === 'string'
          && resolveJobArtifactSource(task.call.input.source)?.kind === 'delegation')
          return options.gateway.executeWorkflowArtifactSave(runId, task.callId, task.call, product)
        if (task.call.name === 'file.write' && isObject(task.call.input) && task.call.input.mode === 'create'
          && !task.call.input.project && task.call.input.source !== 'project') {
          const access = options.gateway.runFileAccess(runId)!
          const context = { ...access, runId, workspaceRoot: host.workspaceRoot, boundPaths: Object.values(access.boundPaths ?? {}),
            signal: local, assertActive: () => local.throwIfAborted() }
          const scope = await host.documents.agentFiles.preflightMutation(context, 'file.write', task.call.input)
          for (const file of scope.paths) await host.authorize(file, 'write', runId)
          const { data } = await host.documents.agentFiles.execute(context, 'file.write', task.call.input, options.gateway.operationIdentity(runId, id))
          return { kind: 'read' as const, data }
        }
        return options.gateway.execute(runId, task.callId, task.call)
      }
      let receipt: ToolResult
      try {
        local.throwIfAborted()
        if (delegated) {
          await host.authorize(host.workspaceRoot, 'write', runId)
          options.gateway.authorizeOperationPaths(runId, id, [host.workspaceRoot])
          receipt = await outsideGraph(invoke)
        } else if (node.kind === 'worker') {
          const brief = isolatedWorkflowHandoff(record, node, sources)
          receipt = await produce(node, brief, graph, host, runId, local, turn)
        } else if (node.kind === 'host' && node.hostKind === 'author') {
          const dependencies = (node.inputNeeds ?? node.needs)?.map(id => isolatedDependencyOutput(workflow, id, sources, node.id)) ?? []
          const context = [turn.context, dependencies.length ? JSON.stringify(dependencies) : ''].filter(Boolean).join('\n')
          const plan = host.untitledDocument ? { ...authorPlan(node), action: 'edit' as const, save: false } : authorPlan(node)
          const data = await graph.workflowProduction({ ...turn, instruction: context, context }, plan, local, node.id)
          const candidates = await Promise.all(data.commits.map(async commit => {
            const doc = await host.documents.internalAPI.read(commit.documentId)
            const name = commit.untitled && host.untitledDocument ? host.untitledDocument.suggestedName
              : host.workspaceRoot ? commit.path.startsWith(host.workspaceRoot)
                ? commit.path.slice(host.workspaceRoot.length).replace(/^[\\/]/, '').replaceAll('\\', '/') : commit.path
                : commit.path
            return { name, text: doc.model.source, revision: doc.revision, documentId: doc.documentId }
          }))
          receipt = { kind: 'read', data: { ...data, candidates } }
        } else if (node.kind === 'host' && node.hostKind === 'deliver' && 'author' in node.payload) {
          const authorId = node.payload.author
          const author = definition.nodes.find((n): n is Author => n.id === authorId && n.kind === 'host' && n.hostKind === 'author')
          const source = resolveOutput(authorId) as { data?: { commits: SourceCommit[]; text?: string; observationIssue?: string } } | undefined
          if (!author || !node.needs?.includes(authorId) || !source?.data?.commits)
            throw new Error('未取得上游作者交稿回执')
          if (host.untitledDocument && source.data.commits.every(c => c.untitled)) {
            const delivery = { status: 'completed' as const, missing: [] as const,
              targets: source.data.commits.map(c => ({ kind: 'source' as const, destination: host.untitledDocument!.suggestedName,
                revision: c.revision, status: 'delivered' as const })) }
            receipt = { kind: 'read', data: { delivery, observationIssue: source.data.observationIssue,
              text: [source.data.text, '已更新当前未保存草稿。'].filter(Boolean).join('\n') } }
          } else {
            const { delivery, observationIssue } = await graph.workflowProduction(turn, authorPlan(author), local, authorId,
              { id: node.id, commits: source.data.commits })
            if (!delivery) throw new Error('未取得原稿交付回执')
            const issue = observationIssue ?? source.data.observationIssue
            const saved = delivery.targets.find(t => t.kind === 'source' && t.status === 'delivered'
              && (author.payload.action === 'edit' || !t.related))
            receipt = delivery.status === 'completed' && saved
              ? { kind: 'read', data: { delivery, ...(issue ? { observationIssue: issue } : {}),
                  text: [source.data.text, '已保存 ' + saved.destination, issue].filter(Boolean).join('\n') } }
              : { kind: 'error', code: 'delivery-failed', data: delivery,
                  message: [author.payload.reportOnly && source.data.text, issue,
                    delivery.targets.flatMap(t => t.error ?? []).join('\n') || '未取得原稿交付回执'].filter(Boolean).join('\n') }
          }
        } else if (product) {
          const parent = resolveOutput(node.needs![0]) as { data?: { candidates?: Candidate[] } } | undefined
          const candidates = parent?.data?.candidates ?? []
          const candidate = candidates.find(c => c.name === product.file)
          const destination = projectPath(host.workspaceRoot, product.file)
          await host.authorize(destination, 'write', runId)
          if (candidate) {
            const producer = definition.nodes.find(n => n.id === node.needs![0])!
            const attachments = producer.kind === 'worker' && producer.singlePass && !producer.materialHandoff
              && !(isObject(producer.delegation) && producer.delegation.sources) ? host.attachments : workerAttachments(host, producer)
            const html = /\.html?$/i.test(candidate.name)
            const text = html && attachments ? await attachments.bind(candidate.text, local) : candidate.text
            if (html && (product.portableHtml || hasModuleEntry(text))) {
              receipt = await deliverHtml(host, runId, id, destination, candidate.name, text, candidates, local)
            } else {
              const data = await host.documents.artifactDeliveries.deliver({ runId, operationId: id, destination,
                sourceKind: 'workflow', sourceId: node.needs![0], workspaceRoot: host.workspaceRoot,
                bytes: Buffer.from(text), prepareParent: true, permission: recordedPermissionMode(record.input.permission),
                approvedTargetPath: destination, assertActive: () => local.throwIfAborted() })
              receipt = data.status === 'written' ? { kind: 'read', data }
                : { kind: 'error', code: data.status, message: data.message ?? data.status, data }
            }
          } else receipt = await invoke()
          if (receipt.kind !== 'error' && !sameWorkspacePath(savedFilePath({ ...task, result: receipt }), destination))
            throw new Error('没有取得指定文件的写盘回执 ' + product.file)
        } else if (node.kind === 'tool') receipt = await invoke()
        else throw new Error('工作流不允许外部宿主节点')
      } catch (error) {
        local.throwIfAborted()
        receipt = { kind: 'error', code: 'workflow-node-failed', message: errorMessage(error) }
      }
      await log.returned(task, receipt)
      const final = delegated ? await waitWorker(options, log, node.id, receipt, local) : undefined
      settleWorkflowTool(state, final ?? task, Date.now())
      await log.save()
    }),
  })
  finishWorkflow(log, sources, outcome.status === 'completed' ? undefined : outcome.reason ?? '工作流未完成')
}

function finishWorkflow(log: TurnJournal, sources: Map<string, ExecutionRunRecord>, reason?: string) {
  const { record } = log, workflow = record.workflow!
  const unfinished = workflowUnfinished(workflow)
  const notices: string[] = []
  for (const node of workflow.definition.nodes) {
    const out = workflowOutputValue(workflow, node.id, sources) as { data?: { observationIssue?: string } } | undefined
    if (out?.data?.observationIssue && !notices.includes(out.data.observationIssue)) notices.push(out.data.observationIssue)
  }
  if (reason || unfinished.length) {
    workflow.status = 'paused'
    record.remainingGoal = [...(unfinished.length ? unfinished.map(id => workflow.nodes[id].error ?? reason ?? id) : [reason!]), ...notices]
    record.status = 'partial'
    return
  }
  workflow.status = 'completed'
  const report = studioDeliveryReport(workflow, sources, true)
  if (report) record.deliveryReplyIndex = record.messages.push({ role: 'assistant', content: report }) - 1
  if (notices.length) {
    record.remainingGoal = notices
    record.status = 'partial'
    return
  }
  record.status = 'completed'
}
