/** Single-file transport only. The published model and its logical resource IDs
 * are unchanged; exact string positions restore authored source before use. */
export interface SerializedResourcePool {
  version: 1
  content: string[]
  strings: Array<{ path: Array<string | number>; insertions: Array<[number, number]> }>
}

// Pool data URLs and large encoded bodies inside authored code, such as atob
// font loaders. This is transport compression, not a source transformation:
// every original character is restored before any consumer sees the source.
// Keep short ordinary strings alone; their position records cost more than they save.
// A single alternation avoids counting the body of a data URL twice.
// The run boundary avoids retrying the 1024-character minimum at every suffix
// of shorter identifiers; ordinary authored code must stay cheap to scan.
const dataCarrier = /data:[^\s"'<>\\()]*?;base64,([a-zA-Z0-9+/]+={0,2})|(?<![a-zA-Z0-9+/])([a-zA-Z0-9+/]{1024,}={0,2})/gi

type ResourceMatch = { content: string; position: number }
type ResourceScan = (source: string, owner?: object, field?: string | number) => ResourceMatch[]

const scanResources: ResourceScan = source => Array.from(source.matchAll(dataCarrier), match => {
  const content = (match[1] ?? match[2])!
  return { content, position: match.index! + match[0].length - content.length }
})

export function serializeResourcePool(value: unknown): { data: unknown; pool?: SerializedResourcePool } {
  return packResources(value, scanResources)
}

/** Only scan facts survive between snapshots. Counts, pool indices and paths
 * still come from the current payload, even when it borrows older author data. */
export function createResourcePoolSerializer(): typeof serializeResourcePool {
  const scans = new WeakMap<object, Map<string | number, { source: string; matches: ResourceMatch[] }>>()
  const scan: ResourceScan = (source, owner, field) => {
    if (source.length < 1024 || !owner || field === undefined) return scanResources(source)
    let fields = scans.get(owner)
    const cached = fields?.get(field)
    if (cached?.source === source) return cached.matches
    const matches = scanResources(source)
    if (!fields) { fields = new Map(); scans.set(owner, fields) }
    fields.set(field, { source, matches })
    return matches
  }
  return value => packResources(value, scan)
}

function packResources(value: unknown, scan: ResourceScan): { data: unknown; pool?: SerializedResourcePool } {
  const counts = new Map<string, number>()
  // Full target snapshots repeat the same authored source at several paths.
  // Count each distinct string once per transport to reuse its encoded carrier.
  type StringEntry = { uses: number; matches: ResourceMatch[]; encoded?: string; insertions?: Array<[number, number]> }
  const strings = new Map<string, StringEntry>()
  const visit = (item: unknown, owner?: object, field?: string | number) => {
    if (typeof item === 'string') {
      if (item.length < 1024 && !/data:/i.test(item)) return
      const previous = strings.get(item)
      if (previous) { previous.uses++; return }
      const matches = scan(item, owner, field)
      strings.set(item, { uses: 1, matches })
    }
    else if (Array.isArray(item)) item.forEach((entry, index) => visit(entry, item, index))
    else if (item && typeof item === 'object') Object.entries(item).forEach(([key, entry]) => visit(entry, item, key))
  }
  visit(value)
  for (const { uses, matches } of strings.values()) for (const { content } of matches)
    counts.set(content, (counts.get(content) ?? 0) + uses)
  if (![...counts.values()].some(count => count > 1)) return { data: value }
  const pool: SerializedResourcePool = { version: 1, content: [], strings: [] }, indices = new Map<string, number>()
  const encode = (item: unknown, path: Array<string | number>): unknown => {
    if (typeof item === 'string') {
      const entry = strings.get(item)
      if (!entry) return item
      if (entry.encoded !== undefined) {
        if (entry.insertions?.length) pool.strings.push({ path, insertions: entry.insertions.map(([position, index]) => [position, index]) })
        return entry.encoded
      }
      let result = '', start = 0
      const insertions: Array<[number, number]> = []
      for (const { content, position } of entry.matches) {
        if ((counts.get(content) ?? 0) < 2) continue
        result += item.slice(start, position)
        let index = indices.get(content)
        if (index === undefined) { index = pool.content.length; indices.set(content, index); pool.content.push(content) }
        insertions.push([result.length, index]); start = position + content.length
      }
      entry.encoded = insertions.length ? result + item.slice(start) : item
      entry.insertions = insertions
      if (!insertions.length) return item
      pool.strings.push({ path, insertions })
      return entry.encoded
    }
    if (Array.isArray(item)) return item.map((entry, index) => encode(entry, [...path, index]))
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, encode(entry, [...path, key])]))
    return item
  }
  const data = encode(value, [])
  return { data, ...(pool.strings.length ? { pool } : {}) }
}

/** Kept closure-free so the exact decoder can also run before the player bundle. */
export function restoreSerializedResourcePool(data: unknown, pool?: SerializedResourcePool): unknown {
  if (!pool) return data
  if (pool.version !== 1 || !Array.isArray(pool.content) || !Array.isArray(pool.strings)) throw new Error('课件内嵌资源表无效')
  for (const entry of pool.strings) {
    if (!Array.isArray(entry.path) || !entry.path.length || !Array.isArray(entry.insertions)) throw new Error('课件内嵌资源位置无效')
    let parent = data as Record<string | number, unknown>
    for (const key of entry.path.slice(0, -1)) {
      if (!parent || typeof parent !== 'object' || !Object.prototype.hasOwnProperty.call(parent, key)) throw new Error('课件内嵌资源路径无效')
      parent = parent[key] as Record<string | number, unknown>
    }
    const key = entry.path[entry.path.length - 1]!
    if (!parent || typeof parent !== 'object' || !Object.prototype.hasOwnProperty.call(parent, key) || typeof parent[key] !== 'string') throw new Error('课件内嵌资源字符串无效')
    const original = parent[key] as string
    let result = '', start = 0
    for (const [position, index] of entry.insertions) {
      if (!Number.isInteger(position) || position < start || position > original.length || !Number.isInteger(index) || typeof pool.content[index] !== 'string') throw new Error('课件内嵌资源引用无效')
      result += original.slice(start, position) + pool.content[index]; start = position
    }
    parent[key] = result + original.slice(start)
  }
  return data
}
