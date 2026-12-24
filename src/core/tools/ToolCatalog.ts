import { hostToolCatalog, officeToolRegistrations } from './HostExtensions'
import { contentDependenciesSchema, textReplaceInputSchema } from './TextReplaceInput'
import { isOrdinaryTool, ordinaryToolEffectNames } from './ordinaryTools'
export { officeToolRegistration, officeToolRegistrations } from './HostExtensions'
import { htmlActionToolRegistrations } from './HtmlActionTools'
import { pptxImportRegistration } from './OfficeImportTools'
import { workbenchServiceToolCatalog } from './WorkbenchServiceTools'
import { agentFileRegistrations } from './AgentFileExtensions'
import { isAgentFileTool } from './AgentFileTools'
import { programmaticToolRegistrations } from './ProgrammaticTools'
import { projectFileTools } from './ProjectFileTools'
import { z } from 'zod'
import type { ModelToolCall, ToolDefinition, ToolResult } from '../../shared/workbench/tools'
import type { TaskCapabilityProfile } from '../../shared/workbench/taskCapabilities'
import { textFormatInputSchema } from './toolSchemas'
import { htmlPropertyPatchSchema } from '../../shared/html/sourceEditCommands'
import { handleToolTarget, hasRunDocument, hasRunWrite, registeredEffectNames,
  toolRegistrationFor, type ResolvedToolTarget, type RunToolScope, type ToolFamily, type ToolSupportContext, type ToolTargetResolver } from './ToolRegistration'
export { toolFamilies } from './ToolRegistration'
export type { RunToolScope, ToolFamily } from './ToolRegistration'

const target = z.string().min(1).max(100)
// GLX manifests share the document session's text history but are never text targets.
function sourceWrite(context: ToolSupportContext, kinds: RunToolScope['writableTargetKinds'], kind?: 'markdown' | 'text') {
  return hasRunWrite({ ...context, scopes: context.scopes?.filter(scope => !scope.glxV2) }, kinds, kind)
}
/** Bind these to the existing Gateway transaction owner. */
export interface CanonicalToolHandlers {
  mutate(call: ModelToolCall): Promise<ToolResult>
}
const registerCanonical = toolRegistrationFor<CanonicalToolHandlers>()
export const canonicalMutationTools = [
  registerCanonical({ name: 'html.update', description: '修改独立 HTML 拾取的元素。只传要改的行内样式 style、属性 attributes 或直接文字 text，软件负责合并、转义及保留子元素。style 用 CSS 属性名和值，attributes 可用字段见 editableAttributes，null 移除单项。仅当选区给出 text 时可用 text。需要重写结构时，read 读取完整选中源码后用 text.replace。',
    inputSchema: z.object({ target: target.optional().describe('省略时修改当前卡片选中的元素。'),
      style: htmlPropertyPatchSchema.optional(), attributes: htmlPropertyPatchSchema.optional(), text: z.string().optional() }).strict(),
    manual: { label: '修改网页元素', group: 'edit', targetKinds: ['markdown-range'] } },
  { capability: 'write', effect: 'document-edit', supports: context => (context.htmlElement ?? !context.scopes) && sourceWrite(context, ['markdown-range'], 'text'),
    targets: (input, resolver) => input.target ? handleToolTarget({ target: input.target }, resolver) : undefined,
    handler: (context, input) => context.mutate({ name: 'html.update', input }) }),
  registerCanonical({ name: 'text.replace', description: '替换获授权的正文、网页文字字段或精确范围，保留范围外内容。',
    inputSchema: textReplaceInputSchema, manual: { label: '替换正文', group: 'edit', targetKinds: ['markdown-range', 'html-author-field', 'text-selection'] } },
  { capability: 'write', effect: 'document-edit', supports: context => sourceWrite(context, ['markdown-range', 'html-author-field', 'text-selection']), targets: (input, resolver) => input.target ? handleToolTarget({ target: input.target }, resolver) : undefined,
    handler: (context, input) => context.mutate({ name: 'text.replace', input }) }),
  registerCanonical({ name: 'text.format', description: '给已观察且获授权的 Markdown 正文范围设置加粗、斜体、字号、字体、颜色等文字格式。只应用 style 中提供的字段，保留原文和范围外的格式。',
    inputSchema: textFormatInputSchema, manual: { label: '设置文字格式', group: 'edit', targetKinds: ['markdown-range', 'text-selection'] } },
  { capability: 'write', effect: 'document-edit', supports: context => sourceWrite(context, ['markdown-range', 'text-selection'], 'markdown'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'text.format', input }) }),
] as const
export const canonicalToolRegistrations = [...canonicalMutationTools]
export function canonicalToolRegistration(name: string) { return canonicalToolRegistrations.find(tool => tool.name === name) }
type CallSchemas<T extends readonly { callSchema: z.ZodType }[]> = { [Index in keyof T]: T[Index]['callSchema'] }
const mutationSchemas = canonicalMutationTools.map(tool => tool.callSchema) as unknown as CallSchemas<typeof canonicalMutationTools>
export const mutationCallSchema = z.discriminatedUnion('name', mutationSchemas)
export type BatchMutationCall = z.infer<typeof mutationCallSchema>
function inputAccepts(schema: z.ZodType, key: string): boolean {
  if (schema instanceof z.ZodObject) return key in schema.shape
  if (schema instanceof z.ZodUnion) return schema.options.some(option => inputAccepts(option as z.ZodType, key))
  return false
}
/** Expand only fields owned by the selected canonical parser; paths and plural targets keep their meaning. */
export const batchInputSchema = z.object({ target: target.optional(), dependsOn: contentDependenciesSchema,
  operations: z.array(z.object({ name: z.string(), input: z.record(z.string(), z.unknown()) }).strict()).min(1),
}).strict().transform((input, context) => {
  const operations = input.operations.map(call => {
    const schema = canonicalToolRegistration(call.name)?.inputSchema
    if (!schema) return call
    const fields = { ...call.input }
    if (input.target !== undefined && !Object.hasOwn(fields, 'target') && !Object.hasOwn(fields, 'path')
      && inputAccepts(schema, 'target') && !inputAccepts(schema, 'targets')) fields.target = input.target
    if (input.dependsOn !== undefined && inputAccepts(schema, 'dependsOn')) {
      // Invalid item dependencies still reach the canonical parser unchanged.
      if (fields.dependsOn === undefined || Array.isArray(fields.dependsOn))
        fields.dependsOn = [...new Set([...input.dependsOn, ...(fields.dependsOn as unknown[] | undefined ?? [])])]
    }
    return { ...call, input: fields }
  })
  const parsed = z.object({ operations: z.array(mutationCallSchema).min(1) }).strict().safeParse({ operations })
  if (!parsed.success) { for (const issue of parsed.error.issues) context.addIssue({ ...issue }); return z.NEVER }
  return parsed.data
})

export function toolEffectNames(call: ModelToolCall): string[] {
  if (isOrdinaryTool(call.name)) return ordinaryToolEffectNames(call)
  if (call.name !== 'batch') return registeredEffectNames(toolRegistrations, call)
  const parsed = batchInputSchema.safeParse(call.input)
  if (!parsed.success) return registeredEffectNames(toolRegistrations, { name: 'text.replace', input: {} })
  return [...new Set(parsed.data.operations.flatMap(operation => registeredEffectNames(toolRegistrations, operation)))]
}
/** Resolve captured targets for diagnostics/recovery; permissions and final CAS stay in the Gateway. */
export async function toolEffectTargets(call: ModelToolCall, resolver: ToolTargetResolver): Promise<ResolvedToolTarget[] | undefined> {
  const parsed = call.name === 'batch' ? batchInputSchema.safeParse(call.input) : null
  if (parsed && !parsed.success) return undefined
  const calls = parsed?.success ? parsed.data.operations : [call]
  const targets: ResolvedToolTarget[] = []
  for (const operation of calls) {
    const registration = toolRegistration(operation.name)
    if (!registration) return undefined
    try {
      const resolved = await registration.targets(operation.input, resolver)
      if (!resolved) return undefined
      targets.push(...resolved)
    } catch { return undefined }
  }
  return targets
}
/** Model discovery is a run projection; it never changes the canonical MCP catalog. */
export function selectRunToolNames(scopes: readonly RunToolScope[], options: { standaloneImage?: boolean } = {},
  context: ToolSupportContext = {}): string[] {
  const frozenContext = { ...context, scopes, standaloneImage: options.standaloneImage }
  return toolCatalog.filter(tool => tool.supports(frozenContext)).map(tool => tool.name)
}
export const toolFamilyDescriptions: Record<ToolFamily, string> = {
  layout: 'GLX 页面、原件布局、状态、镜头与数据联动', media: '图片、视频、声音与图像生成',
  jobs: '受限计算、子任务协作与作业状态、等待、日志和取消', office: 'Word、Excel、PowerPoint 原格式内容创建、读取和局部编辑；软件组装与保存',
  external: '公开网页搜索与读取、已授权外部 MCP 工具和资源；配置及调用权限以真实回执为准',
}
/** Describe connected registered capabilities; execution still enforces the run's frozen grant. */
export function describeToolFamily(family: ToolFamily, allowedNames: readonly string[], _scopes: readonly RunToolScope[] = []): string {
  const names = allowedNames.filter(name => toolRegistration(name)?.family === family)
  return `${toolFamilyDescriptions[family]}。可用工具：${names.join('、')}。具体参数见已加载的工具定义，正文与原件按授权路径读取。`
}
export function familyOfTool(name: string): ToolFamily | null { return toolRegistration(name)?.family ?? null }
export type InitialToolProfile = TaskCapabilityProfile | 'text' | 'content-edit' | 'glx-page' | 'workflow-html'
const workflowHtmlTools = new Set(['file.read', 'file.write', 'file.patch', 'view.observe', 'view.check', 'file.list', 'tools.load'])
/** Classification of registered capabilities, never of a user's words or of permission. */
export function toolCapabilityProfile(name: string): TaskCapabilityProfile {
  const registration = toolRegistration(name)
  return registration?.family ? familyCapabilityProfile(registration.family) : 'general'
}
export function familyCapabilityProfile(family: ToolFamily): TaskCapabilityProfile {
  return family === 'office' ? 'office' : family === 'layout' ? 'glx' : 'general'
}
export function isFocusedToolProfile(profile: InitialToolProfile): boolean {
  return profile === 'text' || profile === 'content-edit'
}
/** Engine and MCP supply their own connected host tools, outside the document catalog. */
export function initialHostToolVisible(name: string, profile: InitialToolProfile): boolean {
  if (profile === 'workflow-html') return workflowHtmlTools.has(name)
  if (name === 'file.versions' || name === 'file.archive') return false
  if (isFocusedToolProfile(profile) && (name === 'workflow' || isAgentFileTool(name))) return name === 'file.read'
  const capability = toolCapabilityProfile(name)
  return capability === 'general' || capability === profile
}
export function visibleRunToolNames(allowed: readonly string[], loadedFamilies: ReadonlySet<ToolFamily>, profile: InitialToolProfile = 'general', loadedNames: ReadonlySet<string> = new Set()): string[] {
  const core = new Set(['read', 'inspect', 'listChildren', 'text.replace', 'text.format', 'html.update'])
  return allowed.filter(name => {
    const registration = toolRegistration(name)
    const exposure = registration && 'exposure' in registration ? registration.exposure : undefined
    if (!registration) return false
    if (loadedNames.has(name) || registration.family && loadedFamilies.has(registration.family)) return true
    if (profile === 'workflow-html') return workflowHtmlTools.has(name)
    const capabilityProfile = toolCapabilityProfile(name)
    if (capabilityProfile === 'office') return profile === 'office'
    if (capabilityProfile === 'glx') return profile === 'glx' && exposure === 'direct'
    if (isFocusedToolProfile(profile)) return core.has(name) || name === 'delegate.agent'
    if (registration.family === 'jobs' || registration.family === 'external') return true
    return core.has(name) || !registration.family && exposure !== 'deferred' || exposure === 'direct'
  })
}
const page = { target, state: z.string().min(1).nullable().optional().describe('页面命名状态的身份，null 读取全部原件。'), cursor: z.string().min(1).optional(), limit: z.number().int().min(1).optional() }
const readableKinds: ToolDefinition['manual']['targetKinds'] = ['document', 'markdown-range', 'html-author-field', 'text-selection', 'course-surface']
/** These callbacks bind the existing Gateway readers, service owners and single batch transaction. */
export interface GatewayToolHandlers {
  readTarget(name: 'read' | 'inspect' | 'listChildren', input: { target: string; detail?: 'semantic' | 'object'; state?: string | null; cursor?: string; limit?: number }): Promise<ToolResult>
}
const registerGateway = toolRegistrationFor<GatewayToolHandlers>()
export const gatewayToolRegistrations = [
  registerGateway({ name: 'read', description: '直接读取已知目标的语义正文，省略detail不附工程目录或源码；detail=object显式读取完整目标属性。返回 data.target 对应本次读取的当前基线。nextCursor 续读仍配原调用的 target。本任务已回执的修改由软件续接既有目标，目标未改变、未冲突时不需为每次操作重读或刷新句柄；外部修改仍明确冲突。', inputSchema: z.object({ ...page, detail: z.enum(['semantic', 'object']).optional() }).strict(), manual: { label: '读取', group: 'read', targetKinds: readableKinds } },
    { capability: 'read', effect: null, supports: context => hasRunDocument(context), targets: handleToolTarget,
      handler: (context, input) => context.readTarget('read', input) }),
  registerGateway({ name: 'inspect', description: '读取目标类型、可用操作及小范围摘要；返回 data.target 对应本次读取的当前基线。本任务已回执的修改由软件续接既有目标，目标未改变、未冲突时不需逐对象重新遍历或刷新句柄；外部修改仍明确冲突。', inputSchema: z.object({ target, state: page.state }).strict(), manual: { label: '检查目标', group: 'read', targetKinds: readableKinds } },
    { capability: 'read', effect: null, supports: context => hasRunDocument(context), targets: handleToolTarget,
      handler: (context, input) => context.readTarget('inspect', input) }),
  registerGateway({ name: 'listChildren', description: '分页列出文档或页面的直接子项，取得权限范围内的目标句柄。', inputSchema: z.object(page).strict(), manual: { label: '列出子项', group: 'read', targetKinds: ['document', 'course-surface'] } },
    { capability: 'read', effect: null, supports: context => hasRunDocument(context), targets: handleToolTarget,
      handler: (context, input) => context.readTarget('listChildren', input) }),
] as const
export function gatewayToolRegistration(name: string) { return gatewayToolRegistrations.find(tool => tool.name === name) }
/** One item owns each current tool's parser, support, effects, targets and actual owner handler. */
export const toolCatalog = [...hostToolCatalog, ...workbenchServiceToolCatalog, ...projectFileTools, ...gatewayToolRegistrations, ...canonicalMutationTools,
  ...officeToolRegistrations, ...htmlActionToolRegistrations, pptxImportRegistration]
export const toolRegistrations = [...toolCatalog, ...agentFileRegistrations, ...programmaticToolRegistrations]
export function toolRegistration(name: string) { return toolRegistrations.find(tool => tool.name === name) }
/** Model and MCP schemas are projected from the actual canonical parsers. */
function compactSchemaUnions(schema: Record<string, any>): void {
  // Merge only disjoint literal-tagged variants with otherwise identical
  // constraints. Runtime Zod parsers and the accepted parameter set stay intact.
  for (const key of ['properties', 'patternProperties', '$defs', 'dependentSchemas'])
    for (const child of Object.values(schema[key] ?? {}))
      if (child && typeof child === 'object') compactSchemaUnions(child as Record<string, any>)
  for (const key of ['oneOf', 'anyOf', 'allOf', 'prefixItems']) for (const child of schema[key] ?? [])
    if (child && typeof child === 'object') compactSchemaUnions(child)
  for (const key of ['items', 'additionalProperties', 'unevaluatedProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames'])
    if (schema[key] && typeof schema[key] === 'object') compactSchemaUnions(schema[key])
  for (const union of ['oneOf', 'anyOf']) {
    if (!Array.isArray(schema[union])) continue
    const groups = new Map<string, { discriminator: string; items: Record<string, any>[] }>()
    for (const variant of schema[union]) {
      if (variant.type !== 'object') continue
      for (const discriminator of ['type', 'kind']) {
        const value = variant.properties?.[discriminator]
        if (value?.type !== 'string' || typeof value.const !== 'string' || !variant.required?.includes(discriminator)
          || Object.keys(value).some(key => key !== 'type' && key !== 'const')) continue
        const shape = { ...variant, properties: { ...variant.properties, [discriminator]: { type: 'string' } } }
        const key = discriminator + JSON.stringify(shape), group = groups.get(key) ?? { discriminator, items: [] }
        group.items.push(variant); groups.set(key, group)
        break
      }
    }
    for (const { discriminator, items } of groups.values()) {
      const values = items.map(item => item.properties[discriminator].const)
      if (items.length < 2 || new Set(values).size !== values.length) continue
      const first = items[0]!
      first.properties[discriminator] = { type: 'string', enum: values }
      schema[union] = schema[union].filter((item: Record<string, any>) => item === first || !items.includes(item))
    }
  }
}
export function describeInput(inputSchema: z.ZodType): Record<string, unknown> {
  const schema = z.toJSONSchema(inputSchema, { io: 'input', reused: 'ref' })
  compactSchemaUnions(schema)
  const variants = schema.oneOf ?? schema.anyOf
  const isObject = (value: unknown) => {
    if (!value || typeof value !== 'object') return false
    const variant = value as { type?: string; $ref?: string }
    if (variant.type === 'object') return true
    const name = variant.$ref?.startsWith('#/$defs/') ? variant.$ref.slice('#/$defs/'.length) : undefined
    return name !== undefined && schema.$defs?.[name]?.type === 'object'
  }
  if (schema.type === undefined && Array.isArray(variants)
    && variants.every(isObject)) schema.type = 'object'
  return schema
}
function definition(tool: typeof toolRegistrations[number]): ToolDefinition {
  return { name: tool.name, description: tool.description, schema: describeInput(tool.inputSchema), manual: structuredClone(tool.manual) }
}
export function describeTools(names?: readonly string[]): ToolDefinition[] {
  return toolCatalog.filter(tool => !names || names.includes(tool.name)).map(definition)
}
export function describeExtensionTools(): ToolDefinition[] {
  return toolRegistrations.map(definition)
}
