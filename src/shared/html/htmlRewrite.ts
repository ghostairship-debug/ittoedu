import { equalComponentValue } from '../componentValue'
import { mergedDocumentSource, planDocumentSourceMerge } from '../document/sourceMerge'
import { analyzeHtmlAuthoringRecords, atTextRevision, HTML_AUTHORING_DATA_ID, patchHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from './htmlAuthoringRecords'
import { createHtmlSourceLocator } from './htmlSourceLocator'
import { boundTextOrigin, revisedTextOrigin } from './htmlTextOrigin'
import type { ComponentAuthorRecord } from './preview/contracts'
import { scanHtmlSource, type HtmlSpan } from './htmlSourceScanner'
import { mergeTextOverrides } from './mergeTextOverrides'

type SourceEdit = 'replace-file' | { from: number; to: number }

// Distinguish a formatting-only reply from a replacement of the visible text.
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

function mergeOverrides(record: ComponentAuthorRecord, value: string, explicit: boolean, label: string) {
  const { baseline } = record.binding
  const overrides = { ...record.overrides }
  const field = record.kind === 'image' ? 'src' : 'text'
  const local = overrides[field]
  if (local === undefined || baseline === value) return overrides
  const formatting = field === 'text' ? collapsed(baseline) === collapsed(value) : baseline.trim() === value.trim()
  if (local === value || local === baseline || explicit && !formatting) delete overrides[field]
  else if (!formatting) {
    const plan = field === 'text' && planDocumentSourceMerge(baseline, local, value)
    if (plan && !plan.conflicts.length) {
      const merged = mergedDocumentSource(plan)
      if (merged === value) delete overrides[field]
      else overrides[field] = merged
    } else unresolved(label)
  }
  return overrides
}

function fieldAddress(path: ComponentAuthorRecord['binding']['path']) {
  return path.map(({ tag, attributes }) => {
    const { 'data-cw-author-key': _, ...identity } = attributes ?? {}
    return { tag, identity }
  }).filter(({ tag, identity }) => !['div', 'span'].includes(tag) || Object.keys(identity).length)
}

function unresolved(key: string): never {
  throw new UnresolvedHtmlAuthoringEdit('旧稿修改“' + key + '”无法安全转接，请保留原稿与新提案并核对源码。')
}

function idCounts(source: string) {
  const ids = new Map<string, number>()
  for (const tag of scanHtmlSource(source).tokens) if (tag.kind === 'start-tag') {
    const id = tag.attributes?.find(attr => attr.name === 'id')?.decodedValue
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1)
  }
  return ids
}

/** A legacy hand edit has no persistent overlay in a rewritten page. Resolve
 * the field on both versions in one place, then commit the merged source.
 * If the proposal would hide the hand edit, leave both inputs intact. */
export function reconcileHtmlRewrite(before: string, next: string, edit?: SourceEdit, basis?: string) {
  const legacy = reconcileAuthoringRecords(before, next, edit)
  const local = mergeTextOverrides(before, legacy.source, basis)
  if (!local) return legacy
  return { source: local.source, changes: [...legacy.changes, ...local.changes], notice: local.notice }
}

function reconcileAuthoringRecords(before: string, next: string, edit?: SourceEdit) {
  const changes: { from: number; to: number; inserted: number }[] = []
  const untouched = { source: next, changes, notice: undefined }
  if (before === next || !before.includes(HTML_AUTHORING_DATA_ID)) return untouched
  const previous = analyzeHtmlAuthoringRecords(before)
  // Even an empty legacy record set can still carry an executable consumer.
  if (!previous.omitted.length) return untouched
  const prior = Object.entries(previous.authoringRecords)

  const incoming = analyzeHtmlAuthoringRecords(next)
  const records = { ...incoming.authoringRecords, ...previous.authoringRecords }
  const from = createHtmlSourceLocator(before), to = createHtmlSourceLocator(next)
  let previousIds: Map<string, number> | undefined, nextIds: Map<string, number> | undefined
  for (const [key, original] of prior) {
    const record = atTextRevision(original, original.binding.textRevision?.baseline)
    const { binding } = record
    if (binding.textRevision) unresolved(key)
    records[key] = record
    if (!Object.keys(record.overrides).length || previous.source === incoming.source) continue

    const attrs = binding.path.at(-1)?.attributes
    const anchored = attrs?.['data-cw-author-key']
    const old = anchored || attrs?.id ? from.locateRewritten(record, key, anchored ? undefined : attrs?.id) : undefined
    if (!old) {
      // One observed program literal can be edited in place. A value copied
      // from another scene or an unused template cannot identify the sink.
      if (record.kind !== 'text' || record.overrides.text === undefined || binding.textIndex || binding.textSlot ||
        record.workbookReading || Object.keys(record.scope ?? {}).length) unresolved(key)
      const field = boundTextOrigin(previous.source, record, binding.baseline)
      if (!field) unresolved(key)
      const change = revisedTextOrigin(previous.source, incoming.source, record)
      if (!change) {
        if (boundTextOrigin(incoming.source, record, binding.baseline)?.version !== field.version) unresolved(key)
        continue
      }
      const overrides = mergeOverrides(record, change.value, false, key)
      records[key] = { ...record, binding: { ...binding, baseline: change.value }, overrides }
      continue
    }
    const id = old.path.at(-1)?.attributes?.id
    const label = id ? '#' + id : key
    if (old.value !== binding.baseline || !equalComponentValue(old.scope, record.scope ?? {})) unresolved(label)
    // Only a unique id from the original element may replace a lost anchor.
    // Check the region and identity attributes too, ignoring plain wrappers.
    const uniqueId = id && (previousIds ??= idCounts(before)).get(id) === 1 ? id : undefined
    const current = to.locateRewritten(record, key, uniqueId)
    if (!current || !equalComponentValue(current.scope, old.scope) ||
      !current.path.at(-1)?.attributes?.['data-cw-author-key'] &&
      !equalComponentValue(fieldAddress(old.path), fieldAddress(current.path))) unresolved(label)
    // An id can be renamed. If the old id still points at a different node,
    // the two identities disagree and neither node can inherit the hand edit.
    if (uniqueId && current.path.at(-1)?.attributes?.id !== uniqueId &&
      (nextIds ??= idCounts(next)).has(uniqueId)) unresolved(label)
    const explicit = replacesField(edit, before, next, old, current.elementSpan)
    const overrides = mergeOverrides(record, current.value, explicit, label)
    records[key] = { ...record, binding: { ...binding, path: current.path, baseline: current.value }, overrides }
  }
  const source = patchHtmlAuthoringRecords(next, records, { sources: previous.frameSources }, changes)
  return { source, changes: source === next ? [] : changes, notice: undefined }
}
