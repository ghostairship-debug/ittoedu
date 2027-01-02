import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { plannedWorkflowProduct } from '../../../core/tools/WorkflowIntent'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { compileStudioPlan, type StudioPlan } from '../../../shared/workbench/studioPlan'
import type { WorkflowState } from '../../../shared/workbench/workflow'
import { composeWorkflows, workflowCompositionSchema, type CompositionResult, type WorkflowComposition,
  type WorkflowRecheck } from '../../../shared/workbench/workflowComposition'
import { bindWorkflowMaterials, type WorkflowMaterialInput, type WorkflowMaterialLookup } from '../../../shared/workbench/workflowDiscovery'
import type { WorkflowLibraryItem } from '../../../shared/workbench/workflowLibrary'
import type { WorkflowLibraryStore } from '../WorkflowLibraryStore'
import { workflowOutputValue } from './workflowExecution'
import { savedTable } from './tableWorkflow'
import { savedPdf } from './pdfWorkflow'
import { savedImageExport } from './imageExportWorkflow'
import { siteSave, savedSitePage } from './dataSiteWorkflow'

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

function completeRequest(workspaceId: string, request: WorkflowComposition, instruction: string,
  supplement: Supplement, allowPartial: boolean): WorkflowRecheck | undefined {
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
  const handoff = gaps.filter(gap => !choices.has(gap.index)).map(gap => gap.index)
  if (handoff.length && (!allowPartial || !matched.length && !choices.size)) return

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
  return { automatic, pins, handoff }
}

/** Only this host boundary accepts supplements. Keep the original request and
 * receipt here, then recheck selections against the current library and grants. */
export async function resolveLibraryWorkflow(library: Pick<WorkflowLibraryStore, 'enabled'>, workspaceId: string,
  input: WorkflowComposition, instruction: string, lookup?: WorkflowMaterialLookup, supplement?: Supplement, allowPartial = false) {
  const request = workflowCompositionSchema.parse(input)
  const recheck = supplement && completeRequest(workspaceId, request, instruction, supplement, allowPartial)
  if (supplement && !recheck) return supplement.previous
  const current = await library.enabled(workspaceId)
  const result = composeWorkflows(current, request, instruction, lookup, recheck, allowPartial)
  if (result.status !== 'ready') {
    // The host accepts selections per target, including consumers of a single read prompt.
    result.gaps = result.gaps.flatMap(({ also = [], ...gap }) => [gap, ...also]).sort((a, b) => a.index - b.index)
    // A failed recheck is diagnostic. Retry the original discovery so a failed
    // pin cannot become an unrestricted unavailable gap on the next attempt.
    if (!supplement) discoveries.set(result, { workspaceId, instruction, request, decision: structuredClone(result) })
    return result
  }
  const remaining = result.gaps.map(({ index, goal }) => {
    const { kind, targetFile } = request.goals[index]
    return { index, goal, ...(kind && { kind }), ...(targetFile && { targetFile }) }
  })
  return { ...result, definition: compileStudioPlan(result.plan, result.bindings), remaining }
}

/** The user already chose the exact library nodes. Keep their canvas IDs,
 * edits and delivery selection instead of rediscovering methods from text. */
export function resolvePinnedStudioPlan(plan: StudioPlan, items: WorkflowLibraryItem[], lookup?: WorkflowMaterialLookup) {
  const bindings = new Map<string, WorkflowMaterialInput[]>()
  const shared = new Map<string, NonNullable<ReturnType<WorkflowMaterialLookup>>>()
  const contents = new Map<string, string>()
  for (const node of plan.nodes) {
    if (!node.materials) continue
    const { origin } = node
    const source = origin && items.find(item => item.id === origin.id && item.revision === origin.revision)
      ?.plan.nodes.find(candidate => candidate.id === origin.node)
    if (source?.kind !== node.kind || !isDeepStrictEqual(source.materials, node.materials))
      throw new Error('「' + node.label + '」的流程版本或素材要求已改变，请从流程库重新选择。')
    bindings.set(node.id, bindWorkflowMaterials(node, lookup, shared, contents, []))
  }
  return { bindings, definition: compileStudioPlan(plan, bindings) }
}

/** No model round solely to recite a sealed result. An unfinished terminal
 * report or an open-ended research task still needs the original assistant. */
export function studioDeliveryReport(state: WorkflowState, sources: ReadonlyMap<string, ExecutionRunRecord>, explicitSelection = false) {
  const { definition } = state
  const consumed = new Set(definition.nodes.flatMap(node => node.needs ?? []))
  const lines: string[] = []
  let innerPages = 0
  for (const node of definition.nodes) {
    if (node.reviewFor || node.continuesFrom || state.nodes[node.id]?.status !== 'succeeded') return
    // The index depends on all detail pages. Check their receipts before
    // skipping consumed intermediate outputs, then report the whole site once.
    if (siteSave(node)) {
      const page = savedSitePage(node, workflowOutputValue(state, node.id, sources))
      if (!page) return
      if (page.destination === 'index.html') {
        if (!innerPages || node.needs?.length !== innerPages) return
        lines.push('已保存 index.html 和 ' + innerPages + ' 个独立内页')
      } else innerPages++
      continue
    }
    const file = plannedWorkflowProduct(definition, node)?.file
    const result = workflowOutputValue(state, node.id, sources) as {
      kind?: string; data?: { status?: string; text?: string; nextOffset?: number; truncated?: boolean
        snapshot?: { candidateComplete?: boolean; artifacts?: { name: string }[] } }
    } | undefined
    const table = savedTable(node, result)
    // A workbook can be both a requested deliverable and the basis for the document.
    if (!file && !table && consumed.has(node.id)) continue
    if (result?.kind !== 'read') return
    const pdf = savedPdf(state, node, result)
    const image = savedImageExport(node, result)
    if (node.kind === 'host' && result.data?.text) lines.push(result.data.text)
    else if (table) lines.push('已保存 ' + table.name, ...table.issues)
    else if (image) lines.push('已另存 ' + image.destination)
    else if (pdf) lines.push(`已保存 ${pdf.destination}，共 ${pdf.pages} 页。采用了 ${pdf.used.join('、')}。`)
    else if (file && result.data?.status === 'written') lines.push('已保存 ' + file)
    else if (explicitSelection && node.kind === 'worker' && node.singlePass && node.product
      && result.data?.status === 'ready' && result.data.snapshot?.candidateComplete === true
      && result.data.snapshot.artifacts?.some(a => a.name === node.product!.file))
      lines.push('已生成候选 ' + (node.label || node.product.file) + '，未保存到工作区。')
    else if (node.kind === 'worker' && !node.product && result.data?.text?.trim()
      && result.data.nextOffset === undefined && !result.data.truncated) lines.push(result.data.text)
    else return
  }
  return lines.join('\n\n')
}
