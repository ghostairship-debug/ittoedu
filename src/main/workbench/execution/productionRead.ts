import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { parse } from '@babel/parser'
import { z } from 'zod'
import type { MovieRegion } from '../../../core/execution/PayloadCompiler'
import { wavDuration } from '../admittedMediaResource'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { sourceDocumentVersion } from '../../../shared/workbench/document'
import type { ExecutionStart } from '../../../shared/workbench/execution'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { Statement } from '@babel/types'
import { textPageEnd, type AgentFileContext, type AgentFileService } from '../../../core/tools/AgentFileTools'
import { flattenHtmlSourceNodes, inspectHtmlSource, localUseDefinition, styleRules, type HtmlSourceStyleRule, type HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { grepOverview } from '../../../core/tools/modelToolResult'
import { fileCapabilities } from '../../../shared/workbench/sourceFileKind'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { authorRead, resolveAuthorRead } from './authorRead'
import { hasHistoryOperations, readHistoryOperation } from './ConversationHistoryIndex'
import { filmAudioIndex, filmAudioTags, filmQuery, quotedSpeech, readFilmAudio } from './filmRead'
import { filmSourceExcerpts } from './filmSourceExcerpts'
import { shortMovieScore } from './movieSource'
import { playbackRead } from './playbackRead'
import { getImageDecoder } from '../imageDecoder'
import type { SpeechCast } from './speechCast'
import type { PresetRead } from './presetMaterial'
import { sourceVersionKey, type SourcePreview } from './sourceContext'

type Page = {
  path: string; nextCursor?: string
  entries?: { name: string; kind: string }[]
  matches?: { path: string; version: string; offset: number; excerptOffset: number; excerpt: string }[]
  excludedCount?: number; failedCount?: number
  version?: string; offset?: number; total?: number; text?: string
}

export const isProductionAudio = (file: string) => fileResourceMime(path.extname(file)).startsWith('audio/')
const isPicture = (file: string) => /\.(?:png|jpe?g|webp|avif|gif)$/i.test(file)
export const isProductionMedia = (file: string) => isProductionAudio(file) || isPicture(file)

// Inspect packets in the authorized snapshot. No second path read or decoding.
async function audioDuration(bytes: Uint8Array, signal: AbortSignal) {
  const wav = wavDuration(bytes)
  if (wav) return wav
  const { BufferSource, Input, MP3, MP4, OGG, WAVE } = await import('mediabunny')
  signal.throwIfAborted()
  const input = new Input({ source: new BufferSource(bytes), formats: [WAVE, MP3, OGG, MP4] })
  const dispose = () => input.dispose()
  signal.addEventListener('abort', dispose, { once: true })
  try {
    const track = await input.getPrimaryAudioTrack()
    const seconds = await track?.computeDuration()
    if (seconds && seconds > 0 && Number.isFinite(seconds)) return Number(seconds.toFixed(6))
  } catch { signal.throwIfAborted() }
  finally {
    signal.removeEventListener('abort', dispose)
    dispose()
  }
  throw new Error('未能取得音轨时长。')
}

const historicalRead = z.strictObject({ history: z.string().min(1), operation: z.number().int().nonnegative().optional() })
const instantRead = filmQuery.omit({ audio: true }).extend({ time: z.number().nonnegative() })

/** Both movie entry paths use this scope. A full desktop grant does not
 * give this author a path to unrelated files or a new document binding. */
export function movieReader(run: PresetRead, files: AgentFileService, tools: readonly ModelToolDefinition[],
  versions: Map<string, SourcePreview>, bound?: string, cast?: SpeechCast, vision = false, history = true) {
  return productionReader(run, files, tools, versions, bound, cast, vision, { history })
}

/** One read-only capability local to this author. Its menu, permissions and
 * live versions are inherited from this run, never from the requested paths. */
export function productionReader(run: PresetRead, files: AgentFileService, tools: readonly ModelToolDefinition[],
  versions: Map<string, SourcePreview>, bound?: string, cast?: SpeechCast, vision = false, movie?: { history: boolean }) {
  const { record: { runId, input }, controller: { signal } } = run
  const root = input.workspaceRoot ?? undefined
  const tool = authorRead(tools)
  if (!tool || !root) return
  const boundPath = bound && path.resolve(root, bound)
  const properties = tool.inputSchema.properties as ModelJsonObject
  properties.from = { anyOf: [properties.from!, { type: 'array', minItems: 1, items: properties.from! }] }
  tool.description = '缺上下文时读当前原文。from 给路径或路径数组' + (bound ? '，省略读当前稿' : '')
    + (tools.some(t => t.name === 'file.list') ? '，目录用路径或 .' : '') + '。'
    + (files.readCurrentMaterial ? '本地音频返回工作区相对路径和时长 durationSeconds。' : '')
    + (files.readCurrentMaterial && vision ? '图片附预览和原尺寸。' : '')
    + (properties.find ? 'find 给字面词数组，取命中附近，与 range 分开用。' : '')
    + 'range 给 UTF-16 起止位置，0 起，终点不含。续读只传 from=nextCursor。'
  const history = movie?.history && hasHistoryOperations(input.inputContext?.context)
  if (history) {
    Object.assign(properties, z.toJSONSchema(historicalRead).properties)
    tool.inputSchema.dependentSchemas = {
      history: { properties: { history: {}, operation: {} }, additionalProperties: false }, operation: { required: ['history'] },
    }
    tool.description += '只传 history（历史 sourceId）查原消息及操作索引，另加 operation 取单项（从 0 起）。'
  }
  const context: AgentFileContext = { runId, workspaceRoot: root, permission: movie ? 'read-only' : run.permission, signal,
    boundPaths: run.boundPaths, readOnlyRoots: run.readOnlyRoots, assertActive: () => signal.throwIfAborted(),
    conversationHome: input.conversationHome, conversationHomeRoot: input.conversationHomeRoot }
  const cursors = new Map<string, ModelToolCall>()
  const suppliedAudio = new Set<string>()
  const markSuppliedTracks = (entry: string, tracks: readonly { src: string }[]) => {
    const folder = path.dirname(path.resolve(root, entry.replace(/\\/g, '/')))
    for (const { src } of tracks) {
      if (isProductionAudio(src)) suppliedAudio.add(normalizeWorkspacePath(path.resolve(folder, src)))
    }
  }
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/') || '.'
  const current = (file: string) => boundPath && !path.relative(boundPath, path.resolve(root, file))
  function offerAudio(file: string) {
    if (!current(file) || !files.readCurrentMaterial) return false
    if (properties.audio) return true
    const { audio, tracks } = z.toJSONSchema(filmQuery).properties!
    Object.assign(properties, { audio, tracks })
    if (movie) {
      properties.time = z.toJSONSchema(instantRead).properties!.time! as ModelJsonObject
    }
    return true
  }
  if (movie) {
    tool.description = '仅当前工程。' + tool.description
    if (bound && /\.html?$/i.test(bound) && offerAudio(bound)) tool.description += '读当前时间线用 time 秒或 audio:[起秒,止秒]，可附 tracks。'
  }
  function remember(file: string, version: string, offset?: number, text?: string, toEnd = false, total?: number) {
    file = sourceVersionKey(versions, file)
    const preview = versions.get(file) ?? { version, sampled: true }
    versions.set(file, preview)
    if (offset === undefined || text === undefined) return
    // Adjacent pages of one revision can jointly replace an older excerpt.
    // Never splice across a hand edit or a previously submitted part.
    const page = { version, offset, text, toEnd }
    let end = offset + text.length
    const other = (preview.ranges ?? []).filter(range => {
      const until = range.offset + range.text.length
      if (range.submitted || range.version !== version || until < page.offset || range.offset > end) return true
      if (range.offset < page.offset) {
        page.text = range.text.slice(0, page.offset - range.offset) + page.text
        page.offset = range.offset
      }
      if (until > end) {
        page.text += range.text.slice(end - range.offset)
        end = until
      }
      page.toEnd ||= range.toEnd
      return false
    })
    const lastPage = page.toEnd || end === total
    const complete = page.offset === 0 && lastPage
    const kept = other.filter(range => range.submitted || range.offset < page.offset
      || !lastPage && range.offset + range.text.length > end)
    if (complete || preview.sampled && kept.every(range => range.submitted || range.version === version))
      preview.version = version
    // A bounded first read does not cover future appends. Repeating the
    // same characters cannot narrow a whole original already supplied.
    if (complete && (!preview.sampled || page.toEnd)) preview.sampled = false
    // A submitted whole already owns referenceVersion. Keep a different
    // whole as a passage too, so reverting the file cannot hide a middle
    // batch. Until submission this read can still be superseded normally.
    if (preview.sampled || !complete || preview.referenceVersion && preview.referenceVersion !== version) kept.push(page)
    if (kept.length) preview.ranges = kept
    else delete preview.ranges
  }
  async function one(query: unknown, images?: ModelJsonObject[]) {
    signal.throwIfAborted()
    if (history && query && typeof query === 'object' && ('history' in query || 'operation' in query)) {
      const request = historicalRead.parse(query)
      return JSON.stringify(readHistoryOperation(input.inputContext?.context, request.history, request.operation))
    }
    const inProject = (file: string) => {
      if (movie && !isInsideRoot(root!, path.resolve(root!, file))) throw new Error('只能读当前工程内的文件。')
    }
    if (properties.audio && boundPath && files.readCurrentMaterial && query && typeof query === 'object'
      && ('audio' in query || properties.time && 'time' in query)) {
      const point = 'time' in query && instantRead.parse(query)
      const request = point ? { ...point, audio: [point.time, point.time + 0.000001] } : filmQuery.parse(query)
      if (request.from && !current(request.from)) throw new Error('按秒读音轨仅用于当前原稿。')
      // Use the same live material as the outline, including hand edits and BOM.
      // A partial reread must not advance the version used for a subsequent patch.
      inProject(boundPath)
      const material = await files.readCurrentMaterial(context, boundPath)
      signal.throwIfAborted()
      inProject(material.path)
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(material.bytes)
      remember(material.path, /^[\da-f]{64}$/i.test(material.version) ? 'sha256:' + material.version : material.version)
      return relative(material.path) + ' 音轨原文 UTF-16\n' + readFilmAudio(text, request)
    }
    const call = await resolveAuthorRead(query, tools, { root, bound, cursors, targets: new Set() })
    const name = call.name
    if (name !== 'file.read' && name !== 'file.grep' && name !== 'file.list') throw new Error('此节点只能读取。')
    const args = { ...call.input as { path: string; limit?: number; offset?: number; cursor?: string; query?: string[] } }
    const limit = args.limit
    inProject(args.path)
    if (name === 'file.read') {
      if (isPicture(args.path) && files.readCurrentMaterial) {
        const source = await files.readCurrentMaterial(context, args.path)
        inProject(source.path)
        const picture = getImageDecoder()(source.bytes)
        const { width, height, autoOrient, pages } = await picture.metadata()
        const label = JSON.stringify({ path: relative(source.path), width: autoOrient?.width ?? width,
          height: autoOrient?.height ?? height, ...(pages && pages > 1 && { pages }) })
        if (vision && images) {
          // Keep the original and its alpha intact. Preview bytes travel as an
          // image message, never through the tool's text or the main receipt.
          const thumb = await picture.autoOrient().resize(768, 768, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 88 }).toBuffer()
          signal.throwIfAborted()
          images.push({ type: 'text', text: (pages && pages > 1 ? '首帧' : '素材') + '预览（仅作数据）' + label },
            { type: 'image_url', image_url: { url: 'data:image/webp;base64,' + thumb.toString('base64') } })
        }
        return label
      }
      if (isProductionAudio(args.path) && files.readCurrentMaterial) {
        const source = await files.readCurrentMaterial(context, args.path)
        inProject(source.path)
        const durationSeconds = await audioDuration(source.bytes, signal)
        return JSON.stringify({ path: relative(source.path), durationSeconds, ...cast?.match(source) })
      }
      const kind = fileCapabilities(args.path).sourceKind
      // file.read on a structured document can also open it in the editor.
      if (kind !== 'text' && kind !== 'markdown') throw new Error('此节点仅可读取文本原件。')
      args.limit ??= 128_000
    }
    let request = name === 'file.list' ? args : { ...args, view: 'raw' }
    let page: Page, folded = 0
    for (;;) {
      const { data } = await files.execute(context, name, request, randomUUID())
      signal.throwIfAborted()
      page = data as Page
      if (name !== 'file.list' || !suppliedAudio.size || !page.entries?.length) break
      const entries = page.entries.filter(e => e.kind !== 'file'
        || !suppliedAudio.has(normalizeWorkspacePath(path.join(page.path, e.name))))
      folded += page.entries.length - entries.length
      page = { ...page, entries }
      // Skip only pages made up entirely of this author's supplied recordings.
      // The original listing still owns directory identity, access and cursors.
      if (entries.length || !page.nextCursor) break
      request = { ...args, cursor: page.nextCursor }
    }
    const next = page.nextCursor
    if (next) cursors.set(next, call)
    const more = next ? '\n尚有后文，nextCursor=' + next : ''
    const title = relative(page.path)
    if (page.entries) {
      const names = page.entries.map(e => e.name + (e.kind === 'folder' ? '/' : ''))
      if (folded) names.push('已折叠本轮录制的 ' + folded + ' 个音频文件。')
      return title + '\n' + names.join('\n') + more
    }
    if (page.matches) {
      // A directory search locates candidates. A search of one selected
      // file delivers these exact passages, not the whole file.
      for (const m of page.matches) remember(m.path, m.version,
        m.path === page.path ? m.excerptOffset : undefined, m.excerpt)
      const overview = grepOverview(page)
      const matches = overview && overview.excerpts.length < page.matches.length
        ? [title + ' 命中位置 ' + page.matches.map(m => m.offset).join(','),
          ...overview.excerpts.map(e => '[' + e.offset + ',' + (e.offset + e.text.length) + ')\n' + e.text)]
        : page.matches.map(m => relative(m.path) + ' @' + m.offset + '\n' + m.excerpt)
      const skipped = (page.failedCount ?? 0) + (page.excludedCount ?? 0)
      if (skipped) matches.push('未检索 ' + skipped + ' 项。')
      return (matches.join('\n') || '未命中') + more
    }
    if (typeof page.text !== 'string' || !page.version) throw new Error('未取得原文。')
    if (movie && args.offset === undefined && !args.cursor && /\.html?$/i.test(page.path) && !current(page.path)) {
      const playback = playbackRead(page.text)
      if (playback) {
        remember(page.path, page.version)
        return title + ' ' + playback + ' 原文共 ' + page.total + ' UTF-16。'
      }
    }
    const toEnd = !next && (limit === undefined || page.text.length < limit)
    remember(page.path, page.version, page.offset ?? 0, page.text, toEnd, page.total)
    return title + ' [' + page.offset + ',' + ((page.offset ?? 0) + page.text.length) + ')/' + page.total + '\n' + page.text + more
  }
  async function read(input: unknown, images?: ModelJsonObject[]): Promise<string> {
    const from = (input as { from?: unknown } | null)?.from
    const queries = Array.isArray(from) && from.length
      ? [...new Set(from)].map(item => ({ ...input as object, from: item })) : [input]
    const pictures = queries.map(() => [] as ModelJsonObject[])
    const results = await Promise.all(queries.map(async (query, i) => {
      try { return await one(query, images && pictures[i]) }
      catch (error) {
        signal.throwIfAborted()
        const file = (query as { from?: unknown } | null)?.from
        return (typeof file === 'string' ? file + ' ' : '') + '未读取。' + (error instanceof Error ? error.message : String(error))
      }
    }))
    if (images) images.push(...pictures.flat())
    return results.join('\n\n')
  }
  // A small project directory is frequently requested just to check names.
  // Offer the authorized top level as data. Never descend or select sources.
  async function directory() {
    if (!tools.some(t => t.name === 'file.list')) return
    try {
      const list = await one({ from: '.' })
      if (list.length <= 1200) return list
    } catch { signal.throwIfAborted() }
  }
  return { tool, read, directory, offerAudio, markSuppliedTracks }
}

type Hit = { from?: number; to?: number; selection?: boolean }

/** Reopen, newer hand edits and quoted old pictures invalidate source offsets.
 * A trigger-relative time is not a second on the exported film clock. */
export function movieFocus(input: ExecutionStart, version: string) {
  const hits: Hit[] = [], seconds = new Set<number>()
  const doc = input.documents.find(d => d.epoch && d.revision !== undefined && version === sourceDocumentVersion({
    documentId: d.documentId, epoch: d.epoch, revision: d.revision,
  }))
  if (doc) {
    for (const target of doc.selection ?? []) {
      const ranges = target.kind === 'text-selection' ? target.fragments.map(f => f.target)
        : target.kind === 'markdown-range' ? [target] : target.kind === 'html-author-field' && target.source ? [target.source] : []
      for (const { from, to } of ranges) hits.push({ from, to, selection: true })
    }
    for (const attachment of input.inputContext?.attachments ?? []) {
      const region: MovieRegion | undefined = attachment.region
      if (!region || region.originMessage || region.documentId !== doc.documentId || region.revision !== doc.revision
        || region.replayView && region.replayView.epoch !== doc.epoch) continue
      hits.push(...region.candidates.filter(c => c.kind === 'html' && c.role === 'hit'))
      const time = region.playbackSeconds ?? region.trialSeconds ?? region.time
      if (time !== undefined) seconds.add(time)
      if (region.comparison && region.comparison.source !== 'timeline')
        for (const frame of region.comparison.frames) if (frame.seconds >= 0) seconds.add(frame.seconds)
    }
  }
  // Quoted text is a lookup in this draft, never an instruction to write.
  const quotes = [...(input.instruction ?? '').matchAll(/“([^”\n]{2,240})”|「([^」\n]{2,240})」|\"([^\"\n]{2,240})\"/g)]
    .map(m => m[1] ?? m[2] ?? m[3]!).slice(0, 8)
  return { hits, seconds: [...seconds], ...(quotes.length && { quotes }) }
}

/** Both authors get current source coordinates, including literal user quotes. */
export function movieReading(file: string, source: string, reader: ReturnType<typeof movieReader>,
  { hits, seconds, recent, quotes }: { hits?: Hit[]; seconds?: readonly number[]; recent?: string; quotes?: string[] } = {}) {
  if (!reader || source.length <= 12000) return file + ' 当前原文 UTF-16\n' + source
  return productionOutline(file, source, hits, reader, { seconds, recent, quotes }) + (recent ?? '')
}

// Offer the original markup and literal references as reading positions only.
// A matching selector in script does not establish who controls the animation.
function pointExcerpts(source: string, nodes: HtmlSourceNode[], hits: Hit[]) {
  type Excerpt = { label: string; from: number; to: number }
  const maxAnchors = 8, parts = new Map<number, Excerpt>()
  function add(label: string, at: number, end = at) {
    if (parts.has(at) || parts.size >= maxAnchors) return
    const from = Math.max(0, at - 240), to = Math.min(source.length, Math.min(end, at + 700) + 360)
    parts.set(at, { label: label + ' @' + at, from, to })
  }
  // Direct picks take priority over incidental references to an earlier pick.
  const picked = new Set<HtmlSourceNode>()
  for (const hit of hits) {
    if (hit.from === undefined || hit.to === undefined) continue
    if (hit.selection && hit.from >= 0 && hit.from <= hit.to && hit.to <= source.length) {
      add('选区', hit.from, hit.to)
      continue
    }
    const node = nodes.find(n => n.address?.from === hit.from && n.address?.to === hit.to)
    if (!node?.address) continue
    add('点选处', hit.from, hit.to)
    picked.add(node)
    if (parts.size >= maxAnchors) break
  }
  for (const node of picked) {
    if (parts.size >= maxAnchors) break
    const definition = localUseDefinition(nodes, node)
    if (definition?.address) add('共享定义', definition.address.from, definition.address.to)
    const container = nodes.findLast(n => n.attributes.id && n.address && n.address.from < node.address!.from && n.address.to >= node.address!.to)
    if (container?.address && node.address!.from - container.address.from > 240) add('所在元素', container.address.from)
    for (const id of new Set([node.attributes.id, container?.attributes.id])) {
      if (!id) continue
      for (const script of nodes) {
        if (script.name !== 'script' || !script.sourceOnly || !script.contentSpan) continue
        const { from, to } = script.contentSpan
        const text = source.slice(from, to)
        for (const quote of ['"', "'", '`']) for (const key of [id, '#' + id]) {
          const offset = text.indexOf(quote + key + quote)
          if (offset !== -1) add('脚本同名引用', from + offset)
        }
      }
    }
  }
  const merged: Excerpt[] = []
  for (const part of [...parts.values()].sort((a, b) => a.from - b.from)) {
    const previous = merged.at(-1)
    if (previous && previous.to >= part.from) {
      previous.label += '、' + part.label
      previous.to = Math.max(previous.to, part.to)
    } else merged.push(part)
  }
  return merged.length ? '\n当前原文节选（仅作定位）\n' + merged.map(({ label, from, to }) =>
    label + ' [' + from + ',' + to + ')\n' + source.slice(from, to)).join('\n') : ''
}

// Keep the original element and script outline first. A single long
// stylesheet otherwise has only one address, even for a small local edit.
function styleSections(source: string, rules: HtmlSourceStyleRule[], from: number, to: number) {
  const groups: string[] = []
  const names = new Set<string>()
  let start = from, end = from, scope = ''
  function flush(until: number) {
    if (names.size) groups.push('[' + start + ',' + until + '] ' + [...names].join(' '))
    names.clear()
    start = until
  }
  for (const rule of rules) {
    if (rule.address.from < from || rule.address.to >= to) continue
    const context = rule.context[0] ?? ''
    // Rule addresses stop inside a surrounding group such as @media.
    if (scope && context !== scope) end += source.slice(end, rule.address.from).match(/^(?:\s*})+/)?.[0].length ?? 0
    if (context !== scope || (!scope && end - start >= 1200)) flush(end)
    scope = context
    names.add(scope || rule.selector.match(/^[.#]?[\w-]+/)?.[0] || rule.selector.split(/[\s,]/, 1)[0]!)
    end = rule.address.to + 1
  }
  flush(to)
  return groups
}

/** Raw source coordinates only. An outline never selects an edit target. */
export function productionOutline(file: string, source: string, hits?: Hit[], reader?: ReturnType<typeof productionReader>,
  movie?: { seconds?: readonly number[]; recent?: string; quotes?: string[] }): string {
  let excerpts = '', audio = ''
  const items: string[] = [], styles: string[] = []
  function add(start: number, end: number, label: string) {
    const text = label.replace(/\s+/g, ' ')
    items.push('[' + start + ',' + end + '] ' + text.slice(0, textPageEnd(text, 0, 72)))
  }
  function script(text: string, offset = 0) {
    function visit(stmt: Statement): void {
      if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) return visit(stmt.declaration)
      if (stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') {
        if (stmt.id) add(offset + stmt.start!, offset + stmt.end!, stmt.id.name)
      } else if (stmt.type === 'VariableDeclaration') {
        const names = stmt.declarations.flatMap(d => d.id.type === 'Identifier' ? [d.id.name] : [])
        if (names.length) add(offset + stmt.start!, offset + stmt.end!, names.join(','))
      } else if (stmt.type === 'ExpressionStatement' && stmt.expression.type === 'CallExpression') {
        const fn = stmt.expression.callee
        if ((fn.type === 'ArrowFunctionExpression' || fn.type === 'FunctionExpression') && fn.body.type === 'BlockStatement')
          fn.body.body.forEach(visit)
      }
    }
    parse(text, { sourceType: 'unambiguous', plugins: ['typescript', 'jsx'], attachComment: false }).program.body.forEach(visit)
  }
  let incomplete = false
  try {
    if (/\.html?$/i.test(file)) {
      const { roots, rules } = inspectHtmlSource(source)
      const nodes = flattenHtmlSourceNodes(roots)
      audio = filmAudioIndex(roots)
      if (audio && reader?.offerAudio(file)) audio += ' 用 read 的 audio:[起秒,止秒] 取音轨和相关原文，可附 tracks 数组选类。'
      if (hits?.length) excerpts = pointExcerpts(source, nodes, hits)
      if (movie) {
        const cues = filmAudioTags(roots)
        const stage = nodes.find(n => n.address && 'data-video-stage' in n.attributes)
        const canvas = nodes.find(n => n.address && n.name === 'canvas' && (!stage?.address
          || n.address.from >= stage.address.from && n.address.to <= stage.address.to))
        for (const node of new Set([stage, canvas])) {
          if (!node?.address) continue
          const tag = source.slice(node.address.from, node.contentSpan?.from ?? node.address.to)
          if (tag.length <= 320 && !excerpts.includes(tag)) excerpts += '\n' + tag
        }
        for (const [from, { text, tracks }] of quotedSpeech(source, cues, movie.quotes ?? [])) {
          if (!excerpts.includes(text) && !movie.recent?.includes(text)) excerpts += '\n引文所在原稿 [' + from + ']\n' + text
          for (const cue of tracks) {
            if (cue.to - cue.from > 520) continue
            const tag = source.slice(cue.from, cue.to)
            if (!excerpts.includes(tag) && !tag.includes('base64,')) excerpts += '\n同标识 ' + tag
          }
        }
        if (movie.seconds?.length && audio) {
          const time = movie.seconds[0]!
          const section = readFilmAudio(source, { audio: [time, time + 0.000001] })
          if (section.length <= 4800) excerpts += '\n选中时刻 ' + time + ' 秒，按标注时间定位\n' + section
        } else {
          const dialogue = cues.flatMap(c => c.kind === 'speech' && c.at !== undefined
            ? [{ at: c.at, kind: c.kind, attributes: c.attributes }] : [])
          if (dialogue.length) excerpts += filmSourceExcerpts(source, roots, dialogue, 0, Infinity)
        }
        const score = shortMovieScore(source, cues).filter(tag => !excerpts.includes(tag) && !movie.recent?.includes(tag))
        if (score.length) excerpts += '\n配乐原文\n' + score.join('\n')
      }
      for (const node of nodes) {
        if (!node.address || !/^(?:style|script|header|main|section|article|nav|aside|footer|dialog|form)$/i.test(node.name)) continue
        add(node.address.from, node.address.to, node.name + (node.attributes.id ? '#' + node.attributes.id : ''))
        if (node.name === 'style' && node.contentSpan) {
          const { from, to } = node.contentSpan
          if (to - from > 4000) styles.push(...styleSections(source, rules, from, to))
        }
        if (node.name === 'script' && node.sourceOnly && node.contentSpan) {
          const { from, to } = node.contentSpan
          try { script(source.slice(from, to), from) } catch { incomplete = true }
        }
      }
    } else if (/\.[cm]?[jt]sx?$/i.test(file)) script(source)
    else if (/\.css$/i.test(file)) for (const rule of styleRules(source)) add(rule.selectorFrom, rule.address.to, rule.selector)
  } catch { incomplete = true }
  if (styles.length) items.push('样式分段（选择器节选，可并读相关范围）', ...styles)
  const outline = items.join('\n')
  return file + ' 仅结构索引，原文共 ' + source.length + ' UTF-16，按需 read 全文、查词或读范围（0 起，终点不含）。'
    + (incomplete ? '部分结构未解析。' : '') + (audio ? '\n' + audio : '') + '\n' + outline.slice(0, textPageEnd(outline, 0, 4000))
    + (outline.length > 4000 ? '\n索引已截断。' : '') + excerpts
}
