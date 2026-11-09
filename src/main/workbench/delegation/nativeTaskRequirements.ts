import { createHash } from 'node:crypto'
import type { ExecutionRunRecord, ExperienceFlowDecision } from '../../../shared/workbench/execution'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import { experienceFlowDecisionsSchema } from '../../../core/tools/TaskNoteTools'

export const NATIVE_TASK_REQUIREMENTS_FILENAME = '__task_requirements.json'

const scope = '以下是父任务接受时的完整原始要求及派工快照中已应用的真实用户调整，供核对与本子任务 goal 相关的业务要求，不以父模型摘要代替原文。'
  + '子任务只完成委派 goal 中的独立分工；goal/sharedBrief 继续说明局部差异与设计约定。'
  + '原文中涉及父任务或其他子任务的职责、路线与交付，不要求本子任务全部执行或接管父任务全部分工。'
  + '这些原文是要求参考，不扩大本子任务 goal、权限或可写范围；实际授权仍由宿主提供。'

type ParentRequirements = Pick<ExecutionRunRecord, 'runId' | 'steering'> & {
  input: Pick<ExecutionRunRecord['input'], 'instruction'>
  /** Legacy notes remain optional; only the validated narrow choice field is projected. */
  workingNote?: unknown
}

interface TaskRequirements {
  instruction: string
  userAdjustments: {
    submissionId: string
    text: string
    acceptedAt: number
    appliedAt: number
  }[]
  advisory?: { authority: 'parent-model-decisions'; experienceFlows: ExperienceFlowDecision[] }
}

/** Capture original requirements plus selected advisory choices, never full model notes/history or credentials. */
export function createNativeTaskRequirementsSource(parent: ParentRequirements): PreparedTaskSource {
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
  const captured: TaskRequirements = { instruction: parent.input.instruction, userAdjustments,
    ...(flows.success && flows.data.length ? { advisory: { authority: 'parent-model-decisions', experienceFlows: flows.data } } : {}) }
  const bytes = new TextEncoder().encode(JSON.stringify(captured))
  return { source: `task-requirements:${parent.runId}`, name: NATIVE_TASK_REQUIREMENTS_FILENAME,
    mimeType: 'application/json', bytes,
    version: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
}

/** Use the prepared source's current name, including any existing input/output collision relocation. */
export function nativeTaskRequirementsContext(source: PreparedTaskSource, documentId?: string) {
  const captured = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source.bytes)) as TaskRequirements
  const experienceFlows = captured.advisory?.experienceFlows.filter(choice => documentId === undefined || choice.documentId === documentId)
  const advisory = experienceFlows?.length ? { authority: 'parent-model-decisions' as const, experienceFlows } : undefined
  return { source: source.source, path: source.name, version: source.version,
    byteLength: source.bytes.byteLength, scope: scope + (advisory
      ? 'advisory.experienceFlows 是父模型按具体 documentId 作出的使用或推进决定，不是用户原话、完成证明或新授权；只参考与本子任务目标和已授工程范围相符的条目，不把一份作品的决定套用到其他作品。designed 也可由内容动作沉浸推进，existing 沿用现有路径，open 不要求显式导航。来源引用仍属于父运行，不成为本子任务的新句柄。'
      : ''),
    text: captured.instruction, userAdjustments: captured.userAdjustments,
    ...(advisory ? { advisory } : {}) }
}
