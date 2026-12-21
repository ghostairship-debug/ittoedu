import type { ToolResult } from '../../shared/workbench/tools'

/** A delivery budget, never a limit on the value retained by its original owner. */
export const MODEL_DELIVERY_BYTES = 24_000
const utf8 = new TextEncoder()
export const modelJsonBytes = (value: unknown): number => utf8.encode(JSON.stringify(value) ?? 'null').byteLength

/** Count only far enough to decide a delivery boundary; never encode a discarded large body. */
export function modelJsonFits(value: unknown, maxBytes: number): boolean {
  let used = 0
  const stack = new Set<object>()
  const add = (count: number) => { used += count; return used <= maxBytes }
  const text = (value: string) => {
    if (!add(2)) return false
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index)
      if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) { if (!add(2)) return false }
      else if (code < 32) { if (!add(6)) return false }
      else if (code < 128) { if (!add(1)) return false }
      else if (code < 2048) { if (!add(2)) return false }
      else if (code >= 0xD800 && code <= 0xDFFF) {
        const next = value.charCodeAt(index + 1)
        if (code <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) { index++; if (!add(4)) return false }
        else if (!add(6)) return false
      } else if (!add(3)) return false
    }
    return true
  }
  const visit = (input: unknown, key: string, array = false, preparedValue = false): boolean => {
    let item = input
    if (!preparedValue && item && typeof item === 'object' && typeof (item as { toJSON?: unknown }).toJSON === 'function')
      item = (item as { toJSON(key: string): unknown }).toJSON(key)
    if (item instanceof Number || item instanceof String || item instanceof Boolean) item = item.valueOf()
    if (item === null) return add(4)
    if (typeof item === 'string') return text(item)
    if (typeof item === 'number') return add(Number.isFinite(item) ? String(item).length : 4)
    if (typeof item === 'boolean') return add(item ? 4 : 5)
    if (typeof item === 'bigint') throw new TypeError('Do not know how to serialize a BigInt')
    if (!item || typeof item !== 'object') return array || key === '' ? add(4) : true
    if (stack.has(item)) throw new TypeError('Converting circular structure to JSON')
    stack.add(item)
    try {
      if (!add(2)) return false
      if (Array.isArray(item)) {
        for (let index = 0; index < item.length; index++) {
          if (index && !add(1) || !visit(item[index], String(index), true)) return false
        }
      } else {
        let count = 0
        for (const name of Object.keys(item)) {
          const child = (item as Record<string, unknown>)[name]
          if (child === undefined || typeof child === 'function' || typeof child === 'symbol') continue
          // A toJSON returning undefined omits an object property, as stringify does.
          const prepared = child && typeof child === 'object' && typeof (child as { toJSON?: unknown }).toJSON === 'function'
            ? (child as { toJSON(key: string): unknown }).toJSON(name) : child
          if (prepared === undefined || typeof prepared === 'function' || typeof prepared === 'symbol') continue
          if (count++ && !add(1) || !text(name) || !add(1) || !visit(prepared, name, false, true)) return false
        }
      }
      return true
    } finally { stack.delete(item) }
  }
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return maxBytes >= 4
  return visit(value, '')
}
export type ModelValuePath = (string | number)[]
export interface ModelValueOmission {
  path: ModelValuePath; type: string; total?: number; nextOffset?: number
  read?: { tool: 'file.read'; input: { source: 'history'; sourceId: string; offset: number } }
}
export interface ModelValuePage {
  value: unknown
  complete: boolean
  path: ModelValuePath
  offset?: number
  total?: number
  nextOffset?: number
  omitted?: ModelValueOmission[]
}

/** Largest exact UTF-16 range whose JSON encoding fits; never bisects a surrogate pair. */
export function modelTextEnd(text: string, offset: number, end: number, maxBytes: number): number {
  let used = 2, index = offset
  while (index < end) {
    const code = text.charCodeAt(index), next = text.charCodeAt(index + 1)
    const pair = code >= 0xD800 && code <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF
    const width = pair ? 2 : 1
    if (index + width > end) break
    const bytes = pair ? 4 : code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2
      : code < 32 || code >= 0xD800 && code <= 0xDFFF ? 6 : code < 128 ? 1 : code < 2048 ? 2 : 3
    if (used + bytes > maxBytes) break
    used += bytes; index += width
  }
  return index
}

/**
 * A bounded structural preview. Omissions name exact paths in the unchanged source.
 * offset/limit selects array items, string characters, or object keys; a large
 * single item is recursively previewed instead of escaping an item-count limit.
 */
export function boundedModelValue(value: unknown, options: { maxBytes?: number; path?: ModelValuePath; offset?: number; limit?: number; prioritizeScalars?: boolean; contextSourceId?: string } = {}): ModelValuePage {
  const maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? MODEL_DELIVERY_BYTES)), path = options.path ?? []
  const ranged = typeof value === 'string' || !!value && typeof value === 'object'
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : undefined
  const total = typeof value === 'string' || Array.isArray(value) ? value.length : keys?.length
  const offset = options.offset ?? 0
  const requestedEnd = total === undefined ? undefined : Math.min(total, offset + (options.limit ?? total))
  const selected = offset === 0 && requestedEnd === total ? value : typeof value === 'string' || Array.isArray(value) ? value.slice(offset, requestedEnd)
    : keys ? Object.fromEntries(keys.slice(offset, requestedEnd).map(key => [key, (value as Record<string, unknown>)[key]])) : value
  const range = ranged && total !== undefined ? { offset, total } : {}
  const full: ModelValuePage = { value: selected, complete: requestedEnd === undefined || requestedEnd === total, path, ...range,
    ...(requestedEnd !== undefined && requestedEnd < total! ? { nextOffset: requestedEnd } : {}) }
  if (modelJsonFits(full, maxBytes)) return full

  // An explicit array cursor advances past whole items only. If even one item
  // cannot fit, keep the existing field-level preview for that item alone.
  if (Array.isArray(selected) && selected.length > 1
    && (options.path !== undefined || options.offset !== undefined || options.limit !== undefined)) {
    const page = (count: number) => ({ ...full, value: selected.slice(0, count), complete: false, nextOffset: offset + count })
    let low = 0, high = Math.min(64, selected.length - 1)
    while (low < high) {
      const count = Math.ceil((low + high) / 2)
      if (modelJsonFits(page(count), maxBytes)) low = count
      else high = count - 1
    }
    return low ? page(low) : boundedModelValue(value, { ...options, limit: 1 })
  }

  // Reserve metadata within the available budget; the final encoded-size check remains exact.
  const make = (budget: number): ModelValuePage => {
    const omitted: ModelValueOmission[] = []
    const omit = (item: unknown, at: ModelValuePath, nextOffset?: number) => {
      omitted.push({ path: at, type: item === null ? 'null' : Array.isArray(item) ? 'array' : typeof item,
        ...(typeof item === 'string' || Array.isArray(item) ? { total: item.length } : item && typeof item === 'object' ? { total: Object.keys(item).length } : {}),
        ...(nextOffset !== undefined ? { nextOffset } : {}) })
    }
    const visit = (item: unknown, at: ModelValuePath, bytes: number, depth: number): unknown => {
      if (modelJsonFits(item, bytes)) return item
      if (typeof item === 'string') {
        const end = modelTextEnd(item, 0, item.length, depth === 0 ? bytes : Math.max(2, bytes - 180))
        omit(item, at, end); return item.slice(0, end)
      }
      if (!item || typeof item !== 'object' || depth >= 16 || bytes < 320 || omitted.length >= 24) { omit(item, at); return null }
      const array = Array.isArray(item), result: unknown[] | Record<string, unknown> = array ? [] : {}
      // Short scalar facts survive even when an earlier content property is huge.
      // This is structural ordering, not a blacklist of author/user field names.
      const keys = array ? undefined : Object.keys(item)
      const ordered = !keys || !options.prioritizeScalars ? keys : (() => {
        const short: string[] = [], long: string[] = []
        for (const key of keys) {
          const child = (item as Record<string, unknown>)[key]
          ;(child === null || typeof child !== 'object' && (typeof child !== 'string' || modelJsonFits(child, 512)) ? short : long).push(key)
        }
        return [...short, ...long]
      })()
      const names: Iterable<string | number> = array ? item.keys() : ordered!
      const count = array ? item.length : ordered!.length
      let used = 2, taken = 0
      for (const key of names) {
        const keyBytes = array ? 0 : modelJsonBytes(String(key)) + 1
        if (bytes - used - keyBytes < 320 || taken >= 64 || omitted.length >= 24) break
        const childPath = [...at, array && at.length === path.length ? Number(key) + offset : key]
        const remaining = bytes - used - keyBytes - 1
        const next = visit((item as Record<string | number, unknown>)[key], childPath, Math.max(160, Math.floor(remaining / 2)), depth + 1)
        if (array) (result as unknown[]).push(next)
        else (result as Record<string, unknown>)[String(key)] = next
        used += modelJsonBytes(next) + keyBytes + 1; taken++
      }
      // A reordered public receipt is addressed by field path. Its object-key
      // cursor must not pretend the original insertion order was reordered too.
      if (taken < count) omit(item, at, !array && options.prioritizeScalars ? undefined : taken + (at.length === path.length ? offset : 0))
      return result
    }
    const preview = visit(selected, path, budget, 0)
    const rootOmission = omitted.find(item => item.path.length === path.length)
    if (rootOmission && typeof selected === 'string' && rootOmission.nextOffset !== undefined) rootOmission.nextOffset += offset
    // String offsets address the decoded value, never its surrounding JSON.
    // Bind the JSON Pointer to the frozen source before measuring the receipt.
    if (options.contextSourceId) for (const item of omitted) {
      if (item.type !== 'string' || item.nextOffset === undefined || !item.path.length) continue
      const pointer = item.path.map(key => encodeURIComponent(String(key).replaceAll('~', '~0').replaceAll('/', '~1'))).join('/')
      item.read = { tool: 'file.read', input: { source: 'history', sourceId: options.contextSourceId + '#/' + pointer, offset: item.nextOffset } }
    }
    return { value: preview, complete: false, path, ...range,
      ...(rootOmission?.nextOffset !== undefined ? { nextOffset: rootOmission.nextOffset } : requestedEnd !== undefined && requestedEnd < total! ? { nextOffset: requestedEnd } : {}), omitted }
  }
  let budget = Math.max(128, maxBytes - Math.min(1800, Math.floor(maxBytes / 2))), page = make(budget)
  while (modelJsonBytes(page) > maxBytes && budget > 128) { budget = Math.max(128, Math.floor(budget / 2)); page = make(budget) }
  if (modelJsonBytes(page) > maxBytes) return { value: null, complete: false, path: [], omitted: [{ path: [], type: 'source' }] }
  return page
}

export interface ModelDeliverySource { sourceId?: string; tool?: string; input?: Record<string, unknown> }

/** Skill offsets are absolute grapheme positions, independent of the transport byte limit. */
function boundedSkillPage(result: ToolResult): ToolResult | undefined {
  if (result.kind !== 'read' || !result.data || typeof result.data !== 'object') return
  const data = result.data as { status?: unknown; content?: unknown; offset?: number; skill?: string; path?: string; version?: string }
  if (data.status !== 'read' || typeof data.skill !== 'string' || typeof data.content !== 'string') return
  const offset = data.offset ?? 0
  const page = { ...result, data: { ...data, content: '', truncated: true, nextOffset: offset + data.content.length } }
  const textBytes = MODEL_DELIVERY_BYTES - modelJsonBytes(page) + 2
  const end = modelTextEnd(data.content, 0, data.content.length, textBytes)
  let characters = 0, stop = 0
  for (const { index, segment } of new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(data.content)) {
    if (index + segment.length > end) break
    stop = index + segment.length
    characters++
  }
  if (!characters) return { kind: 'error', code: 'skill-text-unit-too-large', message: '当前位置的一个文字单元超过单页回执容量。',
    data: { skill: data.skill, path: data.path, version: data.version, offset } }
  page.data.content = data.content.slice(0, stop)
  page.data.nextOffset = offset + characters
  return page
}

/** Last public boundary for direct tools, MCP and historical results. Raw records are never mutated. */
export function boundedToolResult(name: string, result: ToolResult, source?: ModelDeliverySource): ToolResult {
  if (modelJsonFits(result, MODEL_DELIVERY_BYTES)) return result
  if (name === 'file.read' || name === 'skills.read') {
    const page = boundedSkillPage(result)
    if (page) return page
  }
  const page = boundedModelValue(result, { maxBytes: MODEL_DELIVERY_BYTES - 1500, prioritizeScalars: true,
    contextSourceId: source?.sourceId?.startsWith('run:') ? source.sourceId : undefined })
  const { value: preview, ...delivery } = page
  const record = result.kind === 'read' && result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : undefined
  const diagnostics = [record?.diagnostics, record?.errors, record?.failures].filter(Array.isArray).flat() as Record<string, unknown>[]
  const severities: Record<string, number> = {}
  for (const item of diagnostics) if (item && typeof item === 'object') {
    const raw = typeof item.level === 'string' ? item.level : typeof item.severity === 'string' ? item.severity : 'unspecified'
    const severity = ['fatal', 'error', 'warning', 'info', 'debug'].includes(raw) ? raw : 'unspecified'
    severities[severity] = (severities[severity] ?? 0) + 1
  }
  return { ...(preview as object), kind: result.kind, modelDelivery: { ...delivery, complete: false, tool: name,
    ...(diagnostics.length ? { diagnostics: { total: diagnostics.length, severities } } : {}), ...(source ? { source } : {}),
    notice: source ? '有界公开片段。省略处有 read 时用其续读，其他内容按原来源和 omitted 范围回读。未展示不表示全部成功。'
      : '有界公开片段；完整内容保留于原工具 owner。本回执未提供精确回读来源，未展示不表示全部成功或已经读取。',
  } } as unknown as ToolResult
}
