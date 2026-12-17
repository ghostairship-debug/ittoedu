import type { EmbeddedOfficeField } from './embeddedOffice'
import type { OfficeContentInspection } from './officeFiles'
import { isWordSource, officeSourceLabel } from './officeFields'
import { wordTargetKey, type WordSourceItem } from './workspaceOfficeLinks'

// Paragraph indices join two projections of this inspection only. Future Word
// revisions are addressed by title, persistent paragraph id or field id.
export function wordSources(doc: Extract<OfficeContentInspection, { format: 'docx' }>,
  fields: readonly EmbeddedOfficeField[] = doc.workspaceFields ?? []) {
  const { paragraphs } = doc
  const items = new Map<string, WordSourceItem & { paragraph: number }>(), issues = new Map<string, string>()
  function add(target: WordSourceItem['target'], label: string, p: typeof paragraphs[number], duplicate = false) {
    const key = wordTargetKey(target)
    if (duplicate || items.has(key) || issues.has(key)) {
      items.delete(key)
      issues.set(key, target.kind === 'title' ? '有多个非空主标题，无法确定引用位置。'
        : target.kind === 'field' ? '同一 Excel 字段被复制到多处，无法确定原段落。' : '段落标识重复，无法确定原段落。')
    } else if (!p.text.trim()) issues.set(key, '来源段落为空。')
    else if (p.editable === false || /[\r\n\t]/.test(p.text)) issues.set(key, p.notice ?? '来源段落只能包含单行文字。')
    else items.set(key, { target, paragraph: p.index, label, value: p.text })
  }
  const byId = new Map(paragraphs.map(p => ['p' + p.index, p]))
  for (const p of paragraphs) {
    if (p.style?.heading === 'Title' && p.text.trim()) add({ kind: 'title' }, '文档主标题', p)
    if (p.paraId) add({ kind: 'paragraph', paraId: p.paraId }, `第 ${p.index + 1} 段`, p)
  }
  for (const field of fields) {
    if (field.source && isWordSource(field.source)) continue
    const p = byId.get(field.paragraphId)
    if (!p) continue
    const place = field.source ? officeSourceLabel(field.source) + ' 所在段' : '内嵌 Excel 字段所在段'
    add({ kind: 'field', id: field.id }, `第 ${p.index + 1} 段 · ${place}`, p, field.duplicateId)
  }
  function value(target: WordSourceItem['target']) {
    const key = wordTargetKey(target)
    const item = items.get(key)
    if (item) return item.value
    throw new Error(issues.get(key) ?? (target.kind === 'title' ? '找不到采用“标题”样式的非空主标题。'
      : target.kind === 'field' ? '找不到原 Excel 字段所在的段落。' : '找不到原段落标识，请重新选择来源。'))
  }
  return { items: [...items.values()], issue: issues.values().next().value, value }
}
