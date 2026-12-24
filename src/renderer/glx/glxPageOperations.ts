import { entryPage, type ProjectData } from '../../core/v2/guolingProject'
import { glxSharedPageSource } from './glxSharedPageSource'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { GlxSourceChange } from '../../shared/workbench/glxDesktop'
import { sourcePageAction } from '../../shared/html/glxPageTargets'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { writeGlxGesture, type GlxGesture, type GlxAction } from '../../shared/html/v2/glxGesture'
import { gestureScripts } from '../../shared/html/v2/glxGestureSource'
import { gestureCaption } from './glxGestureDraft'
import { copyPath } from './glxCopyPath'

export type Page = ProjectData['deck']['pages'][number]
export type Operations = ProjectEditInput['operations']
export type RailChange = { path: string; before: string; after: string }
export type RailEdit = (operations: Operations, changes?: GlxSourceChange[]) => Promise<void>

// The pointer indicates a gap in the original order. A stable surviving anchor
// works even if the moved pages straddle it, unlike a fixed numerical offset.
export function movePages(pages: Page[], ids: string[], gap: number, chapterPath?: string[]): Operations {
  const chosen = new Set(ids)
  const order = pages.map(p => p.id)
  const anchor = order.slice(gap).find(id => !chosen.has(id))
  const operations: Operations = []
  for (const { id: pageId } of pages) {
    if (!chosen.has(pageId)) continue
    order.splice(order.indexOf(pageId), 1)
    const index = anchor ? order.indexOf(anchor) : order.length
    order.splice(index, 0, pageId)
    operations.push({ op: 'page.move', pageId, index, ...(chapterPath && { chapterPath }) })
  }
  return !chapterPath && order.every((id, i) => pages[i].id === id) ? [] : operations
}

export function duplicatePages(project: ProjectData, ids: string[], title?: string) {
  const files = { ...project.files }
  const operations: Operations = []
  const copies: string[] = []
  for (const page of project.deck.pages) {
    if (!ids.includes(page.id)) continue
    const newPageId = crypto.randomUUID()
    const path = page.view ? page.path : copyPath({ ...project, files }, page.path)
    if (!page.view) files[path] = ''
    copies.push(newPageId)
    operations.push({ op: 'page.duplicate', pageId: page.id, newPageId, path },
      { op: 'page.update', pageId: newPageId, patch: { title: title ?? page.title + ' 副本' } })
  }
  return { operations, copies }
}

type Incoming = {
  label: string
  target: string
  view?: { key: string; group: string }
  next?: string
  outlet?: { pageId: string; blockId?: string; id: string }
  click?: { blockId: string } & Pick<NonNullable<ProjectData['canvas']['blocks'][number]['onClick']>, 'emphasis' | 'trigger' | 'dropBlockId'>
  gesture?: { path: string; rule: GlxGesture; action: GlxAction }
  disabled?: boolean
  source?: { path: string; node: HtmlSourceNode; patch(pageId: string): Record<string, string | null> }
}

export type Redirect = string | { pageId: string; cameraId: string }

export function pageRestrictions(project: ProjectData, ids: readonly string[]) {
  const selected = new Set(ids)
  const remaining = new Set(project.deck.pages.flatMap(p => p.view && !selected.has(p.id) ? [p.view.group] : []))
  let copy: string | undefined, remove: string | undefined
  for (const p of project.deck.pages) {
    if (!p.view || !selected.has(p.id)) continue
    const plan = glxSharedPageSource(project.files, p.path)
    const item = plan?.pages[p.view.index]
    const issue = !item || plan?.kind !== p.view.kind ? '原网页的页面结构已变化，请先核对源码。' : plan.orderIssue || plan.structureIssue
    copy ??= issue || item?.copyIssue || (!item?.copyId ? '原网页中的这一页无法独立复制。' : undefined)
    if (remaining.has(p.view.group)) remove ??= issue || item?.deleteIssue
  }
  return { copy, remove }
}

export function removalImpact(project: ProjectData, ids: string[]) {
  const { deck: { pages }, canvas: { blocks, cameras } } = project
  const deleted = new Set(ids), entry = entryPage(project)
  const remaining = pages.filter(p => !deleted.has(p.id))
  const removed = pages.filter(p => deleted.has(p.id))
  const index = pages.indexOf(removed[0])
  const next = pages.slice(index).find(p => !deleted.has(p.id)) ?? remaining.at(-1)
  const retained = blocks.filter(b => !deleted.has(b.pageId) || b.global)
  const uses = [...remaining, ...retained]
  const shared = new Set([...removed, ...blocks.filter(b => deleted.has(b.pageId) && !b.global)]
    .filter(owner => uses.some(item => item.path === owner.path)).map(owner => owner.path))
  const removedCameras = cameras.filter(c => deleted.has(c.pageId))
  const incoming: Incoming[] = []
  for (const page of removed) {
    const view = page.view, source = project.files[page.path]
    if (!view || typeof source !== 'string' || !remaining.some(p => p.view?.group === view.group)) continue
    const plan = glxSharedPageSource(project.files, page.path)
    const row = plan?.pages[view.index]
    if (!row || !plan) continue
    for (const link of plan.fixed) if (link.target === row.id && link.pageId !== row.id) {
      incoming.push({ label: link.label, target: page.id, view: { key: link.key, group: view.group } })
    }
  }
  for (const p of remaining) if (p.nextPageId && deleted.has(p.nextPageId)) {
    incoming.push({ label: p.title + ' · 固定跳转', target: p.nextPageId, next: p.id })
  }
  for (const owner of uses) for (const link of owner.outlets ?? []) if (link.pageId && deleted.has(link.pageId)) {
    const pageId = 'pageId' in owner ? owner.pageId : owner.id
    const page = pages.find(p => p.id === pageId)!
    const camera = removedCameras.find(c => c.id === link.cameraId)
    incoming.push({ label: page.title + ('pageId' in owner ? ' · ' + owner.path : '') + ' · 出口 ' + link.id
      + (camera ? ' → 镜头 ' + camera.name : ''), target: link.pageId,
      outlet: { pageId, ...('pageId' in owner && { blockId: owner.id }), id: link.id }, disabled: link.disabled })
  }
  for (const block of retained) {
    const click = block.onClick
    if (!click) continue
    const camera = removedCameras.find(c => c.id === click.cameraId)
    const target = camera?.pageId ?? click.pageId
    if (!target || !deleted.has(target)) continue
    const from = block.global ? '全局层' : pages.find(p => p.id === block.pageId)!.title
    const verb = click.trigger === 'drop' ? '拖入' : click.trigger === 'dblclick' ? '双击' : click.trigger ? '滑动' : '单击'
    incoming.push({
      label: from + ' · ' + verb + ' ' + (block.name || block.path) + (camera ? ' · 镜头 ' + camera.name : ''),
      target, click: { blockId: block.id, emphasis: click.emphasis, trigger: click.trigger, dropBlockId: click.dropBlockId },
      disabled: click.disabled,
    })
  }
  const unchecked = new Set<string>()
  for (const path of new Set(uses.map(item => item.path))) {
    const before = project.files[path]
    if (typeof before !== 'string') continue
    if (/\.[cm]?[jt]sx?$/i.test(path)) unchecked.add(path)
    if (!/\.html?$/i.test(path)) continue
    const count = uses.filter(owner => owner.path === path).length
    const known = gestureScripts(before).filter(script => script.rules)
    if ((before.match(/<script[\s>]/gi)?.length ?? 0) > known.length) unchecked.add(path)
    for (const { rules } of known) for (const rule of rules!) {
      for (const branch of rule.branches) for (const action of branch.actions) {
        const camera = action.kind === 'camera' ? removedCameras.find(c => c.id === action.target) : undefined
        const target = camera?.pageId ?? (action.kind === 'page' ? action.target : undefined)
        if (!target || !deleted.has(target)) continue
        incoming.push({
          label: path + ' · ' + rule.selector + ' · ' + gestureCaption(rule) + (camera ? ' · ' + camera.name : '')
            + (count > 1 ? '（共用 ' + count + ' 处）' : ''),
          target, gesture: { path, rule, action },
        })
      }
    }
    if (!/\b(?:data-jump|onclick|data-camera|data-state)\b/i.test(before)) continue
    for (const node of flattenHtmlSourceNodes(inspectHtmlSource(before).roots)) {
      if (!node.address || node.kind !== 'element') continue
      const action = sourcePageAction(node)
      if (!action) {
        if (node.attributes.onclick || node.attributes['data-camera'] || node.attributes['data-state']) unchecked.add(path)
        continue
      }
      if (!deleted.has(action.target)) continue
      const label = node.attributes['aria-label'] || node.attributes.alt || node.children.find(n => n.kind === 'text')?.value || node.name
      incoming.push({ label: path + ' · ' + label + (count > 1 ? '（共用 ' + count + ' 处）' : ''),
        target: action.target, source: { path, node, patch: action.patch } })
    }
  }
  const newEntry = deleted.has(entry.id) && entry.path === project.manifest.entry
    ? (remaining.find(p => p.path === entry.path) ?? remaining[0])?.id : undefined
  return { remaining, removed, incoming, shared, unchecked, removedCameras, next, newEntry }
}

export function removePages(project: ProjectData, impact: ReturnType<typeof removalImpact>,
  choices: Redirect[], entry: string | undefined) {
  const operations: Operations = [], writes = new Map<string, RailChange>()
  if (entry) operations.push({ op: 'page.update', pageId: entry, patch: {}, entry: true })
  impact.incoming.forEach(({ next, outlet, click, disabled }, i) => {
    const to = choices[i]
    if (!to) return // page.remove unlinks project-owned incoming relations.
    const target = { ...(typeof to === 'string' ? { pageId: to } : to), ...(disabled !== undefined && { disabled }) }
    if (next) operations.push({ op: 'page.update', pageId: next, patch: { nextPageId: target.pageId } })
    if (outlet) operations.push({ op: 'outlet.set', ...outlet, target })
    if (click) operations.push({ op: 'block.update', blockId: click.blockId, patch: {
      onClick: { ...target, ...(click.emphasis && { emphasis: click.emphasis }), ...(click.trigger && { trigger: click.trigger }),
        ...(click.dropBlockId && { dropBlockId: click.dropBlockId }) },
    } })
  })
  // Apply attribute changes from right to left against the inspected source.
  impact.incoming.map(({ source }, i) => ({ source, to: choices[i] ?? '' }))
    .sort((a, b) => (b.source?.node.address?.from ?? 0) - (a.source?.node.address?.from ?? 0))
    .forEach(({ source, to }) => {
      if (!source?.node.address) return
      const { path, node, patch } = source
      const before = project.files[path] as string
      const result = applyHtmlSourceEdit(writes.get(path)?.after ?? before,
        { type: 'attributes', target: node.address!, patch: patch(typeof to === 'string' ? to : to.pageId) })
      if (!result.ok) throw new Error(result.message)
      writes.set(path, { path, before, after: result.source })
    })
  // Change all selected actions in a rule together, preserving unrelated branches and their timing.
  const redirects = new Map<GlxAction, Redirect>()
  const affected = new Map<GlxGesture, string>()
  impact.incoming.forEach(({ gesture }, index) => {
    if (!gesture) return
    redirects.set(gesture.action, choices[index] ?? '')
    affected.set(gesture.rule, gesture.path)
  })
  for (const [rule, path] of affected) {
    const before = project.files[path] as string
    const branches = rule.branches.map(branch => ({
      ...branch, actions: branch.actions.flatMap((action): GlxAction[] => {
        const to = redirects.get(action)
        if (to === undefined) return [action]
        if (!to) return []
        return [typeof to === 'string' ? { ...action, kind: 'page', target: to } : { ...action, kind: 'camera', target: to.cameraId }]
      }),
    })).filter(branch => branch.actions.length)
    const after = writeGlxGesture(writes.get(path)?.after ?? before, branches.length ? { ...rule, branches } : null, rule)
    writes.set(path, { path, before, after })
  }
  for (const page of impact.removed) {
    const redirect: Record<string,string> = {}
    impact.incoming.forEach((link, i) => {
      if (link.target !== page.id || !link.view) return
      const id = choices[i]
      if (typeof id !== 'string' || !impact.remaining.some(p => p.id === id && p.view?.group === link.view!.group))
        throw new Error('请选择同一网页中保留的目标页。')
      redirect[link.view.key] = id
    })
    operations.push({ op: 'page.remove', pageId: page.id, ...(Object.keys(redirect).length && { redirect }) })
  }
  return { operations, changes: [...writes.values()] }
}
