import type { AnyNode } from 'acorn'
import { encode } from './liveLiteral'
import { number, scripts, string, syntax, type Syntax } from './programRouteSyntax'
import { documentWrites, textReplacement } from './v2/documentWrites'

type Span = { from: number; to: number; quote?: string }
type Text = Span & { text: string }
type Caption = { left?: Text; right?: Text; scalar?: Text; expression: Span; fragments?: Text[] }
const decimal = /-?\d+(?:\.\d+)?/g

function span(ast: Syntax, node: AnyNode, quoted = false): Span {
  const script = ast.script(node)
  const from = script.offset + node.start, to = script.offset + node.end
  if (node.type === 'TemplateElement') return { from, to, quote: '`' }
  return quoted ? { from: from + 1, to: to - 1, quote: script.code[node.start] } : { from, to }
}

// A sequence of calculated values may be joined by authored labels. Capture
// only the literals. Never reconstruct an expression from the rendered text.
function fragments(ast: Syntax, expression: AnyNode) {
  if (expression.type === 'TemplateLiteral' && expression.expressions.length) {
    const result: Text[] = []
    for (const part of expression.quasis) {
      if (part.value.cooked == null) return
      result.push({ ...span(ast, part), text: part.value.cooked })
    }
    return result
  }
  if (expression.type !== 'BinaryExpression' || expression.operator !== '+') return
  const result: Text[] = []
  let node: AnyNode = expression
  while (node.type === 'BinaryExpression' && node.operator === '+') {
    const suffix = string(node.right)
    if (suffix == null) return
    result.push({ ...span(ast, node.right, true), text: suffix })
    node = node.left
    if (node.type !== 'BinaryExpression' || node.operator !== '+') {
      result.push({ ...span(ast, node), text: '' })
      break
    }
    node = node.left
    const prefix = string(node)
    if (prefix != null) {
      result.push({ ...span(ast, node, true), text: prefix })
      break
    }
    if (node.type !== 'BinaryExpression' || node.operator !== '+') return
  }
  return result.reverse()
}

// Keep both literal fragments at their write site. Only an immutable primitive
// can also supply a separate source address for the number between them.
function caption(ast: Syntax, resolve: (node: AnyNode) => AnyNode, expression: AnyNode): Caption | undefined {
  let left: Text | undefined, right: Text | undefined, node = expression
  if (node.type === 'TemplateLiteral' && node.expressions.length === 1) {
    const [first, last] = node.quasis
    if (first.value.cooked == null || last.value.cooked == null) return
    left = { ...span(ast, first), text: first.value.cooked }
    right = { ...span(ast, last), text: last.value.cooked }
    node = node.expressions[0]
  } else {
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const text = string(node.right)
      if (text != null) { right = { ...span(ast, node.right, true), text }; node = node.left }
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const text = string(node.left)
      if (text != null) { left = { ...span(ast, node.left, true), text }; node = node.right }
    }
  }
  const raw = resolve(node)
  const text = string(raw)
  const value = number(raw) ?? text
  const scalar = node.type === 'Identifier' && value != null && !ast.script(raw).attribute
    ? { ...span(ast, raw, text != null), text: String(value) } : undefined
  // A live total on its own has no editable caption.
  const parts = fragments(ast, expression)
  if (!scalar && !left?.text && !right?.text && !parts?.some(f => f.text)) return
  return { left, right, scalar, expression: span(ast, node), fragments: parts }
}

function labels(source: string) {
  const entries = new Map<string, Caption>()
  const { inputs, labels } = scripts(source, 'html', undefined, 'interactive')
  if (!inputs.length) return entries
  const ast = syntax(inputs)
  const model = documentWrites(source, ast, true)
  if (!model) return entries
  const taken = new Set<string>()
  const replaced = new Set(model.assignments.filter(textReplacement).map(w => w.target.elementPath.join('/')))
  for (const write of model.assignments) {
    const { node, target, prop, possible } = write
    const id = target.part.id
    if (!id || !labels.get(id)) continue
    if (taken.has(id)) { entries.delete(id); continue }
    taken.add(id)
    if (possible || !['textContent', 'innerText'].includes(prop) || node.type !== 'AssignmentExpression' ||
      node.operator !== '=' || ast.script(node).attribute) continue
    const value = caption(ast, model.resolve, node.right)
    if (!value || target.elementPath.some((_, i, p) => replaced.has(p.slice(0, i).join('/')))) continue
    entries.set(id, value)
  }
  return entries
}

// Several hit tests share a draft. Retain only source offsets and decoded
// fragments, without keeping the document or script syntax trees alive.
let cached: { source: string; captions: Map<string, Caption> } | undefined

function compoundField(source: string, value: string, parts: Text[]) {
  const numeric = /-?\d+(?:(?:\.\d+)|(?::\d+)+)?/g
  const before = [...value.matchAll(numeric)]
  const slots: number[] = []
  let start = 0, index = 0
  for (const [i, part] of parts.entries()) {
    if (!value.startsWith(part.text, start)) return
    start += part.text.length
    index += part.text.match(numeric)?.length ?? 0
    if (i === parts.length - 1) break
    if (before[index]?.index !== start) return
    slots.push(index)
    start += before[index++][0].length
  }
  if (start !== value.length || !slots.length) return
  return {
    from: parts[0].from, to: parts.at(-1)!.to, value, override: false, linkedNumber: true,
    program: { record: '程序原文', key: '文字（保留动态数字）' },
    replace(next: string) {
      if (next === value) return source
      const after = [...next.matchAll(numeric)]
      if (before.length !== after.length || before.some((n, i) => n[0] !== after[i][0]))
        throw new Error('请保留程序生成的数字，只修改旁边的文字。')
      let updated = source
      for (let i = parts.length - 1; i >= 0; i--) {
        const left = after[slots[i - 1]], right = after[slots[i]]
        const text = next.slice(left ? left.index + left[0].length : 0, right?.index)
        const part = parts[i]
        if (text === part.text) continue
        const literal = part.quote ? encode(text, part.quote)
          : '"' + encode(text, '"') + '" + (' + source.slice(part.from, part.to) + ')'
        updated = updated.slice(0, part.from) + literal + updated.slice(part.to)
      }
      return updated
    },
  }
}

export function documentNumberField(source: string, selector: string, value: string) {
  if (!/^#[\p{L}\p{N}_-]+$/u.test(selector) || !/\d/.test(value) ||
    !source.includes('textContent') && !source.includes('innerText')) return
  if (cached?.source !== source) cached = { source, captions: labels(source) }
  const row = cached.captions.get(selector.slice(1))
  if (!row) return
  const { left, right, scalar, expression } = row
  const before = value.match(decimal)
  if (before && before.length > 1 && row.fragments && !scalar)
    return compoundField(source, value, row.fragments)
  if (before?.length !== 1 || scalar && scalar.text !== before[0] ||
    value !== (left?.text ?? '') + before[0] + (right?.text ?? '')) return
  return {
    from: (scalar ?? expression).from, to: (scalar ?? expression).to, value, override: false, linkedNumber: true,
    program: { record: '程序原文', key: scalar ? '文字和数值' : '文字（保留动态数字）' },
    replace(next: string) {
      if (next === value) return source
      const numbers = next.match(decimal)
      if (numbers?.length !== 1 || !scalar && before[0] !== numbers[0])
        throw new Error(scalar ? '请保留一个有效数字。' : '请保留程序生成的数字，只修改旁边的文字。')
      const amount = numbers[0]
      const at = next.indexOf(amount), end = at + amount.length
      const edits: Array<Span & { value: string }> = []
      const add = (part: Text | undefined, text: string) => {
        if (!part || text === part.text) return
        if (!part.quote && (!Number.isFinite(Number(text)) || String(Number(text)) !== text))
          throw new Error('这是数值字段，请输入有效数字。')
        edits.push({ ...part, value: part.quote ? encode(text, part.quote) : text })
      }
      add(scalar, amount)
      add(left, next.slice(0, at))
      add(right, next.slice(end))
      // A caption may initially have only a suffix or prefix. Group its
      // operand before adding text so arithmetic still runs exactly once.
      if (!left && at !== 0 || !right && end !== next.length) {
        const prefix = !left && at ? '"' + encode(next.slice(0, at), '"') + '" + ' : ''
        const suffix = !right && end < next.length ? ' + "' + encode(next.slice(end), '"') + '"' : ''
        const operand = source.slice(expression.from, expression.to)
        edits.push({ ...expression, value: prefix + '(' + operand + ')' + suffix })
      }
      return edits.sort((a, b) => b.from - a.from)
        .reduce((s, part) => s.slice(0, part.from) + part.value + s.slice(part.to), source)
    },
  }
}
