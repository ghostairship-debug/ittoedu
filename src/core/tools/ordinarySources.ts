import { z } from 'zod'
import type { TaskCapabilitySelection } from '../../shared/workbench/taskCapabilities'
import type { SkillReadResult } from '../../shared/workbench/toolPorts'
import type { ToolResult } from '../../shared/workbench/tools'
import type { HostToolCoordinator } from './HostToolServices'
import { literalTextMatches } from './literalTextSearch'
import { MODEL_DELIVERY_BYTES, modelTextEnd } from './modelDeliveryBudget'

type SourceHost = Pick<HostToolCoordinator, 'readMaterial' | 'readSkill' | 'listSkills' | 'listMcpResources' | 'readMcpResource'>
type FileRead = 'file.list' | 'file.read' | 'file.grep'
type SkillPage = Extract<SkillReadResult, { status: 'read' }>

export function isOrdinarySource(input: Record<string, unknown>): boolean {
  return input.source === 'material' || input.source === 'skill' || input.source === 'mcp'
}

const page = z.object({ offset: z.number().int().nonnegative().default(0), limit: z.number().int().positive().optional() })
const term = z.string().min(1)
const search = page.extend({ query: z.union([term, z.array(term).nonempty()]) })

function directory<T extends { name?: string; sourceId: string }>(entries: T[], input: Record<string, unknown>) {
  const { offset, limit = 30, query } = page.extend({ query: z.string().optional() }).parse(input)
  const items = query ? entries.filter(item => (item.name ?? item.sourceId).toLowerCase().includes(query.toLowerCase())) : entries
  const end = offset + limit
  return { entries: items.slice(offset, end), total: items.length, offset, truncated: end < items.length,
    ...(end < items.length ? { nextOffset: end } : {}) }
}

export function grepText(text: string, input: Record<string, unknown>, skill = false) {
  const { query, offset, limit = 20 } = search.parse(input)
  // Page all terms beginning at the same position together, so an offset alone can resume the search.
  const found = literalTextMatches(text, query, { offset: skill ? 0 : offset, limit: limit + (Array.isArray(query) ? query.length : 1) })
  const hits = found.matches
  let count = Math.min(limit, hits.length)
  while (count < hits.length && hits[count]!.offset === hits[count - 1]!.offset) count++
  const next = hits[count]?.offset
  if (!skill) return { matches: hits.slice(0, count), truncated: next !== undefined, ...(next !== undefined && { nextOffset: next }) }
  // The Skill service already applied the initial offset and uses graphemes for read positions.
  const units = new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)[Symbol.iterator]()
  let index = offset, unit = units.next()
  const position = (at: number) => {
    while (!unit.done && unit.value.index + unit.value.segment.length <= at) { unit = units.next(); index++ }
    return index
  }
  return { offsetUnit: 'grapheme', truncated: next !== undefined, matches: hits.slice(0, count).map(hit =>
    ({ offset: position(hit.offset), excerpt: hit.excerpt, query: hit.query ?? query })),
    ...(next !== undefined && { nextOffset: position(next) }) }
}

/** Source owners check the active run and its existing grants. No file or document write target is created here. */
export async function readOrdinarySource(host: SourceHost, runId: string, name: FileRead, input: Record<string, unknown>,
  selection?: TaskCapabilitySelection, signal?: AbortSignal): Promise<ToolResult> {
  signal?.throwIfAborted()
  const { source, sourceId, limit, ...options } = input
  if (source === 'material') {
    const identity = { ...options, attachmentId: sourceId }
    const result = name === 'file.list' ? await host.readMaterial(runId, 'material.list', { ...identity, limit })
      : name === 'file.grep' ? await host.readMaterial(runId, 'material.find', { ...identity, limit })
        : await host.readMaterial(runId, 'material.read', { ...identity, maxChars: options.maxChars ?? limit })
    signal?.throwIfAborted()
    if (result.kind !== 'read') return result
    const data = result.data as { attachmentId?: string; sources?: { attachmentId: string }[] }
    return { ...result, data: { ...data, ...(data.attachmentId && { sourceId: data.attachmentId }),
      ...(data.sources && { sources: data.sources.map(item => ({ ...item, sourceId: item.attachmentId })) }) } }
  }
  if (source === 'skill') {
    if (name === 'file.list') {
      const result = await host.listSkills(runId, { refresh: input.refresh }, selection)
      signal?.throwIfAborted()
      if (result.kind !== 'read') return result
      const data = result.data as { entries: { name: string }[] }
      return { ...result, data: { ...data, ...directory(data.entries.map(item => ({ ...item, sourceId: item.name })), input) } }
    }
    const read = (offset: unknown, version: unknown, size: unknown) =>
      host.readSkill(runId, { skill: sourceId, path: input.path, version, offset, limit: size })
    const result = await read(input.offset, input.version, name === 'file.grep' ? 64_000 : limit ?? input.maxChars)
    signal?.throwIfAborted()
    if (result.kind !== 'read') return result
    const first = result.data as SkillPage
    if (name === 'file.read') return { ...result, data: { ...first, sourceId: first.skill } }
    // A literal can straddle two service pages. Always continue the same registered file version.
    let text = first.content, next = first.nextOffset
    while (next !== undefined) {
      const part = await read(next, first.version, 64_000)
      signal?.throwIfAborted()
      if (part.kind !== 'read') return part
      const chunk = part.data as SkillPage
      text += chunk.content
      next = chunk.nextOffset
    }
    return { kind: 'read', data: { sourceId: first.skill, path: first.path, version: first.version, ...grepText(text, input, true) } }
  }
  if (source !== 'mcp') return { kind: 'error', code: 'invalid-input', message: '未知只读来源' }
  if (name === 'file.list') return { kind: 'read', data: directory(host.listMcpResources(runId)
    .map(item => ({ ...item, sourceId: item.resourceId })), input) }
  const resourceId = term.parse(sourceId).replace(/^mcp:/, '')
  const { mimeType, bytes } = await host.readMcpResource(runId, resourceId)
  signal?.throwIfAborted()
  const data = { resourceId, sourceId: resourceId, source: `mcp:${resourceId}`, mimeType, byteLength: bytes.byteLength }
  if (/^(?:text\/|application\/(?:json|xml|javascript)\b)/i.test(mimeType)) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (name === 'file.grep') return { kind: 'read', data: { ...data, ...grepText(text, input) } }
    const { offset, limit: size = 6000 } = page.parse(input)
    if (offset > text.length) throw new Error('读取位置超出资源范围')
    let end = modelTextEnd(text, offset, Math.min(text.length, offset + size), MODEL_DELIVERY_BYTES - 1024)
    if (end === offset && offset < text.length) end = Math.min(text.length, offset + 2)
    return { kind: 'read', data: { ...data, text: text.slice(offset, end), offset, total: text.length,
      truncated: end < text.length, ...(end < text.length && { nextOffset: end }) } }
  }
  if (name === 'file.grep') return { kind: 'error', code: 'no-text', message: '此资源没有可检索的文本', data }
  return { kind: 'read', data: { ...data, observation: 'host-resource-available-for-next-request' },
    ...(mimeType.startsWith('image/') && { images: [{ kind: 'image', source: 'mcp', resourceId, mimeType, byteLength: bytes.byteLength }] }) }
}
