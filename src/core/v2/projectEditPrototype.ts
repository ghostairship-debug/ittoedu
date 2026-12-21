import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'

// Stage 0A only. Standard sources live outside the four relationship documents.
const object = z.strictObject
const id = z.string().min(1)
const index = z.int().nonnegative()
const size = z.number().positive()
const sourcePath = z.string().regex(/^(?!\.guoling(?:\/|$))(?!(?:.*\/)?\.{1,2}(?:\/|$))[^\\/:\0]+(?:\/[^\\/:\0]+)*$/i)
const page = object({
  id, title: id, chapter: id.optional(), path: sourcePath, width: size, height: size,
})
const frame = object({ x: z.number(), y: z.number(), w: size, h: size, z: z.number() })
const block = object({
  id, pageId: id, path: sourcePath, shared: z.boolean().default(true), frame, groupId: id.optional(),
})
const camera = object({ id, pageId: id, blockId: id, name: id })
const state = object({ id, pageId: id, name: id, initial: z.boolean().optional() })
const endpoint = object({ path: sourcePath, field: id })
const binding = object({ id, from: endpoint, to: endpoint })

export const manifestSchema = object({
  schemaVersion: z.literal(2), projectId: id, title: id, entry: sourcePath, exportPolicy: id,
})
export const deckSchema = object({
  pages: z.array(page), toc: z.array(object({ chapter: id.optional(), pageIds: z.array(id) })),
})
export const canvasSchema = object({
  blocks: z.array(block), cameras: z.array(camera), states: z.array(state),
})
export const bindingsSchema = object({ links: z.array(binding) })
const documents = { manifest: manifestSchema, deck: deckSchema, canvas: canvasSchema, bindings: bindingsSchema }
const projectSchema = object({ ...documents, files: z.record(sourcePath, z.string()) })
export type ProjectData = z.output<typeof projectSchema>
type Page = z.output<typeof page>

// The caller extracts ordinary HTML. There is no general-purpose file writer in project.edit.
const extraction = object({ fromPageId: id, pageHTML: id, modulePath: sourcePath, moduleHTML: id })
const operation = z.discriminatedUnion('op', [
  object({ op: z.literal('page.add'), page, index: index.optional() }),
  object({ op: z.literal('page.move'), pageId: id, index }),
  object({ op: z.literal('page.duplicate'), pageId: id, newPageId: id, path: sourcePath }),
  object({ op: z.literal('page.remove'), pageId: id }),
  object({ op: z.literal('page.update'), pageId: id, patch: page.omit({ id: true, path: true }).partial() }),
  object({ op: z.literal('block.place'), block }),
  object({ op: z.literal('block.move'), blockId: id, x: z.number(), y: z.number(), z: z.number().optional() }),
  object({ op: z.literal('block.resize'), blockId: id, w: size, h: size }),
  object({ op: z.literal('block.group'), blockIds: z.array(id).min(2), groupId: id }),
  object({ op: z.literal('block.ungroup'), groupId: id, pageId: id }),
  object({ op: z.literal('block.duplicate'), blockId: id, newBlockId: id, copyPath: sourcePath.optional() }),
  object({ op: z.literal('block.remove'), blockId: id }),
  object({ op: z.literal('camera.add'), camera }),
  object({ op: z.literal('camera.update'), cameraId: id, patch: camera.pick({ name: true, blockId: true }).partial() }),
  object({ op: z.literal('camera.remove'), cameraId: id }),
  object({ op: z.literal('state.add'), state }),
  object({ op: z.literal('state.update'), stateId: id, patch: state.pick({ name: true, initial: true }).partial() }),
  object({ op: z.literal('state.remove'), stateId: id }),
  object({ op: z.literal('binding.link'), binding }),
  object({ op: z.literal('binding.unlink'), bindingId: id }),
  object({ op: z.literal('binding.update'), bindingId: id, patch: binding.omit({ id: true }).partial() }),
])
export const projectEditInputSchema = object({
  operationId: id, expectedRevision: index, operations: z.array(operation).min(1),
  fileMutations: z.array(extraction).min(1).optional(),
})
export type ProjectEditInput = z.input<typeof projectEditInputSchema>
export const projectEditJSONSchema = z.toJSONSchema(projectEditInputSchema, { io: 'input', reused: 'ref' })
type Operation = z.output<typeof operation>

export function buildToc(pages: Page[]) {
  // A move can split a chapter. Keep each run in reading order.
  const toc: ProjectData['deck']['toc'] = []
  for (const { chapter, id } of pages) {
    const last = toc.at(-1)
    if (last && last.chapter === chapter) last.pageIds.push(id)
    else toc.push(chapter ? { chapter, pageIds: [id] } : { pageIds: [id] })
  }
  return toc
}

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

// Compare Windows paths with NTFS-style upper-case folding while preserving spelling.
const pathKey = (path: string) => path.toUpperCase()

function indexFiles(files: ProjectData['files']) {
  const paths = new Map<string, string>()
  function register(path: string) {
    const key = pathKey(path)
    if (paths.has(key)) throw new Error(`source-exists: ${path}`)
    paths.set(key, path)
  }
  for (const path of Object.keys(files)) register(path)

  function requireFile(path: string) {
    const actual = paths.get(pathKey(path))
    if (actual === undefined) throw new Error(`missing-source: ${path}`)
    return actual
  }
  function createFile(path: string, content: string) {
    register(path)
    files[path] = content
  }
  function copyFile(from: string, to: string) {
    createFile(to, files[requireFile(from)])
  }
  return { requireFile, createFile, copyFile }
}

function validate(input: unknown) {
  const data = projectSchema.parse(input)
  const { manifest, deck, canvas: { blocks, cameras, states }, bindings: { links }, files } = data
  for (const items of [deck.pages, blocks, cameras, states, links]) {
    const ids = new Set<string>()
    for (const item of items) {
      if (ids.has(item.id)) throw new Error(`duplicate-id: ${item.id}`)
      ids.add(item.id)
    }
  }
  const { requireFile } = indexFiles(files)
  const sources = new Map<string, boolean>()
  function registerSource(path: string, shared: boolean) {
    const actual = requireFile(path)
    if (sources.has(actual) && !(sources.get(actual) && shared)) throw new Error('private-source-reused')
    sources.set(actual, shared)
    return actual
  }
  manifest.entry = registerSource(manifest.entry, true)
  for (const p of deck.pages) p.path = registerSource(p.path, true)
  if (!isDeepStrictEqual(deck.toc, buildToc(deck.pages))) throw new Error('invalid-toc')
  for (const b of blocks) {
    find(deck.pages, b.pageId)
    b.path = registerSource(b.path, b.shared)
  }
  for (const c of cameras) {
    if (find(blocks, c.blockId).pageId !== c.pageId) throw new Error('wrong-camera-page')
  }
  const initial = new Set<string>()
  for (const s of states) {
    find(deck.pages, s.pageId)
    if (s.initial && initial.has(s.pageId)) throw new Error('multiple-initial-states')
    if (s.initial) initial.add(s.pageId)
  }
  for (const link of links) {
    link.from.path = requireFile(link.from.path)
    link.to.path = requireFile(link.to.path)
  }
  return data
}

type CopyFile = ReturnType<typeof indexFiles>['copyFile']

function duplicateBlock(copyFile: CopyFile, source: z.output<typeof block>, newId: string, copyPath?: string) {
  const copy = { ...structuredClone(source), id: newId }
  if (!source.shared || copyPath) {
    copy.path = copyPath ?? source.path.replace(/[^/]+$/, name => `${encodeURIComponent(newId)}-${name}`)
    copyFile(source.path, copy.path)
    copy.shared = false
  }
  return copy
}

type LayoutChanges = { blockIds: Set<string>, pageIds: Set<string> }

function apply(data: ProjectData, op: Operation, changes: LayoutChanges, copyFile: CopyFile) {
  const { deck: { pages }, canvas, bindings: { links } } = data
  const { blocks, cameras, states } = canvas
  switch (op.op) {
    case 'page.add': return insert(pages, op.index ?? pages.length, op.page)
    case 'page.move': return insert(pages, op.index, remove(pages, op.pageId))
    case 'page.update': {
      const target = find(pages, op.pageId)
      const { width, height } = target
      Object.assign(target, op.patch)
      if (target.width !== width || target.height !== height) changes.pageIds.add(op.pageId)
      break
    }
    case 'page.remove':
      remove(pages, op.pageId)
      canvas.blocks = blocks.filter(b => b.pageId !== op.pageId)
      canvas.cameras = cameras.filter(c => c.pageId !== op.pageId)
      canvas.states = states.filter(s => s.pageId !== op.pageId)
      break
    case 'page.duplicate': {
      const original = find(pages, op.pageId)
      copyFile(original.path, op.path)
      insert(pages, pages.indexOf(original) + 1, { ...original, id: op.newPageId, path: op.path })
      changes.pageIds.add(op.newPageId)
      const localId = (key: string) => `${op.newPageId}:${key}`
      for (const b of blocks.filter(b => b.pageId === op.pageId)) {
        blocks.push({ ...duplicateBlock(copyFile, b, localId(b.id)), pageId: op.newPageId })
      }
      for (const c of cameras.filter(c => c.pageId === op.pageId)) {
        cameras.push({ ...c, id: localId(c.id), pageId: op.newPageId, blockId: localId(c.blockId) })
      }
      for (const s of states.filter(s => s.pageId === op.pageId)) {
        states.push({ ...s, id: localId(s.id), pageId: op.newPageId })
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
    case 'block.group': {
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
      break
    case 'camera.add': cameras.push(op.camera); break
    case 'camera.update': Object.assign(find(cameras, op.cameraId), op.patch); break
    case 'camera.remove': remove(cameras, op.cameraId); break
    case 'state.add': states.push(op.state); break
    case 'state.update': Object.assign(find(states, op.stateId), op.patch); break
    case 'state.remove': remove(states, op.stateId); break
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

type Receipt = ReturnType<typeof spatialReport> & { operationId: string, revision: number }

// Only independent page properties and instance geometry can rebase. Structural edits,
// source changes and undo require a fresh revision on both sides of the change.
function localTargets(input: z.output<typeof projectEditInputSchema>) {
  if (input.fileMutations) return
  const targets = new Set<string>()
  for (const op of input.operations) {
    if (op.op === 'page.update') targets.add('page:' + op.pageId)
    else if (op.op === 'block.move' || op.op === 'block.resize') targets.add('block:' + op.blockId)
    else return
  }
  return targets
}

export class ProjectEditPrototype {
  private current: ProjectData
  private version = 0
  private readonly history: ProjectData[] = []
  private readonly receipts = new Map<string, { input: ProjectEditInput, result: Receipt }>()
  private readonly lastChange = new Map<string, number>()
  private structuralRevision = 0

  constructor(data: z.input<typeof projectSchema>) {
    this.current = validate(data)
  }

  get revision() { return this.version }
  get undoDepth() { return this.history.length }
  snapshot() { return structuredClone(this.current) }

  navigate(pageId: string, direction?: 'next' | 'prev'): Page | undefined {
    const pages = this.current.deck.pages
    const anchor = find(pages, pageId)
    const offset = direction === 'next' ? 1 : direction === 'prev' ? -1 : 0
    return structuredClone(pages[pages.indexOf(anchor) + offset])
  }

  pageLayout(pageId: string) {
    const { width, height } = find(this.current.deck.pages, pageId)
    const blocks = this.current.canvas.blocks.filter(b => b.pageId === pageId)
    return structuredClone({ width, height, blocks })
  }

  blockSource(blockId: string) {
    return this.current.files[find(this.current.canvas.blocks, blockId).path]
  }

  private commit(next: ProjectData, targets?: Set<string>) {
    this.history.push(this.current)
    this.current = next
    this.version++
    if (targets) {
      for (const target of targets) this.lastChange.set(target, this.version)
    } else this.structuralRevision = this.version
  }

  // Simulates the existing source editor, outside the five project.edit verb families.
  replaceSource(path: string, source: string, expectedRevision: number) {
    if (expectedRevision !== this.version) throw new Error('conflict')
    if (!Object.hasOwn(this.current.files, path)) throw new Error('missing-source')
    this.commit({ ...this.current, files: { ...this.current.files, [path]: source } })
  }

  // Synchronous, with no await or external callbacks between revision check and commit.
  edit(request: ProjectEditInput): Receipt {
    const known = this.receipts.get(request.operationId)
    if (known) {
      if (!isDeepStrictEqual(known.input, request)) throw new Error('operation-payload-mismatch')
      return structuredClone(known.result)
    }
    const input = projectEditInputSchema.parse(request)
    const { expectedRevision, operationId, operations, fileMutations = [] } = input
    const targets = localTargets(input)
    if (expectedRevision !== this.version && (
      !targets || expectedRevision > this.version || expectedRevision < this.structuralRevision ||
      [...targets].some(key => (this.lastChange.get(key) ?? 0) > expectedRevision)
    )) throw new Error('conflict')

    const fromPaths = new Map<string, string>()
    const modulePaths = new Set<string>()
    const writes = fileMutations.map(mutation => {
      const { fromPageId, modulePath } = mutation
      const { path } = find(this.current.deck.pages, fromPageId)
      const key = pathKey(path)
      const previous = fromPaths.get(key)
      if (previous === fromPageId) throw new Error(`duplicate-from-page-id: ${fromPageId}`)
      if (previous !== undefined) throw new Error(`duplicate-from-page-path: ${path}`)
      const moduleKey = pathKey(modulePath)
      if (modulePaths.has(moduleKey)) throw new Error(`duplicate-module-path: ${modulePath}`)
      fromPaths.set(key, fromPageId)
      modulePaths.add(moduleKey)
      return { ...mutation, path, moduleKey }
    })

    const draft = this.snapshot()
    const { createFile, copyFile } = indexFiles(draft.files)
    for (const { modulePath, moduleHTML, path, pageHTML } of writes) {
      createFile(modulePath, moduleHTML)
      draft.files[path] = pageHTML
    }
    const changes: LayoutChanges = { blockIds: new Set(), pageIds: new Set() }
    for (const op of operations) apply(draft, op, changes, copyFile)
    for (const { moduleKey, fromPageId } of writes) {
      const users = new Set(draft.canvas.blocks.filter(b => b.shared && pathKey(b.path) === moduleKey).map(b => b.pageId))
      if (!users.has(fromPageId) || users.size < 2) throw new Error('incomplete-extraction')
    }
    draft.deck.toc = buildToc(draft.deck.pages)
    const next = validate(draft)
    const result = { operationId, revision: this.version + 1, ...spatialReport(next, changes) }
    const receipt = { input: structuredClone(request), result }
    this.commit(next, targets)
    this.receipts.set(operationId, receipt)
    return structuredClone(result)
  }

  undo() {
    const previous = this.history.pop()
    if (!previous) return false
    this.current = previous
    this.structuralRevision = ++this.version
    return true
  }

  // A fresh UTF-8 sandbox snapshot, not a container or a persisted session journal.
  saveToDirectory(dir: string) {
    mkdirSync(dir, { recursive: true })
    if (readdirSync(dir).length) throw new Error('sandbox-not-empty')
    mkdirSync(join(dir, '.guoling'))
    for (const key of Object.keys(documents) as (keyof typeof documents)[]) {
      writeFileSync(join(dir, '.guoling', key + '.json'), JSON.stringify(this.current[key]), { flag: 'wx' })
    }
    for (const [path, content] of Object.entries(this.current.files)) {
      const target = join(dir, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content, { flag: 'wx' })
    }
  }

  static loadFromDirectory(dir: string) {
    const read = (key: keyof typeof documents) => JSON.parse(readFileSync(join(dir, '.guoling', key + '.json'), 'utf8'))
    const files: Record<string, string> = {}
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const path = join(entry.parentPath, entry.name)
      const key = relative(dir, path).split(sep).join('/')
      if (!key.startsWith('.guoling/')) files[key] = readFileSync(path, 'utf8')
    }
    return new ProjectEditPrototype({
      manifest: read('manifest'), deck: read('deck'), canvas: read('canvas'), bindings: read('bindings'), files,
    })
  }
}
