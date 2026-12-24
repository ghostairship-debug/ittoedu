import type { AnyNode, CallExpression } from 'acorn'
import { selectAll } from 'css-select'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { escapeHtmlAttribute } from '../../shared/html/htmlSourceEscaping'
import type { HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { isFunction, number, property, scripts, string, syntax } from '../../shared/html/programRouteSyntax'
import { gestureScripts } from '../../shared/html/v2/glxGestureSource'

export type EventEdit = { target?: string; threshold?: number; waitMs?: number }
export type EventSite = {
  method: string; id?: string; slot: number; event?: string; start: number; label?: string
  inline: boolean; singleClick: boolean; shared?: number; classTarget?: string; condition?: string; threshold?: number; waitMs?: number
  sharedThreshold?: boolean; cancelsDefault?: boolean
  write?(edit: EventEdit): string
}

const member = (n: AnyNode) => n.type === 'MemberExpression' ? property(n.property, n.computed) : undefined
const literal = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c')

// Resolve only the enclosing binding and the literal operands of this call.
// Never reconstruct the listener, rebind it, or execute it to guess its result.
export function eventSites(source: string, nodes: HtmlSourceNode[], managed = gestureScripts(source)) {
  const sites: EventSite[] = []
  if (!/reader|classList/.test(source)) return sites
  const ast = syntax(scripts(source, 'html', undefined, 'interactive').inputs
    .filter(s => !managed.some(g => g.rules && g.from <= s.offset && s.offset < g.to)))
  const global = (node: AnyNode, name: string) => node.type === 'Identifier' && node.name === name && ast.bindingAt(node, name) === undefined
  const constant = (node: AnyNode) => {
    if (node.type !== 'Identifier') return node
    const id = ast.bindingAt(node, node.name), declaration = id && ast.parent(id)
    const statement = declaration && ast.parent(declaration)
    return declaration?.type === 'VariableDeclarator' && declaration.id === id && declaration.init &&
      statement?.type === 'VariableDeclaration' && statement.kind === 'const' ? declaration.init : node
  }
  let doc: DOM['document'] | undefined
  function matches(selector: string) {
    doc ??= parse(source, { treeAdapter: adapter, sourceCodeLocationInfo: true })
    try {
      return selectAll<DOM['node'], DOM['element']>(selector, doc)
        .map(el => nodes.findIndex(n => !!n.address && n.address.from === el.startIndex)).filter(i => i >= 0)
    } catch { return [] }
  }
  function resolve(expr: AnyNode) {
    const n = constant(expr)
    if (n.type === 'Identifier' && global(n, n.name)) return nodes.findIndex(item => item.attributes.id === n.name)
    if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || !global(n.callee.object, 'document')) return -1
    const key = string(n.arguments[0])
    if (!key) return -1
    if (member(n.callee) === 'getElementById') return nodes.findIndex(item => item.attributes.id === key)
    return member(n.callee) === 'querySelector' ? matches(key)[0] ?? -1 : -1
  }
  type Binding = { event: string; slot: number }
  const handlers = new Map<AnyNode, Binding | null>()
  function bind(target: AnyNode, name: string | undefined, callback?: AnyNode) {
    if (!name || !callback) return
    let fn = constant(callback)
    if (fn.type === 'Identifier') {
      const id = ast.bindingAt(fn, fn.name), declaration = id && ast.parent(id)
      if (declaration?.type === 'FunctionDeclaration') fn = declaration
    }
    if (!isFunction(fn)) return
    handlers.set(fn, handlers.has(fn) ? null : { event: name, slot: resolve(target) })
  }
  for (const n of ast.nodes) {
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && member(n.callee) === 'addEventListener')
      bind(n.callee.object, string(n.arguments[0]) ?? undefined, n.arguments[1])
    if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && member(n.left)?.startsWith('on'))
      bind(n.left.object, member(n.left)?.slice(2), n.right)
  }

  function site(call: CallExpression, method: string, classTarget?: string) {
    const script = ast.script(call), arg = call.arguments[0], id = string(arg) ?? undefined
    let event = script.attribute?.name.slice(2)
    let slot = script.attribute ? nodes.findLastIndex(n => n.address && n.address.from < script.offset && n.address.to > script.offset) : -1
    let shared: number[] | undefined
    let sharedThreshold = false, cancelsDefault = false
    let threshold: AnyNode | undefined, wait: AnyNode | undefined, condition: string | undefined
    const tests: AnyNode[] = []
    let child: AnyNode = call
    for (let p = ast.parent(child); p; child = p, p = ast.parent(child)) {
      if (p.type === 'IfStatement' || p.type === 'ConditionalExpression') {
        if (child !== p.test) {
          const yes = child === p.consequent
          if (yes) tests.push(p.test)
          if (!condition) {
            condition = (yes ? '' : '否则 · ') + ast.source(p.test).trim().slice(0, 72)
            if (p.test.type === 'BinaryExpression' && /^(?:[<>]=?|[!=]==?)$/.test(p.test.operator)) {
              const { left, right } = p.test
              threshold = number(right) !== undefined ? right : number(left) !== undefined ? left : undefined
              sharedThreshold = !!threshold && !!p.alternate
            }
          }
        }
      }
      if (p.type === 'BlockStatement') {
        for (const s of p.body) {
          if (s === child) break
          if (s.type !== 'IfStatement' || s.alternate || s.test.type !== 'UnaryExpression' || s.test.operator !== '!') continue
          const body = s.consequent.type === 'BlockStatement' ? s.consequent.body : [s.consequent]
          if (body.length === 1 && body[0].type === 'ReturnStatement') tests.push(s.test.argument)
        }
      }
      if (p.type === 'CallExpression' && p.arguments[0] === child && global(p.callee, 'setTimeout') &&
        number(p.arguments[1]) !== undefined) wait ??= p.arguments[1]
      if (p.type === 'FunctionExpression' || p.type === 'ArrowFunctionExpression' || p.type === 'FunctionDeclaration') {
        const handler = handlers.get(p)
        if (!handler) {
          const timer = ast.parent(p)
          if (timer?.type === 'CallExpression' && timer.arguments[0] === p && global(timer.callee, 'setTimeout')) continue
          break
        }
        event = handler.event
        slot = handler.slot
        const param = p.params[0]
        let delegate: AnyNode | undefined
        const target = (n: AnyNode) => n.type === 'MemberExpression' && member(n) === 'target' &&
          n.object.type === 'Identifier' && ast.bindingAt(n.object, n.object.name) === param
        for (const test of tests) {
          const t = constant(test)
          let candidates: number[] | undefined
          if (t.type === 'CallExpression' && t.callee.type === 'MemberExpression' && target(t.callee.object) &&
            ['matches', 'closest'].includes(member(t.callee) ?? '')) candidates = matches(string(t.arguments[0]) || '')
          if (t.type === 'BinaryExpression' && ['===', '=='].includes(t.operator) &&
            t.left.type === 'MemberExpression' && target(t.left.object) && member(t.left) === 'id' && string(t.right))
            candidates = nodes.flatMap((n, i) => n.attributes.id === string(t.right) ? [i] : [])
          if (!candidates) continue
          const box = nodes[handler.slot]?.address
          if (box) candidates = candidates.filter(i => nodes[i].address!.from >= box.from && nodes[i].address!.to <= box.to)
          slot = candidates[0] ?? -1
          if (slot >= 0) delegate = test
          if (candidates.length > 1) shared = candidates
          break
        }
        // The reader honors defaultPrevented for both href and data-jump.
        // Only a straight-line cancellation is conclusive. A recognized
        // delegate guard rejects *other* elements, not this trigger.
        if (event === 'click' && param && !p.async && p.body.type === 'BlockStatement') {
          for (const s of p.body.body) {
            if (s.type === 'IfStatement' && s.test.type === 'UnaryExpression' && s.test.argument === delegate) continue
            if (s.type === 'VariableDeclaration') continue
            if (s.type !== 'ExpressionStatement') break
            if (s.expression.type !== 'CallExpression') continue
            const callee = s.expression.callee
            if (callee.type === 'MemberExpression' && member(callee) === 'preventDefault' &&
              callee.object.type === 'Identifier' && ast.bindingAt(callee.object, callee.object.name) === param) {
              cancelsDefault = true
              break
            }
          }
        }
        break
      }
    }
    const body = script.root.type === 'Program' ? script.root.body : []
    const singleClick = !classTarget && event === 'click' && !!script.attribute && body.length === 1 && body[0].type === 'ExpressionStatement' &&
      body[0].expression === call && (method === 'back' ? !call.arguments.length : call.arguments.length === 1)
    const result: EventSite = { method, id, slot, event, inline: !!script.attribute, singleClick, start: script.offset + call.start,
      label: script.label, condition, classTarget, sharedThreshold, cancelsDefault, threshold: number(threshold), waitMs: number(wait) }
    if (slot >= 0 && (id || threshold || wait) && (method === 'go' || method === 'camera' || classTarget)) result.write = patch => {
      const changes: { start: number; end: number; value: string }[] = []
      if (patch.target !== undefined && patch.target !== id) {
        if (!id || !patch.target || classTarget && /\s/.test(patch.target)) throw new Error('请填写有效的目标或类名。')
        changes.push({ start: arg.start, end: arg.end, value: literal(patch.target) })
      }
      for (const [key, n] of [['threshold', threshold], ['waitMs', wait]] as const) {
        const value = patch[key]
        if (value === undefined || value === result[key]) continue
        if (!n || !Number.isFinite(value) || key === 'waitMs' && value < 0) throw new Error('请填写有效的阈值或等待时间。')
        changes.push({ start: n.start, end: n.end, value: String(value) })
      }
      if (!changes.length) return source
      let code = script.code
      for (const c of changes.sort((a, b) => b.start - a.start)) code = code.slice(0, c.start) + c.value + code.slice(c.end)
      const attr = script.attribute
      return source.slice(0, script.offset) + (attr ? escapeHtmlAttribute(code, attr.quote) : code) +
        source.slice(attr?.valueSpan?.end ?? script.offset + script.code.length)
    }
    if (shared) for (const slot of shared) sites.push({ ...result, slot, shared: shared.length })
    else sites.push(result)
  }
  for (const call of ast.nodes) {
    if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression') continue
    const owner = call.callee.object, method = member(call.callee)
    if (!method) continue
    if (['go','camera','outlet','jump','next','previous','restart','back'].includes(method) &&
      (global(owner, 'reader') || owner.type === 'MemberExpression' && member(owner) === 'reader' && global(owner.object, 'window')))
      site(call, method)
    if (owner.type === 'MemberExpression' && member(owner) === 'classList' && ['toggle', 'add', 'remove'].includes(method) &&
      string(call.arguments[0])) site(call, method, ast.source(owner.object))
  }
  return sites
}
