import { publishNewFile, publicationIdentity } from './publishNewFile'
import { fileEntryKey } from './fileEntry'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { deserialize, serialize } from 'node:v8'
import { isDeepStrictEqual } from 'node:util'
import { DocumentSaveFailure, type DocumentSaveIdentity, type DocumentSaveProof, type DocumentSourcePublication } from '../../shared/workbench/documentSave'
import { replaceSourceFile } from './replaceSourceFile'
import type { HtmlResourceSource } from '../../core/htmlImport/types'
import { isArchivedCourse, JournalBindingIndex, journalIdentity, type JournalBindingMetadata } from './JournalBindingIndex'
import { DocumentJournalCodec, DocumentJournalDecoder } from './documentJournalCodec'
import { bindGlxDocument, getGlxKey, GlxLockedError, protectGlx, protectGlxJson, readGlxJournalPayload, readGlxJson } from '../../core/glx/auxiliary'
import { glxFileVersion, type GlxKey } from '../../core/glx/container'
import { readGlxModel } from '../../core/drivers/GlxV2Driver'
import { applyDocumentStateTransition } from '../../core/documents/documentStateEffects'
import { captureDocumentSaveModel, prepareDocumentSave, markdownReferences, readPublishedSourceResources, resourcePath, resourceVersion,
  sourceResourceFiles, sourceDocumentFormat, validateSourcePublication, type CaptureDocumentSourceOptions } from './documentSourceResources'
import { createMarkdownDriver } from '../../core/drivers/MarkdownDriver'
import { createTextDriver } from '../../core/drivers/TextDriver'
import { createDocumentJournalCheckpoint } from './documentArchiveWorker'
import { JOURNAL_MAGIC as MAGIC, JOURNAL_COMMIT as COMMIT, JOURNAL_HEADER_SIZE as HEADER_SIZE, recordDocumentJournalPayload as recordPayload } from './documentJournalRecord'
import type { DocumentBinding, DocumentKind, DocumentModel, DocumentPersistence, DocumentStateTransition, DurableDocumentState } from '../../shared/workbench/document'

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const queues = new Map<string, Promise<unknown>>()
type FileBinding = Extract<DocumentBinding, { kind: 'file' }>
type SaveInput = Parameters<DocumentPersistence['save']>[0]
type ContainerWriter = (temporary: string) => Promise<{ version: string; key: GlxKey }>
type ContainerSave = SaveInput & { writeContainer: ContainerWriter }
interface SaveIntent {
  schemaVersion: 1
  documentId: string
  epoch: string
  revision: number
  kind: DocumentKind
  sourceBinding: DocumentBinding
  targetBinding: FileBinding
  expectedVersion: string
  saveIdentity?: DocumentSaveIdentity
  fileIdentity?: string
  sourcePublication?: DocumentSourcePublication
}

/** Older callers query the same publication by its original correlation; an explicit constraint must also match. */
function matchesSaveIdentity(saved: DocumentSaveIdentity, requested: DocumentSaveIdentity): boolean {
  return saved.runId === requested.runId && saved.operationId === requested.operationId && saved.requestDigest === requested.requestDigest
    && (requested.expectedDocument === undefined || isDeepStrictEqual(saved.expectedDocument, requested.expectedDocument))
}

class ArchivedJournal extends Error {
  constructor() { super('此恢复稿使用已停用的旧版工程格式。原始记录已保留。') }
}

export class DocumentJournalError extends Error {
  constructor(readonly code: 'journal-corrupt' | 'journal-sequence-conflict' | 'file-conflict' | 'resource-conflict', message: string) {
    super(message)
    this.name = 'DocumentJournalError'
  }
}

function serial<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(action)
  queues.set(key, next)
  void next.finally(() => { if (queues.get(key) === next) queues.delete(key) }).catch(() => {})
  return next
}

function fileKey(filename: string): string {
  const absolute = path.resolve(filename)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}


/** A retained intent is not necessarily pending: clean saves may keep the same binding. */
function pendingSave(state: Pick<DurableDocumentState, 'epoch' | 'revision' | 'savedRevision' | 'binding'>,
  kind: DocumentKind, intent: SaveIntent | null): boolean {
  if (!intent || intent.epoch !== state.epoch || intent.kind !== kind || state.revision < intent.revision
    || state.savedRevision !== null && state.savedRevision > intent.revision
    || !isDeepStrictEqual(state.binding, intent.sourceBinding)) return false
  const newBinding = state.binding.kind === 'untitled'
    ? intent.targetBinding.bindingVersion === 1
    : intent.targetBinding.bindingVersion === state.binding.bindingVersion + 1
      && fileEntryKey(intent.targetBinding.path) !== fileEntryKey(state.binding.path)
  return state.savedRevision !== intent.revision || newBinding
}

/** Reconciliation eligibility is not proof of settlement: a rename may change
 * the source binding while an earlier Save As still has an unknown outcome. */
function acknowledgedSave(state: Pick<DurableDocumentState, 'epoch' | 'savedRevision' | 'binding'>,
  kind: DocumentKind, intent: SaveIntent): boolean {
  return state.epoch === intent.epoch && kind === intent.kind && state.savedRevision !== null
    && state.savedRevision >= intent.revision
    && isDeepStrictEqual(state.binding, { ...intent.targetBinding, version: intent.expectedVersion })
}

async function syncDirectory(directory: string): Promise<void> {
  // Windows does not expose directory fsync through Node; file handles are flushed.
  if (process.platform === 'win32') return
  const handle = await fs.open(directory, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

function checkState(state: DurableDocumentState, documentId: string): void {
  if (!state || ![1, 2, 3].includes(state.schemaVersion)
      || state.schemaVersion === 1 && state.disposition !== undefined
      || state.schemaVersion >= 2 && !['active', 'closed', 'discarded'].includes(state.disposition ?? '')
      || state.documentId !== documentId || !state.epoch ||
      !Number.isSafeInteger(state.sequence) || state.sequence < 0 ||
      !Number.isSafeInteger(state.revision) || state.revision < 0 ||
      !Array.isArray(state.past) || !Array.isArray(state.future) ||
      !Array.isArray(state.operations) || !Array.isArray(state.stoppedRuns)) throw new Error('恢复日志状态无效')
  // The current document and replay identities are required. Optional historical
  // models are checked by Session restore, which can retain the raw journal and
  // isolate a broken history without rejecting a usable current document.
  for (const model of [state.model]) {
    if (!model || !['markdown', 'text'].includes(model.kind) || !model.resources ||
        typeof model.source !== 'string') throw new Error('恢复日志文档无效')
    const bytes = [...Object.values(model.resources.assets), ...Object.values(model.resources.components).flatMap(files => Object.values(files))]
    if (bytes.some(value => !(value instanceof Uint8Array))) throw new Error('恢复日志资源无效')
  }
  for (const operation of state.operations) {
    if (!operation || !operation.operationId || !operation.digest || !operation.result || operation.result.documentId !== documentId ||
        operation.result.operationId !== operation.operationId) throw new Error('恢复日志操作回执无效')
  }
}

const journalScope = (filename: string) => 'journal:' + path.basename(filename)
function frameRecord(target: string, state: DurableDocumentState, payload: Buffer): Buffer {
  if (state.model.resources.glx && !getGlxKey(state.documentId)) throw new GlxLockedError()
  return recordPayload(protectGlx(state.documentId, journalScope(target), payload))
}

/** Read one complete record at a time, so a long journal does not need a >2 GiB readFile buffer.
 * Only an incomplete final record is discarded; committed corruption still fails explicitly. */
async function scan(filename: string, documentId?: string, options: { offset?: number; repairTail?: boolean;
  passphrase?: string; onKey?(key: GlxKey): void
  onRecord?(offset: number): void; onCheckpoint?(offset: number, length: number): void; onCodec?(codec: DocumentJournalCodec): void } = {}): Promise<DurableDocumentState | null> {
  let file: Awaited<ReturnType<typeof fs.open>>
  try { file = await fs.open(filename, 'r') } catch (error) { if (missing(error)) return null; throw error }
  let offset = options.offset ?? 0, fileSize = 0
  const initialIdentity = await journalIdentity(filename)
  let latest: DurableDocumentState | null = null
  let key: GlxKey | undefined
  const decoder = new DocumentJournalDecoder()
  const read = async (position: number, size: number): Promise<Buffer> => {
    const bytes = Buffer.allocUnsafe(size)
    let received = 0
    while (received < size) {
      const next = await file.read(bytes, received, Math.min(size - received, 1024 * 1024), position + received)
      if (!next.bytesRead) throw new DocumentJournalError('journal-corrupt', '恢复日志在读取期间改变或记录不完整')
      received += next.bytesRead
    }
    return bytes
  }
  try {
    fileSize = (await file.stat()).size
    while (offset < fileSize) {
      if (fileSize - offset < HEADER_SIZE) break
      const header = await read(offset, HEADER_SIZE), size = header.readUInt32BE(8)
      if (!header.subarray(0, 8).equals(MAGIC) || header.readUInt32BE(12) !== ((~size) >>> 0))
        throw new DocumentJournalError('journal-corrupt', '恢复日志记录头损坏')
      const end = offset + HEADER_SIZE + size + COMMIT.length
      if (end > fileSize) break
      const payload = await read(offset + HEADER_SIZE, size)
      if (!(await read(end - COMMIT.length, COMMIT.length)).equals(COMMIT)
        || !createHash('sha256').update(payload).digest().equals(header.subarray(16)))
        throw new DocumentJournalError('journal-corrupt', '恢复日志完整记录校验失败')
      let state: DurableDocumentState
      const opened = await readGlxJournalPayload(journalScope(filename), payload, options.passphrase, key)
      key = opened.key
      try {
        const decoded = decoder.decode(opened.bytes)
        if (decoded.type === 'transition') {
          if (!latest) throw new Error('恢复增量缺少完整checkpoint')
          state = applyDocumentStateTransition(latest, decoded.value)
        } else {
          state = decoded.value
          // Copied profiles and older builds may have no usable locator. Inspect the committed
          // checkpoint before attempting current-schema validation or repairing any tail.
          if (!latest && !key && isArchivedCourse(state?.model?.kind) && typeof state.documentId === 'string'
            && (!documentId || documentId === state.documentId)
            && path.basename(filename) === `${digest(Buffer.from(state.documentId))}.journal`) throw new ArchivedJournal()
          checkState(state, documentId ?? state.documentId)
          options.onCheckpoint?.(offset, end - offset)
        }
      } catch (error) {
        if (error instanceof ArchivedJournal) throw error
        throw new DocumentJournalError('journal-corrupt', '恢复日志完整记录无法解码或状态无效')
      }
      if (Boolean(key) !== Boolean(state.model.resources.glx)
        || path.basename(filename) !== `${digest(Buffer.from(state.documentId))}.journal`
        || latest && (state.documentId !== latest.documentId || state.sequence <= latest.sequence))
        throw new DocumentJournalError('journal-corrupt', '恢复日志身份或顺序损坏')
      latest = state; options.onRecord?.(offset); offset = end
    }
    // A torn suffix is repairable only after an actual committed state. With no
    // readable record there is no owner or recovery point to justify erasing input.
    if (!latest && fileSize > 0) throw new DocumentJournalError('journal-corrupt', '恢复日志没有可读取的完整记录，原文件已保留')
    if (await journalIdentity(filename) !== initialIdentity) throw new DocumentJournalError('journal-sequence-conflict', '恢复日志在读取期间改变，未修复或提交')
  } finally { await file.close() }
  if (offset !== fileSize && options.repairTail !== false) {
    const handle = await fs.open(filename, 'r+')
    try {
      if ((await handle.stat()).size !== fileSize) throw new DocumentJournalError('journal-sequence-conflict', '恢复日志在尾部修复前改变，未截断')
      await handle.truncate(offset); await handle.sync()
    } finally { await handle.close() }
  }
  if (latest) checkState(latest, documentId ?? latest.documentId)
  if (key) options.onKey?.(key)
  options.onCodec?.(decoder.writer())
  return latest
}

async function readSavedModel(filename: string, kind: DocumentKind, publication?: DocumentSourcePublication, key?: GlxKey): Promise<DocumentModel> {
  if (key) return readGlxModel(filename, key)
  const driver = kind === 'markdown' ? createMarkdownDriver() : createTextDriver()
  const model = await driver.load(new Uint8Array(await fs.readFile(filename)))
  if (publication) return { ...model, resources: await readPublishedSourceResources(path.dirname(filename), publication) }
  return captureDocumentSaveModel(model, { kind: 'file', path: filename, version: null, bindingVersion: 1 })
}

async function assertPublishedResources(root: string, publication?: DocumentSourcePublication): Promise<void> {
  if (!publication) return
  for (const directory of publication.componentDirectories) {
    const stat = await fs.stat(await resourcePath(root, directory))
    if (!stat.isDirectory()) throw new DocumentJournalError('resource-conflict', '已保存组件附件目录发生变化')
  }
  for (const file of publication.files) {
    const filename = await resourcePath(root, file.path)
    try {
      if (digest(await fs.readFile(filename)) !== file.version) throw new DocumentJournalError('resource-conflict', `已保存附件发生变化：${file.path}`)
    } catch (error) {
      if (!missing(error)) throw error
      throw new DocumentJournalError('resource-conflict', `已保存附件不再存在：${file.path}`)
    }
  }
}

async function readDocumentFileBytes(filename: string): Promise<Buffer | null> {
  try { return await fs.readFile(filename) } catch (error) { if (missing(error)) return null; throw error }
}

/** Read the bytes used by the parser and the binding version from the same file observation. */
export async function readVersionedBinaryDocument(filename: string): Promise<{ bytes: Buffer; version: string } | null> {
  const bytes = await readDocumentFileBytes(filename)
  return bytes ? { bytes, version: digest(bytes) } : null
}

async function markdownAttachmentVersions(root: string, references: readonly string[]): Promise<[string, string][]> {
  const attachments: [string, string][] = []
  for (const relative of references) {
    try { attachments.push([relative, await resourceVersion(root, relative)]) }
    catch (error) { if (!missing(error)) throw error; attachments.push([relative, 'missing']) }
  }
  return attachments
}

function markdownVersion(bodyVersion: string, attachments: [string, string][]): string {
  return digest(Buffer.from(JSON.stringify([bodyVersion, attachments])))
}

/** Opening and saving use this same opaque version, including Markdown's local attachments. */
export async function readDocumentFileVersion(filename: string, kind: DocumentKind, references?: readonly string[]): Promise<string | null> {
  if (kind !== 'markdown') return glxFileVersion(filename)
  const file = await readVersionedBinaryDocument(filename)
  if (!file) return null
  const root = await fs.realpath(path.dirname(filename))
  const attachments = await markdownAttachmentVersions(root, references ?? await markdownReferences(file.bytes.toString('utf8')))
  return markdownVersion(file.version, attachments)
}

async function writeFlushed(filename: string, bytes: Uint8Array): Promise<void> {
  const handle = await fs.open(filename, 'wx')
  try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
}

export function documentFileStamp(stat: import('node:fs').BigIntStats) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
}

async function saveFile(input: SaveInput & { writeContainer?: ContainerWriter },
  recordIntent: (target: FileBinding, expectedVersion: string, fileIdentity: string | null, key?: GlxKey) => Promise<void>,
  verified: (stamp: string) => void): ReturnType<DocumentPersistence['save']> {
  if (input.binding.kind !== 'file') throw new Error('保存需要已选择的文件路径')
  if (Boolean(input.model.resources.glx) !== Boolean(input.writeContainer)) throw new Error('GLX 必须使用受保护的容器写入接口')
  const binding = input.binding
  const root = await fs.realpath(path.dirname(path.resolve(binding.path)))
  const filename = path.join(root, path.basename(binding.path))
  // Reject symlinks: replacing a link must not silently change its meaning or writer identity.
  const assertDirectTarget = async () => {
    try {
      const stat = await fs.lstat(filename, { bigint: true })
      if (stat.isSymbolicLink()) throw new Error('保存目标不能是符号链接')
      return documentFileStamp(stat)
    } catch (error) { if (!missing(error)) throw error }
  }
  await assertDirectTarget()
  // The old target and the captured new source have different reference sets.
  // Parse the old target once; each check still rereads its bytes and versions.
  let targetReferences: readonly string[] | undefined
  if (input.model.kind === 'markdown') {
    try { targetReferences = await markdownReferences(await fs.readFile(filename, 'utf8')) }
    catch (error) { if (!missing(error)) throw error; targetReferences = [] }
  }
  const assertCurrent = async (publication?: DocumentSourcePublication) => {
    // Sidecars are published without overwrite. Read the body we replace last,
    // so an external save during either attachment scan is still observed.
    const attachments = targetReferences && await markdownAttachmentVersions(root, targetReferences)
    if (publication) await assertPublishedResources(root, publication)
    // Another writer may change a prefix we have already read while the
    // remaining chunks are still being checked.
    const before = await assertDirectTarget()
    const raw = await glxFileVersion(filename)
    const version = raw && attachments ? markdownVersion(raw, attachments) : raw
    if (version !== binding.version || before !== await assertDirectTarget())
      throw new DocumentJournalError('file-conflict', '磁盘文件或附件已改变，当前稿已保留')
  }
  // Publishing sidecars can have effects of its own. A single document
  // without sidecars only needs the final conflict check at replacement.
  const sidecars = input.sourcePublication && (input.sourcePublication.files.length || input.sourcePublication.componentDirectories.length)
  if (sidecars || input.model.kind !== 'text') await assertCurrent()
  const staged: { temporary: string; target: string }[] = []
  const packages: { relative: string; temporary: string; target: string }[] = []
  const temporary = path.join(root, `.${path.basename(filename)}.${randomUUID()}.tmp`)
  let candidate: FileHandle | undefined
  let publishing = false, published = false, retainCandidate = false
  try {
    if (input.sourcePublication && (input.model.kind === 'markdown' || input.model.kind === 'text')) {
      if (!Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength).equals(Buffer.from(input.model.source, 'utf8'))) throw new Error('保存正文与固定文档版本不一致')
      const files = sourceResourceFiles(input.model.resources)
      const directories = Object.keys(input.model.resources.components)
      if (directories.some(directory => directories.some(other => directory !== other && directory.startsWith(`${other}/`)))) throw new Error('组件包目录不能相互嵌套')
      // Existing component directories may be shared by other documents. Never extend
      // a published package in place: every changed package must get a fresh directory.
      for (const [directory, entries] of Object.entries(input.model.resources.components)) {
        const target = await resourcePath(root, directory)
        try {
          await fs.access(target)
          for (const [relative, bytes] of Object.entries(entries)) {
            const existing = await resourcePath(root, `${directory}/${relative}`)
            let same = false
            try { same = digest(await fs.readFile(existing)) === digest(bytes) } catch (error) { if (!missing(error)) throw error }
            if (!same) throw new DocumentJournalError('resource-conflict', '组件附件目录已存在，请使用新的目录')
          }
        } catch (error) {
          if (!missing(error)) throw error
          packages.push({ relative: directory, target, temporary: `${target}.${randomUUID()}.tmp` })
        }
      }
      // Check all collisions before preparing anything. Existing immutable resources are reused.
      const absent: [string, Uint8Array][] = []
      for (const [relative, bytes] of files) {
        const target = await resourcePath(root, relative)
        if (fileKey(target) === fileKey(filename)) throw new Error('附件不能覆盖正文文件')
        try { if (digest(await fs.readFile(target)) !== digest(bytes)) throw new DocumentJournalError('resource-conflict', `“${relative}”与目标目录中已有文件的内容不同。当前稿已保留。`) }
        catch (error) { if (!missing(error)) throw error; absent.push([relative, bytes]) }
      }
      for (const [relative, bytes] of absent) {
        const target = await resourcePath(root, relative)
        const bundle = packages.find(item => relative.startsWith(`${item.relative}/`))
        if (bundle) {
          const prepared = path.join(bundle.temporary, relative.slice(bundle.relative.length + 1))
          await fs.mkdir(path.dirname(prepared), { recursive: true })
          await writeFlushed(prepared, bytes)
          await syncDirectory(path.dirname(prepared))
          continue
        }
        await fs.mkdir(path.dirname(target), { recursive: true })
        await resourcePath(root, relative)
        const prepared = `${target}.${randomUUID()}.tmp`
        staged.push({ temporary: prepared, target })
        await writeFlushed(prepared, bytes)
      }
      // Publish complete immutable sidecars without overwrite. A crash can leave only unused
      // complete files; the old document remains intact until the final atomic replacement.
      for (const item of staged) {
        try { await publishNewFile(item.temporary, item.target) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || digest(await fs.readFile(item.target)) !== digest(await fs.readFile(item.temporary))) throw error
        }
        await fs.rm(item.temporary, { force: true })
        await syncDirectory(path.dirname(item.target))
      }
      for (const bundle of packages) {
        await fs.mkdir(bundle.temporary, { recursive: true })
        await syncDirectory(bundle.temporary)
        try { await fs.access(bundle.target); throw new DocumentJournalError('resource-conflict', '组件附件目录已存在，请使用新的目录') }
        catch (error) { if (!missing(error)) throw error }
        await fs.rename(bundle.temporary, bundle.target)
        await syncDirectory(path.dirname(bundle.target))
      }
    }
    // Source publications already checked these same captured bytes before sidecar preparation.
    let container: Awaited<ReturnType<ContainerWriter>> | undefined
    if (input.writeContainer) container = await input.writeContainer(temporary)
    else {
      if (input.model.kind === 'text' && !input.sourcePublication && !Buffer.from(input.bytes).equals(Buffer.from(input.model.source, 'utf8'))) throw new Error('保存正文与固定文档版本不一致')
      if (input.model.kind === 'text' && binding.version !== null) {
        // Keep the candidate open through replacement. Reopening a newly
        // closed multi-MB file on Windows can stall the save for seconds.
        candidate = await fs.open(temporary, 'wx+')
        await candidate.writeFile(input.bytes)
        await candidate.sync()
      } else await writeFlushed(temporary, input.bytes)
    }
    // The complete candidate version includes Markdown's referenced attachments.
    // Persist it before publishing the document, so restart can distinguish a
    // completed replacement from a prepared temporary file or an external edit.
    const expectedVersion = container?.version ?? (candidate ? digest(input.bytes)
      : await readDocumentFileVersion(temporary, input.model.kind, input.sourcePublication?.references))
    if (!expectedVersion) throw new Error('保存候选文件不可读取')
    const identity = await publicationIdentity(temporary)
    await recordIntent({ kind: 'file', path: filename, version: binding.version, bindingVersion: binding.bindingVersion }, expectedVersion, identity, container?.key)
    await assertCurrent(input.sourcePublication)
    publishing = true
    if (binding.version === null) {
      // New/Save As targets use exclusive creation, closing the check-then-create race.
      await publishNewFile(temporary, filename)
    } else if (input.model.kind === 'text' && !input.writeContainer) {
      await replaceSourceFile(temporary, filename, async () => {
        publishing = false
        // ReplaceFile requires the replacement itself to be closed.
        await candidate?.close()
        candidate = undefined
        await assertCurrent(input.sourcePublication)
        publishing = true
      })
    } else {
      try { await fs.rename(temporary, filename) }
      catch (error) {
        // On Windows even a short read can block replacement. Retry only the
        // rejected rename of the same candidate, after checking for intervening edits.
        const failure = error as NodeJS.ErrnoException
        if (process.platform !== 'win32' || failure.code !== 'EPERM' || failure.syscall !== 'rename') throw error
        publishing = false
        await new Promise(resolve => setTimeout(resolve, 50))
        await assertCurrent(input.sourcePublication)
        publishing = true
        await fs.rename(temporary, filename)
      }
    }
    published = true
    await syncDirectory(root)
    // Reuse the verified publication only while the path and the open
    // candidate describe the very same file across the complete read.
    const before = candidate && identity ? await candidate.stat({ bigint: true }) : undefined
    const stamp = before && `${before.dev}:${before.ino}` === identity ? documentFileStamp(before) : undefined
    const version = stamp ? await glxFileVersion(filename, candidate)
      : await readDocumentFileVersion(filename, input.model.kind, input.sourcePublication?.references)
    if (version !== expectedVersion) throw new DocumentJournalError('file-conflict', '保存发布后磁盘制品已改变，当前稿与原保存记录已保留，请比较磁盘版本')
    if (stamp) {
      const publishedFile = await fs.lstat(filename, { bigint: true })
      if (!publishedFile.isFile() || stamp !== documentFileStamp(publishedFile))
        throw new DocumentJournalError('file-conflict', '保存发布后文件已改变，请比较磁盘版本')
      verified(stamp)
    }
    await assertPublishedResources(root, input.sourcePublication)
    return { kind: 'file', path: filename, version, bindingVersion: binding.bindingVersion }
  } catch (error) {
    // Definite syscall rejection leaves the destination untouched; an interrupted
    // publication or failed acknowledgement is investigated with its retained intent.
    const code = (error as NodeJS.ErrnoException).code
    const knownRejection = ['EEXIST', 'EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'EXDEV', 'ENOTSUP', 'ENOENT', 'EBUSY'].includes(code ?? '')
    retainCandidate = published || publishing && !knownRejection
    throw new DocumentSaveFailure(retainCandidate ? 'unknown' : 'not-published', error)
  } finally {
    await candidate?.close().catch(() => {})
    await Promise.all([...(retainCandidate ? [] : [temporary]), ...staged.map(item => item.temporary)].map(filename => fs.rm(filename, { force: true }).catch(() => {})))
    // These are exact, generated temporary directories beneath the verified document root.
    for (const bundle of packages) {
      const local = path.relative(root, path.resolve(bundle.temporary))
      if (local !== '..' && !local.startsWith(`..${path.sep}`) && !path.isAbsolute(local)) await fs.rm(bundle.temporary, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export interface DocumentJournal extends DocumentPersistence {
  recover(documentId: string, passphrase?: string): Promise<DurableDocumentState | null>
  saveContainer(input: ContainerSave): ReturnType<DocumentPersistence['save']>
  list(): Promise<string[]>
  listBindings(): Promise<readonly JournalBindingMetadata[]>
  readonly recoveryIssues: readonly string[]
  readonly archivedDrafts: number
  assertAvailable(paths?: readonly string[], documentIds?: readonly string[], readOnly?: boolean): Promise<void>
  /** Diagnostic read: never truncates a torn tail or updates a save binding. */
  inspect(documentId: string): Promise<DurableDocumentState | null>
  discard(documentId: string): Promise<void>
  preserveUnavailable(documentId: string): Promise<void>
  lookupSave(documentId: string, identity: DocumentSaveIdentity): Promise<DocumentSaveProof | null>
}

/** Transient facts of this exact prepared source publication, never recovery or IPC data. */
export interface PublishedSourceObservation {
  stamp?: string
  documentId: string
  revision: number
  binding: FileBinding
  model: DocumentModel
  publication: DocumentSourcePublication
  sources: HtmlResourceSource[]
  csvImports?: string[]
  directoryDependency: boolean
}

/** Main-process persistence only. The DocumentSession remains the sole content/history writer. */
export function createDocumentJournal(options: { directory: string; isLive?(documentId: string): boolean;
  currentSource?: CaptureDocumentSourceOptions['currentSource'];
  observeSourcePublication?(documentId: string): ((observation: PublishedSourceObservation) => void) | undefined;
  onBindingRecovered?(state: DurableDocumentState, before: DocumentBinding): Promise<void> }): DocumentJournal {
  const directory = path.resolve(options.directory)
  const bindings = new JournalBindingIndex()
  // A crash can leave a durable password-protected checkpoint before the
  // optional locator index exists. Only a journal observed as locked may
  // receive a temporary picker id. scan authenticates its real id on unlock.
  const lockedTargets = new Map<string, string>()
  let archivedDrafts = 0
  const unavailable = new Map<string, { documentId?: string; path?: string; message: string }>()
  const intentKeys = new WeakMap<SaveIntent, GlxKey>()
  // Save As/rekey can publish an intent before the new DEK is adopted. Keep
  // that proof queryable through the live source key, even on rename failure.
  const pendingKeys = new WeakMap<GlxKey, GlxKey>()
  // Keep the locator for restart and workspace coordination. The suggested
  // filename of an untitled draft can contain author text, unlike an opaque ID.
  const indexState = (state: DurableDocumentState): DurableDocumentState => state.model.resources.glx && state.binding.kind === 'untitled'
    ? { ...state, binding: { kind: 'untitled', suggestedName: 'GLX.glx' } } : state
  type DurableHead = Pick<DurableDocumentState, 'documentId' | 'epoch' | 'sequence' | 'revision' | 'savedRevision' | 'binding' | 'disposition'> & {
    kind: DocumentKind; identity: string; checkpointOffset: number; checkpointLength: number; codec: DocumentJournalCodec; keyId?: string
  }
  const heads = new Map<string, DurableHead>()
  const pendingCheckpoints = new Map<string, DurableDocumentState>()
  const preparingCheckpoints = new Set<string>()
  const preparedSources = new WeakMap<DocumentModel, Omit<PublishedSourceObservation, 'documentId' | 'revision' | 'binding' | 'model'>>()
  const rememberHead = async (target: string, state: DurableDocumentState, checkpointOffset: number,
    checkpointLength: number, codec: DocumentJournalCodec, keyId = getGlxKey(state.documentId)?.header.fileId): Promise<void> => {
    const identity = await journalIdentity(target)
    if (!identity) { heads.delete(target); return }
    heads.set(target, { documentId: state.documentId, epoch: state.epoch, sequence: state.sequence,
      revision: state.revision, savedRevision: state.savedRevision, binding: structuredClone(state.binding),
      disposition: state.disposition ?? 'active', kind: state.model.kind, identity, checkpointOffset, checkpointLength, codec, keyId })
  }
  // Older indexes cannot tell whether a later revision is an Undo back to disk.
  // Keep their checkpoint offset and the stale binding used for unreadable journals.
  const needsBindingUpdate = (entry: JournalBindingMetadata | null) => !entry || entry.disposition === 'active'
    && (entry.dirty === undefined && entry.savedRevision !== null && entry.revision !== entry.savedRevision
      || entry.glx === undefined && /\.glx$/i.test(entry.binding.kind === 'file' ? entry.binding.path : entry.binding.suggestedName))
  const updateBinding = (target: string, state: DurableDocumentState, offset: number, key = getGlxKey(state.documentId)) =>
    bindings.update(target, indexState(state), offset, heads.get(target)?.identity ?? null, key?.header.keySlots[0]?.type === 'passphrase')
  const load = async (target: string, documentId?: string, recovery?: { passphrase?: string }): Promise<DurableDocumentState | null> => {
    const known = await bindings.read(target)
    let offset = known?.offset ?? 0
    let checkpointLength = 0, codec = new DocumentJournalCodec()
    let key: GlxKey | undefined
    const state = await scan(target, documentId, { offset, passphrase: recovery?.passphrase, onKey: value => { key = value },
      onCheckpoint: (value, length) => { offset = value; checkpointLength = length }, onCodec: value => { codec = value } })
    if (state) {
      if (key && recovery && state.disposition === 'active' && !options.isLive?.(state.documentId))
        bindGlxDocument(state.documentId, key, state.binding.kind === 'file' ? state.binding.path : undefined)
      await rememberHead(target, state, offset, checkpointLength, codec, key?.header.fileId)
      if (needsBindingUpdate(known)) await updateBinding(target, state, offset, key)
    } else heads.delete(target)
    return state
  }
  const verifiedHead = async (target: string, documentId: string): Promise<DurableHead | undefined> => {
    const known = heads.get(target)
    if (known && await journalIdentity(target) === known.identity) return known
    heads.delete(target)
    await load(target, documentId)
    return heads.get(target)
  }
  const filename = (documentId: string) => path.join(directory, `${digest(Buffer.from(documentId))}.journal`)
  const intentFilename = (documentId: string) => path.join(directory, `${digest(Buffer.from(documentId))}.save-intent.json`)
  const retainedIntentFilename = (documentId: string, identity: DocumentSaveIdentity) => path.join(directory, 'save-intents',
    digest(Buffer.from(JSON.stringify([documentId, identity.runId, identity.operationId, identity.requestDigest]))), path.basename(intentFilename(documentId)))
  const preserveJournalInput = async (target: string, retainedDirectory: string): Promise<void> => {
    const retained = path.join(retainedDirectory, path.basename(target))
    try { await fs.access(retained); return } catch (error) { if (!missing(error)) throw error }
    await fs.mkdir(retainedDirectory, { recursive: true })
    const temporary = `${retained}.${randomUUID()}.tmp`
    const identity = await journalIdentity(target)
    try {
      await fs.copyFile(target, temporary)
      if (await journalIdentity(target) !== identity) throw new DocumentJournalError('journal-sequence-conflict', '工程恢复原记录在保留期间改变，未转换或压缩')
      const handle = await fs.open(temporary, 'r+')
      try { await handle.sync() } finally { await handle.close() }
      try { await publishNewFile(temporary, retained) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
      await syncDirectory(retainedDirectory)
      await syncDirectory(path.dirname(retainedDirectory))
      await syncDirectory(directory)
    } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }
  const readIntentAt = async (documentId: string, source: string, passphrase?: string): Promise<SaveIntent | null> => {
    let bytes: string
    try { bytes = await fs.readFile(source, 'utf8') }
    catch (error) { if (missing(error)) return null; throw error }
    const key = getGlxKey(documentId)
    const scope = 'intent:' + documentId
    const record = await readGlxJson(scope, bytes, undefined, key && pendingKeys.get(key)).catch(error => {
      if (error instanceof GlxLockedError && passphrase !== undefined) return readGlxJson(scope, bytes, passphrase)
      throw error
    })
    const intent = record.value as SaveIntent
    if (record.key) intentKeys.set(intent, record.key)
    if (intent.schemaVersion !== 1 || intent.documentId !== documentId || !intent.epoch ||
      !Number.isSafeInteger(intent.revision) || intent.revision < 0 ||
      !['markdown', 'text'].includes(intent.kind) ||
      !intent.sourceBinding || !['file', 'untitled'].includes(intent.sourceBinding.kind) ||
      (intent.sourceBinding.kind === 'file' && (!path.isAbsolute(intent.sourceBinding.path) ||
        !Number.isSafeInteger(intent.sourceBinding.bindingVersion) || intent.sourceBinding.bindingVersion < 1 ||
        intent.sourceBinding.version !== null && typeof intent.sourceBinding.version !== 'string')) ||
      (intent.sourceBinding.kind === 'untitled' && typeof intent.sourceBinding.suggestedName !== 'string') ||
      intent.targetBinding?.kind !== 'file' || !path.isAbsolute(intent.targetBinding.path) ||
      !Number.isSafeInteger(intent.targetBinding.bindingVersion) || intent.targetBinding.bindingVersion < 1 ||
      intent.targetBinding.version !== null && typeof intent.targetBinding.version !== 'string' ||
      typeof intent.expectedVersion !== 'string' || !/^[a-f0-9]{64}$/.test(intent.expectedVersion)) throw new Error('保存恢复记录无效')
    if (intent.sourcePublication) validateSourcePublication(intent.sourcePublication)
    return intent
  }
  const readIntent = async (documentId: string, identity?: DocumentSaveIdentity, passphrase?: string): Promise<SaveIntent | null> => {
    if (identity) {
      const retained = await readIntentAt(documentId, retainedIntentFilename(documentId, identity))
      if (retained) return retained
    }
    const current = await readIntentAt(documentId, intentFilename(documentId), passphrase)
    if (!identity || current?.saveIdentity && matchesSaveIdentity(current.saveIdentity, identity)) return current
    return null
  }
  const appendBytes = async (target: string, encoded: Buffer): Promise<number> => {
    await fs.mkdir(directory, { recursive: true })
    const handle = await fs.open(target, 'a+')
    const before = (await handle.stat()).size
    try { await handle.writeFile(encoded); await handle.sync() }
    catch (error) {
      // Windows append handles cannot truncate. Roll back through the same journal
      // owner with a writable handle; the failed append still rejects its caller.
      const rollback = await fs.open(target, 'r+')
      try { await rollback.truncate(before); await rollback.sync() } finally { await rollback.close() }
      throw error
    }
    finally { await handle.close() }
    await syncDirectory(directory)
    return before
  }
  const appendWithinQueue = async (target: string, input: DurableDocumentState): Promise<void> => {
    checkState(input, input.documentId)
    const state: DurableDocumentState = { ...input, schemaVersion: input.schemaVersion === 3 ? 3 : 2, disposition: input.disposition ?? 'active' }
    const head = await verifiedHead(target, state.documentId)
    if (head && state.sequence <= head.sequence) {
      const previous = await load(target, state.documentId)
      if (state.sequence === previous?.sequence && isDeepStrictEqual(previous, state)) {
        const handle = await fs.open(target, 'r+')
        try { await handle.sync() } finally { await handle.close() }
        await syncDirectory(directory)
        return
      }
      throw new DocumentJournalError('journal-sequence-conflict', '恢复日志序号已用于其他状态')
    }
    if (head?.disposition && head.disposition !== 'active') throw new DocumentJournalError('journal-sequence-conflict', '文档恢复记录已结束，不能重新激活')
    const codec = new DocumentJournalCodec()
    const prepared = state.schemaVersion === 3 ? codec.prepare('checkpoint', state) : undefined
    const encoded = frameRecord(target, state, prepared?.payload ?? serialize(state))
    let before = 0
    if (head?.keyId && head.keyId !== getGlxKey(state.documentId)?.header.fileId) {
      // A new DEK must cover the complete undo/redo graph. No delta may
      // refer back to the old slot or depend on an obsolete password.
      const temporary = `${target}.rekey-${randomUUID()}.tmp`
      try {
        await writeFlushed(temporary, encoded)
        if (await journalIdentity(target) !== head.identity) throw new DocumentJournalError('journal-sequence-conflict', '切换保护期间恢复记录已改变')
        await fs.rename(temporary, target)
        await syncDirectory(directory)
      } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    } else before = await appendBytes(target, encoded)
    prepared?.commit()
    let recordOffset = before
    // Standalone checkpoints carry every promised effect/history/receipt/resource.
    // Keeping the old compaction policy for direct legacy append does not affect normal deltas.
    if (before + encoded.length > Math.max(16 * 1024 * 1024, encoded.length * 3)) {
      const temporary = `${target}.checkpoint-${randomUUID()}.tmp`
      try {
        await writeFlushed(temporary, encoded)
        await fs.rename(temporary, target); recordOffset = 0
        await syncDirectory(directory)
      } catch { /* A failed optional replacement cannot undo the durable append. */ }
      finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    }
    await rememberHead(target, state, recordOffset, encoded.length, codec)
    pendingCheckpoints.delete(target)
    await updateBinding(target, state, recordOffset).catch(() => undefined)
  }
  const appendTransitionWithinQueue = async (target: string, transition: DocumentStateTransition, checkpoint: DurableDocumentState): Promise<void> => {
    const head = await verifiedHead(target, transition.documentId)
    if (!head || head.sequence !== transition.baseSequence || head.epoch !== transition.epoch
      || transition.sequence !== head.sequence + 1 || head.disposition !== 'active')
      throw new DocumentJournalError('journal-sequence-conflict', '恢复增量的基础身份或顺序已改变')
    if (checkpoint.documentId !== transition.documentId || checkpoint.sequence !== transition.sequence
      || checkpoint.epoch !== transition.epoch || checkpoint.revision !== transition.revision || checkpoint.schemaVersion !== 3)
      throw new DocumentJournalError('journal-sequence-conflict', '恢复增量与当前checkpoint身份不一致')
    if (head.keyId !== getGlxKey(checkpoint.documentId)?.header.fileId) return appendWithinQueue(target, checkpoint)
    const prepared = head.codec.prepare('transition', transition)
    const encoded = frameRecord(target, checkpoint, prepared.payload)
    const before = await appendBytes(target, encoded)
    // No reference becomes reusable before its containing record is durable.
    prepared.commit()
    await rememberHead(target, checkpoint, head.checkpointOffset, head.checkpointLength, head.codec)
    await updateBinding(target, checkpoint, head.checkpointOffset).catch(() => undefined)
    // Maintenance is independent of the accepted ACK. Capture the immutable state now;
    // if a newer suffix wins the queue, leave it in place rather than overwrite it.
    const deltaBytes = before + encoded.length - head.checkpointOffset - head.checkpointLength
    if (deltaBytes > Math.max(16 * 1024 * 1024, head.checkpointLength)) scheduleCheckpoint(target, checkpoint)
  }
  const scheduleCheckpoint = (target: string, checkpoint: DurableDocumentState): void => {
    // One running job and one latest immutable state per journal. Encoding never
    // owns the file queue, so new durable appends can overtake stale preparation.
    pendingCheckpoints.set(target, checkpoint)
    if (preparingCheckpoints.has(target)) return
    preparingCheckpoints.add(target)
    setImmediate(() => {
      const checkpoint = pendingCheckpoints.get(target), head = heads.get(target)
      pendingCheckpoints.delete(target)
      const prepare = async () => {
        if (!checkpoint || !head || head.sequence !== checkpoint.sequence || head.epoch !== checkpoint.epoch) return
        const raw = await createDocumentJournalCheckpoint(checkpoint)
        await serial(fileKey(target), async () => {
          const current = await verifiedHead(target, checkpoint.documentId)
          if (!current || current.sequence !== checkpoint.sequence || current.epoch !== checkpoint.epoch || current.identity !== head.identity) return
          if (current.keyId !== getGlxKey(checkpoint.documentId)?.header.fileId) return
          const compacted = current.keyId
            ? frameRecord(target, checkpoint, Buffer.from(raw.buffer, raw.byteOffset + HEADER_SIZE, raw.length - HEADER_SIZE - COMMIT.length)) : raw
          const temporary = `${target}.checkpoint-${randomUUID()}.tmp`
          try {
            await writeFlushed(temporary, compacted)
            if (await journalIdentity(target) !== current.identity) return
            await fs.rename(temporary, target); await syncDirectory(directory)
            const codec = new DocumentJournalCodec()
            codec.adoptCheckpoint(checkpoint)
            await rememberHead(target, checkpoint, 0, compacted.length, codec)
            await updateBinding(target, checkpoint, 0).catch(() => undefined)
          } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
        })
      }
      void prepare().catch(() => undefined).finally(() => {
        preparingCheckpoints.delete(target)
        const pending = pendingCheckpoints.get(target)
        if (pending) scheduleCheckpoint(target, pending)
      })
    })
  }
  const reconcileSave = async (target: string, state: DurableDocumentState, passphrase?: string): Promise<DurableDocumentState> => {
    if (state.disposition && state.disposition !== 'active') return state
    if (options.isLive?.(state.documentId)) return state
    const intent = await readIntent(state.documentId, undefined, passphrase)
    if (!intent) return state
    // Even a clean save seals a fresh index. Its version must be acknowledged
    // after interrupted publication, including when a later edit is pending.
    const rewritten = intentKeys.has(intent) && state.binding.kind === 'file' && state.binding.version !== intent.expectedVersion
      && state.epoch === intent.epoch && state.revision >= intent.revision && state.savedRevision === intent.revision
      && isDeepStrictEqual(state.binding, intent.sourceBinding)
    if (!pendingSave(state, state.model.kind, intent) && !rewritten) {
      if (state.savedRevision === intent.revision && isDeepStrictEqual(state.binding, { ...intent.targetBinding, version: intent.expectedVersion })) await options.onBindingRecovered?.(state, intent.sourceBinding)
      return state
    }
    const targetPath = intent.targetBinding.path
    try {
      if ((await fs.lstat(targetPath)).isSymbolicLink()) return state
      if (fileKey(await fs.realpath(path.dirname(targetPath))) !== fileKey(path.dirname(targetPath))) return state
    } catch (error) { if (missing(error)) return state; throw error }
    const version = await readDocumentFileVersion(targetPath, intent.kind, intent.sourcePublication?.references)
    if (version !== intent.expectedVersion) return state
    if (intent.fileIdentity && await publicationIdentity(targetPath) !== intent.fileIdentity) return state
    try { await assertPublishedResources(path.dirname(targetPath), intent.sourcePublication) }
    catch (error) { if (error instanceof DocumentJournalError || missing(error)) return state; throw error }
    const key = intentKeys.get(intent)
    const diskModel = await readSavedModel(targetPath, intent.kind, intent.sourcePublication, key)
    if (await readDocumentFileVersion(targetPath, intent.kind, intent.sourcePublication?.references) !== version || intent.fileIdentity && await publicationIdentity(targetPath) !== intent.fileIdentity) return state
    try { await assertPublishedResources(path.dirname(targetPath), intent.sourcePublication) }
    catch (error) { if (error instanceof DocumentJournalError || missing(error)) return state; throw error }
    const repaired: DurableDocumentState = { ...state, schemaVersion: state.schemaVersion === 3 ? 3 : 2, disposition: 'active', sequence: state.sequence + 1,
      savedRevision: intent.revision, savedModel: diskModel,
      binding: { ...intent.targetBinding, version } }
    if (key) bindGlxDocument(state.documentId, key, targetPath)
    await appendWithinQueue(target, repaired)
    await options.onBindingRecovered?.(repaired, intent.sourceBinding)
    return repaired
  }
  const recordSaveIntent = (input: SaveInput, targetBinding: FileBinding, expectedVersion: string, fileIdentity: string | null, key?: GlxKey): Promise<void> => {
    const target = filename(input.documentId)
    return serial(fileKey(target), async () => {
      const state = await verifiedHead(target, input.documentId)
      if (!state || state.disposition && state.disposition !== 'active' || state.revision < input.revision || state.kind !== input.model.kind) throw new Error('保存版本不属于当前文档恢复日志')
      const expected = input.saveIdentity?.expectedDocument
      if (expected && (expected.documentId !== input.documentId || expected.epoch !== state.epoch || expected.revision !== input.revision))
        throw new DocumentSaveFailure('not-published', Object.assign(new Error('保存内容不属于已确认的文档版本'), { code: 'save-version-changed' }))
      // A later Save As may proceed independently of an earlier uncertain
      // publication. Keep only that unresolved operation's small original proof,
      // rather than overwriting the only way its caller can query the outcome.
      const previous = await readIntent(input.documentId)
      if (previous?.saveIdentity && !acknowledgedSave(state, state.kind, previous))
        await preserveJournalInput(intentFilename(input.documentId), path.dirname(retainedIntentFilename(input.documentId, previous.saveIdentity)))
      const intent: SaveIntent = { schemaVersion: 1, documentId: input.documentId, epoch: state.epoch,
        revision: input.revision, kind: input.model.kind, sourceBinding: state.binding,
        targetBinding, expectedVersion, ...(input.saveIdentity ? { saveIdentity: input.saveIdentity } : {}), ...(fileIdentity ? { fileIdentity } : {}),
        ...(input.sourcePublication ? { sourcePublication: input.sourcePublication } : {}) }
      const destination = intentFilename(input.documentId), temporary = `${destination}.${randomUUID()}.tmp`
      await fs.mkdir(directory, { recursive: true })
      try {
        await writeFlushed(temporary, Buffer.from(protectGlxJson(input.documentId, 'intent:' + input.documentId, intent, key)))
        await fs.rename(temporary, destination)
        const current = getGlxKey(input.documentId)
        if (current && key && current !== key) pendingKeys.set(current, key)
        await syncDirectory(directory)
      } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
    })
  }
  const listBindings = async (): Promise<readonly JournalBindingMetadata[]> => {
    let names: string[]
    try { names = await fs.readdir(directory) } catch (error) { if (missing(error)) return []; throw error }
    const found: JournalBindingMetadata[] = []
    let archived = 0
    for (const name of names.filter(value => /^[a-f0-9]{64}\.journal$/.test(value)).sort()) {
      const target = path.join(directory, name)
      try {
      const entry = await serial(fileKey(target), async () => {
        let retired = false
        let metadata = await bindings.read(target, false, () => { retired = true })
        if (retired) { archived++; return null }
        if (needsBindingUpdate(metadata)) { await load(target); metadata = await bindings.read(target) }
        if (!metadata || metadata.disposition !== 'active') return null
        const intent = await readIntent(metadata.documentId)
        // A published Save As may not yet have acknowledged its new binding.
        if (pendingSave(metadata, metadata.kind, intent)) {
          const state = await load(target, metadata.documentId)
          if (state) await reconcileSave(target, state)
          metadata = await bindings.read(target)
        }
        return metadata
      })
      if (entry) found.push(entry)
      unavailable.delete(target)
      } catch (error) {
        if (error instanceof ArchivedJournal) { archived++; unavailable.delete(target); continue }
        // A locked draft is not a corrupt file. Do not prevent a user from
        // opening the project to unlock that draft, or repair/truncate it.
        if (error instanceof GlxLockedError) {
          const locked = await bindings.read(target, true)
          if (locked?.disposition === 'active') {
            // A stale pre-edit index cannot prove the newer locked journal was clean.
            const stale = locked.identity !== await journalIdentity(target)
            found.push({ ...locked, glx: true, locked: true, ...(stale ? { dirty: true } : {}) })
          } else if (!locked) {
            const identity = await journalIdentity(target)
            if (identity) {
              const documentId = 'locked-glx:' + path.basename(name, '.journal')
              lockedTargets.set(documentId, target)
              found.push({ documentId, epoch: documentId, sequence: 0, revision: 0, savedRevision: null,
                kind: 'text', disposition: 'active', binding: { kind: 'untitled', suggestedName: 'GLX.glx' },
                glx: true, locked: true, dirty: true, identity, offset: 0 })
            }
          }
          unavailable.delete(target)
          continue
        }
        const prior = await bindings.read(target, true)
        const message = `一份文档恢复记录无法读取，原文件保留：${prior?.binding.kind === 'file' ? prior.binding.path : name}`
        unavailable.set(target, { ...(prior ? { documentId: prior.documentId } : {}),
          ...(prior?.binding.kind === 'file' ? { path: prior.binding.path } : {}), message })
        if (prior) found.push({ ...prior, unavailable: true })
      }
    }
    archivedDrafts = archived
    for (const filename of unavailable.keys()) if (!names.includes(path.basename(filename))) unavailable.delete(filename)
    return found
  }
  const saveCaptured = (input: SaveInput & { writeContainer?: ContainerWriter }, prepared: boolean): ReturnType<DocumentPersistence['save']> => {
    const frozen = { ...input }
    if (frozen.binding.kind !== 'file') return Promise.reject(new Error('保存需要已选择的文件路径'))
    const binding = frozen.binding
    let observeSourcePublication: ((observation: PublishedSourceObservation) => void) | undefined
    try { observeSourcePublication = options.observeSourcePublication?.(frozen.documentId) }
    catch { /* An optional observer cannot prevent the captured save. */ }
    return serial(fileKey(binding.path), async () => {
      try {
        // Direct persistence consumers still get this same preparation owner,
        // but cannot re-import arbitrary files from a publication target.
        if (!prepared && !frozen.sourcePublication) {
          const prepared = await prepareDocumentSave(frozen.model, { kind: 'untitled', suggestedName: path.basename(binding.path) })
          frozen.model = prepared.model; frozen.sourcePublication = prepared.sourcePublication
        }
        if (frozen.sourcePublication) validateSourcePublication(frozen.sourcePublication)
        let stamp: string | undefined
        const saved = await saveFile(frozen, (target, expectedVersion, fileIdentity, key) => recordSaveIntent(frozen, target, expectedVersion, fileIdentity, key),
          value => { stamp = value })
        const observation = preparedSources.get(frozen.model)
        preparedSources.delete(frozen.model)
        if (observation) {
          try { observeSourcePublication?.({ ...observation, stamp, documentId: frozen.documentId, revision: frozen.revision, binding: saved, model: frozen.model }) }
          catch { /* Passive preparation reuse cannot change an already-published save. */ }
        }
        return saved
      } catch (error) { throw error instanceof DocumentSaveFailure ? error : new DocumentSaveFailure('not-published', error) }
    })
  }
  return {
    async prepareSave(input) {
      if (input.model.resources.glx) return { model: input.model }
      let directoryDependency = false
      let sources: HtmlResourceSource[] = []
      let csvImports: string[] | undefined
      const prepared = await prepareDocumentSave(input.model, input.sourceBinding, { currentSource: options.currentSource,
        format: sourceDocumentFormat(input.model, input.sourceBinding) ?? sourceDocumentFormat(input.model, input.targetBinding),
        onDependencyDirectory: () => { directoryDependency = true },
        onHtmlResourceSources: (value, imports) => { sources = value; csvImports = imports } })
      if (prepared.sourcePublication) preparedSources.set(prepared.model, { publication: prepared.sourcePublication, sources, csvImports, directoryDependency })
      return prepared
    },
    append(state) {
      checkState(state, state.documentId)
      // V3 is the immutable Session-owned representation. Legacy direct callers still get a detached capture.
      const frozen = state.schemaVersion === 3 ? state : deserialize(serialize(state)) as DurableDocumentState
      const target = filename(frozen.documentId)
      return serial(fileKey(target), () => appendWithinQueue(target, frozen))
    },
    preserveRecovery(state) {
      const target = filename(state.documentId)
      return serial(fileKey(target), async () => {
        const head = await verifiedHead(target, state.documentId)
        if (!head || head.sequence !== state.sequence || head.epoch !== state.epoch)
          throw new DocumentJournalError('journal-sequence-conflict', '原恢复记录已改变，未隔离或覆盖历史')
        const retained = path.join(directory, 'recovery-inputs', `${path.basename(target, '.journal')}-${randomUUID()}`)
        await preserveJournalInput(target, retained)
        try { await writeFlushed(path.join(retained, path.basename(intentFilename(state.documentId))), await fs.readFile(intentFilename(state.documentId))) }
        catch (error) { if (!missing(error)) throw error }
        await syncDirectory(retained)
        return retained
      })
    },
    appendTransition(transition, checkpoint) {
      // Both inputs are private immutable Session facts, not renderer/IPC payloads.
      return serial(fileKey(filename(transition.documentId)), () => appendTransitionWithinQueue(filename(transition.documentId), transition, checkpoint))
    },
    finalize(state, disposition) {
      checkState(state, state.documentId)
      const terminal: DurableDocumentState = { ...state, schemaVersion: state.schemaVersion === 3 ? 3 : 2, disposition, sequence: state.sequence + 1 }
      const frozen = state.schemaVersion === 3 ? terminal : deserialize(serialize(terminal)) as DurableDocumentState
      const target = filename(frozen.documentId)
      return serial(fileKey(target), () => appendWithinQueue(target, frozen))
    },
    recover(documentId, passphrase) {
      const locked = lockedTargets.get(documentId)
      const target = locked ?? filename(documentId)
      return serial(fileKey(target), async () => {
        if (locked && passphrase === undefined) throw new GlxLockedError()
        const state = await load(target, locked ? undefined : documentId, { passphrase })
        if (locked) lockedTargets.delete(documentId)
        return state && (!state.disposition || state.disposition === 'active') ? reconcileSave(target, state, passphrase) : null
      })
    },
    discard(documentId) {
      if (lockedTargets.has(documentId)) return Promise.reject(new GlxLockedError())
      const target = filename(documentId)
      return serial(fileKey(target), async () => {
        // Registry close has already finalized and released the DEK. Its
        // authenticated terminal head suffices to retire this exact journal.
        const head = heads.get(target)
        const terminal = head?.keyId && head.disposition !== 'active' && head.identity === await journalIdentity(target) ? head : undefined
        const state = terminal ? null : await load(target, documentId)
        // Discard applies to the authoring draft, not an uncertain disk write.
        // Do not require proof I/O to succeed just to close the document; an
        // unreadable intent remains available for the original query/diagnosis.
        let retainIntent = true
        try {
          const intent = await readIntent(documentId)
          retainIntent = Boolean(intent && (terminal ? !acknowledgedSave(terminal, terminal.kind, intent)
            : !state || !acknowledgedSave(state, state.model.kind, intent)))
        } catch { /* Keep the unclassified publication evidence. */ }
        if (state && (!state.disposition || state.disposition === 'active')) {
          await appendWithinQueue(target, { ...state, schemaVersion: state.schemaVersion === 3 ? 3 : 2, disposition: 'discarded', sequence: state.sequence + 1 })
        }
        await Promise.all([target, ...(!retainIntent ? [intentFilename(documentId)] : [])].map(name => fs.rm(name, { force: true })))
        await bindings.discard(target)
        heads.delete(target)
        pendingCheckpoints.delete(target)
        await syncDirectory(directory)
      })
    },
    preserveUnavailable(documentId) {
      const target = filename(documentId)
      return serial(fileKey(target), async () => {
        const retained = path.join(directory, 'unavailable', `${path.basename(target)}-${randomUUID()}`)
        await fs.mkdir(retained, { recursive: true })
        for (const source of [target, intentFilename(documentId), `${target}.binding.json`]) {
          try { await fs.rename(source, path.join(retained, path.basename(source))) }
          catch (error) { if (!missing(error)) throw error }
        }
        await bindings.discard(target); unavailable.delete(target); heads.delete(target); pendingCheckpoints.delete(target)
        await syncDirectory(directory)
      })
    },
    async lookupSave(documentId, identity) {
      return serial(fileKey(filename(documentId)), async () => {
        const intent = await readIntent(documentId, identity)
        if (!intent?.saveIdentity || !matchesSaveIdentity(intent.saveIdentity, identity) || !intent.fileIdentity) return null
        try {
          if (fileKey(await fs.realpath(path.dirname(intent.targetBinding.path))) !== fileKey(path.dirname(intent.targetBinding.path))) return null
          if (await publicationIdentity(intent.targetBinding.path) !== intent.fileIdentity) return null
          const version = await readDocumentFileVersion(intent.targetBinding.path, intent.kind, intent.sourcePublication?.references)
          if (version !== intent.expectedVersion) return null
          await assertPublishedResources(path.dirname(intent.targetBinding.path), intent.sourcePublication)
          const savedModel = await readSavedModel(intent.targetBinding.path, intent.kind, intent.sourcePublication, intentKeys.get(intent))
          if (await readDocumentFileVersion(intent.targetBinding.path, intent.kind, intent.sourcePublication?.references) !== version) return null
          await assertPublishedResources(path.dirname(intent.targetBinding.path), intent.sourcePublication)
          return { identity, documentId, epoch: intent.epoch, savedRevision: intent.revision,
            sourceBinding: intent.sourceBinding, binding: { ...intent.targetBinding, version }, savedModel,
            warnings: intent.sourcePublication?.diagnostics.map(diagnostic => diagnostic.message) ?? [] }
        } catch (error) { if (missing(error) || error instanceof DocumentJournalError && error.code === 'resource-conflict') return null; throw error }
      })
    },
    listBindings,
    get recoveryIssues() { return [...unavailable.values()].map(issue => issue.message) },
    get archivedDrafts() { return archivedDrafts },
    async assertAvailable(paths = [], documentIds = [], _readOnly = false) {
      await listBindings()
      const contains = (parent: string, child: string) => { const rel = path.relative(fileKey(parent), fileKey(child)); return !rel || rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) }
      // Unknown ownership is a diagnostic, not a reservation of every workspace path.
      // A supplied document ID can still identify its exact journal without trusting a
      // damaged payload or a missing binding index.
      for (const [target, issue] of unavailable) if (documentIds.some(id => filename(id) === target)
        || issue.documentId && documentIds.includes(issue.documentId)
        || issue.path && paths.some(filename => contains(issue.path!, filename) || contains(filename, issue.path!))) throw new Error(issue.message)
    },
    async list() { return (await listBindings()).filter(entry => !entry.unavailable).map(entry => entry.documentId) },
    inspect(documentId) {
      const target = filename(documentId)
      return serial(fileKey(target), () => scan(target, documentId, { repairTail: false }))
    },
    save(input) { return saveCaptured(deserialize(serialize(input)) as typeof input, false) },
    saveContainer(input) { return saveCaptured(input, true) },
    savePrepared(input) { return saveCaptured(input, true) },
  }
}
