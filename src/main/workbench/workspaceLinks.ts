import path from 'node:path'
import { promises as fs } from 'node:fs'
import type { ProgramDraftReader } from './htmlImport/workspaceProgramFiles'
import { createHash } from 'node:crypto'
import { strFromU8, unzipSync } from 'fflate'
import { imageSourceAssetId } from '../../core/course/embeddedImage'
import { isLinkableProgram, programContentVersion } from '../../core/course/embeddedProgram'
import { webAssetIds } from '../../core/components/library/references'
import { usedOriginalIds } from '../../core/course/embeddedSourceLink'
import { assertSourcePath } from '../../core/v2/projectPaths'
import { documentRelativePathSchema } from '../../shared/document/resources'
import { describeWorkbookCells } from '../../shared/workbench/workbookRuntime'
import { workbookAreas, workspaceFormatMatches, workspaceSourceName, type WorkspaceSourceFormat } from '../../shared/workbench/workspaceLinks'
import { officeSourceLabel } from '../../shared/workbench/officeFields'
import { courseProjectV10Schema } from '../../shared/contracts/component-platform/schema'
import { embeddedSourceVersion, programWorkbooks, type EmbeddedWorkbookOrigin } from '../../shared/contracts/component-platform/project'
import type { WorkspaceProgramSource, WorkspaceLinkInspection, WorkspaceLinksRequest, WorkspaceReference, WorkspaceOfficeSource } from '../../shared/workbench/workspaceLinks'
import type { WorkspaceFiles } from './WorkspaceFiles'
import type { AuthorizedProjectRead } from './workspaceEmbeddedReferences'
import { inspectOfficeFieldsOffThread } from './office/officeContentWorker'
import { tagPrefix } from './office/workspaceFieldsMarker'
import { openWorkspaceVersion, restoredWorkspaceBoundary, restoredWorkspaceRoots } from './workspaceVersions'

const key = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name
const relative = (root: string, file: string) => path.relative(root, file).split(path.sep).join('/')

export async function resolveSource(root: string, name: string) {
  const expected = path.join(root, documentRelativePathSchema.parse(name))
  const file = await fs.realpath(expected)
  if (key(file) !== key(expected)) throw new Error('请使用工作空间内的原文件，不能通过链接切换来源。')
  return file
}

export async function readWorkspaceWorkbook(files: WorkspaceFiles, workspaceId: string, relativePath: string) {
  if (!/\.xlsx$/i.test(relativePath)) throw new Error('请选择工作空间内的 XLSX 工作簿。')
  return readWorkspaceSource(files, workspaceId, relativePath)
}

/** Host authority, separate from IPC. Return undefined for a legacy archive;
 * throw on denial. Pinned history must never use a live session. */
export type WorkspaceProjectReader = (source: { workspaceId: string; path: string }) =>
  AuthorizedProjectRead | undefined | Promise<AuthorizedProjectRead | undefined>

async function authorizedProject(read: WorkspaceProjectReader | undefined, workspaceId: string, path: string) {
  if (!read || !/\.glx$/i.test(path)) return
  assertSourcePath(path)
  return read({ workspaceId, path })
}

export async function readWorkspaceSource(files: WorkspaceFiles, workspaceId: string, relativePath: string, workbookFrom?: readonly string[],
  embedded?: EmbeddedWorkbookOrigin | string, commit?: string, versionDirectory?: string,
  readProject?: WorkspaceProjectReader): Promise<WorkspaceOfficeSource> {
  const root = files.registeredRoot(workspaceId)
  if (embedded !== undefined ? !/\.glx$/i.test(relativePath) : !workspaceSourceName(relativePath))
    throw new Error('请选择工作空间内的 Office 原件、图片、网页、分层设计稿或工程里的工作簿。')
  if (commit) {
    if (!embedded || typeof embedded === 'string') throw new Error('请从本地版本选择文件。')
    const { readGlxWorkbook } = await import('./workspaceEmbeddedReferences.js')
    const version = await openWorkspaceVersion(files, workspaceId, commit, versionDirectory)
    return { path: relativePath, embedded, ...readGlxWorkbook(await version.read(relativePath), embedded) }
  }
  async function readSaved() {
    const file = await resolveSource(root.resolvedPath, relativePath)
    if (await restoredWorkspaceBoundary(root, file, versionDirectory)) throw new Error('请将版本副本目录作为工作空间打开。')
    return { file, bytes: await fs.readFile(file) }
  }
  if (embedded !== undefined) {
    const { readGlxWorkbook, workspaceEmbeddedWorkbooks } = await import('./workspaceEmbeddedReferences.js')
    const active = await authorizedProject(readProject, workspaceId, relativePath)
    const bytes = active ?? (await readSaved()).bytes
    if (typeof embedded === 'string') {
      const candidates = workspaceEmbeddedWorkbooks(bytes)
      const matches = candidates.filter(book => !embedded || book.name === embedded || book.assetId === embedded)
      if (matches.length !== 1) throw new Error(candidates.length
        ? '请在 workbook 指定一本工作簿的名称或标识。可选 ' + candidates.map(book => book.name + '（' + book.assetId + '）').join('、')
        : '该工程没有在用的内嵌工作簿。')
      embedded = matches[0]
    }
    return { path: relativePath, embedded, ...readGlxWorkbook(bytes, embedded) }
  }
  const { file, bytes } = await readSaved()
  const version = createHash('sha256').update(bytes).digest('hex')
  const from = /\.xlsx$/i.test(file) && workbookFrom?.length
    ? [...new Set(workbookFrom)].filter(previous => previous !== version) : []
  const workbookChanges = from.length ? await files.workbookChanges?.(file, from, version) : undefined
  return { path: relativePath, name: path.basename(file), bytes, version, ...(workbookChanges && { workbookChanges }) }
}

// Traverse only when the user asks for a picker or a reverse lookup. The
// document itself owns every relationship. No background catalog is needed.
async function* matchingFiles(root: string, matches: (name: string) => boolean, skipped: string[],
  isolated: (directory: string) => Promise<boolean>, folder = ''): AsyncGenerator<string> {
  const dir = folder ? await resolveSource(root, folder) : root
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith('~$')) continue
    const name = folder ? folder + '/' + entry.name : entry.name
    if (entry.isFile() && matches(entry.name)) yield name
    if (entry.isDirectory() && !['.git', 'node_modules'].includes(entry.name)) {
      try {
        if (!await isolated(path.join(dir, entry.name))) yield* matchingFiles(root, matches, skipped, isolated, name)
      }
      catch { skipped.push(name + '/') }
    }
  }
}

async function listWorkspaceSources(files: WorkspaceFiles, workspaceId: string, format: WorkspaceSourceFormat) {
  const root = files.registeredRoot(workspaceId)
  const names: string[] = []
  const matches = (name: string) => workspaceFormatMatches(name, format)
  for await (const file of matchingFiles(root.resolvedPath, matches, [], await restoredWorkspaceRoots(root))) names.push(file)
  return names.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
}

async function listProjectWorkbooks(files: WorkspaceFiles, workspaceId: string, commit?: string, readProject?: WorkspaceProjectReader) {
  const root = files.registeredRoot(workspaceId)
  const { projectWorkbookChoices } = await import('./workspaceEmbeddedReferences.js')
  const books: Array<{ path: string; embedded: EmbeddedWorkbookOrigin; hint?: string }> = []
  const match = (item: string) => /\.glx$/i.test(item)
  const archive = commit && await openWorkspaceVersion(files, workspaceId, commit)
  const names = archive ? archive.paths.filter(match)
    : matchingFiles(root.resolvedPath, match, [], await restoredWorkspaceRoots(root))
  for await (const name of names) {
    try {
      const bytes = archive ? await archive.read(name) :
        await authorizedProject(readProject, workspaceId, name) ?? await fs.readFile(await resolveSource(root.resolvedPath, name))
      for (const item of projectWorkbookChoices(bytes)) books.push({ path: name, ...item })
    } catch { /* An unreadable project has no selectable original. */ }
  }
  return books.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }) || a.embedded.name.localeCompare(b.embedded.name, 'zh-CN'))
}

type BookIdentity = Pick<EmbeddedWorkbookOrigin, 'projectId' | 'assetId'>
type SourceUse = Pick<WorkspaceReference, 'source' | 'location' | 'mode' | 'commit' | 'placement' | 'embedded' | 'origin' | 'areas'> & {
  /** A GLX can pass on this particular workbook, never all its other contents. */
  adoptedBook?: BookIdentity
  adopted?: string
  locallyEdited?: boolean
  paths?: readonly string[]
}

/** Read only the GLX manifest and resource index. A reverse lookup does not need to inflate
 * embedded workbooks, media, or every program in every project. */
export async function workspaceSourceUses(name: string, bytes: Uint8Array | AuthorizedProjectRead): Promise<SourceUse[]> {
  // .guoling/ references are internal to this project. The inventory below
  // owns these links. Never resolve their paths as ambient workspace files.
  if ('snapshot' in bytes) return []
  if (/\.glx$/i.test(name)) {
    const files = unzipSync(bytes, { filter: file => file.name === 'project.json' || file.name === 'resource-index.json' })
    const manifest = files['project.json']
    if (!manifest) throw new Error('缺少工程说明。')
    const raw = JSON.parse(strFromU8(manifest))
    if (raw?.schemaVersion === 10) return [] // Precedes workspace links.
    const project = courseProjectV10Schema.parse(raw)
    let versions: Record<string, string> | undefined
    const placed = new Set<string>()
    const uses = Object.values(project.instances).flatMap((instance): SourceUse[] => {
      const refs: SourceUse[] = []
      const placement = { projectId: project.id, instanceId: instance.id }
      const program = instance.authoring?.programLink
      if (program) {
        if (files['resource-index.json']) versions ??= JSON.parse(strFromU8(files['resource-index.json'])).paths
        const resources = Object.fromEntries(webAssetIds(instance, project.definitions[instance.definitionId])
          .flatMap(id => {
            const asset = project.assets[id], version = asset && versions?.[asset.path]
            return version ? [[id, version]] : []
          }))
        const locallyEdited = isLinkableProgram(project, instance) && programContentVersion(instance.data, resources) !== program.adopted
        refs.push({ source: program.path, placement, location: (instance.name || '网页') + ' · HTML 程序',
          mode: program.mode, adopted: program.version, commit: program.commit, paths: program.paths, locallyEdited })
      }
      const { workbook, officeView: office, designView } = instance.authoring ?? {}
      const image = imageSourceAssetId(project, instance)
      const view = image ? { assetId: image } : workbook ?? office ?? designView
      for (const source of view ? [view] : programWorkbooks(instance.authoring)) {
        const { assetId } = source
        const asset = project.assets[assetId], link = asset?.workspaceLink
        if (!link) continue
        placed.add(assetId)
        if (image && files['resource-index.json']) versions ??= JSON.parse(strFromU8(files['resource-index.json'])).paths
        const local = image ? versions?.[asset.path] : embeddedSourceVersion(asset)
        const book = 'sheet' in source ? source : undefined
        const area = image ? '图片' : book ? 'read' in book && !book.range ? describeWorkbookCells(book) : book.sheet + '!' + book.range
          : !office ? '分层画板'
          : office.format === 'docx' ? (office.start || office.end ? '第 ' + (office.start ?? 1) + ' 至 ' + (office.end ?? '末') + ' 段' : '全文')
          : '幻灯片 · ' + path.posix.basename(office.slidePart, '.xml')
        const position = instance.name || asset.filename || (image ? path.posix.basename(link.path) : '网页')
        refs.push({ source: link.path, placement, mode: link.mode, adopted: link.version, commit: link.commit,
          ...(book && { areas: workbookAreas(book), adoptedBook: { projectId: project.id, assetId } }),
          ...(link.embedded && { embedded: link.embedded }),
          locallyEdited: local !== undefined && local !== link.version, location: position + ' · ' + area })
      }
      return refs
    })
    // A PPT paragraph can read an unplaced Word document, which itself
    // consumes a workbook. Include both in lookup and version collection.
    for (const id of usedOriginalIds(project)) {
      if (placed.has(id)) continue
      const asset = project.assets[id], link = asset?.workspaceLink
      if (!link || (!asset.workbookVersion && !asset.officeVersion)) continue
      uses.push({ source: link.path, mode: link.mode, adopted: link.version, commit: link.commit,
        ...(asset.workbookVersion && { adoptedBook: { projectId: project.id, assetId: id } }),
        ...(link.embedded && { embedded: link.embedded }),
        locallyEdited: embeddedSourceVersion(asset) !== link.version,
        location: (asset.filename || path.posix.basename(link.path)) + ' · 工程内部引用' })
    }
    return uses
  }
  if (!/\.(docx|pptx)$/i.test(name)) return []
  // Ordinary documents contain no references. Look only at the text parts,
  // avoiding an Office editor worker and all its images for each non-match.
  const parts = unzipSync(bytes, { filter: file => /^(word\/document|ppt\/slides\/slide\d+)\.xml$/i.test(file.name) })
  if (!Object.keys(parts).length) throw new Error('无法读取 Office 正文。')
  if (!Object.values(parts).some(part => Buffer.from(part.buffer, part.byteOffset, part.length).includes(tagPrefix))) return []
  const { fields, paragraphs } = await inspectOfficeFieldsOffThread(bytes)
  const labels = new Map(paragraphs.map(p => [p.id, p.label]))
  return fields.map(({ source, paragraphId, conflict, adoptedVersion, id, duplicateId, value }) => ({
    source: source.path, mode: source.mode, commit: source.commit, adopted: adoptedVersion, locallyEdited: conflict,
    ...('embedded' in source && source.embedded && { embedded: source.embedded }),
    ...(!duplicateId && { placement: { fieldId: id } }),
    origin: 'target' in source ? { word: source.target } : adoptedVersion ? { sheet: source.sheet, cell: source.cell,
      version: adoptedVersion, ...(source.embedded && { embedded: source.embedded }) } : undefined,
    location: [labels.get(paragraphId), officeSourceLabel(source), value && '「' + (value.length > 40 ? value.slice(0, 39) + '…' : value) + '」'].filter(Boolean).join(' · '),
  }))
}

async function inspectLinks(files: WorkspaceFiles, workspaceId: string, entryId: string,
  readProject?: WorkspaceProjectReader): Promise<WorkspaceLinkInspection> {
  const current = files.registeredRoot(workspaceId)
  const root = current.resolvedPath
  const entry = await files.resolveEntry(workspaceId, entryId)
  const nested = await restoredWorkspaceBoundary(current, entry.resolvedPath)
  if (nested) throw new Error('这是单独取出的版本。请将「' + path.basename(nested) + '」作为工作空间打开，再查看关联。')
  const name = relative(root, entry.resolvedPath)
  const workbook = /\.xlsx$/i.test(name)
  const result: WorkspaceLinkInspection = { path: name, references: [], via: [], skipped: [] }
  // Join the saved relationships while reading each document only once.
  // Several fields can connect the same files. Collapse those before walking.
  const address = (file: string, book?: BookIdentity) => JSON.stringify([key(file), book?.projectId, book?.assetId])
  const downstream = new Map<string, Map<string, { destination: string; manual: boolean }>>()
  const versions = new Map<string, string | null>()
  async function inspect(destination: string) {
    const filename = await resolveSource(root, destination)
    const bytes = await authorizedProject(readProject, workspaceId, destination) ?? await fs.readFile(filename)
    if (destination === name && /\.glx$/i.test(name)) {
      const { workspaceEmbeddedInventory } = await import('./workspaceEmbeddedReferences.js')
      Object.assign(result, workspaceEmbeddedInventory(bytes))
    }
    const uses = await workspaceSourceUses(destination, bytes)
    for (const use of uses) {
      if (use.mode !== 'pinned') {
        // Looking up a whole file includes every workbook it supplies. Later
        // steps only follow the exact workbook adopted at the previous step.
        const origin = address(use.source, key(use.source) === key(name) ? undefined : use.embedded)
        const next = downstream.get(origin) ?? new Map<string, { destination: string; manual: boolean }>()
        const id = address(destination, use.adoptedBook)
        next.set(id, { destination, manual: use.mode === 'manual' || !!next.get(id)?.manual })
        downstream.set(origin, next)
      }
      const dependency = use.paths?.find(item => key(item) === key(name))
      if (destination !== name && key(use.source) !== key(name) && !dependency) continue
      const { source, location, mode, commit, embedded } = use
      const identity = address(source, embedded)
      if (!versions.has(identity) && mode !== 'pinned') {
        const current = await (workspaceFormatMatches(source, 'html') ?
          import('./htmlImport/workspaceProgramFiles.js').then(module => module.readWorkspaceProgramFiles(files, workspaceId, source)) :
          readWorkspaceSource(files, workspaceId, source, undefined, embedded, undefined, undefined, readProject)).catch(() => undefined)
        versions.set(identity, current?.version ?? null)
      }
      const current = versions.get(identity)
      const state = use.locallyEdited ? 'local' : mode === 'pinned' ? 'pinned' : !current ? 'unavailable'
        : !use.adopted ? 'linked' : current === use.adopted ? 'current' : 'changed'
      result.references.push({ source: dependency ?? source, destination, mode, state, commit, ...(use.placement && { placement: use.placement }),
        ...(use.areas && { areas: use.areas }),
        ...(use.origin && mode !== 'pinned' && current && ('word' in use.origin || use.origin.version === current) && { origin: use.origin }),
        ...(embedded && { embedded }), location: dependency ? location + ' · 经 ' + source
          : embedded && /\.glx$/i.test(destination) ? location + ' · 来源工作簿 ' + embedded.name : location })
    }
  }
  if (/\.(docx|pptx|glx)$/i.test(name)) await inspect(name)
  const consumers = workbook || /\.glx$/i.test(name) ? /\.(docx|pptx|glx)$/i : /\.docx$/i.test(name) ? /\.(pptx|glx)$/i : /\.glx$/i
  for await (const target of matchingFiles(root, file => consumers.test(file), result.skipped, await restoredWorkspaceRoots(current))) {
    if (key(target) === key(name)) continue
    try { await inspect(target) }
    catch { result.skipped.push(target) }
  }
  const routes = new Map<string, WorkspaceLinkInspection['via'][number]>()
  function follow(source: string, path: string[], manual: boolean) {
    for (const [id, { destination: project, manual: step }] of downstream.get(source) ?? []) {
      if (key(project) === key(name) || path.includes(project)) continue
      const needsRefresh = manual || step
      const chain = [...path, project]
      if (path.length) {
        const route = JSON.stringify(chain)
        routes.set(route, { source: name, document: path[0], ...(path.length > 1 && { intermediate: path.slice(1) }), project,
          mode: needsRefresh || routes.get(route)?.mode === 'manual' ? 'manual' : 'live' })
      }
      if (downstream.has(id)) follow(id, chain, needsRefresh)
    }
  }
  follow(address(name), [], false)
  result.via = [...routes.values()]
  return result
}

export async function readWorkspaceProgramSource(files: WorkspaceFiles, workspaceId: string,
  request: Extract<WorkspaceLinksRequest['request'], { action: 'program' }>, excludeRoots?: readonly string[],
  readDraft?: ProgramDraftReader): Promise<WorkspaceProgramSource> {
  const { readWorkspaceProgramFiles } = await import('./htmlImport/workspaceProgramFiles.js')
  if (request.includeDrafts && (!readDraft || request.commit || request.instance?.authoring?.programLink))
    throw new Error('请从当前工作空间嵌入独立副本，关联网页和历史版本只采用已保存的内容。')
  try {
    const source = await readWorkspaceProgramFiles(files, workspaceId, request.path, request.commit, undefined, excludeRoots,
      request.includeDrafts ? readDraft : undefined)
    const { paths, version } = source, notices = source.notices ?? []
    if (!request.instance || request.current === version && request.instance.authoring?.programOriginal?.version === version)
      return { paths, version, notices }
    const { prepareWorkspaceProgram } = await import('./contentApply/workspaceProgram.js')
    const prior = request.instance.authoring?.programOriginal
    let originalAdopted: string | undefined
    if (prior && !prior.adopted && !request.instance.authoring?.programLink && request.priorFiles && !request.overwrite) {
      const { recoverProgramBaseline } = await import('./htmlImport/embeddedProgramFiles.js')
      originalAdopted = await recoverProgramBaseline(request.instance, request.priorFiles).catch(() => undefined)
    }
    // A detached copy that differs from its baseline requires explicit
    // replacement. Preview exactly that candidate, including text overrides.
    // The author still has to approve it in planProgramAdoption.
    const assetVersions = request.assetVersions ?? {}
    const detachedConflict = prior && !request.instance.authoring?.programLink &&
      (prior.adopted ?? originalAdopted) !== programContentVersion(request.instance.data, assetVersions)
    const priorEntry = prior?.files.find(item => item.path === prior.entry)
    const folder = path.dirname(path.join(files.registeredRoot(workspaceId).resolvedPath, request.path))
    const projection = source.vite ? await (await import('./htmlImport/viteProgram.js')).buildProgramProjection(source,
      request.commit ? folder + ' @ ' + request.commit : folder, request.commit ? undefined : folder) : source
    const result = await prepareWorkspaceProgram({ instance: request.instance, html: projection.html,
      priorEntry: priorEntry && request.priorFiles?.[priorEntry.assetId],
      siblingFiles: projection.siblingFiles, overwrite: request.overwrite || detachedConflict, assetVersions })
    const { captureProgramOriginal } = await import('./htmlImport/programOriginal.js')
    // Keep the watched paths and version tied to the external directory alone.
    const members = new Map(source.siblingFiles)
    if ('generatedLock' in projection && projection.generatedLock) {
      members.set('package-lock.json', projection.generatedLock)
      notices.push('已将本次离线解析的 package-lock.json 保存在工程副本中，来源目录未改动。')
    }
    const original = captureProgramOriginal(request.path, source.entryBytes, members)
    return { paths, version, original, ...(originalAdopted && { originalAdopted }),
      edits: result.edits, data: result.data, notices: [...new Set([...notices, ...result.notices])] }
  } catch (error) {
    if (error instanceof Error && 'paths' in error && Array.isArray(error.paths))
      return { paths: error.paths, version: '', notices: [], unavailable: error.message }
    throw error
  }
}

export async function operateWorkspaceLinks(files: WorkspaceFiles, { workspaceId, request }: WorkspaceLinksRequest,
  readDraft?: ProgramDraftReader, readProject?: WorkspaceProjectReader) {
  const root = files.registeredRoot(workspaceId)
  await files.resolveEntry(workspaceId, root.rootEntryId)
  switch (request.action) {
    case 'scope': return await restoredWorkspaceBoundary(root, path.join(root.resolvedPath, request.path)) ?? null
    case 'workbooks': return listWorkspaceSources(files, workspaceId, 'xlsx')
    case 'project-workbooks': return listProjectWorkbooks(files, workspaceId, request.commit, readProject)
    case 'sources': return listWorkspaceSources(files, workspaceId, request.format)
    case 'program': return readWorkspaceProgramSource(files, workspaceId, request, undefined, readDraft)
    case 'read': return readWorkspaceSource(files, workspaceId, request.path, request.workbookFrom, request.embedded, request.commit, undefined, readProject)
    case 'inspect': return inspectLinks(files, workspaceId, request.entryId, readProject)
  }
}
