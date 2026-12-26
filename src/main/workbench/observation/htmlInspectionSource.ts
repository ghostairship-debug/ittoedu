import { HtmlSourceAnalysis } from '../../../shared/html/htmlSourceAnalysis'
import { htmlPickedOrigin, lineAt, resolveHtmlProbe } from '../../../shared/html/htmlSourceClues'
import { parseHtmlStartTag } from '../../../shared/html/htmlSourceScanner'
import { observedTextLocation } from '../../../shared/html/observedText'
import { isFunction, scripts, syntax } from '../../../shared/html/programRouteSyntax'
import { handlerSampleLength, type PreviewElementSource, type PreviewSourceSpan } from '../../../shared/workbench/toolPorts'
import type { HtmlPreviewAutomationContext } from '../htmlPreview/HtmlPreviewService'
import type { HtmlPageInspection } from './HtmlActionPageScript'

type Evidence = Pick<HtmlPageInspection['hits'][number], 'probe' | 'handlers'>
type Range = { from: number; to: number }

/** Match callbacks against functions, not string literals or comments. Browser
 * script text normalizes CRLF, but offsets always belong to the original draft. */
function callbackSources(source: string, samples: Set<string>) {
  const found = new Map<string, Range | undefined>()
  if (!samples.size) return found
  const ast = syntax(scripts(source, 'html', undefined, 'interactive').inputs.filter(s => !s.attribute))
  for (const node of ast.nodes) {
    if (!isFunction(node)) continue
    const offset = ast.script(node).offset
    const from = offset + node.start, to = offset + node.end
    const sample = source.slice(from, Math.min(to, from + handlerSampleLength * 2))
      .replace(/\r\n?/g, '\n').slice(0, handlerSampleLength)
    if (samples.has(sample)) found.set(sample, found.has(sample) ? undefined : { from, to })
  }
  return found
}

/** One inspection reads only the current entry. Its spans are read hints,
 * never edit handles. The frame supplies observations, never raw offsets. */
export function htmlInspectionSources(context: HtmlPreviewAutomationContext, hits: readonly Evidence[]): (PreviewElementSource | undefined)[] {
  const draft = context.inspectionSource?.()
  if (!draft || !hits.length) return hits.map(() => undefined)
  const { source, dirty } = draft
  const analysis = new HtmlSourceAnalysis(source)
  const callbacks = callbackSources(source, new Set(hits.flatMap(hit => hit.handlers?.map(h => h.code).filter(Boolean) ?? [])))
  function span(label: string, { from, to }: Range): PreviewSourceSpan {
    const text = source.slice(from, Math.min(to, from + 320)).replace(/[\uD800-\uDBFF]$/, '')
    return { label, from, to, line: lineAt(source, from), text, ...(text.length < to - from && { truncated: true }) }
  }
  return hits.map(({ probe, handlers }) => {
    if (!probe) return
    const node = resolveHtmlProbe(analysis, probe)
    const origin = htmlPickedOrigin(analysis, probe, node)
    const linked: PreviewSourceSpan[] = []
    for (const { type, code } of handlers ?? []) {
      const range = callbacks.get(code)
      if (range) linked.push(span(type + (code.length === handlerSampleLength ? ' 回调片段匹配' : ' 回调原文匹配'), range))
    }
    if (node?.address) {
      // Event attribute AST offsets are decoded. Use the scanner's original
      // attribute instead, including any HTML entities in the handler.
      const tag = parseHtmlStartTag(source, node.address.from)
      for (const { name, valueSpan } of tag?.attributes ?? []) {
        if (valueSpan && /^on[a-z]+$/.test(name))
          linked.push(span('源码属性 · ' + name, { from: valueSpan.start, to: valueSpan.end }))
      }
    }
    if (probe.observedText && probe.rawText !== undefined) {
      const location = observedTextLocation(source, probe.observedText, probe.rawText)
      if (location) linked.push(span('文字来源 · ' + location.key, location),
        span('文字写入', { from: location.writerFrom, to: location.writerTo }))
    }
    for (const clue of origin.linked) {
      if (linked.length >= 4) break
      linked.push(span(clue.label, clue.address))
    }
    const candidates = origin.clues.slice(origin.linked.length, origin.linked.length + 2)
      .map(clue => span(clue.label, clue.address))
    if (!node?.address && !linked.length && !candidates.length) return
    return { revision: context.lease.revision, dirty,
      ...(node?.address && { element: span(node.name, node.address) }),
      ...(linked.length && { linked: linked.slice(0, 4) }), ...(candidates.length && { candidates }) }
  })
}
