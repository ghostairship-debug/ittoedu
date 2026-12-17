import type { DefaultTreeAdapterTypes } from 'parse5'
import type { ComponentAuthorRecord } from '../../shared/contracts/component-platform/runtime'
import type { ComponentInstance } from '../../shared/contracts/component-platform/project'
import { normalizeLightEditText } from '../../shared/contracts/runtime/lightEdit'
import { escapeHtmlText } from '../../shared/html/htmlSourceLocator'
import { webAuthorText } from './webAuthorContent'
import { webTextRepaint } from './webTextRepaint'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { decodeHtmlEntities } from '../../shared/html/htmlSourceScanner'

// Do not turn program source, fallback markup or form values into copy.
const nonCopy = new Set(['head', 'title', 'desc', 'script', 'style', 'template', 'noscript', 'iframe',
  'object', 'canvas', 'textarea', 'select', 'option', 'datalist', 'defs'])

type TextSlot = { key: string; original: string; context?: string; write(value: string): void }

/** Source slots and existing state-specific canvas records share a single
 * editable field. Never replace a script string to imitate a runtime binding. */
export function courseWebText(owner: Partial<Pick<ComponentInstance, 'data' | 'authoring'>>,
  add: (slot: TextSlot) => void, base?: ComponentInstance, issue?: (message: string) => void) {
  // A named state can override author records without copying the HTML, or
  // vice versa. Locate against the effective content, write only owned fields.
  if (owner.data === undefined && !owner.authoring?.records) return
  const data = owner.data === undefined ? base?.data : owner.data
  const records = (owner.authoring ?? base?.authoring)?.records
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string' || !data.html) return
  const source = data.html
  const document = parseHtmlSourceDocument(source)
  const repaint = webTextRepaint(document, source)
  const bound = new Map<number, { key: string; record: ComponentAuthorRecord } | null>()
  const shadowed = new Set<string>()
  if (Array.isArray(data.textOverrides)) for (const rule of data.textOverrides) {
    if (rule && typeof rule === 'object' && !Array.isArray(rule) && typeof rule.original === 'string') shadowed.add(rule.original)
  }
  const changes: { start: number; end: number; value: string }[] = []
  const slots: TextSlot[] = [], counts = new Map<string, number>()
  const collect = (slot: TextSlot) => {
    slots.push(slot)
    counts.set(slot.original, (counts.get(slot.original) ?? 0) + 1)
  }
  for (const { key, record, start, status, child, current, place, baseline } of webAuthorText(source, records ?? {})) {
    if (start !== undefined && status === 'located') {
      bound.set(start, bound.has(start) ? null : { key, record })
      continue
    }
    if (start !== undefined) bound.set(start, null)
    else if (!child && !record.binding.context?.length) shadowed.add(normalizeLightEditText(baseline))
    if (!owner.authoring || record.overrides.text === undefined) continue
    if (status === 'unverified') {
      issue?.(`${place || baseline} · “${current}”尚未对应到当前源文，请在实际画面核对`)
      continue
    }
    collect({ key: 'record:' + key, original: current, context: [place, status === 'conditional' && '原文出现时'].filter(Boolean).join(' · '),
      write(value) { record.overrides.text = value } })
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
      const redraw = repaint(node)
      collect({ key: 'record:' + key, original: record.overrides.text ?? record.binding.baseline,
        ...(redraw ? { context: redraw.place + ' · 原文出现时' } : {}),
        write(value) { record.overrides.text = value } })
      return
    }
    if (owner.data === undefined) return
    const redraw = repaint(node)
    if (redraw) {
      const { record, place } = redraw
      if (!record || base && !owner.authoring) {
        issue?.(`${place} · “${node.value}”由程序重画，请在对应画面改写`)
        return
      }
      collect({ key: 'condition:' + place, original: node.value, context: place + ' · 原文出现时',
        write(value) {
          const authoring = owner.authoring ??= {}
          const items = authoring.records ??= {}
          items['dom-' + crypto.randomUUID()] = { ...record, overrides: { text: value } }
        } })
      return
    }
    const text = raw.trim(), from = start + raw.indexOf(text)
    collect({ key: 'text:' + from, original: decodeHtmlEntities(text),
      write(value) { changes.push({ start: from, end: from + text.length, value: escapeHtmlText(value) }) } })
  }
  document.childNodes.forEach(visit)
  // Supply a short nearby cue only for repeated copy. Neither the text nor
  // its neighbours determine identity (e.g. two gauges both labelled "临界角").
  slots.forEach((slot, index) => {
    if (counts.get(slot.original)! > 1) {
      const nearby = [slots[index - 1]?.original, slots[index + 1]?.original]
        .filter((text): text is string => !!text && text !== slot.original)
      slot.context = [...nearby.map(text => normalizeLightEditText(text).slice(0, 24)), slot.context].filter(Boolean).join(' · ') || `第 ${index + 1} 处`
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
