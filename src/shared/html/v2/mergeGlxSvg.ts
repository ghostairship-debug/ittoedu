import { planDocumentSourceMerge, type DocumentSourceMerge } from '../../document/sourceMerge'
import { scanHtmlSource, type HtmlSourceToken } from '../htmlSourceScanner'
import { mergeCoeditHtml } from './coeditThreeWayMerge'

function markers(source: string, tokens: readonly HtmlSourceToken[]) {
  const keys: string[] = []
  for (const token of tokens) {
    if (token.kind !== 'start-tag') continue
    const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
    keys.push(id ? '#' + id : source.slice(token.span.start, token.span.end))
  }
  return keys
}

export function planSvgMerge(base: string, human: string, external: string): DocumentSourceMerge {
  const { tokens } = scanHtmlSource(base)
  // Repeated labels can stay at the same offsets while the elements swap.
  // Use unique tags as order markers when the SVG has no explicit IDs.
  const positions = new Map<string, number>()
  markers(base, tokens).forEach((key, i) => positions.set(key, positions.has(key) ? -1 : i))
  function moved(source: string) {
    const keys = markers(source, scanHtmlSource(source).tokens)
    let previous = -1, shifted = false
    for (const [i, key] of keys.entries()) {
      const index = positions.get(key)
      if (index === undefined || index < 0) continue
      if (index <= previous) return true
      if (index !== i) {
        if (key.startsWith('#')) return true
        shifted = true
      }
      previous = index
    }
    const present = new Set(keys)
    // A changed neighbour can erase the other half of a swap. A lone
    // surviving tag can still prove displacement when a marker is missing.
    // An unrelated insertion with every marker intact needs no remapping.
    return [...positions.keys()].some(key => (shifted || key.startsWith('#')) && !present.has(key))
  }

  const localMove = moved(human)
  if (localMove || moved(external)) {
    // Place the other author's text on the reordered tree. If the edited
    // element disappeared, keep both drafts available for explicit review.
    const report = mergeCoeditHtml({ base, human: localMove ? external : human, ai: localMove ? human : external })
    if (report.status === 'merged') return { base: report.html, edits: [], conflicts: [] }
    return planDocumentSourceMerge(base, human, external, [{ from: 0, to: base.length, includeBoundaryInsertions: true }])
  }
  const fields = []
  for (const { kind, rawKind, span } of tokens) {
    if ((kind === 'text' || rawKind === 'rcdata') && base.slice(span.start, span.end).trim())
      fields.push({ from: span.start, to: span.end, includeBoundaryInsertions: true })
  }
  return planDocumentSourceMerge(base, human, external, fields)
}
