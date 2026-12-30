import { documentSourceEdits, planDocumentSourceMerge, type DocumentSourceMerge } from '../../document/sourceMerge'
import { indexHtmlElements, scanHtmlSource, type HtmlSourceToken } from '../htmlSourceScanner'
import { stylesheetValues, styleValues } from '../programScriptMerge'
import { businessAttribute, mergeCoeditHtml, svgGroupLabels } from './coeditThreeWayMerge'

// Each presentation attribute supplies one paint. Inline styles and style
// sheets can supply several independent values on the same element.
const paints = new Set(['fill', 'stroke', 'color', 'stop-color', 'flood-color', 'lighting-color'])

function markers(source: string, tokens: readonly HtmlSourceToken[]) {
  const keys: string[] = []
  const labels: string[] = []
  const business = new Map<string, number>()
  for (const token of tokens) {
    if (token.kind === 'text' || token.rawKind === 'rcdata') {
      const value = source.slice(token.span.start, token.span.end)
      if (value.trim()) labels.push(value)
    }
    if (token.kind !== 'start-tag') continue
    const attrs = token.attributes ?? []
    const id = attrs.find(a => a.name === 'id')?.decodedValue
    for (const { name, decodedValue: value } of attrs) {
      if (!value || !(businessAttribute({ name, value }) ||
        token.name === 'g' && svgGroupLabels.some(label => label === name) && value.trim())) continue
      const key = name + ':' + value
      business.set(key, business.has(key) ? -1 : keys.length)
    }
    keys.push(id ? '#' + id : source.slice(token.span.start, token.span.end))
  }
  return { keys, labels, business }
}

// An inserted label can share the old tag's prefix (including fill="red").
// Require the same complete element under the same ancestors. A replacement
// in a different group may reuse even the entire opening tag.
function attributeMerge(base: string, tokens: readonly HtmlSourceToken[], edited: string, reordered: string): DocumentSourceMerge | undefined {
  function locate(source: string, items?: readonly HtmlSourceToken[]) {
    const { elements } = indexHtmlElements(source, items)
    const positions = new Map<string, number>()
    for (const [i, { startTag }] of elements.entries()) {
      const tag = source.slice(startTag.start, startTag.end)
      positions.set(tag, positions.has(tag) ? -1 : i)
    }
    return (tag: string) => {
      const index = positions.get(tag)
      if (index === undefined || index < 0) return
      const { full, parent } = elements[index]
      const owners = []
      for (let i = parent; i !== null; i = elements[i].parent) {
        const owner = elements[i]
        const tag = source.slice(owner.startTag.start, owner.startTag.end)
        // The same opening tag on sibling groups does not identify the
        // original parent, even when the label itself still occurs once.
        if (!owner.id && positions.get(tag) === -1 && elements.some(other => other !== owner &&
          other.parent === owner.parent && source.slice(other.startTag.start, other.startTag.end) === tag)) return
        owners.push(owner.id ? '#' + owner.id : tag)
      }
      return { start: full.start, element: source.slice(full.start, full.end), owners: JSON.stringify(owners) }
    }
  }
  const original = locate(base, tokens)
  const target = locate(reordered)
  const edits = []
  let i = 0
  for (const edit of documentSourceEdits(base, edited)) {
    while (tokens[i] && tokens[i].span.end <= edit.from) i++
    const token = tokens[i]
    if (!token?.attributes?.some(a => a.name !== 'id' && a.valueSpan &&
      a.valueSpan.start <= edit.from && edit.to <= a.valueSpan.end)) return
    const tag = base.slice(token.span.start, token.span.end)
    const before = original(tag), after = target(tag)
    if (!before || !after || before.element !== after.element || before.owners !== after.owners) return
    const offset = after.start - before.start
    edits.push({ from: edit.from + offset, to: edit.to + offset, text: edit.text })
  }
  return { base: reordered, edits, conflicts: [] }
}

export function planSvgMerge(base: string, human: string, external: string): DocumentSourceMerge {
  const { tokens } = scanHtmlSource(base)
  // Repeated labels can stay at the same offsets while the elements swap.
  // Use unique tags as order markers when the SVG has no explicit IDs.
  const positions = new Map<string, number>()
  const original = markers(base, tokens)
  original.keys.forEach((key, i) => positions.set(key, positions.has(key) ? -1 : i))
  function moved(source: string) {
    const { keys, labels, business } = markers(source, scanHtmlSource(source).tokens)
    // Check every unique key: data-item may stay with the display position
    // while data-key moves with the label. Repeated keys prove neither.
    for (const [key, i] of original.business) {
      // A renamed group alone doesn't show that anything moved.
      if (svgGroupLabels.some(label => key.startsWith(label + ':')) && !business.has(key)) continue
      if (i >= 0 && business.get(key) !== i) return true
    }
    // A caption can move while another is replaced, even at equal length.
    // A repeated caption that merely stayed in place is not a move.
    const arrived = new Set(labels.length === original.labels.length
      ? labels.filter((label, i) => label !== original.labels[i]) : labels)
    if (original.labels.some((label, i) => label !== labels[i] && arrived.has(label))) return true
    let previous = -1, shifted = false
    for (const [i, key] of keys.entries()) {
      const index = positions.get(key)
      if (index === undefined || index < 0) continue
      if (index <= previous) return true
      if (index !== i) {
        if (key.startsWith('#') || keys.length === original.keys.length) return true
        shifted = true
      }
      previous = index
    }
    const present = new Set(keys)
    return [...positions.keys()].some(key => (shifted || key.startsWith('#')) && !present.has(key))
  }

  const localMove = moved(human)
  if (localMove || moved(external)) {
    // Place the other author's text on the reordered tree. If the edited
    // element disappeared, keep both drafts available for explicit review.
    const edited = localMove ? external : human, reordered = localMove ? human : external
    const report = mergeCoeditHtml({ base, human: edited, ai: reordered })
    if (report.status === 'merged') return { base: report.html, edits: [], conflicts: [] }
    if (report.status === 'unplaced') {
      const attributes = attributeMerge(base, tokens, edited, reordered)
      if (attributes) return attributes
    }
    return planDocumentSourceMerge(base, human, external, [{ from: 0, to: base.length, includeBoundaryInsertions: true }])
  }
  const fields = []
  for (const { kind, rawKind, span, attributes } of tokens) {
    if ((kind === 'text' || rawKind === 'rcdata') && base.slice(span.start, span.end).trim())
      fields.push({ from: span.start, to: span.end, includeBoundaryInsertions: true })
    if (rawKind === 'style')
      for (const range of stylesheetValues(base.slice(span.start, span.end), span.start)) fields.push(range)
    for (const { name, valueSpan } of attributes ?? []) {
      if (!valueSpan) continue
      const { start, end } = valueSpan
      if (paints.has(name)) fields.push({ from: start, to: end })
      else if (name === 'style') for (const range of styleValues(base.slice(start, end), start)) fields.push(range)
    }
  }
  return planDocumentSourceMerge(base, human, external, fields)
}
