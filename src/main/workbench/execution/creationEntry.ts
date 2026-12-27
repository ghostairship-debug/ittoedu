import path from 'node:path'
import { z } from 'zod'
import { savedFilePath } from '../../../core/tools/modelToolResult'
import { viewCheckInputSchema } from '../../../core/tools/ViewActionTools'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { WorkflowPlan } from '../../../core/tools/WorkflowIntent'

/** The author chooses an output here. The entry itself must come from the
 * subsequent successful write receipts, never a path inferred from the brief. */
export function creationDestination(input: object, tool: ModelToolDefinition, root?: string | null): string {
  const fields = tool.inputSchema.properties as ModelJsonObject
  const { mode, path: file, content, destination, source } = input as Record<string, unknown>
  if (!fields?.destination || !root || mode !== 'create' || typeof file !== 'string' || !file
    || typeof content !== 'string' || 'from' in input || 'project' in input || source !== undefined && source !== 'workspace'
    || 'original' in input && input.original === true)
    throw new Error('随稿导出需要有导出权限，并用 path 和 content 新建工作区文件。')
  if (typeof destination !== 'string' || !/\.html?$/i.test(destination)
    || normalizeWorkspacePath(path.resolve(root, destination)) === normalizeWorkspacePath(path.resolve(root, file)))
    throw new Error('离线网页需要独立于原件的 .html 输出路径。')
  return destination
}

// Refer to the existing action vocabulary on this same menu. No second copy
// of the click, input and gesture schemas is sent with every patch.
export function withRevisionDelivery(tool: ModelToolDefinition, interactive: boolean, canExport = false): ModelToolDefinition {
  if (tool.name !== 'file.patch') return tool
  const fields = tool.inputSchema.properties as ModelJsonObject
  if (fields?.deliver && (!canExport || fields.destination) && (!interactive || fields.check)) return tool
  const check = { type: 'object', properties: { steps: { type: 'array', items: { type: 'object' } },
    viewport: { type: 'object' }, frames: { type: 'object' } }, required: ['steps'], additionalProperties: false }
  return { ...tool, description: tool.description +
    (fields?.deliver ? '' :
      ' 可同轮写多个文件。需保存时，在入口或其关联文件的任一补丁设一次 deliver:true，整批执行后保存关联修改与入口并回看。省略沿用普通编辑。') +
    (canExport && !fields?.destination ? ' 要求独立网页时可同时给 destination（输出 .html 路径），导出同版后检查交付页。' : '') +
    (interactive && !fields?.check ? ' 可随 deliver:true 附 check，沿用 view.check 的 steps 和可选 viewport、frames，按 label 在保存版实测。' : ''),
    inputSchema: { ...tool.inputSchema, properties: { ...fields,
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
  description: '软件并行生成独立文件。files 各给相对路径 path 和任务 task。after 列所需的本轮已写或流程文件路径，自动传原件。shared 只补共同约定。原话必带，默认带固定文本和文本附件。materials 可整体或逐项改选路径或附件 ID，[] 不带额外材料。仅无需后续处理时设 finish:true。',
  inputSchema: z.toJSONSchema(files) as ModelToolDefinition['inputSchema'],
}

export function withCreationEntry(entry: ModelToolDefinition, recipe?: ModelToolDefinition): ModelToolDefinition {
  return recipe ? { name: entry.name, description: entry.description + recipe.description,
    inputSchema: { type: 'object', anyOf: [entry.inputSchema, recipe.inputSchema] } } : entry
}

export function creationPlan(input: unknown, instructions: string[], pinned: string[], record: ExecutionRunRecord) {
  const request = files.parse(input)
  // A direct write can precede this call in the same response. Resolve
  // only acknowledged paths, never a workspace lookup for a missing task.
  // The regular material reader freezes the current draft, not the old call body.
  const root = record.input.workspaceRoot
  const written = new Map<string, string>()
  if (root) {
    for (const tool of record.tools) {
      if (tool.origin || tool.call.name !== 'file.write') continue
      const file = savedFilePath(tool)
      if (file && isInsideRoot(root, file))
        written.set(normalizeWorkspacePath(file), path.relative(root, file).split(path.sep).join('/'))
    }
    // A named task still goes through the compiler, including cycles and appends.
    for (const file of request.files) written.delete(normalizeWorkspacePath(path.resolve(root, file.path)))
    for (const node of record.workflow?.definition.nodes ?? []) {
      if (node.kind === 'worker' && node.label) written.delete(normalizeWorkspacePath(path.resolve(root, node.label)))
    }
  }
  const common = request.materials ?? pinned
  const plan: WorkflowPlan = {
    shared: [...instructions, request.shared].filter(Boolean).join('\n'),
    materials: common,
    tasks: request.files.map(file => {
      const after: string[] = [], sources: string[] = []
      for (const dependency of file.after ?? []) {
        const saved = root && written.get(normalizeWorkspacePath(path.resolve(root, dependency)))
        if (saved) sources.push(saved)
        else after.push(dependency)
      }
      return { name: file.path, task: file.task, ...(after.length ? { after } : {}),
        materials: sources.length ? [...(file.materials ?? common), ...sources] : file.materials,
        output: { path: file.path, format: 'text' } }
    }),
  }
  return { action: 'start' as const, plan }
}
