import type { AnyNode } from 'acorn'
import { controlIdentity } from './programEdgeComparison'
import { isFunction, property, type Syntax } from './programRouteSyntax'

type Patch = { start: number; end: number; text: string }
type Lookup = { id: string; page: number; argument: AnyNode; selector:boolean }

// Only duplicate independently bound controls. A registration may be
// repeated for a new ID, but its listener must read and write the new
// controls, not upper-scope state, another page or an unknown helper.
export function domPageBindings(ast: Syntax, ids: Map<string, number>) {
  const { nodes, script, parent } = ast
  const handled = new Set<AnyNode>()
  const changes: { page: number; duplicate(copy: (id:string) => string): Patch; remove: Patch[] }[] = []
  function lookup(n: AnyNode): Lookup | undefined {
    if (n.type !== 'CallExpression') return
    const match = controlIdentity(n, ast)?.match(/^(getElementById:|querySelector:#)(.+)$/)
    if (!match) return
    const page = ids.get(match[2])
    if (page !== undefined) return { id: match[2], page, selector: match[1] === 'querySelector:#', argument:n.arguments[0] }
  }
  function literal(item: Lookup, copy: (id:string) => string) {
    return JSON.stringify((item.selector ? '#' : '') + copy(item.id)).replace(/</g,'\\u003c')
  }
  function listener(fn: AnyNode, page: number) {
    const references: Lookup[] = []
    for (const node of nodes) {
      if (script(node) !== script(fn) || node.start < fn.start || node.end > fn.end) continue
      if (node.type === 'CallExpression') {
        const read = lookup(node)
        if (read?.page === page) references.push(read)
        else if (!(node.callee.type === 'Identifier' && /^(?:String|Number|Boolean)$/.test(node.callee.name)
            && !ast.ref(node.callee))) return
      }
      if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
        const key = node.type === 'AssignmentExpression' ? node.left : node.argument
        if (key.type !== 'MemberExpression') return
        let dest = key.object
        while (dest.type === 'MemberExpression') dest = dest.object
        if (lookup(dest)?.page !== page && !(dest.type === 'ThisExpression' && fn.type === 'FunctionExpression')) return
      }
    }
    return references
  }

  for (const node of nodes) {
    if (node.type !== 'MemberExpression' || script(node).attribute) continue
    const target = lookup(node.object)
    // The enclosing registration already owns the reads and writes of
    // its callback. Do not also mirror its writes back into the original.
    if (!target || handled.has(target.argument)) continue
    const action = parent(node), statement = action && parent(action)
    const prop = property(node.property,node.computed) ?? ''
    const { offset, code } = script(node)
    // A chained assignment evaluates the author's data expression once.
    // Removing either destination retains the other writer and its inputs.
    if (action?.type === 'AssignmentExpression' && action.left === node && action.operator === '=' &&
        /^(?:textContent|innerText|innerHTML|value|checked|disabled)$/.test(prop) &&
        (statement?.type === 'ExpressionStatement' || statement?.type === 'AssignmentExpression' && statement.right === action)) {
      const { argument } = target, start = offset + node.start
      const end = code.indexOf('=',node.end)
      if (end < 0 || end >= action.right.start || code.slice(node.end,end).trim()) continue
      handled.add(argument)
      const only = statement.type === 'ExpressionStatement' && action.right.type !== 'AssignmentExpression'
      const remove = [{ start, end:offset + end + 1, text:only ? 'void (' : '' }]
      if (only) remove.push({ start:offset + action.end, end:offset + action.end, text:')' })
      changes.push({ page:target.page,
        duplicate: copy => ({ start, end:start, text:code.slice(node.start,argument.start) +
          literal(target,copy) + code.slice(argument.end,node.end) + ' = ' }),
        remove })
      continue
    }

    if (statement?.type !== 'ExpressionStatement') continue
    const block = parent(statement)
    if (block?.type !== 'Program' && block?.type !== 'BlockStatement') continue
    const fn = prop === 'addEventListener' && action?.type === 'CallExpression' && action.callee === node &&
      action.arguments.length === 2 && action.arguments[0].type === 'Literal' ? action.arguments[1]
      : /^on\w+$/.test(prop) && action?.type === 'AssignmentExpression' && action.left === node && action.operator === '='
        ? action.right : undefined
    if (!fn || !isFunction(fn)) continue
    const references = listener(fn,target.page)
    if (!references) continue
    references.unshift(target)
    for (const item of references) handled.add(item.argument)
    const end = offset + statement.end
    changes.push({ page:target.page, remove:[{ start:offset + statement.start, end, text:'' }],
      duplicate(copy) {
        let at = statement.start, text = '\n;'
        for (const item of references) {
          text += code.slice(at,item.argument.start) + literal(item,copy)
          at = item.argument.end
        }
        return { start:end, end, text:text + code.slice(at,statement.end) }
      } })
  }
  return { handled, changes }
}
