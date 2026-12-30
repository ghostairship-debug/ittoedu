import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { hasHtmlTextOverrides, isHtmlTextReader } from '../../../shared/html/liveTextReader'
import { isPlainRecordText, type ExtractHtmlResourcesInput, type ExtractHtmlResourcesResult } from '../../../core/htmlImport/extractHtmlResources'
import { analyzeHtmlResources } from './htmlResourceAnalysis'

// The importer does not inspect text nodes or JSON data blocks for URLs.
// Retain tags, attributes, styles, executable scripts, import maps and
// malformed markup. This projection is only used to capture dependencies.
function dependencySource(source: string) {
  const { tokens, diagnostics } = scanHtmlSource(source)
  if (diagnostics.length) return source
  const parts: string[] = []
  let from = 0
  for (const [i, token] of tokens.entries()) {
    const { start, end } = token.span
    if (token.rawKind === 'script') {
      const tag = tokens[i - 1]
      const type = tag.attributes?.find(attr => attr.name === 'type')
      if (type?.decodedValue?.trim().toLowerCase() !== 'application/json' ||
          source.slice(start, end).includes('<')) continue
      // The text table closes immediately before its standalone reader
      // (opening tag, raw text, closing tag). Ignore only this known pair.
      if (hasHtmlTextOverrides(source.slice(tag.span.start, start)) && tokens[i + 4] &&
          isHtmlTextReader(source, tokens[i + 1].span.end, tokens[i + 4].span.end)) {
        parts.push(source.slice(from, tag.span.start))
        from = tokens[i + 4].span.end
        continue
      }
    } else if (token.rawKind !== 'rcdata') {
      if (token.kind !== 'text') continue
      // A stray '<' followed by normalized text could form a new tag.
      if (source[start] === '<') return source
      const text = source.slice(start, end)
      if (!text.trim() || text.includes('&')) continue
    }
    // The scanner delimits title and textarea bodies. The importer copies
    // their text verbatim, so editing it cannot add a dependency.
    parts.push(source.slice(from, start), token.rawKind ? '{}' : 'x')
    from = end
  }
  if (!from) return source
  parts.push(source.slice(from))
  return parts.join('')
}

type References = Pick<ExtractHtmlResourcesResult, 'diagnostics' | 'remoteReferences' | 'localReferences'>
type Summary = { source: string; ranges: NonNullable<ExtractHtmlResourcesResult['textRanges']>; references: References }
const recent = new Map<string, Summary>()
const pending = new Map<string, { source: string; result: Promise<ExtractHtmlResourcesResult> }>()

// A script edit may require both a fresh preview and a save. Share only
// the pure first pass. Each caller still reads its own local dependencies,
// and may append its own diagnostics without changing the other result.
async function analyzeEntry(key: string, source: string, input: ExtractHtmlResourcesInput) {
  const active = pending.get(key)
  if (active?.source === source) return structuredClone(await active.result)
  const result = analyzeHtmlResources({ ...input, html: source, collectTextRanges: true })
  pending.set(key, { source, result })
  try { return await result }
  finally { if (pending.get(key)?.result === result) pending.delete(key) }
}

// Reuse the last analysis of each open file across display text edits. Every
// intervening character of JS and every literal or tag delimiter must match.
function sameInputs({ source, ranges }: Summary, next: string) {
  if (source === next) return true
  if (!ranges.length) return false
  let from = 0, at = 0
  for (const { start, end } of ranges) {
    if (!next.startsWith(source.slice(from, start), at)) return false
    const left = at + start - from
    const right = next.indexOf(source[end], left)
    if (right < 0 || right - left > 1024 || !isPlainRecordText(next.slice(left, right))) return false
    at = right
    from = end
  }
  return next.slice(at) === source.slice(from)
}

/** Save only needs the local paths, remote consumers and diagnostics, never
 * rewritten delivery HTML or decoded assets. Do not cache filesystem reads. */
export function htmlSaveAnalysis(key: string) {
  return async (input: ExtractHtmlResourcesInput): Promise<ExtractHtmlResourcesResult> => {
    if (input.siblingFiles?.size || input.closedDirectories?.size) return analyzeHtmlResources(input)
    const source = dependencySource(input.html)
    let summary = recent.get(key)
    if (!summary || !sameInputs(summary, source)) {
      const result = await analyzeEntry(key, source, input)
      const { diagnostics, remoteReferences, localReferences, textRanges } = result
      if (localReferences.length || diagnostics.some(d => d.code === 'missing-relative-directory')) return result
      summary = { source, ranges: textRanges ?? [], references: { diagnostics, remoteReferences, localReferences } }
    }
    recent.delete(key)
    recent.set(key, summary)
    // Bound retained source across independent tabs, including unsaved copies.
    let size = 0
    for (const entry of recent.values()) size += entry.source.length
    while (recent.size > 8 || size > 32 * 1024 * 1024) {
      const [oldest, entry] = recent.entries().next().value!
      size -= entry.source.length
      recent.delete(oldest)
    }
    return { ...structuredClone(summary.references), html: input.html, resources: [] }
  }
}
