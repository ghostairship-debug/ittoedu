import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { savedFilePath } from '../../../../core/tools/modelToolResult'
import { computeRunSchema } from '../../../../core/tools/ordinaryJobs'
import { sameWorkspacePath } from '../../../../shared/workspaceIdentity'
import { workflowArtifactSource } from '../workflowArtifacts'
import { planSourceEdit, applySourceEdits } from '../../../../core/tools/sourceEdit'
import { compileWorkflowPlan, plannedWorkflowProduct, validateWorkflowProduct, workflowPlanSchema,
  workflowTextProduct } from '../../../../core/tools/WorkflowIntent'
import { pageSource } from '../../../../shared/html/htmlReplyCandidates'
import { recordedPermissionMode } from '../../../../shared/workbench/executionPermission'
import type { WorkflowDefinition, WorkflowNode } from '../../../../shared/workbench/workflow'
import type { ToolResult } from '../../../../shared/workbench/tools'
import { LangGraphWorkflowHost } from '../LangGraphWorkflowHost'
import { createWorkflow, resolveWorkflowInput } from '../workflowGraph'
import { isolatedWorkflowHandoff, settleWorkflowTool, workflowOutputValue, workflowUnfinished } from '../workflowExecution'
import { libraryInputSchema, libraryTool, resolveLibraryWorkflow, resolvePinnedStudioPlan, studioDeliveryReport,
  type Discovery } from '../studioExecution'
import { prepareWorkflowMaterials, selectedWorkflowItems } from '../workspaceWorkflowMaterials'
import { errorMessage, isObject } from '../executors/types'
import { projectPath } from './HostDeliveryCoordinator'
import { HostNodeTools, result, tool } from './HostNodeTools'
import { nodeSchemas } from './nodeSchemas'
import type { ThinExecutionGraph } from './ThinExecutionGraph'
import type { ThinExecutionEngineOptions } from './ThinExecutionEngine'
import type { TurnJournal } from './TurnJournal'
import type { ThinHost, ThinRun } from './types'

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
    const items = (await library.enabled(workspaceId)).filter(item => plan.nodes.some(n =>
      n.origin?.id === item.id && n.origin.revision === item.revision))
    return resolvePinnedStudioPlan(plan, items, await materialLookup(items)).definition
  }

  // Only /workflow without a frozen canvas needs a planning request.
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
  const reply = await graph.worker(runId + ':plan', turn.instruction,
    '为用户显式要求的工作流选择已启用的流程或调用 plan。宿主按图执行。', tools, signal, turn)
  if (!definition) throw new Error(reply || '未收到可执行的工作流')
  return definition
}

type Worker = Extract<WorkflowNode, { kind: 'worker' }>
type Candidate = { name: string; text: string }

// Office candidates are sealed artifacts. Never write a worker's prose into
// an Office file or infer completion from a successful job submission.
async function officeCandidate(node: Worker, file: string, brief: unknown, graph: ThinExecutionGraph,
  host: ThinHost, runId: string, signal: AbortSignal) {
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
    '调用 compute.run 生成指定文件。作业仍在执行时用 file.read 等待同一作业，取得成果后简答。', tools, signal)
  if (!candidate) throw new Error('未产出指定文件 ' + file)
  return candidate
}

// A worker edits its own candidate. Only the declared save node can publish it.
async function produce(node: Worker, brief: unknown, graph: ThinExecutionGraph, host: ThinHost,
  runId: string, signal: AbortSignal) {
  if (node.executor) throw new Error('显式 ACP 工作者须使用原生 ACP 执行器')
  const delegation = isObject(node.delegation) ? node.delegation : undefined
  const outputs = Array.isArray(delegation?.outputs) ? delegation.outputs.map(String) : []
  const file = node.product?.file ?? outputs[0]
  if (file && /\.(docx|xlsx|pptx)$/i.test(file)) return officeCandidate(node, file, brief, graph, host, runId, signal)
  const direct = node.singlePass || !!workflowTextProduct(node)
  const tools: HostNodeTools['tools'] = []
  const drafts = new Map<string, string>()
  if (!direct && (file || Array.isArray(delegation?.sources) && delegation.sources.length)) {
    const reader = new HostNodeTools(host, runId, 'author', file)
    tools.push(...reader.tools.filter(t => t.name === 'read'))
  }
  if (file && !direct) {
    const put = (to: string, text: string, done?: boolean) => {
      if (to !== file && !outputs.includes(to)) throw new Error('请写入本节点声明的文件 ' + file)
      drafts.set(to, text)
      return { ...result({ file: to }), details: { done } }
    }
    tools.push(tool('write', '写入候选文件，完成时传 done:true。', nodeSchemas.author.write,
      ({ to, text, done }) => put(to, text, done)),
    tool('patch', '按唯一原文局改本节点的候选文件。', nodeSchemas.author.patch, async ({ to, changes, done }) => {
      const source = drafts.get(to)
      if (source === undefined) throw new Error('尚未写入候选文件 ' + to)
      const plan = await planSourceEdit({ filename: to, source, base: source, operationId: randomUUID(), version: node.id,
        edit: { edits: changes.map(({ old, text }) => ({ oldText: old, newText: text })) } })
      return put(to, applySourceEdits(source, plan).source, done)
    }))
  }
  const guide = !file ? '根据本节点任务和上游材料直接回复正文。'
    : direct ? '直接返回指定文件的完整原文。' : '用 write 写入指定候选文件，完成时传 done:true。宿主负责保存。'
  const reply = await graph.worker(runId + ':' + node.id, JSON.stringify({ brief, file, outputs }), guide, tools, signal)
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

export async function runStudioWorkflow(options: ThinExecutionEngineOptions, graph: ThinExecutionGraph,
  host: ThinHost, log: TurnJournal, turn: ThinRun, signal: AbortSignal) {
  const { record } = log, { runId } = record
  const definition = await definitionFor(options, graph, log, turn, signal)
  const workflow = record.workflow = createWorkflow(definition)
  const threadId = 'studio:' + runId
  workflow.runtime = { kind: 'langgraph', ownerRunId: runId, threadId }
  workflow.reviewedInput = { runId, steeringCount: record.steering?.length ?? 0 }
  const sources = new Map([[runId, record]])
  const resolveOutput = (id: string) => workflowOutputValue(workflow, id, sources)
  await log.save()
  const outcome = await new LangGraphWorkflowHost(options.runs).run({
    workflow, signal, threadId, checkpointOwnerRunId: runId, resolveOutput, durability: 'sync',
    skipNode: async (node, reason) => {
      workflow.nodes[node.id] = { status: 'skipped', reason, finishedAt: Date.now() }
      await log.save()
    },
    executeNode: async (node, local) => {
      const state = workflow.nodes[node.id]
      if (state.status !== 'pending') throw new Error('原操作尚无回执，未重放')
      const product = plannedWorkflowProduct(definition, node)
      const id = randomUUID()
      Object.assign(state, { status: 'running', startedAt: Date.now(), runId, callId: id })
      await log.enter(node.kind === 'worker' ? 'author' : 'host_deliver')
      const call = node.kind === 'tool' ? node.call : { name: 'workflow.worker', input: { id: node.id } }
      const task = await log.call(id, call.name, call.input, true)
      const invoke = async () => {
        task.call = { name: call.name, input: resolveWorkflowInput(call.input, resolveOutput) }
        await log.save()
        return options.gateway.execute(runId, task.callId, task.call)
      }
      let receipt: ToolResult
      try {
        local.throwIfAborted()
        if (node.kind === 'worker') {
          const brief = isolatedWorkflowHandoff(record, node, sources)
          receipt = await produce(node, brief, graph, host, runId, local)
        } else if (product) {
          const parent = resolveOutput(node.needs![0]) as { data?: { candidates?: Candidate[] } } | undefined
          const candidate = parent?.data?.candidates?.find(c => c.name === product.file)
          const destination = projectPath(host.workspaceRoot, product.file)
          await host.authorize(destination, 'write', runId)
          if (candidate) {
            const data = await host.documents.artifactDeliveries.deliver({ runId, operationId: id, destination,
              sourceKind: 'workflow', sourceId: node.needs![0], workspaceRoot: host.workspaceRoot,
              bytes: Buffer.from(candidate.text), prepareParent: true, permission: recordedPermissionMode(record.input.permission),
              approvedTargetPath: destination, assertActive: () => local.throwIfAborted() })
            receipt = data.status === 'written' ? { kind: 'read', data }
              : { kind: 'error', code: data.status, message: data.message ?? data.status, data }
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
      settleWorkflowTool(state, task, Date.now())
      await log.save()
    },
  })
  const unfinished = workflowUnfinished(workflow)
  if (outcome.status !== 'completed' || unfinished.length) {
    workflow.status = 'paused'
    record.remainingGoal = unfinished.map(id => workflow.nodes[id].error ?? outcome.reason ?? id)
    record.status = 'partial'
    return
  }
  workflow.status = 'completed'
  record.status = 'completed'
  const report = studioDeliveryReport(workflow, sources, true)
  if (report) record.deliveryReplyIndex = record.messages.push({ role: 'assistant', content: report }) - 1
}
