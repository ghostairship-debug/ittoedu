import { z } from 'zod'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { WorkflowPlan } from '../../../core/tools/WorkflowIntent'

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
  description: '新建一件或多件文本原件。每件给相对 path 和创作任务 task，不必写正文。自动传入本轮原话和固定的文本文件，materials 可改用指定路径（[] 不带文件），shared 补充共识，after 指定必需的上游路径。独立项并行，材料齐时每件一次无工具生成并保存。还要继续操作时设 finish:false。',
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
