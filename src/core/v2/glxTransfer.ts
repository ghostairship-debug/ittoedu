import { z } from 'zod'
import { publicReadings } from '../delivery/workbook'
import { gestureVariableUses } from '../../shared/html/v2/glxGesture'
import { backgroundForPage, blockOnPage, buildToc, id, pageRequirements, parseProject, projectPageRequirements, type ProjectData } from './guolingProject'
import { deliveryFiles } from './glxDeliveryFiles'
import { projectDeliveryRoutes } from './glxDeliveryRoutes'
import { redirectPlacement } from './placementCopies'
import { copiedGroups, groupPath, setGroupPath } from './placementGroups'
import type { DeliveryScopeIssue } from './glxDeliveryScope'

const transferSource = z.strictObject({ documentId: id, epoch: id, baseRevision: z.int().nonnegative(),
  pageId: id, blockIds: z.array(id), cut: z.boolean().optional() })
export const glxTransferSchema = z.strictObject({
  source: transferSource, pageId: id, stateId: id.optional(),
  sourceFile: z.string().min(1).optional(),
  point: z.strictObject({ x: z.number(), y: z.number() }).optional(),
  pages: z.array(id).min(1).optional(), includeBooks: z.boolean().optional(),
  redirects: z.record(id, id.nullable()).optional(),
})
export type GlxTransferRequest = z.infer<typeof glxTransferSchema>
export type GlxTransferSource = z.infer<typeof transferSource>

function extract(source: ProjectData, request: GlxTransferRequest, remap?: Map<string, string>) {
  const { deck, canvas } = source
  const pageIds = new Set(request.pages)
  const pages = [...pageIds].map(id => {
    const page = deck.pages.find(p => p.id === id)
    if (!page) throw new Error('所选参考页已移除。')
    return structuredClone({ ...page, background: backgroundForPage(source, page) })
  })
  const included = (block: ProjectData['canvas']['blocks'][number]) => pages.length
    ? pages.some(p => blockOnPage(block, p.id)) : blockOnPage(block, request.source.pageId)
  const take = new Set(request.source.blockIds)
  const candidates = canvas.blocks.filter(included)
  // A drop without its target would turn a real drag into a different gesture.
  for (const key of take) {
    const b = candidates.find(item => item.id === key)
    if (!b) throw new Error('所选对象已变化，请重新选择。')
    if (b.anchorId) take.add(b.anchorId)
    if (b.onClick?.dropBlockId) take.add(b.onClick.dropBlockId)
  }
  const blocks = structuredClone(candidates.filter(b => pages.length || take.has(b.id)))
  const draft = { ...source, files: { ...source.files }, deck: { ...deck, pages }, canvas: { ...canvas, blocks } }
  const issues: DeliveryScopeIssue[] = []
  projectDeliveryRoutes(source, draft, issue => {
    issues.push(issue)
    return request.redirects && Object.hasOwn(request.redirects, issue.to) ? request.redirects[issue.to] : undefined
  }, { remap, preserveDisabled: true })
  const roots = new Set<string>()
  for (const p of pages) { roots.add(p.path); if (p.background?.image) roots.add(p.background.image) }
  for (const s of canvas.states) if (pageIds.has(s.pageId) && s.background?.image) roots.add(s.background.image)
  for (const b of blocks) { roots.add(b.path); if (b.captions) roots.add(b.captions) }
  return { draft, issues, ...originalDependencies(draft, roots, !!request.includeBooks) }
}

/** Cross-project reuse and editable ZIPs share the same source dependency graph. */
export function originalDependencies(draft: ProjectData, roots: Set<string>, includeBooks = true) {
  const { bindings } = draft
  const selected = deliveryFiles(draft, roots)
  // Inspect the full chain even for a detached copy. The transfer dialog
  // needs to offer the source Word document and its workbook before consent.
  const files = new Set(selected)
  for (const file of files) {
    for (const { from, to } of bindings.links) if (to.path === file) files.add(from.path)
  }
  const html = [...files].filter(f => /\.html?$/i.test(f))
  for (const view of [...bindings.publicCells ?? [], ...bindings.trials ?? []]) {
    if (!html.some(f => !view.pages || view.pages.includes(f))) continue
    if (!('frozen' in view && view.frozen)) files.add(view.path)
  }
  const linked = [...files].filter(path => !selected.has(path))
  return { files: includeBooks ? files : selected, linked, html }
}

export function transferSummary(source: ProjectData, request: GlxTransferRequest) {
  const { draft, issues, files, linked } = extract(source, request)
  return { files: [...files], linked, blockIds: draft.canvas.blocks.map(b => b.id), routes: issues }
}

// Re-project only the selected originals, including their adapted exits.
// Layout, speaker routes and frozen scalar readings stay with the recipient.
export function materialRevision(source: ProjectData, request: GlxTransferRequest, key: string) {
  const pageIds = new Map(request.pages?.map(id => [id, key + '-' + id]))
  const { draft, files, issues } = extract(source, request, pageIds)
  const unassigned = new Set(issues.filter(i => !i.readonly && !Object.hasOwn(request.redirects ?? {}, i.to)).map(i => i.path))
  const originals: ProjectData['files'] = {}
  for (const path of files) if (Object.hasOwn(draft.files, path) && !unassigned.has(path))
    originals['imports/' + key + '/' + path] = draft.files[path]
  return { originals, unassigned }
}

export function addReadings(from: ProjectData['bindings'], target: ProjectData['bindings'], files: Set<string>,
  html: string[], rename: (path: string) => string, newId: (id: string) => string, detached?: ProjectData['bindings']) {
  for (const link of from.links) {
    if (files.has(link.from.path) && files.has(link.to.path)) target.links.push({
      id: newId(link.id), from: { ...link.from, path: rename(link.from.path) }, to: { ...link.to, path: rename(link.to.path) },
    })
  }
  for (const moved of from.workbookMoves ?? []) if (files.has(moved.path))
    (target.workbookMoves ??= []).push({ ...moved, path: rename(moved.path) })
  // Copy the page's actual reader order. Several ranges and a trial can
  // share one slot, even if they came from different transfers.
  const rows = [...from.publicCells ?? [], ...from.trials ?? []]
  if (!rows.length) return
  type Row = (typeof rows)[number]
  const ranks = new Map<string, Map<Row, number>>()
  const trialNames = new Map<Row, string>()
  for (const page of html) {
    const views = publicReadings({ bindings: from }, page)
    const order = new Map<Row, number>()
    views.forEach((view, index) => {
      const rank = views.length + 1 - index
      for (const row of view.publicCells) order.set(row, rank)
      if (view.trial) {
        order.set(view.trial, rank)
        // A global trial can acquire a different inferred name when narrowed
        // to the copied pages. Preserve even a name equal to the physical tab.
        trialNames.set(view.trial, view.name)
      }
    })
    ranks.set(page, order)
  }
  // freezeReadings returns detached rows in their original order, per kind.
  let reading = 0, trial = 0
  for (const source of rows) {
    const visible = html.filter(path => !source.pages || source.pages.includes(path))
    if (!visible.length) continue
    const pages = visible.map(rename)
    // A shadowed chart keeps its original scope below the visible readers.
    const transferOrder = Object.fromEntries(visible.map((page, i) => [pages[i], ranks.get(page)!.get(source) ?? 1]))
    const view = files.has(source.path) ? source : 'cells' in source
      ? detached?.publicCells?.[reading++] : detached?.trials?.[trial++]
    if (!view || view.path !== source.path || view.sheet !== source.sheet)
      throw new Error('复制前未取得 ' + source.sheet + ' 的当前读数。')
    const path = rename(view.path)
    if ('cells' in view) (target.publicCells ??= []).push({ ...view, path, pages, transferOrder })
    else (target.trials ??= []).push({ ...view, id: newId(view.id), path, pages, transferOrder,
      sheetAlias: trialNames.get(source) ?? view.sheetAlias ?? view.sheet })
  }
}


// Keep the original directory tree inside one new folder. No edits to URLs in
// scripts, styles, templates or arbitrary strings are needed for relative assets.
export async function prepareGlxTransfer(source: ProjectData, destination: ProjectData, request: GlxTransferRequest, key: string,
  freeze?: (source: ProjectData, html: string[], files: Set<string>) => Promise<ProjectData>) {
  const current = destination.deck.pages.find(p => p.id === request.pageId)
  if (!current) throw new Error('目标页已移除，请重新选择。')
  const newId = (id: string) => key + '-' + id
  const rename = (path: string) => 'imports/' + key + '/' + path
  const remap = new Map(request.pages?.map(id => [id, newId(id)]))
  const { draft, issues, files, html } = extract(source, request, remap)
  for (const issue of issues) {
    const to = request.redirects?.[issue.to]
    if (!issue.readonly && to !== null && !destination.deck.pages.some(p => p.id === to))
      throw new Error('请为“' + issue.label + '”选择新去向，或明确解除跳转。')
  }
  const { blocks } = draft.canvas, { pages } = draft.deck
  if (!blocks.length && !pages.length) throw new Error('请先选择要复制的对象或页面。')
  const next = structuredClone(destination)
  if (source.deck.variables?.length) {
    const used = new Set(pages.flatMap(p => pageRequirements(p.requires)).flatMap(group => group.variables?.map(v => v.name) ?? []))
    for (const path of html) for (const {name} of gestureVariableUses(draft.files[path])) used.add(name)
    for (const item of source.deck.variables)
      if (used.has(item.name) && !next.deck.variables?.some(v => v.name === item.name))
        (next.deck.variables ??= []).push(item)
  }
  const media = new Map<string, string>()
  for (const path of files) {
    if (source.manifest.media?.includes(path)) media.set(path, rename(path))
    else next.files[rename(path)] = draft.files[path]
  }
  if (media.size) (next.manifest.media ??= []).push(...media.values())
  const fixed = await freeze?.(source, html, files)
  addReadings(source.bindings, next.bindings, files, html, rename, newId, fixed?.bindings)

  // A redirect chosen from the destination can have the same id as an old
  // page. Resolve it against the original outlet, not the rewritten string.
  function route(to: { pageId?: string; cameraId?: string; stateId?: string }, before?: string) {
    if (before && remap.has(before)) {
      to.pageId = remap.get(before)
      if (to.cameraId) to.cameraId = newId(to.cameraId)
      if (to.stateId) to.stateId = newId(to.stateId)
    } else if (before) { delete to.cameraId; delete to.stateId }
  }
  const outlets = (owner: { outlets?: typeof current.outlets }, original: { outlets?: typeof current.outlets }) => {
    for (const link of owner.outlets ?? []) route(link, original.outlets?.find(l => l.id === link.id)?.pageId)
  }
  const copied = new Set(blocks.map(b => b.id))
  const controls = <T extends {id: string; pageId: string; sourceIds?: string[]}>(c: T) => ({
    ...c, pageId: newId(c.pageId), id: newId(c.id), sourceIds: [c.id, ...c.sourceIds ?? []],
  })
  const dx = request.point ? request.point.x - Math.min(...blocks.map(b => b.frame.x)) : 0
  const dy = request.point ? request.point.y - Math.min(...blocks.map(b => b.frame.y)) : 0
  const z = Math.max(0, ...destination.canvas.blocks.filter(b => blockOnPage(b, current.id)).map(b => b.frame.z))
  let level = z
  const copiedPath = copiedGroups(blocks, newId)
  for (const block of [...blocks].sort((a,b) => a.frame.z - b.frame.z)) {
    const old = source.canvas.blocks.find(b => b.id === block.id)!
    outlets(block, old)
    if (block.onClick) route(block.onClick, old.onClick?.pageId)
    if (block.stepSourceId && !copied.has(block.stepSourceId)) delete block.stepSourceId
    redirectPlacement(block, newId)
    setGroupPath(block, pages.length ? groupPath(block).map(newId) : copiedPath(block))
    const hosts = pages.filter(p => blockOnPage(old, p.id)).map(p => newId(p.id))
    block.pageId = hosts[0] ?? current.id
    if (block.global && hosts.length) block.global = { layer: block.global.layer, mode: 'only', pageIds: hosts }
    else delete block.global
    if (!pages.length) {
      block.frame = { ...block.frame, x: block.frame.x + dx, y: block.frame.y + dy, z: ++level }
      delete block.adjusted
    }
    block.id = newId(block.id)
    block.path = rename(block.path)
    if (block.captions) block.captions = rename(block.captions)
    next.canvas.blocks.push(block)
  }
  if (!pages.length) {
    next.canvas.states.find(s => s.pageId === current.id && (request.stateId ? s.id === request.stateId : s.initial))
      ?.visibleBlockIds?.push(...blocks.map(b => b.id))
  } else {
    const sourceGroupCounts = new Map<string, number>()
    for (const p of source.deck.pages) if (p.view) sourceGroupCounts.set(p.view.group, (sourceGroupCounts.get(p.view.group) ?? 0) + 1)
    const copiedGroupCounts = new Map<string, number>()
    for (const p of pages) if (p.view) copiedGroupCounts.set(p.view.group, (copiedGroupCounts.get(p.view.group) ?? 0) + 1)
    for (const page of pages) {
      const old = source.deck.pages.find(p => p.id === page.id)!
      outlets(page, old)
      if (old.nextPageId && remap.has(old.nextPageId)) page.nextPageId = remap.get(old.nextPageId)
      if (page.thumbnail?.kind === 'state') page.thumbnail.id = newId(page.thumbnail.id)
      if (page.requires) projectPageRequirements(page,id => remap.get(id),id =>
        source.canvas.states.some(s => s.id === id && remap.has(s.pageId)) ? newId(id) : undefined)
      if (page.background?.image) page.background.image = rename(page.background.image)
      delete page.flowPosition
      // The receiver may already have a program called "start". Keep only
      // the selected placements, with their original indices into this copy.
      if (page.view) {
        const groupId = page.view.group
        if ((sourceGroupCounts.get(groupId) ?? 0) > (copiedGroupCounts.get(groupId) ?? 0)) page.view.partial = true
        page.view.group = newId(groupId)
      }
      page.id = newId(page.id)
      page.path = rename(page.path)
    }
    next.deck.pages.splice(next.deck.pages.findIndex(p => p.id === current.id) + 1, 0, ...pages)
    next.deck.toc = buildToc(next.deck.pages)
    for (const c of source.canvas.cameras) if (remap.has(c.pageId)) {
      next.canvas.cameras.push({ ...controls(c), blockId: c.blockId && newId(c.blockId) })
    }
    for (const s of source.canvas.states) if (remap.has(s.pageId)) {
      const state = { ...controls(s), visibleBlockIds: s.visibleBlockIds?.filter(id => copied.has(id)).map(newId) }
      if (s.background?.image) state.background = { ...s.background, image: rename(s.background.image) }
      next.canvas.states.push(state)
    }
    const selected = new Set(source.canvas.cameras.filter(c => remap.has(c.pageId)).map(c => c.id))
    for (const r of source.canvas.routes ?? []) {
      const stops = r.stops.filter(s => selected.has(s.cameraId))
      if (stops.length) (next.canvas.routes ??= []).push({ id: newId(r.id), name: r.name,
        stops: stops.map(s => ({ ...s, cameraId: newId(s.cameraId), revealBlockIds: s.revealBlockIds?.map(newId) })) })
    }
  }
  return { next: parseProject(next), media, originals: Object.fromEntries([...files].filter(f => !media.has(f)).map(f => [rename(f), draft.files[f]])) }
}
