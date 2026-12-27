import type { MarkdownDocument } from './markdown'
import type { MarkdownSourceMap } from './markdownSourceMap'
export interface MarkdownProjection { source: string; document: MarkdownDocument; sourceMap: MarkdownSourceMap }
/** Software metadata is not authored text. Compare the same visible source when a caller omits it. */
function identityView(projection: MarkdownProjection) {
  let source = ''
  // Block boundaries come from the lexer. Omitting a metadata line may leave an extra blank
  // line; that separator is not a prose edit and must not change the first block's identity.
  const blocks = projection.sourceMap.blocks.map(block => {
    const raw = projection.source.slice(block.from, block.to)
    const removed = [...raw.matchAll(/<!--cw:(?:block|item|row|column)\s+[\s\S]*?-->/g)]
    const strip = (offset: number) => offset - removed.reduce((total, match) =>
      total + Math.max(0, Math.min(offset - match.index!, match[0].length)), 0)
    const plain = raw.replace(/<!--cw:(?:block|item|row|column)\s+[\s\S]*?-->/g, '')
    const leading = /^\r?\n(?:\r?\n)*/.exec(plain)?.[0].length ?? 0
    const text = plain.slice(leading)
    if (source) source += '\n\n'
    const from = source.length
    const position = (offset: number) => from + Math.max(0, strip(offset - block.from) - leading)
    source += text
    // Identity matching only reads block spans and list item starts. Glyph
    // coordinates belong to the real source map and need no conversion here.
    return { blockId: block.blockId, from, to: source.length, slots: block.slots.map(slot =>
      ({ key: slot.key, from: slot.from === undefined ? undefined : position(slot.from) })) }
  })
  return { source, sourceMap: { blocks } }
}
/** Position mapping, never a search for matching prose. A second identical paragraph retains its own identity. */
export function retainMarkdownIdentities(next: MarkdownProjection, previous: MarkdownProjection, recoverOpaque?: ReadonlySet<string>): void {
  const nextView = identityView(next), oldView = identityView(previous)
  let from = 0, oldEnd = oldView.source.length, newEnd = nextView.source.length
  while (from < oldEnd && from < newEnd && oldView.source[from] === nextView.source[from]) from++
  while (oldEnd > from && newEnd > from && oldView.source[oldEnd - 1] === nextView.source[newEnd - 1]) { oldEnd--; newEnd-- }
  const delta = newEnd - oldEnd, identities = new Map<string, string>(), used = new Set<string>()
  const oldAt = (position: number) => position <= from ? position : position >= newEnd ? position - delta : null
  // Existing explicit identities remain authoritative, including reordered opaque objects.
  const explicit = new Set(next.document.content.blocks.flatMap(block => previous.document.content.blocks.some(old => old.id === block.id) ? [block.id] : []))
  const maps = [...nextView.sourceMap.blocks].sort((a, b) => Number(!explicit.has(a.blockId)) - Number(!explicit.has(b.blockId))
    || Number(a.from < newEnd && a.to > from) - Number(b.from < newEnd && b.to > from))
  for (const map of maps) {
    let block = next.document.content.blocks.find(value => value.id === map.blockId)!
    // A formal instance reference declares its canonical identity. Source
    // position can recover receiver-owned paragraph IDs, never choose another instance.
    const old = block.type === 'course-instance'
      ? oldView.sourceMap.blocks.find(value => !used.has(value.blockId) && value.blockId === map.blockId)
      : oldView.sourceMap.blocks.find(value => !used.has(value.blockId) && explicit.has(map.blockId) && value.blockId === map.blockId)
        ?? oldView.sourceMap.blocks.find(value => !used.has(value.blockId) && !explicit.has(value.blockId) && value.from === oldAt(map.from))
        ?? oldView.sourceMap.blocks.find(value => !used.has(value.blockId) && !explicit.has(value.blockId) && value.from <= from && value.to >= oldEnd && map.from <= from && map.to >= newEnd)
    const prior = old && previous.document.content.blocks.find(value => value.id === old.blockId)
    if (!old || !prior) continue
    if (prior.type !== block.type) {
      if (!recoverOpaque?.has(block.id) || prior.type !== 'course-instance') continue
      // A damaged software object fence remains its original live object, with the draft in diagnostics.
      const index = next.document.content.blocks.indexOf(block)
      block = { ...prior, id: block.id }
      next.document.content.blocks[index] = block
    }
    used.add(old.blockId); identities.set(block.id, old.blockId)
    if (block.type === 'list' && prior.type === 'list') {
      const taken = new Set<string>()
      for (const [index, item] of block.items.entries()) {
        const slot = map.slots.find(slot => slot.key === `item:${item.id}`)
        const oldSlot = old.slots.find(priorSlot => priorSlot.key.startsWith('item:') && !taken.has(priorSlot.key) && priorSlot.from !== undefined && priorSlot.from === oldAt(slot?.from ?? -1))
        const id = oldSlot?.key.slice(5) ?? (block.items.length === prior.items.length ? prior.items[index]?.id : undefined)
        if (id && !taken.has(`item:${id}`)) { identities.set(item.id, id); taken.add(`item:${id}`) }
      }
    }
    if (block.type === 'table' && prior.type === 'table') {
      if (block.columns.length === prior.columns.length) block.columns.forEach((column, index) => identities.set(column.id, prior.columns[index].id))
      if (block.rows.length === prior.rows.length) block.rows.forEach((row, index) => identities.set(row.id, prior.rows[index].id))
    }
    // Formula identity is receiver bookkeeping too. Keep its order within an aligned slot, never match its prose.
    const slots = (value: MarkdownDocument['content']['blocks'][number]) => {
      if ('content' in value) return [{ key: 'content', content: value.content }]
      if (value.type === 'list') return value.items.map(item => ({ key: `item:${item.id}`, content: item.content }))
      if (value.type === 'table') return [...value.columns.map(column => ({ key: `column:${column.id}`, content: column.header })),
        ...value.rows.flatMap(row => value.columns.map(column => ({ key: `cell:${JSON.stringify([row.id, column.id])}`, content: row.cells[column.id]! })))]
      return []
    }
    if (block.type === 'formula' && prior.type === 'formula') identities.set(block.formulaId, prior.formulaId)
    const priorSlots = slots(prior)
    for (const [index, slot] of slots(block).entries()) {
      const oldSlot = priorSlots[index]
      const math = slot.content.inlines.filter(atom => atom.type === 'math'), oldMath = oldSlot?.content.inlines.filter(atom => atom.type === 'math') ?? []
      const explicitMath = new Set(math.flatMap(atom => oldMath.some(old => old.formulaId === atom.formulaId) ? [atom.formulaId] : []))
      if (math.length === oldMath.length) math.forEach((atom, index) => {
        if (!explicitMath.has(atom.formulaId) && !explicitMath.has(oldMath[index]!.formulaId)) identities.set(atom.formulaId, oldMath[index]!.formulaId)
      })
    }
  }
  const replace = (value: unknown): unknown => {
    if (typeof value === 'string') return value
    if (Array.isArray(value)) return value.map(replace)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [identities.get(key) ?? key, (key === 'id' || key === 'formulaId') && typeof item === 'string' ? identities.get(item) ?? item : replace(item)]))
    return value
  }
  next.document.content = replace(next.document.content) as MarkdownDocument['content']
  const key = (value: string) => {
    if (value.startsWith('cell:')) return `cell:${JSON.stringify((JSON.parse(value.slice(5)) as string[]).map(id => identities.get(id) ?? id))}`
    return value.replace(/^(item:|column:)(.*)$/, (_match, prefix, id) => prefix + (identities.get(id) ?? id))
  }
  for (const map of next.sourceMap.blocks) {
    map.blockId = identities.get(map.blockId) ?? map.blockId
    map.keys = map.keys.map(key); for (const slot of map.slots) slot.key = key(slot.key)
    if (map.table) { map.table.columns = map.table.columns.map(id => identities.get(id) ?? id); map.table.rows = map.table.rows.map(id => identities.get(id) ?? id) }
  }
}

/** Bind the parser's positional map to the already accepted editor projection of the same body. */
export function bindMarkdownIdentities(parsed: MarkdownProjection, document: MarkdownDocument): void {
  // Only the block and list keys change in this temporary view. Keep the
  // original per-character map in place for selection and source edits.
  const blocks = parsed.sourceMap.blocks.map((block, index) => {
    const accepted = document.content.blocks[index]
    if (!accepted) return block
    if (accepted.type === 'list') {
      // Match the accepted list by item order, including any slot without source coordinates.
      const keys = new Map(block.keys.map((key, i) => [key, accepted.items[i] ? `item:${accepted.items[i].id}` : key]))
      return { ...block, blockId: accepted.id, keys: [...keys.values()],
        slots: block.slots.map(slot => ({ ...slot, key: keys.get(slot.key) ?? slot.key })) }
    }
    return { ...block, blockId: accepted.id }
  })
  retainMarkdownIdentities(parsed, { source: parsed.source, document, sourceMap: { blocks } })
}
