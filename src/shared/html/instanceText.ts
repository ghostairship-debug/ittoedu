import type { AnyNode } from 'acorn'
import { number, property, scripts, string, syntax, type Syntax } from './programRouteSyntax'

type Scope = { host?: string; hostIndex?: number; attribute?: string; item?: string }
type Location = { from: number; to: number; writerFrom: number; writerTo: number; recordFrom: number; recordTo: number; key: string }

// A renderer often builds the caption before attaching it to its row. Capture
// identifiers only, then compare their actual elements with the completed tree.
// No expression is evaluated a second time to rediscover a list container.
export function instanceTextHosts(ast: Syntax, assignment: AnyNode): string[] {
  const names: string[] = []
  const add = (id: AnyNode) => {
    if (id.type === 'Identifier' && ast.bindingAt(assignment, id.name) === id) names.push(id.name)
  }
  const fn = ast.enclosing(assignment)
  for (let child = assignment, parent = ast.parent(child); parent; child = parent, parent = ast.parent(child)) {
    if (parent.type === 'WithStatement') return []
    if (parent.type === 'BlockStatement' || parent.type === 'Program') {
      for (const statement of parent.body) {
        if (statement === child) break
        if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') continue
        for (const d of statement.declarations) if (d.init?.type === 'CallExpression') add(d.id)
      }
    }
    if (parent === fn) {
      if ('params' in parent && parent.body === child) parent.params.forEach(add)
      break
    }
  }
  return names
}

const keys = ['id', 'key', 'code', 'slug', 'uuid']
export const instanceTextSetup = `function instanceTextScope(node, hosts, writes) {
  if (!hosts?.length) return {};
  const keys = ${JSON.stringify(keys)};
  const row = node.parentElement?.closest(keys.map(k => '[data-' + k + ']').join(','));
  if (!row) return {};
  const found = keys.filter(k => row.hasAttribute('data-' + k));
  if (found.length !== 1) return {};
  const attribute = found[0], name = 'data-' + attribute, item = row.getAttribute(name);
  if (!item) return {};
  for (let element = row.parentElement; element; element = element.parentElement) {
    const hostIndex = hosts.indexOf(element), host = element.id;
    if (hostIndex < 0 || !host) continue;
    if (Array.from(element.ownerDocument.querySelectorAll('[id]')).some(other => other !== element && other.id === host)) return {};
    if (Array.from(element.querySelectorAll('[' + name + ']')).some(other => other !== row && other.getAttribute(name) === item)) return {};
    // A single writer can emit several labels for the same row. The guard
    // below would affect all of them, even after one label has been moved.
    const hit = writes.get(node);
    const walker = element.ownerDocument.createTreeWalker(node.getRootNode(), 4);
    for (let peer = walker.nextNode(); peer; peer = walker.nextNode()) {
      if (node === peer) continue;
      const other = writes.get(peer);
      if (other?.writer === hit.writer && other.hosts?.[hostIndex] === element &&
          other.token.record?.id === hit.token.record?.id && other.token.field === hit.token.field) return {};
    }
    return { hostIndex, host, attribute, item };
  }
  return {};
}`

const encode = (value: string | number) => JSON.stringify(value).replace(/</g, '\\u003c')

function objectFields(node: AnyNode | null) {
  if (node?.type !== 'ObjectExpression') return
  const fields = new Map<string, AnyNode>()
  for (const field of node.properties) {
    if (field.type !== 'Property' || field.kind !== 'init') return
    const name = property(field.key, field.computed)
    if (!name || fields.has(name)) return
    fields.set(name, field.value)
  }
  return fields
}

// The same data field can appear in several lists. Put a local branch at
// the observed assignment so sorting and redraws still use the author's
// renderer. The fallback remains the original live data expression.
export function instanceTextField(html: string, hit: Scope, text: string, location: Location) {
  const { host, hostIndex, attribute, item } = hit
  if (!host || hostIndex === undefined || !attribute || !keys.includes(attribute) || !item) return
  const ast = syntax(scripts(html).inputs.filter(script => !script.attribute))
  const at = (node: AnyNode, from: number, to: number) => {
    const { offset, attribute } = ast.script(node)
    return !attribute && offset + node.start === from && offset + node.end === to
  }
  const { writerFrom: from, writerTo: to, key } = location
  const writer = ast.nodes.find(n => n.type === 'AssignmentExpression' && at(n, from, to))
  const record = ast.nodes.find(n => n.type === 'ObjectExpression' && at(n, location.recordFrom, location.recordTo))
  if (writer?.type !== 'AssignmentExpression' || writer.operator !== '=' || record?.type !== 'ObjectExpression') return
  const { left, right } = writer
  if (left.type !== 'MemberExpression' || !['textContent', 'innerText'].includes(property(left.property, left.computed) ?? '') ||
      right.type !== 'MemberExpression' || right.object.type !== 'Identifier' || property(right.property, right.computed) !== key) return
  const container = instanceTextHosts(ast, writer)[hostIndex]
  if (!container) return
  const fields = objectFields(record)
  const identity = fields?.get(attribute), caption = fields?.get(key)
  const id = string(identity) ?? number(identity)
  if (id === undefined || String(id) !== item || !caption || !at(caption, location.from, location.to) || string(caption) !== text) return
  // A different collection displayed in the same host may reuse the key.
  // Require membership in the actual source collection, never a row index.
  const parent = ast.parent(record)
  const collection = parent?.type === 'ArrayExpression'
  // Filtered-out rows still participate in the next render.
  if (collection) for (const sibling of parent.elements) {
    if (sibling === record) continue
    const field = objectFields(sibling)?.get(attribute)
    const value = string(field) ?? number(field)
    if (value === undefined || value === id) return
  }
  const owner = collection ? ast.parent(parent) : parent
  if (owner?.type !== 'VariableDeclarator' || owner.id.type !== 'Identifier' ||
      ast.bindingAt(writer, owner.id.name) !== owner.id) return
  const declaration = ast.parent(owner)
  if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') return
  // A hoisted renderer can already have painted a different collection
  // before this one was initialized. Do not introduce a premature read.
  const fn = ast.enclosing(writer)
  const assigned = fn && ast.parent(fn)
  const name = fn?.type === 'FunctionDeclaration' ? fn.id : assigned?.type === 'VariableDeclarator' ? assigned.id : undefined
  if (name?.type === 'Identifier' && ast.nodes.some(n =>
    n.type === 'Identifier' && n !== name && n.name === name.name && ast.bindingAt(n, n.name) === name &&
    ast.script(n).offset + n.start < ast.script(owner).offset + owner.end && ast.enclosing(n) !== fn)) return
  const row = ast.source(right.object), origin = ast.source(owner.id)
  const sourceCheck = collection ? origin + '.includes(' + row + ')' : row + ' === ' + origin
  const guard = container + '?.id === ' + encode(host) + ' && ' + row + '.' + attribute + ' === ' + encode(id) + ' && ' + sourceCheck
  return { from, to, value: text, replace(value: string) {
    if (value === text) return html
    const branch = guard + ' ? ' + ast.source(left) + ' = ' + encode(value) + ' : '
    return html.slice(0, from) + branch + html.slice(from)
  } }
}
