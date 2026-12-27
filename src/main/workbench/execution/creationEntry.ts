import path from 'node:path'
import { z } from 'zod'
import { savedFilePath } from '../../../core/tools/modelToolResult'
import { deliveryCheck, deliveryCheckHint, finishDeliveryHint, pagePreviewChoices } from '../../../core/tools/ordinaryTools'
import { viewCheckInputSchema } from '../../../core/tools/ViewActionTools'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { WorkflowPlan } from '../../../core/tools/WorkflowIntent'
import type { DeliveryRequest } from './revisionDelivery'

/** The author chooses an output here. The entry itself must come from the
 * subsequent successful write receipts, never a path inferred from the brief. */
export function creationDestination(input: object, tool: ModelToolDefinition, root?: string | null): string | undefined {
  const fields = tool.inputSchema.properties as ModelJsonObject
  const { mode, path: file, content, destination, reuseDestination, source } = input as Record<string, unknown>
  if (!fields?.destination || reuseDestination && !fields.reuseDestination || !root || mode !== 'create' || typeof file !== 'string' || !file
    || typeof content !== 'string' || 'from' in input || 'project' in input || source !== undefined && source !== 'workspace'
    || 'original' in input && input.original === true)
    throw new Error('随稿导出需要有导出权限，并用 path 和 content 新建工作区文件。')
  if (deliveryReuse(reuseDestination, destination)) return
  if (typeof destination !== 'string' || !/\.html?$/i.test(destination)
    || normalizeWorkspacePath(path.resolve(root, destination)) === normalizeWorkspacePath(path.resolve(root, file)))
    throw new Error('离线网页需要独立于原件的 .html 输出路径。')
  return destination
}

export function deliveryReuse(reuse: unknown, destination: unknown) {
  if (reuse !== undefined && typeof reuse !== 'boolean') throw new Error('reuseDestination 仅接受布尔值。')
  if (reuse && destination !== undefined) throw new Error('destination 和 reuseDestination:true 只能选一个。')
  return reuse === true
}

/** Closing text belongs to the author's explicit finish, never to a write,
 * save or check. The engine reports it only after a settled delivery. */
export function deliveryConclusion(finish: unknown, note: unknown) {
  if (finish !== undefined && typeof finish !== 'boolean') throw new Error('finish 仅接受布尔值。')
  if (note !== undefined && (finish !== true || typeof note !== 'string'))
    throw new Error('交稿说明 note 仅适用于 finish:true，需为文本。')
  return { finish, note: note?.trim() || undefined }
}

export function creationWriteRequest(input: object, tool: ModelToolDefinition, root?: string | null):
  { write: object; delivery?: DeliveryRequest; note?: string; preview?: typeof pagePreviewChoices[number] } {
  const { destination, reuseDestination, check, note, preview, ...write } = input as Record<string, unknown>
  const fields = tool.inputSchema.properties as ModelJsonObject
  const conclusion = deliveryConclusion(write.finish, note)
  if (preview !== undefined && (!fields?.preview || write.mode !== 'create' || 'from' in write || 'project' in write))
    throw new Error('随稿画面只用于新建网页或关联文件。')
  if (note !== undefined && (write.mode !== 'create' || !fields?.note))
    throw new Error('仅新建交稿可随稿提供 note。')
  const exportPage = destination !== undefined || reuseDestination !== undefined && reuseDestination !== false
  if (check !== undefined && (!fields?.check || !exportPage))
    throw new Error('新建时的 check 需随 destination 或 reuseDestination:true 在交付页实测。')
  const delivery = exportPage
    ? { destination: creationDestination(input, tool, root), ...(reuseDestination === true && { reuseDestination: true }), check, ...conclusion }
    : undefined
  return { write, delivery, note: conclusion.note, preview: z.enum(pagePreviewChoices).optional().parse(preview) }
}

// Refer to the existing action vocabulary on this same menu. No second copy
// of the click, input and gesture schemas is sent with every patch.
export function withRevisionDelivery(tool: ModelToolDefinition, interactive: boolean, canExport = false): ModelToolDefinition {
  if (tool.name !== 'file.patch') return tool
  const fields = tool.inputSchema.properties as ModelJsonObject
  if (fields?.deliver && (!canExport || fields.reuseDestination) && (!interactive || fields.check)) return tool
  return { ...tool, description: tool.description +
    (fields?.deliver ? '' :
      ' 入口或关联文件的任一补丁设一次 deliver:true，整批后保存关联修改与入口并回看。省略沿用普通编辑。' + finishDeliveryHint) +
    (canExport && !fields?.reuseDestination ? ' 同时导出离线网页可给 destination（另一 .html 路径）或 reuseDestination:true 更新本次同入口唯一已交文件。' : '') +
    (interactive && !fields?.check ? ' 随 deliver:true ' + deliveryCheckHint : ''),
    inputSchema: { ...tool.inputSchema, properties: { ...fields,
      deliver: { type: 'boolean' }, finish: { type: 'boolean' }, note: { type: 'string' },
      ...(canExport && { destination: { type: 'string' }, reuseDestination: { type: 'boolean' } }),
      ...(interactive && { check: deliveryCheck }) } } }
}

/** A revision can change every handle. Only accept fresh named actions on
 * the saved entry, never a supplied project, target or previous capture. */
export function revisionCheck(check: unknown, path: string) {
  if (!check || typeof check !== 'object' || Object.keys(check).some(k => !['steps', 'viewport', 'frames', 'detail'].includes(k))) return
  const result = viewCheckInputSchema.safeParse({ ...(!('frames' in check) && { detail: 'final' }), ...check, path })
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
