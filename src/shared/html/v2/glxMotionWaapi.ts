import { tokenizer, type AnyNode, type ArrayExpression } from 'acorn'
import { selectOne } from 'css-select'
import type { Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { escapeHtmlAttribute } from '../htmlSourceEscaping'
import { parseHtmlStartTag } from '../htmlSourceScanner'
import { number, property, scripts, string, syntax } from '../programRouteSyntax'
import type { Element } from './glxMotionCss'
import { revise, validateTiming, type GlxMotionTrack, type MotionTiming, type Replacement } from './glxMotionTypes'

function object(node: AnyNode | undefined) {
  if (node?.type !== 'ObjectExpression') return
  const fields = new Map<string, AnyNode>()
  for (const pair of node.properties) {
    if (pair.type !== 'Property' || pair.kind !== 'init' || pair.method) return
    const key = property(pair.key, pair.computed)
    if (!key || key === '__proto__' || fields.has(key)) return
    fields.set(key, pair.value)
  }
  return fields
}

// WAAPI offsets are fractions, CSS stop labels are percentages. Do not
// assign fictitious stops to procedural keyframes, or execute author code.
function literalFrames(frames: AnyNode) {
  const columns = object(frames)
  const rows: Map<string, AnyNode>[] = []
  if (columns) {
    for (const [name, array] of columns) {
      if (array.type !== 'ArrayExpression' || !array.elements.length ||
          rows.length && array.elements.length !== rows.length) return []
      for (const [index, field] of array.elements.entries()) {
        if (!field) return []
        rows[index] ??= new Map()
        rows[index].set(name, field)
      }
    }
  } else if (frames.type === 'ArrayExpression') {
    for (const node of frames.elements) {
      const fields = object(node ?? undefined)
      if (!fields) return []
      rows.push(fields)
    }
  }
  // Implicit positions are evenly spaced between the neighboring fixed stops.
  const offsets: number[] = []
  for (const [index, fields] of rows.entries()) {
    const offset = fields.get('offset')
    const implicit = !offset || offset.type === 'Literal' && offset.value === null
    if (implicit && index > 0 && index < rows.length - 1) continue
    const value = implicit ? (index === rows.length - 1 ? 1 : 0) : number(offset)
    const start = offsets.length - 1, previous = offsets[start]
    if (value === undefined || value < 0 || value > 1 || start >= 0 && value <= previous) return []
    for (let i = start + 1; i < index; i++) offsets[i] = previous + (value - previous) * (i - start) / (index - start)
    offsets[index] = value
  }
  const stops = []
  for (const [index, fields] of rows.entries()) {
    const values: Record<string, string> = {}
    for (const [name, field] of fields) {
      if (name === 'offset') continue
      const literal = string(field) ?? number(field)
      if (literal === undefined) return []
      values[name] = String(literal)
    }
    stops.push({ percent: offsets[index] * 100, offset: offsets[index], values, fields })
  }
  return stops
}

function frameValue(name: string, input: string, field?: AnyNode) {
  const text = input.trim()
  const key = name === 'easing' ? 'animation-timing-function' : name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  if (!text || (name === 'composite' ? !/^(auto|replace|add|accumulate)$/.test(text)
    : globalThis.CSS?.supports && !CSS.supports(key, text))) throw new Error('请填写有效的关键帧属性值。')
  if (number(field) !== undefined && Number.isFinite(Number(text))) return String(Number(text))
  return JSON.stringify(text).replaceAll('<', '\\u003c')
}

function addProperty(array: ArrayExpression, index: number, property: string): Replacement {
  const from = array.elements[index]!.start + 1
  return { from, to: from, value: property + ', ' }
}

function insertTranslation(code: string, array: ArrayExpression, stops: ReturnType<typeof literalFrames>, percent: number, value: string) {
  const next = stops.findIndex(s => s.percent > percent)
  const index = next < 0 ? stops.length : next
  const edits: Replacement[] = []
  // Pin only the two neighbours. The other implicit offsets still interpolate
  // over the same interval, even when one neighbour used an explicit null.
  for (const i of [index - 1, index]) {
    if (i <= 0 || i >= stops.length - 1) continue
    const field = stops[i].fields.get('offset')
    const offset = String(stops[i].offset)
    if (!field) edits.push(addProperty(array, i, 'offset: ' + offset))
    else if (field.type === 'Literal' && field.value === null) edits.push({ from: field.start, to: field.end, value: offset })
  }
  // Acorn omits surrounding parentheses. Insert after the actual separator,
  // never inside the previous or next expression or its comments.
  let from = array.start + 1, append = false
  if (index) {
    const left = array.elements[index - 1]!.end
    const gap = code.slice(left, array.elements[index]?.start ?? array.end - 1)
    const comma = [...tokenizer(gap, { ecmaVersion: 'latest' })].find(token => token.type.label === ',')
    if (comma) from = left + comma.end
    else { from = array.end - 1; append = true }
  }
  const row = '{offset: ' + percent / 100 + ', translate: ' + frameValue('translate', value) + '}'
  edits.push({ from, to: from, value: append ? ', ' + row : row + ', ' })
  return edits
}

export function apiMotions(source: string, doc: DOM['document'], all: Element[],
  target: (el: Element) => Pick<GlxMotionTrack, 'label' | 'selector' | 'path' | 'imageIndex'> | undefined) {
  const results: GlxMotionTrack[] = []
  if (!/\banimate\b/.test(source)) return results
  const ast = syntax(scripts(source).inputs)
  const bindings = new Map<AnyNode, Element>()
  function constant(expr: AnyNode) {
    if (expr.type !== 'Identifier') return
    const id = ast.bindingAt(expr, expr.name)
    const binding = id && ast.parent(id)
    if (binding?.type !== 'VariableDeclarator' || binding.id !== id) return
    const declaration = ast.parent(binding)
    if (declaration?.type === 'VariableDeclaration' && declaration.kind === 'const') return binding
  }
  // A primitive const can govern an independent timer too. Edit just the use.
  function numeric(expr?: AnyNode) {
    return number(expr?.type === 'Identifier' ? constant(expr)?.init : expr)
  }
  // Arrays and objects are mutable even under const. Only follow a declaration
  // when this animate call is its sole reference in the same script.
  function argument(expr: AnyNode) {
    const binding = constant(expr)
    if (expr.type !== 'Identifier' || !binding?.init || ast.script(binding) !== ast.script(expr) ||
      !['ArrayExpression', 'ObjectExpression'].includes(binding.init.type)) return expr
    const reused = ast.nodes.some(n => n.type === 'Identifier' && n.name === expr.name && n !== binding.id &&
      n !== expr && ast.bindingAt(n, n.name) === binding.id)
    return reused ? expr : binding.init
  }
  function resolve(expr: AnyNode) {
    if (expr.type === 'Identifier') {
      const key = ast.bindingAt(expr, expr.name)
      if (key) return bindings.get(key)
      if (key === undefined) return all.find(el => el.attribs.id === expr.name)
    }
    if (expr.type === 'ThisExpression' && ast.script(expr).attribute && ast.enclosing(expr)?.type === 'Program') {
      const at = ast.script(expr).offset
      return all.find(el => el.startIndex !== null && el.startIndex < at && (parseHtmlStartTag(source, el.startIndex)?.end ?? 0) > at)
    }
    if (expr.type !== 'CallExpression' || expr.callee.type !== 'MemberExpression') return
    const member = expr.callee, arg = string(expr.arguments[0])
    if (!arg || member.object.type !== 'Identifier' || member.object.name !== 'document' || ast.bindingAt(expr, 'document') !== undefined) return
    const method = property(member.property, member.computed)
    if (method === 'getElementById') return all.find(el => el.attribs.id === arg)
    if (method === 'querySelector') {
      try { return selectOne<DOM['node'], Element>(arg, doc) ?? undefined } catch { return }
    }
  }
  for (const node of ast.nodes) {
    const parent = ast.parent(node)
    if (node.type === 'VariableDeclarator' && node.init && node.id.type === 'Identifier' &&
        parent?.type === 'VariableDeclaration' && parent.kind === 'const') {
      const el = resolve(node.init)
      if (el) bindings.set(node.id, el)
    }
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' ||
      property(node.callee.property, node.callee.computed) !== 'animate' || node.arguments.length !== 2) continue
    const el = resolve(node.callee.object), selected = el && target(el)
    if (!selected) continue
    const [frames, options] = node.arguments
    const fields = numeric(options) !== undefined ? new Map([['duration', options]]) : object(argument(options))
    const literal = argument(frames)
    const stops = literalFrames(literal)
    const timing: MotionTiming = {}
    const p = (name: string) => fields?.get(name)
    for (const k of ['duration', 'delay', 'iterations'] as const) {
      const n = p(k), value = numeric(n)
      if (value !== undefined) timing[k] = k === 'iterations' ? value : value / 1000
      if (k === 'iterations' && n?.type === 'Identifier' && n.name === 'Infinity' && ast.bindingAt(n, n.name) === undefined) timing[k] = Infinity
    }
    for (const k of ['direction', 'easing', 'fill'] as const) {
      const value = string(p(k))
      if (value) timing[k] = value
    }
    const editableFrames = stops.some(stop => Object.keys(stop.values).length)
    if (!Object.keys(timing).length && !editableFrames) continue
    const script = ast.script(node), attr = script.attribute
    function update(edits: Replacement[]) {
      const code = revise(script.code, edits)
      const value = attr ? escapeHtmlAttribute(code, attr.quote) : code
      const end = attr?.valueSpan?.end ?? script.offset + script.code.length
      return source.slice(0, script.offset) + value + source.slice(end)
    }
    const group = attr ? selected.label + ' · ' + attr.name.slice(2) : '脚本触发 · ' + selected.label
    const id = 'api-' + results.length
    results.push({ ...selected, ...timing, id, group, groupKey: id, kind: 'waapi', shared: 1,
      name: string(p('id')) || 'animate(' + (results.length + 1) + ')',
      frames: stops.map(({ percent, values }) => ({ percent, values })), editableFrames,
      previewDelay: fields && !fields.has('delay') ? 0 : timing.delay,
      editFrame(change) {
        const percent = change.percent ?? change.at
        if (!editableFrames || change.remove || !change.values || percent === undefined || !Number.isFinite(percent) ||
          percent < 0 || percent > 100 || (change.at !== undefined && change.at !== percent))
          throw new Error('此动画只能调整已有关键帧的属性值。')
        const index = stops.findIndex(s => Math.abs(s.percent - percent) < 1e-9)
        const stop = stops[index]
        if (!stop) {
          if (literal.type === 'ArrayExpression' && change.at === undefined && Object.keys(change.values).length === 1 &&
              typeof change.values.translate === 'string')
            return update(insertTranslation(script.code, literal, stops, percent, change.values.translate))
          throw new Error('请选择关键帧已有的属性。')
        }
        return update(Object.entries(change.values).map(([name, next]) => {
          const field = stop.fields.get(name)
          if (literal.type === 'ArrayExpression' && !field && name === 'translate' && next !== null)
            return addProperty(literal, index, 'translate: ' + frameValue(name, next))
          if (!field || name === 'offset' || next === null) throw new Error('请选择关键帧已有的属性。')
          return { from: field.start, to: field.end, value: frameValue(name, next, field) }
        }))
      },
      write(patch) {
        validateTiming(patch, timing)
        return update(Object.entries(patch).map(([key, next]) => {
          const span = p(key)!
          const pair = ast.parent(span)
          const prefix = pair?.type === 'Property' && pair.shorthand ? key + ': ' : ''
          const value = typeof next === 'string' ? JSON.stringify(next) : key === 'iterations' ? String(next) : String(+(next * 1000).toFixed(6))
          return { from: span.start, to: span.end, value: prefix + value }
        }))
      },
    })
  }
  return results
}
