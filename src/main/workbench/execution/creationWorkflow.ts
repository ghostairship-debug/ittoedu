import type { CreationWorkflowIntent } from '../../../shared/workbench/creationWorkflow'
import type { WorkflowDefinition, WorkflowNode } from '../../../shared/workbench/workflow'
import { workflowTaskIdentity } from '../../../core/tools/WorkflowIntent'

/** Compile one explicit creative choice into ordinary v2 nodes. The Engine
 * supplies dispatch, frozen grants, original receipts and the parent continuation. */
export function buildCreationWorkflow(input: CreationWorkflowIntent): WorkflowDefinition {
  const shared = [
    `整体体验（${input.design.mode}）：${input.design.summary}`,
    input.design.shared,
    '仅制作所授独立页面，沿宿主给出的当前页目标提交真实内容；共享状态、全局导航与跨页装配由父任务负责。保留人工修改及原生编辑边界。',
    input.depth === 'final' ? '按本页目标完成交付所需的局部验用；父任务汇合后从作品入口验用主要路径。'
      : '完成可接手的本页内容并核对必要的主要操作；不追加可选精修或未要求的交付。',
  ].filter(Boolean).join('\n')
  const nodes: WorkflowNode[] = [{ id: 'design', label: '整体体验决定', kind: 'tool', call: { name: 'task.note', input: {
    experienceFlow: { target: input.project, mode: input.design.mode, summary: input.design.summary },
  } } }]
  let priorObservation: string | undefined
  for (const page of input.pages) {
    // The shared compiler keeps identities bounded and stable across reordering;
    // readable names remain labels rather than becoming operation IDs.
    const id = workflowTaskIdentity(page.name)
    nodes.push({ id, label: page.name, kind: 'worker', needs: ['design'], task: page.task, shared,
      capabilityProfile: 'glx', skills: ['orchestrate-courseware'],
      delegation: { delivery: 'document', target: { project: input.project, path: page.path },
        ...(page.materials?.length ? { sources: [...page.materials] } : {}) } },
    { id: `${id}:read`, label: `${page.name} · 正式回读`, kind: 'tool', needs: [id], call: { name: 'project.read',
      input: { project: input.project, path: page.path } } },
    { id: `${id}:observe`, label: `${page.name} · 运行观察`, kind: 'tool',
      needs: [`${id}:read`, ...(priorObservation ? [priorObservation] : [])], call: { name: 'view.observe',
      input: { project: input.project, path: page.path, purpose: 'required' } } })
    // A parent run has one persistent interaction preview. Independent reads can
    // finish immediately, but page selection/capture must share it in order.
    priorObservation = `${id}:observe`
  }
  // The parent resumes with original receipts once these branches settle. No
  // completion note, automatic save/export, or second whole-work author is added.
  return { schemaVersion: 2, name: '正式页面创作', nodes }
}
