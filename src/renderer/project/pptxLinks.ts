import { pptxRelationshipId, type PptxRelationship } from './pptxPackage'
import type { InlineLink } from '../../shared/document/content'

export const pptxPageKey = (page: number) => `pptx-page-${page}`

/** Resolve only local slide jumps and explicit web addresses. Never follow links during import. */
export function pptxJumpPage(link: Element, rels: PptxRelationship[], pages: ReadonlyMap<string, number>,
  page: number, count: number): number | undefined {
  if (link.parentElement?.localName !== 'cNvPr' || Array.from(link.children).some(child => child.localName !== 'extLst')) return
  const action = link.getAttribute('action') ?? ''
  if (!action || action === 'ppaction://hlinksldjump') {
    const rel = rels.find(r => r.id === pptxRelationshipId(link))
    if (rel && !rel.external && rel.type.endsWith('/slide')) return pages.get(rel.target)
    return
  }
  const relative = /^ppaction:\/\/hlinkshowjump\?jump=(first|last|next|previous)slide$/.exec(action)
  if (!relative) return
  const target = relative[1] === 'first' ? 1 : relative[1] === 'last' ? count : page + (relative[1] === 'next' ? 1 : -1)
  if (target > 0 && target <= count) return target
}

export function pptxWebLink(link: Element, rels: PptxRelationship[]): InlineLink | undefined {
  if (link.parentElement?.localName !== 'rPr' || link.getAttribute('action') || Array.from(link.children).some(child => child.localName !== 'extLst')) return
  const rel = rels.find(r => r.id === pptxRelationshipId(link))
  if (!rel?.external || !rel.type.endsWith('/hyperlink') || !/^https?:\/\//i.test(rel.target)) return
  try {
    const url = new URL(rel.target)
    if (url.username || url.password) return
    const title = link.getAttribute('tooltip')
    return { href: url.href, ...(title ? { title } : {}) }
  } catch { return }
}
