import { parse, type AnyNode, type Node } from 'acorn'
import type { ComponentAuthorField } from '../contracts/component-platform/runtime'
import type { PageTextScanInput } from '../runtimeText/scanPageText'
import type { ToolTarget } from '../workbench/tools'
import { scanHtmlSource } from './htmlSourceScanner'

interface SourceBlock { file: PageTextScanInput; text: string; start: number; css: boolean }
interface DataExcerpt { file: PageTextScanInput; offset: number; text: string; place: string; status: string }
interface Use { name: string; receiver: string; block: SourceBlock; span: Node; focus: Node; scope: Node; call?: string }
interface SourceRange { block: SourceBlock; node: Node }

function fieldName(node: AnyNode, computed: boolean) {
  if (!computed && node.type === 'Identifier') return node.name
  if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return String(node.value)
}

function literal(node: AnyNode) {
  return node.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0]?.value.cooked?.trim()
    : fieldName(node, true)?.trim()
}

// Only enlarge a data row to a declaration composed of literals. In particular
// do not include an initializer that loads data or runs a renderer.
function literalDeclaration(node: AnyNode): boolean {
  switch (node.type) {
    case 'ExportNamedDeclaration': return !!node.declaration && literalDeclaration(node.declaration)
    case 'ExportDefaultDeclaration': return literalDeclaration(node.declaration)
    case 'ExpressionStatement': return literalDeclaration(node.expression)
    case 'AssignmentExpression': return node.operator === '=' && literalDeclaration(node.right)
    case 'VariableDeclaration': return node.declarations.every(d => d.init && literalDeclaration(d.init))
    case 'ObjectExpression': return node.properties.every(p => p.type === 'Property' && p.kind === 'init'
      && !p.computed && literalDeclaration(p.value))
    case 'ArrayExpression': return node.elements.every(item => !!item && literalDeclaration(item))
    case 'UnaryExpression': return ['+', '-', '!'].includes(node.operator) && literalDeclaration(node.argument)
    case 'TemplateLiteral': return !node.expressions.length
    case 'Literal': return !node.regex
    default: return false
  }
}

function whole({ block, node }: SourceRange, place: string, status: string): DataExcerpt {
  return { file: block.file, offset: block.start + node.start, text: block.text.slice(node.start, node.end), place, status }
}

function excerpt(block: SourceBlock, span: Pick<Node, 'start' | 'end'>, focus: Node, place: string, status: string): DataExcerpt {
  // Keep an exact contiguous interval even for a minified bundle or a record
  // containing an embedded asset. Preserve the selected property in the window.
  const start = Math.max(span.start, Math.min(span.end - 480, focus.start - 125))
  const end = Math.min(span.end, start + 480)
  return { file: block.file, offset: block.start + start, text: block.text.slice(start, end),
    place: place.slice(0, 120), status: status + (start > span.start || end < span.end ? '（节选）' : '') }
}

type FieldAddress = Pick<ComponentAuthorField, 'kind' | 'binding' | 'scope'>

function findProgramData(blocks: readonly SourceBlock[], fields: readonly FieldAddress[]) {
  const probes = fields.flatMap(field => {
    if (field.kind !== 'text') return []
    const { binding, scope } = field
    if (!binding || scope?.['document:path'] || scope?.['html:frame']) return []
    const keys = new Set(Object.entries(scope ?? {}).filter(([name]) => /^(?:dom:\d+:data-|react:)/.test(name))
      .map(([, value]) => value.trim()).filter(Boolean))
    // The hit path also retains custom data attributes on enclosing controls.
    // These are search clues only, never authority to write a particular row.
    for (const step of binding.path) for (const [name, value] of Object.entries(step.attributes ?? {}))
      if (name.startsWith('data-') && !name.startsWith('data-cw-') && value.trim()) keys.add(value.trim())
    const control = binding.path.findLast(step => step.tag === 'button' && step.attributes?.value)
    if (control?.attributes?.value) keys.add(control.attributes.value)
    const caption = binding.baseline.trim()
    return caption || keys.size ? [{ caption, keys }] : []
  })
  if (!probes.length) return

  interface Candidate {
    score: number
    block: SourceBlock
    node: AnyNode
    hit: DataExcerpt
    names: string[]
    matched: string[]
    caption: string
  }
  const rows = probes.map((): Candidate[] => [])
  const captionMatches = probes.map(() => 0)
  const uses: Use[] = []
  const functions = new Map<string, SourceRange | null>()
  const declarations: SourceRange[] = [], consumers: SourceRange[] = []
  const aliases: (SourceRange & { name: string; source: string })[] = []
  for (const block of blocks) {
    if (block.css || !block.text.trim()) continue
    const { text } = block
    const visit = (node: AnyNode, statement: Node, scope: Node, owner = '', property?: Extract<AnyNode, { type: 'Property' }>, call?: string) => {
      if (node.type === 'BlockStatement') scope = node
      if (node.type === 'FunctionDeclaration' || node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') {
        if (node.end - node.start <= 1400) consumers.push({ block, node })
      }
      if (node.type === 'FunctionDeclaration' && node.id) {
        functions.set(node.id.name, functions.has(node.id.name) ? null : { block, node })
      }
      if (node.type === 'CallExpression') call = node.callee.type === 'Identifier' ? node.callee.name : undefined
      if (node.type === 'VariableDeclarator' || node.type === 'AssignmentExpression') {
        const name = node.type === 'VariableDeclarator' ? node.id : node.left
        owner = text.slice(name.start, Math.min(name.end, name.start + 72))
        if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.end - node.start < 150
          && (node.init?.type === 'Identifier' || node.init?.type === 'MemberExpression'))
          aliases.push({ block, node, name: owner, source: text.slice(node.init.start, node.init.end) })
        statement = node
      } else if (node.type.endsWith('Statement') && node.type !== 'BlockStatement') statement = node
      const key = property && fieldName(property.key, property.computed)
      if (key) owner = [owner, key].filter(Boolean).join('.')
      if (node.type === 'ObjectExpression') {
        const fields = node.properties.flatMap(p => {
          if (p.type !== 'Property' || p.kind !== 'init') return []
          const name = fieldName(p.key, p.computed)
          return name ? [{ name, value: literal(p.value), node: p }] : []
        })
        for (const [i, { caption, keys }] of probes.entries()) {
          const identity = fields.find(f => f.value && keys.has(f.value))
          const visible = fields.find(f => f.value && f.value === caption)
          if (visible) captionMatches[i]++
          const keyed = !!identity || !!key && keys.has(key)
          if (!visible && !keyed) continue
          const score = (keyed ? 2 : 0) + (visible ? 1 : 0)
          const candidates = rows[i]!
          if (candidates.length && candidates[0]!.score > score) continue
          if (candidates.length && candidates[0]!.score < score) candidates.length = 0
          if (candidates.length >= 4) continue
          // Keep the distinguishing key in the patchable source even when two values are identical.
          const hit = excerpt(block, property && key && keys.has(key) ? property : node, visible?.node ?? identity?.node ?? node, owner || '对象',
            keyed ? '与选区标识同值的数据候选' : '与显示文字同值的数据候选')
          candidates.push({ score, hit, block, node, caption, names: fields.map(f => f.name),
            matched: fields.filter(f => f === identity || f === visible).map(f => f.name) })
        }
      } else if (node.type === 'MemberExpression') {
        const name = fieldName(node.property, node.computed)
        if (name && node.object.end - node.object.start < 90) uses.push({ name, block, span: statement, scope, call, focus: node,
          receiver: text.slice(node.object.start, node.object.end) })
      }
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) { for (const part of child) if (part?.type) visit(part, statement, scope, owner, undefined, call) }
        else if (child?.type) visit(child, statement, scope, owner,
          node.type === 'Property' && child === node.value ? node : undefined, call)
      }
    }
    try {
      let script
      try { script = parse(text, { ecmaVersion: 'latest', sourceType: 'module' }) }
      catch { script = parse(text, { ecmaVersion: 'latest', sourceType: 'script' }) }
      const data = script.body.filter(item => item.end - item.start <= 1300 && literalDeclaration(item))
      if (data.length === script.body.length && script.end <= 1300) declarations.push({ block, node: script })
      else for (const node of data) declarations.push({ block, node })
      if (script.end <= 2200) consumers.push({ block, node: script })
      visit(script, script, script)
    } catch { /* Unparsed scripts remain available through ordinary project reads. */ }
  }

  return { rows, captionMatches, declarations, uses, consumers, functions, aliases }
}

function inlineCandidates(html: string, field: FieldAddress) {
  const file = { path: 'index.html', text: html, kind: 'html' as const }
  const blocks = scanHtmlSource(html).tokens.flatMap(token => token.kind === 'raw-text' && token.rawKind === 'script'
    ? [{ file, start: token.span.start, text: html.slice(token.span.start, token.span.end), css: false }] : [])
  return findProgramData(blocks, [field])?.rows[0] ?? []
}

export function programRecordExcerpts(html: string, field: FieldAddress) {
  return inlineCandidates(html, field).map(({ hit: { place, status, text } }) => ({ place, status, text }))
}

/** Keep each same-value location separate. A person must inspect the surrounding
 * record and pick the literal to change. Never bind by caption or by row order. */
export function programValueLocations(html: string, field: ComponentAuthorField, scriptPath?: string) {
  const candidates = scriptPath
    ? findProgramData([{ file: { path: scriptPath, text: html, kind: 'js' }, text: html, start: 0, css: false }], [field])?.rows[0] ?? []
    : inlineCandidates(html, field)
  return candidates.flatMap(({ node, block, caption, hit }) => {
    if (node.type !== 'ObjectExpression') return []
    return node.properties.flatMap(p => {
      if (p.type !== 'Property' || p.kind !== 'init' || p.value.type !== 'Literal') return []
      const key = fieldName(p.key, p.computed), value = p.value.value
      if (!key || !caption || typeof value !== 'number' && typeof value !== 'string' || String(value) !== caption) return []
      const start = block.start + p.value.start, end = block.start + p.value.end
      return [{ start, end, value, label: hit.place + '.' + key,
        before: html.slice(Math.max(block.start + node.start, start - 120), start),
        after: html.slice(end, Math.min(block.start + node.end, end + 100)) }]
    })
  })
}

/** Return source evidence only. A matching value is never a binding or a row identity. */
export function programDataContext(blocks: readonly SourceBlock[], selection: readonly ToolTarget[]): DataExcerpt[] {
  const found = findProgramData(blocks, selection.flatMap(target =>
    target.kind === 'course-instance' && target.authorField ? [target.authorField] : []))
  if (!found) return []
  const { rows, captionMatches, declarations, uses, consumers, functions, aliases } = found
  const result: DataExcerpt[] = []
  const add = (hit: DataExcerpt) => {
    if (!result.some(r => r.file.path === hit.file.path && r.offset <= hit.offset
      && hit.offset + hit.text.length <= r.offset + r.text.length)) result.push(hit)
  }
  const candidates = rows.flat()
  for (const [i, row] of rows.entries()) for (const { hit, block, node, score } of row) {
    if (result.length >= 4) break
    if (row.length > 1) hit.status += '（多处匹配）'
    // Include defaults and units for a single visible occurrence. When the
    // key distinguishes identical captions keep other rows out of the hit.
    const root = score !== 2 && captionMatches[i] === 1 && candidates.length === 1 && declarations.find(d => d.block === block
      && d.node.start <= node.start && node.end <= d.node.end)
    add(root ? whole(root, hit.place, hit.status + '（完整数据声明，候选记录起点 ' + hit.offset + '）') : hit)
  }
  if (!result.length) return []
  // Surface the selected fields' rendering and dependent arithmetic, even in
  // a separate module. Matching member names do not prove runtime data flow.
  const names = new Set(candidates.flatMap(r => r.names))
  const matched = new Set(candidates.flatMap(r => r.matched))
  const keysOnly = candidates.every(r => r.score === 2)
  const references = uses.filter(use => names.has(use.name))
  const receivers = new Set(references.filter(use => matched.has(use.name)).map(use => use.receiver))
  // Group adjacent calculations and writes together. Do not accidentally
  // stitch two functions together when they use the same parameter name.
  const groups: { first: Use; end: number; names: Set<string>; calls: Set<string> }[] = []
  for (const use of references) {
    if (!receivers.has(use.receiver)) continue
    let group = groups.at(-1)
    if (!group || group.first.scope !== use.scope || group.first.receiver !== use.receiver
      || use.span.end - group.first.span.start > 480 || use.span.start - group.end > 150) {
      group = { first: use, end: use.span.end, names: new Set(), calls: new Set() }
      groups.push(group)
    }
    group.end = Math.max(group.end, use.span.end)
    group.names.add(use.name)
    if (use.call && matched.has(use.name)) group.calls.add(use.call)
  }
  const weight = (group: typeof groups[number]) => [...group.names].filter(name => matched.has(name)).length
  const seen = new Set<Node>()
  for (const group of groups.sort((a, b) => weight(b) - weight(a))) {
    if (result.length >= 5) break
    if (keysOnly && !weight(group)) continue
    const { first, end, names, calls } = group
    const place = first.receiver + '.' + [...names].join('、')
    // Prefer the complete local render, including the DOM writes after the
    // calculation, over multiple disconnected member expressions.
    const consumer = !keysOnly && consumers.find(({ block, node }) => block === first.block
      && node.start <= first.focus.start && first.focus.end <= node.end
      && !candidates.some(c => c.block === block && c.node.start >= node.start && c.node.end <= node.end))
    if (consumer && !seen.has(consumer.node)) {
      seen.add(consumer.node)
      add(whole(consumer, place, consumer.node.type === 'Program' ? '同名字段用法（完整脚本）' : '同名字段用法（完整函数）'))
    } else if (!consumer)
      add(excerpt(first.block, { start: first.span.start, end }, first.focus, place, '同名字段用法'))
    for (const name of calls) {
      const definition = functions.get(name)
      if (definition && definition.node.end - definition.node.start <= 480 && result.length < 5)
        add(excerpt(definition.block, definition.node, definition.node, name, '同名函数声明'))
    }
  }
  for (const alias of aliases) {
    if (result.length >= 6 || keysOnly) break
    if (receivers.has(alias.name) || candidates.some(c => c.hit.place.startsWith(alias.source + '.')))
      add(whole(alias, alias.name, '变量来源线索'))
  }
  return result
}
