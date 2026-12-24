import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { plannedWorkflowProduct } from '../../../core/tools/WorkflowIntent'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { compileStudioPlan } from '../../../shared/workbench/studioPlan'
import type { WorkflowState } from '../../../shared/workbench/workflow'
import { composeWorkflows, workflowCompositionSchema, type CompositionResult, type WorkflowComposition,
  type WorkflowRecheck } from '../../../shared/workbench/workflowComposition'
import type { WorkflowMaterialLookup } from '../../../shared/workbench/workflowDiscovery'
import type { WorkflowLibraryStore } from '../WorkflowLibraryStore'
import { workflowOutputValue } from './workflowExecution'

const choicesSchema = z.array(z.strictObject({ index: z.int().nonnegative(), use: z.string().regex(/^.+@[1-9]\d*$/) }))
export const libraryInputSchema = workflowCompositionSchema.extend({ choices: choicesSchema.optional() })

/** The host separates choices from the original goals before resolving a supplement. */
export const libraryTool: ModelToolDefinition = {
  name: 'workflow',
  description: '同源素材新建多件或复用流程时，一次提交 goals（每件 goal、kind、可选文件名 targetFile）和共同要求 shared。宿主按已授权素材组合执行。有缺口时保留原请求，按 choices 补选。单件局改、换表、导出已有作品直接用原工具。',
  inputSchema: z.toJSONSchema(libraryInputSchema) as ModelToolDefinition['inputSchema'],
}

export type Discovery = Exclude<CompositionResult, { status: 'ready' }>
type Supplement = { previous: Discovery; choices: z.infer<typeof choicesSchema> }
// A receipt can be rechecked even after a successful compilation. It never
// stores an executable graph or a grant. Dropping the receipt ends its lifetime.
const discoveries = new WeakMap<Discovery, {
  workspaceId: string; instruction: string; request: WorkflowComposition; decision: Discovery
}>()

function completeRequest(workspaceId: string, request: WorkflowComposition, instruction: string, supplement: Supplement): WorkflowRecheck | undefined {
  const record = discoveries.get(supplement.previous)
  if (!record || record.workspaceId !== workspaceId || record.instruction !== instruction
    || !isDeepStrictEqual(request, record.request) || !isDeepStrictEqual(supplement.previous, record.decision))
    throw new Error('原始目标或发现结果已改变，请重新发现工作流。')

  const { matched, gaps, candidates } = record.decision
  const targets = [...matched, ...gaps]
  if (targets.length !== request.goals.length || new Set(targets.map(t => t.index)).size !== targets.length
    || targets.some(t => request.goals[t.index]?.goal !== t.goal))
    throw new Error('发现结果的目标序号不完整或重复。')

  const choices = new Map<number, string>()
  for (const { index, use } of choicesSchema.parse(supplement.choices)) {
    const gap = gaps.find(g => g.index === index)
    if (!gap || choices.has(index) || gap.choices && !gap.choices.some(c => c.use === use))
      throw new Error('请按缺口选择一个可用的方法。')
    choices.set(index, use)
  }
  // A bundle is one decision. Never extend it across a match or a different choice.
  const bundle = candidates.find(c => c.outputs.length > 1 && choices.get(c.index) === c.use)
  if (bundle) {
    if (matched.length || gaps.some(g => !g.choices?.some(c => c.use === bundle.use))
      || [...choices.values()].some(use => use !== bundle.use))
      throw new Error('整包方法必须一致覆盖全部目标。')
    for (const gap of gaps) choices.set(gap.index, bundle.use)
  }
  if (choices.size !== gaps.length) return

  const automatic = new Set<number>()
  const pins = new Map<number, Discovery['matched'][number] | Discovery['candidates'][number]>()
  for (const match of matched) {
    const { index, use } = match
    if (!request.goals[index].use) automatic.add(index)
    request.goals[index].use = use
    pins.set(index, match)
  }
  for (const [index, use] of choices) {
    const option = candidates.find(c => c.index === index && c.use === use)
    // A gap with no options can only be filled by an explicit current version.
    request.goals[index].use = use
    if (option) pins.set(index, option)
  }
  return { automatic, pins }
}

/** Only this host boundary accepts supplements. Keep the original request and
 * receipt here, then recheck selections against the current library and grants. */
export async function resolveLibraryWorkflow(library: Pick<WorkflowLibraryStore, 'enabled'>, workspaceId: string,
  input: WorkflowComposition, instruction: string, lookup?: WorkflowMaterialLookup, supplement?: Supplement) {
  const request = workflowCompositionSchema.parse(input)
  const recheck = supplement && completeRequest(workspaceId, request, instruction, supplement)
  if (supplement && !recheck) return supplement.previous
  const current = await library.enabled(workspaceId)
  const result = composeWorkflows(current, request, instruction, lookup, recheck)
  if (result.status !== 'ready') {
    // The host accepts selections per target, including consumers of a single read prompt.
    result.gaps = result.gaps.flatMap(({ also = [], ...gap }) => [gap, ...also]).sort((a, b) => a.index - b.index)
    // A failed recheck is diagnostic. Retry the original discovery so a failed
    // pin cannot become an unrestricted unavailable gap on the next attempt.
    if (!supplement) discoveries.set(result, { workspaceId, instruction, request, decision: structuredClone(result) })
    return result
  }
  return { ...result, definition: compileStudioPlan(result.plan, result.bindings) }
}

/** No model round solely to recite a sealed result. An unfinished terminal
 * report or an open-ended research task still needs the original assistant. */
export function studioDeliveryReport(state: WorkflowState, sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const { definition } = state
  const consumed = new Set(definition.nodes.flatMap(node => node.needs ?? []))
  const lines: string[] = []
  for (const node of definition.nodes) {
    if (node.reviewFor || node.continuesFrom || state.nodes[node.id]?.status !== 'succeeded') return
    const file = plannedWorkflowProduct(definition, node)?.file
    if (!file && consumed.has(node.id)) continue
    const result = workflowOutputValue(state, node.id, sources) as {
      kind?: string; data?: { status?: string; text?: string; nextOffset?: number; truncated?: boolean }
    } | undefined
    if (result?.kind !== 'read') return
    if (file && result.data?.status === 'written') lines.push('已保存 ' + file)
    else if (node.kind === 'worker' && !node.product && result.data?.text?.trim()
      && result.data.nextOffset === undefined && !result.data.truncated) lines.push(result.data.text)
    else return
  }
  return lines.join('\n\n')
}
