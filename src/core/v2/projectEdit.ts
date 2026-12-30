import { isDeepStrictEqual } from 'node:util'
import { posix } from 'node:path'
import { z } from 'zod'
import {
  binding, block, blockOnPage, blockPatch, blocksForPage, buildToc, camera, cameraPatch, deckSchema, id, pageRequirements,
  isMediaPath, mediaClip, outletTarget, page, pageBackground, parseProject, publishedCells, retainPageRequirements, route, sourcePath, state,
  updatedBindingSource, visualFrame, type ProjectData,
} from './guolingProject'
import { followAnchors, redirectPlacement } from './placementCopies'
import { chapterRuns, regroupBackgrounds } from './chapterOperations'
import { commonGroups, copiedGroups, groupPath, moveGroups, setGroupPath } from './placementGroups'
import { assertSourcePath, pathKey } from './projectPaths'
import { copyHtmlSource, extractHtmlSource } from './htmlLocation'
import { updateSharedPageSources } from './sharedPageEdit'
import { rebindSharedPages } from './sharedPageRebind'

const object = z.strictObject
const index = z.int().nonnegative()
const size = z.number().positive()
type Page = z.output<typeof page>
type Block = ProjectData['canvas']['blocks'][number]
const chapterPath = z.array(id).describe('Full chapter path, [] to ungroup.')
const pagePatch = page.omit({ id: true, path: true, outlets: true }).extend({
  chapterPath, nextPageId: id.nullable(), background: pageBackground.nullable(),
  requires: page.shape.requires.nullable(),
  demo: page.shape.demo.nullable(),
  transition: page.shape.transition.nullable(), flowPosition: page.shape.flowPosition.nullable(), thumbnail: page.shape.thumbnail.nullable(),
}).partial()
  .refine(p => !p.chapter || !p.chapterPath, 'ambiguous-chapter')

// Extract an exact UTF-16 range of the observed original. Only the source workspace
// holds the resulting HTML. There is no general-purpose text writer in project.edit.
const extraction = object({ fromPageId: id, modulePath: sourcePath, start: index, end: index })
const operation = z.discriminatedUnion('op', [
  object({ op: z.literal('page.add'), page, index: index.optional() }),
  object({ op: z.literal('page.move'), pageId: id, index, chapterPath: chapterPath.optional() }),
  object({ op: z.literal('page.duplicate'), pageId: id, newPageId: id, path: sourcePath }),
  object({ op: z.literal('page.remove'), pageId: id, redirect: z.record(z.string(), id).optional() }),
  object({ op: z.literal('page.update'), pageId: id, patch: pagePatch, showToc: z.boolean().optional(),
    mix: deckSchema.shape.mix.nullable(),
    variables: deckSchema.shape.variables.nullable(),
    palette: deckSchema.shape.palette.nullable(),
    sectionBackground: object({ depth: z.int().positive(), background: pageBackground.nullable() }).optional(),
    teacher: deckSchema.shape.teacher.nullable(),
    showControls: z.boolean().optional(), entry: z.literal(true).optional(), navigation: deckSchema.shape.navigation,
    projectTitle: id.optional(), projectBackground: pageBackground.nullable().optional(), scaleContent: z.boolean().optional(),
    scaleGlobal: z.boolean().optional().describe('When scaling content include global placements owned by this page, once per placement.') }),
  object({ op: z.literal('outlet.set'), pageId: id, blockId: id.optional(), id, target: outletTarget.nullable() }),
  object({ op: z.literal('block.place'), block }),
  object({ op: z.literal('block.update'), blockId: id, patch: blockPatch }),
  object({ op: z.literal('block.move'), blockId: id, x: z.number(), y: z.number(), z: z.int().optional(), pageId: id.optional() }),
  object({ op: z.literal('block.resize'), blockId: id, w: size, h: size }),
  object({ op: z.literal('block.trim'), blockId: id, clip: mediaClip.nullable().describe('Set playback range or null to restore the full original.') }),
  object({ op: z.literal('block.group'), blockIds: z.array(id).min(2), groupId: id }),
  object({ op: z.literal('block.ungroup'), groupId: id, pageId: id }),
  object({ op: z.literal('block.duplicate'), blockId: id, newBlockId: id, copyPath: sourcePath.optional(), stepLocal: z.boolean().optional() }),
  object({ op: z.literal('block.copy'), copies: z.array(object({ blockId: id, newBlockId: id })).min(1),
    dx: z.number().default(24), dy: z.number().default(24), pageId: id.optional() }),
  object({ op: z.literal('block.remove'), blockId: id }),
  object({ op: z.literal('camera.add'), camera }),
  object({ op: z.literal('camera.update'), cameraId: id, patch: cameraPatch, index: index.optional() }),
  object({ op: z.literal('camera.remove'), cameraId: id }),
  object({ op: z.literal('route.set'), id, route: route.omit({ id: true }).nullable() }),
  object({ op: z.literal('state.add'), state }),
  object({ op: z.literal('state.update'), stateId: id, patch: state.extend({ background: pageBackground.nullable() }).omit({ id: true, pageId: true }).partial() }),
  object({ op: z.literal('state.remove'), stateId: id }),
  publishedCells.pick({ path: true, sheet: true, cells: true, pages: true, aliases: true, sheetAlias: true, figureId: true, readingOrigin: true })
    .extend({ op: z.literal('workbook.publish') }),
  object({ op: z.literal('binding.link'), binding }),
  object({ op: z.literal('binding.unlink'), bindingId: id }),
  object({ op: z.literal('binding.update'), bindingId: id, patch: binding.omit({ id: true }).partial() }),
])
export const projectEditInputSchema = object({
  project: z.string().min(1).optional().describe('多个 GLX 时必填，使用目标工程的文档句柄、documentId 或已打开的路径。'),
  operationId: id, expectedRevision: index, operations: z.array(operation).min(1),
  fileMutations: z.array(extraction).min(1).optional(),
})
export type ProjectEditInput = z.input<typeof projectEditInputSchema>
export const projectEditJSONSchema = z.toJSONSchema(projectEditInputSchema, { io: 'input', reused: 'ref' })
type Operation = z.output<typeof operation>

function find<T extends { id: string }>(items: T[], key: string): T {
  const item = items.find(value => value.id === key)
  if (!item) throw new Error(`not-found: ${key}`)
  return item
}

function remove<T extends { id: string }>(items: T[], key: string) {
  const item = find(items, key)
  items.splice(items.indexOf(item), 1)
  return item
}

function insert(pages: Page[], at: number, value: Page) {
  if (at > pages.length) throw new Error('invalid-page-index')
  pages.splice(at, 0, value)
}

function setChapter(page: Page, path: string[]) {
  delete page.chapter
  if (path.length) page.chapterPath = path
  else delete page.chapterPath
}

export { chapterOperations, type ChapterAction } from './chapterOperations'

export function sourceEditor({ files, bindings }: ProjectData) {
  const existing = new Map(Object.keys(files).map(path => [pathKey(path), path]))
  function create(path: string, value: string | Uint8Array) {
    assertSourcePath(path)
    const key = pathKey(path)
    if (existing.has(key)) throw new Error('source-exists: ' + path)
    existing.set(key, path)
    files[path] = value
  }
  function copy(from: string, to: string) {
    const source = existing.get(pathKey(from))
    if (!source) throw new Error('missing-source: ' + from)
    // A byte copy is not a format conversion. In particular, never feed a
    // workbook to an inline image encoder under a new filename.
    if (posix.extname(source).toLowerCase() !== posix.extname(to).toLowerCase()) throw new Error('copy-format-mismatch')
    create(to, structuredClone(copyHtmlSource(files[source], source, to)))
    // Duplicate only the explicit public view. The independent book has
    // no incoming or outgoing live edits and no implicit sheet-wide grant.
    const views = bindings.publicCells?.filter(item => pathKey(item.path) === pathKey(source))
    if (views?.length) bindings.publicCells!.push(...views.map(view => ({ ...structuredClone(view), path: to })))
  }
  // A page and its private web layers keep reading the same workbook.
  // Clipboard transfers decide separately which readings travel or freeze.
  function copyView(from: string, to: string) {
    copy(from, to)
    // Incoming fields follow the new view. Consumers of the original still read the original.
    for (const link of bindings.links.filter(item => item.to.path === from)) {
      bindings.links.push({ ...structuredClone(link), id: crypto.randomUUID(), to: { ...link.to, path: to } })
    }
    for (const view of [...bindings.publicCells ?? [], ...bindings.trials ?? []]) {
      if (view.pages?.includes(from)) view.pages.push(to)
      const order = view.transferOrder
      if (typeof order === 'object' && order[from]) order[to] = order[from]
    }
  }
  return { create, copy, copyView }
}

type Sources = ReturnType<typeof sourceEditor>

export const copiedPageItemId = (newPageId: string, itemId: string) => `${newPageId}:${itemId}`

function duplicateBlock(copyFile: Sources['copy'], source: Block, newId: string, copyPath?: string) {
  const copy = { ...structuredClone(source), id: newId }
  if (!source.shared || copyPath) {
    copy.path = copyPath ?? source.path.replace(/[^/]+$/, name => `${encodeURIComponent(newId)}-${name}`)
    copyFile(source.path, copy.path)
    copy.shared = false
  }
  return copy
}

type LayoutChanges = { blockIds: Set<string>, pageIds: Set<string>, removedInitials: Set<string> }

type Rect = Omit<Block['frame'], 'z'>

function rememberSourceSize(b: Block) {
  if (b.fit === 'scale') {
    b.sourceWidth ??= b.frame.w
    b.sourceHeight ??= b.frame.h
  }
}

// Keep only the baseline of each independently restorable coordinate. The
// live frame, including later changes on the other axes, remains authoritative.
function setFrame(b: Block, patch: Partial<Rect>) {
  for (const axis of ['x', 'y', 'w', 'h'] as const) {
    const value = patch[axis]
    if (value === undefined || value === b.frame[axis]) continue
    const original = b.adjusted ??= {}
    if (original[axis] === value) delete original[axis]
    else original[axis] ??= b.frame[axis]
    b.frame[axis] = value
  }
  if (b.adjusted && !Object.keys(b.adjusted).length) delete b.adjusted
}

// Global placements have one frame even when shown on several pages. Only
// their owning page supplies the source dimensions in a multi-page resize.
function fittedBlocks(blocks: Block[], pageId: string, scaleGlobal = false) {
  return blocks.filter(b => b.pageId === pageId && (!b.global || scaleGlobal))
}

function fitPage({ canvas }: ProjectData, page: Page, width: number, height: number, scaleGlobal: boolean | undefined, changes: LayoutChanges) {
  const ratio = Math.min(page.width / width, page.height / height)
  const dx = (page.width - width * ratio) / 2, dy = (page.height - height * ratio) / 2
  const scale = (f: Partial<Rect>) => {
    if (f.x !== undefined) f.x = f.x * ratio + dx
    if (f.y !== undefined) f.y = f.y * ratio + dy
    if (f.w !== undefined) f.w *= ratio
    if (f.h !== undefined) f.h *= ratio
  }
  for (const b of fittedBlocks(canvas.blocks, page.id, scaleGlobal)) {
    rememberSourceSize(b)
    scale(b.frame)
    if (b.adjusted) scale(b.adjusted)
    if (b.global) changes.blockIds.add(b.id)
  }
  for (const c of canvas.cameras) if (c.pageId === page.id && c.viewport) scale(c.viewport)
}

function updateBlock({ canvas }: ProjectData, b: Block, patch: z.output<typeof blockPatch>) {
  if (patch.pageId !== undefined && (!b.global || patch.global !== null)) throw new Error('仅恢复全局对象为本页对象时可更换归属页')
  if (patch.path && !(isMediaPath(b.path) && isMediaPath(patch.path) || /\.svg$/i.test(b.path) && /\.svg$/i.test(patch.path)))
    throw new Error('仅可替换音视频来源，或将 SVG 改指另一份 SVG。')
  if (patch.captions && !isMediaPath(patch.path ?? b.path)) throw new Error('字幕只能添加到音视频。')
  if (patch.onClick && patch.onClick.disabled === undefined && b.onClick?.disabled) patch.onClick.disabled = true
  if (patch.groupId !== undefined && patch.groupId !== b.groupId) delete b.subgroups
  for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
    if (patch[key] === null) delete b[key]
    else if (patch[key] !== undefined) Object.assign(b, { [key]: patch[key] })
  }
  rememberSourceSize(b)
  if (patch.global !== undefined) detachOutOfScope(canvas, b)
}

function detachOutOfScope(canvas: ProjectData['canvas'], b: Block) {
  // A camera on a page that no longer includes this placement keeps its view
  // and incoming links, without continuing to follow an absent object.
  for (const c of canvas.cameras) if (c.blockId === b.id && !blockOnPage(b, c.pageId)) {
    const { x, y, w, h } = visualFrame(b)
    c.viewport = { x, y, w, h }
    delete c.blockId
    delete c.follow
  }
  for (const s of canvas.states) if (s.visibleBlockIds && !blockOnPage(b, s.pageId)) {
    s.visibleBlockIds = s.visibleBlockIds.filter(id => id !== b.id)
  }
}

type RemovesTarget = Extract<Operation, { op: 'page.remove' | 'camera.remove' | 'block.remove' | 'state.remove' }>

function routeChanges({ canvas }: ProjectData, op: Operation) {
  if (!canvas.routes?.length) return []
  const ids = new Set<string>()
  let removeReveal: string | undefined
  switch (op.op) {
    case 'page.remove':
      for (const c of canvas.cameras) if (c.pageId === op.pageId) ids.add(c.id)
      break
    case 'camera.remove': ids.add(op.cameraId); break
    case 'block.remove':
      for (const c of canvas.cameras) if (c.blockId === op.blockId) ids.add(c.id)
      removeReveal = op.blockId
      break
    case 'camera.update': removeReveal = op.patch.blockId; break
    case 'block.update': if (op.patch.global) removeReveal = op.blockId; break
    case 'block.move':
      if (op.pageId && canvas.blocks.find(b => b.id === op.blockId)?.pageId !== op.pageId) removeReveal = op.blockId
      break
  }
  if (!ids.size && !removeReveal) return []
  const removeFrom = (cameraId: string) => op.op !== 'camera.update' || op.cameraId === cameraId
  return canvas.routes.filter(r => r.stops.some(s => ids.has(s.cameraId) ||
    removeReveal && removeFrom(s.cameraId) && s.revealBlockIds?.includes(removeReveal))).map(route => {
    const remaining = route.stops.filter(s => !ids.has(s.cameraId)).map(stop => {
      if (!removeReveal || !removeFrom(stop.cameraId) || !stop.revealBlockIds?.includes(removeReveal)) return stop
      const { revealBlockIds, ...rest } = stop
      const keep = revealBlockIds.filter(id => id !== removeReveal)
      return keep.length ? { ...rest, revealBlockIds: keep } : rest
    })
    return { route, remaining }
  })
}

// Deleting a block also deletes cameras attached to it. Use exactly the same
// incoming relations for conflict detection and for removing those links.
function incoming(data: ProjectData, op: RemovesTarget) {
  const attached = new Set(op.op === 'block.remove'
    ? data.canvas.cameras.filter(c => c.blockId === op.blockId).map(c => c.id) : [])
  const affected = (link: { pageId?: string; cameraId?: string; stateId?: string }) =>
    op.op === 'page.remove' ? link.pageId === op.pageId
      : op.op === 'state.remove' ? link.stateId === op.stateId
      : op.op === 'camera.remove' ? link.cameraId === op.cameraId : !!link.cameraId && attached.has(link.cameraId)
  return [...data.deck.pages, ...data.canvas.blocks].flatMap(owner => {
    const links = owner.outlets?.filter(affected)
    const action = 'onClick' in owner ? owner.onClick : undefined
    const click = action && (affected(action) || op.op === 'block.remove' && action.dropBlockId === op.blockId)
      ? action : undefined
    return links?.length || click ? [{ owner, links, click }] : []
  })
}

function clearInitialCamera(cameras: ProjectData['canvas']['cameras'], pageId: string) {
  const previous = cameras.find(c => c.pageId === pageId && c.initial)
  if (previous) delete previous.initial
}

function apply(data: ProjectData, op: Operation, changes: LayoutChanges, sources: Sources) {
  const { deck: { pages }, canvas, bindings: { links } } = data
  const { blocks, cameras, states } = canvas
  for (const { route, remaining } of routeChanges(data, op)) route.stops = remaining
  if (op.op === 'page.remove' || op.op === 'camera.remove' || op.op === 'block.remove' || op.op === 'state.remove') {
    for (const { owner, links, click } of incoming(data, op)) {
      if (links?.length) {
        owner.outlets = owner.outlets!.filter(link => !links.includes(link))
        if (!owner.outlets.length) delete owner.outlets
      }
      if (click && 'onClick' in owner) {
        // Losing the drop zone removes the gesture, never turn it into a click.
        if (click.emphasis && !(op.op === 'block.remove' && click.dropBlockId === op.blockId)) {
          delete click.pageId
          delete click.cameraId
          delete click.stateId
        } else delete owner.onClick
      }
    }
  }
  switch (op.op) {
    case 'page.add': {
      // A single batch can replace the entire deck. Its global placements
      // survive the interval between removing the last page and adding a new one.
      if (!pages.length) for (const b of blocks) if (b.global) b.pageId = op.page.id
      return insert(pages, op.index ?? pages.length, op.page)
    }
    case 'page.move': {
      const target = remove(pages, op.pageId)
      if (op.chapterPath) setChapter(target, op.chapterPath)
      return insert(pages, op.index, target)
    }
    case 'page.update': {
      const target = find(pages, op.pageId)
      const { width, height } = target
      const { chapterPath, nextPageId, background, requires, transition, flowPosition, thumbnail, demo, ...fields } = op.patch
      if (demo === null) delete target.demo
      else if (demo) target.demo = demo
      if (fields.chapter) delete target.chapterPath
      if (chapterPath) setChapter(target, chapterPath)
      if (nextPageId === null) delete target.nextPageId
      else if (nextPageId) target.nextPageId = nextPageId
      if (op.showToc !== undefined) data.deck.showToc = op.showToc
      if (op.showControls !== undefined) data.deck.showControls = op.showControls
      if (op.mix === null) delete data.deck.mix
      else if (op.mix) data.deck.mix = op.mix
      if (op.variables === null) delete data.deck.variables
      else if (op.variables) data.deck.variables = op.variables
      if (op.teacher === null) delete data.deck.teacher
      else if (op.teacher) data.deck.teacher = op.teacher
      if (op.navigation) data.deck.navigation = op.navigation
      if (background === null) delete target.background
      else if (background) target.background = background
      if (transition === null) delete target.transition
      else if (transition) target.transition = transition
      if (requires === null) delete target.requires
      else if (requires) target.requires = requires
      if (flowPosition === null) delete target.flowPosition
      else if (flowPosition) target.flowPosition = flowPosition
      if (thumbnail === null) delete target.thumbnail
      else if (thumbnail) {
        if (thumbnail.kind === 'state' && find(states, thumbnail.id).pageId !== target.id) throw new Error('缩略图状态不属于本页')
        target.thumbnail = thumbnail
      }
      if (op.projectTitle !== undefined) data.manifest.title = op.projectTitle
      if (op.projectBackground === null) delete data.deck.background
      else if (op.projectBackground) data.deck.background = op.projectBackground
      if (op.palette === null) delete data.deck.palette
      else if (op.palette) data.deck.palette = op.palette
      if (op.sectionBackground) {
        const { depth, background } = op.sectionBackground
        const run = chapterRuns(buildToc(pages)).find(s => s.depth === depth && s.pageIds.includes(target.id))
        if (!run) throw new Error('所选章节已变化。')
        const sections = (data.deck.sections ?? []).filter(s => s.depth !== depth || !s.pageIds.includes(target.id))
        if (background) sections.push({ ...run, background })
        if (sections.length) data.deck.sections = sections
        else delete data.deck.sections
      }
      if (op.entry) {
        data.manifest.entry = target.path
        data.deck.entryPageId = target.id
      }
      Object.assign(target, fields)
      if (target.width !== width || target.height !== height) {
        if (op.scaleContent) fitPage(data, target, width, height, op.scaleGlobal, changes)
        changes.pageIds.add(op.pageId)
      }
      break
    }
    case 'page.remove': {
      const removed = remove(pages, op.pageId)
      const teacher = data.deck.teacher
      if (teacher?.pages) {
        teacher.pages = teacher.pages.filter(id => id !== removed.id)
        if (!teacher.pages.length) delete data.deck.teacher
      }
      for (const p of pages) if (p.nextPageId === removed.id) delete p.nextPageId
      canvas.blocks = blocks.filter(b => {
        if (!b.global) return b.pageId !== op.pageId
        if (b.global.pageIds) b.global.pageIds = b.global.pageIds.filter(id => id !== op.pageId)
        if (b.pageId === op.pageId && pages.length) b.pageId = (pages.find(p => blockOnPage(b, p.id)) ?? pages[0]).id
        return true
      })
      canvas.cameras = cameras.filter(c => c.pageId !== op.pageId)
      canvas.states = states.filter(s => s.pageId !== op.pageId)
      retainPageRequirements(pages, canvas.states)
      break
    }
    case 'page.duplicate': {
      const original = find(pages, op.pageId)
      if (!original.view) sources.copyView(original.path, op.path)
      const localId = (key: string) => copiedPageItemId(op.newPageId, key)
      const redirectLocal = (owner: Pick<Block, 'outlets' | 'onClick'>) => {
        const links = [...(owner.outlets ?? []), ...(owner.onClick ? [owner.onClick] : [])]
        for (const link of links) if (link.pageId === op.pageId) {
          link.pageId = op.newPageId
          if (link.cameraId) link.cameraId = localId(link.cameraId)
          if (link.stateId) link.stateId = localId(link.stateId)
        }
      }
      const twin = { ...structuredClone(original), id: op.newPageId, path: original.view ? original.path : op.path }
      delete twin.flowPosition
      if (twin.thumbnail?.kind === 'state') twin.thumbnail.id = localId(twin.thumbnail.id)
      redirectLocal(twin)
      if (twin.nextPageId === original.id) twin.nextPageId = twin.id
      insert(pages, pages.indexOf(original) + 1, twin)
      const enabled = data.deck.teacher?.pages
      if (enabled?.includes(original.id)) enabled.push(twin.id)
      changes.pageIds.add(op.newPageId)
      const localControl = (item: { id: string; sourceIds?: string[] }) => ({
        id: localId(item.id), pageId: op.newPageId, sourceIds: [item.id, ...item.sourceIds ?? []],
      })
      // Global content keeps a single placement. Copy membership, not the media.
      const localBlocks = new Set(blocks.filter(b => !b.global && b.pageId === op.pageId).map(b => b.id))
      const copiedId = (blockId: string) => localBlocks.has(blockId) ? localId(blockId) : blockId
      for (const b of [...blocks]) {
        if (b.global) {
          if (b.global.pageIds?.includes(op.pageId)) b.global.pageIds.push(op.newPageId)
          continue
        }
        if (b.pageId !== op.pageId) continue
        const copy = duplicateBlock(sources.copyView, b, localId(b.id))
        setGroupPath(copy, groupPath(b).map(localId))
        redirectLocal(copy)
        redirectPlacement(copy, copiedId)
        blocks.push({ ...copy, pageId: op.newPageId })
      }
      for (const c of cameras.filter(c => c.pageId === op.pageId)) {
        cameras.push({ ...structuredClone(c), ...localControl(c), ...(c.blockId && { blockId: copiedId(c.blockId) }) })
      }
      for (const s of states.filter(s => s.pageId === op.pageId)) {
        states.push({ ...structuredClone(s), ...localControl(s),
          ...(s.visibleBlockIds && { visibleBlockIds: s.visibleBlockIds.map(copiedId) }) })
      }
      break
    }
    case 'outlet.set': {
      const owner = op.blockId ? find(blocks, op.blockId) : find(pages, op.pageId)
      if ('pageId' in owner && owner.pageId !== op.pageId && !blockOnPage(owner, find(pages, op.pageId).id)) {
        throw new Error('wrong-outlet-block-page')
      }
      if (op.target === null) {
        remove(owner.outlets ?? [], op.id)
        if (!owner.outlets?.length) delete owner.outlets
      } else {
        const list = owner.outlets ??= []
        const index = list.findIndex(link => link.id === op.id)
        const link = { id: op.id, ...op.target }
        if (link.disabled === undefined && list[index]?.disabled) link.disabled = true
        list[index < 0 ? list.length : index] = link
      }
      break
    }
    case 'block.place':
      rememberSourceSize(op.block)
      blocks.push(op.block)
      changes.blockIds.add(op.block.id)
      break
    case 'block.update':
      updateBlock(data, find(blocks, op.blockId), op.patch)
      if (op.patch.global !== undefined || op.patch.rotation !== undefined) changes.blockIds.add(op.blockId)
      break
    case 'block.move': {
      const b = find(blocks, op.blockId)
      if (op.pageId && op.pageId !== b.pageId) {
        if (b.global) throw new Error('跨页剪切前，请先将全局对象改为本页对象。')
        b.pageId = find(pages, op.pageId).id
        detachOutOfScope(canvas, b)
      }
      setFrame(b, { x: op.x, y: op.y })
      if (op.z !== undefined) b.frame.z = op.z
      changes.blockIds.add(op.blockId)
      break
    }
    case 'block.resize': {
      const b = find(blocks, op.blockId)
      rememberSourceSize(b)
      setFrame(b, { w: op.w, h: op.h })
      changes.blockIds.add(op.blockId)
      break
    }
    case 'block.trim': {
      const item = find(blocks, op.blockId)
      if (op.clip && (op.clip.start > 0 || op.clip.end !== undefined)) item.clip = op.clip
      else delete item.clip
      changes.blockIds.add(op.blockId)
      break
    }
    case 'block.group': {
      if (new Set(op.blockIds).size !== op.blockIds.length) throw new Error('duplicate-group-member')
      const members = op.blockIds.map(key => find(blocks, key))
      const host = pages.find(page => members.every(b => blockOnPage(b, page.id)))
      if (!host) throw new Error('cross-page-group')
      const destination = [...commonGroups(members).filter(id => id !== op.groupId), op.groupId]
      const all = blocks.filter(b => blockOnPage(b, host.id))
      for (const { block, path } of moveGroups(all, members, destination)) setGroupPath(block, path)
      break
    }
    case 'block.ungroup': {
      const page = find(pages, op.pageId)
      const group = blocks.filter(b => blockOnPage(b, page.id) && groupPath(b).includes(op.groupId))
      if (!group.length) throw new Error('group-not-found')
      for (const b of group) setGroupPath(b, groupPath(b).filter(id => id !== op.groupId))
      break
    }
    case 'block.duplicate': {
      const original = find(blocks, op.blockId)
      const copy = duplicateBlock(sources.copyView, original, op.newBlockId, op.copyPath)
      if (op.stepLocal) {
        // Tied z values use document order. Keep the same paint slot without
        // moving any sibling, including locked objects on other steps.
        copy.stepSourceId = original.stepSourceId ?? original.id
        copy.initiallyHidden = true
        blocks.splice(blocks.indexOf(original) + 1, 0, copy)
      } else {
        delete copy.stepSourceId
        blocks.push(copy)
      }
      changes.blockIds.add(op.newBlockId)
      break
    }
    case 'block.copy': {
      const ids = new Map(op.copies.map(({ blockId, newBlockId }) => [blockId, newBlockId]))
      if (ids.size !== op.copies.length) throw new Error('duplicate-copy-member')
      const originals = blocks.filter(b => ids.has(b.id))
      if (originals.length !== ids.size) throw new Error('找不到待复制的对象。')
      const targetPageId = op.pageId ? find(pages, op.pageId).id : undefined
      const usedNames = new Set(blocks.flatMap(groupPath))
      const copiedPath = copiedGroups(originals, (group, b) => {
        const base = /^[0-9a-f]{8}-/i.test(group) ? ids.get(b.id)! : group + ' 副本'
        let name = base
        for (let i = 2; usedNames.has(name); i++) name = base + ' ' + i
        usedNames.add(name)
        return name
      })
      for (const original of originals) {
        const copy = duplicateBlock(sources.copy, original, ids.get(original.id)!)
        if (copy.stepSourceId && !ids.has(copy.stepSourceId)) delete copy.stepSourceId
        redirectPlacement(copy, id => ids.get(id) ?? id)
        if (targetPageId) {
          copy.pageId = targetPageId
          delete copy.global
        }
        copy.frame.x += op.dx
        copy.frame.y += op.dy
        if (copy.adjusted?.x !== undefined) copy.adjusted.x += op.dx
        if (copy.adjusted?.y !== undefined) copy.adjusted.y += op.dy
        setGroupPath(copy, copiedPath(original))
        blocks.push(copy)
        changes.blockIds.add(copy.id)
      }
      for (const s of states) if (s.visibleBlockIds && (!op.pageId || s.pageId === op.pageId)) {
        for (const key of [...s.visibleBlockIds]) if (ids.has(key)) s.visibleBlockIds.push(ids.get(key)!)
      }
      break
    }
    case 'block.remove':
      remove(blocks, op.blockId)
      for (const b of blocks) if (b.anchorId === op.blockId) delete b.anchorId
      canvas.cameras = cameras.filter(c => c.blockId !== op.blockId)
      for (const s of states) if (s.visibleBlockIds) s.visibleBlockIds = s.visibleBlockIds.filter(id => id !== op.blockId)
      break
    case 'camera.add': {
      if (op.camera.initial) clearInitialCamera(cameras, op.camera.pageId)
      cameras.push(op.camera)
      break
    }
    case 'camera.update': {
      const target = find(cameras, op.cameraId)
      if (op.patch.initial) clearInitialCamera(cameras, target.pageId)
      if (op.patch.blockId) delete target.viewport
      if (op.patch.viewport) delete target.blockId
      if (op.patch.viewport || op.patch.blockId) delete target.follow
      Object.assign(target, op.patch)
      if (op.index !== undefined) {
        if (op.index >= cameras.length) throw new Error('invalid-camera-index')
        cameras.splice(cameras.indexOf(target), 1)
        cameras.splice(op.index, 0, target)
      }
      break
    }
    case 'camera.remove': remove(cameras, op.cameraId); break
    case 'route.set': {
      if (!op.route) {
        remove(canvas.routes ?? [], op.id)
        if (!canvas.routes?.length) delete canvas.routes
        break
      }
      const routes = canvas.routes ??= []
      const index = routes.findIndex(r => r.id === op.id)
      if (op.route.initial) for (const r of routes) delete r.initial
      routes[index < 0 ? routes.length : index] = { id: op.id, ...op.route }
      break
    }
    case 'state.add': states.push(op.state); break
    case 'state.update': {
      const target = find(states, op.stateId)
      const { background, ...fields } = op.patch
      Object.assign(target, fields)
      if (background === null) delete target.background
      else if (background) target.background = background
      break
    }
    case 'state.remove': {
      const removed = remove(states, op.stateId)
      retainPageRequirements(pages, states)
      const owner = find(pages, removed.pageId)
      if (owner.thumbnail?.kind === 'state' && owner.thumbnail.id === removed.id) delete owner.thumbnail
      if (removed.initial) changes.removedInitials.add(removed.pageId)
      break
    }
    case 'workbook.publish': {
      const { path, sheet } = op
      if (op.pages?.length === 0) break
      const views = data.bindings.publicCells ??= []
      const added = new Set(op.cells)
      for (const view of views) {
        if (pathKey(view.path) !== pathKey(path) || view.sheet !== sheet) continue
        // A chart owns its own source even if other pages already read these cells.
        if (op.figureId && view.figureId !== op.figureId) continue
        const pages = view.pages?.map(pathKey)
        if (!pages || op.pages?.every(item => pages.includes(pathKey(item)))) {
          for (const cell of view.cells) added.delete(cell)
        }
      }
      if (added.size) {
        const aliases = Object.fromEntries(Object.entries(op.aliases ?? {}).filter(([key]) => added.has(key)))
        views.push({ path, sheet, cells: [...added], ...(op.pages && { pages: op.pages }), ...(op.figureId && { figureId: op.figureId }),
          ...(op.sheetAlias && { sheetAlias: op.sheetAlias }), ...(op.readingOrigin && { readingOrigin: op.readingOrigin }),
          ...(Object.keys(aliases).length && { aliases }) })
      }
      break
    }
    case 'binding.link': links.push(op.binding); break
    case 'binding.unlink': remove(links, op.bindingId); break
    case 'binding.update': {
      const link = find(links, op.bindingId)
      if (op.patch.from) link.from = updatedBindingSource(link.from, op.patch.from)
      if (op.patch.to) link.to = op.patch.to
      break
    }
  }
}

// A single drag emits several absolute move/resize operations. Resolve all
// followers together, before a subsequent copy, detach or independent edit.
function applyOperations(data: ProjectData, operations: Operation[], changes: LayoutChanges, sources: Sources) {
  const moving = new Map<string, Block>()
  function finish() {
    if (!moving.size) return
    const current = data.canvas.blocks
    const direct = current.filter(b => moving.has(b.id))
    const previous = current.map(b => moving.get(b.id) ?? b)
    const followers = followAnchors(previous, direct)
    moving.clear()
    if (!followers.length) return
    const index = new Map(current.map(b => [b.id, b]))
    for (const next of followers) {
      const b = index.get(next.id)!
      rememberSourceSize(b)
      setFrame(b, next.frame)
      if (next.rotation !== b.rotation) b.rotation = next.rotation
      changes.blockIds.add(b.id)
    }
  }
  for (const op of operations) {
    if (op.op === 'block.move' || op.op === 'block.resize' || op.op === 'block.update' && op.patch.rotation !== undefined) {
      if (!moving.has(op.blockId)) {
        const b = find(data.canvas.blocks, op.blockId)
        moving.set(b.id, { ...b, frame: { ...b.frame } })
      }
    } else finish()
    apply(data, op, changes, sources)
  }
  finish()
}

type Overlap = {
  pageId: string, blockId: string, otherBlockId: string,
  rect: { x: number, y: number, w: number, h: number }, area: number,
}
type Overflow = {
  pageId: string, blockId: string, left: number, top: number, right: number, bottom: number,
}

// Report the committed layout, not transient intersections partway through a batch.
function spatialReport({ deck, canvas }: ProjectData, changes: LayoutChanges) {
  const EPS = 1e-6
  const overflow = (distance: number) => distance > EPS ? distance : 0
  const overlaps: Overlap[] = []
  const outOfBounds: Overflow[] = []
  const changed = canvas.blocks.filter(b => changes.blockIds.has(b.id))
  for (const { id: pageId, width, height } of deck.pages) {
    const whole = changes.pageIds.has(pageId)
    if (!whole && !changed.some(b => blockOnPage(b, pageId))) continue
    const reported = new Set<string>()
    const placed = blocksForPage({ canvas }, pageId).map(b => ({ id: b.id, frame: visualFrame(b) }))
    for (const { id: blockId, frame: a } of placed) {
      if (!whole && !changes.blockIds.has(blockId)) continue
      const left = overflow(-a.x), right = overflow(a.x + a.w - width)
      const top = overflow(-a.y), bottom = overflow(a.y + a.h - height)
      if (left || top || right || bottom) outOfBounds.push({ pageId, blockId, left, top, right, bottom })
      for (const other of placed) {
        if (other.id === blockId || reported.has(other.id)) continue
        const b = other.frame
        const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
        const w = Math.min(a.x + a.w, b.x + b.w) - x, h = Math.min(a.y + a.h, b.y + b.h) - y
        if (w > EPS && h > EPS) overlaps.push({ pageId, blockId, otherBlockId: other.id, rect: { x, y, w, h }, area: w * h })
      }
      reported.add(blockId)
    }
  }
  return { overlaps, outOfBounds }
}

type Request = z.output<typeof projectEditInputSchema>
export type ProjectEditReceipt = ReturnType<typeof spatialReport> & {
  operationId: string
  beforeRevision: number
  revision: number
}

// Compare the stable targets and the dependencies that affect a rebased operation.
// Page ordering and cascaded deletes have wider scopes than ordinary field edits.
function targets(data: ProjectData, request: Request) {
  const { deck: { pages }, canvas: { blocks, cameras, states }, bindings: { links }, files } = data
  const byId = <T extends { id: string }>(items: T[], key: string) => items.find(v => v.id === key)
  const order = pages.map(p => p.id)
  const fileIndex = new Map(Object.keys(files).map(path => [pathKey(path), files[path]]))
  const file = (path: string) => fileIndex.get(pathKey(path))
  const source = (item?: { path: string }) => item && file(item.path)
  const placedContent = (b: ProjectData['canvas']['blocks'][number]) =>
    [source(b), b.captions && file(b.captions)]
  const copied = (b: ProjectData['canvas']['blocks'][number]) =>
    [source(b), data.bindings.publicCells?.filter(item => pathKey(item.path) === pathKey(b.path))]
  const affectedLinks = (op: RemovesTarget) => incoming(data, op).map(({ owner, links, click }) =>
    ['pageId' in owner ? owner.pageId : undefined, owner.id, links, click])
  // Removing a page removes its states too. A requirement on another page
  // may depend on a state without specifying the page as its "from" scope.
  const affectedRequirements = (removedStates: Set<string>, pageId?: string) =>
    pages.filter(p => pageRequirements(p.requires).some(group =>
      pageId !== undefined && group.from?.includes(pageId) || group.states.some(id => removedStates.has(id))))
      .map(p => [p.id, p.requires])
  const clickTarget = (click: Block['onClick'] | null) => click &&
    [click.pageId && byId(pages, click.pageId)?.path, click.cameraId && byId(cameras, click.cameraId),
      click.stateId && byId(states, click.stateId), click.dropBlockId && byId(blocks, click.dropBlockId)]
  // A chapter gesture can touch several runs. Keep the source and destination
  // subtrees in its read set, so a concurrent rename cannot recreate an old
  // branch and an inserted member cannot silently stay behind.
  const chapters = (to: { chapter?: string, chapterPath?: string[] }, from?: Page) => {
    if (!to.chapter && !to.chapterPath) return
    const before = from?.chapterPath?.[0] ?? from?.chapter
    const after = to.chapterPath?.[0] ?? to.chapter
    return data.deck.toc.filter(node => (from && node.chapter === before) || node.chapter === after)
  }
  const ranges = request.fileMutations?.map(({ fromPageId, modulePath }) => {
    const p = byId(pages, fromPageId)
    return [p, source(p), file(modulePath)]
  })
  const operations = request.operations.map(op => {
    switch (op.op) {
      case 'page.add': return [order, file(op.page.path), chapters(op.page)]
      case 'page.move': {
        const p = byId(pages, op.pageId)
        return [order, p, chapters(op, p), p?.view && source(p)]
      }
      case 'page.update': {
        const p = byId(pages, op.pageId)
        return [p, chapters(op.patch, p), op.showToc !== undefined && data.deck.showToc,
          op.mix !== undefined && data.deck.mix,
          op.variables !== undefined && data.deck.variables,
          op.palette !== undefined && data.deck.palette, op.sectionBackground && data.deck.sections,
          op.sectionBackground?.background?.image && file(op.sectionBackground.background.image),
          op.teacher !== undefined && data.deck.teacher,
          op.projectTitle !== undefined && data.manifest.title, op.navigation && data.deck.navigation, op.projectBackground !== undefined && data.deck.background,
          op.projectBackground?.image && file(op.projectBackground.image),
          op.patch.background?.image && file(op.patch.background.image),
          pageRequirements(op.patch.requires).map(group =>
            [group.states.map(key => byId(states,key)),group.from?.map(key => byId(pages,key)?.path)]),
          op.scaleContent && [fittedBlocks(blocks, op.pageId, op.scaleGlobal), cameras.filter(c => c.pageId === op.pageId)],
          op.showControls !== undefined && data.deck.showControls, op.entry && [data.manifest.entry, data.deck.entryPageId]]
      }
      case 'outlet.set': {
        const owner = op.blockId ? byId(blocks, op.blockId) : byId(pages, op.pageId)
        return [owner?.path, owner && 'pageId' in owner && [owner.pageId, owner.global], source(owner),
          owner?.outlets?.find(link => link.id === op.id),
          op.target?.pageId && byId(pages, op.target.pageId)?.path,
          op.target?.cameraId && byId(cameras, op.target.cameraId), op.target?.stateId && byId(states, op.target.stateId)]
      }
      case 'page.remove':
      case 'page.duplicate': {
        const p = byId(pages, op.pageId)
        const local = (item: { pageId: string }) => item.pageId === op.pageId
        const children = blocks.filter(b => !b.global && local(b))
        const global = blocks.filter(b => b.global && (local(b) || b.global.pageIds?.includes(op.pageId)))
        const localStates = states.filter(local)
        const teacher = data.deck.teacher
        const assigned = teacher?.pages?.includes(op.pageId) ?? false
        // Removing the placement also removes edited content from the reader,
        // even when the original remains in the project's file collection.
        return [order, p, source(p), children, global, cameras.filter(local), localStates,
          op.op === 'page.remove' ? [children.map(placedContent), pages.filter(other => other.nextPageId === op.pageId),
            affectedRequirements(new Set(localStates.map(s => s.id)), op.pageId),
            // Removing the last assigned page also deletes the tool settings.
            assigned, assigned && teacher?.pages?.every(id => id === op.pageId) && teacher,
            data.manifest.entry, data.deck.entryPageId, affectedLinks(op)]
            : [file(op.path), children.filter(b => !b.shared).map(copied)]]
      }
      case 'block.place': return [byId(blocks, op.block.id), byId(pages, op.block.pageId), file(op.block.path),
        clickTarget(op.block.onClick), op.block.anchorId && byId(blocks, op.block.anchorId)]
      case 'block.update': {
        const b = byId(blocks, op.blockId)
        if (!b) return
        const fields = Object.keys(op.patch) as (keyof typeof op.patch)[]
        return [b.pageId, b.path, fields.map(key => b[key]), op.patch.fit === 'scale' && b.frame, clickTarget(op.patch.onClick),
          op.patch.officeView && source(b),
          op.patch.path && [source(b), file(op.patch.path)], op.patch.captions && file(op.patch.captions),
          op.patch.anchorId && byId(blocks, op.patch.anchorId),
          op.patch.global !== undefined && [b.frame, cameras.filter(c => c.blockId === b.id),
            states.filter(s => s.visibleBlockIds?.includes(b.id))]]
      }
      case 'block.move': return [byId(blocks, op.blockId), op.pageId && [
        byId(pages, op.pageId), cameras.filter(c => c.blockId === op.blockId),
        states.filter(s => s.visibleBlockIds?.includes(op.blockId))]]
      case 'block.trim':
      case 'block.resize': return byId(blocks, op.blockId)
      case 'block.group': return op.blockIds.map(key => byId(blocks, key))
      case 'block.ungroup': return blocks.filter(b => groupPath(b).includes(op.groupId) && blockOnPage(b, op.pageId))
      case 'block.duplicate': {
        const b = byId(blocks, op.blockId)
        return [b, byId(blocks, op.newBlockId), b && copied(b), op.copyPath && file(op.copyPath)]
      }
      case 'block.copy': return [op.pageId && byId(pages, op.pageId), op.copies.map(({ blockId, newBlockId }) => {
        const b = byId(blocks, blockId)
        return [b, byId(blocks, newBlockId), b && copied(b), states.filter(s => s.visibleBlockIds?.includes(blockId))]
      })]
      case 'block.remove': {
        const b = byId(blocks, op.blockId)
        return [b, b && placedContent(b), cameras.filter(c => c.blockId === op.blockId),
          blocks.filter(b => b.anchorId === op.blockId), states.filter(s => s.visibleBlockIds?.includes(op.blockId)), affectedLinks(op)]
      }
      case 'camera.add': return [byId(cameras, op.camera.id),
        op.camera.initial && cameras.find(c => c.pageId === op.camera.pageId && c.initial)?.id,
        op.camera.blockId ? byId(blocks, op.camera.blockId) : byId(pages, op.camera.pageId)]
      case 'camera.update': {
        const target = byId(cameras, op.cameraId)
        return [target, op.patch.blockId && byId(blocks, op.patch.blockId),
          op.patch.initial && cameras.find(c => c.pageId === target?.pageId && c.initial)?.id,
          op.index !== undefined && cameras.map(c => c.id)]
      }
      case 'camera.remove': return [byId(cameras, op.cameraId), affectedLinks(op)]
      case 'route.set': return [byId(data.canvas.routes ?? [], op.id),
        op.route?.initial && data.canvas.routes?.find(r => r.initial)?.id,
        op.route?.stops.map(s => [byId(cameras, s.cameraId), s.revealBlockIds?.map(id => byId(blocks, id))])]
      case 'state.add': return [byId(states, op.state.id), byId(pages, op.state.pageId)]
      case 'state.update': return [byId(states, op.stateId), op.patch.background?.image && file(op.patch.background.image)]
      case 'state.remove': {
        const state = byId(states, op.stateId)
        const thumbnail = state && byId(pages, state.pageId)?.thumbnail
        return [state?.initial ? states.filter(s => s.pageId === state.pageId) : state, affectedLinks(op),
          thumbnail?.kind === 'state' && thumbnail.id === op.stateId ? thumbnail : undefined,
          affectedRequirements(new Set([op.stateId]))]
      }
      case 'workbook.publish': return [source(op), op.pages?.map(file), data.bindings.publicCells?.filter(view =>
        pathKey(view.path) === pathKey(op.path) && view.sheet === op.sheet)]
      case 'binding.link': return [byId(links, op.binding.id), source(op.binding.from), source(op.binding.to)]
      case 'binding.unlink':
      case 'binding.update': return byId(links, op.bindingId)
    }
  })
  const routes = request.operations.flatMap(op => routeChanges(data, op).map(item => item.route))
  const moved = new Set(request.operations.flatMap(op => op.op === 'block.move' || op.op === 'block.resize' ||
    op.op === 'block.update' && op.patch.rotation !== undefined ? [op.blockId] : []))
  const followers = moved.size && followAnchors(blocks, blocks.filter(b => moved.has(b.id)))
  return { ranges, operations, routes, followers }
}

function extract(draft: ProjectData, mutations: NonNullable<Request['fileMutations']>, create: ReturnType<typeof sourceEditor>['create']) {
  const previous = new Map<string, { fromPageId: string, start: number, original: string }>()
  // Descending offsets preserve coordinates across multiple ranges of one source.
  for (const { fromPageId, modulePath, start, end } of [...mutations].sort((a, b) => b.start - a.start)) {
    const { path } = find(draft.deck.pages, fromPageId)
    const before = previous.get(pathKey(path))
    const html = draft.files[path]
    if (typeof html !== 'string' || !/\.html?$/i.test(path) || !/\.html?$/i.test(modulePath)) {
      throw new Error('extraction-requires-html')
    }
    const splitsPair = (at: number) => /[\uD800-\uDBFF]/.test(html[at - 1]) && /[\uDC00-\uDFFF]/.test(html[at])
    if (start >= end || end > html.length || splitsPair(start) || splitsPair(end) ||
      (before && (before.fromPageId !== fromPageId || end > before.start))) throw new Error('invalid-extraction-range')
    const original = before?.original ?? html
    previous.set(pathKey(path), { fromPageId, start, original })
    create(modulePath, extractHtmlSource(original, path, modulePath, start, end))
    draft.files[path] = html.slice(0, start) + html.slice(end)
  }
}

/** The driver's serial section supplies its current snapshot and retained revisions.
 * Persist next and the receipt in one DocumentSession command, never per operation. */
export function prepareProjectEdit(current: ProjectData, revision: number, request: ProjectEditInput,
  readRevision?: (version: number) => ProjectData | undefined) {
  const input = projectEditInputSchema.parse(request)
  const { expectedRevision, operationId, operations, fileMutations = [] } = input
  const conflict = () => new Error('project-edit-conflict: expected ' + expectedRevision + ', current ' + revision)
  if (expectedRevision !== revision) {
    if (!readRevision || expectedRevision > revision) throw conflict()
    const latest = targets(current, input)
    for (let version = expectedRevision; version < revision; version++) {
      const previous = readRevision(version)
      if (!previous || !isDeepStrictEqual(targets(previous, input), latest)) throw conflict()
    }
  }
  // Validation clones mutable relations. Unchanged originals stay immutable and
  // are shared by reference across history until a private copy is requested.
  const draft = parseProject(current)
  const sources = sourceEditor(draft)
  extract(draft, fileMutations, sources.create)
  const changes: LayoutChanges = { blockIds: new Set(), pageIds: new Set(), removedInitials: new Set() }
  applyOperations(draft, operations, changes, sources)
  updateSharedPageSources(current, draft, operations)
  if (fileMutations.length) rebindSharedPages(current, draft)
  // A shell file outside the deck remains a valid legacy entry. Only pin an
  // implicit placement when a reorder or insertion would switch its meaning.
  const entry = pathKey(draft.manifest.entry)
  const previous = current.deck.pages.find(p => pathKey(p.path) === entry)
  const candidates = draft.deck.pages.filter(p => pathKey(p.path) === entry)
  const selected = draft.deck.entryPageId ?? previous?.id
  if (!candidates.length && selected && draft.deck.pages.length) draft.manifest.entry = draft.deck.pages[0].path
  if (candidates.length < 2 || !candidates.some(p => p.id === selected)) delete draft.deck.entryPageId
  else if (selected && candidates[0].id !== selected) draft.deck.entryPageId = selected
  // Keep an existing initial-state policy when its state is deleted. A batch
  // can name a successor explicitly. Pages authored with no initial stay as-is.
  for (const pageId of changes.removedInitials) {
    const remaining = draft.canvas.states.filter(s => s.pageId === pageId)
    if (remaining.length && !remaining.some(s => s.initial)) remaining[0].initial = true
  }
  for (const { modulePath, fromPageId } of fileMutations) {
    const users = new Set(draft.canvas.blocks.filter(b => b.shared && pathKey(b.path) === pathKey(modulePath)).map(b => b.pageId))
    if (!users.has(fromPageId) || users.size < 2 ||
      find(current.deck.pages, fromPageId).path !== find(draft.deck.pages, fromPageId).path) throw new Error('incomplete-extraction')
  }
  draft.deck.toc = buildToc(draft.deck.pages)
  if (operations.some(op => op.op === 'page.move' || op.op === 'page.add' || op.op === 'page.remove' ||
      op.op === 'page.duplicate' || op.op === 'page.update' && (op.patch.chapterPath || op.patch.chapter)))
    regroupBackgrounds(current.deck, draft.deck)
  const next = parseProject(draft)
  const receipt: ProjectEditReceipt = {
    operationId, beforeRevision: revision, revision: revision + 1, ...spatialReport(next, changes),
  }
  return { next, receipt }
}

/** In-memory session for offline use. A live document uses its own serialized
 * DocumentSession owner with prepareProjectEdit, never two parallel histories. */
export class ProjectEditSession {
  private current: ProjectData
  private version = 0
  private readonly history: ProjectData[] = []
  private readonly receipts = new Map<string, { request: ProjectEditInput, receipt: ProjectEditReceipt }>()
  private lastUndo = 0

  constructor(data: unknown) { this.current = structuredClone(parseProject(data)) }
  get revision() { return this.version }
  get undoDepth() { return this.history.length }
  snapshot() { return structuredClone(this.current) }

  private accept(next: ProjectData) {
    this.history.push(this.current)
    this.current = next
    return ++this.version
  }

  /** CAS for a whole linked/merged snapshot. No callbacks between check and install. */
  commit(next: ProjectData, expectedRevision: number) {
    const checked = structuredClone(parseProject(next))
    if (expectedRevision !== this.version || checked.manifest.projectId !== this.current.manifest.projectId) {
      throw new Error('project-commit-conflict')
    }
    if (rebindSharedPages(this.current, checked)) parseProject(checked)
    return isDeepStrictEqual(checked, this.current) ? this.version : this.accept(checked)
  }

  edit(request: ProjectEditInput): ProjectEditReceipt {
    request = structuredClone(request)
    const known = this.receipts.get(request.operationId)
    if (known) {
      if (!isDeepStrictEqual(known.request, request)) throw new Error('operation-payload-mismatch')
      return structuredClone(known.receipt)
    }
    const { next, receipt } = prepareProjectEdit(this.current, this.version, request,
      version => version < this.lastUndo ? undefined : this.history[this.history.length - (this.version - version)])
    this.receipts.set(receipt.operationId, { request, receipt })
    this.accept(next)
    return structuredClone(receipt)
  }

  undo() {
    const previous = this.history.pop()
    if (!previous) return false
    this.current = previous
    this.lastUndo = ++this.version
    return true
  }
}
