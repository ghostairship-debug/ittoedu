import { z } from 'zod'
import { columnPermutationSchema, rowPermutationSchema, workbookStructureOperations } from '../../shared/workbench/workbookStructureSchema'
import { position } from '../../shared/workbench/xlsxCoordinates'
import { isSourcePath, sourceIndex } from './projectPaths'

const object = z.strictObject
export const id = z.string().min(1).refine(s => !!s.trim() && !/^\s*=|<\/?[a-z][^>]*>|[\x00-\x1f]/i.test(s), 'Expected a name, not markup or a formula')
export const sourcePath = z.string().refine(isSourcePath, 'invalid-source-path')
const size = z.number().positive()
export const page = object({
  id, title: id, chapter: id.optional(), chapterPath: z.array(id).min(1).optional(),
  path: sourcePath, width: size, height: size, nextPageId: id.optional(),
})
export const block = object({
  id, pageId: id, path: sourcePath, shared: z.boolean().default(true), groupId: id.optional(),
  frame: object({ x: z.number(), y: z.number(), w: size, h: size, z: z.int() }),
  captions: sourcePath.regex(/\.vtt$/i).optional(),
})
export const camera = object({ id, pageId: id, blockId: id, name: id })
export const state = object({
  id, pageId: id, name: id, initial: z.boolean().optional(), visibleBlockIds: z.array(id).optional(),
})
const endpoint = object({ path: sourcePath, field: id })
const offset = object({ row: z.int().nonnegative(), column: z.int().nonnegative() })
export const binding = object({
  id, from: endpoint.extend({ sheet: id.optional(), offset: offset.optional() }), to: endpoint,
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
  pages: z.array(page).min(1), toc: z.array(chapter), navigation: z.enum(['linear', 'authored']).optional(),
})
export const canvasSchema = object({
  blocks: z.array(block), cameras: z.array(camera), states: z.array(state),
})
const cell = z.string().trim().toUpperCase().refine(address => !!position(address), 'invalid-cell')
export function directCell(field: string) {
  return /^\$?[a-z]{1,3}\$?\d+$/i.test(field) && position(field.replaceAll('$', ''))
}
const bookPath = sourcePath.regex(/\.xlsx$/i)
const workbook = { path: bookPath, sheet: id, sheetAlias: id.optional(), aliases: z.record(cell, cell).optional() }
const movement = z.union([...workbookStructureOperations.map(schema => schema.strict()), rowPermutationSchema, columnPermutationSchema])
export const bindingsSchema = object({
  links: z.array(binding),
  workbookMoves: z.array(object({ path: bookPath, edits: z.array(movement) })).optional(),
  publicCells: z.array(object({ ...workbook, cells: z.array(cell).min(1) })).optional(),
  trials: z.array(object({
    id, ...workbook, input: cell, minimum: z.int(), maximum: z.int(), outputs: z.array(cell).min(1),
  }).refine(t => t.minimum <= t.maximum, 'invalid-trial-range')).optional(),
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
  commit(next: ProjectData, expectedRevision: number): number | Promise<number>
}
type DocumentName = keyof typeof projectDocumentSchemas
type Page = z.output<typeof page>

// Split runs when a reorder separates members of one chapter. Each leaf owns its pages once.
export function buildToc(pages: readonly Page[]): Chapter[] {
  const toc: Chapter[] = []
  for (const p of pages) {
    if (p.chapterPath && p.chapter) throw new Error('ambiguous-chapter: ' + p.id)
    const names = p.chapterPath ?? [p.chapter]
    let siblings = toc
    for (const [index, name] of names.entries()) {
      const leaf = index === names.length - 1
      let node = siblings.at(-1)
      if (!node || node.chapter !== name || !!node.children === leaf) {
        node = { ...(name && { chapter: name }), pageIds: [] }
        siblings.push(node)
      }
      if (leaf) node.pageIds.push(p.id)
      else siblings = node.children ??= []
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

/** Validate cross-file invariants on a detached metadata graph. Binary values are read-only here. */
export function parseProject(input: unknown): ProjectData {
  const data = projectSchema.parse(input)
  const { manifest, deck, canvas, bindings } = data
  const getPage = unique(deck.pages)
  const getBlock = unique(canvas.blocks)
  unique(canvas.cameras)
  unique(canvas.states)
  unique(bindings.links)
  unique(bindings.trials ?? [])
  const file = sourceIndex(Object.keys(data.files))
  const source = manifest.media ? sourceIndex([...Object.keys(data.files), ...manifest.media]) : file
  manifest.entry = file(manifest.entry)
  const owners = new Map<string, boolean>([[manifest.entry, true]])
  for (const p of deck.pages) {
    p.path = file(p.path)
    if (p.nextPageId) getPage(p.nextPageId)
    owners.set(p.path, true)
  }
  if (JSON.stringify(deck.toc) !== JSON.stringify(buildToc(deck.pages))) throw new Error('invalid-toc')
  for (const b of canvas.blocks) {
    getPage(b.pageId)
    b.path = source(b.path)
    if (b.captions) b.captions = file(b.captions)
    if (owners.has(b.path) && !(owners.get(b.path) && b.shared)) throw new Error('private-source-reused')
    owners.set(b.path, b.shared)
  }
  for (const c of canvas.cameras) {
    if (getBlock(c.blockId).pageId !== c.pageId) throw new Error('wrong-camera-page')
  }
  const initial = new Set<string>()
  for (const s of canvas.states) {
    getPage(s.pageId)
    if (s.initial && initial.has(s.pageId)) throw new Error('multiple-initial-states')
    if (s.initial) initial.add(s.pageId)
    for (const key of s.visibleBlockIds ?? []) {
      if (getBlock(key).pageId !== s.pageId) throw new Error('wrong-state-page')
    }
  }
  const destinations = new Set<string>()
  for (const { from, to } of bindings.links) {
    from.path = file(from.path)
    to.path = file(to.path)
    if (/\.xlsx$/i.test(from.path) && directCell(from.field) && (!from.sheet || from.offset))
      throw new Error('单元格来源需要工作表名称，偏移只适用于具名区域。')
    const destination = JSON.stringify([to.path, to.field])
    if (destinations.has(destination)) throw new Error('ambiguous-binding-target: ' + to.field)
    destinations.add(destination)
  }
  const histories = new Set<string>()
  for (const item of bindings.workbookMoves ?? []) {
    item.path = file(item.path)
    if (histories.has(item.path)) throw new Error('duplicate-workbook-history')
    histories.add(item.path)
  }
  for (const item of [...bindings.publicCells ?? [], ...bindings.trials ?? []]) item.path = file(item.path)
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

/** Pass only the requested relationships through file.read, never contents or media bytes. */
export function readProjectSection<K extends Exclude<DocumentName, 'manifest'>>(data: ProjectData, section: K): ProjectData[K] {
  if (section !== 'deck' && section !== 'canvas' && section !== 'bindings') throw new Error('invalid-section')
  return structuredClone(data[section])
}

export function projectSummary(data: ProjectData, revision: number, pageId = data.deck.pages[0].id, selection: string[] = []) {
  const { deck, canvas } = data
  const current = deck.pages.find(p => p.id === pageId)
  if (!current) throw new Error('not-found: ' + pageId)
  const blocks = canvas.blocks.filter(b => b.pageId === pageId)
  return structuredClone({
    revision, pages: deck.pages.map(({ id, title, path }) => ({ id, title, path })),
    pageId, width: current.width, height: current.height, blocks,
    selection: selection.filter(key => blocks.some(b => b.id === key)),
    cameras: canvas.cameras.filter(c => c.pageId === pageId),
    states: canvas.states.filter(s => s.pageId === pageId).map(({ id, name }) => ({ id, name })),
  })
}
