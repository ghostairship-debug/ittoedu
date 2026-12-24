import { nativeFrameSource } from '../../shared/html/nativeFrameSource'
import { inspectCollectionPages, applyCollectionPageEdit } from '../../shared/html/htmlCollectionPages'
import { inspectDOMPages, applyDOMPageEdit } from '../../shared/html/htmlDOMPages'
import { inspectProgramRoutes, applyProgramRouteEdit, applyProgramRouteEdits, type ProgramRoutes, type ProgramRouteEdit } from '../../shared/html/programRoutes'
import type { HtmlPanel } from '../../shared/html/v2/htmlPanelNavigation'

export type OutlineEntry = HtmlPanel | {
  kind: 'program' | 'reveal' | 'sections'
  title: string
  disabled?: boolean
  active?: boolean
}
type Page = Pick<ProgramRoutes['pages'][number], 'id' | 'title' | 'copyId' | 'deleteIssue'> & { copyIssue?: string }
export type PageStructure = {
  pages: Page[]
  start?: number
  fixed?: ProgramRoutes['fixed']
  orderIssue?: string
  structureIssue?: string
  update(edit: ProgramRouteEdit, redirect?: Record<string, string>): string | undefined
}

// A scrolling document keeps its layout. Group only visible section headings
// that have a one-to-one, ordered match in the source. Keep subheadings as
// scroll targets, never as records that can be removed or duplicated.
export function sectionOutline(source: string, items: readonly OutlineEntry[], single: boolean) {
  if (!items.length || items.some(item => item.kind !== 'heading') || !/<section\b/i.test(source)) return
  const group = inspectDOMPages(source, undefined, 'sections')
  if (!group || group.pages.length < (single ? 1 : 2)) return
  const positions: number[] = []
  let next = 0
  for (const page of group.pages) {
    const index = items.findIndex((item, i) => i >= next && item.title === page.title)
    if (index < 0) return
    positions.push(index)
    next = index + 1
  }
  const rest = items.map((_, i) => i).filter(i => !positions.includes(i))
  return { positions: [...positions, ...rest], items: [
    ...group.pages.map(p => ({ kind: 'sections' as const, title: p.title })),
    ...rest.map(i => items[i]),
  ] }
}

export function changeProgramPages(source: string, routes: ProgramRoutes, edit: ProgramRouteEdit, redirect: Record<string, string> = {}) {
  const incoming = edit.kind === 'delete' ? routes.fixed.filter(f => f.target === edit.id && f.pageId !== edit.id) : []
  if (incoming.some(f => !redirect[f.key])) return
  const before = incoming.length ? applyProgramRouteEdits(source, incoming.map(f =>
    ({ kind: 'fixed', key: f.key, target: redirect[f.key] }))) : source
  if (!before) return
  // Redirecting a numeric link from 9 to 10 moves subsequent source offsets.
  // Resolve positional IDs in the redirected source before removing a row.
  if (incoming.length && edit.kind === 'delete') {
    const index = routes.pages.findIndex(page => page.id === edit.id)
    const updated = inspectProgramRoutes(before)
    if (!updated || updated.pages.length !== routes.pages.length || !updated.pages[index]) return
    return applyProgramRouteEdit(before, { ...edit, id: updated.pages[index].id })
  }
  return applyProgramRouteEdit(before, edit)
}

// An outline is an observation, never the document. A structural edit must
// find the same series in the current source, including the inner native
// document of a compiled HTML. Scroll anchors are not additional pages.
export function htmlPageStructure(source: string, items: readonly OutlineEntry[], program?: ProgramRoutes): PageStructure | undefined {
  const kind = items[0]?.kind
  if (!kind || kind === 'heading' || kind === 'segment') return
  const frame = nativeFrameSource(source)
  const html = frame?.html ?? source
  const wrap = (result: string | undefined) => result && frame ? frame.replace(result) : result
  const labels = items.filter(item => item.kind === kind).map(item => item.title)
  if (kind === 'program') {
    const routes = program ?? inspectProgramRoutes(html)
    if (!routes || routes.pages.length !== labels.length || routes.pages.some((p, i) => p.title !== labels[i])) return
    return { ...routes, update: (edit, redirect) => wrap(changeProgramPages(html, routes, edit, redirect)) }
  }
  if (kind === 'menu' || kind === 'tab') {
    const owner = 'owner' in items[0] ? items[0].owner : undefined
    const group = inspectCollectionPages(html, labels, owner)
    if (group?.kind === kind) return { ...group, update: (edit,redirect) => wrap(applyCollectionPageEdit(html, edit, labels, owner, redirect)) }
    return
  }
  const titles = kind === 'sections' ? undefined : labels
  const dom = inspectDOMPages(html, titles, kind)
  if (dom && dom.pages.length === labels.length && dom.kind === kind)
    return { ...dom, update: edit => wrap(applyDOMPageEdit(html, edit, titles, kind)) }
}

export const pageActionTitle = (item: OutlineEntry) =>
  (item.disabled ? '请先在试用中满足原网页条件，暂停后再定位 · ' :
    item.kind === 'slide' ? '仅切换编辑视图，试用时恢复原页 · ' :
    item.kind === 'menu' ? '点击原网页入口 · ' : item.kind === 'tab' ? '打开原页签 · ' :
    item.kind === 'program' || item.kind === 'reveal' ? '按原程序翻页 · ' :
    item.kind === 'sections' ? '切换至 · ' : '滚动至 · ') + item.title
