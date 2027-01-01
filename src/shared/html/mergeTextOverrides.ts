import { selectAll, selectOne } from 'css-select'
import { parseFragment } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as Dom } from 'parse5-htmlparser2-tree-adapter'
import { mergedDocumentSource, planDocumentSourceMerge } from '../document/sourceMerge'
import { parseHtmlSourceWithAdapter } from './htmlSourceParser'
import { hasHtmlTextOverrides, readHtmlTextOverrides, readHtmlTextRegion, writeHtmlTextOverrides, type HtmlTextOverride } from './liveEdit'
import { literalListMarkup, literalTextOwner } from './liveLiteral'

type Owner = { tag: string; text: string; selector?: string; shared?: boolean; context?: string }
type Row = ReturnType<typeof readHtmlTextOverrides>[number]

function listDocument(source: string) {
  const document = parseHtmlSourceWithAdapter(source, adapter)
  const lists = new Map<Dom['element'], { from: number; to: number }[]>()
  for (const [selector, { html, fields }] of literalListMarkup(source)) {
    let hosts: Dom['element'][]
    try { hosts = selectAll<Dom['node'], Dom['element']>(selector, document) } catch { continue }
    if (hosts.length !== 1) continue
    const host = hosts[0]
    const fragment = parseFragment(host, html, { treeAdapter: adapter, sourceCodeLocationInfo: true })
    host.children = fragment.children
    for (const child of host.children) child.parent = host
    lists.set(host, fields)
  }
  return { document, lists }
}

function labelText(node: Dom['node']): string {
  return node.type === 'text' ? node.data : 'children' in node ? node.children.map(labelText).join('') : ''
}

function instanceOwner({ document, lists }: ReturnType<typeof listDocument>, row: Row): Owner | null {
  const guard = row.guard
  const parts = row.selector.split(' > ')
  const at = guard && 'up' in guard ? parts.length - 1 - guard.up : -1
  const position = /:nth-child\(\d+\)/
  // Only the guarded row may move. Keep the path inside that row exact.
  const rowPart = parts[at]
  if (rowPart) parts[at] = rowPart.replace(position, '')
  const peers = selectAll<Dom['node'], Dom['element']>(parts.join(' > '), document)
  let match: Owner | null = null
  for (const el of peers) {
    const child = el.children.filter(adapter.isTextNode)[row.index]
    if (!guard || !('up' in guard)) {
      if (peers.length !== 1 || !child) return null
      const nth = parts.findLastIndex(part => position.test(part))
      let scope: Dom['element'] = el
      for (let i = parts.length - 1; nth >= 0 && i > nth; i--) {
        if (!scope.parent || !adapter.isElementNode(scope.parent)) return null
        scope = scope.parent
      }
      return { tag: el.name, text: child.data, ...(nth >= 0 && { context: labelText(scope) }) }
    }
    let owner = el
    for (let i = 0; i < guard.up; i++) {
      if (!owner.parent || !adapter.isElementNode(owner.parent)) return null
      owner = owner.parent
    }
    let label: Dom['element'] | undefined = owner
    for (const i of guard.path) label = label?.children.filter(adapter.isElementNode)[i]
    if (!label || labelText(label) !== guard.text) continue
    if (match || !child) return null
    const parent = owner.parent
    if (!parent || !adapter.isElementNode(parent)) return null
    const index = parent.children.filter(adapter.isElementNode).indexOf(owner) + 1
    if (rowPart) parts[at] = rowPart.replace(position, ':nth-child(' + index + ')')
    const location = adapter.getNodeSourceCodeLocation(child)
    const shared = !!location && lists.get(parent)?.every(field => field.to <= location.startOffset || field.from >= location.endOffset)
    match = { tag: el.name, text: child.data, selector: parts.join(' > '), shared }
  }
  return match
}

// A key or selector must still belong to the same text node. Neither source
// order, equal captions in other records nor text in the reader prove that.
function owners(source: string, rows: Row[]) {
  const result = new Map<string, Owner | null>()
  let document: Dom['document'] | undefined
  let instances: ReturnType<typeof listDocument> | undefined
  let rendered: ReturnType<typeof literalTextOwner> | undefined
  let hasProgram: boolean | undefined
  for (const row of rows) {
    if (row.detached) continue
    if (row.guard || row.selector.includes(':nth-child(')) {
      if (row.guard && !('up' in row.guard)) continue
      instances ??= listDocument(source)
      try { result.set(row.id, instanceOwner(instances, row)) }
      catch { result.set(row.id, null) }
      continue
    }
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
    if (row.detached || was?.selector && was.selector !== row.selector) { rows.push(row); continue }
    if (was?.text === row.before && now?.selector && was.tag === now.tag
      && (now.text === row.before || was.shared && now.shared)) {
      rows.push({ ...row, selector: now.selector, before: now.text })
      continue
    }
    if (was?.text === row.before && (now === null || now && was.tag !== now.tag
      || !row.guard && was.context !== undefined && now?.context !== was.context)) {
      detach(row)
      continue
    }
    if (!was || was.text !== row.before || !now || now.text === row.before) {
      rows.push(row)
      continue
    }
    if (now.text === row.after) continue
    // A non-overlapping string diff alone cannot identify a positional row.
    if (!row.guard && row.selector.includes(':nth-child(')) {
      detach(row)
      continue
    }
    const plan = planDocumentSourceMerge(row.before, row.after, now.text)
    if (plan.conflicts.length) {
      detach(row)
      continue
    }
    const after = mergedDocumentSource(plan)
    if (after !== now.text) rows.push({ ...row, selector: now.selector ?? row.selector, before: now.text, after })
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
