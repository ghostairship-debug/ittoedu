import { scanHtmlSource } from '../htmlSourceScanner'
import { mergedDocumentSource, planDocumentSourceMerge } from '../../document/sourceMerge'
import { planProgramScriptMerge } from '../programScriptMerge'
import { mergeCoeditHtml } from './coeditThreeWayMerge'

/** Show the first difference, even in minified sources with long identical prefixes. */
export function glxConflictExcerpt(human: string, proposal: string) {
  let at = 0
  while (at < human.length && human[at] === proposal[at]) at++
  const start = Math.max(0, at - 240), end = start + 4000
  return { before: human.slice(start, end), after: proposal.slice(start, end),
    truncated: start > 0 || Math.max(human.length, proposal.length) > end }
}

/** Both the automatic checkout and the per-field review use the same conflict ranges. */
export function planGlxSourceMerge(path: string, base: string, human: string, external: string) {
  const html = /\.html?$/i.test(path)
  if (html || /\.[cm]?js$/i.test(path)) return planProgramScriptMerge(base, human, external, html ? 'html' : 'module')
  const fields = []
  if (/\.json$/i.test(path)) {
    // Keep quoted strings (including escapes) and individual scalars intact without reserializing the source.
    for (const match of base.matchAll(/"(?:\\.|[^"\\])*"|[^"{}[\],:\s]+/g))
      fields.push({ from: match.index, to: match.index + match[0].length })
  } else if (/\.svg$/i.test(path)) {
    for (const { kind, rawKind, span } of scanHtmlSource(base).tokens) {
      if ((kind === 'text' || rawKind === 'rcdata') && base.slice(span.start, span.end).trim())
        fields.push({ from: span.start, to: span.end, includeBoundaryInsertions: true })
    }
  }
  return planDocumentSourceMerge(base, human, external, fields)
}

export function mergeGlxSource(path: string, base: string, human: string, external: string) {
  const html = /\.html?$/i.test(path)
  if (html) {
    const report = mergeCoeditHtml({ base, human, ai: external })
    if (report.status === 'merged') return report.html
    if (report.status === 'conflict' || report.unplaced.some(item => item.reason === 'missing')) return
    // Offset merges cannot transfer a class/text edit onto a reordered
    // sibling. Only fall back while the external tag sequence is intact.
    const fields = (source: string) => {
      const markup: string[] = [], text: string[] = []
      for (const token of scanHtmlSource(source).tokens) {
        const raw = source.slice(token.span.start, token.span.end)
        if (token.kind === 'start-tag' || token.kind === 'end-tag') markup.push(raw)
        if (token.kind === 'text') text[markup.length] = (text[markup.length] ?? '') + raw
      }
      return { markup, text }
    }
    const before = fields(base), after = fields(external), local = fields(human)
    if (before.markup.length !== after.markup.length || before.markup.some((tag, i) => tag !== after.markup[i])) return
    // Different character spans can still be edits to the same displayed field.
    for (let i = 0; i <= before.markup.length; i++) {
      if (before.text[i] !== after.text[i] && (local.markup.length !== before.markup.length ||
        local.text[i] !== before.text[i] && local.text[i] !== after.text[i])) return
    }
  }
  // Ordinary source edits (including scripts) need no element mapping.
  const plan = planGlxSourceMerge(path, base, human, external)
  if (!plan.conflicts.length) return mergedDocumentSource(plan)
}
