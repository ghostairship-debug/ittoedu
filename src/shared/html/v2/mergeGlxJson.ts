import { parseExpressionAt, type AnyNode } from 'acorn'
import { mergedDocumentSource, planDocumentSourceMerge, type DocumentSourceMerge } from '../../document/sourceMerge'

type JsonValue = { source: string; node: AnyNode }
const raw = ({ source, node }: JsonValue) => source.slice(node.start, node.end)

// Compare decimal spellings without rounding long IDs through a JS number.
// Only the lookup key is normalized, never the author's source.
function scalarKey(item: JsonValue) {
  const { node } = item
  if (node.type === 'Literal' && typeof node.value === 'string') return JSON.stringify(node.value)
  const literal = node.type === 'UnaryExpression' && node.operator === '-' ? node.argument : node
  if (literal.type !== 'Literal' || typeof literal.value !== 'number') return
  const text = raw(item)
  const [mantissa, exponent = '0'] = text.toLowerCase().split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  const digits = (whole + fraction).replace(/^(-?)0+/, '$1')
  if (!digits || digits === '-') return '0'
  const significant = digits.replace(/0+$/, '')
  const power = Number(exponent) + (digits.length - significant.length - fraction.length)
  if (!Number.isSafeInteger(Number(exponent)) || !Number.isSafeInteger(power)) return text
  return significant + (power ? 'e' + power : '')
}

// Compare moved records by their contents. Preserve array order and exact
// numbers, and use this key only for detecting duplicate moves, never output.
function slotValue(item: JsonValue): string {
  // Repeated IDs can describe successive attempts at the same question.
  // Compare the sequence itself without indexing those records by ID.
  if (item.node.type === 'ArrayExpression') {
    const values: string[] = []
    for (const node of item.node.elements) {
      if (!node || node.type === 'SpreadElement') return raw(item)
      values.push(slotValue({ source: item.source, node }))
    }
    return '[' + values.join(',') + ']'
  }
  const parts = jsonMembers(item)
  if (!parts) return scalarKey(item) ?? raw(item)
  const child = (key: string) => slotValue(parts.fields.get(key)!)
  return '{' + parts.keys.sort().map(key => JSON.stringify(key) + ':' + child(key)).join(',') + '}'
}

// Match object members by key and records by an explicit ID. Never infer a
// destination from a repeated number or caption. Keep all original spelling.
function jsonFields({ source, node }: JsonValue) {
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
      const identity = id && id.type === 'Property' ? scalarKey({ source, node: id.value }) : undefined
      if (identity !== undefined) {
        key = 'id:' + identity
      } else {
        indexed = true
        key = '#' + fields.size
      }
    }
    if (fields.has(key)) return
    fields.set(key, { source, node: value })
  }
  return { fields, indexed }
}

function jsonMembers(item: JsonValue) {
  const members = jsonFields(item)
  if (!members) return
  const { source, node } = item, { fields, indexed } = members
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
// Moving the same record out of one list and into two different lists looks
// like three independent field edits. Compare its owner at their common parent.
type ListPath = { key: string; node: AnyNode }[]
type Owner = { path: ListPath; row: JsonValue }
function recordOwners(root: JsonValue) {
  const owners = new Map<string, Map<string, Owner>>()
  function visit(item: JsonValue, path: ListPath) {
    const members = jsonFields(item)
    if (!members) return
    const list = item.node.type === 'ArrayExpression' && JSON.stringify(path.map(step => step.key))
    for (const [key, child] of members.fields) {
      if (child.node.type !== 'ArrayExpression' && child.node.type !== 'ObjectExpression') continue
      if (list && child.node.type === 'ObjectExpression') {
        const id = key.startsWith('id:') ? key : slotValue(child)
        const locations = owners.get(id) ?? new Map<string, Owner>()
        locations.set(list, { path, row: child })
        owners.set(id, locations)
      }
      visit(child, [...path, { key, node: child.node }])
    }
  }
  visit(root, [{ key: '', node: root.node }])
  return owners
}

function competingRecords(base: JsonValue, local: JsonValue, remote: JsonValue) {
  const conflicts = new Map<AnyNode, Set<AnyNode>>()
  const original = recordOwners(base)
  if (!original.size) return conflicts
  const left = recordOwners(local), right = recordOwners(remote)
  function dispute(owners: Owner[]) {
    const path = owners[0].path
    let i = 0
    while (path[i + 1] && owners.every(other => other.path[i + 1]?.key === path[i + 1].key)) i++
    const parent = path[i].node
    const rows = conflicts.get(parent) ?? new Set<AnyNode>()
    for (const owner of owners) rows.add(owner.row.node)
    conflicts.set(parent, rows)
  }
  const same = (a: Owner, b: Owner) => a.path.length === b.path.length && a.path.every(({ key }, i) => b.path[i].key === key)
  type Locations = [Owner[], Owner[], Owner[]]
  function match(locations: Locations, depth: number): Locations {
    if (locations.some(side => !side.length)) return locations
    if (locations.some(side => side.length > 1)) {
      // IDs can be local to a roster. Settle each child first, then compare
      // only unmatched paths here so moves across nesting levels still work.
      const children = new Map<string, Locations>()
      const remaining: Locations = [[], [], []]
      for (const [side, records] of locations.entries()) for (const owner of records) {
        const key = owner.path[depth]?.key
        if (key === undefined) { remaining[side].push(owner); continue }
        const child: Locations = children.get(key) ?? [[], [], []]
        child[side].push(owner)
        children.set(key, child)
      }
      for (const child of children.values()) {
        for (const [side, paths] of match(child, depth + 1).entries())
          for (const path of paths) remaining[side].push(path)
      }
      if (remaining.some(side => side.length !== 1)) return remaining
      locations = remaining
    }
    const [[before], [a], [c]] = locations
    const unchanged = (owner: Owner) => same(before, owner) && raw(before.row) === raw(owner.row)
    if (!same(a, c) && !unchanged(a) && !unchanged(c)) dispute([before, a, c])
    return [[], [], []]
  }
  for (const [id, locations] of original) {
    const mine = left.get(id), theirs = right.get(id)
    if (!mine || !theirs) continue
    // An ID can be local to its list. A whole record arriving from another
    // list invalidates the assumption that this slot still has its old owner.
    const shared: [Owner, Owner, Owner][] = []
    for (const [list, before] of locations) if (mine.has(list) && theirs.has(list)) {
      const a = mine.get(list)!, c = theirs.get(list)!
      if (raw(a.row) !== raw(c.row)) shared.push([before, a, c])
      locations.delete(list); mine.delete(list); theirs.delete(list)
    }
    if (shared.length > 1) {
      const previous = new Set(shared.map(([before]) => slotValue(before.row)))
      const displaced = new Set<string>()
      for (const [before, a, c] of shared) for (const { row } of [a, c]) {
        const value = slotValue(row)
        if (previous.has(value) && value !== slotValue(before.row)) displaced.add(value)
      }
      // A swap is a single decision even if the other row was also edited.
      const swapped = shared.filter(group => group.some(({ row }) => displaced.has(slotValue(row))))
      if (swapped.some(([before, a, c]) => raw(a.row) !== raw(before.row) && raw(c.row) !== raw(before.row)))
        dispute(swapped.flat())
    }
    if (!locations.size) continue
    const unmatched = match([[...locations.values()], [...mine.values()], [...theirs.values()]], 1)
    if (unmatched.every(side => side.length)) dispute(unmatched.flat())
  }
  return conflicts
}

// Apply only the disputed placements before merging. Another record entering
// the same list must remain a single independent move, including its arrival.
function withRecords(item: JsonValue, chosen: JsonValue | undefined, rows: Set<AnyNode>): string {
  const source = jsonMembers(item)
  if (!source) return raw(item)
  const target = chosen && jsonMembers(chosen)
  const values: string[] = []
  let parts = source.parts
  for (const [key, child] of source.fields) {
    if (!rows.has(child.node)) values.push(withRecords(child, target?.fields.get(key), rows))
  }
  if (item.node.type === 'ArrayExpression') {
    const current = values.length
    if (target) for (const [i, key] of target.keys.entries()) {
      const row = target.fields.get(key)!
      if (rows.has(row.node)) values.splice(i, 0, raw(row))
    }
    if (current !== source.keys.length || current !== values.length) {
      if (!values.length) return '[]'
      // The projected rows use the chosen separators across all three inputs.
      // Layout differences alone must not compete with a separate arrival.
      parts = target?.keys.length ? target.parts : source.parts
      if (parts.length !== values.length + 1) {
        const comma = parts.length > 2 ? parts[1] : ',' + parts[0].slice(1)
        return parts[0] + values.join(comma) + parts[parts.length - 1]
      }
    }
  }
  return parts.map((part, i) => part + (values[i] ?? '')).join('')
}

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
  let competing: ReturnType<typeof competingRecords>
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
    const rows = competing.get(b.node)
    if (rows) {
      // Each choice contributes the disputed records once, from the selected
      // side. Use the ordinary field merge for everything else on both sides.
      const choose = (side: 'local' | 'remote') => {
        const chosen = side === 'local' ? l : r
        const part = planJsonMerge(withRecords(b, chosen, rows), side === 'local' ? mine : withRecords(l, chosen, rows),
          side === 'remote' ? theirs : withRecords(r, chosen, rows))
        for (const hunk of part.conflicts) hunk.resolution = hunk[side]
        return mergedDocumentSource(part)
      }
      return conflict(before, choose('local'), choose('remote'), path)
    }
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
    const moves = indexed && { displaced: new Set<string>(), local: new Set<string>(), remote: new Set<string>() }
    for (const [key, value] of original.fields) {
      const a = left.fields.get(key), c = right.fields.get(key)
      if (!a || !c) {
        if (a && raw(a) !== raw(value) || c && raw(c) !== raw(value)) return ask()
      } else if (moves && key.startsWith('#')) {
        const mine = raw(a) !== raw(value), theirs = raw(c) !== raw(value)
        if (mine || theirs) changedPositions++
        if (mine && theirs) {
          if (raw(a) !== raw(c)) sharedPosition = true
          else moves.displaced.add(slotValue(value))
        } else if (mine) moves.local.add(slotValue(a))
        else if (theirs) moves.remote.add(slotValue(c))
      }
    }
    // With no record IDs, two edits confined to a single slot can still
    // merge by field. Multiple changed slots may instead describe a reorder.
    if (sharedPosition && changedPositions > 1) return ask()
    // Both sides can clear the same slot and move its value to different
    // destinations. Applying both moves would duplicate that value.
    if (moves) for (const value of moves.displaced) if (moves.local.has(value) && moves.remote.has(value)) return ask()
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
  try {
    const original = root(base), left = root(local), right = root(remote)
    competing = competingRecords(original, left, right)
    merge(original, left, right)
  }
  catch { return planDocumentSourceMerge(base, local, remote, [{ from: 0, to: base.length, includeBoundaryInsertions: true }]) }
  return plan
}
