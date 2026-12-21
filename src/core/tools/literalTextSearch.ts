/** Keep the same source coordinates for reads and post-edit excerpts. */
export function sourceExcerpt(source: string, index: number, length = 0,
  lineStart = index ? source.lastIndexOf('\n', index - 1) + 1 : 0) {
  let excerptOffset = Math.max(lineStart, index - 100)
  let excerptEnd = Math.min(source.length, Math.max(index + length, excerptOffset + 240))
  if (/[\uDC00-\uDFFF]/u.test(source[excerptOffset] ?? '') && /[\uD800-\uDBFF]/u.test(source[excerptOffset - 1] ?? '')) excerptOffset--
  if (/[\uD800-\uDBFF]/u.test(source[excerptEnd - 1] ?? '') && /[\uDC00-\uDFFF]/u.test(source[excerptEnd] ?? '')) excerptEnd++
  return { excerptOffset, excerpt: source.slice(excerptOffset, excerptEnd) }
}

/** Literal UTF-16 text locations shared by disk and current project-file reads. */
export function literalTextMatches(source: string, query: string | string[], options: {
  offset?: number; limit?: number; line?: number; lineStart?: number; pending?: number[]
} = {}) {
  let offset = options.offset ?? 0, line = options.line ?? 1, lineStart = options.lineStart ?? 0
  if (options.line === undefined) for (let i = 0; i < offset; i++) if (source.charCodeAt(i) === 10) { line++; lineStart = i + 1 }
  const matches: Array<{ query?: string; line: number; column: number; offset: number; matchLength: number;
    offsetUnit: 'utf-16-code-unit'; excerptOffset: number; excerpt: string }> = []
  // Merge the next hits of independent literal searches. Advancing one term must
  // not skip another term inside the match, even at a page boundary.
  const terms = typeof query === 'string' ? [query] : query
  const pending = options.pending?.slice() ?? terms.map(term => term ? source.indexOf(term, offset) : -1)
  const earliest = () => pending.reduce((best, at, i) => at >= 0 && (best < 0 || at < pending[best]!) ? i : best, -1)
  let next = earliest()
  while (next >= 0 && matches.length < (options.limit ?? 50)) {
    const index = pending[next]!, term = terms[next]!, end = index + term.length
    for (let i = offset; i < index; i++) if (source.charCodeAt(i) === 10) { line++; lineStart = i + 1 }
    matches.push({ ...(Array.isArray(query) && { query: term }), line, column: index - lineStart + 1, offset: index, matchLength: term.length,
      offsetUnit: 'utf-16-code-unit', ...sourceExcerpt(source, index, term.length, lineStart) })
    pending[next] = source.indexOf(term, end)
    next = earliest()
    offset = next < 0 ? end : Math.min(end, pending[next]!)
    for (let i = index; i < offset; i++) if (source.charCodeAt(i) === 10) { line++; lineStart = i + 1 }
  }
  return { matches, offset, line, lineStart, truncated: next >= 0, pending: next >= 0 && terms.length > 1 ? pending : undefined }
}
