import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { officeFileFormat } from '../../../core/tools/AgentFileTools'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { ModelChatMessage, ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ModelToolCall, ToolResult } from '../../../shared/workbench/tools'

function options(tools: readonly ModelToolDefinition[]) {
  if (!tools.some(t => t.name === 'file.read')) return
  const search = tools.some(t => t.name === 'file.grep')
  const directory = tools.some(t => t.name === 'file.list')
  const text = z.string().min(1)
  const schema = z.strictObject({
    from: text.optional(),
    ...(search && { find: z.array(text).nonempty().optional() }),
    range: z.array(z.number().int().nonnegative()).min(1).max(2).optional(),
  })
  return { search, directory, schema }
}

export function authorRead(tools: readonly ModelToolDefinition[]): ModelToolDefinition | undefined {
  const choices = options(tools)
  if (!choices) return
  const { search, directory, schema } = choices
  const { $schema, ...inputSchema } = z.toJSONSchema(schema)
  return { name: 'read', inputSchema: inputSchema as ModelJsonObject,
    description: '读当前有效稿。from 给路径、已提供的引用' + (directory ? '或目录（. 为根）' : '')
      + '，已绑定稿可省。续读只传 from=nextCursor。' + (search ? 'find 取字面命中附近。' : '') + 'range 为 UTF-16 起止位置，从 0 起，不含终点，终点可省。HTML 路径按原文计。' }
}

type ReadContext = {
  root?: string
  bound?: string
  targets: ReadonlySet<string>
  materials?: ReadonlySet<string>
  cursors?: ReadonlyMap<string, ModelToolCall>
}

export type AuthorExcerpt = { path: string; version: string; text: string; offset: number }

// A tool journal can hold the entire source even when its message contained
// only an index. Only text actually received can establish an edit basis.
export function receivedFileText(tool: ExecutionToolRecord, messages: readonly ModelChatMessage[]) {
  if (tool.call.name !== 'file.read' || tool.result?.kind !== 'read' || !tool.providerCallId) return
  const part = tool.result.data as Partial<AuthorExcerpt> & {
    truncated?: boolean; total?: number; view?: string; authoring?: unknown
  } | undefined
  if (typeof part?.version !== 'string' || typeof part.text !== 'string') return
  const content = messages.findLast(m => m.role === 'tool' && m.tool_call_id === tool.providerCallId)?.content
  if (typeof content !== 'string') return
  try {
    const sent = JSON.parse(content)?.data
    if (sent?.version === part.version && sent.text === part.text) return { ...part, text: part.text, version: part.version }
  } catch { /* A summary is not a read receipt. */ }
}

export function readPassages(file: string, tools: readonly ExecutionToolRecord[], messages: readonly ModelChatMessage[]) {
  const passages: AuthorExcerpt[] = []
  let version: string | undefined
  for (let i = tools.length - 1; i >= 0; i--) {
    const part = receivedFileText(tools[i]!, messages)
    if (typeof part?.path !== 'string' || path.relative(file, part.path)) continue
    version ??= part.version
    if (part.version !== version) break
    // Author views can omit playback records, changing raw coordinates.
    if (part.view === 'author' && (part.authoring || part.offset !== 0)) continue
    if (part.offset !== undefined && Number.isSafeInteger(part.offset))
      passages.push({ path: part.path, version, text: part.text, offset: part.offset })
  }
  return passages
}

// Only a raw range sent in full can replace the old literal in a later patch.
export function offerExcerpt(tool: ExecutionToolRecord, projected?: ToolResult) {
  if (tool.call.name !== 'file.read' || projected?.kind !== 'read' || tool.result?.kind !== 'read') return
  const query = tool.call.input as { path?: string; offset?: number; limit?: number } | null
  const part = tool.result.data as AuthorExcerpt & { view?: string }
  if (query?.path && query.offset !== undefined && query.limit && part?.path && part.version && part.view !== 'author'
    && part.offset === query.offset && part.text?.length === query.limit && (projected.data as AuthorExcerpt)?.text === part.text) {
    Object.assign(part, { ref: tool.callId })
    Object.assign(projected.data as object, { ref: tool.callId })
  }
}

/** A cursor belongs to its original read, including the query and view.
 * The file service or document gateway still checks the run and version. */
export function authorReadReceipts(tools: readonly ExecutionToolRecord[]) {
  const targets = new Set<string>(), cursors = new Map<string, ModelToolCall>()
  const excerpts = new Map<string, AuthorExcerpt>()
  for (const { callId, call, result } of tools) {
    if (result?.kind === 'document-operation' && result.currentText) targets.add(result.currentText.writableTarget)
    if (result?.kind !== 'read') continue
    const data = result.data as { target?: unknown; nextCursor?: unknown } | undefined
    if (typeof data?.target === 'string') targets.add(data.target)
    const part = result.data as AuthorExcerpt & { ref?: string }
    if (call.name === 'file.read' && part?.ref === callId) excerpts.set(callId, part)
    const cursor = result.nextCursor ?? data?.nextCursor
    if (typeof cursor === 'string' && ['file.read', 'file.grep', 'file.list'].includes(call.name)) cursors.set(cursor, call)
  }
  return { targets, cursors, excerpts }
}

export async function resolveAuthorRead(input: unknown, tools: readonly ModelToolDefinition[], context: ReadContext): Promise<ModelToolCall> {
  const choices = options(tools)
  if (!choices) throw new Error('当前未提供读取能力。')
  const { from = context.bound, find, range } = choices.schema.parse(input)
  if (!from) throw new Error('当前没有绑定稿，请指定 from。')
  const read = (name: string, input: object) => {
    if (!tools.some(t => t.name === name)) throw new Error('当前没有对应的读取能力。')
    return { name, input }
  }
  const previous = context.cursors?.get(from)
  if (previous) {
    if (range || find) throw new Error('续读时只需将 nextCursor 传给 from。')
    const { offset, ...source } = previous.input as Record<string, unknown>
    return read(previous.name, { ...source, cursor: from })
  }
  const [offset = 0, end] = range ?? []
  if (end !== undefined && end <= offset) throw new Error('range 终点须大于起点。')
  const target = context.targets.has(from), material = context.materials?.has(from)
  const source = target ? { target: from } : material ? { source: 'material', sourceId: from } : { path: from }
  if (find) {
    if (range && (!target || end !== undefined)) throw new Error('请分别使用 find 定位和 range 读原文。')
    return read('file.grep', { ...source, query: find, ...(range && { offset }) })
  }
  if (!target && !material) {
    // Only classify the requested path. No directory listing or file content
    // is read here. The native service resolves and authorizes it at use time.
    const file = context.root && path.resolve(context.root, from)
    if (from === '.' || file && context.root && isInsideRoot(context.root, file)
      && await lstat(file).then(stat => stat.isDirectory(), () => false)) {
      if (range) throw new Error('目录请按 nextCursor 续读。')
      return read('file.list', source)
    }
    if (officeFileFormat({ path: from })) {
      if (range) throw new Error('Office 原件请先用 from 打开，按对象读取。')
      return read('file.read', { ...source, detail: 'object' })
    }
  }
  // The preview of a long HTML file ends at a raw offset. Author views can
  // omit replay scripts or decode an embedded page, shifting that position.
  const raw = range && 'path' in source && /\.html?$/i.test(from)
  return read('file.read', { ...source, ...(raw && { view: 'raw' }),
    ...(range && { offset }), ...(end !== undefined && { limit: end - offset }) })
}
