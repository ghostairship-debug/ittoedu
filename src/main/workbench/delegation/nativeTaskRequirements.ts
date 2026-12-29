import { createHash } from 'node:crypto'
import type { ExecutionRunRecord, ExperienceFlowDecision } from '../../../shared/workbench/execution'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import type { TaskCapabilitySelection } from '../../../shared/workbench/taskCapabilities'
import { studioModelInstruction } from '../../../shared/workbench/studioPlan'
import { experienceFlowDecisionsSchema } from '../../../core/tools/TaskNoteTools'
import { projectModelDeliveryValue } from '../execution/ExecutionContextProjection'

export const NATIVE_TASK_REQUIREMENTS_FILENAME = '__task_requirements.json'

export const nativeInstructionPrefix = '完成父任务委派的这一个独立工作单元。'
export const nativeBriefMarker = '共享约定、目标、来源版本和成果如下：\n'

export function childRequirementsBrief(child: ExecutionRunRecord, runId: string): Record<string, unknown> | undefined {
  const prefixes = [
    '来自父智能体 ' + runId + ' 的续接要求（不是用户追加授权）：\n',
    '用户在子任务视图续接已授权正式页面；仍仅使用本次宿主派生的页范围：\n',
    '用户在子任务视图续接当前独立候选；正式文档仍由父任务采用：\n',
  ]
  const continuations = (child.input.context ?? []).flatMap(message => {
    if (message.role !== 'user' || typeof message.content !== 'string') return []
    const text = message.content, prefix = prefixes.find(value => text.startsWith(value))
    return prefix ? [text.slice(prefix.length)] : []
  })
  if (continuations.length > 1 || child.continuedFrom && continuations.length !== 1)
    throw new Error('原子运行缺少唯一的宿主续接需求，未回退到较早上下文')
  const instruction = continuations[0] ?? child.input.instruction
  if (!instruction?.startsWith(nativeInstructionPrefix)) return
  const marker = instruction.indexOf(nativeBriefMarker)
  if (marker < 0) throw new Error('原子运行缺少可核验的宿主需求包装，未使用父任务全文替代')
  try { return JSON.parse(instruction.slice(marker + nativeBriefMarker.length)) }
  catch { throw new Error('原子运行宿主需求包装损坏，未使用父任务全文替代') }
}

const scope = '以下是父任务接受时的完整原始要求及派工快照中已应用的真实用户调整，供核对与本子任务 goal 相关的业务要求，不以父模型摘要代替原文。'
  + '子任务只完成委派 goal 中的独立分工；goal/sharedBrief 继续说明局部差异与设计约定。'
  + '原文中涉及父任务或其他子任务的职责、路线与交付，不要求本子任务全部执行或接管父任务全部分工。'
  + '这些原文是要求参考，不扩大本子任务 goal、权限或可写范围；实际授权仍由宿主提供。'

type ParentRequirements = Pick<ExecutionRunRecord, 'runId' | 'steering' | 'workflow'> & {
  input: Pick<ExecutionRunRecord['input'], 'instruction' | 'workflow'>
  /** Legacy notes remain optional; only the validated narrow choice field is projected. */
  workingNote?: unknown
}

interface TaskRequirements extends TaskCapabilitySelection {
  /** Only an Engine-owned worker handoff selects isolated task requirements. */
  mode?: 'isolated'
  textProduct?: string
  singlePass?: true
  sharedBrief?: string
  instruction: string
  userAdjustments: {
    submissionId: string
    text: string
    acceptedAt: number
    appliedAt: number
  }[]
  advisory?: { authority: 'parent-model-decisions'; experienceFlows: ExperienceFlowDecision[]; workflow?: unknown }
}

/** Keep only this worker's declared context. The handoff comes from the host call journal. */
function workerRequirements(workflow: unknown): TaskRequirements | undefined {
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) return undefined
  const handoff = workflow as { name?: unknown; revision?: unknown; current?: unknown; context?: unknown }
  if (!handoff.context || typeof handoff.context !== 'object' || Array.isArray(handoff.context)) return undefined
  const context = handoff.context as { mode?: unknown; capabilityProfile?: TaskCapabilitySelection['capabilityProfile']; skills?: string[]; shared?: string }
  if (context.mode !== 'isolated') return undefined
  const current = handoff.current as { id?: unknown; task?: unknown; inputs?: unknown; textProduct?: unknown; singlePass?: unknown } | undefined
  if (!current || typeof current.id !== 'string' || !current.id || typeof current.task !== 'string' || !current.task.trim())
    throw new Error('隔离工作节点缺少已确认的节点身份或目标')
  const selection: TaskCapabilitySelection = { capabilityProfile: context.capabilityProfile ?? 'general', skills: context.skills ?? [] }
  const frozen = { ...(typeof handoff.name === 'string' ? { name: handoff.name } : {}),
    ...(typeof handoff.revision === 'number' ? { revision: handoff.revision } : {}),
    current: { id: current.id, task: current.task, ...(current.inputs === undefined ? {} : { inputs: structuredClone(current.inputs) }) },
    context: { mode: 'isolated' as const, ...structuredClone(selection), ...(context.shared === undefined ? {} : { shared: context.shared }) } }
  return { mode: 'isolated', instruction: current.task, userAdjustments: [], ...structuredClone(selection),
    ...(typeof current.textProduct === 'string' ? { textProduct: current.textProduct } : {}),
    ...(current.singlePass === true ? { singlePass: true } : {}),
    ...(context.shared === undefined ? {} : { sharedBrief: context.shared }),
    advisory: { authority: 'parent-model-decisions', experienceFlows: [], workflow: frozen } }
}

/** Freeze complete requirements and the selected stage's original dependency results.
 * This deliberately precedes model projection and never copies unrelated history or credentials. */
export function createNativeTaskRequirementsSource(parent: ParentRequirements, workflow?: unknown): PreparedTaskSource {
  const worker = workerRequirements(workflow)
  if (worker) {
    const bytes = new TextEncoder().encode(JSON.stringify(worker))
    return { source: `task-requirements:${parent.runId}`, name: NATIVE_TASK_REQUIREMENTS_FILENAME,
      mimeType: 'application/json', bytes, version: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
  }
  const userAdjustments: TaskRequirements['userAdjustments'] = []
  // Preserve the existing journal order; collaboration messages and pending adjustments are not requirements.
  for (const value of parent.steering ?? []) {
    if (value.senderRunId || value.appliedAt === undefined) continue
    userAdjustments.push({ submissionId: value.submissionId, text: value.text,
      acceptedAt: value.acceptedAt, appliedAt: value.appliedAt })
  }
  const note = parent.workingNote && typeof parent.workingNote === 'object' && !Array.isArray(parent.workingNote)
    ? parent.workingNote as { experienceFlows?: unknown } : undefined
  const flows = experienceFlowDecisionsSchema.safeParse(note?.experienceFlows)
  const captured: TaskRequirements = { instruction: studioModelInstruction(parent), userAdjustments,
    ...(flows.success && flows.data.length || workflow !== undefined ? { advisory: { authority: 'parent-model-decisions',
      experienceFlows: flows.success ? flows.data : [], ...(workflow === undefined ? {} : { workflow }) } } : {}) }
  const bytes = new TextEncoder().encode(JSON.stringify(captured))
  return { source: `task-requirements:${parent.runId}`, name: NATIVE_TASK_REQUIREMENTS_FILENAME,
    mimeType: 'application/json', bytes,
    version: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
}

/** Continue the original isolated snapshot, never the parent's current graph or full requirements. */
export function continueNativeTaskRequirementsSource(runId: string, source: PreparedTaskSource, goal: string,
  selection?: TaskCapabilitySelection): PreparedTaskSource | undefined {
  const captured = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source.bytes)) as TaskRequirements
  if (!captured || typeof captured.instruction !== 'string' || !Array.isArray(captured.userAdjustments)
    || captured.mode !== undefined && captured.mode !== 'isolated') throw new Error('原子任务冻结需求格式无法核验，未使用父任务全文替代')
  if (captured.mode !== 'isolated') return undefined
  const original = workerRequirements(captured.advisory?.workflow)
  if (!original || original.instruction !== captured.instruction || captured.userAdjustments.length)
    throw new Error('原隔离需求与宿主工作节点快照不一致，未使用父任务全文替代')
  const workflow = structuredClone(captured.advisory!.workflow) as { current: { task: string; textProduct?: string }; context: TaskCapabilitySelection }
  workflow.current.task = goal
  // The output name survives continuation independently of the original one-shot authoring mode.
  if (captured.textProduct) workflow.current.textProduct = captured.textProduct
  if (selection?.capabilityProfile !== undefined) workflow.context.capabilityProfile = selection.capabilityProfile
  if (selection?.skills !== undefined) workflow.context.skills = structuredClone(selection.skills)
  return createNativeTaskRequirementsSource({ runId, input: { instruction: '' } }, workflow)
}

function workflowContext(workflow: unknown, source: PreparedTaskSource) {
  const read = { tool: 'file.read', input: { path: source.name } }
  const location = { source: source.source, version: source.version, path: source.name,
    jsonPath: ['advisory', 'workflow'], read }
  const projected = projectModelDeliveryValue(workflow, source.source, 12000)
  if (projected === workflow) return { workflow, workflowSource: location }
  // The generic projector's context.read locator belongs to its own run. This
  // child instead owns the complete frozen requirements file in its workspace.
  const value = projected as Record<string, unknown>
  return { workflow: { ...value, modelDelivery: { ...(value.modelDelivery as Record<string, unknown>),
    read, jsonPath: location.jsonPath,
    notice: '这里只显示阶段交接的有界片段；完整原结果位于本子任务冻结文件的 advisory.workflow。用给出的 file.read 路径从头读取，有 nextCursor 时继续；父运行来源编号仅作出处，不授予父历史读取权。' } },
    workflowSource: location }
}

/** Use the prepared source's current name, including any existing input/output collision relocation. */
export function nativeTaskRequirementsContext(source: PreparedTaskSource, documentId?: string) {
  const captured = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source.bytes)) as TaskRequirements
  const experienceFlows = captured.advisory?.experienceFlows.filter(choice => documentId === undefined || choice.documentId === documentId)
  const advisory = experienceFlows?.length || captured.advisory?.workflow !== undefined ? {
    authority: 'parent-model-decisions' as const, experienceFlows: experienceFlows ?? [],
    ...(captured.advisory?.workflow === undefined ? {} : workflowContext(captured.advisory.workflow, source)) } : undefined
  const isolated = captured.mode === 'isolated'
  return { source: source.source, path: source.name, version: source.version,
    ...(isolated ? { mode: 'isolated' as const, capabilityProfile: captured.capabilityProfile ?? 'general', skills: captured.skills ?? [],
      ...(captured.textProduct ? { textProduct: captured.textProduct } : {}),
      ...(captured.singlePass ? { singlePass: true as const } : {}),
      ...(captured.sharedBrief === undefined ? {} : { sharedBrief: captured.sharedBrief }) } : {}),
    byteLength: source.bytes.byteLength, scope: isolated
      ? '本文件只含宿主按原调用身份冻结的工作节点目标、共享约定及显式输入；不含父运行完整要求或历史。来源引用只作出处，不扩展当前授权；较长输入按本文件路径完整读取。'
      : scope + (advisory
      ? 'advisory.experienceFlows 是父模型按具体 documentId 作出的使用或推进决定，不是用户原话、完成证明或新授权；只参考与本子任务目标和已授工程范围相符的条目，不把一份作品的决定套用到其他作品。designed 也可由内容动作沉浸推进，existing 沿用现有路径，open 不要求显式导航。来源引用仍属于父运行，不成为本子任务的新句柄。'
      : ''),
    text: captured.instruction, userAdjustments: captured.userAdjustments,
    ...(advisory ? { advisory } : {}) }
}
