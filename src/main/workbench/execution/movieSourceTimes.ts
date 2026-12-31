import { parse } from '@babel/parser'
import type { Node, Statement } from '@babel/types'
import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { filmAudioTags } from './filmRead'

type TimeHint = { start: number; end?: number; label: string }
type Range = { from: number; to: number }

// These are places to look in the *same* source, never proof of visibility,
// an edit binding or a safe boundary for reusing rendered frames.
export function movieSourceTimes(source: string, roots: HtmlSourceNode[], ranges: readonly Range[]): TimeHint[] {
  if (!ranges.length) return []
  const cues = filmAudioTags(roots)
  const hits = new Map<number, TimeHint>()
  function add(hint: TimeHint) {
    const prior = hits.get(hint.start)
    if (!prior || prior.end === undefined && hint.end !== undefined) hits.set(hint.start, hint)
  }
  function visit(node: HtmlSourceNode) {
    if (node.name === 'template') return
    if (node.name !== 'script') return node.children.forEach(visit)
    const span = node.contentSpan
    if (!span || !node.sourceOnly || node.attributes.src || node.attributes.type === 'importmap') return
    const local = ranges.filter(r => r.to > span.from && r.from < span.to)
    if (!local.length) return
    const touched = (n: Node) => local.some(r => r.from < span.from + n.end! && r.to > span.from + n.start!)
    try {
      const { program } = parse(source.slice(span.from, span.to), { sourceType: 'unambiguous',
        plugins: ['typescript', 'jsx'], attachComment: false })
      inspect(program.body, touched, cues, add)
    } catch { /* Other scripts, the current audio cues and selections remain usable. */ }
  }
  roots.forEach(visit)
  return [...hits.values()]
}

function inspect(body: Statement[], touched: (n: Node) => boolean,
  cues: ReturnType<typeof filmAudioTags>, add: (hint: TimeHint) => void) {
  const imports = new Set<string>(), locals = new Map<string, Node>()
  const lines = new Map<string, TimeHint | null>()
  for (const item of body) {
    if (item.type === 'ImportDeclaration' && item.source.value === 'guoling/film')
      for (const s of item.specifiers) if (s.type === 'ImportSpecifier' && s.imported.type === 'Identifier'
        && s.imported.name === 'film') imports.add(s.local.name)
    if (item.type === 'FunctionDeclaration' && item.id) locals.set(item.id.name, item)
    if (item.type !== 'VariableDeclaration') continue
    for (const { id, init } of item.declarations) {
      if (id.type === 'Identifier') locals.set(id.name, init ?? item)
      if (init?.type !== 'ArrayExpression') continue
      for (const row of init.elements) {
        if (row?.type !== 'ArrayExpression' && row?.type !== 'ObjectExpression') continue
        const fields = row.type === 'ArrayExpression' ? row.elements
          : row.properties.map(p => p.type === 'ObjectProperty' ? p.value : null)
        const at = row.type === 'ArrayExpression' ? fields[0] : fields[row.properties.findIndex(p =>
          p.type === 'ObjectProperty' && !p.computed && (p.key.type === 'Identifier' || p.key.type === 'StringLiteral')
          && ['at', 'start', 'time'].includes(p.key.type === 'Identifier' ? p.key.name : p.key.value))]
        if (at?.type !== 'NumericLiteral') continue
        const cue = cues.find(c => c.at === at.value && c.kind === 'speech') ?? cues.find(c => c.at === at.value)
        if (!cue) continue
        const hint = { start: at.value, end: Number.isFinite(cue.end) ? cue.end : undefined, label: '表行与音轨同起点' }
        for (const field of fields) if (field?.type === 'StringLiteral' && field.value) {
          if (touched(row)) add(hint)
          lines.set(field.value, lines.has(field.value) ? null : hint)
        }
      }
    }
  }
  // A draw parameter is local. Recognize a module clock only when the actual
  // callback assigns its seconds to a module variable, as in T = seconds.
  const draws = new Map<Node, string>(), shared = new Set<string>()
  for (const item of body) {
    if (item.type !== 'ExpressionStatement' || item.expression.type !== 'CallExpression') continue
    const call = item.expression, arg = call.arguments[1]
    if (call.callee.type !== 'Identifier' || !imports.has(call.callee.name)) continue
    const draw = arg?.type === 'Identifier' ? locals.get(arg.name) : arg
    if (draw?.type !== 'FunctionDeclaration' && draw?.type !== 'FunctionExpression' && draw?.type !== 'ArrowFunctionExpression') continue
    const clock = draw.params[0]
    if (clock?.type !== 'Identifier') continue
    draws.set(draw, clock.name)
    if (draw.body.type === 'BlockStatement') for (const stmt of draw.body.body) {
      if (stmt.type !== 'ExpressionStatement' || stmt.expression.type !== 'AssignmentExpression') continue
      const { operator, left, right } = stmt.expression
      if (operator === '=' && left.type === 'Identifier' && locals.has(left.name)
        && right.type === 'Identifier' && right.name === clock.name) shared.add(left.name)
    }
  }
  function visit(node: Node, clocks: Set<string>) {
    if (!touched(node)) return
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      clocks = new Set(clocks)
      for (const p of node.params) if (p.type === 'Identifier') clocks.delete(p.name)
      const clock = draws.get(node)
      if (clock) clocks.add(clock)
    }
    if (node.type === 'BlockStatement') {
      clocks = new Set(clocks)
      for (const stmt of node.body) if (stmt.type === 'VariableDeclaration')
        for (const { id } of stmt.declarations) if (id.type === 'Identifier') clocks.delete(id.name)
      for (const stmt of node.body) {
        if (stmt.type !== 'IfStatement' || stmt.alternate || stmt.consequent.type !== 'ReturnStatement') continue
        const window = bounds(stmt.test, clocks, true)
        if (window && (touched(stmt.test) || node.body.some(s => s.start! >= stmt.end! && touched(s)))) add(window)
      }
    }
    if ((node.type === 'IfStatement' || node.type === 'ConditionalExpression') && (touched(node.test) || touched(node.consequent))) {
      const window = bounds(node.test, clocks, false)
      if (window) add(window)
      if (node.test.type === 'BinaryExpression' && ['==', '==='].includes(node.test.operator)) {
        const { left, right } = node.test
        const literal = left.type === 'StringLiteral' ? left : right.type === 'StringLiteral' ? right : undefined
        const cue = literal && lines.get(literal.value)
        if (cue) add({ ...cue, label: '条件字面与定时表行相同' })
      }
    }
    for (const field of Object.values(node)) {
      if (Array.isArray(field)) {
        for (const child of field) if (child?.type) visit(child, clocks)
      } else if (field?.type) visit(field, clocks)
    }
  }
  for (const item of body) visit(item, shared)
}

function bounds(test: Node, clocks: Set<string>, guard: boolean): TimeHint | undefined {
  const pair = test.type === 'LogicalExpression' && test.operator === (guard ? '||' : '&&')
  const lower = pair ? test.left : test, upper = pair ? test.right : undefined
  if (lower.type !== 'BinaryExpression' || lower.left.type !== 'Identifier' || !clocks.has(lower.left.name)
    || lower.right.type !== 'NumericLiteral' || !(guard ? ['<', '<='] : ['>', '>=']).includes(lower.operator)) return
  const start = lower.right.value
  if (!upper) return { start, label: '时钟条件起点' }
  if (upper.type === 'BinaryExpression' && upper.left.type === 'Identifier' && upper.left.name === lower.left.name
    && upper.right.type === 'NumericLiteral' && upper.right.value > start && (guard ? ['>', '>='] : ['<', '<=']).includes(upper.operator))
    return { start, end: upper.right.value, label: '时钟条件区间' }
}
