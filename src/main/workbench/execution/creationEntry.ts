import { z } from 'zod'
import { viewCheckInputSchema } from '../../../core/tools/ViewActionTools'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { WorkflowPlan } from '../../../core/tools/WorkflowIntent'

// Refer to the existing action vocabulary on this same menu. No second copy
// of the click, input and gesture schemas is sent with every patch.
export function withRevisionDelivery(tool: ModelToolDefinition, interactive: boolean, canExport = false): ModelToolDefinition {
  if (tool.name !== 'file.patch') return tool
  const check = { type: 'object', properties: { steps: { type: 'array', items: { type: 'object' } },
    viewport: { type: 'object' }, frames: { type: 'object' } }, required: ['steps'], additionalProperties: false }
  return { ...tool, description: tool.description +
    ' 可同一轮按文件分别调用 file.patch，各按自己的版本修改。仅在要求保存原件时，在最后一项设 deliver:true，保存本批修改与入口并回看。省略沿用普通编辑。' +
    (canExport ? ' 明确要求独立网页时可同时给 destination（输出 .html 路径），导出同版后检查交付页。' : '') +
    (interactive ? ' 可随 deliver:true 附 check，沿用 view.check 的 steps 和可选 viewport、frames，按 label 在保存版实测。' : ''),
    inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties as ModelJsonObject,
      deliver: { type: 'boolean' }, ...(canExport && { destination: { type: 'string' } }), ...(interactive && { check }) } } }
}

/** A revision can change every handle. Only accept fresh named actions on
 * the saved entry, never a supplied project, target or previous capture. */
export function revisionCheck(check: unknown, path: string) {
  if (!check || typeof check !== 'object' || Object.keys(check).some(k => !['steps', 'viewport', 'frames'].includes(k))) return
  const result = viewCheckInputSchema.safeParse({ ...check, path, ...(!('frames' in check) && { detail: 'state' }) })
  if (result.success && result.data.steps.every(step => 'label' in step.target)) return result.data
}

// A projection of the existing plan for native text deliveries. Paths also
// name dependencies. The graph compiler still owns paths, cycles and writes.
const materials = z.array(z.string()).optional()
const files = z.object({
  files: z.array(z.object({
    path: z.string(), task: z.string(), after: z.array(z.string()).optional(),
    materials,
  }).strict()).min(1),
  materials,
  shared: z.string().optional(),
  finish: z.boolean().optional(),
}).strict()

export const creationEntry: ModelToolDefinition = {
  name: 'workflow',
  description: '逻辑、画面等可一起安排，软件并行生成独立文件。files 各写相对路径 path 和任务 task。after 只列实际依赖的流程文件路径，软件传原件。shared 简述共同约定，不必复述源码。各作者收到本轮原话，默认带文本附件和固定文本。materials 可指定已写源码等路径或附件 ID，单项可用同名字段改选，[] 只留流程依赖。仅交齐且无需后续检查或导出时设 finish:true。小文件可直接 file.write，局改用 file.patch。',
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
    tasks: request.files.map(({ path, task, after, materials }) => ({
      name: path, task, ...(after?.length ? { after } : {}), materials, output: { path, format: 'text' },
    })),
  }
  return { action: 'start' as const, plan }
}
