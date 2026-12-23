import { inputAttachmentIdentity as key, type InputAttachmentReference } from '../../../shared/workbench/attachments'
import { orderRegionReferences } from '../../../shared/workbench/visualRegion'

export const canonicalJSON = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item)
export const sameAttachments = (a: readonly InputAttachmentReference[], b: readonly InputAttachmentReference[]) => canonicalJSON(a) === canonicalJSON(b)

/** Apply a completed operation to its original draft, preserving changes made while it was processing. */
export function attachmentDraftChange(current: readonly InputAttachmentReference[], previous: readonly InputAttachmentReference[], next: readonly InputAttachmentReference[]): InputAttachmentReference[] {
  const before = new Map(previous.map(ref => [key(ref), ref])), after = new Map(next.map(ref => [key(ref), ref]))
  const removed = previous.filter(ref => !after.has(key(ref)))
  // Extraction replaces a source. If it has since been removed, a late result must not restore it.
  const replacementStillWanted = removed.length === 0 || removed.some(ref => current.some(value => key(value) === key(ref)))
  const result = current.flatMap(ref => {
    const original = before.get(key(ref))
    if (!original) return [ref]
    const changed = after.get(key(ref))
    if (!changed) return []
    return [canonicalJSON(original) === canonicalJSON(ref) ? changed : ref]
  })
  if (replacementStillWanted) for (const ref of next) if (!before.has(key(ref)) && !result.some(value => key(value) === key(ref))) result.push(ref)
  return orderRegionReferences(result)
}
