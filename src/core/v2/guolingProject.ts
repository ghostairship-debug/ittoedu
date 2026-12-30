import { z } from 'zod'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { videoTimelineSchema } from '../../shared/html/videoTimeline'
import { glxImageDisplaySchema, isGlxImage } from '../../shared/workbench/glxImageDisplay'
import { canClickPlacement } from '../../shared/workbench/glxPlacementAction'
import { wordTargetSchema } from '../../shared/workbench/officeFields'
import { columnPermutationSchema, rangeMoveSchema, rowPermutationSchema, workbookStructureOperations } from '../../shared/workbench/workbookStructureSchema'
import { position } from '../../shared/workbench/xlsxCoordinates'
import { isSourcePath, pathKey, sourceIndex } from './projectPaths'
export { followAnchors } from './placementCopies'

const object = z.strictObject
export const id = z.string().min(1).refine(s => !!s.trim() && !/^\s*=|<\/?[a-z][^>]*>|[\x00-\x1f]/i.test(s), 'Expected a name, not markup or a formula')
export const sourcePath = z.string().refine(isSourcePath, 'invalid-source-path')
const size = z.number().positive()
export const pageBackground = object({
  color: z.string().regex(/^#(?:[a-fA-F\d]{3,4}|[a-fA-F\d]{6}|[a-fA-F\d]{8})$/).optional(),
  image: sourcePath.optional(),
})
// A thumbnail references an authored item on this page, never a captured
// runtime DOM, a form value, an ordinal position or another page's selection.
export const thumbnail = z.discriminatedUnion('kind', [
  object({ kind: z.literal('state'), id }),
  object({ kind: z.literal('step'), id }),
  object({ kind: z.literal('element'), id }),
  object({ kind: z.literal('record'), id, host: id, tag: id, attribute: z.enum(['id', 'key', 'code', 'slug', 'uuid']),
    textIndex: z.int().nonnegative().optional() }),
])
// The original owns its gesture and timing. Only its named exits vary by placement.
const destination = object({
  pageId: id.optional(), cameraId: id.optional(), stateId: id.optional(), back: z.boolean().optional(), disabled: z.boolean().optional(),
})
const hasDestination = (target: z.output<typeof destination>) =>
  target.back ? !target.pageId && !target.cameraId && !target.stateId : !!target.pageId && !(target.cameraId && target.stateId)
export const outletTarget = destination.refine(hasDestination, '请选择固定页面或返回来处，镜头须指定所属页面')
const outlets = z.array(outletTarget.safeExtend({ id })).optional()
// A direct interaction belongs to the whole placement. Omitting trigger keeps
// the original single click. HTML continues to own its internal events.
const placementClick = destination.extend({
  trigger: z.enum(['dblclick', 'swipe-left', 'swipe-right', 'swipe-up', 'swipe-down', 'drop']).optional(),
  dropBlockId: id.optional(),
  emphasis: object({ seconds: z.number().nonnegative() }).optional(),
}).refine(click => (click.trigger === 'drop') === !!click.dropBlockId, '只有拖入动作需要指定落点')
  .refine(click => hasDestination(click) || !!click.emphasis && !click.pageId && !click.cameraId && !click.stateId,
    '请选择固定页面、返回来处或强调效果，镜头须指定所属页面')
const variable = object({ name: z.string().trim().min(1), value: z.union([z.string(), z.boolean(), z.number(), z.null()]) })
const variableTest = variable.extend({ op: z.enum(['==','!=','>','>=','<','<=','exists']) })
  .refine(v => v.op !== 'exists' || typeof v.value === 'boolean', '请选择变量是否存在')
const requirement = object({ states: z.array(id), variables: z.array(variableTest).optional(),
  from: z.array(id).min(1).optional(), deny: z.boolean().optional(),
  match: z.enum(['all','any']), message: z.string().trim().min(1) })
  .refine(r => !!r.states.length || !!r.variables?.length, '请选择至少一项进入条件')
export type PageRequirement = z.output<typeof requirement>
// Placements in one interactive document keep independent page identities
// and layers. The index addresses the current source, not the deck order.
const pageView = object({
  group: id, kind: z.enum(['program', 'menu', 'tab', 'slide', 'reveal']),
  index: z.int().nonnegative(), key: z.string().min(1).optional(),
  partial: z.literal(true).optional(),
})
export const page = object({
  id, title: id, chapter: id.optional(), chapterPath: z.array(id).min(1).optional(),
  view: pageView.optional(),
  path: sourcePath, width: size, height: size, nextPageId: id.optional(), outlets, background: pageBackground.optional(),
  transition: object({ seconds: z.number().nonnegative(), effect: z.enum(['fade', 'slide']),
    from: z.enum(['left', 'right', 'top', 'bottom']).optional(),
    easing: z.enum(['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out']).optional() }).optional(),
  requires: requirement.safeExtend({additional:z.array(requirement).optional()}).optional(),
  flowPosition: object({ x: z.number(), y: z.number() }).optional(), thumbnail: thumbnail.optional(),
  demo: object({ mode: z.enum(['states', 'program']), seconds: z.number().min(0.5).max(3600) }).optional(),
})
export const mediaClip = object({ start: z.number().nonnegative(), end: size.optional() })
  .refine(c => c.end === undefined || c.end > c.start, '出点须晚于入点')
  .describe('Playback range in seconds on the original media timeline. Omit end to play to the end.')
export const isMediaPath = (path: string) => /^(audio|video)\//.test(fileResourceMime(path))
const mediaSettings = object({
  autoplay: z.boolean(), loop: z.boolean(), muted: z.boolean(), controls: z.boolean(),
  togglePlayback: z.boolean(), track: z.enum(['normal', 'voice', 'background']),
  volume: z.number().min(0).max(1), playbackRate: z.number().min(.25).max(4), fit: z.enum(['cover', 'contain', 'fill']),
  poster: z.string().regex(/^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i),
  timeline: videoTimelineSchema,
}).partial()
const sheetRange = z.string().trim().toUpperCase().refine(value => {
  const [start, end = start, extra] = value.split(':')
  const a = position(start), b = position(end)
  return extra === undefined && !!a && !!b && a.row <= b.row && a.column <= b.column
}, '请指定单个单元格或矩形选区，如 A1:B3')
const officeView = z.discriminatedUnion('format', [
  object({ format: z.literal('xlsx'), sheet: id, range: sheetRange }),
  object({ format: z.literal('docx'), firstParagraph: z.int().nonnegative(), lastParagraph: z.int().nonnegative() })
    .refine(view => view.firstParagraph <= view.lastParagraph, '结束段落不能早于起始段落'),
  object({ format: z.literal('pptx'), slidePart: id }),
])
export const block = object({
  zoomBand: object({ side:z.enum(['near','far']), at:size }).optional(),
  id, pageId: id, path: sourcePath, shared: z.boolean().default(true), groupId: id.optional(), anchorId: id.optional(),
  // A local step copy can be restored to this placement without guessing
  // from file names, titles, or the order of the layers.
  stepSourceId: id.optional(),
  // A root group and its descending membership path. Coordinates remain in page space.
  subgroups: z.array(id).optional(),
  name: id.optional(), locked: z.boolean().optional(), hidden: z.boolean().optional(),
  initiallyHidden: z.boolean().optional(), rotation: z.number().optional(), opacity: z.number().min(0).max(1).optional(),
  fit: z.enum(['scale', 'reflow']).optional(), sourceWidth: size.optional(), sourceHeight: size.optional(),
  // A local HTML view is independent of the page camera. x/y describe
  // the fraction of the available pan distance, not placement offsets.
  webView: object({ zoom: z.number().min(1), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  global: object({ layer: z.enum(['front', 'back']), mode: z.enum(['all', 'only', 'except']), pageIds: z.array(id).optional() }).optional(),
  frame: object({ x: z.number(), y: z.number(), w: size, h: size, z: z.int() }),
  image: glxImageDisplaySchema.optional(), officeView: officeView.optional(),
  captions: sourcePath.regex(/\.vtt$/i).optional(), media: mediaSettings.optional(),
  clip: mediaClip.optional(), outlets, onClick: placementClick.optional(),
})
const adjusted = block.shape.frame.omit({ z: true }).partial()
export const blockPatch = object({
  zoomBand: block.shape.zoomBand.nullable(),
  name: id.nullable(), groupId: id.nullable(), anchorId: id.nullable(), pageId: id,
  subgroups: z.array(id).nullable(),
  locked: z.boolean().nullable(), hidden: z.boolean().nullable(), initiallyHidden: z.boolean().nullable(),
  rotation: z.number().nullable(), opacity: block.shape.opacity.nullable(), fit: block.shape.fit.nullable(),
  sourceWidth: size.nullable(), sourceHeight: size.nullable(), global: block.shape.global.nullable(), onClick: placementClick.nullable(),
  webView: block.shape.webView.nullable(),
  officeView: officeView.nullable(),
  path: sourcePath.describe('Replace a media source with media, or an SVG with another SVG.'),
  captions: block.shape.captions.nullable(), media: mediaSettings.nullable(),
}).partial()
const cameraFields = object({
  follow: object({ selector:id, factor:size, rect:object({ x:z.number(), y:z.number(), w:size, h:size }) }).optional(),
  id, pageId: id, name: id, blockId: id.optional(),
  initial: z.boolean().optional(), seconds: z.number().nonnegative().optional(), easing: id.optional(), rotation: z.number().optional(),
  viewport: object({ x: z.number(), y: z.number(), w: size, h: size }).optional(),
})
export const camera = cameraFields
  .refine(c => !!c.blockId !== !!c.viewport, 'expected-one-camera-target')
  .describe('Choose one target: blockId or viewport in page coordinates.')
export const cameraPatch = cameraFields.omit({ id: true, pageId: true }).partial()
  .refine(c => !c.blockId || !c.viewport, 'ambiguous-camera-target')
export const route = object({
  id, name: id, initial: z.boolean().optional(),
  stops: z.array(object({ cameraId: id, label: z.string().optional(), revealBlockIds: z.array(id).optional() })),
})
export const state = object({
  id, pageId: id, name: id, initial: z.boolean().optional(), visibleBlockIds: z.array(id).optional(),
  skipDemo: z.boolean().optional(),
  background: pageBackground.optional(),
})
const endpoint = object({ path: sourcePath, field: id })
const offset = object({ row: z.int().nonnegative(), column: z.int().nonnegative() })
export const binding = object({
  id, from: endpoint.extend({ sheet: id.optional(), offset: offset.optional(), wordTarget: wordTargetSchema.optional(),
    keyColumn: id.optional(), keyValue: id.optional(), valueColumn: id.optional(),
    lastValue: z.union([z.string(), z.number()]).optional() }),
  to: endpoint.extend({ prefix: z.string().optional(), suffix: z.string().optional() }),
})

export const manifestSchema = object({
  schemaVersion: z.literal(2), projectId: id, title: id, entry: sourcePath,
  encryption: z.enum(['device', 'password']).optional(),
  exportPolicy: z.enum(['safe', 'enhanced']).default('safe'),
  // The driver retains ownership of large immutable blobs. Only logical names travel here.
  media: z.array(sourcePath).optional(),
})

type Chapter = { chapter?: string; pageIds: string[]; children?: Chapter[] }
const chapter: z.ZodType<Chapter> = object({
  chapter: id.optional(), pageIds: z.array(id), children: z.array(z.lazy(() => chapter)).optional(),
})
export const deckSchema = object({
  teacher: object({ buttons:z.array(z.enum(['previous','next','home','jump','back','replay','skip'])),
    pages:z.array(id).optional(), corner:z.enum(['left','right','top']), theme:z.enum(['light','dark','blue']),
    collapsed:z.boolean() }).optional(),
  mix: object({ volume: z.number().min(0).max(1), muted: z.boolean(), duck: z.number().min(0).max(1) }).partial().optional(),
  variables: z.array(variable).refine(items => new Set(items.map(v => v.name)).size === items.length, '共享变量名重复').optional(),
  pages: z.array(page).min(1), toc: z.array(chapter), navigation: z.enum(['linear', 'authored']).optional(),
  showToc: z.boolean().optional(), showControls: z.boolean().optional(), entryPageId: id.optional(),
  background: pageBackground.optional(),
  sections: z.array(object({ depth: z.int().positive(), pageIds: z.array(id).min(1), background: pageBackground })).optional(),
  palette: object({ color: z.array(id), font: z.array(id) }).optional(),
})
// A copied page keeps its authored HTML (including shared blocks) verbatim.
// Remember its local control IDs in the saved relation, outside the edit API.
const copyOrigin = { sourceIds: z.array(id).optional() }
export const canvasSchema = object({
  blocks: z.array(block.extend({ adjusted: adjusted.optional() })),
  cameras: z.array(camera.safeExtend(copyOrigin)), states: z.array(state.extend(copyOrigin)),
  routes: z.array(route).optional(),
  // Author-only provenance for pixel edits. Placement and delivery still
  // resolve the current image by its ordinary path.
  bitmapOriginals: z.record(sourcePath, sourcePath).optional(),
})
const cell = z.string().trim().toUpperCase().refine(address => !!position(address), 'invalid-cell')
export function directCell(field: string) {
  return /^\$?[a-z]{1,3}\$?\d+$/i.test(field) && position(field.replaceAll('$', ''))
}
type BindingSource = z.infer<typeof binding>['from']

/** A cell picker only supplies the address. Repeating it must not unlink the row key. */
export function updatedBindingSource(previous: BindingSource | undefined, next: BindingSource) {
  if (previous?.keyColumn && !next.keyColumn && pathKey(previous.path) === pathKey(next.path) && previous.sheet === next.sheet) {
    const a = directCell(previous.field), b = directCell(next.field)
    if (a && b && a.row === b.row && a.column === b.column) return previous
  }
  return next
}
const bookPath = sourcePath.regex(/\.xlsx$/i)
const workbook = { path: bookPath, sheet: id, sheetAlias: id.optional(), aliases: z.record(cell, cell).optional(),
  // A cut can move a range away from its original reader or split it
  // across sheets. Neither operation allocates a new script lookup slot.
  readingOrigin: object({ sheet: id, group: id.optional() }).optional(),
  transferOrder: z.union([z.record(sourcePath, z.int().positive()), z.int().nonnegative()]).optional(),
  pages: z.array(sourcePath).optional().describe('Allowed web source files. Omit for all, [] for none.') }
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])
const movement = z.union([...workbookStructureOperations.map(schema => schema.strict()), rowPermutationSchema, columnPermutationSchema, rangeMoveSchema])
export const publishedCells = object({ ...workbook, cells: z.array(cell).min(1), figureId: id.optional(),
  // A frozen grant retains only its own contribution to a trial. The trial
  // sheet is unique within this workbook even when a transfer replaces ids.
  frozenReports: z.array(object({ sheet: id, key: cell, cell })).optional(),
  // A placed table follows structural edits. Detached web readers retain
  // the original keys. Only positions that moved or disappeared need a map.
  frozenView: object({ sheet: id, cells: z.record(cell, cell.nullable()) }).optional(),
  // A later snapshot may reuse a previously frozen address and even its value.
  snapshot: z.int().positive().optional(),
  frozen: z.record(cell, scalar).optional() })
const scheduleField = { field: id, column: id, badge: id.optional() }
export const bindingsSchema = object({
  links: z.array(binding),
  scheduleGroups: z.array(object({
    sourceId: id, path: bookPath, sheet: id, keyColumn: id, keyValue: id,
    members: z.array(z.union([
      object({ pageId: id, ...scheduleField }),
      object({ path: sourcePath, ...scheduleField }),
    ])).min(1),
  })).refine(groups => new Set(groups.map(group => group.sourceId)).size === groups.length &&
    new Set(groups.map(group => pathKey(group.path))).size === groups.length, 'duplicate-schedule-group').optional(),
  workbookMoves: z.array(object({ path: bookPath, edits: z.array(movement) })).optional(),
  publicCells: z.array(publishedCells).optional(),
  trials: z.array(object({
    id, ...workbook, input: cell, minimum: z.int(), maximum: z.int(), outputs: z.array(cell).min(1),
    initial: z.int().optional(),
    frozen: object({ cells: z.record(cell, scalar), columns: z.record(cell, z.array(scalar)), snapshot: z.int().positive().optional(),
      // A series can be global while the current record is only shown on one page.
      placements: z.record(cell, object({ sheet: id, cell }).nullable()).optional() }).optional(),
  }).refine(t => t.minimum <= t.maximum, 'invalid-trial-range')
    .refine(t => t.initial === undefined || t.minimum <= t.initial && t.initial <= t.maximum, '试算开场值超出允许范围')).optional(),
})
export const projectDocumentSchemas = {
  manifest: manifestSchema, deck: deckSchema, canvas: canvasSchema, bindings: bindingsSchema,
}
const projectSchema = object({
  ...projectDocumentSchemas, files: z.record(sourcePath, z.union([z.string(), z.custom<Uint8Array>(v => v instanceof Uint8Array)])),
})
export type ProjectData = z.output<typeof projectSchema>
export type ProjectInput = z.input<typeof projectSchema>

/** The authorized owner checks revision and permission in its serial queue.
 * One successful install creates one undo entry and does not save to disk. */
export interface ProjectSessionPort {
  readonly revision: number
  snapshot(): ProjectData
  commit(next: ProjectData, expectedRevision: number, source?: { path: string; version: string }): number | Promise<number>
}
type DocumentName = keyof typeof projectDocumentSchemas
type Page = z.output<typeof page>
type Block = ProjectData['canvas']['blocks'][number]

export function pageChapters(page: Page) {
  return page.chapterPath ?? (page.chapter ? [page.chapter] : [])
}

export type BackgroundScope = 'deck' | 'page' | { depth: number } | { stateId: string }
type Background = z.output<typeof pageBackground>

// Distinct chapter runs can have identical names, even under the same parent.
// Each property inherits independently within the current run.
export function backgroundLayers({ deck }: Pick<ProjectData, 'deck'>, page: Page, state?: ProjectData['canvas']['states'][number]) {
  const layers: { label: string; scope: BackgroundScope; background?: Background }[] = [
    { label: '全作', scope: 'deck', background: deck.background },
  ]
  const names = pageChapters(page)
  names.forEach((name, i) => {
    const depth = i + 1
    const section = deck.sections?.find(s => s.depth === depth && s.pageIds.includes(page.id))
    layers.push({ label: '章节 · ' + name, scope: { depth }, background: section?.background })
  })
  layers.push({ label: '本页', scope: 'page', background: page.background })
  if (state?.pageId === page.id) layers.push({ label: '步骤 · ' + state.name, scope: { stateId: state.id }, background: state.background })
  return layers
}

export function backgroundForPage(project: Pick<ProjectData, 'deck'>, page: Page, state?: ProjectData['canvas']['states'][number]) {
  const layers = backgroundLayers(project, page, state).reverse()
  return { color: layers.find(l => l.background?.color)?.background?.color, image: layers.find(l => l.background?.image)?.background?.image }
}

export function blockOnPage(block: Block, pageId: string) {
  const scope = block.global
  if (!scope) return block.pageId === pageId
  const listed = scope.pageIds?.includes(pageId) ?? false
  return scope.mode === 'all' || (scope.mode === 'only' ? listed : !listed)
}

/** One shared source has one destination even after adding or copying a page. */
function sharesPages({ deck }: Pick<ProjectData, 'deck'>, source: Block, target: Block) {
  if (source.id === target.id) return false
  if (!source.global) return blockOnPage(target, source.pageId)
  if (!target.global || (source.global.mode !== 'only' && target.global.mode === 'only')) return false
  return deck.pages.every(p => !blockOnPage(source, p.id) || blockOnPage(target, p.id))
}

export function canDropPlacement(project: Pick<ProjectData, 'deck'>, source: Block, target: Block) {
  return isGlxImage(source.path) && sharesPages(project, source, target)
}

export function canAnchorPlacement(project: Pick<ProjectData, 'deck' | 'canvas'>, follower: Block, target: Block) {
  if (!sharesPages(project, follower, target)) return false
  const seen = new Set([follower.id])
  let item: Block | undefined = target
  while (item?.anchorId) {
    if (seen.has(item.anchorId)) return false
    seen.add(item.id)
    const parent: string = item.anchorId
    item = project.canvas.blocks.find(b => b.id === parent)
  }
  return true
}

/** Back to front, including editor-hidden and locked placements for the layer list. */
export function blocksForPage({ canvas }: Pick<ProjectData, 'canvas'>, pageId: string) {
  const layer = (b: Block) => b.global ? b.global.layer === 'front' ? 1 : -1 : 0
  return canvas.blocks.filter(b => blockOnPage(b, pageId)).sort((a, b) => layer(a) - layer(b) || a.frame.z - b.frame.z)
}

export function blockVisibleForReader(block: Block, state?: { visibleBlockIds?: string[] } | null) {
  return !block.global && state?.visibleBlockIds ? state.visibleBlockIds.includes(block.id) : !block.initiallyHidden
}

export function initialCamera({ canvas }: Pick<ProjectData, 'canvas'>, pageId: string,
  state?: { visibleBlockIds?: string[] } | null) {
  const camera = canvas.cameras.find(c => c.pageId === pageId && c.initial)
  if (!camera?.blockId) return camera
  const shown = state === undefined ? canvas.states.find(s => s.pageId === pageId && s.initial) : state
  const target = canvas.blocks.find(b => b.id === camera.blockId)
  return target && blockOnPage(target, pageId) && blockVisibleForReader(target, shown) ? camera : undefined
}

/** A temporary presentation selection never changes the saved route or first camera. */
export function cameraRoute({ canvas }: Pick<ProjectData, 'canvas'>, routeId?: string) {
  return canvas.routes?.find(r => routeId === undefined ? r.initial : r.id === routeId)
}

/** Axis-aligned bounds of a placement rotated around its centre, in page coordinates. */
export function visualFrame({ frame, rotation }: Block): Omit<Block['frame'], 'z'> {
  if (!rotation) return frame
  const angle = rotation % 360 * Math.PI / 180
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle))
  const w = frame.w * c + frame.h * s, h = frame.h * c + frame.w * s
  return { x: frame.x + (frame.w - w) / 2, y: frame.y + (frame.h - h) / 2, w, h }
}

/** An explicit placement disambiguates a reused entry file. Older decks start at its first use. */
export function entryPage({ deck, manifest }: Pick<ProjectData, 'deck' | 'manifest'>): Page {
  return deck.pages.find(p => p.id === deck.entryPageId)
    ?? deck.pages.find(p => p.path === manifest.entry) ?? deck.pages[0]
}

// Split runs when a reorder separates members of one chapter. Each leaf owns its pages once.
export function buildToc(pages: readonly Page[]): Chapter[] {
  return chapterRuns(pages, false)
}

function chapterRuns(pages: readonly Page[], splitDirectPages: boolean): Chapter[] {
  const toc: Chapter[] = []
  for (const p of pages) {
    if (p.chapterPath && p.chapter) throw new Error('ambiguous-chapter: ' + p.id)
    const names = p.chapterPath ?? [p.chapter]
    let siblings = toc
    for (const [index, name] of names.entries()) {
      const leaf = index === names.length - 1
      let node = siblings.at(-1)
      if (!node || node.chapter !== name || (splitDirectPages && !!node.children === leaf)) {
        node = { ...(name && { chapter: name }), pageIds: [] }
        siblings.push(node)
      }
      // Preserve the order of direct pages interleaved with subchapters.
      // Anonymous leaves are page runs, never extra chapter levels.
      if (!leaf) {
        if (node.pageIds.length) node.children = [{ pageIds: node.pageIds.splice(0) }]
        siblings = node.children ??= []
      } else if (node.children) {
        const last = node.children.at(-1)
        if (last && !last.chapter) last.pageIds.push(p.id)
        else node.children.push({ pageIds: [p.id] })
      } else node.pageIds.push(p.id)
    }
  }
  return toc
}

function unique<T extends { id: string }>(values: T[]) {
  const index = new Map<string, T>()
  for (const value of values) {
    if (index.has(value.id)) throw new Error('duplicate-id: ' + value.id)
    index.set(value.id, value)
  }
  return (key: string) => {
    const item = index.get(key)
    if (!item) throw new Error('not-found: ' + key)
    return item
  }
}

export function pageRequirements(value?: Page['requires'] | null): PageRequirement[] {
  if (!value) return []
  const { additional, ...first } = value
  return [first, ...additional ?? []]
}

export function combinePageRequirements([first,...additional]: PageRequirement[]): Page['requires'] {
  return first && { ...first, ...(additional.length && {additional}) }
}

// Never widen a source-specific rule to all pages if its last source disappears.
export function projectPageRequirements(page: Page, sourceId: (id:string) => string | undefined, stateId: (id:string) => string | undefined) {
  if (!page.requires) return
  const groups = pageRequirements(page.requires).flatMap(group => {
    const from = group.from?.flatMap(id => sourceId(id) ?? [])
    const states = group.states.flatMap(id => stateId(id) ?? [])
    if (from?.length === 0 || !states.length && !group.variables?.length) return []
    return [{ ...group, states, ...(from && {from}) }]
  })
  if (groups.length) page.requires = combinePageRequirements(groups)
  else delete page.requires
}

export function retainPageRequirements(pages: Page[], states: ProjectData['canvas']['states']) {
  const available = new Set(states.map(s => s.id))
  const retained = new Set(pages.map(p => p.id))
  for (const page of pages) if (page.requires) projectPageRequirements(page,
    id => retained.has(id) ? id : undefined, id => available.has(id) ? id : undefined)
}

/** Validate cross-file invariants on a detached metadata graph. Binary values are read-only here. */
export function parseProject(input: unknown): ProjectData {
  const data = projectSchema.parse(input)
  const { manifest, deck, canvas, bindings } = data
  const getPage = unique(deck.pages)
  const getBlock = unique(canvas.blocks)
  const stepSources = canvas.blocks.some(b => b.stepSourceId) && new Map(canvas.blocks.map(b => [b.id, b]))
  const getCamera = unique(canvas.cameras)
  unique(canvas.routes ?? [])
  const getState = unique(canvas.states)
  unique(bindings.links)
  unique(bindings.trials ?? [])
  const file = sourceIndex(Object.keys(data.files))
  const source = manifest.media ? sourceIndex([...Object.keys(data.files), ...manifest.media]) : file
  manifest.entry = file(manifest.entry)
  if (deck.background?.image) deck.background.image = file(deck.background.image)
  for (const { background } of deck.sections ?? []) if (background.image) background.image = file(background.image)
  const checkTarget = (target: { pageId?: string; cameraId?: string; stateId?: string }) => {
    if (target.pageId) getPage(target.pageId)
    if (target.cameraId && getCamera(target.cameraId).pageId !== target.pageId) throw new Error('wrong-outlet-camera-page')
    if (target.stateId && getState(target.stateId).pageId !== target.pageId) throw new Error('目标状态不属于所选页面')
  }
  const checkOutlets = (items: Page['outlets']) => {
    if (!items) return
    unique(items)
    items.forEach(checkTarget)
  }
  const owners = new Map<string, boolean>([[manifest.entry, true]])
  for (const p of deck.pages) {
    p.path = file(p.path)
    if (p.nextPageId) getPage(p.nextPageId)
    for (const group of pageRequirements(p.requires)) {
      for (const source of group.from ?? [])
        if (getPage(source).id === p.id) throw new Error('来源页请选择其他页面。')
      for (const key of group.states)
        if (getState(key).pageId === p.id) throw new Error('进入本页的条件需来自其他页面。')
    }
    if (p.background?.image) p.background.image = file(p.background.image)
    checkOutlets(p.outlets)
    owners.set(p.path, true)
  }
  if (deck.entryPageId && getPage(deck.entryPageId).path !== manifest.entry) throw new Error('wrong-entry-page')
  const toc = buildToc(deck.pages)
  if (JSON.stringify(deck.toc) !== JSON.stringify(toc)) {
    // Earlier v2 documents split a mixed chapter into adjacent named runs.
    if (JSON.stringify(deck.toc) !== JSON.stringify(chapterRuns(deck.pages, true))) throw new Error('invalid-toc')
    deck.toc = toc
  }
  for (const b of canvas.blocks) {
    getPage(b.pageId)
    if (b.stepSourceId) {
      const owner = stepSources && stepSources.get(b.stepSourceId)
      if (!owner || owner === b || b.global || owner.global || owner.pageId !== b.pageId) delete b.stepSourceId
    }
    if (b.global?.pageIds) {
      b.global.pageIds = [...new Set(b.global.pageIds)]
      b.global.pageIds.forEach(getPage)
    }
    checkOutlets(b.outlets)
    b.path = source(b.path)
    if (b.officeView && !b.path.toLowerCase().endsWith('.' + b.officeView.format)) throw new Error('Office 显示范围与原件类型不符')
    if (b.onClick) {
      if (!canClickPlacement(b.path)) throw new Error('整件单击适用于图片、音视频和 Office。HTML 请在原件中编辑，或使用命名出口。')
      if (b.onClick.trigger && !isGlxImage(b.path)) throw new Error('整件双击、滑动和拖入仅适用于图片和 SVG。')
      if (b.onClick.dropBlockId && !canDropPlacement(data, b, getBlock(b.onClick.dropBlockId)))
        throw new Error('「' + (b.name ?? b.path) + '」的拖入落点应为同页其他对象，且覆盖拖动对象的适用范围。请改指或解除。')
      checkTarget(b.onClick)
    }
    if (b.anchorId && !sharesPages(data, b, getBlock(b.anchorId))) throw new Error('跟随框必须为同页其他对象，且覆盖当前对象的适用范围。')
    if (b.clip && !manifest.media?.includes(b.path) && !isMediaPath(b.path)) throw new Error('只能裁剪音视频对象')
    if (b.media && !isMediaPath(b.path)) throw new Error('播放设置仅适用于音视频对象')
    if (b.captions) b.captions = file(b.captions)
    if (owners.has(b.path) && !(owners.get(b.path) && b.shared)) throw new Error('private-source-reused')
    owners.set(b.path, b.shared)
  }
  const checked = new Set<string>()
  for (const b of canvas.blocks) {
    if (!b.anchorId || checked.has(b.id)) continue
    const path = new Set<string>()
    for (let node = b; node.anchorId && !checked.has(node.id); node = getBlock(node.anchorId)) {
      if (path.has(node.id)) throw new Error('跟随框不能形成循环。')
      path.add(node.id)
    }
    for (const item of path) checked.add(item)
  }
  const initialCameras = new Set<string>()
  for (const c of canvas.cameras) {
    getPage(c.pageId)
    if (c.initial && initialCameras.has(c.pageId)) throw new Error('multiple-initial-cameras')
    if (c.initial) initialCameras.add(c.pageId)
    if (c.blockId && !blockOnPage(getBlock(c.blockId), c.pageId)) throw new Error('wrong-camera-page')
  }
  if (canvas.routes) {
    if (canvas.routes.filter(r => r.initial).length > 1) throw new Error('只能设置一条默认路线。')
    for (const r of canvas.routes) for (const stop of r.stops) {
      const c = getCamera(stop.cameraId)
      const ids = stop.revealBlockIds
      if (!ids) continue
      if (new Set(ids).size !== ids.length) throw new Error('同一停靠点不能重复展开同一对象。')
      for (const id of ids) {
        const b = getBlock(id)
        if (id === c.blockId || b.global || b.pageId !== c.pageId) throw new Error('分步展开只能选择镜头所在页的其他本页对象。')
      }
    }
  }
  const initial = new Set<string>()
  for (const s of canvas.states) {
    if (s.background?.image) s.background.image = file(s.background.image)
    getPage(s.pageId)
    if (s.initial && initial.has(s.pageId)) throw new Error('multiple-initial-states')
    if (s.initial) initial.add(s.pageId)
    if (s.visibleBlockIds) s.visibleBlockIds = [...new Set(s.visibleBlockIds)]
    for (const key of s.visibleBlockIds ?? []) {
      if (!blockOnPage(getBlock(key), s.pageId)) throw new Error('wrong-state-page')
    }
  }
  const destinations = new Set<string>()
  for (const { from, to } of bindings.links) {
    from.path = file(from.path)
    to.path = file(to.path)
    if (from.keyColumn || from.keyValue || from.valueColumn || from.lastValue !== undefined) {
      if (!from.keyColumn || !from.keyValue || !from.valueColumn || !/\.xlsx$/i.test(from.path) ||
        !directCell(from.field) || !/\.(?:html?|svg|json|[cm]?js)$/i.test(to.path))
        throw new Error('业务键联动需要工作簿单元格、键列、键值、取值列和可定位的文本字段。')
    }
    if ((to.prefix || to.suffix) && !/\.(?:html?|svg|json|[cm]?js)$/i.test(to.path)) throw new Error('前后缀仅适用于网页、SVG、JSON 和脚本记录字段')
    if (/\.xlsx$/i.test(from.path) && directCell(from.field) && (!from.sheet || from.offset))
      throw new Error('单元格来源需要工作表名称，偏移只适用于具名区域。')
    if (from.wordTarget && (!/\.docx$/i.test(from.path) || from.wordTarget.kind === 'field' && from.wordTarget.id !== from.field))
      throw new Error('Word 来源需要对应的文稿和一致的字段标识。')
    const destination = JSON.stringify([to.path, to.field])
    if (destinations.has(destination)) throw new Error('ambiguous-binding-target: ' + to.field)
    destinations.add(destination)
  }
  for (const group of bindings.scheduleGroups ?? []) group.path = file(group.path)
  const histories = new Set<string>()
  for (const item of bindings.workbookMoves ?? []) {
    item.path = file(item.path)
    if (histories.has(item.path)) throw new Error('duplicate-workbook-history')
    histories.add(item.path)
  }
  let pageNames: Map<string, string> | undefined
  for (const item of [...bindings.publicCells ?? [], ...bindings.trials ?? []]) {
    if (!item.frozen) item.path = file(item.path)
    if (item.pages) item.pages = [...new Set(item.pages.map(file))]
    const order = item.transferOrder
    if (typeof order === 'number') {
      // Older transfers recorded one rank for all pages copied with this row.
      item.transferOrder = Object.fromEntries((item.pages ?? []).map(page => [page, order || 1]))
    } else if (order) {
      // A partial delivery can omit an original page without removing the
      // reading from other pages. Its priority never grants access.
      pageNames ??= new Map(Object.keys(data.files).map(path => [pathKey(path), path]))
      item.transferOrder = Object.fromEntries(Object.entries(order).flatMap(([page, rank]) => {
        const actual = pageNames!.get(pathKey(page))
        return actual ? [[actual, rank]] : []
      }))
    }
  }
  const sheets = new Set<string>()
  for (const trial of bindings.trials ?? []) {
    const key = JSON.stringify([trial.path, trial.sheet.toUpperCase()])
    if (sheets.has(key)) throw new Error('multiple-trials-per-sheet')
    sheets.add(key)
    if (new Set(trial.outputs).size !== trial.outputs.length) throw new Error('duplicate-trial-output')
  }
  return data
}

const names = Object.keys(projectDocumentSchemas) as DocumentName[]
const fileName = (name: DocumentName) => '.guoling/' + name + '.json'

export function serializeProjectDocuments(project: ProjectData): Record<string, string> {
  const value = parseProject(project)
  return Object.fromEntries(names.map(name => [fileName(name), JSON.stringify(value[name])]))
}

export function parseProjectDocuments(documents: Record<string, string>, files: ProjectData['files']) {
  const entries = names.map(name => {
    const path = fileName(name)
    if (!Object.hasOwn(documents, path)) throw new Error('missing-document: ' + path)
    try { return [name, JSON.parse(documents[path])] }
    catch { throw new Error('invalid-json: ' + path) }
  })
  return parseProject({ ...Object.fromEntries(entries), files })
}

/** A clip can keep a JPEG or a local narration on its placement. They
 * remain available to the player without entering a text tool response. */
function describeBlock(block: Block) {
  const media = block.media
  if (!media?.poster && !media?.timeline?.audio?.dub && !media?.timeline?.sources) return block
  const { poster, timeline, ...settings } = media
  const dub = timeline?.audio?.dub
  const tracks = timeline && {
    ...timeline,
    ...(timeline.sources && { sources: Object.fromEntries(Object.entries(timeline.sources)
      .map(([id, { name, duration }]) => [id, { name, duration }])) }),
    ...(dub && { audio: { ...timeline.audio, dub: { name: dub.name, start: dub.start, volume: dub.volume } } }),
  }
  return { ...block, media: { ...settings, ...(poster && { hasPoster: true }), ...(tracks && { timeline: tracks }) } }
}

/** Pass only the requested relationships through file.read, never contents or media bytes. */
export function readProjectSection<K extends Exclude<DocumentName, 'manifest'>>(data: ProjectData, section: K) {
  if (section !== 'deck' && section !== 'canvas' && section !== 'bindings') throw new Error('invalid-section')
  if (section === 'canvas') return structuredClone({ ...data.canvas, blocks: data.canvas.blocks.map(describeBlock) })
  return structuredClone(data[section])
}

export function hasReaderExercise(project: ProjectData) {
  return [...project.deck.pages, ...project.canvas.blocks].some(({ path }) => {
    const file = project.files[path]
    return typeof file === 'string' && file.includes('<form class="exercise" data-kind=')
  })
}

export function projectSummary(data: ProjectData, revision: number, pageId = data.deck.pages[0].id, selection: string[] = []) {
  const { deck, canvas } = data
  const current = deck.pages.find(p => p.id === pageId)
  if (!current) throw new Error('not-found: ' + pageId)
  const blocks = blocksForPage(data, pageId)
  return structuredClone({
    revision, pages: deck.pages.map(({ id, title, path }) => ({ id, title, path })),
    pageId, width: current.width, height: current.height, blocks: blocks.map(describeBlock),
    selection: selection.filter(key => blocks.some(b => b.id === key)),
    cameras: canvas.cameras.filter(c => c.pageId === pageId),
    ...(canvas.routes && { routes: canvas.routes }),
    states: canvas.states.filter(s => s.pageId === pageId).map(({ id, name }) => ({ id, name })),
  })
}
