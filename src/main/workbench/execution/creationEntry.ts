import { z } from 'zod'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { WorkflowPlan } from '../../../core/tools/WorkflowIntent'

// Bind a destination, not a brief. The same conversation model receives the
// original user message and complete sources without any tool definitions.
export const deliveryTarget = z.object({ path: z.string().min(1) }).strict()
export const fileDelivery: ModelToolDefinition = {
  name: 'file.deliver',
  description: '一次新建一份独立的源码或文稿。材料已齐且这一份即可交齐时，只给相对路径 path，下一次直接返回文件原文。果铃负责保存并试运行网页。单独调用。',
  inputSchema: z.toJSONSchema(deliveryTarget) as ModelToolDefinition['inputSchema'],
}

// A projection of the existing plan for native text deliveries. Paths also
// name dependencies. The graph compiler still owns paths, cycles and writes.
const files = z.object({
  files: z.array(z.object({
    path: z.string(), task: z.string(), after: z.array(z.string()).optional(),
  }).strict()).min(1),
  materials: z.array(z.string()).optional(),
  shared: z.string().optional(),
  finish: z.boolean().optional(),
}).strict()

export const creationEntry: ModelToolDefinition = {
  name: 'workflow',
  description: '新建一份或多份源码、文稿等文本文件。每份给相对 path 和创作任务 task，不必写正文。自动传入本轮原话、文本附件和固定文本文件，materials 可改用指定路径或附件 ID（[] 不带文件），shared 补充共识，after 指定必需的上游路径。独立项并行，材料齐时每份一次无工具生成并保存。保存后可检查、修改或追加文件。全部委托至此交齐且无需跟进时设 finish:true 直接结束。',
  inputSchema: z.toJSONSchema(files) as ModelToolDefinition['inputSchema'],
}

export function withCreationEntry(entry: ModelToolDefinition, recipe?: ModelToolDefinition): ModelToolDefinition {
  return recipe ? { name: entry.name, description: entry.description + recipe.description,
    inputSchema: { type: 'object', anyOf: [entry.inputSchema, recipe.inputSchema] } } : entry
}

export function creationPlan(input: unknown, instructions: string[], pinned: string[]) {
  const request = files.parse(input)
  const plan: WorkflowPlan = {
    shared: [...instructions, request.shared].filter(Boolean).join('\n'),
    materials: request.materials ?? pinned,
    tasks: request.files.map(({ path, task, after }) => ({
      name: path, task, ...(after?.length ? { after } : {}), output: { path, format: 'text' },
    })),
  }
  return { action: 'start' as const, plan }
}
