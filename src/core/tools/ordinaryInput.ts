import { z } from 'zod'
import { agentFileSchemas } from './AgentFileTools'
import { documentExportInputSchema, fileSaveInputSchema } from './DocumentDeliveryTools'
import { hostArtifactSaveSchema } from './HostArtifactTools'
import { viewCheckInputSchema } from './ViewActionTools'
import { viewObserveInputSchema } from '../../shared/workbench/viewObservation'
import { computeRunSchema, localRunSchema, parseJobCancellation } from './ordinaryJobs'
import { ordinaryProjectSchemas, parseOrdinaryProjectInput } from './ordinaryProject'
import { compactToolInputError } from './ToolInputDiagnostic'
import { filePatchEdit, filePatchEdits } from './textPatchMatch'
import { webReadSchemas } from './WebReadInput'
import { isOrdinaryTool } from './ordinaryTools'

const imageDraft = z.strictObject({ mode: z.literal('create'), kind: z.literal('image'), prompt: z.string().min(1),
  references: z.array(z.string().min(1)).min(1).optional() })

/** An explicit service intent is journaled as the actual external action before
 * admission. No file path, content or local write permission can trigger it. */
export function ordinaryExternalCall(name: string, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  if ('source' in input && input.source === 'web') {
    const { source, ...request } = input
    if (name === 'file.grep') return { name: 'web.search', input: webReadSchemas['web.search'].parse(request) } as const
    if (name === 'file.read') return { name: 'web.open', input: webReadSchemas['web.open'].parse(request) } as const
    throw new Error('网页来源只支持搜索和读取')
  }
  if (name === 'file.write' && 'kind' in input && input.kind === 'image') {
    const { prompt, references } = imageDraft.parse(input)
    return references ? { name: 'image.edit', input: { prompt, references } } as const
      : { name: 'image.generate', input: { prompt } } as const
  }
}
// Status is a host-only recovery read. It is never inferred from model-authored file arguments.
export type OrdinaryExternalCall = NonNullable<ReturnType<typeof ordinaryExternalCall>>
  | { name: 'image.status'; input: { job: string } }

const target = z.string().min(1)
const identity = { target, expectedVersion: z.string().min(1).optional() }
export const targetPatch = z.union([filePatchEdit.extend(identity), filePatchEdits.extend(identity)])
// An existing target already fixes the document and range. An explicit text
// body is equivalent to the default, never a request to change file type.
export const targetWrite = z.strictObject({ ...identity, mode: z.literal('replace'), content: z.string(), kind: z.literal('text').optional() })
  .transform(({ kind: _text, ...input }) => input)
export const targetRead = agentFileSchemas['file.read'].pick({ offset: true, cursor: true, limit: true, view: true })
  .extend({ target, detail: z.enum(['semantic', 'object']).optional(), maxChars: z.number().int().positive().optional() })
  .refine(input => !input.cursor || input.offset === undefined, 'offset 和 cursor 不能同时使用')
  .transform(({ maxChars, ...input }) => maxChars === undefined ? input : { ...input, limit: input.limit ?? maxChars })
export const targetGrep = agentFileSchemas['file.grep'].pick({ query: true, limit: true, view: true })
  .extend({ target, offset: z.number().int().nonnegative().optional() })

export function ordinaryStepDetail(steps: readonly { action?: string }[]) {
  return steps.some(step => step?.action === 'drag' || step?.action === 'holdKey') ? 'auto' : 'final'
}

/** Timed frames sample the last action, including its own baseline. Explicit
 * all retains full-size pictures throughout the sequence. */
export function ordinaryCheckInput(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  const { detail, ...rest } = input as Record<string, unknown>
  if (detail === 'all') return rest
  if (detail === undefined && Array.isArray(rest.steps) && (rest.steps.length > 1 || rest.frames))
    return { ...rest, detail: ordinaryStepDetail(rest.steps) }
  return input
}

/** Validate before approval with the same parsers used by the executing owners.
 * History, attached sources and questions are resolved in their owning scope. */
export function parseOrdinaryInput(name: string, input: unknown) {
  if (!isOrdinaryTool(name)) throw new Error('此连接未提供该工具')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('工具参数应为对象')
  if (ordinaryExternalCall(name, input)) return input
  const project = 'project' in input || 'source' in input && input.source === 'project'
  switch (name) {
    case 'file.patch': {
      const schema = project ? ordinaryProjectSchemas[name] : 'target' in input ? targetPatch : agentFileSchemas[name]
      const parsed = schema.safeParse(input)
      if (!parsed.success) throw new Error(compactToolInputError(parsed.error, { name, input }).message)
      return parsed.data
    }
    case 'compute.run': case 'local.run':
      return parseJobCancellation(input) ?? (name === 'compute.run' ? computeRunSchema : localRunSchema).parse(input)
    case 'file.save': return ('source' in input ? hostArtifactSaveSchema : fileSaveInputSchema).parse(input)
    case 'document.export': return documentExportInputSchema.parse(input)
    case 'view.check': return viewCheckInputSchema.parse(input)
    case 'view.observe': return viewObserveInputSchema.parse(input)
    case 'ask_user': return input
    default:
      if (project) return parseOrdinaryProjectInput(name, input)
      if ('target' in input) {
        if (name === 'file.write') return targetWrite.parse(input)
        if (name === 'file.read') return targetRead.parse(input)
        if (name === 'file.grep') return targetGrep.parse(input)
        throw new Error('该操作需要文件路径或来源')
      }
      if (name !== 'file.write' && 'source' in input && input.source !== 'workspace') return input
      if (name === 'file.read' || name === 'file.list') {
        const parsed = agentFileSchemas[name].safeParse(input)
        if (parsed.success) return parsed.data
        const unknown = parsed.error.issues.find(issue => issue.code === 'unrecognized_keys')
        if (!unknown) throw parsed.error
        const usage = name === 'file.list'
          ? '可传 path、query、limit、cursor，重新列目录请省略 cursor。'
          : '直接传 path 读取当前稿或 Office 文件。文本续读用 cursor=nextCursor 或 offset、limit。'
        throw new Error(`工作区 ${name} 不支持 ${unknown.keys.join('、')}。${usage}`)
      }
      return agentFileSchemas[name].parse(input)
  }
}
