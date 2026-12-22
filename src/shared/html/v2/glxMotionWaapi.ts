import type { AnyNode } from 'acorn'
import { selectOne } from 'css-select'
import type { Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { escapeHtmlAttribute } from '../htmlSourceEscaping'
import { parseHtmlStartTag } from '../htmlSourceScanner'
import { number, property, scripts, string, syntax } from '../programRouteSyntax'
import type { Element } from './glxMotionCss'
import { revise, validateTiming, type GlxMotionTrack, type MotionFrame, type MotionTiming } from './glxMotionTypes'

function object(node: AnyNode | undefined) {
  if (node?.type !== 'ObjectExpression') return
  const fields = new Map<string, AnyNode>()
  for (const pair of node.properties) {
    if (pair.type !== 'Property' || pair.kind !== 'init' || pair.method || pair.shorthand) return
    const key = property(pair.key, pair.computed)
    if (!key || fields.has(key)) return
    fields.set(key, pair.value)
  }
  return fields
}

// WAAPI offsets are fractions, CSS stop labels are percentages. Do not
// assign fictitious stops to procedural keyframes, or execute author code.
function literalFrames(frames: AnyNode): MotionFrame[] {
  const columns = object(frames)
  if (columns) {
    const result: MotionFrame[] = []
    for (const [name, array] of columns) {
      if (array.type !== 'ArrayExpression' || !array.elements.length || name === 'offset' ||
          result.length && array.elements.length !== result.length) return []
      for (const [index, field] of array.elements.entries()) {
        const literal = string(field) ?? number(field)
        if (literal === undefined) return []
        const percent = array.elements.length === 1 ? 100 : index * 100 / (array.elements.length - 1)
        result[index] ??= { percent, values: {} }
        result[index].values[name] = String(literal)
      }
    }
    return result
  }
  if (frames.type !== 'ArrayExpression') return []
  const rows: MotionFrame[] = []
  let explicit: boolean | undefined
  for (const node of frames.elements) {
    const fields = object(node ?? undefined)
    if (!fields) return []
    const values: Record<string, string> = {}
    const offset = fields.get('offset')
    if (explicit !== undefined && explicit !== !!offset) return []
    explicit = !!offset
    const value = offset ? number(offset) : frames.elements.length === 1 ? 1 : rows.length / (frames.elements.length - 1)
    if (value === undefined || value < 0 || value > 1) return []
    for (const [name, field] of fields) {
      if (name === 'offset') continue
      const literal = string(field) ?? number(field)
      if (literal === undefined) return []
      values[name] = String(literal)
    }
    rows.push({ percent: value * 100, values })
  }
  return rows
}

export function apiMotions(source: string, doc: DOM['document'], all: Element[],
  target: (el: Element) => Pick<GlxMotionTrack, 'label' | 'selector' | 'path' | 'imageIndex'> | undefined) {
  const results: GlxMotionTrack[] = []
  if (!/\banimate\b/.test(source)) return results
  const ast = syntax(scripts(source).inputs)
  const bindings = new Map<AnyNode, Element>()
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
    const fields = number(options) !== undefined ? new Map([['duration', options]]) : object(options)
    if (!fields) continue
    const timing: MotionTiming = {}
    const p = (name: string) => fields.get(name)
    for (const k of ['duration', 'delay', 'iterations'] as const) {
      const n = p(k), value = number(n)
      if (value !== undefined) timing[k] = k === 'iterations' ? value : value / 1000
      if (k === 'iterations' && n?.type === 'Identifier' && n.name === 'Infinity' && ast.bindingAt(n, n.name) === undefined) timing[k] = Infinity
    }
    for (const k of ['direction', 'easing', 'fill'] as const) {
      const value = string(p(k))
      if (value) timing[k] = value
    }
    if (!Object.keys(timing).length) continue
    const script = ast.script(node), attr = script.attribute
    const group = attr ? selected.label + ' · ' + attr.name.slice(2) : '脚本触发 · ' + selected.label
    const id = 'api-' + results.length
    results.push({ ...selected, ...timing, id, group, groupKey: id, kind: 'waapi', shared: 1,
      name: string(p('id')) || 'animate(' + (results.length + 1) + ')',
      frames: literalFrames(frames), editableFrames: false, previewDelay: fields.has('delay') ? timing.delay : 0,
      editFrame() { throw new Error('此动画来自程序，请在源码中修改关键帧。') },
      write(patch) {
        validateTiming(patch, timing)
        const code = revise(script.code, Object.entries(patch).map(([key, next]) => {
          const span = p(key)!
          const value = typeof next === 'string' ? JSON.stringify(next) : key === 'iterations' ? String(next) : String(+(next * 1000).toFixed(6))
          return { from: span.start, to: span.end, value }
        }))
        const value = attr ? escapeHtmlAttribute(code, attr.quote) : code
        const end = attr?.valueSpan?.end ?? script.offset + script.code.length
        return source.slice(0, script.offset) + value + source.slice(end)
      },
    })
  }
  return results
}
