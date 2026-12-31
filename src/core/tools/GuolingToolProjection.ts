import { createHash } from 'node:crypto'
import type { ModelToolDefinition } from '../../shared/workbench/modelProvider'

export type NodeToolProfile = 'main-session' | 'author' | 'local-explore' | 'open-agent'
export type CodexDynamicToolSpec = Pick<ModelToolDefinition, 'name' | 'description' | 'inputSchema'>

export interface GuolingToolProjection {
  readonly profile: NodeToolProfile
  readonly admittedNames: ReadonlySet<string>
  readonly apiTools: readonly ModelToolDefinition[]
  readonly codexDynamicTools: readonly CodexDynamicToolSpec[]
  readonly mcpAllowList: readonly string[]
  readonly digest: string
}

/** The node already selected these tools. Keep its wire order, canonicalize only the cache key. */
export function projectNodeTools(tools: readonly ModelToolDefinition[], profile: NodeToolProfile): GuolingToolProjection {
  const codexDynamicTools = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
  const mcpAllowList = tools.map(tool => tool.name)
  const sorted = [...codexDynamicTools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const canonical = JSON.stringify(sorted, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
  return { profile, admittedNames: new Set(mcpAllowList), apiTools: tools, codexDynamicTools, mcpAllowList,
    digest: createHash('sha256').update(canonical).digest('hex') }
}

export class ToolNotAdmittedError extends Error {
  readonly code = 'TOOL_NOT_ADMITTED'
  constructor(readonly profile: NodeToolProfile, readonly toolName: string) {
    super(`节点 ${profile} 未准入工具 ${toolName}`)
    this.name = 'ToolNotAdmittedError'
  }
}

export function assertToolAdmitted(projection: GuolingToolProjection, toolName: string): void {
  if (!projection.admittedNames.has(toolName)) throw new ToolNotAdmittedError(projection.profile, toolName)
}
