import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs, type Stats } from 'node:fs'
import path from 'node:path'
import { GLX_CHUNK_SIZE as chunkSize, openGlx, stageGlxMedia, type GlxKey } from '../../../core/glx/container'
import type { MediaBlobRef } from '../../../shared/workbench/document'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { attachmentMediaType, attachmentSnapshotSchema, type AttachmentReader, type AttachmentSnapshot, type AttachmentRepresentation, type AttachmentExtractor, type AttachmentPageRange } from '../../../shared/workbench/attachments'
import { prepareImageResource } from '../admittedImageResource'
import { getImageDecoder, ImageDecoderUnavailableError } from '../imageDecoder'
import { MATERIAL_EXTRACTION_LIMITS } from '../../../shared/materialExtraction'
import { extractWorkbookMaterial } from './workbookMaterial'
import { officeAttachmentPreview } from '../../../shared/workbench/officeAttachmentPreview'

export class AttachmentError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) { super(message, options); this.name = 'AttachmentError' }
}
export interface AttachmentServiceOptions {
  directory: string
  extractor?: AttachmentExtractor
  /** Resolves an already granted read capability; the service never grants a path. */
  resolveAuthorizedPath?: (authorizationId: string) => Promise<{ path: string; kind?: 'file' | 'workspace' }>
}
export interface ReceiveAttachmentBytes {
  name: string
  bytes: Uint8Array
  declaredMediaType?: string
  source: Omit<AttachmentSnapshot['source'], 'readOnly'>
}
export interface PublicMaterialSnapshot {
  original: AttachmentSnapshot
  material: AttachmentSnapshot
  extractionError?: string
}
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const storageQueues = new Map<string, Promise<unknown>>()
const attachmentId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)
interface ReleaseIntent { version: 1; workspaceId: string; conversationId: string; attachmentIds: string[] }
export interface AttachmentLiveConversation { workspaceId: string; conversationId: string; attachmentIds: string[] }
function abort(signal?: AbortSignal) { signal?.throwIfAborted() }
type FileProgress = { signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void }

/** Only one block in flight. The consumer must finish reading before publishing. */
async function* fileChunks(file: fs.FileHandle, before: Stats, options: FileProgress) {
  abort(options.signal)
  options.onProgress?.(0, before.size)
  const changed = () => new AttachmentError('source-changed', '附件在读取期间已改变，请重新添加')
  for (let position = 0; position < before.size;) {
    const buffer = Buffer.allocUnsafe(Math.min(chunkSize, before.size - position))
    for (let offset = 0; offset < buffer.length;) {
      abort(options.signal)
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, position + offset)
      if (!bytesRead) throw changed()
      offset += bytesRead
    }
    position += buffer.length
    options.onProgress?.(position, before.size)
    abort(options.signal)
    yield buffer
  }
  const after = await file.stat()
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
    throw changed()
  abort(options.signal)
}

function imageMode(format: string, mode?: 'auto' | 'all') {
  return mode === 'auto' || format === 'pptx' && mode === 'all' ? { imageMode: mode } : {}
}
function imageType(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif'
}

/** Managed immutable snapshots. Removing a draft reference must not delete this store. */
export class AttachmentService implements AttachmentReader {
  private readonly directory: string
  private readonly extractionQueues = new Map<string, Promise<unknown>>()
  private readonly queueKey: string
  constructor(private readonly options: AttachmentServiceOptions) {
    this.directory = path.resolve(options.directory)
    this.queueKey = process.platform === 'win32' ? this.directory.toLowerCase() : this.directory
  }

  private serialStorage<T>(work: () => Promise<T>): Promise<T> {
    const result = (storageQueues.get(this.queueKey) ?? Promise.resolve()).catch(() => undefined).then(work)
    const tail = result.catch(() => undefined)
    storageQueues.set(this.queueKey, tail)
    void tail.finally(() => { if (storageQueues.get(this.queueKey) === tail) storageQueues.delete(this.queueKey) })
    return result
  }
  private releasePath(workspaceId: string, conversationId: string): string {
    return path.join(this.directory, 'releases', `${hash(Buffer.from(`${workspaceId}\u0000${conversationId}`))}.json`)
  }
  private async atomic(filename: string, bytes: Buffer): Promise<void> {
    const temporary = `${filename}.${randomUUID()}.tmp`
    const handle = await fs.open(temporary, 'wx', 0o600)
    try {
      try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      await fs.rename(temporary, filename)
    } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }

  /** A release intent is durable before the owning conversation is removed. An interrupted
   * deletion keeps its references because reconciliation checks the live owner again.
   */
  prepareConversationRelease(input: ReleaseIntent): Promise<void> {
    const intent = structuredClone(input)
    if (intent.version !== 1 || !intent.workspaceId || !intent.conversationId
      || !Array.isArray(intent.attachmentIds) || !intent.attachmentIds.every(attachmentId)) throw new AttachmentError('invalid-release-intent', '附件释放请求无效')
    if (!intent.attachmentIds.length) return Promise.resolve()
    intent.attachmentIds = [...new Set(intent.attachmentIds)]
    return this.serialStorage(async () => {
      await this.ensureDirectories()
      await this.atomic(this.releasePath(intent.workspaceId, intent.conversationId), Buffer.from(JSON.stringify(intent)))
    })
  }

  /** Only app-managed snapshots listed by a deleted owner may be removed. Blob retention is
   * determined from every surviving snapshot, including unattached intake and derived material.
   */
  collectConversationReleases(live: readonly AttachmentLiveConversation[]): Promise<void> {
    const conversations = structuredClone(live)
    return this.serialStorage(async () => {
      await this.ensureDirectories()
      const activeOwners = new Set(conversations.map(item => `${item.workspaceId}\u0000${item.conversationId}`))
      const retainedIds = new Set(conversations.flatMap(item => item.attachmentIds))
      const releaseDirectory = path.join(this.directory, 'releases')
      const releaseNames = (await fs.readdir(releaseDirectory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
      if (!releaseNames.length) return
      const intents: Array<{ filename: string; value: ReleaseIntent; ownerLive: boolean }> = []
      for (const name of releaseNames) {
        const filename = path.join(releaseDirectory, name)
        let value: ReleaseIntent
        try { value = JSON.parse((await this.readFile(filename)).toString('utf8')) as ReleaseIntent }
        catch { throw new AttachmentError('corrupt-release-intent', '附件释放记录无法读取，未删除资源') }
        if (value.version !== 1 || !value.workspaceId || !value.conversationId || !Array.isArray(value.attachmentIds)
          || !value.attachmentIds.every(attachmentId) || this.releasePath(value.workspaceId, value.conversationId) !== filename)
          throw new AttachmentError('corrupt-release-intent', '附件释放记录无效，未删除资源')
        intents.push({ filename, value, ownerLive: activeOwners.has(`${value.workspaceId}\u0000${value.conversationId}`) })
      }
      const candidates = new Set(intents.filter(item => !item.ownerLive).flatMap(item => item.value.attachmentIds))
      const progressDirectory = path.join(this.directory, 'extraction-progress')
      const progressFiles = await fs.readdir(progressDirectory).catch(() => [] as string[])
      for (const name of progressFiles.filter(value => /^[a-f0-9]{64}\.json$/.test(value))) {
        const progress = await fs.readFile(path.join(progressDirectory, name), 'utf8')
          .then(value => JSON.parse(value) as { source?: string; result?: string; batches?: string[] }).catch(() => null)
        if (progress && Array.isArray(progress.batches)
          && (progress.result ? candidates.has(progress.result) : !!progress.source && candidates.has(progress.source))) {
          for (const batchId of progress.batches) candidates.add(batchId)
        }
      }
      const snapshotsDirectory = path.join(this.directory, 'snapshots')
      const snapshots = [] as Awaited<ReturnType<AttachmentService['readSnapshot']>>[]
      for (const name of (await fs.readdir(snapshotsDirectory)).filter(value => /^[a-f0-9-]{36}\.json$/.test(value)))
        snapshots.push(await this.readSnapshot(name.slice(0, -5)))
      // A surviving source owner may reuse its cached derivatives in a later run.
      // Resolve that ownership closure inside the storage queue, independent of run timing.
      const ownedSources = new Set(retainedIds)
      for (const snapshot of snapshots) if (ownedSources.has(snapshot.id) && snapshot.derivedFrom) ownedSources.add(snapshot.derivedFrom)
      for (const snapshot of snapshots) if (snapshot.derivedFrom && ownedSources.has(snapshot.derivedFrom)) retainedIds.add(snapshot.id)
      // A surviving derived snapshot still needs its immutable original for later page extraction.
      for (const snapshot of snapshots) if (snapshot.derivedFrom && (!candidates.has(snapshot.id) || retainedIds.has(snapshot.id)))
        retainedIds.add(snapshot.derivedFrom)
      const retainedDigests = new Set<string>()
      const removed = new Set<string>()
      for (const snapshot of snapshots) {
        if (candidates.has(snapshot.id) && !retainedIds.has(snapshot.id)) {
          await fs.rm(path.join(snapshotsDirectory, `${snapshot.id}.json`), { force: true })
          removed.add(snapshot.id)
        } else {
          retainedDigests.add(snapshot.blobRef.digest)
          for (const representation of snapshot.representations) retainedDigests.add(representation.blobRef.digest)
        }
      }
      // Extraction progress belongs to the snapshots it references. Removing a derived snapshot retires its cache entry.
      if (removed.size) {
        const progressDirectory = path.join(this.directory, 'extraction-progress')
        for (const name of (await fs.readdir(progressDirectory).catch(() => [] as string[])).filter(value => /^[a-f0-9]{64}\.json$/.test(value))) {
          const filename = path.join(progressDirectory, name)
          const progress = await fs.readFile(filename, 'utf8').then(value => JSON.parse(value) as { result?: string; batches?: string[] }).catch(() => null)
          if (progress && (progress.result && removed.has(progress.result) || progress.batches?.some(id => removed.has(id)))) await fs.rm(filename, { force: true })
        }
      }
      for (const digest of (await fs.readdir(path.join(this.directory, 'blobs'))).filter(value => /^[a-f0-9]{64}$/.test(value)))
        if (!retainedDigests.has(digest)) await fs.rm(path.join(this.directory, 'blobs', digest), { force: true })
      for (const intent of intents) if (intent.ownerLive || intent.value.attachmentIds.every(id => !retainedIds.has(id)))
        await fs.rm(intent.filename, { force: true })
    })
  }

  /** Immutable original bytes for an already authorized material ID; this method grants no path authority. */
  async readOriginal(attachmentId: string): Promise<{ snapshot: AttachmentSnapshot; bytes: Uint8Array }> {
    const snapshot = await this.readSnapshot(attachmentId)
    const bytes = await this.readFile(path.join(this.directory, 'blobs', snapshot.blobRef.digest))
    if (bytes.length !== snapshot.byteLength || hash(bytes) !== snapshot.digest) throw new AttachmentError('corrupt-blob', '附件原件快照已损坏')
    return { snapshot, bytes: Uint8Array.from(bytes) }
  }

  /** Main-only. The session supplies the private encrypted staging directory and
   * owns the returned reader. Only ref belongs in the model or IPC. */
  async importMedia(input: { authorizationId: string }, options: FileProgress & { directory: string; key: GlxKey }) {
    abort(options.signal)
    if (!this.options.resolveAuthorizedPath) throw new AttachmentError('path-not-authorized', '没有已授权的文件读取入口')
    const authorized = await this.options.resolveAuthorizedPath(input.authorizationId)
    return AttachmentService.importSelectedMedia(authorized.path, options)
  }

  /** Main-only path from an OS picker or an existing attachment grant. */
  static async importSelectedMedia(selected: string, options: FileProgress & { directory: string; key: GlxKey }) {
    abort(options.signal)
    const mime = attachmentMediaType(fileResourceMime(selected))
    if (!mime) throw new AttachmentError('unsupported-representation', '附件不是受支持的媒体文件')
    const file = await fs.open(selected, 'r')
    try {
      const before = await file.stat()
      if (!before.isFile() || !before.size) throw new AttachmentError('not-a-file', '媒体必须是非空普通文件')
      const id = randomUUID(), storageRef = `media/${id}`, filename = path.join(options.directory, `${id}.glx`)
      // The container hashes the incoming stream while sealing each block. No
      // plaintext copy is installed in the ordinary conversation blob store.
      const stats = await stageGlxMedia(filename, options.key,
        { id: storageRef, size: before.size, stream: () => fileChunks(file, before, options) })
      try {
        abort(options.signal)
        const ref: MediaBlobRef = Object.freeze({ storageRef, mime, size: before.size, chunkSize, digest: stats.digests[storageRef] })
        const previous = await openGlx(filename, options.key)
        return { ref, previous, stream: () => previous.stream(storageRef), bytesWritten: stats.bytesWritten }
      } catch (error) {
        await fs.unlink(filename)
        throw error
      }
    } finally { await file.close() }
  }

  async receivePath(input: { authorizationId: string; name?: string }, options: FileProgress = {}): Promise<AttachmentSnapshot> {
    input = structuredClone(input)
    abort(options.signal)
    if (!this.options.resolveAuthorizedPath) throw new AttachmentError('path-not-authorized', '没有已授权的文件读取入口')
    const authorized = await this.options.resolveAuthorizedPath(input.authorizationId)
    return this.receiveAuthorizedFile({ ...authorized, authorizationId: input.authorizationId, name: input.name }, options)
  }

  /** Main-only entry; the caller already resolved the user's file/home grant. Not exposed to renderer paths. */
  async receiveAuthorizedFile(authorized: { path: string; kind?: 'file' | 'workspace'; authorizationId: string; name?: string },
    options: FileProgress = {}): Promise<AttachmentSnapshot> {
    abort(options.signal)
    const name = authorized.name ?? path.basename(authorized.path)
    const source = { kind: authorized.kind ?? 'file', authorizationId: authorized.authorizationId, pathHint: authorized.path }
    let bytes: Buffer
    const handle = await fs.open(authorized.path, 'r')
    try {
      const before = await handle.stat()
      if (!before.isFile()) throw new AttachmentError('not-a-file', '附件必须是普通文件')
      const chunks = fileChunks(handle, before, options)
      const mime = attachmentMediaType(fileResourceMime(name))
      if (before.size && mime) {
        // Maintain the existing image/PDF/ZIP signature precedence.
        const prefix = Buffer.alloc(12)
        await handle.read(prefix, 0, prefix.length, 0)
        if (!imageType(prefix) && prefix.toString('ascii', 0, 5) !== '%PDF-' && !prefix.subarray(0, 2).equals(Buffer.from('PK')))
          return await this.receiveMediaSnapshot(name, source, mime, chunks, options.signal)
      }
      bytes = Buffer.alloc(before.size)
      let offset = 0
      for await (const chunk of chunks) offset += chunk.copy(bytes, offset)
    } finally { await handle.close() }
    return this.receiveOwnedBytes({ name, source, bytes }, options)
  }

  /** Existing conversation media remain immutable attachments, using their
   * original storage contract. GLX imports use encrypted staging above. */
  private async receiveMediaSnapshot(name: string, source: ReceiveAttachmentBytes['source'], mediaType: string,
    chunks: AsyncIterable<Buffer>, signal?: AbortSignal) {
    await this.ensureDirectories()
    const temporary = path.join(this.directory, 'blobs', `${randomUUID()}.tmp`)
    const output = await fs.open(temporary, 'wx', 0o600)
    try {
      const hasher = createHash('sha256')
      let byteLength = 0
      try {
        for await (const chunk of chunks) {
          hasher.update(chunk)
          byteLength += chunk.length
          await output.writeFile(chunk)
        }
        await output.sync()
      } finally { await output.close() }
      const digest = hasher.digest('hex'), blobRef = { digest, byteLength }
      const snapshot = attachmentSnapshotSchema.parse({ schemaVersion: 1, id: randomUUID(), capturedAt: Date.now(), state: 'added',
        name, source: { ...source, readOnly: true }, mediaType, byteLength, digest, blobRef, gaps: [],
        representations: [{ id: 'original-file', kind: 'file', mediaType, blobRef,
          provenance: { originalDigest: digest, originalByteLength: byteLength, complete: true, downsampled: false, producer: 'original-v1' } }] })
      await this.serialStorage(async () => {
        abort(signal)
        const destination = path.join(this.directory, 'blobs', digest)
        try { await fs.link(temporary, destination) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          const stat = await fs.lstat(destination)
          if (!stat.isFile() || stat.size !== byteLength) throw new AttachmentError('corrupt-blob', '附件存储中已有不同内容')
          const existing = createHash('sha256')
          for await (const chunk of createReadStream(destination, { highWaterMark: chunkSize, signal })) existing.update(chunk)
          if (existing.digest('hex') !== digest) throw new AttachmentError('corrupt-blob', '附件存储中已有不同内容')
        }
        abort(signal)
        await this.install(path.join(this.directory, 'snapshots', `${snapshot.id}.json`), Buffer.from(JSON.stringify(snapshot)))
      })
      return snapshot
    } finally { await fs.unlink(temporary).catch(() => undefined) }
  }

  async receiveBytes(input: ReceiveAttachmentBytes, options: { signal?: AbortSignal } = {}): Promise<AttachmentSnapshot> {
    // Copy before the first await: changing a caller's buffer cannot change an admitted snapshot.
    return this.receiveOwnedBytes({ ...input, bytes: Buffer.from(input.bytes), source: structuredClone(input.source) }, options)
  }

  private async receiveOwnedBytes(input: Omit<ReceiveAttachmentBytes, 'bytes'> & { bytes: Buffer }, options: { signal?: AbortSignal }) {
    const { bytes, source, name, declaredMediaType: declared } = input
    abort(options.signal)
    const digest = hash(bytes), blobRef = { digest, byteLength: bytes.length }
    const provenance = { originalDigest: digest, originalByteLength: bytes.length, complete: true, downsampled: false }
    const representations: AttachmentRepresentation[] = [], gaps: AttachmentSnapshot['gaps'] = []
    const playable = attachmentMediaType(path.extname(name) && fileResourceMime(name)) ?? attachmentMediaType(declared)
    let mediaType = imageType(bytes)
    if (mediaType) {
      if (declared && declared !== mediaType && declared !== 'application/octet-stream') throw new AttachmentError('media-type-mismatch', '图片声明类型与真实字节不匹配')
      let admitted: Awaited<ReturnType<typeof prepareImageResource>>
      try { admitted = await prepareImageResource({ bytes, mimeType: mediaType, filename: name }, randomUUID, true) }
      catch (cause) {
        if (cause instanceof ImageDecoderUnavailableError) throw new AttachmentError(cause.code, cause.message, { cause })
        throw new AttachmentError('invalid-image', '附件图片无法完整解码', { cause })
      }
      representations.push({ id: 'original-image', kind: 'image', mediaType, blobRef, width: admitted.meta.width!, height: admitted.meta.height!,
        ...(admitted.alphaBounds && { alphaBounds: admitted.alphaBounds }), provenance: { ...provenance, producer: 'sharp-verified-v1' } })
    } else if (declared?.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(name)) {
      throw new AttachmentError('invalid-image', '附件没有有效的图片字节')
    } else if (bytes.toString('ascii', 0, 5) === '%PDF-' || bytes.subarray(0, 2).equals(Buffer.from('PK'))) {
      mediaType = bytes.toString('ascii', 0, 5) === '%PDF-' ? 'application/pdf' : 'application/zip'
      representations.push({ id: 'original-file', kind: 'file', mediaType, blobRef, provenance: { ...provenance, producer: 'original-v1' } })
      gaps.push({ code: 'extraction-unavailable', message: '原件已保存。可直接作为参考，也可先提取内容再选择发送方式。' })
    } else if (bytes.length && playable) {
      // Preserve the selected original. Decoding and playback belong to the
      // same media consumers as file import, never to document extraction.
      mediaType = playable
      representations.push({ id: 'original-file', kind: 'file', mediaType, blobRef, provenance: { ...provenance, producer: 'original-v1' } })
    } else {
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); if (text.includes('\0')) throw new Error('binary') }
      catch { throw new AttachmentError('unsupported-representation', '该附件没有可用的文本或图片表示') }
      mediaType = /\.(md|markdown)$/i.test(name) ? 'text/markdown' : 'text/plain'
      representations.push({ id: 'original-text', kind: 'text', mediaType, blobRef, characters: text.length, provenance: { ...provenance, producer: 'utf8-v1', range: { unit: 'characters', from: 0, to: text.length, total: text.length } } })
    }
    abort(options.signal)
    const snapshot = attachmentSnapshotSchema.parse({ schemaVersion: 1, id: randomUUID(), capturedAt: Date.now(), state: 'added', name, source: { ...source, readOnly: true }, mediaType, byteLength: bytes.length, digest, blobRef, representations, gaps })
    await this.serialStorage(async () => {
      await this.ensureDirectories()
      await this.install(path.join(this.directory, 'blobs', digest), bytes)
      abort(options.signal)
      await this.install(path.join(this.directory, 'snapshots', `${snapshot.id}.json`), Buffer.from(JSON.stringify(snapshot)))
    })
    return structuredClone(snapshot)
  }

  /** Public HTTP has already admitted these bytes. Preserve the original, then use the
   * same extractor as local attachments; a missing extractor never discards the file.
   */
  async receivePublicFile(input: { url: string; bytes: Uint8Array; contentType: string }, options: { signal?: AbortSignal } = {}): Promise<PublicMaterialSnapshot> {
    abort(options.signal)
    const bytes = Buffer.from(input.bytes), url = new URL(input.url)
    let filename: string
    try { filename = decodeURIComponent(url.pathname.split('/').at(-1) ?? '') } catch { filename = '' }
    const extension = filename.split('.').at(-1)?.toLowerCase()
    const format = bytes.toString('ascii', 0, 5) === '%PDF-' ? 'pdf'
      : input.contentType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ? 'docx'
      : input.contentType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ? 'pptx'
      : extension === 'pdf' || extension === 'docx' || extension === 'pptx' ? extension : undefined
    if (!format) throw new AttachmentError('unsupported-representation', '此公开文件没有受支持的 PDF/DOCX/PPTX 提取器')
    if (extension !== format) filename = `${filename || '公开材料'}.${format}`
    const original = await this.receiveBytes({ name: filename, bytes,
      source: { kind: 'file', pathHint: url.href } }, options)
    try {
      const material = await this.extract(original.id, { images: 'auto', signal: options.signal })
      abort(options.signal)
      return { original, material }
    } catch (error) {
      abort(options.signal)
      return { original, material: original, extractionError: error instanceof Error ? error.message : String(error) }
    }
  }

  async readSnapshot(id: string): Promise<AttachmentSnapshot> {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new AttachmentError('invalid-id', '附件标识无效')
    const bytes = await this.readFile(path.join(this.directory, 'snapshots', `${id}.json`))
    let snapshot: AttachmentSnapshot
    try { snapshot = attachmentSnapshotSchema.parse(JSON.parse(bytes.toString('utf8'))) }
    catch (cause) { throw new AttachmentError('corrupt-snapshot', '附件快照记录无法读取', { cause }) }
    if (snapshot.id !== id || snapshot.digest !== snapshot.blobRef.digest || snapshot.byteLength !== snapshot.blobRef.byteLength) throw new AttachmentError('corrupt-snapshot', '附件快照身份不一致')
    return snapshot
  }

  /** Keep the original attachment identity. A subsequent material.read uses
   * the same cached extraction, even if the file on disk has since changed. */
  async officePreview(source: AttachmentSnapshot, signal?: AbortSignal) {
    const derived = await this.extract(source.id, { images: 'auto', maxPages: MATERIAL_EXTRACTION_LIMITS.pages, signal })
    return officeAttachmentPreview(derived, this, signal)
  }

  /** Process bounded batches but keep the immutable source and completed batches for resume. */
  async extract(attachmentId: string, options: { pages?: AttachmentPageRange; images?: 'auto' | 'all'; maxPages?: number; fromPage?: number; signal?: AbortSignal; onProgress?(loaded: number, total: number): void } = {}): Promise<AttachmentSnapshot> {
    abort(options.signal)
    const original = await this.readSnapshot(attachmentId)
    const format = original.name.split('.').pop()?.toLowerCase()
    if (options.maxPages !== undefined && (!Number.isSafeInteger(options.maxPages) || options.maxPages < 1)
      || options.fromPage !== undefined && (!Number.isSafeInteger(options.fromPage) || options.fromPage < 1))
      throw new AttachmentError('invalid-extraction', '读取批次页范围无效')
    const requested = options.pages && structuredClone(options.pages)
    if (requested && (!Number.isSafeInteger(requested.from) || !Number.isSafeInteger(requested.to)
      || requested.from < 1 || requested.to < requested.from)) throw new AttachmentError('invalid-extraction', '页范围无效')
    const bounded = options.maxPages !== undefined || options.fromPage !== undefined
    // Previous PPTX batches contained only embedded pictures, even for explicit
    // image reads. Keep those snapshots intact for references already issued.
    const images = format === 'pptx' && options.images === 'all' ? 'pptx-render-v1' : options.images ?? 'all'
    const key = hash(Buffer.from(JSON.stringify(bounded
      ? ['batches-v2', original.id, original.digest, requested ?? null, images, options.maxPages ?? null, options.fromPage ?? 1]
      : ['batches-v1', original.id, original.digest, requested ?? null, images])))
    // Serialize identical extractions per key so concurrent cancellations cannot
    // overwrite each other's persisted batch list, while letting queued waiters
    // abort immediately without releasing the predecessor's lock early.
    const previous = this.extractionQueues.get(key)
    const waitTurn = () => {
      if (!previous) return Promise.resolve()
      const signal = options.signal
      if (!signal) return previous.catch(() => undefined)
      return new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new AttachmentError('aborted', '附件提取已取消'))
        if (signal.aborted) { onAbort(); return }
        signal.addEventListener('abort', onAbort, { once: true })
        previous.then(
          () => { signal.removeEventListener('abort', onAbort); resolve() },
          () => { signal.removeEventListener('abort', onAbort); resolve() },
        )
      })
    }
    const result = waitTurn().then(() => {
      abort(options.signal)
      return this.extractWithKey(attachmentId, original, format, key, requested, options)
    })
    let lock!: Promise<void>
    lock = (async () => {
      try {
        await previous?.catch(() => undefined)
        try { await result } catch { /* Caller receives the rejection. */ }
      } finally {
        if (this.extractionQueues.get(key) === lock) this.extractionQueues.delete(key)
      }
    })()
    this.extractionQueues.set(key, lock)
    return result
  }

  private async extractWithKey(
    attachmentId: string,
    original: AttachmentSnapshot,
    format: string | undefined,
    key: string,
    requested: AttachmentPageRange | undefined,
    options: { pages?: AttachmentPageRange; images?: 'auto' | 'all'; maxPages?: number; fromPage?: number; signal?: AbortSignal; onProgress?(loaded: number, total: number): void },
  ): Promise<AttachmentSnapshot> {
    const filename = path.join(this.directory, 'extraction-progress', `${key}.json`)
    type Progress = { source: string; digest: string; batches: string[]; result?: string }
    let progress: Progress = { source: original.id, digest: original.digest, batches: [] }
    try { progress = JSON.parse(await fs.readFile(filename, 'utf8')) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (progress.source !== original.id || progress.digest !== original.digest || !Array.isArray(progress.batches))
      throw new AttachmentError('invalid-extraction', '提取进度与原件版本不一致')
    if (progress.result) {
      const completed = await this.readSnapshot(progress.result)
      if (completed.derivedFrom !== original.id || completed.digest !== original.digest) throw new AttachmentError('invalid-extraction', '提取进度来源损坏')
      options.onProgress?.(completed.coverage?.selectedPages ? completed.coverage.selectedPages.to - completed.coverage.selectedPages.from + 1 : completed.coverage?.totalPages ?? 0, completed.coverage?.totalPages ?? 0)
      return completed
    }
    const persist = async () => this.serialStorage(async () => {
      await fs.mkdir(path.dirname(filename), { recursive: true })
      await this.atomic(filename, Buffer.from(JSON.stringify(progress)))
    })
    if (format !== 'pdf' && format !== 'pptx') {
      const extracted = await this.extractBatch(attachmentId, options)
      progress.result = extracted.id; await persist()
      return extracted
    }
    const batches: AttachmentSnapshot[] = []
    const from = requested?.from ?? options.fromPage ?? 1
    let next = from, total: number | undefined
    for (const id of progress.batches) {
      const batch = await this.readSnapshot(id), coverage = batch.coverage
      if (batch.derivedFrom !== original.id || batch.digest !== original.digest || !coverage?.selectedPages
        || coverage.selectedPages.from !== next || total !== undefined && coverage.totalPages !== total)
        throw new AttachmentError('invalid-extraction', '已保存提取批次不连续或来源改变')
      total = coverage.totalPages; next = coverage.selectedPages.to + 1; batches.push(batch)
    }
    const last = () => Math.min(requested?.to ?? total ?? Infinity, total ?? Infinity,
      options.maxPages === undefined ? Infinity : from + options.maxPages - 1)
    const report = () => options.onProgress?.(next - from, Number.isFinite(last()) ? last() - from + 1 : 0)
    if (batches.length) report()
    while (total === undefined || next <= last()) {
      abort(options.signal)
      const batch = await this.extractBatch(attachmentId, { ...options,
        ...(requested ? { pages: { from: next, to: requested.to } } : { pages: undefined }),
        fromPage: next, maxPages: Math.min(MATERIAL_EXTRACTION_LIMITS.pages,
          options.maxPages === undefined ? MATERIAL_EXTRACTION_LIMITS.pages : from + options.maxPages - next) })
      const coverage = batch.coverage!
      if (!coverage.selectedPages || coverage.selectedPages.from !== next || !coverage.totalPages
        || total !== undefined && total !== coverage.totalPages) throw new AttachmentError('invalid-extraction', '提取批次页码不连续')
      total = coverage.totalPages; next = coverage.selectedPages.to + 1
      batches.push(batch); progress.batches.push(batch.id); await persist(); report()
    }
    abort(options.signal)
    if (batches.length === 1) { progress.result = batches[0]!.id; await persist(); return batches[0]! }
    const representations: AttachmentRepresentation[] = [], gaps: AttachmentSnapshot['gaps'] = []
    for (const [index, batch] of batches.entries()) {
      const id = (value: string) => `batch-${index + 1}-${value}`
      representations.push(...batch.representations.map(item => ({ ...item, id: id(item.id) })))
      gaps.push(...batch.gaps.map(gap => ({ ...gap, ...(gap.resolutionRepresentationId ? { resolutionRepresentationId: id(gap.resolutionRepresentationId) } : {}) })))
    }
    const selectedPages = { from, to: next - 1 }
    const combined = attachmentSnapshotSchema.parse({ ...original, id: randomUUID(), derivedFrom: original.id,
      capturedAt: Date.now(), representations, gaps,
      coverage: { format, ...imageMode(format, options.images), totalPages: total, selectedPages, complete: !gaps.length && selectedPages.from === 1 && selectedPages.to === total } })
    await this.serialStorage(async () => { await this.ensureDirectories(); await this.install(path.join(this.directory, 'snapshots', `${combined.id}.json`), Buffer.from(JSON.stringify(combined))) })
    progress.result = combined.id; await persist()
    return structuredClone(combined)
  }

  private async extractBatch(attachmentId: string, options: { pages?: AttachmentPageRange; images?: 'auto' | 'all'; maxPages?: number; fromPage?: number; signal?: AbortSignal } = {}): Promise<AttachmentSnapshot> {
    const pages = options.pages && structuredClone(options.pages)
    abort(options.signal)
    const original = await this.readSnapshot(attachmentId)
    const workbook = /\.xlsx$/i.test(original.name)
    if (workbook && pages) throw new AttachmentError('invalid-extraction', '工作簿按可见工作表提取，不支持页码。')
    if (!workbook && !this.options.extractor) throw new AttachmentError('extraction-unavailable', '附件提取工作进程尚未配置')
    const bytes = await this.readFile(path.join(this.directory, 'blobs', original.digest))
    if (bytes.length !== original.byteLength || hash(bytes) !== original.digest) throw new AttachmentError('corrupt-blob', '附件原件快照已损坏')
    const extracted = workbook
      ? await extractWorkbookMaterial(original.id, original.name, Uint8Array.from(bytes), options.signal)
      : await this.options.extractor!.extract({ bytes: Uint8Array.from(bytes), filename: original.name, images: options.images, maxPages: options.maxPages, fromPage: options.fromPage, ...(pages ? { pages } : {}) }, { signal: options.signal })
    abort(options.signal)
    const { material, totalPages, selectedPages } = extracted
    if (!['pdf', 'docx', 'pptx', 'xlsx'].includes(material.format) || material.format !== original.name.split('.').pop()?.toLowerCase() ||
        material.version !== 1 || !Array.isArray(material.fragments) || !Array.isArray(material.assets) || !Array.isArray(material.gaps)) throw new AttachmentError('invalid-extraction', '附件提取返回结构无效')
    if ((material.format === 'pdf' || material.format === 'pptx') && (!Number.isSafeInteger(totalPages) || totalPages! < 1 || !selectedPages ||
        !Number.isSafeInteger(selectedPages.from) || !Number.isSafeInteger(selectedPages.to) || selectedPages.from < 1 || selectedPages.to < selectedPages.from || selectedPages.to > totalPages! ||
        selectedPages.from !== (pages?.from ?? options.fromPage ?? 1) || selectedPages.to !== Math.min(pages?.to ?? totalPages!, (pages?.from ?? options.fromPage ?? 1) + (options.maxPages ?? totalPages!) - 1))) throw new AttachmentError('invalid-extraction', '附件提取页范围不一致')
    if (material.format === 'docx' && (pages || totalPages !== undefined || selectedPages)) throw new AttachmentError('invalid-extraction', 'Word XML 不提供可靠页范围')
    const representations: AttachmentRepresentation[] = [], gaps: AttachmentSnapshot['gaps'] = []
    const assets = new Map(material.assets.map(asset => [asset.id, asset]))
    if (assets.size !== material.assets.length) throw new AttachmentError('invalid-extraction', '提取素材标识重复')
    for (const asset of material.assets) {
      if (!(asset.bytes instanceof Uint8Array)) throw new AttachmentError('invalid-extraction', '提取素材不是有效字节')
    }
    const blobs = new Map<string, Buffer>(), assetRepresentations = new Map<string, string>()
    for (const fragment of material.fragments) {
      abort(options.signal)
      if (!fragment.locator || typeof fragment.locator.part !== 'string' || (selectedPages && (!fragment.locator.page || fragment.locator.page < selectedPages.from || fragment.locator.page > selectedPages.to))) throw new AttachmentError('invalid-extraction', '提取片段缺少实际来源')
      const provenance = {
        originalDigest: original.digest, originalByteLength: original.byteLength,
        producer: material.format === 'pdf' ? 'pdfjs-v1' as const : 'office-xml-v1' as const,
        complete: !material.gaps.some(gap => gap.locator.part === fragment.locator.part && gap.locator.page === fragment.locator.page),
        downsampled: false, locator: fragment.locator,
        ...(fragment.locator.page && totalPages ? { range: { unit: 'pages' as const, from: fragment.locator.page, to: fragment.locator.page, total: totalPages } } : {}),
      }
      const id = `extracted-${representations.length + 1}`
      if (fragment.kind === 'image') {
        const asset = fragment.assetId && assets.get(fragment.assetId)
        if (!asset) throw new AttachmentError('invalid-extraction', '提取图片没有关联字节')
        const assetBytes = Buffer.from(asset.bytes), mediaType = imageType(assetBytes)
        if (!mediaType || mediaType !== asset.mime) { gaps.push({ code: 'unsupported-image', message: `图片 ${asset.id} 尚无可发送的已验证像素表示（${asset.mime}）`, locator: fragment.locator }); continue }
        let admitted: Awaited<ReturnType<typeof prepareImageResource>>
        try { admitted = await prepareImageResource({ bytes: assetBytes, mimeType: mediaType, filename: asset.id }, randomUUID) }
        catch (cause) {
          if (cause instanceof ImageDecoderUnavailableError) throw new AttachmentError(cause.code, cause.message, { cause })
          gaps.push({ code: 'unsupported-image', message: `图片 ${asset.id} 无法完整解码；已保留原件与其他可读片段`, locator: fragment.locator }); continue
        }
        const pageImage = extracted.pageImages.find(image => image.assetId === asset.id)
        if (material.format === 'pdf' && !pageImage || pageImage && (pageImage.width !== admitted.meta.width || pageImage.height !== admitted.meta.height))
          throw new AttachmentError('invalid-extraction', material.format.toUpperCase() + ' 页图尺寸与实际像素不一致')
        const blobRef = { digest: hash(assetBytes), byteLength: assetBytes.length }
        representations.push({ id, kind: 'image', mediaType, blobRef, width: admitted.meta.width!, height: admitted.meta.height!, provenance: { ...provenance,
          producer: pageImage && material.format === 'pptx' ? 'pptx-render-v1' : provenance.producer, downsampled: pageImage?.downsampled ?? false } })
        blobs.set(blobRef.digest, assetBytes); assetRepresentations.set(asset.id, id)
      } else {
        if (!['text', 'table', 'formula'].includes(fragment.kind) || typeof fragment.text !== 'string') throw new AttachmentError('invalid-extraction', '提取文本片段无效')
        const textBytes = Buffer.from(fragment.text), blobRef = { digest: hash(textBytes), byteLength: textBytes.length }
        representations.push({ id, kind: 'text', mediaType: 'text/plain', characters: fragment.text.length, blobRef, provenance })
        blobs.set(blobRef.digest, textBytes)
      }
    }
    for (const gap of material.gaps) {
      const resolutionRepresentationId = gap.resolution && assetRepresentations.get(gap.resolution.assetId)
      gaps.push({ code: gap.resolution?.kind === 'read-page-image' ? 'scanned-page' : 'extraction-gap', message: gap.reason, locator: gap.locator, ...(resolutionRepresentationId ? { resolutionRepresentationId } : {}) })
    }
    const snapshot = attachmentSnapshotSchema.parse({ ...original, id: randomUUID(), derivedFrom: original.id, capturedAt: Date.now(), representations, gaps,
      coverage: { format: material.format, ...imageMode(material.format, options.images), complete: !gaps.length && (!selectedPages || selectedPages.from === 1 && selectedPages.to === totalPages), ...(totalPages ? { totalPages, selectedPages } : {}) },
    })
    await this.serialStorage(async () => {
      await this.ensureDirectories()
      for (const [digest, data] of blobs) { abort(options.signal); await this.install(path.join(this.directory, 'blobs', digest), data) }
      abort(options.signal)
      await this.install(path.join(this.directory, 'snapshots', `${snapshot.id}.json`), Buffer.from(JSON.stringify(snapshot)))
    })
    return structuredClone(snapshot)
  }

  async readRepresentation(attachmentId: string, representationId: string, preparedSnapshot?: AttachmentSnapshot) {
    const snapshot = preparedSnapshot ?? await this.readSnapshot(attachmentId)
    if (snapshot.id !== attachmentId) throw new AttachmentError('corrupt-snapshot', '附件快照与请求的来源标识不一致')
    const representation = snapshot.representations.find(item => item.id === representationId)
    if (!representation) throw new AttachmentError('representation-unavailable', snapshot.gaps[0]?.message ?? '附件表示不存在')
    if (representation.provenance.originalDigest !== snapshot.digest || representation.provenance.originalByteLength !== snapshot.byteLength) throw new AttachmentError('corrupt-snapshot', '附件来源不一致')
    const bytes = await this.readFile(path.join(this.directory, 'blobs', representation.blobRef.digest))
    if (bytes.length !== representation.blobRef.byteLength || hash(bytes) !== representation.blobRef.digest) throw new AttachmentError('corrupt-blob', '附件快照内容已损坏')
    return { snapshot, representation, bytes: Uint8Array.from(bytes) }
  }

  /** UI-only derivative. Model references and the immutable original remain unchanged. */
  async readThumbnail(attachmentId: string, representationId: string): Promise<{ bytes: Uint8Array; mediaType: string }> {
    const { representation, bytes } = await this.readRepresentation(attachmentId, representationId)
    if (representation.kind !== 'image') throw new AttachmentError('representation-unavailable', '此附件表示没有图像缩略图')
    const image = await getImageDecoder()(bytes, { page: 0, pages: 1, failOn: 'warning', limitInputPixels: false })
      .rotate().resize({ width: 128, height: 128, fit: 'inside', withoutEnlargement: true }).png().toBuffer()
    return { bytes: Uint8Array.from(image), mediaType: 'image/png' }
  }

  private async ensureDirectories() {
    for (const directory of [this.directory, path.join(this.directory, 'blobs'), path.join(this.directory, 'snapshots'), path.join(this.directory, 'releases')]) {
      await fs.mkdir(directory, { recursive: true })
      const stat = await fs.lstat(directory)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new AttachmentError('unsafe-store', '附件存储目录无效')
    }
  }
  private async readFile(filename: string) {
    const stat = await fs.lstat(filename)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new AttachmentError('unsafe-store', '附件存储文件无效')
    return fs.readFile(filename)
  }
  private async install(filename: string, bytes: Buffer) {
    const temporary = `${filename}.${randomUUID()}.tmp`
    const handle = await fs.open(temporary, 'wx')
    try {
      try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      try { await fs.link(temporary, filename) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (!(await this.readFile(filename)).equals(bytes)) throw new AttachmentError('corrupt-blob', '附件存储中已有不同内容')
      }
    } finally { await fs.unlink(temporary).catch(() => undefined) }
  }
}
