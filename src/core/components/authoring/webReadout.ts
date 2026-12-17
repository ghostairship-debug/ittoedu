import { parse, type CallExpression, type Expression, type Node, type VariableDeclarator, type AssignmentExpression } from 'acorn'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import type { ComponentAuthorBinding } from '../../../shared/contracts/component-platform/runtime'
import { webReadoutTail } from '../../../components/web/authoringDom'

type Slot = Pick<ComponentAuthorBinding, 'baseline'> & { textSlot: NonNullable<ComponentAuthorBinding['textSlot']> }

function byId(call: CallExpression) {
  const ref = call.callee
  return ref.type === 'MemberExpression' && !ref.computed && ref.object.type === 'Identifier'
    && ref.object.name === 'document' && ref.property.type === 'Identifier' && ref.property.name === 'getElementById'
}

/** A literal number on screen is not evidence of a live readout. Match a
 * program assignment to this particular element, without running the code. */
function collectReadouts(source: string) {
  const slots = new Map<string, Slot[]>()
  for (const token of scanHtmlSource(source).tokens) {
    if (token.rawKind !== 'script') continue
    const script = source.slice(token.span.start, token.span.end)
    if (!script.includes('textContent') || !script.includes('${')) continue
    const aliases = new Set<string>()
    const add = (id: string, node: Expression) => {
      if (node.type === 'ConditionalExpression') {
        add(id, node.consequent)
        add(id, node.alternate)
      } else if (node.type === 'TemplateLiteral' && node.expressions.length === 1) {
        const head = node.quasis[0]!.value.cooked, suffix = node.quasis[1]!.value.cooked
        if (!head?.trim() || suffix == null) return
        const baseline = head.trimEnd()
        const next = { baseline, textSlot: { separator: head.slice(baseline.length), suffix } }
        slots.set(id, [...slots.get(id) ?? [], next])
      }
    }
    const visit = (node: Node) => {
      if (node.type === 'VariableDeclarator') {
        const { id, init } = node as VariableDeclarator
        if (id.type === 'Identifier' && init?.type === 'ArrowFunctionExpression'
          && init.params.length === 1 && init.params[0]?.type === 'Identifier' && init.body.type === 'CallExpression'
          && byId(init.body) && init.body.arguments[0]?.type === 'Identifier' && init.body.arguments[0].name === init.params[0].name)
          aliases.add(id.name)
      } else if (node.type === 'AssignmentExpression') {
        const { left, operator, right } = node as AssignmentExpression
        if (operator === '=' && left.type === 'MemberExpression' && !left.computed
          && left.property.type === 'Identifier' && left.property.name === 'textContent' && left.object.type === 'CallExpression') {
          const call = left.object, id = call.arguments[0]
          if (id?.type === 'Literal' && typeof id.value === 'string' && (byId(call)
            || call.callee.type === 'Identifier' && aliases.has(call.callee.name))) add(id.value, right)
        }
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) { for (const item of value) if (item?.type) visit(item) }
        else if (value?.type) visit(value)
      }
    }
    try { visit(parse(script, { ecmaVersion: 'latest', sourceType: 'module' })) } catch { /* Other scripts remain editable. */ }
  }
  return slots
}

/** One lazy parse per loaded source, shared by all frames of its live readout. */
export function createWebReadoutLocator() {
  let previous: string | undefined
  let slots: ReturnType<typeof collectReadouts>
  return (html: string, binding: ComponentAuthorBinding) => {
    const id = binding.path.at(-1)?.attributes?.id
    if (!id || binding.textSlot || !/\d/.test(binding.baseline)) return
    if (html !== previous) { slots = collectReadouts(html); previous = html }
    const matches = slots.get(id)?.filter(slot => webReadoutTail({ ...binding, ...slot }, binding.baseline) !== undefined)
    if (matches?.length === 1) return { ...binding, ...matches[0]! }
  }
}
