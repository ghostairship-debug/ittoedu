import { equalComponentValue } from '../componentValue'
import { mergedDocumentSource, planDocumentSourceMerge } from '../document/sourceMerge'
import { analyzeHtmlAuthoringRecords, atTextRevision, HTML_AUTHORING_DATA_ID, HTML_AUTHORING_CONSUMER_ID, patchHtmlAuthoringRecords } from './htmlAuthoringRecords'
import { createHtmlSourceLocator, matchesLiteralText } from './htmlSourceLocator'
import { literalDestination } from './programTextBindings'
import { scripts, syntax } from './programRouteSyntax'
import type { ComponentAuthorRecord } from '../contracts/component-platform/runtime'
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

/** Project only an actual local change inside one complete literal field.
 * Never change the author's script here. Playback still requires both the
 * original DOM address and the new baseline to match the rendered value. */
function patchedLiteral(before: string, next: string, record: ComponentAuthorRecord) {
  const { baseline, textIndex, textSlot } = record.binding
  if (record.kind !== 'text' || record.overrides.text === undefined || textIndex || textSlot || !baseline
    || record.workbookReading || Object.keys(record.scope ?? {}).length) return
  const start = before.indexOf(baseline), end = start + baseline.length
  if (start < 0 || start !== before.lastIndexOf(baseline)) return
  const after = end + next.length - before.length
  if (after <= start || !next.startsWith(before.slice(0, start)) || !next.endsWith(before.slice(end))) return
  const value = next.slice(start, after)
  if (value === baseline || next.indexOf(value) !== start || next.lastIndexOf(value) !== start) return
  function matches(source: string, to: number, text: string) {
    const script = scripts(source).inputs.find(input => !input.attribute && input.offset <= start && to <= input.offset + input.code.length)
    if (!script) return false
    const ast = syntax([script])
    for (const part of ast.nodes) {
      const quote = part.type === 'Literal' && typeof part.value === 'string'
      if (!quote && part.type !== 'TemplateElement') continue
      const offset = script.offset + part.start + (quote ? 1 : 0)
      const limit = script.offset + part.end - (quote ? 1 : 0)
      if (offset > start || limit < to) continue
      const literal = quote ? part : ast.parent(part)
      if (!literal || ast.parent(literal)?.type === 'TaggedTemplateExpression') return false
      const content = source.slice(offset, limit)
      if (content !== (quote ? part.value : part.type === 'TemplateElement' && part.value.cooked)) return false
      const target = literalDestination(source, ast, literal)
      return target !== null && matchesLiteralText(content, start - offset, text, record, target)
    }
    return false
  }
  if (matches(before, end, baseline) && matches(next, after, value)) return value
}

function mergeOverrides(record: ComponentAuthorRecord, value: string, explicit: boolean, onConflict: () => void) {
  const { baseline } = record.binding
  const overrides = { ...record.overrides }
  const field = record.kind === 'image' ? 'src' : 'text'
  const local = overrides[field]
  if (local === undefined || baseline === value) return overrides
  const formatting = field === 'text' ? collapsed(baseline) === collapsed(value) : baseline.trim() === value.trim()
  if (local === value || local === baseline || explicit && !formatting) delete overrides[field]
  else if (!formatting) {
    // The original source, live canvas override and returned page are
    // distinct. A whole-page reply does not authorize dropping the override.
    const plan = field === 'text' && planDocumentSourceMerge(baseline, local, value)
    if (plan && !plan.conflicts.length) {
      const merged = mergedDocumentSource(plan)
      if (merged === value) delete overrides[field]
      else overrides[field] = merged
    } else onConflict()
  }
  return overrides
}

function fieldAddress(path: ComponentAuthorRecord['binding']['path']) {
  return path.map(({ tag, attributes }) => {
    const { 'data-cw-author-key': _, ...identity } = attributes ?? {}
    return { tag, identity }
  })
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
    const anchored = attrs?.['data-cw-author-key']
    // An id retained alongside a missing anchor is not a live binding.
    const old = anchored || attrs?.id ? from.locateRewritten(record, key, anchored ? undefined : attrs?.id) : undefined
    if (!old || old.value !== record.binding.baseline) {
      // A later source edit may restore the HTML id named in our notice.
      // Only reconnect the original field. In particular, the same text at
      // another address or in a different scene does not own the hand edit.
      if (!old && attrs?.id && anchored && !ids.has(attrs.id)) {
        const restored = to.locateRewritten(record, key, attrs.id)
        if (restored && restored.value === record.binding.baseline
          && equalComponentValue(restored.scope, record.scope ?? {})
          && equalComponentValue(fieldAddress(record.binding.path), fieldAddress(restored.path))) {
          records[key] = { ...record, binding: { ...record.binding, path: restored.path } }
          continue
        }
      }
      if (!edit || edit === 'replace-file' || edit.from === 0 && edit.to === before.length) continue
      const priorText = atTextRevision(record, record.binding.textRevision?.baseline)
      const value = patchedLiteral(previous.source, incoming.source, priorText)
      if (value === undefined) continue
      const { text } = mergeOverrides(priorText, value, false, () => conflicts.push(attrs?.id ? '#' + attrs.id : key))
      const textRevision = text === undefined ? { baseline: value } : { baseline: value, text }
      records[key] = { ...record, binding: { ...record.binding, textRevision } }
      continue
    }
    const id = old.path.at(-1)?.attributes?.id
    const current = to.locateRewritten(record, key, id && ids.get(id) === 1 ? id : undefined)
    if (!current || !equalComponentValue(current.scope, old.scope)) {
      const { geometry, text, src } = record.overrides
      const field = geometry?.translateX !== undefined || geometry?.translateY !== undefined ? '位移'
        : geometry ? '布局' : text !== undefined ? '文字' : src !== undefined ? '换图' : '手改'
      // Static dragging stores only the software anchor. Remember the verified
      // source address too while both identities are missing from the new page.
      if (!current && id && ids.get(id) === 1 && anchored) {
        records[key] = { ...record, binding: { ...record.binding, path: old.path } }
      }
      unplaced.push((id ? '#' + id : key) + ' 的' + field)
      continue
    }
    // Without the explicit software anchor the runtime compares ordinary
    // region ids, semantic attributes and the field's class as well.
    const anchor = current.path.at(-1)?.attributes?.['data-cw-author-key']
    const path = !anchor ? current.path : current.path.map(({ tag, index }, i) => i < current.path.length - 1 ? { tag, index }
      : { tag, index, attributes: { 'data-cw-author-key': anchor } })
    const explicit = replacesField(edit, before, next, old, current.elementSpan)
    const overrides = mergeOverrides(record, current.value, explicit, () => conflicts.push(id ? '#' + id : key))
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
