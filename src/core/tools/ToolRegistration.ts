import { z } from 'zod'
import type { ModelToolCall, ToolDefinition, ToolResult, ToolTarget } from '../../shared/workbench/tools'
import type { DocumentKind } from '../../shared/workbench/document'
import type { ImageRoleAvailabilitySnapshot } from '../../shared/workbench/toolPorts'
import type { ModelToolDefinition } from '../../shared/workbench/modelProvider'

export interface RunToolScope {
  kind: DocumentKind
  glxV2?: boolean
  writableTargetKinds: readonly ToolTarget['kind'][]
  wholeDocumentWritable: boolean
}
export const toolFamilies = ['layout', 'media', 'jobs', 'office', 'external'] as const
export type ToolFamily = typeof toolFamilies[number]

/** Discovery is shared by the desktop model and resident MCP. Each transport
 * supplies only definitions visible under its own current run and permission. */
export const loadToolsSchema = z.object({
  families: z.array(z.enum(toolFamilies)).max(toolFamilies.length).optional(),
  names: z.array(z.string().min(1)).optional(),
}).strict()
export const loadToolsDefinition: ModelToolDefinition = {
  name: 'tools.load',
  description: '空参数查看当前能力目录，按 names 或 families 展开具体定义。可直接调用已提供的工具。展开不增加权限，未知名称逐项诊断，有效项仍展开。',
  inputSchema: z.toJSONSchema(loadToolsSchema) as ModelToolDefinition['inputSchema'],
}

export function requestedTools<T extends { name: string }>(
  tools: readonly T[], families: ToolFamily[], names: string[],
  familyOf: (name: string) => ToolFamily | null, registered: (name: string) => boolean,
) {
  const visible = new Set(tools.map(tool => tool.name))
  const included = new Set(families)
  return {
    loaded: families.filter(family => tools.some(tool => familyOf(tool.name) === family)),
    tools: tools.filter(tool => {
      const family = familyOf(tool.name)
      return names.includes(tool.name) || !!family && included.has(family)
    }),
    unavailable: names.filter(name => !visible.has(name)).map(name => registered(name)
      ? { name, code: 'service-unavailable', message: '当前宿主服务未接通，有效工具已展开' }
      : { name, code: 'unknown-tool', message: '未注册此工具名，有效工具已展开' }),
  }
}

/** These are the existing service owners, supplied by the composition root. */
export type ToolSupportContext = Partial<Record<'componentContent' | 'images' | 'skills' | 'deliveries' | 'observations' | 'viewActions'
  | 'files' | 'office' | 'artifacts' | 'materials' | 'htmlActions' | 'pptxImport' | 'jobs' | 'compute' | 'delegation' | 'nativeDelegation' | 'acpDelegation' | 'localTools' | 'web' | 'mcp' | 'media' | 'openImages', boolean>> & {
  scopes?: readonly RunToolScope[]
  htmlElement?: boolean
  standaloneImage?: boolean
  imageRoles?: ImageRoleAvailabilitySnapshot
  workspaceImages?: boolean
  fileAccess?: 'read' | 'write'
  courseAuthoring?: boolean
  /** The existing built-in actor/file grant for workbench service tools. */
  workbenchServices?: boolean
}
export type ToolCapability = 'read' | 'write' | 'save' | 'resource'
export interface ResolvedToolTarget { documentId: string; target: ToolTarget; epoch?: string }
export interface ToolTargetResolver {
  resolveHandle(handle: string): ResolvedToolTarget | undefined
  /** Bind the original observed project path, or the task's formal project when path is omitted. */
  resolveProject(project?: string, path?: string): ResolvedToolTarget | undefined | Promise<ResolvedToolTarget | undefined>
}
type TargetResolution = ResolvedToolTarget[] | undefined
export interface ToolRegistration<Context> {
  name: string
  description: string
  inputSchema: z.ZodType
  manual: ToolDefinition['manual']
  capability: ToolCapability
  /** Equal values identify existing effects which must not replay an unresolved operation. */
  effect: string | null | ((input: unknown) => string | null)
  family?: ToolFamily | null
  /** Definition disclosure only; deferred names remain callable under the same grant. */
  exposure?: 'direct' | 'deferred'
  supports(context: ToolSupportContext): boolean
  targets(input: unknown, resolver: ToolTargetResolver): TargetResolution | Promise<TargetResolution>
  handler(context: Context, input: unknown): Promise<ToolResult>
}
export type ToolRegistrationMetadata = Omit<ToolRegistration<never>, 'handler'>

/** Attach behavior to the existing parser and descriptor, without another schema or dispatch owner. */
export function toolRegistrationFor<Context>() {
  return <Name extends string, Schema extends z.ZodType>(
    tool: { name: Name; description: string; inputSchema: Schema; manual: ToolDefinition['manual'] },
    behavior: {
      capability: ToolCapability
      effect: string | null | ((input: z.output<Schema>) => string | null)
      family?: ToolFamily | null
      exposure?: 'direct' | 'deferred'
      supports(context: ToolSupportContext): boolean
      targets(input: z.output<Schema>, resolver: ToolTargetResolver): TargetResolution | Promise<TargetResolution>
      handler(context: Context, input: z.output<Schema>): Promise<ToolResult>
    },
  ) => ({
    ...tool,
    ...behavior,
    effect: typeof behavior.effect === 'function'
      ? (input: unknown) => typeof behavior.effect === 'function' ? behavior.effect(tool.inputSchema.parse(input)) : behavior.effect
      : behavior.effect,
    callSchema: z.object({ name: z.literal(tool.name), input: tool.inputSchema }).strict(),
    targets: (input: unknown, resolver: ToolTargetResolver) => behavior.targets(tool.inputSchema.parse(input), resolver),
    handler: (context: Context, input: unknown) => behavior.handler(context, tool.inputSchema.parse(input)),
  })
}

export function handleToolTarget(input: { target: string }, resolver: ToolTargetResolver): TargetResolution {
  const target = resolver.resolveHandle(input.target)
  return target ? [target] : undefined
}
export async function projectToolTarget(input: { project?: string; path?: string }, resolver: ToolTargetResolver): Promise<TargetResolution> {
  const target = await resolver.resolveProject(input.project, input.path)
  return target ? [target] : undefined
}

/** An omitted run scope means the canonical catalog, rather than an empty task grant. */
export function hasRunDocument(context: ToolSupportContext, kind?: DocumentKind): boolean {
  return context.scopes === undefined || context.scopes.some(scope => !kind || scope.kind === kind)
}
export function hasRunWrite(context: ToolSupportContext, kinds: readonly ToolTarget['kind'][] = [], documentKind?: DocumentKind): boolean {
  return context.scopes === undefined || context.scopes.some(scope => (!documentKind || scope.kind === documentKind)
    && (scope.wholeDocumentWritable || kinds.some(kind => scope.writableTargetKinds.includes(kind))))
}
/** Saving current Session content is independent of the target range allowed for edits. */
export function hasRunDelivery(context: ToolSupportContext, kind?: DocumentKind): boolean {
  return context.scopes === undefined || context.scopes.some(scope => (!kind || scope.kind === kind)
    && (scope.wholeDocumentWritable || scope.writableTargetKinds.length > 0))
}
export function supportsWorkbenchService(context: ToolSupportContext, service: 'jobs' | 'compute' | 'delegation' | 'web' | 'mcp' | 'media' | 'openImages' | 'materials' | 'observations'): boolean {
  return context.workbenchServices !== false && context[service] !== false
}

/** The registry's classifications replace separate no-replay name lists. Unknown tools keep their own identity. */
export function registeredEffectNames(registrations: readonly ToolRegistrationMetadata[], call: ModelToolCall): string[] {
  const registration = registrations.find(tool => tool.name === call.name)
  if (!registration) return [call.name]
  let effect: string | null
  try { effect = typeof registration.effect === 'function' ? registration.effect(call.input) : registration.effect }
  catch { return [call.name] }
  if (effect === null) return []
  return [...registrations.filter(tool => tool.effect === effect).map(tool => tool.name), `effect:${effect}`]
}
