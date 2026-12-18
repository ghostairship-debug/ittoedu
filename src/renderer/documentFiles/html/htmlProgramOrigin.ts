import type { AnyNode, Expression, ObjectExpression } from 'acorn'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { number, property, string, type Syntax } from '../../../shared/html/programRouteSyntax'
import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { HtmlSourceClue } from './htmlSourceClues'

function constant(ast: Syntax, ref: AnyNode) {
  const binding = ast.ref(ref)
  if (!binding) return
  for (const node of ast.nodes) if (node.type === 'VariableDeclarator' && ast.ref(node.id) === binding) {
    const declaration = ast.parent(node)
    if (declaration?.type === 'VariableDeclaration' && declaration.kind === 'const') return node.init
  }
}

function fields(object: ObjectExpression) {
  const values = new Map<string, Expression>()
  for (const entry of object.properties) {
    if (entry.type !== 'Property' || entry.kind !== 'init') return
    const key = property(entry.key, entry.computed)
    if (!key || values.has(key)) return
    values.set(key, entry.value)
  }
  return values
}

/** Keep addition inside a numeric operand intact. Split only the concatenation
 * whose first operand is a literal string. */
function parts(value: AnyNode): (string | AnyNode)[] {
  if (value.type === 'TemplateLiteral') {
    const template: (string | AnyNode)[] = []
    for (const [index, part] of value.quasis.entries()) {
      template.push(part.value.cooked ?? '')
      if (value.expressions[index]) template.push(value.expressions[index])
    }
    return template
  }
  const nodes: (string | AnyNode)[] = []
  while (value.type === 'BinaryExpression' && value.operator === '+') {
    nodes.unshift(string(value.right) ?? value.right)
    value = value.left
  }
  const start = string(value)
  return start == null ? [] : [start, ...nodes]
}

function keyedValue(ast: Syntax, expression: AnyNode, key: string, value: string) {
  const pieces = parts(expression)
  if (!pieces.some(part => typeof part !== 'string' && ast.ref(part) === key)) return
  let result = ''
  for (const part of pieces) {
    const text = typeof part === 'string' ? part : ast.ref(part) === key ? value : undefined
    if (text == null) return
    result += text
  }
  return result
}

/** Only a literal data field (possibly scaled by literal factors) whose
 * expression draws this very property can supply its source range. */
function position(ast: Syntax, html: Expression, probe: HtmlElementProbe, item: string, row: Map<string, Expression>) {
  if (!probe.markup?.depth || !probe.paint?.some(paint => paint.selector === 'style')) return
  const pieces = parts(html)
  // Parse an inert fragment with expression slots, never the running HTML.
  // The path is local to this one write, not an index into the data table.
  if (pieces.some(part => typeof part === 'string' && part.includes('\uE000'))) return
  const template = pieces.map((part, i) => typeof part === 'string' ? part : '\uE000' + i + '\uE001').join('')
  let parent: DefaultTreeAdapterTypes.DocumentFragment | DefaultTreeAdapterTypes.Element = parseFragment(template)
  for (const step of probe.path.slice(-probe.markup.depth)) {
    const siblings: DefaultTreeAdapterTypes.Element[] = parent.childNodes.filter(node => 'tagName' in node)
    const el = siblings[step.index]
    if (!el || el.tagName !== step.name || siblings.filter(node => node.tagName === step.name).length !== step.peers) return
    parent = el
  }
  const style = 'attrs' in parent && parent.attrs.find(attr => attr.name === 'style')?.value
  if (!style) return
  const inputs = []
  for (const match of style.matchAll(/(?:^|;)\s*([\w-]+)\s*:\s*\uE000(\d+)\uE001(%|px)\s*(?=;|$)/g)) {
    const live = probe.paint.find(paint => paint.selector === 'style' && paint.property === match[1])
    if (!live?.declaration.endsWith(match[3])) continue
    const expression = pieces[Number(match[2])]
    if (!expression || typeof expression === 'string') continue
    let input = expression, factor = 1
    const scales: { name: string; node: AnyNode }[] = []
    while (input.type === 'BinaryExpression' && (input.operator === '*' || input.operator === '/')) {
      const operand = input.right.type === 'Identifier' ? constant(ast, input.right) : input.right
      const n = number(operand)
      if (!operand || !n) break
      if (input.right.type === 'Identifier') scales.push({ name: input.right.name, node: operand })
      factor *= input.operator === '*' ? n : 1 / n
      input = input.left
    }
    if (input.type !== 'MemberExpression' || ast.ref(input.object) !== item) continue
    const field = property(input.property, input.computed), node = field && row.get(field)
    if (!node) continue
    const n = number(node)
    // CSSOM serializes percentages to fewer digits than a JS string.
    if (n !== undefined && Math.abs(n * factor - parseFloat(live.declaration)) < 0.0001)
      inputs.push({ expression, field, node, scales, property: live.property })
  }
  if (inputs.length === 1) return inputs[0]
}

/** Relate the actual innerHTML owner to an Object.entries key, independent
 * of row order, label and numerical result. No handler or script is replayed. */
export function htmlProgramOrigin(analysis: HtmlSourceAnalysis, probe: HtmlElementProbe) {
  const { markup } = probe
  if (!markup) return
  const owner = probe.path.at(-1 - markup.depth), ast = analysis.inlineProgram(markup.script)
  if (!owner || !ast) return
  const clue = (label: string, node: AnyNode, preview = ast.source(node)): HtmlSourceClue => ({
    label, preview, address: { kind: 'text', from: ast.script(node).offset + node.start, to: ast.script(node).offset + node.end },
  })
  const matches: { title: string; clues: HtmlSourceClue[] }[] = []
  for (const loop of ast.nodes) {
    if (loop.type !== 'ForOfStatement' || loop.body.type !== 'BlockStatement' || loop.left.type !== 'VariableDeclaration'
      || loop.right.type !== 'CallExpression' || ast.source(loop.right.callee) !== 'Object.entries') continue
    const pattern = loop.left.declarations[0]?.id, list = loop.right.arguments[0]
    if (pattern?.type !== 'ArrayPattern' || !list || list.type !== 'Identifier') continue
    const [key, item] = pattern.elements.map(node => node && ast.ref(node))
    const data = constant(ast, list)
    if (!key || !item || data?.type !== 'ObjectExpression') continue
    const statements = loop.body.body.flatMap(node => node.type === 'ExpressionStatement' ? [node.expression] : [])
    for (const write of statements) {
      if (write.type !== 'AssignmentExpression' || write.operator !== '=' || write.left.type !== 'MemberExpression'
        || property(write.left.property, write.left.computed) !== 'innerHTML') continue
      const element = write.left.object, binding = ast.ref(element), init = constant(ast, element)
      if (!binding || init?.type !== 'CallExpression') continue
      // The renderer can put a different record into a keyed slot. A key
      // identifies the slot, never by itself the data displayed in it.
      const inputs = parts(write.right).filter(part => typeof part !== 'string')
      const singleRow = inputs.length > 0 && inputs.every(part => part.type === 'MemberExpression' && ast.ref(part.object) === item)
      const classes = statements.flatMap(node => node.type === 'AssignmentExpression' && node.operator === '='
        && node.left.type === 'MemberExpression' && ast.ref(node.left.object) === binding
        && property(node.left.property, node.left.computed) === 'className' ? [node.right] : [])
      const selector = init.arguments[0]
      for (const [id, entry] of fields(data) ?? []) {
        if (entry.type !== 'ObjectExpression') continue
        const query = selector && keyedValue(ast, selector, key, id)
        const keyedControl = query && markup.keys.some(([name, value]) => value === id
          && (query.includes('[' + name + '="' + id + '"]') || query.includes('[' + name + "='" + id + "']")))
        const keyedClass = classes.length === 1 && keyedValue(ast, classes[0], key, id) === owner.classes
        if (!keyedClass && !keyedControl) continue
        const row = fields(entry)
        if (!row) continue
        const input = position(ast, write.right, probe, item, row)
        if (!input && !singleRow) continue
        const ref = list.name + '.' + id
        const title = [...row.values()].map(value => string(value)).filter(Boolean).slice(0, 2).join(' · ') || ref
        const clues: HtmlSourceClue[] = []
        if (input) {
          clues.push(clue('数据', input.node, ref + '.' + input.field + ' = ' + ast.source(input.node)),
            clue('位置 · ' + input.property, input.expression))
          for (const scale of input.scales) clues.push(clue('比例尺', scale.node, scale.name + ' = ' + ast.source(scale.node)))
        }
        clues.push(clue('数据行', entry, ref + ' ' + ast.source(entry)))
        if (keyedControl) {
          clues.push(clue('控件', init))
          for (const call of statements) if (call.type === 'CallExpression' && call.callee.type === 'MemberExpression'
            && ast.ref(call.callee.object) === binding && property(call.callee.property, call.callee.computed) === 'addEventListener'
            && string(call.arguments[0]) === 'click') clues.push(clue('点击', call, ast.source(call).split('\n')[0]))
        }
        matches.push({ title, clues })
      }
    }
  }
  if (matches.length === 1) return matches[0]
}
