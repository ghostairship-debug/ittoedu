import type { AnyNode } from 'acorn'
import { domPagePlan } from './htmlDOMPages'
import { isFunction, number, previewSetter, property, string, type Syntax } from './programRouteSyntax'
import type { ProgramRoutes } from './programRoutes'

function member(node: AnyNode, name: string) {
  return node.type === 'MemberExpression' && property(node.property, node.computed) === name ? node.object : undefined
}

// A second common source of a page sequence is the document itself. Follow
// the actual NodeList and the active-class changes, without executing the deck.
function collection(node: AnyNode) {
  if (node.type === 'ArrayExpression' && node.elements.length === 1 && node.elements[0]?.type === 'SpreadElement') {
    node = node.elements[0].argument
  }
  if (node.type === 'CallExpression' && node.arguments.length === 1) {
    const array = member(node.callee, 'from')
    if (array?.type === 'Identifier' && array.name === 'Array') node = node.arguments[0]
  }
  if (node.type !== 'CallExpression') return
  const document = member(node.callee, 'querySelectorAll')
  const selector = string(node.arguments[0])?.trim()
  if (document?.type === 'Identifier' && document.name === 'document' && selector
    && /^(?:[a-z][\w-]*)?(?:\.[\w-]+)?$/i.test(selector)) return selector
}

/** Prove an exclusive visibility change on the same list, its own ordinal and
 * the program's numeric cursor. A loop which merely numbers cards or highlights
 * an answer is not a page setter. */
function visibilitySetter(loop: AnyNode, syntax: Syntax) {
  const { ref, enclosing, nodes } = syntax
  if (loop.type !== 'CallExpression' || !isFunction(loop.arguments[0])) return
  const callback = loop.arguments[0]
  if (callback.params.length < 2) return
  const element = ref(callback.params[0]), ordinal = ref(callback.params[1])
  if (!element || !ordinal) return
  const same = (node?: AnyNode) => node && ref(node) === element
  // One page turn may update more than one attribute in the same loop.
  const flags = new Set<'hidden' | 'aria-hidden' | 'display'>()
  let name: string | undefined, marker: string | undefined
  let selected: string | undefined
  for (const write of nodes) {
    let test: AnyNode | undefined, positive = false
    let inactive: 'hidden' | 'aria-hidden' | 'display' | undefined, active: string | undefined
    if (write.type === 'AssignmentExpression' && write.operator === '=') {
      const style = member(write.left, 'display')
      if (same(member(write.left, 'hidden'))) { test = write.right; inactive = 'hidden' }
      else if (style && same(member(style, 'style')) && write.right.type === 'ConditionalExpression') {
        const yes = string(write.right.consequent), no = string(write.right.alternate)
        if (yes === undefined || no === undefined || (yes === 'none') === (no === 'none')) continue
        positive = no === 'none'
        inactive = 'display'
        test = write.right.test
      }
    } else if (write.type === 'CallExpression') {
      const classes = member(write.callee, 'toggle'), key = string(write.arguments[0])
      if (classes && same(member(classes, 'classList')) && key) {
        positive = true
        active = key
        test = write.arguments[1]
      } else if ((key === 'aria-hidden' && same(member(write.callee, 'setAttribute')))
        || (key === 'hidden' && same(member(write.callee, 'toggleAttribute')))) {
        test = write.arguments[1]
        inactive = key
      }
    }
    if (!test || enclosing(write) !== callback) continue
    if (test.type === 'CallExpression' && test.callee.type === 'Identifier' && test.callee.name === 'String')
      test = test.arguments[0]
    if (test?.type !== 'BinaryExpression' || !(positive ? ['===', '=='] : ['!==', '!=']).includes(test.operator)) continue
    const cursor = ref(test.left) === ordinal ? ref(test.right) : ref(test.right) === ordinal ? ref(test.left) : undefined
    if (!cursor || selected && cursor !== selected) continue
    const owner = enclosing(loop)
    if (owner?.type === 'FunctionDeclaration' && owner.params.length === 1 && cursor === ref(owner.params[0])) {
      for (const n of nodes) {
        if (n.type !== 'AssignmentExpression' || ref(n.right) !== cursor || enclosing(n) !== owner) continue
        const position = ref(n.left)
        if (position && owner.id && previewSetter(syntax, position) === owner.id.name) {
          name = owner.id.name
          break
        }
      }
    } else name = previewSetter(syntax, cursor)
    if (!name) continue
    selected = cursor
    if (inactive) flags.add(inactive)
    marker ??= active
  }
  if (name) return { name, active: marker, inactive: flags }
}

export function sectionRoutes(html: string, syntax: Syntax) {
  const { nodes, ref, enclosing } = syntax
  for (const list of nodes) {
    const variable = list.type === 'VariableDeclarator' && list.id.type === 'Identifier' ? list : undefined
    const query = variable?.init ?? (list.type === 'CallExpression' ? member(list.callee, 'forEach') : undefined)
    if (!query) continue
    const selector = collection(query), key = variable && ref(variable.id)
    if (!selector || (variable && !key)) continue
    const name = variable?.id.type === 'Identifier' ? variable.id.name : selector
    let setter = variable ? undefined : visibilitySetter(list, syntax)
    if (variable) for (const call of nodes) {
      if (call.type !== 'CallExpression') continue
      const source = member(call.callee, 'forEach')
      if (source && ref(source) === key && (setter = visibilitySetter(call, syntax))) break
    }
    const toggles = !key || setter ? [] : nodes.flatMap(call => {
      if (call.type !== 'CallExpression' || call.arguments.length !== 1) return []
      const method = member(call.callee, 'add') ? 'add' : 'remove'
      const owner = member(call.callee, method)
      const read = owner && member(owner, 'classList')
      const active = string(call.arguments[0])
      if (read?.type !== 'MemberExpression' || !read.computed || ref(read.object) !== key || !active || /\s/.test(active)) return []
      return [{ method, active, index: ref(read.property), fn: enclosing(call) }]
    })
    const first = toggles[0]
    if (!setter && (!first?.index || toggles.length !== 2 || toggles[1].method === first.method || toggles[1].index !== first.index
      || toggles[1].active !== first.active || toggles[1].fn !== first.fn)) continue
    if (!setter && !nodes.some(n => n.type === 'VariableDeclarator' && ref(n.id) === first.index && number(n.init) === 0)) continue
    const fn = first?.fn?.type === 'FunctionDeclaration' && first.fn.id && ref(first.fn.id)
    const fixed = !setter && nodes.some(n =>
      n.type === 'MemberExpression' && n.computed && ref(n.object) === key && ref(n.property) !== first?.index
      || fn && n.type === 'CallExpression' && ref(n.callee) === fn && (number(n.arguments[0]) ?? 0) !== 0)
    const plan = domPagePlan(html, undefined, { selector, ast:syntax, setter:!!setter, active:first?.active ?? setter?.active,
      inactive:setter?.inactive, fixed })
    if (!plan) continue
    const { pages, orderIssue } = plan.overview
    const routes: ProgramRoutes = {
      name, pages: pages.map(page => ({ ...page, fields: [] })), fixed: [], conditions: [], relative: !orderIssue,
      previewFunction: setter?.name || (first?.index ? previewSetter(syntax, first.index) : undefined),
      ...(setter && { previewSelector: selector }), orderIssue,
    }
    return { routes, edit: plan.edit }
  }
}
