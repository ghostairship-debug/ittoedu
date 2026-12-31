import { selectAll, selectOne } from 'css-select'
import { adapter, type Htmlparser2TreeAdapterMap as Dom } from 'parse5-htmlparser2-tree-adapter'
import { mergedDocumentSource, planDocumentSourceMerge } from '../document/sourceMerge'
import { parseHtmlSourceWithAdapter } from './htmlSourceParser'
import { hasHtmlTextOverrides, readHtmlTextOverrides, readHtmlTextRegion, writeHtmlTextOverrides, type HtmlTextOverride } from './liveEdit'
import { literalTextOwner } from './liveLiteral'

type Owner = { tag: string; text: string }
type Row = ReturnType<typeof readHtmlTextOverrides>[number]

// A key or selector must still belong to the same text node. Neither source
// order, equal captions in other records nor text in the reader prove that.
function owners(source: string, rows: Row[]) {
  const result = new Map<string, Owner | null>()
  let document: Dom['document'] | undefined
  let rendered: ReturnType<typeof literalTextOwner> | undefined
  let hasProgram: boolean | undefined
  for (const row of rows) {
    if (row.detached || row.guard || row.selector.includes(':nth-child(')) continue
    document ??= parseHtmlSourceWithAdapter(source, adapter)
    let elements: Dom['element'][]
    try { elements = selectAll<Dom['node'], Dom['element']>(row.selector, document) }
    catch { result.set(row.id, null); continue }
    if (elements.length > 1) { result.set(row.id, null); continue }
    const el = elements[0]
    if (el) {
      const child = el.children.filter(item => item.type === 'text')[row.index]
      if (child?.type === 'text') result.set(row.id, { tag: el.name, text: child.data })
      continue
    }
    hasProgram ??= !!selectOne<Dom['node'], Dom['element']>('script:not(#gl-live-reader):not(#gl-live-text)', document)
    if (!hasProgram) { result.set(row.id, null); continue }
    if (row.index !== 0) continue
    const found = (rendered ??= literalTextOwner(source))(row.selector)
    if (found !== undefined) result.set(row.id, found)
  }
  return result
}

/** Reconcile only host-owned instance text, after the normal author-source
 * merge. Leave the source version, history and publication to its caller. */
export function mergeTextOverrides(before: string, next: string, basis?: string) {
  if (before === next || !hasHtmlTextOverrides(before)) return
  const previous = readHtmlTextOverrides(before)
  if (!previous.length) return
  // Only the live human draft is authoritative for these records. A raw
  // rewrite can also have replaced words inside the JSON, including keys.
  const rows: HtmlTextOverride[] = []
  const old = owners(before, previous), current = owners(next, previous)
  let detached = 0, known: Map<string, string> | undefined
  function detach(row: Row) {
    // A rewrite may detach a known record with a notice. Do not silently
    // remove an intervening display edit from the visible manuscript.
    if (basis !== undefined && basis !== before) {
      known ??= new Map(readHtmlTextOverrides(basis).map(item => [item.id, item.after]))
      if (known.get(row.id) !== row.after) throw new Error('新源码与当前稿的局部手改冲突，未覆盖。请先读取当前原件再调整。')
    }
    rows.push({ ...row, detached: true })
    detached++
  }
  for (const row of previous) {
    const was = old.get(row.id), now = current.get(row.id)
    if (row.detached) { rows.push(row); continue }
    if (was?.text === row.before && (now === null || now && was.tag !== now.tag)) {
      detach(row)
      continue
    }
    if (!was || was.text !== row.before || !now || now.text === row.before) {
      rows.push(row)
      continue
    }
    if (now.text === row.after) continue
    const plan = planDocumentSourceMerge(row.before, row.after, now.text)
    if (plan.conflicts.length) {
      detach(row)
      continue
    }
    const after = mergedDocumentSource(plan)
    if (after !== now.text) rows.push({ ...row, before: now.text, after })
  }

  const source = writeHtmlTextOverrides(next, rows)
  if (source === next) return
  const prior = readHtmlTextRegion(next)
  const from = prior?.start ?? readHtmlTextRegion(source)!.start
  const to = prior?.end ?? from
  const changes = [{ from, to, inserted: to - from + source.length - next.length }]
  const notice = detached ? '有 ' + detached + ' 处手改与新源码冲突或目标已失效。已保留记录，未套用到其他位置。'
    : rows.length ? '已保留当前稿的局部手改。' : undefined
  return { source, changes, notice }
}
