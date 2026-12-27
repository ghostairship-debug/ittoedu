import path from 'node:path'
import { z } from 'zod'
import type { AuthorExcerpt } from './authorRead'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { deliveryConclusion } from './creationEntry'

const nonempty = z.string().min(1)
const text = z.string()
const changes = z.array(z.strictObject({ old: z.union([nonempty, z.strictObject({ ref: nonempty })]), text })).min(1)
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
    finish: z.boolean().optional(), note: text.optional(),
  })
  return { write, patch, page, exportPage, offline, reuse, schema }
}

export function authorWrite(tools: readonly ModelToolDefinition[]): ModelToolDefinition | undefined {
  const choices = options(tools)
  if (!choices) return
  const { write, patch, page, exportPage, offline, reuse, schema } = choices
  const { $schema, ...inputSchema } = z.toJSONSchema(offline ? schema : schema.omit({ offline: true }))
  return { name: 'write', inputSchema: inputSchema as ModelJsonObject,
    description: (write ? '交一件原文。路径只新建，替换用已读引用。' : '')
      + (patch ? '同稿局改给一组旧文和新文，已绑定可省 to。按路径改时 old 可用 read 范围回执的 ref。' : '')
      + (page ? '单给新网页路径，下一发直交原文即结束。' : write?.original ? '单给新网页路径，下一发交原文。' : '')
      + (offline ? '随正文给 offline 路径即装配导出独立页。' + (reuse ? 'true 沿用本次目标。' : '') : '')
      + (exportPage ? '仅重导已读入口可省正文。' : '')
      + '普通稿 finish=true 才结束，可附 note。' }
}

type Submission = { call: ModelToolCall; entry?: string; offline?: string | true; finish?: boolean; note?: string }

/** Translate only the author's choices. The original services own version,
 * permission, location and delivery checks on the resulting native call. */
export function resolveAuthorWrite(input: unknown, tools: readonly ModelToolDefinition[],
  context: { targets: ReadonlySet<string>; bound?: boolean; root?: string; excerpts?: ReadonlyMap<string, AuthorExcerpt> }): Submission {
  const choices = options(tools)
  if (!choices) throw new Error('当前未提供写入能力。')
  const { write, patch, page, schema } = choices
  const { to, body, offline: selected, finish, note } = schema.parse(input)
  if (selected && !choices.offline) throw new Error('当前未提供离线交件。')
  const entry = typeof selected === 'object' ? selected.entry : undefined
  const offline = typeof selected === 'object' ? selected.to : selected
  const closing = deliveryConclusion(finish ?? (context.bound && Array.isArray(body) ? true : undefined), note)
  const conclusion = { ...(finish !== undefined && { finish }), ...(closing.note && { note: closing.note }) }
  const submission = { ...conclusion, ...(entry && { entry }), ...(offline && { offline }) }
  const target = to && context.targets.has(to)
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
    if (target) {
      if (offline) throw new Error('整件替换后请另交导出目标。')
      return { ...submission, call: { name: 'file.write', input: { mode: 'replace', target: to, content: body } } }
    }
    return { ...submission, call: { name: 'file.write',
      input: { mode: 'create', path: to, content: body, ...delivery, ...conclusion } } }
  }
  if (!to && !context.bound) throw new Error('请给局改的路径或已读稿件引用。')
  let expectedVersion: string | undefined
  const edits = body.map(({ old, text }) => {
    if (typeof old === 'string') return { oldText: old, newText: text }
    const part = context.excerpts?.get(old.ref)
    if (!to || target || !part || !context.root || path.relative(path.resolve(context.root, to), part.path)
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
