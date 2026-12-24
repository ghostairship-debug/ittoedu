import { parse, type AnyNode } from 'acorn'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource } from './htmlSourceScanner'
import { property, string, syntax } from './programRouteSyntax'
import { legacyConsumerId } from './v2/legacyReplay'
import type { LiveTarget } from './liveTarget'

type Copy = {
  parent: string; tag: string; index: number; witness: number; label: string
  original: string; current: string; from: number; to: number; prefix: string
}

const method = (node?: AnyNode | null) => node?.type === 'CallExpression' && node.callee.type === 'MemberExpression'
  ? { name: property(node.callee.property, node.callee.computed), owner: node.callee.object, arg: node.arguments[0] } : undefined

// Only a concrete copy with its own fixed distinguishing content qualifies.
// Follow straight-line creation, literal assignments and insertion. Neither
// the original template nor another node with the same caption is a fallback.
function copies(source: string) {
  const result: Copy[] = []
  if (!source.includes('cloneNode')) return result
  const { tokens } = scanHtmlSource(source)
  const { elements } = indexHtmlElements(source, tokens)
  const matches = (i: number, selector: string) => {
    const el = elements[i]
    if (!el) return false
    if (selector.startsWith('#')) return el.id === selector.slice(1)
    if (selector.startsWith('.')) return tokens.find(t => t.span.start === el.startTag.start)
      ?.attributes?.some(a => a.name === 'class' && a.decodedValue?.split(/\s+/).includes(selector.slice(1)))
    return el.name === selector
  }
  for (const [i, token] of tokens.entries()) {
    if (token.rawKind !== 'script') continue
    const attrs = tokens[i - 1].attributes ?? []
    if (attrs.some(a => a.name === 'src' || a.name === 'id' && legacyConsumerId.test(a.decodedValue ?? '') ||
      a.name === 'type' && a.decodedValue && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/i.test(a.decodedValue))) continue
    const offset = token.span.start, code = source.slice(offset, token.span.end)
    if (!code.includes('cloneNode')) continue
    let rootNode
    const module = attrs.some(a => a.name === 'type' && a.decodedValue === 'module')
    try { rootNode = parse(code, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script' }) }
    catch { continue }
    const body = rootNode.body
    const ast = syntax([{ code, offset, root: rootNode, module }])
    for (const [pos, statement] of body.entries()) {
      if (statement.type !== 'VariableDeclaration' || statement.declarations.length !== 1) continue
      const { id, init } = statement.declarations[0]
      const clone = method(init), lookup = method(clone?.owner)
      if (id.type !== 'Identifier' || clone?.name !== 'cloneNode' || clone.arg?.type !== 'Literal' || clone.arg.value !== true ||
        !lookup || lookup.owner.type !== 'Identifier' || lookup.owner.name !== 'document') continue
      const name = string(lookup.arg)
      if (!name || !['querySelector', 'getElementById'].includes(lookup.name ?? '')) continue
      const selector = lookup.name === 'getElementById' ? '#' + name : name
      const root = elements.findIndex((e, j) => e.startTag.start < offset && matches(j, selector))
      if (root < 0) continue
      const children = elements.flatMap((e, j) => e.parent === root ? [j] : [])
      const writes = new Map<number, { text: string; from: number; to: number }>()
      for (const step of body.slice(pos + 1)) {
        if (step.type !== 'ExpressionStatement') break
        const expr = step.expression, mount = method(expr)
        if ((mount?.name === 'appendChild' || mount?.name === 'append' || mount?.name === 'prepend') &&
          mount.arg?.type === 'Identifier' && mount.arg.name === id.name) {
          if (ast.nodes.some(node => {
            if (node.start < step.end || node.type !== 'AssignmentExpression' || node.left.type !== 'MemberExpression' ||
              !/^(?:textContent|innerText|innerHTML|outerHTML|nodeValue|data)$/.test(property(node.left.property, node.left.computed) ?? '')) return false
            let ref = node.left.object
            while (ref.type === 'CallExpression' || ref.type === 'MemberExpression')
              ref = ref.type === 'CallExpression' ? ref.callee : ref.object
            return ref.type === 'Identifier' && ast.bindingAt(ref, ref.name) === id
          })) break
          for (const [index, child] of children.entries()) {
            const el = elements[child]
            if (!el.endTag || children.some(other => other !== child && elements[other].name === el.name)) continue
            const value = source.slice(el.content.start, el.content.end)
            if (!value.trim() || value.includes('<')) continue
            const original = decodeHtmlEntities(value)
            const prefix = id.name + '.querySelector(":scope > ' + el.name + '").textContent='
            const write = writes.get(index)
            for (const [witness, identity] of writes) if (witness !== index) {
              const at = offset + step.start
              result.push({ parent: elements[root].name, tag: el.name, index, witness, label: identity.text, original,
                current: write?.text ?? original, from: write?.from ?? at, to: write?.to ?? at, prefix })
            }
          }
          break
        }
        if (expr.type !== 'AssignmentExpression' || expr.operator !== '=' || expr.left.type !== 'MemberExpression' ||
          property(expr.left.property, expr.left.computed) !== 'textContent') break
        const query = method(expr.left.object), text = string(expr.right)
        if (query?.name !== 'querySelector' || query.owner.type !== 'Identifier' || query.owner.name !== id.name || text == null) break
        const target = string(query.arg)?.replace(/^:scope\s*>\s*/, '')
        const idx = target ? children.findIndex(c => matches(c, target)) : -1
        if (idx < 0 || writes.has(idx)) break
        writes.set(idx, { text, from: offset + step.start, to: offset + step.end })
      }
    }
  }
  return result
}

let latest: { source: string; copies: Copy[] } | undefined

export function liveClone(source: string, target: LiveTarget) {
  const { guard, tag, text, selector } = target
  if (!guard || !('up' in guard) || guard.up !== 1 || guard.path.length !== 1 || target.index !== 0 || !target.isolated) return
  if (latest?.source !== source) latest = { source, copies: copies(source) }
  const parts = selector.split(' > ')
  const parent = parts.at(-2)?.match(/^[\w-]+/)?.[0]
  const position = parts.at(-1)?.match(/:nth-child\((\d+)\)/)?.[1]
  const matches = latest.copies.filter(copy => (!parent || parent === copy.parent) && tag === copy.tag &&
    (!position || +position === copy.index + 1) && text === copy.current && guard.path[0] === copy.witness && guard.text === copy.label)
  if (matches.length !== 1) return
  const { from, to, prefix, original } = matches[0]
  return { from, to, replace(value: string) {
    if (value === text) return source
    const write = value === original ? '' : prefix + JSON.stringify(value).replace(/</g, '\\u003c') + ';'
    return source.slice(0, from) + write + source.slice(to)
  } }
}
