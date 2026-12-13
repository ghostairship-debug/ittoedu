import type { DefaultTreeAdapterTypes } from 'parse5'
import type { ComponentAuthorRecord } from '../../shared/contracts/component-platform/runtime'
import type { ComponentInstance } from '../../shared/contracts/component-platform/project'
import { normalizeLightEditText } from '../../shared/contracts/runtime/lightEdit'
import { createHtmlSourceLocator, escapeHtmlText } from '../../shared/html/htmlSourceLocator'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { decodeHtmlEntities } from '../../shared/html/htmlSourceScanner'

// Do not turn program source, fallback markup or form values into copy.
const nonCopy = new Set(['head', 'title', 'desc', 'script', 'style', 'template', 'noscript', 'iframe',
  'object', 'canvas', 'textarea', 'select', 'option', 'datalist', 'defs'])

type TextSlot = { key: string; original: string; context?: string; write(value: string): void }

/** Only text located in the author's source has an address here. Runtime-only
 * objects continue to use the canvas picking and author binding path. */
export function courseWebText(owner: Partial<Pick<ComponentInstance, 'data' | 'authoring'>>,
  add: (slot: TextSlot) => void, base?: ComponentInstance) {
  // A named state can override author records without copying the HTML, or
  // vice versa. Locate against the effective content, write only owned fields.
  if (owner.data === undefined && !owner.authoring?.records) return
  const data = owner.data === undefined ? base?.data : owner.data
  const records = (owner.authoring ?? base?.authoring)?.records
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string' || !data.html) return
  const source = data.html
  const locator = createHtmlSourceLocator(source)
  const bound = new Map<number, { key: string; record: ComponentAuthorRecord } | null>()
  const shadowed = new Set<string>()
  if (Array.isArray(data.textOverrides)) for (const rule of data.textOverrides) {
    if (rule && typeof rule === 'object' && !Array.isArray(rule) && typeof rule.original === 'string') shadowed.add(rule.original)
  }
  for (const [key, record] of Object.entries(records ?? {})) {
    if (record.kind !== 'text' || record.scope?.['document:path']) continue
    const offset = locator.locateAuthorRecord(record, key)?.valueSpan?.start
    if (offset === undefined) shadowed.add(normalizeLightEditText(record.binding.baseline))
    else bound.set(offset, bound.has(offset) ? null : { key, record })
  }
  const changes: { start: number; end: number; value: string }[] = []
  const slots: TextSlot[] = [], counts = new Map<string, number>()
  const collect = (slot: TextSlot) => {
    slots.push(slot)
    counts.set(slot.original, (counts.get(slot.original) ?? 0) + 1)
  }
  const visit = (node: DefaultTreeAdapterTypes.ChildNode) => {
    if ('tagName' in node) {
      if (!nonCopy.has(node.tagName)) node.childNodes.forEach(visit)
      return
    }
    if (node.nodeName !== '#text' || !('value' in node) || !node.sourceCodeLocation || !node.value.trim()) return
    const { startOffset: start, endOffset: end } = node.sourceCodeLocation
    const raw = source.slice(start, end)
    // Parse errors can coalesce disjoint text around other markup. Never replace
    // that whole interval or the source behind a light-edit rule.
    if (decodeHtmlEntities(raw.replace(/\r\n?/g, '\n')) !== node.value || shadowed.has(normalizeLightEditText(node.value))) return
    const binding = bound.get(start)
    if (binding === null) return
    if (binding) {
      if (!owner.authoring) return
      const { key, record } = binding
      collect({ key: 'record:' + key, original: record.overrides.text ?? record.binding.baseline,
        write(value) { record.overrides.text = value } })
      return
    }
    if (owner.data === undefined) return
    const text = raw.trim(), from = start + raw.indexOf(text)
    collect({ key: 'text:' + from, original: decodeHtmlEntities(text),
      write(value) { changes.push({ start: from, end: from + text.length, value: escapeHtmlText(value) }) } })
  }
  parseHtmlSourceDocument(source).childNodes.forEach(visit)
  // Supply a short nearby cue only for repeated copy. Neither the text nor
  // its neighbours determine identity (e.g. two gauges both labelled "临界角").
  slots.forEach((slot, index) => {
    if (counts.get(slot.original)! > 1) {
      const nearby = [slots[index - 1]?.original, slots[index + 1]?.original]
        .filter((text): text is string => !!text && text !== slot.original)
      slot.context = nearby.map(text => normalizeLightEditText(text).slice(0, 24)).join(' · ') || `第 ${index + 1} 处`
    }
    add(slot)
  })
  // Every field referred to the same observed string. Materialise all replacements
  // together so earlier edits cannot shift a later target.
  return () => {
    if (!changes.length) return
    let cursor = 0, result = ''
    for (const change of changes.sort((a, b) => a.start - b.start)) {
      result += source.slice(cursor, change.start) + change.value
      cursor = change.end
    }
    data.html = result + source.slice(cursor)
  }
}
