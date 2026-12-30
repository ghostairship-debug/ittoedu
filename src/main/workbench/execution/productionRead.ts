import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { parse } from '@babel/parser'
import type { Statement } from '@babel/types'
import { textPageEnd, type AgentFileContext, type AgentFileService } from '../../../core/tools/AgentFileTools'
import { flattenHtmlSourceNodes, inspectHtmlSource, styleRules, type HtmlSourceStyleRule } from '../../../shared/html/htmlSourceStructure'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { grepOverview } from '../../../core/tools/modelToolResult'
import { fileCapabilities } from '../../../shared/workbench/sourceFileKind'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { authorRead, resolveAuthorRead } from './authorRead'
import type { PresetRead } from './presetMaterial'
import { sourceVersionKey, type SourcePreview } from './sourceContext'

type Page = {
  path: string; nextCursor?: string
  entries?: { name: string; kind: string }[]
  matches?: { path: string; version: string; offset: number; excerptOffset: number; excerpt: string }[]
  excludedCount?: number; failedCount?: number
  version?: string; offset?: number; total?: number; text?: string
}

/** One read-only capability local to this author. Its menu, permissions and
 * live versions are inherited from this run, never from the requested paths. */
export function productionReader(run: PresetRead, files: AgentFileService, tools: readonly ModelToolDefinition[],
  versions: Map<string, SourcePreview>, bound?: string) {
  const { record: { runId, input }, controller: { signal } } = run
  const root = input.workspaceRoot ?? undefined
  const tool = authorRead(tools)
  if (!tool || !root) return
  const properties = tool.inputSchema.properties as ModelJsonObject
  properties.from = { anyOf: [properties.from!, { type: 'array', minItems: 1, items: properties.from! }] }
  tool.description = '缺上下文时读当前原文。from 给路径或路径数组' + (bound ? '，省略读当前稿' : '')
    + (tools.some(t => t.name === 'file.list') ? '，目录用路径或 .' : '') + '。'
    + 'range 给 UTF-16 起止位置，0 起，终点不含。续读只传 from=nextCursor。'
  const context: AgentFileContext = { runId, workspaceRoot: root, permission: run.permission, signal,
    boundPaths: run.boundPaths, readOnlyRoots: run.readOnlyRoots, assertActive: () => signal.throwIfAborted(),
    conversationHome: input.conversationHome, conversationHomeRoot: input.conversationHomeRoot }
  const cursors = new Map<string, ModelToolCall>()
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/') || '.'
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
  async function one(query: unknown) {
    signal.throwIfAborted()
    const call = await resolveAuthorRead(query, tools, { root, bound, cursors, targets: new Set() })
    const name = call.name
    if (name !== 'file.read' && name !== 'file.grep' && name !== 'file.list') throw new Error('此节点只能读取。')
    // Keep the author's limit on the cursor. The default page size is only
    // for this file operation, never a requested end of the material.
    const args = { ...call.input as { path: string; limit?: number } }
    const limit = args.limit
    if (name === 'file.read') {
      const kind = fileCapabilities(args.path).sourceKind
      // file.read on a structured document can also open it in the editor.
      if (kind !== 'text' && kind !== 'markdown') throw new Error('此节点仅可读取文本原件。')
      args.limit ??= 128_000
    }
    const { data } = await files.execute(context, name, name === 'file.list' ? args : { ...args, view: 'raw' }, randomUUID())
    signal.throwIfAborted()
    const page = data as Page
    const next = page.nextCursor
    if (next) cursors.set(next, call)
    const more = next ? '\n尚有后文，nextCursor=' + next : ''
    const title = relative(page.path)
    if (page.entries) return title + '\n' + page.entries.map(e => e.name + (e.kind === 'folder' ? '/' : '')).join('\n') + more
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
    const toEnd = !next && (limit === undefined || page.text.length < limit)
    remember(page.path, page.version, page.offset ?? 0, page.text, toEnd, page.total)
    return title + ' [' + page.offset + ',' + ((page.offset ?? 0) + page.text.length) + ')/' + page.total + '\n' + page.text + more
  }
  async function read(input: unknown): Promise<string> {
    const from = (input as { from?: unknown } | null)?.from
    const queries = Array.isArray(from) && from.length
      ? [...new Set(from)].map(item => ({ ...input as object, from: item })) : [input]
    const results = await Promise.all(queries.map(async query => {
      try { return await one(query) }
      catch (error) {
        signal.throwIfAborted()
        const file = (query as { from?: unknown } | null)?.from
        return (typeof file === 'string' ? file + ' ' : '') + '未读取。' + (error instanceof Error ? error.message : String(error))
      }
    }))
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
  return { tool, read, directory }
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
export function productionOutline(file: string, source: string): string {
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
      for (const node of flattenHtmlSourceNodes(roots)) {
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
    + (incomplete ? '部分结构未解析。' : '') + '\n' + outline.slice(0, textPageEnd(outline, 0, 4000))
    + (outline.length > 4000 ? '\n索引已截断。' : '')
}
