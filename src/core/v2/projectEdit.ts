import { isDeepStrictEqual } from 'node:util'
import { posix } from 'node:path'
import { z } from 'zod'
import {
  binding, block, buildToc, camera, cameraPatch, id, mediaClip, outletTarget, page, parseProject, publishedCells, sourcePath, state, type ProjectData,
} from './guolingProject'
import { assertSourcePath, pathKey } from './projectPaths'
import { copyHtmlSource, extractHtmlSource } from './htmlLocation'

const object = z.strictObject
const index = z.int().nonnegative()
const size = z.number().positive()
type Page = z.output<typeof page>
const chapterPath = z.array(id).describe('Full chapter path, [] to ungroup.')
const pagePatch = page.omit({ id: true, path: true, outlets: true }).extend({ chapterPath, nextPageId: id.nullable() }).partial()
  .refine(p => !p.chapter || !p.chapterPath, 'ambiguous-chapter')

// Extract an exact UTF-16 range of the observed original. Only the source workspace
// holds the resulting HTML. There is no general-purpose text writer in project.edit.
const extraction = object({ fromPageId: id, modulePath: sourcePath, start: index, end: index })
const operation = z.discriminatedUnion('op', [
  object({ op: z.literal('page.add'), page, index: index.optional() }),
  object({ op: z.literal('page.move'), pageId: id, index, chapterPath: chapterPath.optional() }),
  object({ op: z.literal('page.duplicate'), pageId: id, newPageId: id, path: sourcePath }),
  object({ op: z.literal('page.remove'), pageId: id }),
  object({ op: z.literal('page.update'), pageId: id, patch: pagePatch, showToc: z.boolean().optional(),
    showControls: z.boolean().optional(), entry: z.literal(true).optional() }),
  object({ op: z.literal('outlet.set'), pageId: id, blockId: id.optional(), id, target: outletTarget.nullable() }),
  object({ op: z.literal('block.place'), block }),
  object({ op: z.literal('block.move'), blockId: id, x: z.number(), y: z.number(), z: z.int().optional() }),
  object({ op: z.literal('block.resize'), blockId: id, w: size, h: size }),
  object({ op: z.literal('block.trim'), blockId: id, clip: mediaClip.nullable().describe('Set playback range or null to restore the full original.') }),
  object({ op: z.literal('block.group'), blockIds: z.array(id).min(2), groupId: id }),
  object({ op: z.literal('block.ungroup'), groupId: id, pageId: id }),
  object({ op: z.literal('block.duplicate'), blockId: id, newBlockId: id, copyPath: sourcePath.optional() }),
  object({ op: z.literal('block.remove'), blockId: id }),
  object({ op: z.literal('camera.add'), camera }),
  object({ op: z.literal('camera.update'), cameraId: id, patch: cameraPatch, index: index.optional() }),
  object({ op: z.literal('camera.remove'), cameraId: id }),
  object({ op: z.literal('state.add'), state }),
  object({ op: z.literal('state.update'), stateId: id, patch: state.pick({ name: true, initial: true, visibleBlockIds: true }).partial() }),
  object({ op: z.literal('state.remove'), stateId: id }),
  publishedCells.pick({ path: true, sheet: true, cells: true }).extend({ op: z.literal('workbook.publish') }),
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

function sourceEditor({ files, bindings }: ProjectData) {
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
    const views = bindings.publicCells?.filter(item => item.path === source)
    if (views?.length) bindings.publicCells!.push(...views.map(view => ({ ...view, path: to, cells: [...view.cells] })))
  }
  return { create, copy }
}

type CopyFile = ReturnType<typeof sourceEditor>['copy']

function duplicateBlock(copyFile: CopyFile, source: z.output<typeof block>, newId: string, copyPath?: string) {
  const copy = { ...structuredClone(source), id: newId }
  if (!source.shared || copyPath) {
    copy.path = copyPath ?? source.path.replace(/[^/]+$/, name => `${encodeURIComponent(newId)}-${name}`)
    copyFile(source.path, copy.path)
    copy.shared = false
  }
  return copy
}

type LayoutChanges = { blockIds: Set<string>, pageIds: Set<string>, removedInitials: Set<string> }

type RemovesTarget = Extract<Operation, { op: 'page.remove' | 'camera.remove' | 'block.remove' }>

// Deleting a block also deletes cameras attached to it. Use exactly the same
// incoming relations for conflict detection and for removing those links.
function incoming(data: ProjectData, op: RemovesTarget) {
  const attached = new Set(op.op === 'block.remove'
    ? data.canvas.cameras.filter(c => c.blockId === op.blockId).map(c => c.id) : [])
  if (op.op === 'block.remove' && !attached.size) return []
  return [...data.deck.pages, ...data.canvas.blocks].flatMap(owner => {
    const links = owner.outlets?.filter(link => op.op === 'page.remove' ? link.pageId === op.pageId
      : op.op === 'camera.remove' ? link.cameraId === op.cameraId : link.cameraId && attached.has(link.cameraId))
    return links?.length ? [{ owner, links }] : []
  })
}

function apply(data: ProjectData, op: Operation, changes: LayoutChanges, copyFile: CopyFile) {
  const { deck: { pages }, canvas, bindings: { links } } = data
  const { blocks, cameras, states } = canvas
  if (op.op === 'page.remove' || op.op === 'camera.remove' || op.op === 'block.remove') {
    for (const { owner, links } of incoming(data, op)) {
      owner.outlets = owner.outlets!.filter(link => !links.includes(link))
      if (!owner.outlets.length) delete owner.outlets
    }
  }
  switch (op.op) {
    case 'page.add': return insert(pages, op.index ?? pages.length, op.page)
    case 'page.move': {
      const target = remove(pages, op.pageId)
      if (op.chapterPath) setChapter(target, op.chapterPath)
      return insert(pages, op.index, target)
    }
    case 'page.update': {
      const target = find(pages, op.pageId)
      const { width, height } = target
      const { chapterPath, nextPageId, ...fields } = op.patch
      if (fields.chapter) delete target.chapterPath
      if (chapterPath) setChapter(target, chapterPath)
      if (nextPageId === null) delete target.nextPageId
      else if (nextPageId) target.nextPageId = nextPageId
      if (op.showToc !== undefined) data.deck.showToc = op.showToc
      if (op.showControls !== undefined) data.deck.showControls = op.showControls
      if (op.entry) {
        data.manifest.entry = target.path
        data.deck.entryPageId = target.id
      }
      Object.assign(target, fields)
      if (target.width !== width || target.height !== height) changes.pageIds.add(op.pageId)
      break
    }
    case 'page.remove': {
      const removed = remove(pages, op.pageId)
      for (const p of pages) if (p.nextPageId === removed.id) delete p.nextPageId
      canvas.blocks = blocks.filter(b => b.pageId !== op.pageId)
      canvas.cameras = cameras.filter(c => c.pageId !== op.pageId)
      canvas.states = states.filter(s => s.pageId !== op.pageId)
      break
    }
    case 'page.duplicate': {
      const original = find(pages, op.pageId)
      copyFile(original.path, op.path)
      const localId = (key: string) => `${op.newPageId}:${key}`
      const redirectLocal = (owner: Pick<Page, 'outlets'>) => {
        for (const link of owner.outlets ?? []) if (link.pageId === op.pageId) {
          link.pageId = op.newPageId
          if (link.cameraId) link.cameraId = localId(link.cameraId)
        }
      }
      const twin = { ...structuredClone(original), id: op.newPageId, path: op.path }
      redirectLocal(twin)
      if (twin.nextPageId === original.id) twin.nextPageId = twin.id
      insert(pages, pages.indexOf(original) + 1, twin)
      changes.pageIds.add(op.newPageId)
      const localControl = (item: { id: string; sourceIds?: string[] }) => ({
        id: localId(item.id), pageId: op.newPageId, sourceIds: [item.id, ...item.sourceIds ?? []],
      })
      for (const b of blocks.filter(b => b.pageId === op.pageId)) {
        const copy = duplicateBlock(copyFile, b, localId(b.id))
        redirectLocal(copy)
        blocks.push({ ...copy, pageId: op.newPageId })
      }
      for (const c of cameras.filter(c => c.pageId === op.pageId)) {
        cameras.push({ ...c, ...localControl(c), ...(c.blockId && { blockId: localId(c.blockId) }) })
      }
      for (const s of states.filter(s => s.pageId === op.pageId)) {
        states.push({ ...s, ...localControl(s),
          ...(s.visibleBlockIds && { visibleBlockIds: s.visibleBlockIds.map(localId) }) })
      }
      break
    }
    case 'outlet.set': {
      const owner = op.blockId ? find(blocks, op.blockId) : find(pages, op.pageId)
      if ('pageId' in owner && owner.pageId !== op.pageId) throw new Error('wrong-outlet-block-page')
      if (op.target === null) {
        remove(owner.outlets ?? [], op.id)
        if (!owner.outlets?.length) delete owner.outlets
      } else {
        const list = owner.outlets ??= []
        const index = list.findIndex(link => link.id === op.id)
        list[index < 0 ? list.length : index] = { id: op.id, ...op.target }
      }
      break
    }
    case 'block.place':
      blocks.push(op.block)
      changes.blockIds.add(op.block.id)
      break
    case 'block.move': {
      const f = find(blocks, op.blockId).frame
      f.x = op.x
      f.y = op.y
      if (op.z !== undefined) f.z = op.z
      changes.blockIds.add(op.blockId)
      break
    }
    case 'block.resize': {
      const f = find(blocks, op.blockId).frame
      f.w = op.w
      f.h = op.h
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
      if (members.some(b => b.pageId !== members[0].pageId)) throw new Error('cross-page-group')
      for (const b of members) b.groupId = op.groupId
      break
    }
    case 'block.ungroup': {
      const group = blocks.filter(b => b.pageId === op.pageId && b.groupId === op.groupId)
      if (!group.length) throw new Error('group-not-found')
      for (const b of group) delete b.groupId
      break
    }
    case 'block.duplicate':
      blocks.push(duplicateBlock(copyFile, find(blocks, op.blockId), op.newBlockId, op.copyPath))
      changes.blockIds.add(op.newBlockId)
      break
    case 'block.remove':
      remove(blocks, op.blockId)
      canvas.cameras = cameras.filter(c => c.blockId !== op.blockId)
      for (const s of states) if (s.visibleBlockIds) s.visibleBlockIds = s.visibleBlockIds.filter(id => id !== op.blockId)
      break
    case 'camera.add': cameras.push(op.camera); break
    case 'camera.update': {
      const target = find(cameras, op.cameraId)
      if (op.patch.blockId) delete target.viewport
      if (op.patch.viewport) delete target.blockId
      Object.assign(target, op.patch)
      if (op.index !== undefined) {
        if (op.index >= cameras.length) throw new Error('invalid-camera-index')
        cameras.splice(cameras.indexOf(target), 1)
        cameras.splice(op.index, 0, target)
      }
      break
    }
    case 'camera.remove': remove(cameras, op.cameraId); break
    case 'state.add': states.push(op.state); break
    case 'state.update': Object.assign(find(states, op.stateId), op.patch); break
    case 'state.remove': {
      const removed = remove(states, op.stateId)
      if (removed.initial) changes.removedInitials.add(removed.pageId)
      break
    }
    case 'workbook.publish': {
      const { path, sheet } = op
      const views = data.bindings.publicCells ??= []
      const added = new Set(op.cells)
      for (const view of views) {
        if (pathKey(view.path) === pathKey(path) && view.sheet === sheet)
          for (const cell of view.cells) added.delete(cell)
      }
      if (added.size) views.push({ path, sheet, cells: [...added] })
      break
    }
    case 'binding.link': links.push(op.binding); break
    case 'binding.unlink': remove(links, op.bindingId); break
    case 'binding.update': Object.assign(find(links, op.bindingId), op.patch); break
  }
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
  const reported = new Set<string>()
  for (const { id: blockId, pageId, frame: a } of canvas.blocks) {
    if (!changes.blockIds.has(blockId) && !changes.pageIds.has(pageId)) continue
    const { width, height } = find(deck.pages, pageId)
    const left = overflow(-a.x), right = overflow(a.x + a.w - width)
    const top = overflow(-a.y), bottom = overflow(a.y + a.h - height)
    if (left || top || right || bottom) outOfBounds.push({ pageId, blockId, left, top, right, bottom })
    for (const other of canvas.blocks) {
      if (other.pageId !== pageId || other.id === blockId || reported.has(other.id)) continue
      const b = other.frame
      const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
      const w = Math.min(a.x + a.w, b.x + b.w) - x, h = Math.min(a.y + a.h, b.y + b.h) - y
      if (w > EPS && h > EPS) overlaps.push({ pageId, blockId, otherBlockId: other.id, rect: { x, y, w, h }, area: w * h })
    }
    reported.add(blockId)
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
    [source(b), data.bindings.publicCells?.filter(item => item.path === b.path)]
  const affectedLinks = (op: RemovesTarget) => incoming(data, op).map(({ owner, links }) =>
    ['pageId' in owner ? owner.pageId : undefined, owner.id, links])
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
        return [order, p, chapters(op, p)]
      }
      case 'page.update': {
        const p = byId(pages, op.pageId)
        return [p, chapters(op.patch, p), op.showToc !== undefined && data.deck.showToc,
          op.showControls !== undefined && data.deck.showControls, op.entry && [data.manifest.entry, data.deck.entryPageId]]
      }
      case 'outlet.set': {
        const owner = op.blockId ? byId(blocks, op.blockId) : byId(pages, op.pageId)
        return [owner?.path, owner && 'pageId' in owner && owner.pageId, source(owner),
          owner?.outlets?.find(link => link.id === op.id),
          op.target && byId(pages, op.target.pageId)?.path,
          op.target?.cameraId && byId(cameras, op.target.cameraId)]
      }
      case 'page.remove':
      case 'page.duplicate': {
        const p = byId(pages, op.pageId)
        const local = (item: { pageId: string }) => item.pageId === op.pageId
        const children = blocks.filter(local)
        // Removing the placement also removes edited content from the reader,
        // even when the original remains in the project's file collection.
        return [order, p, source(p), children, cameras.filter(local), states.filter(local),
          op.op === 'page.remove' ? [children.map(placedContent), pages.filter(other => other.nextPageId === op.pageId),
            data.manifest.entry, data.deck.entryPageId, affectedLinks(op)]
            : [file(op.path), children.filter(b => !b.shared).map(copied)]]
      }
      case 'block.place': return [byId(blocks, op.block.id), byId(pages, op.block.pageId), file(op.block.path)]
      case 'block.move':
      case 'block.trim':
      case 'block.resize': return byId(blocks, op.blockId)
      case 'block.group': return op.blockIds.map(key => byId(blocks, key))
      case 'block.ungroup': return blocks.filter(b => b.groupId === op.groupId && b.pageId === op.pageId)
      case 'block.duplicate': {
        const b = byId(blocks, op.blockId)
        return [b, byId(blocks, op.newBlockId), b && copied(b), op.copyPath && file(op.copyPath)]
      }
      case 'block.remove': {
        const b = byId(blocks, op.blockId)
        return [b, b && placedContent(b), cameras.filter(c => c.blockId === op.blockId),
          states.filter(s => s.visibleBlockIds?.includes(op.blockId)), affectedLinks(op)]
      }
      case 'camera.add': return [byId(cameras, op.camera.id),
        op.camera.blockId ? byId(blocks, op.camera.blockId) : byId(pages, op.camera.pageId)]
      case 'camera.update': return [byId(cameras, op.cameraId), op.patch.blockId && byId(blocks, op.patch.blockId),
        op.index !== undefined && cameras.map(c => c.id)]
      case 'camera.remove': return [byId(cameras, op.cameraId), affectedLinks(op)]
      case 'state.add': return [byId(states, op.state.id), byId(pages, op.state.pageId)]
      case 'state.update': return byId(states, op.stateId)
      case 'state.remove': {
        const state = byId(states, op.stateId)
        return state?.initial ? states.filter(s => s.pageId === state.pageId) : state
      }
      case 'workbook.publish': return [source(op), data.bindings.publicCells?.filter(view =>
        pathKey(view.path) === pathKey(op.path) && view.sheet === op.sheet)]
      case 'binding.link': return [byId(links, op.binding.id), source(op.binding.from), source(op.binding.to)]
      case 'binding.unlink':
      case 'binding.update': return byId(links, op.bindingId)
    }
  })
  return { ranges, operations }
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
  const { create, copy } = sourceEditor(draft)
  extract(draft, fileMutations, create)
  const changes: LayoutChanges = { blockIds: new Set(), pageIds: new Set(), removedInitials: new Set() }
  for (const op of operations) apply(draft, op, changes, copy)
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
