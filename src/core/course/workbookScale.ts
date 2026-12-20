import { parse, type AnyNode } from 'acorn'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { isFunction, number, scripts, string, syntax, type Syntax } from '../../shared/html/programRouteSyntax'
import { flattenHtmlSourceNodes, inspectHtmlSource } from '../../shared/html/htmlSourceStructure'

function name(node: AnyNode) {
  return node.type === 'Identifier' ? node.name : node.type === 'Literal' ? String(node.value) : ''
}

function member(node: AnyNode, key: string) {
  return node.type === 'MemberExpression' && name(node.property) === key ? node.object : undefined
}

function selector(node?: AnyNode) {
  if (node?.type !== 'CallExpression' || node.arguments[0]?.type !== 'Literal') return
  const arg = name(node.arguments[0])
  return member(node.callee, 'querySelector') ? arg : '#' + arg
}

// A ruler drawn in equal intervals can share its upper bound with several
// percentage marks. Only change a declaration whose reads are all visual.
// The counter must supply labels alone, not select rows or run a decision.
function fixedScale(html: string) {
  const { inputs, opaque } = scripts(html)
  if (opaque.length || scanHtmlSource(html).tokens.some(token => token.kind === 'start-tag' && token.name === 'script'
      && token.attributes?.some(a => a.name === 'src'))) return
  const ast = syntax(inputs)
  const uses = new Map<AnyNode, AnyNode[]>()
  for (const node of ast.nodes) {
    if (node.type !== 'Identifier') continue
    const id = ast.bindingAt(node, node.name)
    if (!id || node === id) continue
    const group = uses.get(id) ?? []
    group.push(node)
    uses.set(id, group)
  }
  const axes = []
  for (const loop of ast.nodes) {
    if (loop.type !== 'ForStatement' || ast.script(loop).attribute || loop.test?.type !== 'BinaryExpression' || loop.test.operator !== '<='
      || loop.init?.type !== 'VariableDeclaration' || loop.init.declarations.length !== 1
      || loop.update?.type !== 'AssignmentExpression' || loop.update.operator !== '+=') continue
    const counter = loop.init.declarations[0], { left, right } = loop.test, update = loop.update, step = update.right
    if (number(counter.init) !== 0 || left.type !== 'Identifier' || right.type !== 'Identifier'
      || ast.bindingAt(left, left.name) !== counter.id || ast.ref(loop.update.left) !== ast.key(counter.id)) continue
    const id = ast.bindingAt(right, right.name), declaration = id && ast.parent(id)
    if (!id || id.type !== 'Identifier' || ast.script(id) !== ast.script(loop) || declaration?.type !== 'VariableDeclarator' || declaration.id !== id || !declaration.init) continue
    const owner = ast.parent(declaration)
    if (owner?.type !== 'VariableDeclaration' || owner.kind !== 'const' || ast.parent(owner)?.type === 'ExportNamedDeclaration') continue
    if (ast.bindingAt(id, 'Math') !== undefined) continue
    const labels = uses.get(counter.id)?.filter(n => n !== left && n !== update.left)
    if (!labels?.length || !labels.every(n => {
      const write = ast.parent(n)
      return write?.type === 'AssignmentExpression' && write.operator === '=' && write.right === n
        && (member(write.left, 'textContent') || member(write.left, 'innerText'))
    })) continue
    const stride = step.type === 'BinaryExpression' && step.operator === '/' && ast.ref(step.left) === ast.key(id) ? step : undefined
    const marks = uses.get(id)?.filter(n => n !== right && n !== stride?.left)
    const extent = marks && marks.length >= 2 ? seriesExtent(ast, marks, id) : undefined
    if (!extent) continue
    const upper = declaration.init
    const interval = number(step)
    const divisions = stride ? number(stride.right) : (number(upper) ?? 0) / (interval || 1)
    if (!divisions || !Number.isSafeInteger(divisions) || divisions < 1 || !stride && !interval) continue
    const range = (value: number) => `Math.ceil(Math.max(${value}, ${extent}) / ${divisions}) * ${divisions}`
    // A subsequent edit changes only the requested bound. Do not replace a
    // calculation that the author has since modified independently.
    const ceiling = upper.type === 'BinaryExpression' ? upper.left : undefined
    const fraction = ceiling?.type === 'CallExpression' && ceiling.arguments[0]
    const limits = fraction && fraction.type === 'BinaryExpression' && fraction.left
    const maximum = stride && limits && limits.type === 'CallExpression' ? number(limits.arguments[0]) : number(upper)
    if (!maximum || maximum < 0 || stride && ast.source(upper) !== range(maximum)) continue
    const edit = (node: AnyNode, text: string) => ({ start: ast.script(node).offset + node.start,
      end: ast.script(node).offset + node.end, text })
    axes.push({ maximum, divisions, change(value?: number) {
      if (value === maximum) return html
      if (!value || value < 0 || !Number.isSafeInteger(value)) throw Error('刻度上限应为正整数。')
      const edits = [edit(upper, range(value)), edit(step, id.name + ' / ' + divisions)]
      return edits.sort((a, b) => b.start - a.start).reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), html)
    } })
  }
  if (axes.length === 1) return axes[0]
}

// Derive the extent from the values that actually feed the marks. In particular
// neither a neighbouring label nor a different column with the same value can
// set the range. Keep the calculation in the author's script for later refreshes.
function seriesExtent(ast: Syntax, references: AnyNode[], bound: AnyNode) {
  const marks = references.map(n => percentageMark(ast, n))
  const values = marks.map(mark => mark?.value)
  if (values.some(n => !n)) return
  if (values.every(n => number(n) !== undefined)) return values.map(n => number(n)!).join(', ')
  let loop = ast.parent(references[0])
  while (loop && loop.type !== 'ForOfStatement' && !isFunction(loop)) loop = ast.parent(loop)
  if (loop?.type !== 'ForOfStatement' || loop.left.type !== 'VariableDeclaration') return
  // Scanning every row is equivalent only when all rows reach both writes.
  // A filtered iteration may contain hidden rows with no numeric values.
  if (loop.body.type !== 'BlockStatement') return
  const statements = loop.body.body
  const last = Math.max(...marks.map(mark => mark!.write.end))
  if (!marks.every(mark => statements.some(s => s.type === 'ExpressionStatement' && s.expression === mark!.write))
    || statements.some(s => s.start < last && s.type !== 'VariableDeclaration' && s.type !== 'ExpressionStatement')) return
  const entry = loop.left.declarations[0].id, iterator = loop.right
  const keyed = entry.type === 'ArrayPattern'
  const row = keyed ? entry.elements[1] : entry
  const collection = iterator.type === 'CallExpression' && iterator.arguments.length === 1 &&
    ast.source(iterator.callee) === (keyed ? 'Object.entries' : 'Object.values') ? iterator.arguments[0] : !keyed && iterator
  if (!collection || collection.type !== 'Identifier' || row?.type !== 'Identifier') return
  const source = ast.bindingAt(collection, collection.name)
  if (!source || source.start >= bound.start || source !== ast.bindingAt(bound, collection.name)
    || ast.bindingAt(bound, 'Object') !== undefined) return
  const fields = new Set<string>()
  for (const value of values) {
    if (value?.type !== 'MemberExpression' || value.computed || value.property.type !== 'Identifier'
      || ast.ref(value.object) !== ast.key(row)) return
    fields.add('row.' + value.property.name)
  }
  return '...Object.values(' + collection.name + ').flatMap(row => [' + [...fields].join(', ') + '])'
}

function percentageMark(ast: Syntax, divisor: AnyNode) {
  const ratio = ast.parent(divisor)
  if (ratio?.type !== 'BinaryExpression' || ratio.operator !== '/' || ratio.right !== divisor) return
  const product = ast.parent(ratio)
  if (product?.type !== 'BinaryExpression' || product.operator !== '*' || number(product.right) !== 100) return
  let node = ast.parent(product), percent = false
  while (node?.type === 'BinaryExpression' && node.operator === '+') {
    if (string(node.right)?.startsWith('%')) percent = true
    node = ast.parent(node)
  }
  if (!percent || node?.type !== 'AssignmentExpression' || node.operator !== '=') return
  const target = node.left
  if (member(target, 'innerHTML') || target.type === 'MemberExpression' && member(target.object, 'style')) return { value: ratio.left, write: node }
}

// A CSS grid, its stacked widths and the marker must all describe the same
// track. Keep the original capacity expression (including any business uses)
// intact. Only rescale the arguments passed to the percentage formatter.
export function workbookScale(html: string): { maximum?: number; divisions?: number; change(value?: number): string } | undefined {
  return gridScale(html) ?? fixedScale(html)
}

function gridScale(html: string) {
  if (!html.includes('setProperty') || !html.includes('.width')) return
  const { roots, rules } = inspectHtmlSource(html)
  const nodes = flattenHtmlSourceNodes(roots)
  const edits: { start: number; end: number; original: string; grid: boolean }[] = []
  let maximum: number | undefined, capacity = ''
  for (const script of nodes) {
    if (script.name !== 'script' || !script.contentSpan) continue
    const { from, to } = script.contentSpan
    const source = html.slice(from, to)
    if (!source.includes('setProperty')) continue
    const calls: AnyNode[] = []
    function collect(node: AnyNode) {
      if (node.type === 'AssignmentExpression' || node.type === 'CallExpression') calls.push(node)
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) { for (const child of value) if (child?.type) collect(child) }
        else if (value?.type) collect(value)
      }
    }
    try { collect(parse(source, { ecmaVersion: 'latest', sourceType: 'module' })) } catch { continue }
    const text = (node: AnyNode) => source.slice(node.start, node.end)
    for (const call of calls) {
      if (call.type !== 'CallExpression') continue
      const style = member(call.callee, 'setProperty')
      const track = style && selector(member(style, 'style'))
      const [key, ticks] = call.arguments
      if (!track || !/^[.#][\w-]+$/.test(track) || key?.type !== 'Literal' || !ticks) continue
      if (!rules.some(rule => rule.selector.split(':')[0] === track && rule.declarations.includes('var(' + name(key) + ')'))) continue
      const matches = nodes.filter(n => track.startsWith('#') ? n.attributes.id === track.slice(1)
        : n.attributes.class?.split(/\s+/).includes(track.slice(1)))
      if (matches.length !== 1 || capacity) return
      const parts = matches[0].children.filter(n => n.kind === 'element')
      if (ticks.type === 'Identifier') capacity = ticks.name
      else if (ticks.type === 'CallExpression' && text(ticks.callee) === 'Math.max'
        && ticks.arguments.length === 2 && ticks.arguments[0].type === 'Identifier'
        && ticks.arguments[1].type === 'Literal' && typeof ticks.arguments[1].value === 'number') {
        capacity = ticks.arguments[0].name
        maximum = ticks.arguments[1].value
      } else return
      const add = (node: AnyNode, original: string, grid = false) =>
        edits.push({ start: from + node.start, end: from + node.end, original, grid })
      add(ticks, capacity, true)
      const seen = new Set()
      let widths = 0, formatter = ''
      for (const assign of calls) {
        if (assign.type !== 'AssignmentExpression' || assign.left.type !== 'MemberExpression') continue
        const prop = name(assign.left.property)
        const target = selector(member(assign.left.object, 'style'))
        if (!target || !['width', 'left'].includes(prop)) continue
        const part = parts.find(n => (n.attributes.id && target === '#' + n.attributes.id)
          || n.attributes.class?.split(/\s+/).some(c => target === track + ' .' + c))
        if (!part) continue
        const rhs = assign.right
        if (seen.has(part) || assign.operator !== '=' || rhs.type !== 'CallExpression' || rhs.arguments.length !== 1) return
        seen.add(part)
        formatter ||= text(rhs.callee)
        if (formatter !== text(rhs.callee)) return
        const ratio = rhs.arguments[0]
        let original: AnyNode = ratio
        if (maximum !== undefined) {
          if (ratio.type !== 'BinaryExpression' || ratio.operator !== '/' || text(ratio.right) !== text(ticks)
            || ratio.left.type !== 'BinaryExpression' || ratio.left.operator !== '*' || text(ratio.left.right) !== capacity) return
          original = ratio.left.left
        }
        const fraction = original.type === 'ConditionalExpression' ? original.alternate : original
        if (fraction.type !== 'BinaryExpression' || fraction.operator !== '/' || text(fraction.right) !== capacity) return
        add(ratio, text(original))
        if (prop === 'width') widths++
      }
      if (widths < 2 || seen.size !== parts.length) return
    }
  }
  if (!capacity) return
  return {
    maximum,
    change(value?: number) {
      if (value === maximum) return html
      if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) throw Error('刻度上限应为正整数。')
      const axis = 'Math.max(' + capacity + ', ' + value + ')'
      let changed = html
      for (const { start, end, original, grid } of edits.sort((a, b) => b.start - a.start)) {
        const next = value === undefined ? original : grid ? axis : '(' + original + ') * ' + capacity + ' / ' + axis
        changed = changed.slice(0, start) + next + changed.slice(end)
      }
      return changed
    },
  }
}
