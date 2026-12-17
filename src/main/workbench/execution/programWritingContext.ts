import type { DocumentModel } from '../../../shared/workbench/document'
import type { ToolTarget } from '../../../shared/workbench/tools'
import { readTrialAuthorField } from '../../../core/course/trialAuthorField'
import { readCourseAuthorField } from '../../../core/tools/ToolTargets'
import { scanPageText } from '../../../shared/runtimeText/scanPageText'

function integerRuns(values: number[]) {
  const runs: [number, number][] = []
  for (const n of values) {
    const last = runs.at(-1)
    if (last && last[1] === n - 1) last[1] = n
    else runs.push([n, n])
  }
  return runs.map(([a, b]) => a === b ? String(a) : a + '–' + b).join('、')
}

/** Context is explanatory, never a locator. Use the same unsaved project as
 * the granted field. Keep the reader's observation separate from author data. */
export function programWritingContext(model: DocumentModel, target: ToolTarget, visible?: string) {
  if (target.kind !== 'course-instance' || target.authorField?.kind !== 'text' || target.surfaceId !== target.instanceId) return
  const { instance } = readCourseAuthorField(model, target)
  const html = (instance.data as { html?: unknown } | null)?.html
  if (typeof html !== 'string') return
  const field = target.authorField
  const selected = readTrialAuthorField(html, field)
  if (selected) {
    const { trial, feedback } = selected
    return { 输入: trial.label, 原表实报: trial.original, 作者开场: trial.value,
      门槛: trial.threshold && { 名称: trial.threshold.label, 原表值: trial.threshold.value },
      所选判定: feedback?.result,
      条件: trial.feedback?.map(row => ({ 输入范围: integerRuns(row.values), 判定: row.result,
        ...(row !== feedback && { 保留说明: row.text }) })) }
  }
  if (!visible) return
  const context: { 当前画面: string; 同段其他文案?: string[] } = { 当前画面: visible }
  const original = field.binding?.baseline.trim()
  if (original && !field.sourceRegion && !field.scope?.['document:path'] && html.includes(original)) {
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
