import { inputAttachmentIdentity as key, type InputAttachmentReference } from '../../../shared/workbench/attachments'
import { orderRegionReferences } from '../../../shared/workbench/visualRegion'

export const canonicalJSON = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item)
export const sameAttachments = (a: readonly InputAttachmentReference[], b: readonly InputAttachmentReference[]) => canonicalJSON(a) === canonicalJSON(b)

/** Apply a completed operation to its original draft, preserving changes made while it was processing. */
export function attachmentDraftChange(current: readonly InputAttachmentReference[], previous: readonly InputAttachmentReference[], next: readonly InputAttachmentReference[]): InputAttachmentReference[] {
  const before = new Map(previous.map(ref => [key(ref), ref])), after = new Map(next.map(ref => [key(ref), ref]))
  const removed = previous.some(ref => !after.has(key(ref)))
  const existing = new Set(current.map(key))
  const additions = [...after].filter(([id]) => !before.has(id) && !existing.has(id)).map(([, ref]) => ref)
  let replaced = false
  const result = current.flatMap(ref => {
    const original = before.get(key(ref))
    if (!original) return [ref]
    const changed = after.get(key(ref))
    if (!changed) {
      // Replace all pages at their source's first current slot. A removed source has no slot to refill.
      if (replaced) return []
      replaced = true
      return additions
    }
    return [canonicalJSON(original) === canonicalJSON(ref) ? changed : ref]
  })
  if (!removed && additions.length) {
    // Intake inserts one snapshot at a time. Keep all its representations
    // together before the next surviving sibling, even across a draft save.
    const anchor = next.slice(next.indexOf(additions[additions.length - 1]) + 1).find(ref => existing.has(key(ref)))
    const index = anchor ? result.findIndex(ref => key(ref) === key(anchor)) : -1
    if (index >= 0) result.splice(index, 0, ...additions)
    else return orderRegionReferences(result.concat(additions))
  }
  return orderRegionReferences(result)
}
