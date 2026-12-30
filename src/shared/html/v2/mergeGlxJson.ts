import { parseExpressionAt, type AnyNode } from 'acorn'
import { planDocumentSourceMerge, type DocumentSourceMerge } from '../../document/sourceMerge'

type JsonValue = { source: string; node: AnyNode }
const raw = ({ source, node }: JsonValue) => source.slice(node.start, node.end)

// Match object members by key and records by an explicit ID. Never infer a
// destination from a repeated number or caption. Keep all original spelling.
function jsonMembers({ source, node }: JsonValue) {
  if (node.type !== 'ObjectExpression' && node.type !== 'ArrayExpression') return
  const fields = new Map<string, JsonValue>()
  let indexed = false
  for (const item of node.type === 'ObjectExpression' ? node.properties : node.elements) {
    if (!item || item.type === 'SpreadElement') return
    const value = item.type === 'Property' ? item.value : item
    let key: string
    if (item.type === 'Property') {
      if (item.key.type !== 'Literal' || typeof item.key.value !== 'string') return
      key = item.key.value
    } else {
      const id = item.type === 'ObjectExpression' && item.properties.find(p =>
        p.type === 'Property' && p.key.type === 'Literal' && p.key.value === 'id')
      if (id && id.type === 'Property' && (id.value.type === 'Literal' &&
        (typeof id.value.value === 'string' || typeof id.value.value === 'number') ||
        id.value.type === 'UnaryExpression' && id.value.operator === '-')) {
        key = 'id:' + raw({ source, node: id.value })
      } else {
        indexed = true
        key = '#' + fields.size
      }
    }
    if (fields.has(key)) return
    fields.set(key, { source, node: value })
  }
  // A gap contains all separators, formatting and any new siblings between
  // two retained values. No serialization of authored values is involved.
  function gaps(keys: readonly string[]) {
    let cursor = node.start
    const parts: string[] = []
    for (const key of keys) {
      const child = fields.get(key)?.node
      if (!child || child.start < cursor) return
      parts.push(source.slice(cursor, child.start))
      cursor = child.end
    }
    parts.push(source.slice(cursor, node.end))
    return parts
  }
  const keys = [...fields.keys()], parts = gaps(keys)!
  return { fields, indexed, keys, parts, gaps, layout: JSON.stringify([keys, parts]) }
}

type Members = NonNullable<ReturnType<typeof jsonMembers>>
function combinedLayout(base: Members, left: Members, right: Members) {
  if (base.layout === left.layout) return right
  if (base.layout === right.layout || left.layout === right.layout) return left
  // Both authors can add different keys at independent locations.
  if (left.keys.some(key => !base.fields.has(key) && right.fields.has(key))) return
  const mine = left.gaps(base.keys), theirs = right.gaps(base.keys)
  if (!mine || !theirs) return
  const parts = []
  for (const [i, before] of base.parts.entries()) {
    if (mine[i] !== before && theirs[i] !== before && mine[i] !== theirs[i]) return
    parts.push(mine[i] === before ? theirs[i] : mine[i])
  }
  return { ...base, parts }
}

export function planJsonMerge(base: string, local: string, remote: string) {
  const plan: DocumentSourceMerge = { base: '', edits: [], conflicts: [] }
  const conflict = (before: string, mine: string, theirs: string, label: string) => {
    const from = plan.base.length
    plan.conflicts.push({ id: 'conflict-' + from, label, from, to: from + before.length, base: before, local: mine, remote: theirs,
      contextBefore: '', contextAfter: '', resolution: null })
    plan.base += before
  }
  function merge(b: JsonValue, l: JsonValue, r: JsonValue, path = 'JSON') {
    const before = raw(b), mine = raw(l), theirs = raw(r)
    if (mine === before) { plan.base += theirs; return }
    if (theirs === before || mine === theirs) { plan.base += mine; return }
    const ask = () => conflict(before, mine, theirs, path)
    const original = jsonMembers(b), left = jsonMembers(l), right = jsonMembers(r)
    if (!original || !left || !right || b.node.type !== l.node.type || b.node.type !== r.node.type) return ask()
    const layout = combinedLayout(original, left, right)
    if (!layout) return ask()
    const indexed = original.indexed || left.indexed || right.indexed
    if (indexed) for (const side of [left, right]) {
      if (side.fields.size !== original.fields.size && !original.keys.every(key =>
        side.fields.has(key) && raw(side.fields.get(key)!) === raw(original.fields.get(key)!))) return ask()
    }
    let changedPositions = 0, sharedPosition = false
    for (const [key, value] of original.fields) {
      const a = left.fields.get(key), c = right.fields.get(key)
      if (!a || !c) {
        if (a && raw(a) !== raw(value) || c && raw(c) !== raw(value)) return ask()
      } else if (indexed && key.startsWith('#')) {
        const mine = raw(a) !== raw(value), theirs = raw(c) !== raw(value)
        if (mine || theirs) changedPositions++
        if (mine && theirs && raw(a) !== raw(c)) sharedPosition = true
      }
    }
    // With no record IDs, two edits confined to a single slot can still
    // merge by field. Multiple changed slots may instead describe a reorder.
    if (sharedPosition && changedPositions > 1) return ask()
    for (const [i, key] of layout.keys.entries()) {
      plan.base += layout.parts[i]
      const prev = original.fields.get(key), a = left.fields.get(key), c = right.fields.get(key)
      const label = path + ' · ' + key
      if (prev && a && c) merge(prev, a, c, label)
      else if (a && c && raw(a) !== raw(c)) conflict('', raw(a), raw(c), label)
      else plan.base += raw(layout.fields.get(key)!)
    }
    plan.base += layout.parts[layout.keys.length]
  }
  function root(source: string) {
    const node = parseExpressionAt(source, 0, { ecmaVersion: 'latest' })
    if (source.slice(node.end).trim()) throw new Error('JSON 后还有内容')
    return { source, node: { ...node, start: 0, end: source.length } }
  }
  try { merge(root(base), root(local), root(remote)) }
  catch { return planDocumentSourceMerge(base, local, remote, [{ from: 0, to: base.length, includeBoundaryInsertions: true }]) }
  return plan
}
