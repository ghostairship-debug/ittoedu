import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, watch, promises as fs } from 'node:fs'
import type { BigIntStats, Dirent, Stats } from 'node:fs'
import path from 'node:path'

import type { WorkspaceEntryKind, WorkspaceOperationStatus, WorkspaceMutationKind, RegisteredWorkspaceRoot, ResolvedWorkspaceEntry, WorkspaceListItem, WorkspaceListPage, WorkspaceItemResult, WorkspaceOperationResult, WorkspaceMutationAction } from '../../shared/workbench/workspaceFiles'
import type { DocumentKind, DocumentResources } from '../../shared/workbench/document'
import { DocumentSaveFailure } from '../../shared/workbench/documentSave'
import type { WorkbookChanges } from '../../shared/workbench/workbookStructure'
import type { AuthorizedProjectRead } from './workspaceEmbeddedReferences'
export type { WorkspaceEntryKind, WorkspaceOperationStatus, WorkspaceMutationKind, RegisteredWorkspaceRoot, ResolvedWorkspaceEntry, WorkspaceListItem, WorkspaceListPage, WorkspaceItemResult, WorkspaceOperationResult, WorkspaceMutationAction } from '../../shared/workbench/workspaceFiles'
import { documentFileStamp, readDocumentFileVersion } from './documentJournal'
import { markdownReferences } from './documentSourceResources'
import { documentOperationDigest } from '../../core/documents/documentDigest'
import { prepareMarkdownMoveResources, prepareSourceAttachments } from './markdownMoveResources'
import { publishNewFile, renameOriginalFile } from './publishNewFile'
import { fileEntryKey, refersToFileEntry } from './fileEntry'

export type WorkspaceAroundMutation = (
  action: WorkspaceMutationAction,
  perform: () => Promise<WorkspaceItemResult>,
) => Promise<WorkspaceItemResult>

type CapturedCopy = { sourcePath: string; relativePath: string } & (
  | { writeGlx(temporary: string): Promise<void> }
  | { bytes: Uint8Array; htmlResources?: DocumentResources; markdown?: { source: string; resources: DocumentResources } }
)

export interface WorkspaceFilesDependencies {
  readOpenGlx?(filename: string): Promise<AuthorizedProjectRead | undefined>
  workbookChanges?(filename: string, from: readonly string[], to: string): Promise<WorkbookChanges | undefined>
  creationReceiptDirectory?: string
  captureCopyContent?(source: string, kind: WorkspaceEntryKind): Promise<readonly CapturedCopy[]>
  createId?: () => string
  trashItem?: (resolvedPath: string) => Promise<void>
  showItemInFolder?: (resolvedPath: string) => void
  aroundMutation?: WorkspaceAroundMutation
  aroundOperation?: (perform: () => Promise<WorkspaceOperationResult>) => Promise<WorkspaceOperationResult>
  fileOperations?: Partial<{
    rename: (source: string, target: string, perform: () => Promise<void>) => Promise<void>
    remove: (target: string) => Promise<void>
    copy: (source: string, target: string, kind: WorkspaceEntryKind) => Promise<void>
  }>
}

export class WorkspaceFilesError extends Error {
  constructor(public readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorkspaceFilesError'
  }
}

export class WorkspaceOperationCancelledError extends WorkspaceFilesError {
  constructor(message = '操作已取消') { super('cancelled', message); this.name = 'WorkspaceOperationCancelledError' }
}

/** An unavailable creation fact must not become an ordinary failed create or authorize a replay. */
export class WorkspaceCreationOutcomeUnknown extends WorkspaceFilesError {
  constructor(cause: unknown) {
    super('tool-outcome-unknown', '文件创建回执未能确认；请查询原操作，不要重复创建', { cause })
  }
}

interface CreationReceiptIdentity { runId: string; operationId: string; requestDigest: string }
export interface WorkspaceCreationReceipt extends CreationReceiptIdentity {
  schemaVersion: 1
  path: string
  operation: WorkspaceOperationResult
  details: Record<string, unknown>
}

interface EntryRecord {
  workspaceId: string
  entryId: string
  kind: WorkspaceEntryKind
  resolvedPath: string
  identity?: string
}

interface RootRecord extends RegisteredWorkspaceRoot {}

interface MutationExecution {
  result: WorkspaceItemResult
  commit?: () => Promise<void> | void
  rollback?: () => Promise<void>
}

interface ReplayRecord {
  digest: string
  result: Promise<WorkspaceOperationResult>
}

interface DirectoryListing {
  workspaceId: string
  resolvedPath: string
  version: string
  sequence: number
  children: Dirent[]
}

type WorkspaceDestination = NonNullable<WorkspaceMutationAction['target']>
type TreeSnapshot = Array<{ relative: string; kind: WorkspaceEntryKind; size?: number; hash?: string;
  identity?: string; mtimeNs: string; ctimeNs: string }>

function snapshotContent(snapshot: TreeSnapshot) {
  return snapshot.map(({ relative, kind, size, hash }) => ({ relative, kind, size, hash }))
}

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i
const INVALID_WINDOWS_NAME = /[<>:"/\\|?*\u0000-\u001f]/
// Document saves stage bytes beside the destination before the final rename.
// A directory watch can fire while that file exists, then miss the rename on Windows.
const ATOMIC_DOCUMENT_TEMPORARY_NAME = /^\..+\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/i

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT'
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code : undefined
}

function workspaceError(error: unknown, fallback = 'file-operation-failed'): WorkspaceFilesError {
  if (error instanceof WorkspaceFilesError) return error
  return new WorkspaceFilesError(errorCode(error) ?? fallback, error instanceof Error ? error.message : '文件操作失败', { cause: error })
}

function publicFailure(error: unknown, base: Omit<WorkspaceItemResult, 'status' | 'error'>): WorkspaceItemResult {
  const known = workspaceError(error)
  return { ...base, status: known instanceof WorkspaceOperationCancelledError ? 'cancelled' : 'failed', error: { code: known.code, message: known.message } }
}

function operationStatus(items: WorkspaceItemResult[]): WorkspaceOperationStatus {
  if (items.length === 0) return 'failed'
  if (items.every(item => item.status === 'success')) return 'success'
  if (items.every(item => item.status === 'cancelled')) return 'cancelled'
  if (items.some(item => item.status === 'success' || item.status === 'partial')) return 'partial'
  return 'failed'
}

function stableDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function validateOperationId(operationId: string): void {
  if (!operationId || operationId.length > 256) throw new WorkspaceFilesError('invalid-operation-id', 'operationId 必须是非空短标识')
}

export function validateWorkspaceEntryName(name: string): void {
  if (!name || name === '.' || name === '..' || name.length > 255 || INVALID_WINDOWS_NAME.test(name)
    || /[ .]$/.test(name) || WINDOWS_RESERVED_NAME.test(name)) {
    throw new WorkspaceFilesError('invalid-entry-name', `Windows 文件名无效：${name || '<empty>'}`)
  }
}

export function transferEntryName(source: string, sourceCount: number, copyName?: string): string {
  if (copyName === undefined) return path.basename(source)
  if (sourceCount !== 1) throw new WorkspaceFilesError('invalid-entry-name', '只有复制单个源时才能指定副本名称')
  validateWorkspaceEntryName(copyName)
  return copyName
}

export class WorkspaceFiles {
  private readonly roots = new Map<string, RootRecord>()
  private readonly rootsByPath = new Map<string, string>()
  private readonly entries = new Map<string, EntryRecord>()
  private readonly entriesByPath = new Map<string, string>()
  private readonly entriesByIdentity = new Map<string, Set<string>>()
  private readonly renamingFiles = new Map<string, Promise<void>>()
  private readonly replay = new Map<string, ReplayRecord>()
  private readonly directoryListings = new Map<string, DirectoryListing>()
  private readonly directoryListingFlights = new Map<string, { workspaceId: string; resolvedPath: string; invalidated: boolean; task: Promise<DirectoryListing> }>()
  private listingSequence = 0
  private readonly createId: () => string
  private readonly removePath: (target: string) => Promise<void>
  private readonly copyPath: (source: string, target: string, kind: WorkspaceEntryKind) => Promise<void>

  constructor(private readonly dependencies: WorkspaceFilesDependencies = {}) {
    this.createId = dependencies.createId ?? randomUUID
    this.removePath = dependencies.fileOperations?.remove ?? (target => fs.rm(target, { recursive: true, force: false }))
    this.copyPath = dependencies.fileOperations?.copy ?? (async (source, target, kind) => {
      if (kind === 'directory') await fs.cp(source, target, { recursive: true, errorOnExist: true, force: false, dereference: false })
      else await fs.copyFile(source, target, constants.COPYFILE_EXCL)
    })
  }

  async registerRoot(absoluteDirectory: string): Promise<RegisteredWorkspaceRoot> {
    if (!path.isAbsolute(absoluteDirectory)) throw new WorkspaceFilesError('root-not-absolute', '工作区根必须是显式授权的绝对目录')
    const resolvedPath = await fs.realpath(absoluteDirectory)
    const stat = await fs.lstat(resolvedPath, { bigint: true })
    if (!stat.isDirectory()) throw new WorkspaceFilesError('root-not-directory', '工作区根必须是目录')
    const existingId = this.rootsByPath.get(this.pathKey(resolvedPath))
    if (existingId) {
      const root = this.roots.get(existingId), entry = root && this.entries.get(root.rootEntryId)
      if (root && entry && entry.identity === this.fileIdentity(stat)) return this.registeredRoot(existingId)
      if (root) { this.forgetTree(existingId, root.resolvedPath); this.roots.delete(existingId) }
      this.rootsByPath.delete(this.pathKey(resolvedPath))
    }
    const workspaceId = this.createId(), rootEntryId = this.createId()
    const root = { workspaceId, rootEntryId, resolvedPath }
    this.roots.set(workspaceId, root)
    this.rootsByPath.set(this.pathKey(resolvedPath), workspaceId)
    this.remember({ workspaceId, entryId: rootEntryId, kind: 'directory', resolvedPath, identity: this.fileIdentity(stat) })
    return { ...root }
  }

  registeredRoot(workspaceId: string): RegisteredWorkspaceRoot {
    const root = this.roots.get(workspaceId)
    if (!root) throw new WorkspaceFilesError('unknown-workspace', '工作区句柄无效')
    return { ...root }
  }

  workbookChanges(filename: string, from: readonly string[], to: string) {
    return this.dependencies.workbookChanges?.(filename, from, to)
  }

  readOpenGlx(filename: string) {
    return this.dependencies.readOpenGlx?.(filename)
  }

  /** The document writer calls this only after an acknowledged atomic save. */
  async acknowledgeDocumentSave(filename: string, kind: DocumentKind, expectedVersion: string | null, verifiedStamp?: string): Promise<boolean> {
    if (!expectedVersion) return false
    const known = [...this.entries.values()].filter(entry => entry.kind === 'file' && this.pathKey(entry.resolvedPath) === this.pathKey(filename))
    if (!known.length) return false
    try {
      const [resolvedPath, stat] = await Promise.all([fs.realpath(filename), fs.lstat(filename, { bigint: true })])
      if (!stat.isFile() || stat.isSymbolicLink()) return false
      if (verifiedStamp ? documentFileStamp(stat) !== verifiedStamp : await readDocumentFileVersion(filename, kind) !== expectedVersion) return false
      const identity = this.fileIdentity(stat)
      let matched = false
      for (const entry of known) {
        if (!await refersToFileEntry(entry.resolvedPath, resolvedPath)) continue
        this.remember({ ...entry, resolvedPath, identity })
        matched = true
      }
      return matched
    } catch { return false }
  }

  watch(workspaceId: string, changed: (changedPaths?: readonly string[]) => void): () => void {
    const root = this.registeredRoot(workspaceId).resolvedPath
    const watcher = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
      if (!filename) { this.invalidateDirectoryListings(workspaceId); changed(); return }
      const relative = path.relative(root, path.resolve(root, String(filename)))
      if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        this.invalidateDirectoryListings(workspaceId); changed(); return
      }
      this.invalidateDirectoryListings(workspaceId, path.dirname(path.resolve(root, relative)))
      changed([relative.split(path.sep).join('/')])
    })
    watcher.on('error', () => { this.invalidateDirectoryListings(workspaceId); changed() })
    return () => watcher.close()
  }

  /** Derived directory data ends with its final UI watch consumer; root authorization remains intact. */
  releaseDirectoryListings(workspaceId: string): void { this.invalidateDirectoryListings(workspaceId) }

  private invalidateDirectoryListings(workspaceId: string, directory?: string, subtree = false): void {
    const matches = (listing: Pick<DirectoryListing, 'workspaceId' | 'resolvedPath'>) => listing.workspaceId === workspaceId
      && (!directory || (subtree ? this.isSameOrDescendant(listing.resolvedPath, directory) : this.pathKey(listing.resolvedPath) === this.pathKey(directory)))
    for (const [key, listing] of this.directoryListings) if (matches(listing)) this.directoryListings.delete(key)
    // A watch may arrive while readdir is pending. That result can finish its
    // current read, but must not be installed as the next refresh's cache.
    for (const flight of this.directoryListingFlights.values()) if (matches(flight)) flight.invalidated = true
  }

  private async directoryListing(workspaceId: string, directory: string): Promise<DirectoryListing> {
    const stat = await fs.lstat(directory, { bigint: true })
    const version = `${this.fileIdentity(stat)}:${stat.mtimeNs}:${stat.ctimeNs}`
    const key = workspaceId + ':' + this.pathKey(directory)
    const cached = this.directoryListings.get(key)
    if (cached?.version === version) return cached
    const pending = this.directoryListingFlights.get(key)
    if (pending) {
      const listing = await pending.task
      return listing.version === version && !pending.invalidated ? listing : this.directoryListing(workspaceId, directory)
    }
    const flight = { workspaceId, resolvedPath: directory, invalidated: false, task: undefined! as Promise<DirectoryListing> }
    flight.task = fs.readdir(directory, { withFileTypes: true }).then(children => {
      const listing: DirectoryListing = { workspaceId, resolvedPath: directory, version, sequence: ++this.listingSequence,
        children: children.filter(child => !ATOMIC_DOCUMENT_TEMPORARY_NAME.test(child.name))
          .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })) }
      if (!flight.invalidated) this.directoryListings.set(key, listing)
      return listing
    }).finally(() => { if (this.directoryListingFlights.get(key) === flight) this.directoryListingFlights.delete(key) })
    this.directoryListingFlights.set(key, flight)
    return flight.task
  }

  async resolveEntry(workspaceId: string, entryId: string): Promise<ResolvedWorkspaceEntry> {
    const record = this.entry(workspaceId, entryId)
    const current = await fs.realpath(record.resolvedPath).then(async resolvedPath => {
      this.assertContained(workspaceId, resolvedPath)
      return { resolvedPath, stat: await fs.lstat(record.resolvedPath, { bigint: true }) }
    }).catch(error => { if (!isMissing(error)) throw error })
    const pending = this.renamingFiles.get(this.entryPathKey(workspaceId, record.resolvedPath))
    if (pending || this.entry(workspaceId, entryId).resolvedPath !== record.resolvedPath) {
      await pending?.catch(() => {})
      return this.resolveEntry(workspaceId, entryId)
    }
    if (!current) throw new WorkspaceFilesError('entry-missing', '文件项已不存在')
    const { resolvedPath, stat } = current
    const kind = this.kindOf(stat)
    const identity = this.fileIdentity(stat)
    if (this.pathKey(resolvedPath) !== this.pathKey(record.resolvedPath) || kind !== record.kind
      || (record.identity && record.identity !== identity)) {
      this.forgetTree(workspaceId, record.resolvedPath)
      throw new WorkspaceFilesError('entry-changed', '文件项已被外部替换，请刷新后重试')
    }
    this.remember({ ...record, resolvedPath, kind, identity })
    return { workspaceId, entryId, kind, resolvedPath }
  }

  async listChildren(input: { workspaceId: string; directoryEntryId: string; cursor?: string; limit?: number }): Promise<WorkspaceListPage> {
    const directory = await this.resolveEntry(input.workspaceId, input.directoryEntryId)
    if (directory.kind !== 'directory') throw new WorkspaceFilesError('not-directory', '只能列出目录内容')
    const limit = input.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new WorkspaceFilesError('invalid-page-size', 'limit 必须在 1 到 200 之间')
    const listing = await this.directoryListing(input.workspaceId, directory.resolvedPath)
    const cursor = input.cursor?.match(/^(\d+):(\d+)$/)
    if (input.cursor !== undefined && !cursor) throw new WorkspaceFilesError('invalid-cursor', '分页 cursor 无效')
    const offset = cursor ? Number(cursor[2]) : 0
    if (!Number.isSafeInteger(offset) || offset < 0) throw new WorkspaceFilesError('invalid-cursor', '分页 cursor 无效')
    if (cursor && Number(cursor[1]) !== listing.sequence) throw new WorkspaceFilesError('stale-directory-cursor', '目录内容已变化，请重新读取列表')
    const page = listing.children.slice(offset, offset + limit)
    const entries: WorkspaceListItem[] = []
    // Overlap only filesystem reads. Assign handles in listing order so a
    // rename or hard link sees the identities established by earlier entries.
    const batchSize = 8
    for (let i = 0; i < page.length; i += batchSize) {
      const batch = await Promise.all(page.slice(i, i + batchSize).map(child =>
        this.inspectListItem(input.workspaceId, directory.resolvedPath, child)))
      for (const item of batch) {
        if ('status' in item) { entries.push(item); continue }
        const { name, resolved, kind, stat } = item
        try {
          const entry = await this.issueEntry(input.workspaceId, resolved, kind, stat, resolved)
          entries.push({ status: 'accessible', entryId: entry.entryId, name, kind })
        } catch (error) { entries.push(this.blockedListItem(name, error)) }
      }
    }
    const next = offset + page.length
    return { entries, ...(next < listing.children.length ? { nextCursor: `${listing.sequence}:${next}` } : {}) }
  }

  createFile(input: { operationId: string; workspaceId: string; targetDirectoryId: string; name: string;
    format: 'markdown' | 'glx-v2' | 'file'; bytes: Uint8Array; overwrite?: boolean; exclusive?: true;
    htmlResources?: DocumentResources
    creationReceipt?: { runId: string; requestDigest: string; details: Record<string, unknown> } }, beforeCommit?: () => void): Promise<WorkspaceOperationResult> {
    const bytes = Uint8Array.from(input.bytes)
    const creation = input.creationReceipt ? structuredClone({ ...input.creationReceipt, operationId: input.operationId }) : undefined
    const resources = input.htmlResources
    const digest = stableDigest({ ...input, bytes: createHash('sha256').update(bytes).digest('hex'),
      htmlResources: resources && documentOperationDigest(resources) })
    return this.runOnce(input.operationId, digest, async () => {
      if (creation) {
        const previous = await this.lookupCreation(creation)
        if (previous) return previous.operation
      }
      const expected = input.format === 'file' ? null : input.format === 'markdown' ? '.md' : '.glx'
      validateWorkspaceEntryName(input.name)
      if (expected && path.extname(input.name).toLowerCase() !== expected) throw new WorkspaceFilesError('format-extension-mismatch', `该格式要求 ${expected} 文件名`)
      const target = await this.destination(input.workspaceId, input.targetDirectoryId, input.name)
      const action = this.action(input.operationId, input.workspaceId, 'create-file', [], target, !!input.overwrite)
      const result = await this.coordinate(action, async () => {
        await this.requireAvailableTarget(target.resolvedPath, !!input.overwrite)
        const temporary = this.temporarySibling(target.resolvedPath, input.operationId)
        await fs.writeFile(temporary, bytes, { flag: 'wx' })
        let published: TreeSnapshot
        let attachments: Awaited<ReturnType<typeof prepareSourceAttachments>> | undefined
        try {
          if (resources)
            attachments = await prepareSourceAttachments(target.resolvedDirectoryPath, target.resolvedPath, resources, beforeCommit)
          published = await this.snapshotTree(temporary, false)
          beforeCommit?.()
          await this.renamePath(temporary, target.resolvedPath, 'file', 'staged')
        } catch (error) {
          await fs.rm(temporary, { force: true }).catch(() => {})
          await attachments?.rollback()
          throw error
        }
        const entry = await this.provisionalEntry(input.workspaceId, target.resolvedPath, 'file')
        return {
          result: { status: 'success', entryId: entry.entryId, targetPath: target.resolvedPath,
            affectedPaths: [target.resolvedPath, ...(attachments?.affectedPaths ?? [])] },
          rollback: async () => {
            await this.removePublished(target.resolvedPath, published)
            await attachments?.rollback()
            this.forgetTree(input.workspaceId, target.resolvedPath)
          },
          commit: () => this.remember(entry),
        }
      }, beforeCommit)
      const operation = this.aggregate(input.operationId, [result])
      if (creation && operation.status === 'success' && result.targetPath) {
        // coordinate() has committed. Keep this outside perform(), which can still be rolled back.
        const historical = { ...operation, items: operation.items.map(({ entryId: _entryId, sourceEntryId: _sourceEntryId, ...item }) => item) }
        try { await this.recordCreation({ ...creation, schemaVersion: 1, path: result.targetPath, operation: historical }) }
        catch (error) { throw new WorkspaceCreationOutcomeUnknown(error) }
      }
      return operation
    })
  }

  private creationFilename(identity: CreationReceiptIdentity): string {
    if (!this.dependencies.creationReceiptDirectory) throw new WorkspaceFilesError('creation-receipt-unavailable', '创建回执存储尚未配置')
    return path.join(this.dependencies.creationReceiptDirectory, `${stableDigest([identity.runId, identity.operationId])}.json`)
  }

  /** Historical success only: no current-file read, handle recovery or write authority. */
  async lookupCreation(identity: CreationReceiptIdentity): Promise<WorkspaceCreationReceipt | null> {
    const filename = this.creationFilename(identity)
    let value: WorkspaceCreationReceipt
    try { value = JSON.parse(await fs.readFile(filename, 'utf8')) as WorkspaceCreationReceipt }
    catch (error) { if (isMissing(error)) return null; throw new WorkspaceCreationOutcomeUnknown(error) }
    if (!value || value.schemaVersion !== 1 || value.runId !== identity.runId || value.operationId !== identity.operationId
      || value.operation?.operationId !== identity.operationId || value.operation.status !== 'success'
      || !Array.isArray(value.operation.items) || typeof value.path !== 'string' || !path.isAbsolute(value.path)
      || !value.details || typeof value.details !== 'object')
      throw new WorkspaceCreationOutcomeUnknown(new Error('创建回执损坏'))
    if (value.requestDigest !== identity.requestDigest)
      throw new WorkspaceFilesError('operation-payload-mismatch', '同一调用编号不能提交不同内容')
    return value
  }

  private async recordCreation(receipt: WorkspaceCreationReceipt): Promise<void> {
    const filename = this.creationFilename(receipt), temporary = `${filename}.${randomUUID()}.tmp`
    await fs.mkdir(path.dirname(filename), { recursive: true })
    try {
      const handle = await fs.open(temporary, 'wx', 0o600)
      try { await handle.writeFile(JSON.stringify(receipt)); await handle.sync() } finally { await handle.close() }
      await fs.rename(temporary, filename)
    } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }

  mkdir(input: { operationId: string; workspaceId: string; targetDirectoryId: string; name: string; overwrite?: boolean }, beforeCommit?: () => void): Promise<WorkspaceOperationResult> {
    const digest = stableDigest(input)
    return this.runOnce(input.operationId, digest, async () => {
      validateWorkspaceEntryName(input.name)
      const target = await this.destination(input.workspaceId, input.targetDirectoryId, input.name)
      const action = this.action(input.operationId, input.workspaceId, 'mkdir', [], target, !!input.overwrite)
      const result = await this.coordinate(action, async () => {
        await this.requireAvailableTarget(target.resolvedPath, !!input.overwrite)
        beforeCommit?.()
        await fs.mkdir(target.resolvedPath)
        const entry = await this.provisionalEntry(input.workspaceId, target.resolvedPath, 'directory')
        return {
          result: { status: 'success', entryId: entry.entryId, targetPath: target.resolvedPath, affectedPaths: [target.resolvedPath] },
          rollback: async () => { await fs.rmdir(target.resolvedPath); this.forgetTree(input.workspaceId, target.resolvedPath) },
          commit: () => this.remember(entry),
        }
      }, beforeCommit)
      return this.aggregate(input.operationId, [result])
    })
  }

  rename(input: { operationId: string; workspaceId: string; sourceEntryId: string; name: string; overwrite?: boolean }, beforeRename?: () => void): Promise<WorkspaceOperationResult> {
    const digest = stableDigest(input)
    return this.runOnce(input.operationId, digest, async () => {
      validateWorkspaceEntryName(input.name)
      const source = await this.resolveMutableSource(input.workspaceId, input.sourceEntryId)
      const parent = path.dirname(source.resolvedPath)
      const parentEntry = await this.issueEntry(input.workspaceId, parent)
      const target = await this.destination(input.workspaceId, parentEntry.entryId, input.name)
      const result = await this.renameOrMove(input.operationId, input.workspaceId, 'rename', source, target, !!input.overwrite, undefined, beforeRename)
      return this.aggregate(input.operationId, [result])
    })
  }

  copy(input: { operationId: string; workspaceId: string; sourceEntryIds: string[]; targetWorkspaceId?: string;
    targetDirectoryId: string; name?: string; overwrite?: boolean; resourcePolicy?: 'copy' | 'cancel'; sourceVersion?: 'disk' | 'current' }, beforeCommit?: () => void): Promise<WorkspaceOperationResult> {
    return this.transferMany('copy', input, beforeCommit)
  }

  move(input: { operationId: string; workspaceId: string; sourceEntryIds: string[]; targetWorkspaceId?: string;
    targetDirectoryId: string; overwrite?: boolean; resourcePolicy?: 'copy' | 'cancel' }, beforeCommit?: () => void): Promise<WorkspaceOperationResult> {
    return this.transferMany('move', input, beforeCommit)
  }

  trash(input: { operationId: string; workspaceId: string; entryIds: string[] }, beforeCommit?: () => void): Promise<WorkspaceOperationResult> {
    const digest = stableDigest(input)
    return this.runOnce(input.operationId, digest, async () => {
      const items: WorkspaceItemResult[] = []
      for (const selected of await this.topLevelSources(input.workspaceId, input.entryIds)) {
        if (!selected.source) { items.push(selected.failure!); continue }
        const { entryId, source } = selected
        const action = this.action(input.operationId, input.workspaceId, 'trash', [source], undefined, false)
        items.push(await this.coordinate(action, async () => {
          if (!this.dependencies.trashItem) throw new WorkspaceFilesError('trash-unavailable', '系统回收站接口不可用')
          beforeCommit?.()
          await this.dependencies.trashItem(source.resolvedPath)
          return {
            result: { status: 'success', sourceEntryId: entryId, sourcePath: source.resolvedPath, affectedPaths: [source.resolvedPath] },
            commit: () => this.forgetTree(input.workspaceId, source.resolvedPath),
          }
        }, beforeCommit))
      }
      return this.aggregate(input.operationId, items)
    })
  }

  reveal(input: { operationId: string; workspaceId: string; entryId: string }): Promise<WorkspaceOperationResult> {
    const digest = stableDigest(input)
    return this.runOnce(input.operationId, digest, async () => {
      let item: WorkspaceItemResult
      try {
        const entry = await this.resolveEntry(input.workspaceId, input.entryId)
        if (!this.dependencies.showItemInFolder) throw new WorkspaceFilesError('reveal-unavailable', '系统定位接口不可用')
        this.dependencies.showItemInFolder(entry.resolvedPath)
        item = { status: 'success', sourceEntryId: entry.entryId, sourcePath: entry.resolvedPath, affectedPaths: [] }
      } catch (error) { item = publicFailure(error, { sourceEntryId: input.entryId, affectedPaths: [] }) }
      return this.aggregate(input.operationId, [item])
    })
  }

  private async transferMany(kind: 'copy' | 'move', input: { operationId: string; workspaceId: string;
    sourceEntryIds: string[]; targetWorkspaceId?: string; targetDirectoryId: string; name?: string; overwrite?: boolean;
    resourcePolicy?: 'copy' | 'cancel'; sourceVersion?: 'disk' | 'current' }, beforeCommit?: () => void): Promise<WorkspaceOperationResult> {
    const digest = stableDigest({ kind, ...input })
    return this.runOnce(input.operationId, digest, async () => {
      const targetWorkspaceId = input.targetWorkspaceId ?? input.workspaceId
      const targetDirectory = await this.resolveEntry(targetWorkspaceId, input.targetDirectoryId)
      if (targetDirectory.kind !== 'directory') throw new WorkspaceFilesError('not-directory', '目标句柄不是目录')
      const items: WorkspaceItemResult[] = []
      for (const selected of await this.topLevelSources(input.workspaceId, input.sourceEntryIds)) {
        if (!selected.source) { items.push(selected.failure!); continue }
        const source = selected.source, sourceEntryId = selected.entryId
        const entryName = transferEntryName(source.resolvedPath, input.sourceEntryIds.length, kind === 'copy' ? input.name : undefined)
        const target = await this.destination(targetWorkspaceId, targetDirectory.entryId, entryName)
        if (source.kind === 'directory' && this.isSameOrDescendant(target.resolvedDirectoryPath, source.resolvedPath)) {
          items.push(publicFailure(new WorkspaceFilesError('target-inside-source', '不能把目录移动或复制到自身后代'), {
            sourceEntryId, sourcePath: source.resolvedPath, targetPath: target.resolvedPath,
            affectedPaths: [source.resolvedPath, target.resolvedPath],
          })); continue
        }
        if (kind === 'move') items.push(await this.renameOrMove(input.operationId, input.workspaceId, kind, source, target, !!input.overwrite, input.resourcePolicy, beforeCommit))
        else items.push(await this.copyOne(input.operationId, input.workspaceId, source, target, !!input.overwrite, input.resourcePolicy, input.sourceVersion, beforeCommit))
      }
      return this.aggregate(input.operationId, items)
    })
  }

  private async topLevelSources(workspaceId: string, entryIds: string[]): Promise<Array<{
    entryId: string; source?: ResolvedWorkspaceEntry; failure?: WorkspaceItemResult
  }>> {
    const unique = [...new Set(entryIds)]
    const selected = await Promise.all(unique.map(async entryId => {
      try { return { entryId, source: await this.resolveMutableSource(workspaceId, entryId) } }
      catch (error) { return { entryId, failure: publicFailure(error, { sourceEntryId: entryId, affectedPaths: [] }) } }
    }))
    // Selecting a folder already includes its descendants. Repeating a nested item
    // would split a move or report a false partial failure after trashing the folder.
    return selected.filter(item => !item.source || !selected.some(other => other !== item && other.source?.kind === 'directory'
      && this.isSameOrDescendant(item.source!.resolvedPath, other.source.resolvedPath)))
  }

  private async copyOne(operationId: string, workspaceId: string, source: ResolvedWorkspaceEntry,
    target: WorkspaceDestination, overwrite: boolean, resourcePolicy?: 'copy' | 'cancel', sourceVersion: 'disk' | 'current' = 'disk', beforeCommit?: () => void): Promise<WorkspaceItemResult> {
    const current = sourceVersion === 'current' ? await this.dependencies.captureCopyContent?.(source.resolvedPath, source.kind) ?? [] : []
    const action = { ...this.action(operationId, workspaceId, 'copy', [source], target, overwrite), resourcePolicy,
      sourceVersion: current.length ? 'current' as const : 'disk' as const }
    return this.coordinate(action, async () => {
      await this.requireAvailableTarget(target.resolvedPath, overwrite)
      await this.assertTreeClosed(workspaceId, source.resolvedPath)
      const affectedPaths = [source.resolvedPath, target.resolvedPath]
      const publication = current.length
        ? await this.copyCurrentContent(source.resolvedPath, target.resolvedPath, source.kind, operationId, current, affectedPaths, resourcePolicy, beforeCommit)
        : await this.copyVerified(source.resolvedPath, target.resolvedPath, source.kind, operationId, beforeCommit)
      const copied = await this.provisionalEntry(target.workspaceId, target.resolvedPath, source.kind)
      return {
          result: { status: 'success', sourceEntryId: source.entryId, entryId: copied.entryId, sourcePath: source.resolvedPath,
            targetPath: target.resolvedPath, affectedPaths, copied: current.length ? 'current-draft' : 'disk-version' },
          rollback: async () => {
            await this.removePublished(target.resolvedPath, publication.published)
            if ('rollbackResources' in publication) await publication.rollbackResources()
            this.forgetTree(target.workspaceId, target.resolvedPath)
          },
        commit: () => this.remember(copied),
      }
    }, beforeCommit)
  }

  private async renameOrMove(operationId: string, workspaceId: string, kind: 'rename' | 'move', source: ResolvedWorkspaceEntry,
    target: WorkspaceDestination, overwrite: boolean, resourcePolicy?: 'copy' | 'cancel', beforeCommit?: () => void): Promise<WorkspaceItemResult> {
    const action = { ...this.action(operationId, workspaceId, kind, [source], target, overwrite), resourcePolicy }
    const fileRename = kind === 'rename' && source.kind === 'file'
    const base = { sourceEntryId: source.entryId, sourcePath: source.resolvedPath, targetPath: target.resolvedPath,
      affectedPaths: [source.resolvedPath, target.resolvedPath] }
    // Two separately authorized roots can overlap. Moving into the same real
    // directory entry is a no-op even when the root handles differ; copying it
    // over itself and then deleting the source would delete the only file.
    if (source.resolvedPath === target.resolvedPath) {
      return { ...base, status: 'success', entryId: source.entryId }
    }
    return this.coordinate(action, async () => {
      try {
        if (fileRename) await this.requireAvailableTarget(target.resolvedPath, overwrite, source.resolvedPath)
        else if (this.pathKey(source.resolvedPath) !== this.pathKey(target.resolvedPath)) await this.requireAvailableTarget(target.resolvedPath, overwrite)
        await this.assertTreeClosed(workspaceId, source.resolvedPath)
      } catch (error) {
        if (!fileRename) throw error
        return { result: publicFailure(error, base) }
      }
      // Workspace roots are permissions, not volume boundaries. On one volume
      // move the original tree in one rename, including between authorized roots.
      try {
        const entry = this.entry(workspaceId, source.entryId)
        const origin = { identity: entry.identity, rename: fileRename ? entry : undefined }
        beforeCommit?.()
        await this.renamePath(source.resolvedPath, target.resolvedPath, source.kind, origin)
        return {
          result: { ...base, status: 'success', entryId: source.entryId },
          commit: fileRename ? undefined : () => this.moveRememberedTree(workspaceId, source.resolvedPath, target.resolvedPath, undefined, target.workspaceId),
          rollback: () => this.renamePath(target.resolvedPath, source.resolvedPath, source.kind, origin),
        }
      } catch (error) {
        // A missing acknowledgement must escape so recovery can locate the
        // original without replay. Only a definite EXDEV needs a copy.
        if (error instanceof DocumentSaveFailure && error.publication === 'unknown') throw error
        if (errorCode(error) !== 'EXDEV' || fileRename && error instanceof DocumentSaveFailure) {
          if (error instanceof DocumentSaveFailure ||
              error instanceof WorkspaceFilesError && ['same-name-conflict', 'entry-changed'].includes(error.code))
            return { result: publicFailure(error, base) }
          throw error
        }
      }
      const { verifiedSource, published } = await this.copyVerified(source.resolvedPath, target.resolvedPath, source.kind, operationId, beforeCommit)
      let copiedIdentities: Map<string, string | undefined>
      try {
        copiedIdentities = await this.rememberedIdentities(workspaceId, source.resolvedPath, target.resolvedPath)
      } catch (error) {
        await this.removePublished(target.resolvedPath, published)
        throw error
      }
      try {
        await this.removeAfterCopy(source.resolvedPath, target.resolvedPath, verifiedSource, published, beforeCommit)
      } catch (error) {
        const known = workspaceError(error, 'source-delete-failed')
        const changed = known.code === 'source-changed-after-copy' || known.code === 'target-changed-after-copy'
        // Failure before retirement means *nothing* moved. If recycling stopped
        // partway, identify the missing originals still present at the target.
        const moved: string[] = action.partialMoveFiles = []
        if (!changed && source.kind === 'directory' && this.dependencies.trashItem) {
          for (const item of published) {
            if (item.kind !== 'file' || !item.identity) continue
            const original = path.join(source.resolvedPath, item.relative)
            if (!await fs.lstat(original).then(() => false, isMissing)) continue
            const current = await fs.lstat(path.join(target.resolvedPath, item.relative), { bigint: true }).catch(() => null)
            if (current && this.fileIdentity(current) === item.identity) moved.push(original)
          }
        }
        const copied = known.code === 'target-changed-after-copy' ? undefined : await this.issueEntry(target.workspaceId, target.resolvedPath)
        return { result: { ...base, status: 'partial', entryId: copied?.entryId,
          error: changed ? { code: known.code, message: known.message }
            : { code: 'source-delete-failed', message: `副本已验证，但源项未完全移走：${known.message}` } } }
      }
      return {
        result: { ...base, status: 'success', entryId: source.entryId },
        commit: () => this.moveRememberedTree(workspaceId, source.resolvedPath, target.resolvedPath, copiedIdentities, target.workspaceId),
        rollback: async () => {
          if (!await this.matchesPublication(target.resolvedPath, published))
            throw new WorkspaceFilesError('target-changed-after-copy', '目标已改变，无法恢复原位置')
          const restored = await this.copyVerified(target.resolvedPath, source.resolvedPath, source.kind, `${operationId}-rollback`)
          const restoredIdentities = await this.rememberedIdentities(workspaceId, source.resolvedPath, source.resolvedPath)
          await this.removeAfterCopy(target.resolvedPath, source.resolvedPath, restored.verifiedSource, restored.published)
          this.updateRememberedIdentities(workspaceId, source.resolvedPath, restoredIdentities)
        },
      }
    }, beforeCommit)
  }

  private async coordinate(action: WorkspaceMutationAction, perform: () => Promise<MutationExecution>, beforeCommit?: () => void): Promise<WorkspaceItemResult> {
    let execution: MutationExecution | undefined
    let resources: Awaited<ReturnType<typeof prepareMarkdownMoveResources>> | undefined
    let calls = 0
    const invoke = async () => {
      if (++calls !== 1) throw new WorkspaceFilesError('mutation-performed-twice', '协调钩子只能执行一次文件操作')
      await this.assertMutationPathsCurrent(action)
      beforeCommit?.()
      const source = action.sources[0], target = action.target
      if ((action.kind === 'move' || action.kind === 'copy' && action.sourceVersion !== 'current') && source?.kind === 'file' && target
        && /\.(md|markdown)$/i.test(source.resolvedPath)
        && this.pathKey(path.dirname(source.resolvedPath)) !== this.pathKey(target.resolvedDirectoryPath)) {
        const references = await markdownReferences(await fs.readFile(source.resolvedPath, 'utf8'))
        if (references.length) {
          if (action.resourcePolicy === 'cancel') throw new WorkspaceOperationCancelledError('已取消，正文和附件保持原位置')
          if (action.resourcePolicy !== 'copy') throw new WorkspaceFilesError('resource-choice-required', '此文档引用本地附件，请选择一并复制附件或取消')
          await this.requireAvailableTarget(target.resolvedPath, action.overwrite)
          resources = await prepareMarkdownMoveResources(source.resolvedPath, target.resolvedPath, undefined, beforeCommit)
          if (await readDocumentFileVersion(source.resolvedPath, 'markdown') !== resources.sourceVersion) throw new WorkspaceFilesError('file-conflict', '操作期间源文档或附件已改变')
        }
      }
      // A coordinator can wait for an open document. Recheck after that wait and
      // before touching disk, since a directory may have become a junction.
      await this.assertMutationPathsCurrent(action)
      beforeCommit?.()
      execution = await perform()
      return execution.result
    }
    try {
      const result = this.dependencies.aroundMutation ? await this.dependencies.aroundMutation(action, invoke) : await invoke()
      if (calls === 0) {
        if (result.status === 'success' || result.status === 'partial') throw new WorkspaceFilesError('mutation-not-performed', '协调钩子未执行文件操作，不能返回成功')
        return result
      }
      await execution?.commit?.()
      return result
    } catch (error) {
      const base = { sourceEntryId: action.sources[0]?.entryId, sourcePath: action.sources[0]?.resolvedPath,
        targetPath: action.target?.resolvedPath, affectedPaths: action.affectedPaths }
      if (!execution || execution.result.status === 'failed' || execution.result.status === 'cancelled') {
        await resources?.rollback()
        return publicFailure(error, base)
      }
      if (!execution.rollback) {
        await execution.commit?.()
        const known = workspaceError(error, 'coordination-failed-after-mutation')
        return { ...base, status: 'partial', entryId: execution.result.entryId,
          error: { code: 'coordination-failed-after-mutation', message: `文件操作已发生，但协调提交失败且不可回滚：${known.message}` } }
      }
      try {
        await execution.rollback()
        await resources?.rollback()
        return publicFailure(new WorkspaceFilesError('coordination-rolled-back', '协调提交失败，文件操作已回滚', { cause: error }), base)
      } catch (rollbackError) {
        await execution.commit?.()
        return { ...base, status: 'partial', entryId: execution.result.entryId,
          error: { code: 'rollback-failed', message: `协调提交失败且文件回滚失败：${workspaceError(rollbackError).message}` } }
      }
    }
  }

  private async assertMutationPathsCurrent(action: WorkspaceMutationAction): Promise<void> {
    for (const source of action.sources) {
      const current = await fs.realpath(source.resolvedPath)
      this.assertContained(action.workspaceId, current)
      if (this.pathKey(current) !== this.pathKey(source.resolvedPath)) {
        throw new WorkspaceFilesError('source-changed', '操作期间源项位置已改变，请刷新后重试')
      }
    }
    if (action.target) {
      const current = await fs.realpath(action.target.resolvedDirectoryPath)
      this.assertContained(action.target.workspaceId, current)
      if (this.pathKey(current) !== this.pathKey(action.target.resolvedDirectoryPath)) {
        throw new WorkspaceFilesError('target-directory-changed', '操作期间目标目录位置已改变，请刷新后重试')
      }
    }
  }

  // A watcher can see the OS rename before the native call returns. Publish the
  // selected handle with that call in either direction, before any binding hooks.
  // Only readers at its two endpoints wait, never the hooks themselves.
  private async renameFileEntry(entry: EntryRecord, source: string, target: string, perform: () => Promise<void>) {
    const from = this.entryPathKey(entry.workspaceId, source), to = this.entryPathKey(entry.workspaceId, target)
    const pending = perform().then(() => {
      // The destination was vacant. A prior occupant's stale selection must
      // never share the path index with the newly arrived original.
      if (this.entriesByPath.has(to)) this.forgetTree(entry.workspaceId, target)
      this.remember({ ...entry, resolvedPath: target })
      this.invalidateDirectoryListings(entry.workspaceId, path.dirname(target))
    })
    this.renamingFiles.set(from, pending)
    this.renamingFiles.set(to, pending)
    try { await pending } finally {
      this.renamingFiles.delete(from)
      this.renamingFiles.delete(to)
    }
  }

  // Staged files are siblings of the target. Direct moves may cross a volume,
  // in which case renameOrMove takes the verified-copy path instead.
  private async renamePath(source: string, target: string, kind: WorkspaceEntryKind, origin: 'staged' | { identity?: string; rename?: EntryRecord }): Promise<void> {
    const publish = async () => {
      if (kind === 'file' && origin !== 'staged' && process.platform === 'win32') {
        if (!origin.identity) throw new WorkspaceFilesError('entry-changed', '无法核实待移动的原件，文件未移动')
        return renameOriginalFile(source, target, origin.identity)
      }
      if (origin !== 'staged' && origin.identity && origin.identity !== this.fileIdentity(await fs.lstat(source, { bigint: true })))
        throw new WorkspaceFilesError('entry-changed', '待移动的原件已被替换，已保留当前文件')
      if (kind === 'directory') {
        if (this.pathKey(source) !== this.pathKey(target)) await this.requireAvailableTarget(target, false)
        await fs.rename(source, target)
        return
      }
      if (origin === 'staged') {
        await publishNewFile(source, target)
        await fs.unlink(source).catch(() => {})
        return
      }
      // Non-Windows hosts have no Windows file helper.
      const { identity } = origin
      if (!identity) throw new WorkspaceFilesError('EXDEV', '无法核实链接身份，需校验复制后移动')
      try { await fs.link(source, target) }
      catch (error) {
        if (['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(errorCode(error) ?? ''))
          throw new WorkspaceFilesError('EXDEV', '该位置不支持硬链接，需校验复制后移动', { cause: error })
        throw error
      }
      const stillLinked = async () => {
        const [from, to] = await Promise.all([fs.lstat(source, { bigint: true }), fs.lstat(target, { bigint: true })])
        return this.fileIdentity(from) === identity && this.fileIdentity(to) === identity
      }
      if (!await stillLinked()) throw new WorkspaceFilesError('file-conflict', '移动期间文件被替换，已保留两处文件')
      try { await fs.unlink(source) }
      catch (error) {
        // Undo only our own link, never a replacement or the only surviving path.
        if (await stillLinked().catch(() => false)) await fs.unlink(target)
        throw error
      }
    }
    try {
      const entry = origin !== 'staged' && origin.rename
      const perform = entry ? () => this.renameFileEntry(entry, source, target, publish) : publish
      const inject = this.dependencies.fileOperations?.rename
      if (inject) await inject(source, target, perform)
      else await perform()
    } catch (error) {
      if (errorCode(error) === 'EEXIST') throw new WorkspaceFilesError('same-name-conflict', '目标已存在，默认不覆盖')
      throw error
    }
  }

  private async matchesPublication(target: string, published: TreeSnapshot): Promise<boolean> {
    // Linking/unlinking the temporary name changes ctime. The physical file,
    // its content and its last write must still match the staged candidate.
    const comparable = (snapshot: TreeSnapshot) => snapshot.map(({ ctimeNs: _, ...entry }) => entry)
    const current = await this.snapshotTree(target, published.some(entry => entry.hash !== undefined)).catch(() => null)
    return !!current && JSON.stringify(comparable(current)) === JSON.stringify(comparable(published))
  }

  private async removePublished(target: string, published: TreeSnapshot): Promise<void> {
    if (!await this.matchesPublication(target, published))
      throw new WorkspaceFilesError('target-changed-after-copy', '目标已改变，未删除外部修改')
    await this.removePath(target)
  }

  private async removeAfterCopy(source: string, target: string, verifiedSource: TreeSnapshot, published: TreeSnapshot, beforeCommit?: () => void) {
    const unchanged = await this.snapshotTree(source).then(current => JSON.stringify(current) === JSON.stringify(verifiedSource), () => false)
    if (!await this.matchesPublication(target, published))
      throw new WorkspaceFilesError('target-changed-after-copy', '副本在删除原件前已改变或移走；原件未删除，请检查两处内容')
    // Reading the published tree can take time. A save during that read
    // must not be deleted with the earlier source.
    const current = unchanged && await this.snapshotTree(source, false).catch(() => null)
    if (!current || JSON.stringify(current) !== JSON.stringify(verifiedSource.map(({ hash: _, ...entry }) => entry)))
      throw new WorkspaceFilesError('source-changed-after-copy', '副本已验证，但源项在删除前发生变化；原件未删除，请检查两份内容')
    beforeCommit?.()
    // A final scan cannot protect a directory from concurrent writes. Recycle
    // the original as one item; never recursively delete the live source.
    if (this.dependencies.trashItem) return this.dependencies.trashItem(source)
    if (verifiedSource[0]?.kind === 'directory')
      throw new WorkspaceFilesError('trash-unavailable', '系统回收站不可用，已保留原目录')
    await (this.dependencies.fileOperations?.remove ?? fs.unlink)(source)
  }

  private async copyVerified(source: string, target: string, kind: WorkspaceEntryKind, operationId: string, beforeCommit?: () => void) {
    const before = await this.snapshotTree(source)
    const temporary = this.temporarySibling(target, operationId)
    await fs.rm(temporary, { recursive: true, force: true })
    try {
      await this.copyPath(source, temporary, kind)
      const [afterSource, copied] = await Promise.all([this.snapshotTree(source), this.snapshotTree(temporary)])
      if (JSON.stringify(before) !== JSON.stringify(afterSource)
        || JSON.stringify(snapshotContent(before)) !== JSON.stringify(snapshotContent(copied))) {
        throw new WorkspaceFilesError('copy-verification-failed', '复制后的目录结构或文件内容校验不一致')
      }
      beforeCommit?.()
      await this.renamePath(temporary, target, kind, 'staged')
      return { verifiedSource: before, published: copied }
    } catch (error) {
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  private async copyCurrentContent(source: string, target: string, kind: WorkspaceEntryKind, operationId: string,
    content: readonly CapturedCopy[], affectedPaths: string[],
    resourcePolicy?: 'copy' | 'cancel', beforeCommit?: () => void) {
    const temporary = this.temporarySibling(target, operationId)
    const resources: { rollback(): Promise<void> }[] = []
    const rollbackResources = async () => { for (const resource of resources.reverse()) await resource.rollback() }
    // GLX uses the open Session's protected container and streams staged media.
    // Do not copy the old on-disk container first or replace an unrelated file.
    if (kind === 'file' && 'writeGlx' in content[0]) {
      await content[0].writeGlx(temporary)
      try {
        const published = await this.snapshotTree(temporary, false)
        beforeCommit?.()
        await this.renamePath(temporary, target, kind, 'staged')
        return { published, rollbackResources }
      } catch (error) {
        await fs.unlink(temporary).catch(() => {})
        throw error
      }
    }
    await fs.rm(temporary, { recursive: true, force: true })
    try {
      await this.copyPath(source, temporary, kind)
      for (const captured of content) {
        const filename = kind === 'file' ? temporary : path.resolve(temporary, captured.relativePath)
        if (kind === 'directory' && !this.isSameOrDescendant(filename, temporary)) throw new Error('当前稿副本越出复制目录')
        if ('writeGlx' in captured) {
          // Only the private staged directory contains this disk-version placeholder.
          await fs.unlink(filename)
          await captured.writeGlx(filename)
          continue
        }
        if (kind === 'file' && captured.htmlResources && resourcePolicy === 'copy'
          && this.pathKey(path.dirname(source)) !== this.pathKey(path.dirname(target))) {
          const prepared = await prepareSourceAttachments(path.dirname(source), target, captured.htmlResources, beforeCommit)
          resources.push(prepared)
          affectedPaths.push(...prepared.affectedPaths)
        }
        if (captured.markdown && (await markdownReferences(captured.markdown.source)).length) {
          if (resourcePolicy === 'cancel') throw new WorkspaceOperationCancelledError('已取消当前稿及附件复制')
          if (resourcePolicy !== 'copy' && this.pathKey(path.dirname(source)) !== this.pathKey(path.dirname(target)))
            throw new WorkspaceFilesError('resource-choice-required', '当前稿引用本地附件，请选择一并复制附件或取消')
          resources.push(await prepareMarkdownMoveResources(captured.sourcePath, filename, captured.markdown, beforeCommit, kind === 'directory' ? temporary : undefined))
        }
        await fs.writeFile(filename, captured.bytes)
      }
      const published = await this.snapshotTree(temporary, false)
      beforeCommit?.()
      await this.renamePath(temporary, target, kind, 'staged')
      return { published, rollbackResources }
    } catch (error) {
      await rollbackResources()
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  private async snapshotTree(root: string, hashContent = true): Promise<TreeSnapshot> {
    const output: TreeSnapshot = []
    const visit = async (current: string, relative: string): Promise<void> => {
      const stat = await fs.lstat(current, { bigint: true })
      if (stat.isSymbolicLink()) throw new WorkspaceFilesError('unsupported-reparse-point', '复制或移动目录不能包含符号链接或 junction')
      const metadata = { identity: this.fileIdentity(stat), mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs) }
      if (stat.isDirectory()) {
        output.push({ relative, kind: 'directory', ...metadata })
        const children = (await fs.readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
        for (const child of children) await visit(path.join(current, child.name), relative ? path.join(relative, child.name) : child.name)
        return
      }
      if (!stat.isFile()) throw new WorkspaceFilesError('unsupported-entry', '仅支持普通文件和目录')
      output.push({ relative, kind: 'file', size: Number(stat.size), hash: hashContent ? await this.hashFile(current) : undefined, ...metadata })
    }
    await visit(root, '')
    return output
  }

  private hashFile(filename: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = createHash('sha256'), stream = createReadStream(filename)
      stream.on('data', chunk => hash.update(chunk))
      stream.on('error', reject)
      stream.on('end', () => resolve(hash.digest('hex')))
    })
  }

  private async assertTreeClosed(workspaceId: string, root: string): Promise<void> {
    const visit = async (current: string): Promise<void> => {
      const resolved = await fs.realpath(current)
      this.assertContained(workspaceId, resolved)
      const stat = await fs.lstat(current)
      if (stat.isSymbolicLink()) throw new WorkspaceFilesError('unsupported-reparse-point', '符号链接或 junction 不能作为受控文件操作源')
      if (!stat.isDirectory()) return
      for (const child of await fs.readdir(current, { withFileTypes: true })) await visit(path.join(current, child.name))
    }
    await visit(root)
  }

  private blockedListItem(name: string, error: unknown): WorkspaceListItem {
    const outside = error instanceof WorkspaceFilesError && error.code === 'outside-workspace'
    return { status: 'blocked', name, reason: outside ? 'outside-workspace' : 'unsupported-entry' }
  }

  private async inspectListItem(workspaceId: string, parent: string, child: Dirent) {
    const candidate = path.join(parent, child.name)
    try {
      const resolved = await fs.realpath(candidate)
      this.assertContained(workspaceId, resolved)
      const stat = await fs.lstat(candidate, { bigint: true })
      return { name: child.name, resolved, stat, kind: this.kindOf(stat) }
    } catch (error) { return this.blockedListItem(child.name, error) }
  }

  private async resolveMutableSource(workspaceId: string, entryId: string): Promise<ResolvedWorkspaceEntry> {
    const root = this.registeredRoot(workspaceId)
    if (entryId === root.rootEntryId) throw new WorkspaceFilesError('root-mutation-forbidden', '不能修改已授权工作区根本身')
    return this.resolveEntry(workspaceId, entryId)
  }

  private async destination(workspaceId: string, directoryEntryId: string, name: string): Promise<WorkspaceDestination> {
    validateWorkspaceEntryName(name)
    const directory = await this.resolveEntry(workspaceId, directoryEntryId)
    if (directory.kind !== 'directory') throw new WorkspaceFilesError('not-directory', '目标句柄不是目录')
    const resolvedPath = path.join(directory.resolvedPath, name)
    this.assertContained(workspaceId, resolvedPath)
    return { workspaceId, directoryEntryId, resolvedDirectoryPath: directory.resolvedPath, resolvedPath }
  }

  private async requireAvailableTarget(target: string, overwrite: boolean, original?: string): Promise<void> {
    try {
      const stat = await fs.lstat(target)
      if (original && stat.isFile() && await fs.realpath(target) === original) return
      if (overwrite) throw new WorkspaceFilesError('overwrite-not-supported', '该受控操作尚不支持覆盖；请先使用明确的独立处理')
      throw new WorkspaceFilesError('same-name-conflict', '目标已存在，默认不覆盖')
    } catch (error) { if (!isMissing(error)) throw error }
  }

  private action(operationId: string, workspaceId: string, kind: WorkspaceMutationKind, sources: ResolvedWorkspaceEntry[],
    target: WorkspaceDestination | undefined, overwrite: boolean): WorkspaceMutationAction {
    const affectedPaths = [...new Set([...sources.map(source => source.resolvedPath), ...(target ? [target.resolvedPath] : [])])]
    return { operationId, workspaceId, kind,
      sources: sources.map(source => ({ entryId: source.entryId, resolvedPath: source.resolvedPath, kind: source.kind })),
      ...(target ? { target } : {}), affectedPaths, overwrite }
  }

  private aggregate(operationId: string, items: WorkspaceItemResult[]): WorkspaceOperationResult {
    return { operationId, status: operationStatus(items), items,
      affectedPaths: [...new Set(items.flatMap(item => item.affectedPaths))] }
  }

  private runOnce(operationId: string, digest: string, execute: () => Promise<WorkspaceOperationResult>): Promise<WorkspaceOperationResult> {
    validateOperationId(operationId)
    const previous = this.replay.get(operationId)
    if (previous) {
      if (previous.digest !== digest) return Promise.reject(new WorkspaceFilesError('operation-payload-mismatch', '同一 operationId 不能用于不同载荷'))
      return previous.result
    }
    const result = (this.dependencies.aroundOperation ? this.dependencies.aroundOperation(execute) : execute())
      .catch(error => {
        if (error instanceof WorkspaceCreationOutcomeUnknown) throw error
        return this.aggregate(operationId, [publicFailure(error, { affectedPaths: [] })])
      })
    this.replay.set(operationId, { digest, result })
    return result
  }

  private entry(workspaceId: string, entryId: string): EntryRecord {
    const entry = this.entries.get(entryId)
    if (!entry || entry.workspaceId !== workspaceId) throw new WorkspaceFilesError('unknown-entry', '文件项句柄无效或不属于该工作区')
    return entry
  }

  private async issueEntry(workspaceId: string, candidate: string, knownKind?: WorkspaceEntryKind, knownStat?: Stats | BigIntStats, knownResolvedPath?: string): Promise<EntryRecord> {
    const resolvedPath = knownResolvedPath ?? await fs.realpath(candidate)
    this.assertContained(workspaceId, resolvedPath)
    const key = this.entryPathKey(workspaceId, resolvedPath)
    const pending = this.renamingFiles.get(key)
    if (pending) {
      await pending.catch(() => {})
      return this.issueEntry(workspaceId, candidate)
    }
    const stat = knownStat ?? await fs.lstat(candidate, { bigint: true })
    const kind = knownKind ?? this.kindOf(stat)
    const identity = this.fileIdentity(stat)
    const existingId = this.entriesByPath.get(key)
    const existing = existingId ? this.entry(workspaceId, existingId) : undefined
    if (existing && existing.identity === identity) return existing
    // A batched stat can predate a rename and a fresh save at the old name.
    // Resolve a conflict against the current entry before retiring its handle.
    if (knownStat && kind === 'file' && (existing || identity && this.entriesByIdentity.has(this.identityKey(workspaceId, identity))))
      return this.issueEntry(workspaceId, candidate)
    // A watcher may discover a physical rename before the application performed it.
    // Keep its handle, including descendants of a renamed directory, so UI selection
    // and expansion continue to refer to the same item. A hard link still present at
    // the old path is a distinct tree item and must receive its own handle.
    if (identity) {
      // A missing name may be in the middle of our own rename. An independent
      // hard link must not borrow that handle or wait on its native reply.
      const available = (entry: EntryRecord) => this.entries.get(entry.entryId) === entry &&
        !this.renamingFiles.has(this.entryPathKey(workspaceId, entry.resolvedPath))
      const matches = [...(this.entriesByIdentity.get(this.identityKey(workspaceId, identity)) ?? [])]
        .map(entryId => this.entry(workspaceId, entryId)).filter(entry => entry.kind === kind)
      const relocated: EntryRecord[] = []
      for (const entry of matches) {
        if (!available(entry)) continue
        if (await fs.lstat(entry.resolvedPath).then(() => false, isMissing) ||
            kind === 'file' && await refersToFileEntry(entry.resolvedPath, resolvedPath)) relocated.push(entry)
      }
      // Another listing or a completed rename can change either endpoint
      // during those lookups. Never rebind from a stale observation.
      if (this.entriesByPath.get(key) !== existingId || this.renamingFiles.has(key) || existing && !available(existing))
        return this.issueEntry(workspaceId, candidate)
      if (relocated.length === 1 && available(relocated[0]!)) {
        const previous = relocated[0]!
        if (existing && existing.entryId !== previous.entryId) this.forgetTree(workspaceId, resolvedPath)
        if (kind === 'directory') this.moveRememberedTree(workspaceId, previous.resolvedPath, resolvedPath)
        else this.remember({ ...previous, resolvedPath })
        return this.entry(workspaceId, previous.entryId)
      }
    }
    if (existing && existing.identity === undefined) {
      const updated = { ...existing, kind, identity }
      this.remember(updated)
      return updated
    }
    if (existing) this.forgetTree(workspaceId, resolvedPath)
    const entry = { workspaceId, entryId: this.createId(), kind, resolvedPath, identity }
    this.remember(entry)
    return entry
  }

  private fileIdentity(stat: Stats | BigIntStats): string | undefined {
    if (!stat.ino) return undefined
    // Inodes may be recycled after unlink; birth generation survives edits, renames and hard links.
    // Filesystems without birth time retain the weaker device/inode identity.
    const birth = 'birthtimeNs' in stat ? stat.birthtimeNs : stat.birthtimeMs
    return `${stat.dev}:${stat.ino}${birth > 0 ? ':' + birth : ''}`
  }

  private async provisionalEntry(workspaceId: string, resolvedPath: string, kind: WorkspaceEntryKind): Promise<EntryRecord> {
    const identity = this.fileIdentity(await fs.lstat(resolvedPath, { bigint: true }))
    const existingId = this.entriesByPath.get(this.entryPathKey(workspaceId, resolvedPath))
    if (existingId) this.forgetTree(workspaceId, resolvedPath)
    return { workspaceId, entryId: this.createId(), kind, resolvedPath, identity }
  }

  private remember(entry: EntryRecord): void {
    const previous = this.entries.get(entry.entryId)
    if (previous) {
      this.entriesByPath.delete(this.entryPathKey(previous.workspaceId, previous.resolvedPath))
      this.forgetIdentity(previous)
    }
    this.entries.set(entry.entryId, entry)
    this.entriesByPath.set(this.entryPathKey(entry.workspaceId, entry.resolvedPath), entry.entryId)
    if (entry.identity) {
      const key = this.identityKey(entry.workspaceId, entry.identity)
      const known = this.entriesByIdentity.get(key) ?? new Set<string>()
      known.add(entry.entryId)
      this.entriesByIdentity.set(key, known)
    }
  }

  // Both operands are resolved directory entries. Windows path.relative and
  // Unicode case folding can equate distinct names such as K.txt and K.txt.
  private rememberedTree(workspaceId: string, source: string): EntryRecord[] {
    const prefix = source.endsWith(path.sep) ? source : source + path.sep
    return [...this.entries.values()].filter(entry => entry.workspaceId === workspaceId
      && (entry.resolvedPath === source || entry.resolvedPath.startsWith(prefix)))
  }

  private async rememberedIdentities(workspaceId: string, source: string, target: string): Promise<Map<string, string | undefined>> {
    const identities = new Map<string, string | undefined>()
    for (const entry of this.rememberedTree(workspaceId, source)) {
      const relative = path.relative(source, entry.resolvedPath)
      const stat = await fs.lstat(relative ? path.join(target, relative) : target, { bigint: true })
      identities.set(entry.entryId, this.fileIdentity(stat))
    }
    return identities
  }

  private updateRememberedIdentities(workspaceId: string, root: string, identities: Map<string, string | undefined>): void {
    for (const entry of this.rememberedTree(workspaceId, root)) {
      this.forgetIdentity(entry)
      entry.identity = identities.get(entry.entryId)
      if (!entry.identity) continue
      const key = this.identityKey(workspaceId, entry.identity)
      const known = this.entriesByIdentity.get(key) ?? new Set<string>()
      known.add(entry.entryId)
      this.entriesByIdentity.set(key, known)
    }
  }

  private moveRememberedTree(workspaceId: string, source: string, target: string,
    copiedIdentities?: Map<string, string | undefined>, targetWorkspaceId = workspaceId): void {
    this.invalidateDirectoryListings(workspaceId, source, true)
    this.invalidateDirectoryListings(targetWorkspaceId, target, true)
    const records = this.rememberedTree(workspaceId, source)
    for (const entry of records) {
      const relative = path.relative(source, entry.resolvedPath)
      this.remember({ ...entry, workspaceId: targetWorkspaceId,
        resolvedPath: relative ? path.join(target, relative) : target,
        identity: copiedIdentities?.get(entry.entryId) ?? entry.identity })
    }
  }

  private forgetTree(workspaceId: string, root: string): void {
    this.invalidateDirectoryListings(workspaceId, root, true)
    for (const entry of this.rememberedTree(workspaceId, root)) {
      this.entries.delete(entry.entryId)
      this.entriesByPath.delete(this.entryPathKey(workspaceId, entry.resolvedPath))
      this.forgetIdentity(entry)
    }
  }

  private forgetIdentity(entry: EntryRecord): void {
    if (!entry.identity) return
    const key = this.identityKey(entry.workspaceId, entry.identity)
    const known = this.entriesByIdentity.get(key)
    known?.delete(entry.entryId)
    if (!known?.size) this.entriesByIdentity.delete(key)
  }

  private kindOf(stat: Stats | BigIntStats): WorkspaceEntryKind {
    if (stat.isDirectory()) return 'directory'
    if (stat.isFile()) return 'file'
    throw new WorkspaceFilesError('unsupported-entry', '仅支持普通文件和目录')
  }

  private assertContained(workspaceId: string, candidate: string): void {
    const root = this.registeredRoot(workspaceId).resolvedPath
    if (!this.isSameOrDescendant(candidate, root)) throw new WorkspaceFilesError('outside-workspace', '路径的真实位置超出已授权工作区')
  }

  private isSameOrDescendant(candidate: string, parent: string): boolean {
    const relative = path.relative(this.pathKey(parent), this.pathKey(candidate))
    return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  }

  private pathKey(value: string): string {
    const normalized = path.normalize(value)
    return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized
  }

  private entryPathKey(workspaceId: string, resolvedPath: string): string { return `${workspaceId}\u0000${fileEntryKey(resolvedPath)}` }
  private identityKey(workspaceId: string, identity: string): string { return `${workspaceId}\u0000${identity}` }

  private temporarySibling(target: string, operationId: string): string {
    const safe = createHash('sha256').update(operationId).digest('hex').slice(0, 12)
    return path.join(path.dirname(target), `.${path.basename(target)}.g20-${safe}-${this.createId()}.tmp`)
  }
}
