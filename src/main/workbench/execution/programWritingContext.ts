import type { DocumentModel } from '../../../shared/workbench/document'
import type { ToolTarget } from '../../../shared/workbench/tools'
import { readHtmlAuthorField } from '../../../core/tools/ToolTargets'
import { htmlAuthorRead } from '../../../core/tools/htmlAuthorRead'
import { scanPageText } from '../../../shared/runtimeText/scanPageText'

/** The selection owner supplies the address and value. Nearby display strings
 * can inform a rewrite, but they cannot become alternate edit targets. */
export function programWritingContext(model: DocumentModel, target: ToolTarget, visible?: string) {
  if (!visible || model.kind !== 'text' || model.resources.glx || target.kind !== 'html-author-field' || target.field !== 'text') return
  const { record } = readHtmlAuthorField(model, target)
  const html = htmlAuthorRead(model.source).source
  const context: { 当前画面: string; 同段其他文案?: string[] } = { 当前画面: visible }
  const original = record.binding.baseline.trim()
  if (original && !target.source && !record.scope?.['document:path'] && html.includes(original)) {
    // Adjacent alternatives can inform wording. Only quote nearby display
    // literals, never include the program, or delegate branch matching.
    const entries = scanPageText([{ path: 'index.html', kind: 'html', text: html }]).entries
      .flatMap(e => e.occurrences.filter(o => o.context === 'js-string').map(o => ({ text: e.text, ...o })))
    const hits = entries.filter(e => e.text.includes(original))
    if (hits.length === 1) {
      const at = hits[0]!
      const alternatives = entries.filter(e => e !== at && Math.abs(e.start - at.start) <= 420
        && !/[;{}]/.test(html.slice(Math.min(e.end, at.end), Math.max(e.start, at.start))))
        .map(e => e.text.replace(/<[^>]+>/g, '').trim()).filter(Boolean).slice(0, 4)
      if (alternatives.length) context.同段其他文案 = alternatives
    }
  }
  return context
}
