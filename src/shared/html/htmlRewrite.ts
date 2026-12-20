import { equalComponentValue } from '../componentValue'
import { mergedDocumentSource, planDocumentSourceMerge } from '../document/sourceMerge'
import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID, HTML_AUTHORING_CONSUMER_ID, patchHtmlAuthoringRecords } from './htmlAuthoringRecords'
import { createHtmlSourceLocator } from './htmlSourceLocator'
import { scanHtmlSource, type HtmlSpan } from './htmlSourceScanner'

type SourceEdit = 'replace-file' | { from: number; to: number }

// Compare only for merge decisions. The DOM consumer needs the exact new
// baseline, including indentation. NBSP and other authored spaces are content.
const collapsed = (value: string) => value.replace(/[ \t\r\n\f]+/g, ' ').replace(/^ | $/g, '')

function replacesField(edit: SourceEdit | undefined, before: string, next: string,
  old: { elementSpan: HtmlSpan; valueSpan: HtmlSpan | null }, current: HtmlSpan) {
  if (edit === 'replace-file') return true
  // A whole reply can differ by just one word. Only a local edit that
  // addresses the full field may carry unchanged surrounding lines as context.
  if (!edit || edit.from === 0 && edit.to === before.length || !old.valueSpan
    || edit.from > old.valueSpan.start || edit.to < old.valueSpan.end) return false
  const { start, end } = old.elementSpan
  return (edit.from >= start || before.slice(edit.from, start) === next.slice(edit.from, current.start))
    && (edit.to <= end || before.slice(end, edit.to) === next.slice(current.end, edit.to + next.length - before.length))
}

/** A source replacement edits the page. Preserve its separate, software-owned edits
 * in that same transaction, even when the incoming page contains no editor code. */
export function reconcileHtmlRewrite(before: string, next: string, edit?: SourceEdit) {
  const changes: { from: number; to: number; inserted: number }[] = []
  const untouched = { source: next, changes, notice: undefined }
  if (before === next || !before.includes(HTML_AUTHORING_DATA_ID)) return untouched
  const previous = analyzeHtmlAuthoringRecords(before)
  const prior = Object.entries(previous.authoringRecords)
  if (!prior.length && !Object.keys(previous.frameSources).length) return untouched

  const incoming = analyzeHtmlAuthoringRecords(next)
  const records = { ...incoming.authoringRecords, ...previous.authoringRecords }
  const from = createHtmlSourceLocator(before), to = createHtmlSourceLocator(next)
  const ids = new Map<string, number>()
  for (const tag of scanHtmlSource(before).tokens) if (tag.kind === 'start-tag') {
    const id = tag.attributes?.find(attr => attr.name === 'id')?.decodedValue
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1)
  }
  const unplaced: string[] = []
  const conflicts: string[] = []
  for (const [key, record] of prior) {
    const attrs = record.binding.path.at(-1)?.attributes
    // JS-generated nodes and embedded documents are rebound only by their own runtime.
    if (!attrs?.['data-cw-author-key'] && !attrs?.id) continue
    const old = from.locateRewritten(record, key, attrs.id)
    if (!old || old.value !== record.binding.baseline) continue
    const id = old.path.at(-1)?.attributes?.id
    const current = to.locateRewritten(record, key, id && ids.get(id) === 1 ? id : undefined)
    if (!current || !equalComponentValue(current.scope, old.scope)) {
      const { geometry, text, src } = record.overrides
      const field = geometry?.translateX !== undefined || geometry?.translateY !== undefined ? '位移'
        : geometry ? '布局' : text !== undefined ? '文字' : src !== undefined ? '换图' : '手改'
      unplaced.push((id ? '#' + id : key) + ' 的' + field)
      continue
    }
    // Without the explicit software anchor the runtime compares ordinary
    // region ids, semantic attributes and the field's class as well.
    const anchor = current.path.at(-1)?.attributes?.['data-cw-author-key']
    const path = !anchor ? current.path : current.path.map(({ tag, index }, i) => i < current.path.length - 1 ? { tag, index }
      : { tag, index, attributes: { 'data-cw-author-key': anchor } })
    const overrides = { ...record.overrides }
    const field = record.kind === 'image' ? 'src' : 'text'
    const local = overrides[field]
    if (local !== undefined && old.value !== current.value) {
      const explicit = replacesField(edit, before, next, old, current.elementSpan)
      const formatting = field === 'text' ? collapsed(old.value) === collapsed(current.value)
        : old.value.trim() === current.value.trim()
      if (local === current.value || local === old.value || explicit && !formatting) delete overrides[field]
      else if (!formatting) {
        // The original source, live canvas override and returned page are
        // distinct. A whole-page reply does not authorize dropping the override.
        const plan = field === 'text' && planDocumentSourceMerge(old.value, local, current.value)
        if (plan && !plan.conflicts.length) {
          const merged = mergedDocumentSource(plan)
          if (merged === current.value) delete overrides[field]
          else overrides[field] = merged
        } else conflicts.push(id ? '#' + id : key)
      }
    }
    records[key] = { ...record, binding: { ...record.binding, path, baseline: current.value }, overrides }
  }
  const notice = [
    unplaced.length && `原稿 ${unplaced.join('、')}在改稿中暂时无法定位。记录已保留。`,
    conflicts.length && `${conflicts.join('、')} 的内容同时有改动，已保留手改，新提案保留在源码中。`,
  ].filter(Boolean).join(' ') || undefined
  // A source edit can add a base translation or duplicate an anchor
  // without changing the recorded delta. Rebuild a derived style as needed.
  if (!incoming.offsetStyle && equalComponentValue(records, incoming.authoringRecords) && next.includes(HTML_AUTHORING_CONSUMER_ID)
    && equalComponentValue(previous.frameSources, incoming.frameSources)) return { ...untouched, notice }
  const source = patchHtmlAuthoringRecords(next, records, { sources: previous.frameSources }, changes)
  return { source, changes: source === next ? [] : changes, notice }
}
