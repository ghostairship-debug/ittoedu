import type { AnyNode } from 'acorn'
import { property, scripts, string, syntax } from './programRouteSyntax'

export function readerCall(node: AnyNode, allowInputEvent = false) {
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return
  const input = node.arguments[1]
  if (node.arguments.length !== 1 && !(allowInputEvent && node.arguments.length === 2
    && input?.type === 'Identifier' && input.name === 'event')) return
  const owner = node.callee.object
  if (owner.type !== 'MemberExpression' || property(owner.property, owner.computed) !== 'reader' ||
    owner.object.type !== 'Identifier' || owner.object.name !== 'window') return
  const kind = property(node.callee.property, node.callee.computed)
  const arg = node.arguments[0], id = string(arg)
  if (id && (kind === 'go' || kind === 'outlet')) return { kind, id, arg, owner: owner.object } as const
}

// Reuse the HTML route parser. Text, comments, data scripts and computed names
// are not outlets. A shared source can declare one exit at several call sites.
export function glxBehaviorOutlets(source: string) {
  if (!source.includes('outlet')) return []
  const ast = syntax(scripts(source).inputs)
  const ids = new Set<string>()
  for (const node of ast.nodes) {
    const call = readerCall(node, true)
    if (call?.kind === 'outlet' && ast.bindingAt(call.owner, 'window') === undefined) ids.add(call.id)
  }
  return [...ids]
}
