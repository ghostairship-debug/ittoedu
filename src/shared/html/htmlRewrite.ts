import { equalComponentValue } from '../componentValue'
import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID, HTML_AUTHORING_CONSUMER_ID, patchHtmlAuthoringRecords } from './htmlAuthoringRecords'
import { createHtmlSourceLocator } from './htmlSourceLocator'
import { scanHtmlSource } from './htmlSourceScanner'

/** A source replacement edits the page. Preserve its separate, software-owned edits
 * in that same transaction, even when the incoming page contains no editor code. */
export function reconcileHtmlRewrite(before: string, next: string) {
  const changes: { from: number; to: number; inserted: number }[] = []
  const untouched = { source: next, changes, notice: undefined }
  if (before === next || !before.includes(HTML_AUTHORING_DATA_ID)) return untouched
  const previous = analyzeHtmlAuthoringRecords(before)
  const prior = Object.entries(previous.authoringRecords)
  if (!prior.length) return untouched

  const incoming = analyzeHtmlAuthoringRecords(next)
  const records = { ...incoming.authoringRecords, ...previous.authoringRecords }
  const from = createHtmlSourceLocator(before), to = createHtmlSourceLocator(next)
  const ids = new Map<string, number>()
  for (const tag of scanHtmlSource(before).tokens) if (tag.kind === 'start-tag') {
    const id = tag.attributes?.find(attr => attr.name === 'id')?.decodedValue
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1)
  }
  let unplaced = 0
  for (const [key, record] of prior) {
    const attrs = record.binding.path.at(-1)?.attributes
    // JS-generated nodes and embedded documents are rebound only by their own runtime.
    if (!attrs?.['data-cw-author-key'] && !attrs?.id) continue
    const old = from.locateRewritten(record, key, attrs.id)
    if (!old || old.value !== record.binding.baseline) continue
    const id = old.path.at(-1)?.attributes?.id
    const current = to.locateRewritten(record, key, id && ids.get(id) === 1 ? id : undefined)
    if (!current || !equalComponentValue(current.scope, old.scope)) {
      unplaced++
      continue
    }
    // Without the explicit software anchor the runtime compares ordinary
    // region ids, semantic attributes and the field's class as well.
    const anchor = current.path.at(-1)?.attributes?.['data-cw-author-key']
    const path = !anchor ? current.path : current.path.map(({ tag, index }, i) => i < current.path.length - 1 ? { tag, index }
      : { tag, index, attributes: { 'data-cw-author-key': anchor } })
    const overrides = { ...record.overrides }
    // An explicitly changed source field wins only for its own content.
    if (old.value !== current.value) {
      if (record.kind === 'image') delete overrides.src
      else delete overrides.text
    }
    records[key] = { ...record, binding: { ...record.binding, path, baseline: current.value }, overrides }
  }
  const notice = unplaced ? `有 ${unplaced} 处手改暂时无法定位。记录已保留，请核对改稿中的原对象。` : undefined
  if (equalComponentValue(records, incoming.authoringRecords) && next.includes(HTML_AUTHORING_CONSUMER_ID)
    && equalComponentValue(previous.frameSources, incoming.frameSources)) return { ...untouched, notice }
  return { source: patchHtmlAuthoringRecords(next, records, { sources: previous.frameSources }, changes), changes, notice }
}
