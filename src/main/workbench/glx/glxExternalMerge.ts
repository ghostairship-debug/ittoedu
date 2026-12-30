import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { parseProject, projectDocumentSchemas, serializeProjectDocuments, type ProjectData } from '../../../core/v2/guolingProject'
import { assertSourcePath, pathKey } from '../../../core/v2/projectPaths'
import { mergedDocumentSource, planDocumentSourceMerge } from '../../../shared/document/sourceMerge'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { planProgramScriptMerge } from '../../../shared/html/programScriptMerge'
import { mergeGlxSource } from '../../../shared/html/v2/mergeGlxSource'
import { moduleImportReferences } from '../../../shared/runtime/moduleImportReferences'
import type { GlxExternalDecision, GlxExternalItem, GlxExternalReview } from '../../../shared/workbench/glxExternal'
import { mergeOfficeDraft, mergeReturnedPptx, returnedPptxObjects, type OfficeValueResolver } from '../office/officeDraftMerge'
import { OfficePackage } from '../office/officePackage'
import { sheets } from '../office/xlsxContent'
import { planKeyedMerge } from './keyedWorkbookMerge'

export type Originals = ProjectData['files']
type Content = Originals[string]
type Choice = GlxExternalDecision['choice']
type Copy = { path: string; target?: string; content: Content }
type KeyedMerge = ReturnType<typeof planKeyedMerge>
export type MergedBooks = Map<string, { local: Uint8Array; incoming: Uint8Array; merge: KeyedMerge }>
export const originalBytes = (value: Content) => typeof value === 'string' ? Buffer.from(value) : value
const same = (a?: Content, b?: Content) => a === b || a !== undefined && b !== undefined
  && Buffer.compare(originalBytes(a), originalBytes(b)) === 0
export { same as sameOriginal }
const preview = (value?: Content) => value === undefined ? undefined : typeof value === 'string'
  ? value : '二进制原件 · ' + value.length + ' 字节'
export function originals(data: ProjectData, sourcePath?: string): Originals {
  if (!sourcePath) return { ...data.files, ...serializeProjectDocuments(data) }
  return Object.hasOwn(data.files, sourcePath) ? { [sourcePath]: data.files[sourcePath]! } : {}
}

// Resolve only the same proven Office owner. A workbook may reorder sheets,
// but an old part number alone cannot establish that it is still the same sheet.
function officeMerge(path: string, base: Uint8Array, local: Uint8Array, incoming: Uint8Array, project: ProjectData) {
  const sheetNames = new Map<string, string>()
  if (/\.xlsx$/i.test(path)) {
    const packages = [base, local, incoming].map(bytes => new OfficePackage(bytes))
    const original = sheets(packages[0])
    for (const sheet of original) sheetNames.set(sheet.part, sheet.name)
    for (const pkg of packages.slice(1)) {
      const branch = sheets(pkg)
      for (const sheet of original) {
        const matches = branch.filter(item => item.sheetId === sheet.sheetId)
        if (!sheet.sheetId || matches.length !== 1 || matches[0]!.part !== sheet.part)
          throw new Error('工作表身份已变化，无法逐格确认 ' + sheet.name)
      }
    }
    const links = project.bindings.links.filter(link => link.from.path === path)
    if (links.some(link => link.from.keyColumn)) {
      const merged = planKeyedMerge(packages, links, () => mergeOfficeDraft(base, local, incoming, true).bytes)
      return { merged, conflicts: [], resolve: undefined }
    }
  }
  const values: Parameters<OfficeValueResolver>[0][] = []
  function merge(pick: OfficeValueResolver) {
    if (/\.pptx$/i.test(path)) return mergeReturnedPptx(base, local, incoming, pick)
    return mergeOfficeDraft(base, local, incoming, /\.xlsx$/i.test(path), pick).bytes
  }
  const merged = merge(value => { values.push(value); return 'proposed' })
  const conflicts = values.map(value => {
    const sheet = [...sheetNames].find(([part]) => value.location.startsWith(part + '/'))
    const cell = value.location.match(/(?:^|:)c\[([A-Z]+\d+)\]|\/c\[([A-Z]+\d+)\]/)
    const field = sheet && cell ? sheet[1] + '!' + (cell[1] ?? cell[2]) : value.label ?? value.location
    return { field, base: value.base, local: value.proposed, returned: value.latest }
  })
  return { merged, conflicts, resolve: (choices: Choice[]) => {
    let cursor = 0
    return merge(value => {
      if (value.location !== values[cursor]?.location) throw new Error('Office 字段已改变，请重新比较')
      return choices[cursor++] === 'returned' ? 'latest' : 'proposed'
    })
  } }
}

function textMerge(path: string, base: string, local: string, incoming: string) {
  const text = mergeGlxSource(path, base, local, incoming)
  if (text !== undefined) return { merged: text, conflicts: [], resolve: () => text }
  const html = /\.html?$/i.test(path)
  const plan = html || /\.[cm]?js$/i.test(path)
    ? planProgramScriptMerge(base, local, incoming, html ? 'html' : 'module')
    : planDocumentSourceMerge(base, local, incoming)
  if (!plan.conflicts.length) throw new Error('原件结构已改变，不能可靠定位同一处修改')
  const conflicts = plan.conflicts.map(hunk => ({
    field: hunk.label || '第 ' + (base.slice(0, hunk.from).split('\n').length) + ' 行 · ' + hunk.contextBefore.slice(-30),
    base: hunk.base, local: hunk.local, returned: hunk.remote,
  }))
  return { merged: mergedDocumentSource(plan), conflicts, resolve: (choices: Choice[]) => mergedDocumentSource({
    ...plan, conflicts: plan.conflicts.map((hunk, i) => ({ ...hunk, resolution: choices[i] === 'returned' ? hunk.remote : hunk.local })),
  }) }
}

function dependencies(path: string, source?: Content) {
  const refs = new Set<string>()
  if (typeof source !== 'string') return refs
  try {
    if (/\.html?$/i.test(path)) {
      for (const tag of scanHtmlSource(source).tokens) if (tag.kind === 'start-tag')
        for (const attr of tag.attributes ?? []) if (['src', 'href', 'poster'].includes(attr.name) && attr.decodedValue) refs.add(attr.decodedValue)
    } else if (/\.[cm]?js$/i.test(path)) {
      for (const ref of moduleImportReferences(source, { commonJs: true })) if (ref.reference) refs.add(ref.reference)
    } else if (posix.basename(path) === 'package.json') {
      const pkg = JSON.parse(source)
      for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) refs.add(name + '@' + version)
    }
  } catch { /* Unparsed files still belong to the author and are never trimmed. */ }
  return refs
}

function renamedPaths(base: Originals, incoming: Originals) {
  const removed = Object.keys(base).filter(name => !Object.hasOwn(incoming, name) && !name.startsWith('.guoling/'))
  const added = Object.keys(incoming).filter(name => !Object.hasOwn(base, name) && !name.startsWith('.guoling/'))
  const names = new Map<string, string>()
  for (const path of added) {
    const matches = removed.filter(old => same(base[old], incoming[path]))
    if (matches.length === 1 && added.filter(other => same(incoming[other], incoming[path])).length === 1) names.set(path, matches[0]!)
  }
  return names
}

function remap(data: ProjectData, before: string, after: string) {
  if (data.manifest.entry === before) data.manifest.entry = after
  for (const owner of [...data.deck.pages, ...data.canvas.blocks]) if (owner.path === before) owner.path = after
  for (const owner of [data.deck, ...data.deck.sections ?? [], ...data.deck.pages, ...data.canvas.states])
    if (owner.background?.image === before) owner.background.image = after
  for (const block of data.canvas.blocks) if (block.captions === before) block.captions = after
  for (const link of data.bindings.links) for (const end of [link.from, link.to]) if (end.path === before) end.path = after
  for (const group of data.bindings.scheduleGroups ?? []) {
    if (pathKey(group.path) === pathKey(before)) group.path = after
    for (const member of group.members) if ('path' in member && pathKey(member.path) === pathKey(before)) member.path = after
  }
  for (const move of data.bindings.workbookMoves ?? []) if (move.path === before) move.path = after
  for (const view of [...data.bindings.publicCells ?? [], ...data.bindings.trials ?? []]) {
    if (view.path === before) view.path = after
    if (view.pages) view.pages = view.pages.map(path => path === before ? after : path)
  }
}

// Reserve the accepted files and explicit destinations before choosing any
// automatic names. ZIP entry order must not decide which original survives.
function addCopies(files: Originals, copies: Copy[]) {
  if (!copies.length) return
  const taken = new Set(Object.keys(files).map(pathKey))
  for (const { path, target, content } of copies.sort((a, b) => Number(!!b.target) - Number(!!a.target))) {
    const { dir, name, ext } = posix.parse(path)
    let copy = target ?? posix.join(dir, name + '-外改' + ext)
    if (!target) for (let n = 2; taken.has(pathKey(copy)); n++) copy = posix.join(dir, name + '-外改-' + n + ext)
    assertSourcePath(copy)
    if (taken.has(pathKey(copy))) throw new Error('另存路径已有文件：' + copy)
    files[copy] = content
    taken.add(pathKey(copy))
  }
}

export function prepareExternalMerge(input: {
  sessionId: string; revision: number; project: ProjectData; sourcePath?: string; base?: Originals; incoming: Originals; automatic?: boolean
}) {
  const { sessionId, sourcePath, project, incoming, revision } = input
  const base = input.base ?? {}, current = originals(project, sourcePath)
  const review: GlxExternalReview = { sessionId, revision, reviewId: randomUUID(), items: [], dependencies: [] }
  const renamed = renamedPaths(base, incoming), displaced = new Set(renamed.values())
  const steps: Array<(files: Originals, choices: Map<string, GlxExternalDecision>, pending: Set<string>,
    moves: Map<string, string>, mergedBooks: MergedBooks) => Copy | undefined> = []
  for (const path of new Set([...Object.keys(incoming), ...Object.keys(base)])) {
    if (displaced.has(path)) continue
    const previousPath = renamed.get(path), originalPath = previousPath ?? path
    const metadata = path.startsWith('.guoling/')
    const sent = base[originalPath], local = current[originalPath], returned = incoming[path]
    if (metadata && returned === undefined || !previousPath && (same(sent, returned) || same(local, returned))) continue
    const beforeRefs = dependencies(originalPath, sent), afterRefs = dependencies(path, returned)
    for (const ref of afterRefs) if (!beforeRefs.has(ref)) review.dependencies.push(path + ' 新增引用 ' + ref)
    for (const ref of beforeRefs) if (!afterRefs.has(ref)) review.dependencies.push(path + ' 移除引用 ' + ref)
    const rows: GlxExternalItem[] = []
    const add = (row: Omit<GlxExternalItem, 'id' | 'path'>) => {
      const item = { id: String(review.items.length), path, ...row }
      review.items.push(item)
      rows.push(item)
    }
    const known = !!input.base
    let reason = !known ? '没有可靠基稿，请对照后选择。' : undefined
    let merged: Content | KeyedMerge | undefined, resolve: ((choices: Choice[]) => Content) | undefined
    if (previousPath && Object.hasOwn(current, path)) reason = '改名后的路径已被当前稿使用'
    else if (!input.automatic && known && !previousPath && same(sent, local)
      && sent instanceof Uint8Array && returned instanceof Uint8Array && /\.pptx$/i.test(path)) {
      try {
        const objects = returnedPptxObjects(sent, returned)
        if (objects) {
          for (const item of objects.changes)
            add({ ...item, local: item.base, kind: 'changed', choices: ['local', 'returned', 'defer'], suggested: 'returned' })
          resolve = choices => objects.choose(choices.map(choice => choice === 'local'))
        }
      } catch { /* Unrecognized presentation structures remain available as whole originals. */ }
    } else if (known && !same(sent, local)) {
      try {
        const result = typeof sent === 'string' && typeof local === 'string' && typeof returned === 'string'
          ? textMerge(path, sent, local, returned)
          : sent instanceof Uint8Array && local instanceof Uint8Array && returned instanceof Uint8Array && /\.(xlsx|docx|pptx)$/i.test(path)
            ? officeMerge(originalPath, sent, local, returned, project) : undefined
        if (result) {
          merged = result.merged
          resolve = result.resolve
          for (const cell of result.conflicts) add({ ...cell, kind: 'conflict', choices: ['local', 'returned', 'defer'],
            suggested: 'defer', reason: '同一处被双方更改，其他可定位改动将一并合入。' })
        } else reason = local === undefined ? '原件已从当前稿移除。' : '双方都改过此原件，请保留或另存副本。'
      } catch (error) { reason = error instanceof Error ? error.message : '无法确认原件身份。' }
    }
    if (!rows.length) {
      const choices: Choice[] = ['local', 'defer']
      if (!previousPath || !Object.hasOwn(current, path)) choices.push('returned')
      if (merged !== undefined) choices.push('merged')
      if (!metadata && returned !== undefined) choices.push('copy')
      const kind = previousPath ? 'renamed' : local === undefined && sent !== undefined ? 'missing' : reason ? 'conflict'
        : returned === undefined ? 'deleted' : sent === undefined ? 'added' : 'changed'
      add({ previousPath, kind, reason, binary: [sent, local, returned].some(value => value instanceof Uint8Array),
        base: preview(sent), local: preview(local), returned: preview(returned),
        merged: typeof merged === 'function' ? '按业务键核对后合并' : preview(merged),
        choices, suggested: reason ? 'defer' : merged !== undefined ? 'merged' : 'returned' })
    }
    steps.push((files, choices, pending, moves, mergedBooks) => {
      const decisions: GlxExternalDecision[] = rows.map(row => choices.get(row.id) ?? { id: row.id, choice: row.suggested })
      if (decisions.some(d => d.choice === 'defer')) { pending.add(path); pending.add(originalPath); return }
      const first = decisions[0]!
      if (first.choice === 'copy' && returned !== undefined) return { path, target: first.path, content: returned }
      if (rows[0]!.field && resolve) files[path] = resolve(decisions.map(item => item.choice))
      else if (first.choice === 'local') return
      else if (first.choice === 'merged' && merged !== undefined)
        files[path] = typeof merged === 'function' ? local! : merged
      else if (returned === undefined) delete files[path]
      else files[path] = returned
      if (/\.xlsx$/i.test(path) && (first.choice === 'merged' || rows[0]!.field && resolve)) {
        // Coordinate merges already have a resolved preview. Keep the untouched
        // incoming bytes for both kinds until the metadata decisions are known.
        const resolved = files[path] as Uint8Array
        mergedBooks.set(path, { local: local as Uint8Array, incoming: returned as Uint8Array,
          merge: typeof merged === 'function' ? merged : () => resolved })
      }
      if (previousPath) { moves.set(previousPath, path); delete files[previousPath] }
    })
  }
  return { review, apply(decisions: GlxExternalDecision[]) {
    const choices = new Map(decisions.map(decision => [decision.id, decision]))
    if (choices.size !== decisions.length || decisions.some(d => !review.items.some(item => item.id === d.id && item.choices.includes(d.choice))))
      throw new Error('合回选择已失效，请重新对照。')
    const files = originals(project), pending = new Set<string>(), moves = new Map<string, string>()
    const mergedBooks: MergedBooks = new Map()
    const copies: Copy[] = []
    for (const step of steps) {
      const copy = step(files, choices, pending, moves, mergedBooks)
      if (copy) copies.push(copy)
    }
    addCopies(files, copies)
    const documents: Record<string, string> = {}
    for (const path of Object.keys(files)) if (path.startsWith('.guoling/')) {
      if (typeof files[path] !== 'string') throw new Error('工程关系文件不是有效文本：' + path)
      documents[path] = files[path] as string
      delete files[path]
    }
    // Apply the selected metadata first. References in unchanged sections
    // (or a partly updated incoming section) may still name the old file.
    const result = Object.fromEntries(Object.entries(projectDocumentSchemas).map(([name, schema]) => {
      const path = '.guoling/' + name + '.json'
      try { return [name, schema.parse(JSON.parse(documents[path]!))] }
      catch { throw new Error('回件中的工程关系文件无效：' + path) }
    })) as Omit<ProjectData, 'files'>
    const candidate = { ...result, files }
    for (const [from, to] of moves) remap(candidate, from, to)
    if (result.manifest.projectId !== project.manifest.projectId || result.manifest.encryption !== project.manifest.encryption)
      throw new Error('回件不能更改当前工程身份或保护设置。')
    return { project: parseProject(candidate), pending, mergedBooks, moves }
  } }
}
