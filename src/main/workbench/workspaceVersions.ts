import { spawn } from 'node:child_process'
import { documentRelativePathSchema } from '../../shared/document/resources'
import { workspaceFormatMatches, workspaceSourceName } from '../../shared/workbench/workspaceLinks'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { EmbeddedWorkbookOrigin } from '../../shared/workbench/workbookStructureSchema'
import type { RegisteredWorkspaceRoot, WorkspaceOperationResult } from '../../shared/workbench/workspaceFiles'
import type { WorkspaceDiskVersion, WorkspaceVersion, WorkspaceVersionFile, WorkspaceVersionRelation, WorkspaceVersionRestore,
  WorkspaceVersionSources, WorkspaceVersionsRequest, WorkspaceVersionsResponse } from '../../shared/workbench/workspaceVersions'
import type { WorkspaceFiles } from './WorkspaceFiles'

// Use a bare repository outside the user's project. Never stage, commit or
// switch branches in their working tree, even when the app was launched by Git.
function git(directory: string, args: string[], input = ''): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_AUTHOR_NAME: '果铃', GIT_AUTHOR_EMAIL: 'guoling@localhost',
    GIT_COMMITTER_NAME: '果铃', GIT_COMMITTER_EMAIL: 'guoling@localhost',
  }
  for (const key of ['PATH', 'PATHEXT', 'SystemRoot', 'WINDIR', 'HOME', 'TEMP', 'TMP', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['--git-dir=.', ...args], { cwd: directory, env, windowsHide: true })
    const chunks: Buffer[] = []
    let stderr = ''
    child.on('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT'
      ? new Error('本机未找到 Git，请安装 Git 后重新启动果铃。') : error))
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.stdin.on('error', error => { stderr ||= error.message })
    child.stdin.end(input)
    child.on('close', code => {
      if (code !== 0) reject(new Error('本地版本库操作失败。' + stderr.trim()))
      else resolve(Buffer.concat(chunks))
    })
  })
}

async function repository(root: RegisteredWorkspaceRoot, storageRoot?: string) {
  const base = storageRoot ?? path.join((await import('electron')).app.getPath('userData'), 'workbench-v2', 'versions')
  // The workspace handle is process-local. Keep history across restarts but
  // don't hand it to another directory created later at the same path.
  const stat = await fs.stat(root.resolvedPath, { bigint: true })
  const name = process.platform === 'win32' ? root.resolvedPath.toLowerCase() : root.resolvedPath
  const key = createHash('sha256').update(`${name}\0${stat.dev}:${stat.ino}`).digest('hex')
  return path.join(base, key + '.git')
}

// The directory, not its generated display name, is the association boundary.
// Keep the receipt in the private store so every restored file stays unmodified.
async function restoreIdentity(directory: string) {
  const stat = await fs.lstat(directory, { bigint: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
  if (stat?.isDirectory()) return `${stat.dev}-${stat.ino}-${stat.birthtimeNs}`
}

type MatchesRestore = (fullDirectory: string) => Promise<boolean>
const noRestores: MatchesRestore = async () => false

async function restoreMatcher(repo: string): Promise<MatchesRestore> {
  const entries = await fs.readdir(path.join(repo, 'restore-roots')).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return []
  })
  if (!entries.length) return noRestores
  const receipts = new Set(entries)
  return async directory => receipts.has(await restoreIdentity(directory) ?? '')
}

export async function restoredWorkspaceRoots(root: RegisteredWorkspaceRoot, storageRoot?: string): Promise<MatchesRestore> {
  if (!storageRoot && !process.versions.electron) return noRestores
  return restoreMatcher(await repository(root, storageRoot))
}

async function boundary(root: RegisteredWorkspaceRoot, filename: string, matches: MatchesRestore) {
  if (matches === noRestores) return
  const relative = path.relative(root.resolvedPath, filename)
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return
  let current = root.resolvedPath
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part)
    if (await matches(current)) return current
  }
}

export async function restoredWorkspaceBoundary(root: RegisteredWorkspaceRoot, filename: string,
  storageRoot?: string): Promise<string | undefined> {
  return boundary(root, filename, await restoredWorkspaceRoots(root, storageRoot))
}

async function diskFile(root: RegisteredWorkspaceRoot, absolute: string) {
  const relative = path.relative(root.resolvedPath, absolute).split(path.sep).join('/')
  if (relative.split('/').some(part => part.toLowerCase() === '.git')) throw new Error('请直接选择项目文件，不能把 Git 内部记录作为项目版本。')
  const stat = await fs.stat(absolute, { bigint: true })
  if (!stat.isFile()) throw new Error('此位置不是普通文件。')
  return { relative, absolute, size: Number(stat.size), modified: stat.mtimeNs, inode: stat.ino }
}

async function selection(files: WorkspaceFiles, root: RegisteredWorkspaceRoot, entryIds: string[]) {
  return Promise.all([...new Set(entryIds)].map(async id =>
    diskFile(root, (await files.resolveEntry(root.workspaceId, id)).resolvedPath)))
}

type DiskFile = Awaited<ReturnType<typeof diskFile>> & { capturedBlob?: string }

const gitBlob = (size: number) => createHash('sha1').update('blob ' + size + '\0')
const sameDiskFile = (previous: DiskFile, next: DiskFile) => previous.absolute === next.absolute
  && previous.inode === next.inode && previous.modified === next.modified && previous.size === next.size

async function resolveDiskFile(root: RegisteredWorkspaceRoot, name: string) {
  const { resolveSource } = await import('./workspaceLinks.js')
  return diskFile(root, await resolveSource(root.resolvedPath, name))
}

const refresh = () => new Error('磁盘文件已变化，请刷新对比。')

async function assertCurrent(root: RegisteredWorkspaceRoot, file: DiskFile) {
  const current = await resolveDiskFile(root, file.relative).catch(() => undefined)
  if (!current || !sameDiskFile(file, current)) throw refresh()
}

/** Preserve the version store's exact blob identity without materializing
 * encrypted media in Main when only original Office files were selected. */
async function currentBlob(root: RegisteredWorkspaceRoot, file: DiskFile) {
  const hash = gitBlob(file.size)
  for await (const part of createReadStream(file.absolute)) hash.update(part)
  await assertCurrent(root, file)
  return hash.digest('hex')
}

/** Only compare paths recorded in this commit. */
async function compareDisk(root: RegisteredWorkspaceRoot, paths: string[]): Promise<WorkspaceDiskVersion> {
  const result: WorkspaceDiskVersion = { files: [], missing: [], unavailable: [] }
  for (const name of paths) {
    try {
      const file = await resolveDiskFile(root, name)
      result.files.push({ path: name, bytes: file.size, blob: await currentBlob(root, file) })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') result.missing.push(name)
      else result.unavailable.push({ path: name, message: code || !(error instanceof Error) ? '无法读取磁盘文件。' : error.message })
    }
  }
  return result
}

/** A detail view is attached to exactly the disk contents shown in the file
 * comparison. A later save must not silently change one side of that view. */
async function diskDetail<T>(root: RegisteredWorkspaceRoot, paths: string[], name: string, blob: string,
  inspect: (bytes: Buffer) => T | Promise<T>): Promise<T> {
  if (!paths.includes(name)) throw new Error('此版本未包含所选文件。')
  const file = await resolveDiskFile(root, name).catch(() => { throw refresh() })
  const bytes = await fs.readFile(file.absolute).catch(() => { throw refresh() })
  if (gitBlob(bytes.byteLength).update(bytes).digest('hex') !== blob) throw refresh()
  const detail = await inspect(bytes)
  await assertCurrent(root, file)
  return detail
}

const key = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name
// Project bindings are internal. Only standalone Office documents name
// additional workspace files, including their individual GLX workbooks.
const canLink = (name: string) => /\.(docx|pptx)$/i.test(name)
const bookKey = (source: string, book: EmbeddedWorkbookOrigin) => JSON.stringify([key(source), book.projectId, book.assetId])
type ProjectBooks = { source: string; books: Map<string, EmbeddedWorkbookOrigin> }
function addBook(projects: Map<string, ProjectBooks>, source: string, book: EmbeddedWorkbookOrigin) {
  const project = projects.get(key(source)) ?? { source, books: new Map() }
  project.books.set(bookKey(source, book), book)
  projects.set(key(source), project)
}

// Discover links from the same on-disk documents whose identities are checked
// after capture. Fixed projections already carry their adopted contents.
async function withLinkedSources(root: RegisteredWorkspaceRoot, selected: DiskFile[], check: (files: DiskFile[]) => Promise<void>,
  storageRoot?: string) {
  const { workspaceSourceUses } = await import('./workspaceLinks.js')
  const seen = new Map(selected.map(file => [key(file.relative), file]))
  const sources = [...selected]
  const projects = new Map<string, ProjectBooks>()
  function remember(name: string, bytes: Uint8Array) {
    const file = seen.get(key(name))
    const blob = gitBlob(bytes.byteLength).update(bytes).digest('hex')
    if (!file || (file.capturedBlob && file.capturedBlob !== blob)) throw new Error(`${name} 的引用发生变化，请重新保存版本。`)
    file.capturedBlob = blob
  }
  async function include(paths: string[]) {
    const missing = new Map(paths.filter(name => !seen.has(key(name))).map(name => [key(name), name]))
    const next = await sourceFiles(root, [...missing.values()])
    await check(next)
    for (const file of next) seen.set(key(file.relative), file)
    sources.push(...next)
  }
  for (const file of sources) {
    if (!canLink(file.relative)) continue
    let links: Awaited<ReturnType<typeof workspaceSourceUses>>
    try { links = await workspaceSourceUses(file.relative, await fs.readFile(file.absolute)) }
    catch {
      throw new Error(`无法读取「${file.relative}」的关联信息。请检查文件，或改为只存所选文件。`)
    }
    const additional = links.flatMap(link => {
      if (link.mode === 'pinned') return []
      if (link.embedded ? !/\.glx$/i.test(link.source) : !workspaceSourceName(link.source))
        throw new Error(`不支持关联来源「${link.source}」。请检查来源，或改为只存所选文件。`)
      if (link.embedded) {
        addBook(projects, link.source, link.embedded)
        return []
      }
      return [link.source]
    })
    await include(additional)
  }
  // The version must contain the exact GLX whose saved books were inspected.
  await include([...projects.values()].map(item => item.source))
  for (const { source, books } of projects.values()) {
    const { readGlxWorkbook, savedWorkspaceProject } = await import('./workspaceEmbeddedReferences.js')
    const file = seen.get(key(source))!
    const project = await savedWorkspaceProject(file.absolute)
    for (const book of books.values()) {
      try { readGlxWorkbook(project, book) }
      catch {
        throw new Error(`无法读取「${source}」中的工作簿「${book.name}」。请重新关联，或改为只存所选文件。`)
      }
    }
    file.capturedBlob = await currentBlob(root, file)
  }
  // HTML's actual resource closure is terminal here. In particular a linked
  // download is not a request to traverse the Office fields inside that file.
  for (const page of sources.filter(item => workspaceFormatMatches(item.relative, 'html'))) {
    const { readProgramDiskFiles } = await import('./htmlImport/workspaceProgramFiles.js')
    const captured = await readProgramDiskFiles(root, page.relative, storageRoot).catch(error => {
      throw new Error(`无法一并保存「${page.relative}」。${error instanceof Error ? error.message : String(error)} 可改为只存所选文件。`)
    })
    await include(captured.paths)
    // A stylesheet or module can change its imports before we stat the files
    // it referenced. Only publish if Git captured the same raw program bytes.
    remember(page.relative, captured.entryBytes)
    for (const [relative, bytes] of captured.siblingFiles) remember(path.posix.join(path.posix.dirname(page.relative), relative), bytes)
  }
  return sources
}

async function sourceFiles(root: RegisteredWorkspaceRoot, paths: string[]) {
  if (!paths.length) return []
  return Promise.all(paths.map(async name => {
    try {
      return await resolveDiskFile(root, name)
    } catch {
      throw new Error(`无法读取关联原件「${name}」。请重新关联，或改为只存所选文件。`)
    }
  }))
}

// mktree assembles only the chosen files. It does not need a shared index,
// a checkout, or a scan of anything else in the workspace.
async function writeTree(repo: string, files: WorkspaceVersionFile[]): Promise<string> {
  const subtrees = new Map<string, WorkspaceVersionFile[]>()
  const lines: string[] = []
  for (const file of files) {
    const split = file.path.indexOf('/')
    if (split === -1) lines.push(`100644 blob ${file.blob}\t${file.path}\0`)
    else {
      const folder = file.path.slice(0, split)
      if (!subtrees.has(folder)) subtrees.set(folder, [])
      subtrees.get(folder)!.push({ ...file, path: file.path.slice(split + 1) })
    }
  }
  for (const [folder, children] of subtrees) {
    lines.push(`040000 tree ${await writeTree(repo, children)}\t${folder}\0`)
  }
  return (await git(repo, ['mktree', '-z'], lines.join(''))).toString().trim()
}

async function history(repo: string): Promise<WorkspaceVersion[]> {
  // The immutable commit body contains the size/path summary for its tree.
  // Fetch every summary in one command, without checking out historical data.
  const log = await git(repo, ['log', '--all', '-z', '--format=%H%x00%B'])
  const fields = log.toString().split('\0')
  const result: WorkspaceVersion[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [name, , summary] = fields[i + 1].split('\n')
    const { createdAt, files } = JSON.parse(summary)
    result.push({ commit: fields[i], name, createdAt, files })
  }
  return result
}

async function saveVersion(repo: string, files: WorkspaceFiles, root: RegisteredWorkspaceRoot,
  { name, entryIds, includeSources }: Extract<WorkspaceVersionsRequest['request'], { action: 'create' }>,
  storageRoot?: string): Promise<WorkspaceVersion> {
  const selected = await selection(files, root, entryIds)
  const matches = includeSources ? await restoreMatcher(repo) : noRestores
  async function checkScope(items: DiskFile[]) {
    if (matches === noRestores) return
    for (const item of items) {
      const copy = await boundary(root, item.absolute, matches)
      if (copy) throw new Error(`请先将「${path.basename(copy)}」作为独立工作空间打开，再一并保存关联来源，或改为只存所选文件。`)
    }
  }
  await checkScope(selected)
  const sources: DiskFile[] = includeSources ? await withLinkedSources(root, selected, checkScope, storageRoot) : selected
  const linked = sources.slice(selected.length).map(file => file.relative)
  const parent = (await git(repo, ['for-each-ref', '--format=%(objectname)', 'refs/heads/main'])).toString().trim()
  // C-quoted stdin paths support spaces, non-ASCII paths and long selections.
  // --no-filters keeps original Office/GLX bytes and the exact text line endings.
  const paths = sources.map(file => JSON.stringify(file.absolute) + '\n').join('')
  const blobs = (await git(repo, ['hash-object', '-w', '--no-filters', '--stdin-paths'], paths)).toString().trim().split(/\r?\n/)
  const [selectionNow, linkedNow] = await Promise.all([selection(files, root, entryIds), sourceFiles(root, linked)])
  const current = selectionNow.concat(linkedNow)
  const manifest = sources.map((file, i) => {
    const now = current[i]
    if (!sameDiskFile(file, now) || (file.capturedBlob && file.capturedBlob !== blobs[i])) {
      throw new Error(`${file.relative} 在留存期间发生变化，请重新选择文件。`)
    }
    return { path: file.relative, bytes: file.size, blob: blobs[i] }
  })
  const tree = await writeTree(repo, manifest)
  const summary = { createdAt: new Date().toISOString(), files: manifest }
  const message = name + '\n\n' + JSON.stringify(summary) + '\n'
  const commit = (await git(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : [])], message)).toString().trim()
  await git(repo, ['update-ref', 'refs/heads/main', commit, parent || '0'.repeat(40)])
  return { commit, name, ...summary }
}

function createdEntry(result: WorkspaceOperationResult) {
  const item = result.items[0]
  if (item?.status !== 'success' || !item.entryId) throw new Error(item?.error?.message || '未能创建版本副本。')
  return item.entryId
}

async function restore(repo: string, files: WorkspaceFiles, root: RegisteredWorkspaceRoot, version: WorkspaceVersion,
  paths: string[], read: (path: string) => Promise<Buffer>): Promise<WorkspaceVersionRestore> {
  const workspaceId = root.workspaceId
  const mkdir = async (targetDirectoryId: string, name: string) =>
    createdEntry(await files.mkdir({ workspaceId, operationId: randomUUID(), targetDirectoryId, name }))
  const directory = `版本副本-${version.commit.slice(0, 8)}-${randomUUID().slice(0, 6)}`
  const entryId = await mkdir(root.rootEntryId, directory)
  const receipts = path.join(repo, 'restore-roots')
  const identity = await restoreIdentity((await files.resolveEntry(workspaceId, entryId)).resolvedPath)
  if (!identity) throw new Error('副本目录已改变，尚未取出文件。')
  await fs.mkdir(receipts, { recursive: true })
  await fs.writeFile(path.join(receipts, identity), version.commit, { flag: 'wx' })
  const folders = new Map([['', entryId]])
  const outcome: WorkspaceVersionRestore = { directory, entryId, paths: [], errors: [] }
  for (const filename of paths) {
    try {
      const parts = filename.split('/')
      const name = parts.pop()!
      let parent = ''
      for (const part of parts) {
        const next = parent + '/' + part
        if (!folders.has(next)) folders.set(next, await mkdir(folders.get(parent)!, part))
        parent = next
      }
      createdEntry(await files.createFile({ workspaceId, operationId: randomUUID(), targetDirectoryId: folders.get(parent)!,
        name, bytes: await read(filename), format: 'file', exclusive: true }))
      outcome.paths.push(filename)
    } catch (error) {
      outcome.errors.push(filename + ' · ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  return outcome
}

async function locateRepository(files: WorkspaceFiles, workspaceId: string, storageRoot?: string) {
  const root = files.registeredRoot(workspaceId)
  await files.resolveEntry(workspaceId, root.rootEntryId)
  const repo = await repository(root, storageRoot)
  const exists = await fs.stat(path.join(repo, 'HEAD')).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
  return { root, repo, exists }
}

function versionReader(repo: string, versions: WorkspaceVersion[], commit: string) {
  const version = versions.find(item => item.commit === commit)
  if (!version) throw new Error('此工作空间未找到指定版本。')
  const paths = version.files.map(file => file.path)
  const stored = new Set(paths)
  const read = async (filename: string) => {
    if (!stored.has(filename)) throw new Error('此版本未包含所选文件。')
    return git(repo, ['cat-file', 'blob', version.commit + ':' + filename])
  }
  return { version, paths, read }
}

/** A saved program and all its dependencies must come from this one manifest.
 * Do not read the live workspace to fill gaps in a historical version. */
export async function openWorkspaceVersion(files: WorkspaceFiles, workspaceId: string, commit: string,
  storageRoot?: string): Promise<{ paths: string[]; read: (path: string) => Promise<Uint8Array> }> {
  const { repo, exists } = await locateRepository(files, workspaceId, storageRoot)
  const { paths, read } = versionReader(repo, exists ? await history(repo) : [], commit)
  return { paths, read }
}

// Resolve the selected snapshot in isolation, including HTML dependencies.
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

// Only hashes and labels survive each read, and only during this request.
async function inspectVersionSources(snapshot: ReturnType<typeof versionReader>): Promise<WorkspaceVersionSources> {
  const { workspaceSourceUses } = await import('./workspaceLinks.js')
  const names = new Map(snapshot.paths.map(name => [key(name), name]))
  const revisions = new Map<string, { version?: string; missing?: string[] }>()
  const skipped: string[] = []
  const documents = new Map<string, Awaited<ReturnType<typeof workspaceSourceUses>>>()
  const projects = new Map<string, ProjectBooks>()
  for (const destination of snapshot.paths.filter(canLink)) {
    try {
      const bytes = await snapshot.read(destination)
      revisions.set(destination, { version: digest(bytes) })
      const uses = await workspaceSourceUses(destination, bytes)
      documents.set(destination, uses)
      for (const use of uses) if (use.embedded && use.mode !== 'pinned') addBook(projects, use.source, use.embedded)
    } catch { skipped.push(destination) }
  }
  // Several readers can point to distinct workbooks in a single archived GLX.
  // Compare the individual XLSX revisions, independent of unrelated page edits.
  for (const { source, books } of projects.values()) {
    const name = names.get(key(source))
    if (!name || skipped.includes(name)) continue
    const { readGlxWorkbook, savedWorkspaceProject } = await import('./workspaceEmbeddedReferences.js')
    const project = await savedWorkspaceProject(await snapshot.read(name)).catch(() => undefined)
    if (!project) { skipped.push(name); continue }
    for (const [id, book] of books) {
      try { revisions.set(id, { version: readGlxWorkbook(project, book).version }) }
      catch { revisions.set(id, { missing: [`${source} 中的工作簿「${book.name}」`] }) }
    }
  }
  async function revision(source: string, embedded?: EmbeddedWorkbookOrigin) {
    const name = names.get(key(source))
    if (!name) return { missing: [source] }
    if (embedded) return revisions.get(bookKey(source, embedded)) ?? {}
    if (!revisions.has(name)) {
      try {
        if (workspaceFormatMatches(name, 'html')) {
          const { readVersionProgramFiles } = await import('./htmlImport/workspaceProgramFiles.js')
          const { version } = await readVersionProgramFiles(snapshot, name)
          revisions.set(name, { version })
        } else revisions.set(name, { version: digest(await snapshot.read(name)) })
      } catch (error) {
        const missing = (error as { paths?: string[] }).paths?.filter(file => !names.has(key(file)))
        revisions.set(name, missing?.length ? { missing } : {})
      }
    }
    return revisions.get(name)!
  }
  const relations: WorkspaceVersionRelation[] = []
  for (const [destination, uses] of documents) {
    const grouped = new Map<string, WorkspaceVersionRelation>()
    for (const { source, embedded, mode, adopted, locallyEdited = false, location, commit } of uses) {
      const { version, missing } = mode === 'pinned' ? {} : await revision(source, embedded)
      const state = mode === 'pinned' ? 'pinned' : missing ? 'missing' : !version || !adopted ? 'unknown'
        : version === adopted ? 'same' : 'different'
      const id = JSON.stringify([key(source), embedded?.projectId, embedded?.assetId, mode, commit, state, locallyEdited])
      const label = embedded ? `${location} · 来源工作簿「${embedded.name}」` : location
      const prior = grouped.get(id)
      if (prior) prior.locations.push(label)
      else grouped.set(id, { destination, source, mode, state, locallyEdited, locations: [label], ...(embedded && { embedded }),
        ...(commit && { commit }), ...(missing && { missing }) })
    }
    relations.push(...grouped.values())
  }
  return { relations, skipped }
}

/** Keep the original paths and saved blobs. Git archive can omit or rewrite
 * files via .gitattributes, which would change a recipient's editable sources. */
async function archiveVersion(version: WorkspaceVersion, paths: string[], read: (filename: string) => Promise<Buffer>) {
  const { Zip, ZipDeflate, ZipPassThrough } = await import('fflate')
  const chunks: Uint8Array[] = []
  const zip = new Zip((error, bytes) => {
    if (error) throw error
    chunks.push(bytes)
  })
  for (const filename of paths) {
    documentRelativePathSchema.parse(filename)
    const data = await read(filename)
    const entry = /\.(glx|xlsx|pptx|docx|zip|png|jpe?g|webp|mp[34]|woff2)$/i.test(filename)
      ? new ZipPassThrough(filename) : new ZipDeflate(filename, { level: 4 })
    zip.add(entry)
    entry.push(data, true)
  }
  zip.end()
  const title = version.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim().slice(0, 90)
  return { bytes: Buffer.concat(chunks), suggestedName: '果铃 · ' + title + (paths.length < version.files.length ? '（所选文件）' : '') + '.zip' }
}

/** Called by WorkspaceFilesDesktopService after its root authorization check. */
export function operateWorkspaceVersions<T extends WorkspaceVersionsRequest>(files: WorkspaceFiles,
  input: T, storageRoot?: string): Promise<WorkspaceVersionsResponse<T>>
export async function operateWorkspaceVersions(files: WorkspaceFiles, input: WorkspaceVersionsRequest,
  storageRoot?: string): Promise<WorkspaceVersionsResponse<WorkspaceVersionsRequest>> {
  const { workspaceId, request } = input
  const { root, repo, exists } = await locateRepository(files, workspaceId, storageRoot)
  if (request.action === 'create') {
    if (!exists) {
      await fs.mkdir(repo, { recursive: true })
      await git(repo, ['init', '--bare', '--template=', '--initial-branch=main'])
    }
    return saveVersion(repo, files, root, request, storageRoot)
  }
  const versions = exists ? await history(repo) : []
  if (request.action === 'office-base') {
    // Git blob ids deduplicate snapshots. Only the linked content revision
    // identifies the common ancestor, never a path or a commit date alone.
    const seen = new Set<string>()
    for (const version of versions) {
      const file = version.files.find(item => key(item.path) === key(request.path))
      if (!file || seen.has(file.blob)) continue
      seen.add(file.blob)
      const bytes = await versionReader(repo, [version], version.commit).read(file.path)
      if (digest(bytes) === request.version) return bytes
    }
    return null
  }
  if (request.action === 'list') {
    if (!request.entryIds) return { versions }
    const selected = new Set((await selection(files, root, request.entryIds)).map(file => file.relative))
    return { versions: versions.filter(version => version.files.some(file => selected.has(file.path))) }
  }
  if (request.action === 'course-diff') {
    const baseline = versionReader(repo, versions, request.before)
    const { compareWorkspaceCourses, compareWorkspaceDesigns } = await import('./workspaceCourseDiff.js')
    const compare = /\.design\.json$/i.test(request.path) ? compareWorkspaceDesigns : compareWorkspaceCourses
    if (typeof request.after !== 'string') return diskDetail(root, baseline.paths, request.path, request.after.diskBlob,
      async bytes => compare(await baseline.read(request.path), bytes))
    const next = versionReader(repo, versions, request.after)
    const [before, after] = await Promise.all([baseline.read(request.path), next.read(request.path)])
    return compare(before, after)
  }
  const snapshot = versionReader(repo, versions, request.commit)
  if (request.action === 'sources') return inspectVersionSources(snapshot)
  const { version, paths, read } = snapshot
  if (request.action === 'disk') return compareDisk(root, paths)
  if (request.action === 'read' || request.action === 'text') {
    const detail = async (bytes: Buffer) => {
      if (request.action === 'read') return { path: request.path, bytes }
      const { inspectOfficeFieldsOffThread } = await import('./office/officeContentWorker.js')
      return (await inspectOfficeFieldsOffThread(bytes)).paragraphs
    }
    return request.diskBlob ? diskDetail(root, paths, request.path, request.diskBlob, detail) : detail(await read(request.path))
  }
  if (request.paths) {
    const stored = new Set(paths)
    if (request.paths.some(file => !stored.has(file))) throw new Error('此版本未包含所选文件。')
  }
  const chosen = [...new Set(request.paths ?? paths)]
  if (request.action === 'archive') return archiveVersion(version, chosen, read)
  return restore(repo, files, root, version, chosen, read)
}
