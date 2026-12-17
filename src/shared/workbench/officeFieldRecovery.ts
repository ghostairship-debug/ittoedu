import { z } from 'zod'
import type { OfficeField, OfficeFieldInspection, OfficeFieldParagraph } from './officeFields'

export const officeFieldRecoveryChoiceSchema = z.object({
  id: z.string().min(1),
  paragraphId: z.string().min(1),
  start: z.number().int().nonnegative(),
  text: z.string().min(1),
})
export type OfficeFieldRecoveryChoice = z.infer<typeof officeFieldRecoveryChoiceSchema>
export interface OfficeFieldRecoveryCandidate extends OfficeFieldRecoveryChoice {
  label: string
  reason: string
  conflict: boolean
}
export interface OfficeFieldRecoveryItem {
  field: OfficeField
  label: string
  paragraph: string
  candidates: OfficeFieldRecoveryCandidate[]
  issue?: string
}
export interface OfficeFieldRecovery {
  retained: number
  missing: OfficeFieldRecoveryItem[]
}

/** A slide number, shape id or matching amount alone cannot recover a link.
 * Require a named text shape and matching non-field text, or the complete
 * unchanged paragraph at its original location. All matches need approval. */
export function compareOfficeFields(baseline: OfficeFieldInspection, current: OfficeFieldInspection): OfficeFieldRecovery {
  if (baseline.format !== 'pptx' || current.format !== 'pptx') throw new Error('请选用带有关联的 PowerPoint 版本。')
  const original = new Map(baseline.paragraphs.map(p => [p.id, p]))
  const existing = new Set(current.fields.map(f => f.id))
  const occupied = new Map<string, OfficeField[]>()
  for (const field of current.fields) {
    const list = occupied.get(field.paragraphId) ?? []
    list.push(field)
    occupied.set(field.paragraphId, list)
  }
  const missing: OfficeFieldRecoveryItem[] = []
  for (const field of baseline.fields) {
    if (existing.has(field.id)) continue
    const before = original.get(field.paragraphId)
    const item: OfficeFieldRecoveryItem = { field, label: before?.label ?? '原段落', paragraph: before?.text ?? '', candidates: [] }
    missing.push(item)
    if (field.duplicateId) { item.issue = '原稿中同一字段出现多次，请手动重新关联。'; continue }
    if (!before || !field.value) { item.issue = '原稿没有可定位的文字。'; continue }
    for (const after of current.paragraphs) {
      const match = locateText(before, field, after)
      if (!match) continue
      const overlaps = occupied.get(after.id)?.some(f =>
        f.start < match.start + match.text.length && match.start < f.start + f.value.length)
      if (!overlaps) item.candidates.push(match)
    }
    if (!item.candidates.length) item.issue = '没有找到可确认的空闲位置，请在当前稿中重新选择文字。'
    else if (item.candidates.length > 1) item.issue = '找到多个可能的位置，请核对后选择一处。'
  }
  return { retained: baseline.fields.length - missing.length, missing }
}

function locateText(before: OfficeFieldParagraph, field: OfficeField, after: OfficeFieldParagraph): OfficeFieldRecoveryCandidate | undefined {
  if (after.paragraph !== before.paragraph) return
  const named = !!before.shapeName && before.shapeName === after.shapeName
  const same = !before.shapeName && !after.shapeName && before.id === after.id && before.text === after.text
  if (!named && !same) return
  const prefix = before.text.slice(0, field.start), suffix = before.text.slice(field.start + field.value.length)
  if (!after.text.startsWith(prefix) || !after.text.endsWith(suffix)) return
  const text = after.text.slice(prefix.length, after.text.length - suffix.length)
  if (!text.trim() || /[\r\n\t]/.test(text)) return
  const reason = !named ? '原文字框位置和整段文字一致'
    : before.text === after.text ? '文字框同名，整段文字一致'
    : prefix || suffix ? '文字框同名，字段前后文字一致' : '文字框同名，原关联占整段'
  return { id: field.id, paragraphId: after.id, start: prefix.length, text, conflict: text !== field.lastValue,
    label: after.label + (after.shapeId ? ' · #' + after.shapeId : ''), reason }
}
