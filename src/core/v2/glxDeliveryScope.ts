import { z } from 'zod'
import { backgroundForPage, blockOnPage, buildToc, entryPage, id, parseProject, retainPageRequirements, sourcePath, type ProjectData } from './guolingProject'
import { deliveryFiles } from './glxDeliveryFiles'
import { projectDeliveryRoutes } from './glxDeliveryRoutes'

export const deliveryScopeSchema = z.strictObject({
  pageIds: z.array(id).min(1).optional(), entryPageId: id.optional(),
  programPath: sourcePath.regex(/\.html?$/i).optional(),
  redirects: z.record(id, id.nullable()).optional(),
}).refine(scope => !scope.programPath || !scope.pageIds && !scope.entryPageId, '请选页面范围或单个程序。')
export type DeliveryScope = z.infer<typeof deliveryScopeSchema>
export type DeliveryScopeIssue = {
  from: string; to: string; path: string; blockId?: string; label: string; readonly?: boolean
}
type Options = { print?: boolean }
type Page = ProjectData['deck']['pages'][number]

function selectedPages(project: ProjectData, scope: DeliveryScope) {
  const { deck } = project
  if (scope.programPath) {
    const path = scope.programPath
    if (typeof project.files[path] !== 'string') throw new Error('找不到要交付的网页程序：' + path)
    const page = deck.pages.find(p => p.path === path)
    const block = project.canvas.blocks.find(b => b.path === path)
    const width = page?.width ?? block?.sourceWidth ?? block?.frame.w ?? 1280
    const height = page?.height ?? block?.sourceHeight ?? block?.frame.h ?? 720
    const title = page?.title ?? block?.name ?? path.split('/').at(-1)!
    let name = 'program'
    while (deck.pages.some(p => p.id === name)) name += '-1'
    const entry: Page = { id: page?.id ?? name, path, title, width, height }
    return { pages: [entry], entry }
  }
  const ids = scope.pageIds ?? deck.pages.map(p => p.id)
  if (new Set(ids).size !== ids.length) throw new Error('交付页不能重复。')
  const pages = ids.map(key => {
    const page = deck.pages.find(p => p.id === key)
    if (!page) throw new Error('所选页面已移除：' + key)
    return structuredClone(page)
  })
  const entry = scope.entryPageId ? pages.find(p => p.id === scope.entryPageId)
    : scope.pageIds ? pages[0] : pages.find(p => p.id === entryPage(project).id)
  if (!entry) throw new Error('入口页不在本次交付范围内。')
  return { pages, entry }
}

function select(project: ProjectData, input: DeliveryScope) {
  const scope = deliveryScopeSchema.parse(input)
  const { pages, entry } = selectedPages(project, scope)
  const ids = new Set(pages.map(p => p.id))
  const { canvas } = project
  const blocks = scope.programPath ? [] : canvas.blocks.flatMap(original => {
    const placed = pages.find(p => blockOnPage(original, p.id))
    if (!placed) return []
    const block = structuredClone(original)
    // A global item can remain visible even if its original host page was omitted.
    if (!ids.has(block.pageId)) block.pageId = placed.id
    if (block.global?.pageIds) block.global.pageIds = block.global.pageIds.filter(key => ids.has(key))
    return [block]
  })
  const deck: ProjectData['deck'] = {
    ...(scope.programPath ? { navigation: 'authored' as const, showControls: false, showToc: false } : project.deck),
    entryPageId: entry.id, pages, toc: buildToc(pages),
  }
  // An export contains only the requested pages. Materialize their chapter
  // defaults so excluded sections do not pull their pictures into the file.
  if (deck.sections) {
    for (const page of pages) page.background = backgroundForPage(project, page)
    delete deck.sections
  }
  if (deck.background?.image && pages.every(p => p.background?.image))
    deck.background = { color: deck.background.color }
  if (deck.teacher?.pages) {
    const enabled = deck.teacher.pages.filter(key => ids.has(key))
    if (enabled.length) deck.teacher = { ...deck.teacher, pages: enabled }
    else delete deck.teacher
  }
  const draft: ProjectData = {
    manifest: { ...project.manifest, entry: entry.path, ...(scope.programPath && { title: entry.title }) },
    deck, files: { ...project.files },
    canvas: { blocks,
      cameras: scope.programPath ? [] : canvas.cameras.filter(c => ids.has(c.pageId)),
      states: scope.programPath ? [] : canvas.states.filter(s => ids.has(s.pageId)),
    },
    bindings: { links: [] },
  }
  retainPageRequirements(pages, draft.canvas.states)
  if (!scope.programPath && canvas.routes?.length) {
    const cameras = new Set(draft.canvas.cameras.map(camera => camera.id))
    draft.canvas.routes = canvas.routes.flatMap(route => {
      const stops = route.stops.filter(stop => cameras.has(stop.cameraId))
      return stops.length ? [{ ...route, stops }] : []
    })
  }
  return { scope, draft, ids }
}

function prepare(project: ProjectData, input: DeliveryScope, options: Options) {
  const { scope, draft, ids } = select(project, input)
  const issues: DeliveryScopeIssue[] = []
  function redirect(issue: DeliveryScopeIssue) {
    if (ids.has(issue.to)) return issue.to
    if (options.print) return null
    const target = scope.redirects && Object.hasOwn(scope.redirects, issue.to) ? scope.redirects[issue.to] : undefined
    if (!issue.readonly && (target === null || target && ids.has(target))) return target
    issues.push(issue)
    return undefined
  }
  projectDeliveryRoutes(project, draft, redirect)
  const owners = [...draft.deck.pages, ...draft.canvas.blocks]
  const roots = new Set(owners.map(owner => owner.path))
  // An embedded document is content, not a link. Do not silently publish an
  // omitted page through an iframe (including nested frames) or strip the frame.
  // The selected page's workbook response shadows any same-named raw data file.
  // The public readings themselves are scoped below, after route validation.
  const needed = deliveryFiles({ ...draft, bindings: project.bindings }, roots, (path, root) => {
    if (!/\.html?$/i.test(path)) return
    const omitted = project.deck.pages.find(p => p.path === path)
    if (!omitted) return
    const owner = owners.find(o => o.path === root)!
    const from = 'pageId' in owner ? owner.pageId : owner.id
    issues.push({ from, path: root, to: omitted.id, label: '嵌入网页 ' + path, readonly: true })
  })
  return { issues, draft, roots, needed }
}

export function deliveryScopeIssues(project: ProjectData, scope?: DeliveryScope): DeliveryScopeIssue[] {
  return scope ? prepare(project, scope, {}).issues : []
}

/** This projection never becomes a writable session. Program files are immutable
 * until explicitly repaired for this export, and media stay as stream handles. */
export function projectDelivery(project: ProjectData, scope?: DeliveryScope, options: Options = {}): ProjectData {
  if (!scope) return project
  const { draft, issues, roots, needed } = prepare(project, scope, options)
  const issue = issues[0]
  if (issue) throw new Error(issue.path + ' · ' + issue.label + ' 的目标不在交付范围内：' + issue.to)
  const published = <T extends { path: string; pages?: string[] }>(rows: T[] | undefined) =>
    rows?.flatMap(row => {
      if (!row.pages) return [row]
      const pages = row.pages.filter(path => roots.has(path))
      return pages.length ? [{ ...row, pages }] : []
    })
  const publicCells = published(project.bindings.publicCells)
  const trials = published(project.bindings.trials)
  if (publicCells?.length) draft.bindings.publicCells = publicCells
  if (trials?.length) draft.bindings.trials = trials
  for (const row of publicCells ?? []) if (!row.frozen) needed.add(row.path)
  for (const trial of trials ?? []) if (!trial.frozen) needed.add(trial.path)
  for (const page of draft.deck.pages) {
    const image = backgroundForPage(draft, page).image
    if (image) needed.add(image)
  }
  for (const block of draft.canvas.blocks) if (block.captions) needed.add(block.captions)
  for (const state of draft.canvas.states) if (state.background?.image) needed.add(state.background.image)
  draft.files = Object.fromEntries(Object.entries(draft.files).filter(([path]) => needed.has(path)))
  if (draft.manifest.media) draft.manifest.media = draft.manifest.media.filter(path => needed.has(path))
  return parseProject(draft)
}
