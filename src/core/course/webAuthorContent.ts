import type { ComponentInstance } from '../../shared/contracts/component-platform/project'
import type { ComponentAuthorRecord } from '../../shared/contracts/component-platform/runtime'
import { createHtmlSourceLocator } from '../../shared/html/htmlSourceLocator'
import { anchorOwnedDocumentAuthoring } from '../../components/web/ownedDocumentIdentity'

type Owner = Partial<Pick<ComponentInstance, 'data' | 'authoring'>>

/** Read the same conditional edits used by the canvas. The source remains verbatim
 * for source tools. A runtime-only record is not proof that its scene is mounted. */
export function webAuthorText(source: string, records: Record<string, ComponentAuthorRecord>) {
  const main = createHtmlSourceLocator(source)
  const documents = new Map<string, { source: string; locator: typeof main } | null>()
  return Object.entries(records).flatMap(([key, record]) => {
    if (record.kind !== 'text') return []
    const child = record.scope?.['document:path']
    if (child && !documents.has(child)) {
      documents.set(child, null)
      try {
        anchorOwnedDocumentAuthoring(source, child, html => {
          documents.set(child, { source: html, locator: createHtmlSourceLocator(html) })
          return html
        })
      } catch { /* Missing or ambiguous child. Never match its path against the parent. */ }
    }
    const document = child ? documents.get(child) : { source, locator: main }
    const hit = document?.locator.locateAuthorRecord(record, key)
    const binding = record.binding
    const baseline = binding.baseline, current = record.overrides.text ?? baseline
    const conditions = binding.context?.map(c => c.value).filter(Boolean)
    const anchor = binding.path.findLast(step => step.attributes?.id)?.attributes?.id
    const place = [child && '子文档', anchor && '#' + anchor, conditions?.join(' / '), binding.textSlot && '动态读数前缀']
      .filter(Boolean).join(' · ')
    // Script-produced text may be absent from markup. Do not use a matching
    // string as an address. The saved binding still owns scope and identity.
    const status = hit && !conditions?.length && !binding.textSlot ? 'located' as const
      : hit || document && /<script\b/i.test(document.source) && document.source.includes(baseline)
        ? 'conditional' as const : 'unverified' as const
    return [{ key, record, status, baseline, current, place, child, start: child ? undefined : hit?.valueSpan?.start }]
  })
}

/** Compact read-only facts shared by direct reads and frozen task briefs.
 * Unknown bindings remain discoverable but are not promoted to current copy. */
export function webAuthorChanges(owner: Owner, query?: string) {
  const data = owner.data, records = owner.authoring?.records
  if (!records || !data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return
  const changes = webAuthorText(data.html, records).flatMap(({ status, baseline, current, place, record }) => {
    if (query && !current.includes(query) && !baseline.includes(query)) return []
    const { text, geometry, style } = record.overrides
    if (text === undefined && !geometry && !style) return []
    return [{ ...(place ? { place } : {}), original: baseline,
      ...(status === 'unverified' ? { unverified: current } : { current }),
      ...(status === 'conditional' ? { when: '原文和位置匹配时' } : {}),
      ...(geometry ? { geometry } : {}), ...(style ? { style } : {}) }]
  })
  return changes.length ? changes : undefined
}
