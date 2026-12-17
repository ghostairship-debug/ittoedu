import { parse, type AnyNode } from 'acorn'
import type { DefaultTreeAdapterTypes } from 'parse5'
import type { ComponentAuthorRecord } from '../../shared/contracts/component-platform/runtime'
import { createHtmlSourceLocator } from '../../shared/html/htmlSourceLocator'

type Element = DefaultTreeAdapterTypes.Element
const attr = (node: Element, name: string) => node.attrs.find(a => a.name === name)?.value
const idOf = (node: Element) => attr(node, 'id')
const children = (node: Element) => node.childNodes.filter((n): n is Element => 'tagName' in n)
const nameOf = (n: AnyNode) => n.type === 'Identifier' ? n.name : n.type === 'Literal' && typeof n.value === 'string' ? n.value : ''
const inTextBranch = (n: AnyNode): string[] => n.type === 'ConditionalExpression'
  ? [...inTextBranch(n.consequent), ...inTextBranch(n.alternate)] : n.type === 'Literal' && typeof n.value === 'string' ? [n.value] : []

/** This is only evidence that changing initial markup can be ineffective.
 * A script literal never grants a write. Use the actual labelled DOM location
 * and original value for the same conditional overlay as a direct canvas edit. */
export function webTextRepaint(document: DefaultTreeAdapterTypes.Document, source: string) {
  const direct = new Map<string, Set<string>>(), bySelector = new Map<string, Set<string>>()
  const ids = new Map<string, number>()
  const lookups = new Map<string, AnyNode>()
  const scan = (n: AnyNode) => {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init?.type === 'CallExpression') {
      lookups.set(n.id.name, n.init)
    }
    if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' &&
      ['textContent','innerText','innerHTML'].includes(nameOf(n.left.property))) {
      const target = n.left.object
      const object = target.type === 'Identifier' ? lookups.get(target.name) : target
      if (object?.type === 'CallExpression' && object.arguments[0]?.type === 'Literal' && typeof object.arguments[0].value === 'string') {
        const arg = object.arguments[0].value
        const selector = object.callee.type === 'MemberExpression' && nameOf(object.callee.property) === 'querySelector'
        const map = selector && !arg.startsWith('#') ? bySelector : direct
        const key = selector && arg.startsWith('#') ? arg.slice(1) : arg
        if (!map.has(key)) map.set(key, new Set())
        for (const text of inTextBranch(n.right)) map.get(key)!.add(text)
      }
    }
    for (const value of Object.values(n)) {
      if (Array.isArray(value)) { for (const child of value) if (child?.type) scan(child) }
      else if (value?.type) scan(value)
    }
  }
  const visit = (n: DefaultTreeAdapterTypes.Node) => {
    if ('tagName' in n) {
      const id = idOf(n)
      if (id) ids.set(id, (ids.get(id) ?? 0) + 1)
      if (n.tagName === 'script') {
        lookups.clear()
        const text = n.childNodes.map(child => 'value' in child ? child.value : '').join('')
        if (/\b(?:textContent|innerText|innerHTML)\b/.test(text)) try {
          scan(parse(text, { ecmaVersion: 'latest', sourceType: attr(n, 'type') === 'module' ? 'module' : 'script' }))
        } catch { /* Unparsed programs keep their normal runtime and canvas editing. */ }
      }
    }
    if ('childNodes' in n) n.childNodes.forEach(visit)
  }
  if (/<script\b/i.test(source)) visit(document)
  const locator = createHtmlSourceLocator(source)
  return (node: DefaultTreeAdapterTypes.TextNode) => {
    const parent = node.parentNode
    if (!parent || !('tagName' in parent)) return
    const id = idOf(parent)
    const rule = id && direct.get(id)
    const matchingSelector = [parent.tagName, ...(attr(parent, 'class') ?? '').split(/\s+/).filter(Boolean).map(c => '.' + c)]
      .find(key => bySelector.get(key)?.has(node.value))
    if (!rule && !matchingSelector) return
    const path: ComponentAuthorRecord['binding']['path'] = []
    let anchor: Element | undefined
    for (let el: Element | undefined = parent; el && el.tagName !== 'html'; ) {
      const elementId = idOf(el)
      if (elementId && !anchor) anchor = el
      const container: DefaultTreeAdapterTypes.ParentNode | null = el.parentNode
      if (!container || !('tagName' in container)) break
      path.unshift({ tag: el.tagName, index: children(container).indexOf(el), ...(elementId ? { attributes: { id: elementId } } : {}) })
      el = container
    }
    const place = (anchor ? '#' + idOf(anchor) : '') + (matchingSelector ? ' ' + matchingSelector : '')
    // Require a stable unique owner with one matching text element, never an
    // ordinal in a loop. A different runtime value must keep winning.
    if (!anchor || ids.get(idOf(anchor)!) !== 1 || rule && !rule.has(node.value) ||
      parent.childNodes.length !== 1 || (anchor !== parent && (parent.parentNode !== anchor ||
        children(anchor).filter(el => el.tagName === parent.tagName).length !== 1))) return { place }
    const record: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom', path, baseline: node.value }, overrides: {} }
    const located = locator.locateAuthorRecord(record, '')
    if (!located || located.valueSpan?.start !== node.sourceCodeLocation?.startOffset) return { place }
    record.binding.path = located.path
    if (Object.keys(located.scope).length) record.scope = located.scope
    return { place, record }
  }
}
