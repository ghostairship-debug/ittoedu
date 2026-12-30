import { inspectCollectionPages, applyCollectionPageEdit } from '../../shared/html/htmlCollectionPages'
import { inspectDOMPages, applyDOMPageEdit, type DOMPageChanges, type DOMPageInactive } from '../../shared/html/htmlDOMPages'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { nativeFrameSource } from '../../shared/html/nativeFrameSource'
import type { Syntax } from '../../shared/html/programRouteSyntax'
import { inspectProgramRoutes, applyProgramRouteEdit, applyProgramRouteEdits,
  type ProgramRoutes, type ProgramRouteEdit } from '../../shared/html/programRoutes'

type Page = {
  /** An edit handle for this revision only. */
  id: string
  /** The original record or element's own identity, if available. */
  key?: string
  title: string
  /** Transient location in the native document. Never persisted to the deck. */
  sourceRange?: {from:number;to:number}
  inactive?: DOMPageInactive
  fields?: ProgramRoutes['pages'][number]['fields']
  copyId?: string
  copyIssue?: string
  deleteIssue?: string
}

export interface SharedPageSource {
  kind: 'program' | 'menu' | 'tab' | 'slide' | 'reveal'
  pages: Page[]
  fixed: { key: string; label: string; target: string; pageId?: string }[]
  orderIssue?: string
  structureIssue?: string
  update(edit: ProgramRouteEdit, redirect?: Record<string,string>, elementsChanged?: DOMPageChanges): string | undefined
}

export function changeProgramPages(source: string, routes: ProgramRoutes, edit: ProgramRouteEdit, redirect: Record<string, string> = {},
  elementsChanged?: DOMPageChanges) {
  const apply = () => applyProgramRouteEdits(source, [edit], 'html', undefined, elementsChanged)
  if (edit.kind !== 'delete') return apply()
  const incoming = routes.fixed.filter(f => f.target === edit.id && f.pageId !== edit.id)
  if (!incoming.length) return apply()
  const destination = (key: string) => redirect[key] ?? edit.redirect
  if (incoming.some(f => !destination(f.key))) return
  const before = applyProgramRouteEdits(source, incoming.map(f =>
    ({ kind: 'fixed', key: f.key, target: destination(f.key)! })))
  if (!before) return
  // Redirecting a numeric link from 9 to 10 moves subsequent source offsets.
  // Resolve positional IDs in the redirected source before removing a row.
  const index = routes.pages.findIndex(page => page.id === edit.id)
  const updated = inspectProgramRoutes(before)
  if (!updated || updated.pages.length !== routes.pages.length || !updated.pages[index]) return
  return applyProgramRouteEdit(before, { kind: 'delete', id: updated.pages[index].id })
}

function pageKeys(html: string, pages: Page[]) {
  // DOM handles are start-tag offsets. Program array handles can also be
  // lexical locations. Neither survives a source edit above the page.
  const roots = new Map<string,string>()
  if (pages.some(page => /^@\d+$/.test(page.id))) {
    for (const token of scanHtmlSource(html).tokens) {
      if (token.kind !== 'start-tag') continue
      const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
      if (id) roots.set('@' + token.span.start, id)
    }
  }
  const keys = pages.map(({id}) => /^@\d+(?::\d+)?$/.test(id) ? roots.get(id) : id)
  const used = new Set<string>(), repeated = new Set<string>()
  for (const key of keys) if (key) {
    if (used.has(key)) repeated.add(key)
    used.add(key)
  }
  return pages.map((page, i) => {
    const key = keys[i]
    if (!key || repeated.has(key)) return page
    return { ...page, key }
  })
}

// Keep the tree out of the update closures held by mounted page cards.
function scriptedPages(html: string) {
  // The interactive parser skips large bundles. Reuse its syntax tree only
  // if no scripts were omitted, otherwise the navigation can be in a bundle.
  let syntaxTree: Syntax | undefined
  const routes = inspectProgramRoutes(html, 'html', undefined, undefined, (ast, complete) => {
    if (complete) syntaxTree = ast
  })
  const group = !routes?.previewFunction && /<script\b/i.test(html)
    ? inspectCollectionPages(html, undefined, undefined, syntaxTree) : undefined
  return { routes, group }
}

function read(source: string): SharedPageSource | undefined {
  const frame = nativeFrameSource(source)
  const html = frame?.html ?? source
  const wrap = (result: string | undefined) => result && frame ? frame.replace(result) : result
  const { routes, group } = scriptedPages(html)
  // A table can support source editing alone. A shared page must also be
  // reachable by the original program or the mounted DOM navigator.
  if (routes?.previewFunction) return {
    kind: 'program', pages: pageKeys(html, routes.pages), fixed: routes.fixed,
    orderIssue: routes.orderIssue, structureIssue: routes.structureIssue,
    update: (edit, redirect, changed) => wrap(changeProgramPages(html, routes, edit, redirect, changed)),
  }
  if (group && !group.requiresMount) return {
    ...group, pages: group.pages.map(page => ({...page, key: page.id})), fixed: group.fixed ?? [],
    update: (edit, redirect) => wrap(applyCollectionPageEdit(html, edit, undefined, undefined, redirect)),
  }
  const dom = inspectDOMPages(html)
  if (!dom || dom.kind === 'sections') return
  return {
    kind: dom.kind, pages: pageKeys(html, dom.pages), fixed: [],
    orderIssue: dom.orderIssue, update: (edit, _, changed) => wrap(applyDOMPageEdit(html, edit, undefined, dom.kind, changed)),
  }
}

// The rail, import and project checks frequently ask about every view of
// the same large HTML. Reuse a single immutable projection, including misses.
// Weak references let a closed project release its source and parse trees.
type Projection = { source: string; result?: SharedPageSource }
const recent: WeakRef<Projection>[] = []
export function sharedPageSource(source: string) {
  for (const ref of recent) {
    const hit = ref.deref()
    if (hit?.source === source) return hit.result
  }
  const result = read(source)
  recent.unshift(new WeakRef({ source, result }))
  if (recent.length > 4) recent.pop()
  return result
}
