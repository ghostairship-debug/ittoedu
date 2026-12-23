import { z } from 'zod'
import { plannedWorkflowProduct } from '../../../core/tools/WorkflowIntent'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { WorkflowState } from '../../../shared/workbench/workflow'
import { workflowCompositionSchema } from '../../../shared/workbench/workflowComposition'
import { workflowOutputValue } from './workflowExecution'

/** One stable surface regardless of the number of enabled definitions. */
export const libraryTool: ModelToolDefinition = {
  name: 'workflow',
  description: '用已启用的工作流新建成果或做分析。一次提交各件目标 goal 和类型 kind，需共用同一核查或材料时给 shared。按差异选用时才给 use。没有合适流程可直接做。修改或导出现有作品请用原工具。',
  inputSchema: z.toJSONSchema(workflowCompositionSchema) as ModelToolDefinition['inputSchema'],
}

/** No model round solely to recite a sealed result. An unfinished terminal
 * report or an open-ended research task still needs the original assistant. */
export function studioDeliveryReport(state: WorkflowState, sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const { definition } = state
  const consumed = new Set(definition.nodes.flatMap(node => node.needs ?? []))
  const lines: string[] = []
  for (const node of definition.nodes) {
    if (state.nodes[node.id]?.status !== 'succeeded') return
    if (consumed.has(node.id)) continue
    const result = workflowOutputValue(state, node.id, sources) as {
      kind?: string; data?: { status?: string; text?: string; nextOffset?: number; truncated?: boolean }
    } | undefined
    if (result?.kind !== 'read') return
    const file = plannedWorkflowProduct(definition, node)?.file
    if (file && result.data?.status === 'written') lines.push('已保存 ' + file)
    else if (node.kind === 'worker' && !node.product && result.data?.text?.trim()
      && result.data.nextOffset === undefined && !result.data.truncated) lines.push(result.data.text)
    else return
  }
  return lines.join('\n\n')
}
