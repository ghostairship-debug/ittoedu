import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { parse } from '@babel/parser'
import type { Statement } from '@babel/types'
import type { AgentFileContext, AgentFileService } from '../../../core/tools/AgentFileTools'
import { flattenHtmlSourceNodes, inspectHtmlSource, styleRules } from '../../../shared/html/htmlSourceStructure'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { fileCapabilities } from '../../../shared/workbench/sourceFileKind'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { authorRead, resolveAuthorRead } from './authorRead'
import type { PresetRead } from './presetMaterial'
import type { SourcePreview } from './sourceContext'

type Page = {
  path: string; nextCursor?: string
  entries?: { name: string; kind: string }[]
  matches?: { path: string; version: string; offset: number; excerpt: string }[]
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
    + (properties.find ? 'find 给字面词数组，取命中附近，与 range 分开用。' : '')
    + 'range 给 UTF-16 起止位置，0 起，终点不含。续读只传 from=nextCursor。'
  const context: AgentFileContext = { runId, workspaceRoot: root, permission: run.permission, signal,
    boundPaths: run.boundPaths, readOnlyRoots: run.readOnlyRoots, assertActive: () => signal.throwIfAborted(),
    conversationHome: input.conversationHome, conversationHomeRoot: input.conversationHomeRoot }
  const cursors = new Map<string, ModelToolCall>()
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/') || '.'
  function remember(file: string, version: string, sampled: boolean) {
    const last = versions.get(file)
    // A new search excerpt must not acknowledge a concurrent hand edit
    // on behalf of an author who only received the older full version.
    if (!last || !sampled) versions.set(file, { version, sampled })
  }
  async function one(query: unknown) {
    signal.throwIfAborted()
    const call = await resolveAuthorRead(query, tools, { root, bound, cursors, targets: new Set() })
    const name = call.name
    if (name !== 'file.read' && name !== 'file.grep' && name !== 'file.list') throw new Error('此节点只能读取。')
    const args = call.input as { path: string; limit?: number }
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
      const matches = page.matches.map(m => {
        remember(m.path, m.version, true)
        return relative(m.path) + ' @' + m.offset + '\n' + m.excerpt
      })
      const skipped = (page.failedCount ?? 0) + (page.excludedCount ?? 0)
      if (skipped) matches.push('未检索 ' + skipped + ' 项。')
      return (matches.join('\n') || '未命中') + more
    }
    if (typeof page.text !== 'string' || !page.version) throw new Error('未取得原文。')
    remember(page.path, page.version, !!page.offset || !!next)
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

/** Raw source coordinates only. An outline never selects an edit target. */
export function productionOutline(file: string, source: string): string {
  const items: string[] = []
  function add(start: number, end: number, label: string) {
    items.push('[' + start + ',' + end + '] ' + label.replace(/\s+/g, ' ').slice(0, 72))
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
      for (const node of flattenHtmlSourceNodes(inspectHtmlSource(source).roots)) {
        if (!node.address || !/^(?:style|script|header|main|section|article|nav|aside|footer|dialog|form)$/i.test(node.name)) continue
        add(node.address.from, node.address.to, node.name + (node.attributes.id ? '#' + node.attributes.id : ''))
        if (node.name === 'script' && node.sourceOnly && node.contentSpan) {
          const { from, to } = node.contentSpan
          try { script(source.slice(from, to), from) } catch { incomplete = true }
        }
      }
    } else if (/\.[cm]?[jt]sx?$/i.test(file)) script(source)
    else if (/\.css$/i.test(file)) for (const rule of styleRules(source)) add(rule.selectorFrom, rule.address.to, rule.selector)
  } catch { incomplete = true }
  const outline = items.join('\n')
  return file + ' 仅结构索引，原文共 ' + source.length + ' UTF-16，按需 read 全文、查词或读范围（0 起，终点不含）。'
    + (incomplete ? '部分结构未解析。' : '') + '\n' + outline.slice(0, 4000) + (outline.length > 4000 ? '\n索引已截断。' : '')
}
