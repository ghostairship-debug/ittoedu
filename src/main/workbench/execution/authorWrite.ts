import path from 'node:path'
import { z } from 'zod'
import { matchTextPatch } from '../../../core/tools/textPatchMatch'
import { mapAcknowledgedRange, type SourceSplice } from '../../../core/tools/ToolReadCoverage'
import { reanchorChanges } from '../../../core/tools/patchCorrection'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { AuthorExcerpt } from './authorRead'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ModelToolCall, ToolResult } from '../../../shared/workbench/tools'
import { deliveryConclusion } from './creationEntry'

const nonempty = z.string().min(1)
const text = z.string()
const ends = z.strictObject({ start: nonempty, end: nonempty })
const change = z.strictObject({ old: z.union([nonempty, z.strictObject({ ref: nonempty }), ends]), text: text.optional() })
const changes = z.array(change).min(1)
const placeholder = z.strictObject({ old: nonempty, text, fix: z.number().int().positive() })
const explicit = z.strictObject({ entry: nonempty, to: nonempty })

function options(tools: readonly ModelToolDefinition[]) {
  const fields = (tool: string) => tools.find(t => t.name === tool)?.inputSchema.properties as ModelJsonObject | undefined
  const write = fields('file.write'), patch = fields('file.patch')
  if (!write && !patch) return
  const page = fields('html.create')
  const exportPage = !!fields('document.export')
  const offline = !!(write?.destination || patch?.destination || exportPage)
  const reuse = !!(write?.reuseDestination || patch?.reuseDestination)
  const body = write && patch ? z.union([text, changes]) : write ? text : changes
  const destination = reuse ? z.union([nonempty, z.literal(true), explicit]) : z.union([nonempty, explicit])
  const schema = z.strictObject({
    to: nonempty.optional(), body: body.optional(), offline: destination.optional(),
    finish: z.boolean().optional(), reply: z.boolean().optional(), note: text.optional(),
  })
  return { write, patch, page, exportPage, offline, reuse, schema }
}

// A manuscript's complete source belongs to the independent author. The main
// session names a real text path, never an opaque handle with an unknown suffix.
const plainTextPath = /\.(?:[mM][dD]|[tT][xX][tT]|[jJ][sS][oO][nN]|[cC][sS][vV])$/
export const delegateManuscript = '整稿写入仅限 .md、.txt、.json、.csv 路径。网页、代码或多文件作品请用 produce 委托独立作者。'

export function authorWrite(tools: readonly ModelToolDefinition[], main = false): ModelToolDefinition | undefined {
  const choices = options(tools)
  if (!choices) return
  const { write, patch, page, exportPage, offline, reuse, schema } = choices
  const { $schema, ...inputSchema } = z.toJSONSchema(offline ? schema : schema.omit({ offline: true }))
  if (main && write) {
    // Keep the object root used by both API tools and CLI dynamic tools.
    Object.assign(inputSchema, { anyOf: [
      { required: ['to', 'body'], properties: { to: { pattern: plainTextPath.source }, body: { type: 'string' } } },
      ...(patch ? [{ required: ['body'], properties: { body: { type: 'array' } } }] : []),
      ...(offline && exportPage ? [{ required: ['offline'], not: { required: ['body'] } }] : []),
    ] })
  }
  return { name: 'write', inputSchema: inputSchema as ModelJsonObject,
    description: (write ? '交一件原文。路径只新建，替换用已读引用。' : '')
      + (patch ? '同稿局改给一组旧文和新文，已绑定可省 to。old 可用 read 的 {ref} 或已读的同段唯一首尾 {start,end}（含首尾）。' : '')
      + (page ? '单给新网页路径，下一发直交原文即结束。' : write?.original ? '单给新网页路径，下一发交原文。' : '')
      + (offline ? '随正文给 offline 路径即装配导出独立页。' + (reuse ? 'true 沿用本次目标。' : '') : '')
      + (exportPage ? '仅重导已读入口可省正文。' : '')
      + '普通稿 finish=true 才结束，可附 note。' }
}

type Submission = { call: ModelToolCall; entry?: string; offline?: string | true; finish?: boolean; reply?: boolean; note?: string }

// Show the correction in the author's own vocabulary only when a group was
// actually rejected. The professional file.patch receipt stays unchanged.
export function authorCorrection(result: ToolResult | undefined) {
  if (result?.kind !== 'error' || result.code !== 'patch-mismatch') return result
  const data = result.data as { retry?: string; failed?: number[] } | undefined
  if (!data?.retry || !data.failed?.length) return result
  return { ...result, message: result.message.split('\n同版更正')[0]
    + ' 用 write 更正，body 按上列失败顺序只给各项正确旧文 old。新文和其余项由软件保留。紧接单次失败可省 to，另有操作时用本条 retry 作 to。' }
}

// Only the immediately preceding, unambiguous rejection can supply an implicit target.
function lastRejectedWrite(history: readonly ExecutionToolRecord[]) {
  const last = history.findLast(tool => !tool.origin)
  if (last?.result?.kind !== 'error' || last.result.code !== 'patch-mismatch'
    || history.some(tool => !tool.origin && tool !== last && tool.requestId === last.requestId)) return
  return (last.result.data as { retry?: string } | undefined)?.retry
}

// A quote selects a smaller range inside an actual read. Keep its original
// coordinates and version even if identical text occurs on another page.
function quotePassage(parts: readonly AuthorExcerpt[], { start, end }: z.infer<typeof ends>) {
  let quote: AuthorExcerpt | undefined
  const open = start.replace(/\r\n/g, '\n'), close = end.replace(/\r\n/g, '\n')
  for (const part of parts) {
    const normalized = part.text.replace(/\r\n/g, '\n')
    const left = normalized.indexOf(open), right = normalized.indexOf(close)
    if (left < 0 || right < 0) continue
    if (left !== normalized.lastIndexOf(open) || right !== normalized.lastIndexOf(close))
      throw new Error('长段首尾在已读原文中不唯一。请补充能区分的原文。')
    const first = matchTextPatch(part.text, start, ''), last = matchTextPatch(part.text, end, '')
    if (last.from < first.to) continue
    const offset = part.offset + first.from, text = part.text.slice(first.from, last.to)
    if (quote && (quote.offset !== offset || quote.text !== text))
      throw new Error('读到多段符合首尾的原文，请给能区分的首尾或完整旧文。')
    quote = { ...part, offset, text }
  }
  if (!quote) throw new Error('请用同一份 read 回执内能确定一段原文的首尾，或给完整旧文。')
  return quote
}

// A quote names the original occurrence even when this turn has already
// changed the surrounding page. Do not re-search by value on the new page.
function followQuote(part: AuthorExcerpt, history: readonly ExecutionToolRecord[]) {
  const read = history.findLastIndex(tool => {
    if (tool.call.name !== 'file.read' || tool.result?.kind !== 'read') return false
    const data = tool.result.data as Partial<AuthorExcerpt>
    return data?.version === part.version && !!data.path && !path.relative(part.path, data.path)
  })
  if (read < 0) return part
  let { version } = part
  let range = { from: part.offset, to: part.offset + part.text.length }
  for (const tool of history.slice(read + 1)) {
    if (tool.call.name !== 'file.patch' || tool.result?.kind !== 'read') continue
    const data = tool.result.data as { path?: string; beforeVersion?: string; afterVersion?: string; sourceSplices?: SourceSplice[] }
    if (!data?.path || path.relative(part.path, data.path) || data.beforeVersion === data.afterVersion) continue
    if (data.beforeVersion !== version || !data.afterVersion || !data.sourceSplices) break
    range = mapAcknowledgedRange(range, data.sourceSplices, 'literal')
    version = data.afterVersion
  }
  return { ...part, version, offset: range.from }
}

/** Translate only the author's choices. The original services own version,
 * permission, location and delivery checks on the resulting native call. */
export function resolveAuthorWrite(input: unknown, tools: readonly ModelToolDefinition[],
  context: { main?: boolean; targets: ReadonlySet<string>; bound?: boolean; root?: string; excerpts?: ReadonlyMap<string, AuthorExcerpt>
    boundPath?: string; passages?: (path: string) => readonly AuthorExcerpt[]
    history?: readonly ExecutionToolRecord[] }): Submission {
  const choices = options(tools)
  if (!choices) throw new Error('当前未提供写入能力。')
  const { write, patch, page, schema } = choices
  // Previous clients occasionally appended a numbered no-op to an ordinary
  // batch. Never drop a replacement, an entire batch, or a correction target.
  if (input && typeof input === 'object' && 'body' in input && Array.isArray(input.body)
    && input.body.some(item => item && typeof item === 'object' && !('fix' in item) && typeof item.text === 'string')) {
    const body = input.body.filter(item => !(item && typeof item === 'object' && 'fix' in item
      && item.old === item.text && placeholder.safeParse(item).success))
    if (body.length !== input.body.length) input = { ...input, body }
  }
  const { to, body, offline: selected, finish, reply, note } = schema.parse(input)
  if (selected && !choices.offline) throw new Error('当前未提供离线交件。')
  const entry = typeof selected === 'object' ? selected.entry : undefined
  const offline = typeof selected === 'object' ? selected.to : selected
  const closing = deliveryConclusion(finish ?? (context.bound && Array.isArray(body) ? true : undefined), note)
  const conclusion = { ...(finish !== undefined && { finish }), ...(closing.note && { note: closing.note }) }
  const submission = { ...conclusion, ...(reply && { reply }), ...(entry && { entry }), ...(offline && { offline }) }
  const target = to && context.targets.has(to)
  if (context.main && (typeof body === 'string' && (!to || target || !plainTextPath.test(to))
    || body === undefined && !offline)) throw new Error(delegateManuscript)
  if (body === undefined) {
    if (offline) {
      if (!choices.exportPage || !(entry || to) || entry && to && entry !== to)
        throw new Error('重导需有独立页导出权限并给出唯一入口。')
      return { ...submission, entry: entry ?? to, call: { name: 'document.export',
        input: { format: 'html-offline', ...(offline !== true && { destination: offline }) } } }
    }
    if (!target && to && /\.html?$/i.test(to) && finish === undefined && note === undefined) {
      if (page) return { call: { name: 'html.create', input: { path: to } } }
      if (write?.original) return { call: { name: 'file.write', input: { mode: 'create', path: to, original: true } } }
    }
    throw new Error('只报路径请单独给新网页路径。已有稿请给正文、局改或导出目标。')
  }
  const fields = Array.isArray(body) ? patch : write
  if (offline && !(offline === true ? fields?.reuseDestination : fields?.destination))
    throw new Error('当前写入不支持随稿导出到所选目标。')
  const delivery = offline === true ? { reuseDestination: true } : offline ? { destination: offline } : {}
  if (typeof body === 'string') {
    if (!to) throw new Error('请给新件路径或已读稿件引用。')
    if (context.main && (context.boundPath && context.root && !path.relative(path.resolve(context.root, to), path.resolve(context.root, context.boundPath))
      || context.history?.some(t => t.call.name === 'file.read' && t.result?.kind === 'read'
        && (t.result.data as { path?: string })?.path === path.resolve(context.root ?? '', to)))) {
      return { ...submission, call: { name: 'file.write', input: { mode: 'replace', path: to, content: body } } }
    }
    if (target) {
      if (offline) throw new Error('整件替换后请另交导出目标。')
      return { ...submission, call: { name: 'file.write', input: { mode: 'replace', target: to, content: body } } }
    }
    return { ...submission, call: { name: 'file.write',
      input: { mode: 'create', path: to, content: body, ...delivery, ...conclusion } } }
  }
  if (body.every(edit => edit.text === undefined)) {
    const retry = to ?? (context.history && lastRejectedWrite(context.history))
    if (!retry || !context.history) throw new Error('只有未提交的整组局改才能直接更正旧文。')
    const originals = body.map(({ old }) => {
      if (typeof old !== 'string') throw new Error('更正时请按失败顺序只给各项准确原文 old。')
      return old
    })
    const { input: patch, delivery: prior } = reanchorChanges(retry, originals, context.history)
    const call = { name: 'file.patch', input: patch }
    if (offline) Object.assign(patch, { deliver: true, ...delivery, ...conclusion })
    else if (prior?.destination || prior?.reuseDestination) {
      const destination = prior.reuseDestination ? { reuseDestination: true } : { destination: prior.destination }
      Object.assign(patch, { deliver: true, ...destination, ...conclusion })
      return { ...submission, call, entry: prior.path, offline: prior.reuseDestination ? true : prior.destination }
    }
    return { ...submission, call }
  }
  if (!to && !context.bound) throw new Error('请给局改的路径或已读稿件引用。')
  let expectedVersion: string | undefined
  let passages: readonly AuthorExcerpt[] | undefined
  const edits = body.map(({ old, text }) => {
    if (text === undefined) throw new Error('局改每项请给替换后的 text，删除用空串。')
    if (typeof old === 'string') return { oldText: old, newText: text }
    const file = to ?? context.boundPath
    const original = 'ref' in old ? context.excerpts?.get(old.ref)
      : file && !target && quotePassage(passages ??= context.passages?.(file) ?? [], old)
    const part = original && context.history ? followQuote(original, context.history) : original
    if (!file || target || !part || !context.root || path.relative(path.resolve(context.root, file), part.path)
      || expectedVersion && part.version !== expectedVersion) throw new Error('请使用同一稿、同一版本的范围回执和路径。')
    expectedVersion = part.version
    return { oldText: part.text, newText: text, range: { from: part.offset, to: part.offset + part.text.length } }
  })
  return { ...submission, call: { name: 'file.patch', input: {
    ...(target ? { target: to } : to ? { path: to } : {}),
    ...(expectedVersion && { expectedVersion }),
    ...(edits.length === 1 ? edits[0] : { edits }),
    ...(offline && { deliver: true, ...delivery, ...conclusion }),
  } } }
}
