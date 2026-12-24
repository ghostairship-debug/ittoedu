import { createHash } from 'node:crypto'
import { open, rename, unlink, type FileHandle } from 'node:fs/promises'
import type { MediaBlobRef } from '../../shared/workbench/document'
import { assertSafeArchivePath } from '../drivers/codecs/archivePath'
import { GLX_SEAL_OVERHEAD, GlxError, GlxKey, sealGlx, unlockGlxKey, unsealGlx, type GlxHeader } from './crypto'

export * from './crypto'

// [magic:u8[8], headerLength:u32be, header JSON] [sealed chunks ...]
// [sealed index JSON] [indexLength:u32be]. No padding or unauthenticated gaps.
// The index authenticates both bookends and the exact ciphertext at each address.
const MAGIC = Buffer.from('GLX2GCM\n')
const MAX_HEADER = 4096, MAX_INDEX = 64 * 1024 * 1024
export const GLX_CHUNK_SIZE = 65536
// A single disk transfer may carry several intact container chunks.
const CHUNKS_PER_READ = 16
const MAX_BATCH_BYTES = (GLX_CHUNK_SIZE + GLX_SEAL_OVERHEAD) * CHUNKS_PER_READ
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const validDigest = (value: string) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

interface GlxChunk {
  readonly offset: number
  readonly length: number
  readonly digest: string
  readonly cipherDigest: string
}
export interface GlxEntry {
  readonly id: string
  readonly size: number
  readonly digest: string
  readonly chunks: readonly GlxChunk[]
}
export interface GlxMetadata { revision: number; media: Record<string, MediaBlobRef> }
interface GlxIndex { entries: GlxEntry[]; meta?: GlxMetadata }
export type GlxInput = { id: string; previous?: GlxContainer } & (
  { data: Uint8Array } | { size: number; digest?: string; stream?: () => AsyncIterable<Uint8Array> }
)
export interface GlxWriteStats {
  bytesWritten: number
  version: string
  reusedChunks: number
  encryptedChunks: number
  reusedByEntry: Record<string, number>
  digests: Record<string, string>
}

export function glxChunkAAD(fileId: string, id: string, index: number, count: number): string {
  return JSON.stringify(['GLX', 2, 'chunk', fileId, id, index, count])
}
function indexAAD(prefix: Buffer, length: number): string {
  return JSON.stringify(['GLX', 2, 'index', prefix.toString('base64'), length])
}
function check(condition: unknown): asserts condition {
  if (!condition) throw new GlxError('invalid-container', 'GLX 容器损坏或不完整')
}
function parse<T>(data: Buffer): T {
  try { return JSON.parse(data.toString('utf8')) }
  catch { throw new GlxError('invalid-container', 'GLX 文件头或索引无法解码') }
}
function claim(ids: Set<string>, id: string): void {
  try {
    assertSafeArchivePath(id, 'project')
    const folded = id.toLowerCase()
    if (ids.has(folded) || /(^|\/)source-guoling\./.test(folded)) throw new Error()
    ids.add(folded)
  } catch { throw new GlxError('invalid-entry', 'GLX 工程条目名称无效、重复或包含软件运行时') }
}
function checkMeta(meta?: GlxMetadata): void {
  if (meta !== undefined) check(meta && Number.isSafeInteger(meta.revision) && meta.revision >= 0
    && meta.media && typeof meta.media === 'object' && !Array.isArray(meta.media))
}

async function readAt(file: FileHandle, offset: number, length: number, into?: Buffer): Promise<Buffer> {
  const bytes = into ? into.subarray(0, length) : Buffer.allocUnsafe(length)
  let done = 0
  while (done < length) {
    const { bytesRead } = await file.read(bytes, done, length - done, offset + done)
    check(bytesRead)
    done += bytesRead
  }
  return bytes
}
export async function isGlxV2(path: string): Promise<boolean> {
  const file = await open(path, 'r').catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!file) return false
  try { return (await file.stat()).size >= MAGIC.length && (await readAt(file, 0, MAGIC.length)).equals(MAGIC) }
  finally { await file.close() }
}
/** Borrow the candidate's open handle when available. Positional reads do
 * not advance the writer's cursor. Its owner remains responsible for close. */
export async function glxFileVersion(path: string, held?: FileHandle): Promise<string | null> {
  const file = held ?? await open(path, 'r').catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!file) return null
  try {
    const hash = createHash('sha256')
    let position = 0, block = Buffer.allocUnsafe(GLX_CHUNK_SIZE)
    for (;;) {
      const { bytesRead } = await file.read(block, 0, block.length, position)
      if (!bytesRead) return hash.digest('hex')
      hash.update(block.subarray(0, bytesRead))
      position += bytesRead
      if (block.length === GLX_CHUNK_SIZE && bytesRead === block.length)
        block = Buffer.allocUnsafe(GLX_CHUNK_SIZE * CHUNKS_PER_READ)
    }
  } finally { if (!held) await file.close() }
}

interface Source {
  size: number
  read(offset: number, length: number, into?: Buffer): Promise<Buffer>
  close(): Promise<void>
  reopen?(): Promise<void>
}

/** Read adjacent blocks together for sequential access. Each block keeps its
 * on-disk identity and is verified again on reuse, even after a valid open. */
async function ciphertext(source: Source, chunks: readonly GlxChunk[], start: number, count: number, into?: Buffer): Promise<Buffer> {
  const first = chunks[start], last = chunks[start + count - 1]
  const length = last.offset + last.length - first.offset
  const bytes = await source.read(first.offset, length, into)
  for (let i = start; i < start + count; i++) {
    const chunk = chunks[i], from = chunk.offset - first.offset
    if (digest(bytes.subarray(from, from + chunk.length)) !== chunk.cipherDigest)
      throw new GlxError('authentication-failed', 'GLX 加密分块完整性验证失败')
  }
  return bytes
}

export class GlxContainer {
  private closed = false
  private readonly reading = new Set<Promise<Buffer>>()
  private paused?: Promise<GlxContainer | undefined>
  private wake?: (next?: GlxContainer) => void
  constructor(readonly path: string, private readonly source: Source, readonly key: GlxKey,
    readonly version: string, readonly entries: ReadonlyMap<string, GlxEntry>, readonly meta?: GlxMetadata) {}
  get header(): GlxHeader { return this.key.header }
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.wake?.()
    await this.source.close()
  }
  /** Windows can deny replacement while a reader holds the destination open.
   * Drain current reads and gate new Range requests for the publication only.
   * On success hand waiting requests to the new reader if their blob survived.
   * On failure reopen the old path, still verifying each old ciphertext hash. */
  async pauseReads(): Promise<(next?: GlxContainer) => Promise<void>> {
    if (this.closed || this.paused) throw new GlxError('closed', 'GLX 读取器不可用')
    this.paused = new Promise(resolve => { this.wake = resolve })
    const release = (next?: GlxContainer) => {
      this.wake?.(next)
      this.paused = undefined
      this.wake = undefined
    }
    try {
      await Promise.allSettled(this.reading)
      await this.source.close()
    } catch (error) { release(); throw error }
    return async next => {
      if (this.closed || !this.paused) return
      try {
        if (!next) await this.source.reopen?.()
      } finally { release(next) }
    }
  }
  private entry(id: string): GlxEntry {
    if (this.closed) throw new GlxError('closed', 'GLX 会话已关闭')
    const entry = this.entries.get(id)
    if (!entry) throw new GlxError('missing-entry', 'GLX 条目不存在')
    return entry
  }
  async readCipherChunk(id: string, index: number, into?: Buffer, count = 1): Promise<Buffer> {
    const chunks = this.entry(id).chunks
    if (!Number.isSafeInteger(index) || index < 0 || !Number.isInteger(count) || count < 1 ||
      count > CHUNKS_PER_READ || index + count > chunks.length) throw new GlxError('invalid-entry', 'GLX 分块编号越界')
    if (this.paused) throw new GlxError('closed', 'GLX 文件正在发布')
    const read = ciphertext(this.source, chunks, index, count, into)
    this.reading.add(read)
    try { return await read } finally { this.reading.delete(read) }
  }
  async readChunk(id: string, index: number): Promise<Buffer> {
    const entry = this.entry(id)
    if (this.paused) {
      const next = await this.paused
      if (next) {
        const replacement = next.entries.get(id)
        if (replacement?.digest !== entry.digest || replacement.size !== entry.size)
          throw new GlxError('missing-entry', '原 GLX 条目已更换')
        return next.readChunk(id, index)
      }
    }
    const bytes = await this.readCipherChunk(id, index)
    return unsealGlx(this.key.dek, glxChunkAAD(this.header.fileId, id, index, entry.chunks.length), bytes)
  }
  async *stream(id: string): AsyncGenerator<Buffer> {
    const entry = this.entry(id)
    for (let i = 0; i < entry.chunks.length; i++) yield await this.readChunk(id, i)
  }
  /** For project text and small originals. Media consumers use readChunk or stream. */
  async readEntry(id: string): Promise<Buffer> {
    const bytes = Buffer.allocUnsafe(this.entry(id).size)
    let offset = 0
    for await (const chunk of this.stream(id)) offset += chunk.copy(bytes, offset)
    check(offset === bytes.length)
    return bytes
  }
}

async function decode(path: string, source: Source, credential?: string | GlxKey,
  projectFiles?: Map<string, Buffer>): Promise<GlxContainer> {
  const fixed = await source.read(0, 12)
  const headerSize = fixed.readUInt32BE(8)
  check(fixed.subarray(0, 8).equals(MAGIC) && headerSize <= MAX_HEADER && source.size >= 16 + headerSize)
  const rawHeader = await source.read(12, headerSize), prefix = Buffer.concat([fixed, rawHeader])
  const header = parse<GlxHeader>(rawHeader)
  const key = credential instanceof GlxKey ? credential : await unlockGlxKey(header, credential)
  if (credential instanceof GlxKey && !rawHeader.equals(Buffer.from(JSON.stringify(key.header))))
    throw new GlxError('invalid-slot', 'GLX 文件与已解锁的密钥槽不匹配')
  const trailer = await source.read(source.size - 4, 4), length = trailer.readUInt32BE(0)
  const end = source.size - 4 - length
  check(length <= MAX_INDEX && end >= prefix.length)
  const sealed = await source.read(end, length)
  const index = parse<GlxIndex>(unsealGlx(key.dek, indexAAD(prefix, length), sealed))
  check(Array.isArray(index?.entries))
  checkMeta(index.meta)
  // A document open needs every project file immediately. Decrypt those from
  // the same verified batches used for the file version, without retaining
  // streamed media or making validation-only opens (e.g. save) pay this cost.
  const media = projectFiles && new Set(Object.values(index.meta?.media ?? {}).map(ref => ref?.storageRef))
  const entries = new Map<string, GlxEntry>(), ids = new Set<string>()
  const hash = createHash('sha256').update(prefix)
  const scratch = Buffer.allocUnsafe(Math.min(end - prefix.length, MAX_BATCH_BYTES))
  let cursor = prefix.length
  for (const entry of index.entries) {
    check(entry && Number.isSafeInteger(entry.size) && entry.size >= 0 && validDigest(entry.digest)
      && Array.isArray(entry.chunks) && entry.chunks.length === Math.ceil(entry.size / GLX_CHUNK_SIZE))
    claim(ids, entry.id)
    for (const [i, chunk] of entry.chunks.entries()) {
      const expected = Math.min(GLX_CHUNK_SIZE, entry.size - i * GLX_CHUNK_SIZE) + GLX_SEAL_OVERHEAD
      check(chunk && chunk.offset === cursor && chunk.length === expected && cursor + expected <= end && validDigest(chunk.digest))
      cursor += expected
      Object.freeze(chunk)
    }
    const file = media && !media.has(entry.id) ? Buffer.allocUnsafe(entry.size) : undefined
    let written = 0
    for (let i = 0; i < entry.chunks.length; i += CHUNKS_PER_READ) {
      const count = Math.min(CHUNKS_PER_READ, entry.chunks.length - i)
      const bytes = await ciphertext(source, entry.chunks, i, count, scratch)
      hash.update(bytes)
      if (file) for (let j = i; j < i + count; j++) {
        const chunk = entry.chunks[j], start = chunk.offset - entry.chunks[i].offset
        const aad = glxChunkAAD(header.fileId, entry.id, j, entry.chunks.length)
        written += unsealGlx(key.dek, aad, bytes.subarray(start, start + chunk.length)).copy(file, written)
      }
    }
    if (file) {
      check(written === entry.size)
      projectFiles!.set(entry.id, file)
    }
    Object.freeze(entry.chunks)
    entries.set(entry.id, Object.freeze(entry))
  }
  check(cursor === end)
  return new GlxContainer(path, source, key, hash.update(sealed).update(trailer).digest('hex'), entries, index.meta)
}

export async function openGlx(path: string, credential?: string | GlxKey, projectFiles?: Map<string, Buffer>): Promise<GlxContainer> {
  let file = await open(path, 'r')
  try {
    return await decode(path, {
      size: (await file.stat()).size, read: (offset, length, into) => readAt(file, offset, length, into),
      close: () => file.close(), async reopen() { file = await open(path, 'r') },
    }, credential, projectFiles)
  } catch (error) { await file.close(); throw error }
}
/** Small-document DocumentDriver compatibility. The host uses openGlx on disk. */
export async function openGlxBytes(bytes: Uint8Array, credential?: string | GlxKey, projectFiles?: Map<string, Buffer>): Promise<GlxContainer> {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return decode('', {
    size: bytes.byteLength, async close() {},
    async read(offset, length) {
      check(offset >= 0 && offset + length <= view.length)
      return view.subarray(offset, offset + length)
    },
  }, credential, projectFiles)
}

/** Accept arbitrary source read sizes without joining the input. At most one
 * unfinished chunk is retained when an incoming stream isn't block aligned. */
async function* blocks(source: AsyncIterable<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
  let received = 0, used = 0
  let pending: Buffer | undefined
  for await (const data of source) {
    received += data.byteLength
    check(received <= size)
    let offset = 0
    while (offset < data.length) {
      if (used === 0 && data.length - offset >= GLX_CHUNK_SIZE) {
        yield data.subarray(offset, offset + GLX_CHUNK_SIZE)
        offset += GLX_CHUNK_SIZE
        continue
      }
      pending ??= Buffer.allocUnsafe(GLX_CHUNK_SIZE)
      const take = Math.min(GLX_CHUNK_SIZE - used, data.length - offset)
      pending.set(data.subarray(offset, offset + take), used)
      offset += take
      used += take
      if (used === GLX_CHUNK_SIZE) { yield pending; used = 0 }
    }
  }
  check(received === size)
  if (used) yield pending!.subarray(0, used)
}

async function encode(key: GlxKey, inputs: readonly GlxInput[], previous: GlxContainer | undefined,
  meta: GlxMetadata | undefined, output: (bytes: Buffer) => Promise<void>): Promise<GlxWriteStats> {
  checkMeta(meta)
  const stats: GlxWriteStats = { bytesWritten: 0, version: '', reusedChunks: 0, encryptedChunks: 0,
    reusedByEntry: Object.create(null), digests: Object.create(null) }
  const hash = createHash('sha256')
  const emit = async (bytes: Buffer) => {
    await output(bytes)
    hash.update(bytes)
    stats.bytesWritten += bytes.length
  }
  const rawHeader = Buffer.from(JSON.stringify(key.header))
  check(rawHeader.length <= MAX_HEADER)
  const fixed = Buffer.alloc(12)
  MAGIC.copy(fixed)
  fixed.writeUInt32BE(rawHeader.length, 8)
  const prefix = Buffer.concat([fixed, rawHeader])
  await emit(prefix)
  const entries: GlxEntry[] = [], ids = new Set<string>()
  let scratch: Buffer | undefined
  for (const input of inputs) {
    const { id } = input
    claim(ids, id)
    const prior = input.previous ?? previous, original = prior?.entries.get(id)
    const size = 'data' in input ? input.data.byteLength : input.size
    check(Number.isSafeInteger(size) && size >= 0)
    const expected = 'data' in input ? digest(input.data) : input.digest
    const same = original && original.size === size && original.digest === expected
    const count = Math.ceil(size / GLX_CHUNK_SIZE)
    const reusable = prior && original && original.chunks.length === count
      && prior.header.fileId === key.header.fileId && prior.key.dek.equals(key.dek)
    const chunks: GlxChunk[] = []
    stats.reusedByEntry[id] = 0
    const copy = async (index: number, length = 1) => {
      const first = original!.chunks[index]
      scratch ??= Buffer.allocUnsafe(MAX_BATCH_BYTES)
      const bytes = await prior!.readCipherChunk(id, index, scratch, length)
      for (let i = index; i < index + length; i++) {
        const chunk = original!.chunks[i]
        chunks.push({ ...chunk, offset: stats.bytesWritten + (chunk.offset - first.offset) })
      }
      await emit(bytes)
      stats.reusedByEntry[id] += length
      stats.reusedChunks += length
    }
    let actual: string
    if (same && reusable) {
      // No plaintext reads or GCM operations. The atomic replacement still
      // writes these ciphertext bytes, included in bytesWritten above.
      for (let i = 0; i < count; i += CHUNKS_PER_READ) await copy(i, Math.min(CHUNKS_PER_READ, count - i))
      actual = original.digest
    } else {
      const source = 'data' in input ? (async function* () { yield input.data })()
        : input.stream?.() ?? (same ? prior!.stream(id) : undefined)
      if (!source) throw new GlxError('missing-entry', '缺少 GLX 条目内容')
      const entryHash = createHash('sha256')
      for await (const block of blocks(source, size)) {
        entryHash.update(block)
        const index = chunks.length, plainDigest = digest(block)
        if (reusable && original.chunks[index].digest === plainDigest) {
          await copy(index)
          continue
        }
        const bytes = sealGlx(key.dek, glxChunkAAD(key.header.fileId, id, index, count), block)
        chunks.push({ offset: stats.bytesWritten, length: bytes.length, digest: plainDigest, cipherDigest: digest(bytes) })
        await emit(bytes)
        stats.encryptedChunks++
      }
      actual = entryHash.digest('hex')
      check(expected === undefined || expected === actual)
    }
    stats.digests[id] = actual
    entries.push({ id, size, digest: actual, chunks })
  }
  const index = Buffer.from(JSON.stringify({ entries, meta } satisfies GlxIndex))
  const length = index.length + GLX_SEAL_OVERHEAD
  check(length <= MAX_INDEX)
  const trailer = Buffer.alloc(4)
  trailer.writeUInt32BE(length)
  await emit(sealGlx(key.dek, indexAAD(prefix, length), index))
  await emit(trailer)
  stats.version = hash.digest('hex')
  return stats
}

/** Writes only an exclusive candidate. Journal owns publication, external
 * version checks, recovery intent and disposal after a successful write. */
export async function writeGlx(path: string, key: GlxKey, inputs: readonly GlxInput[], previous?: GlxContainer,
  meta?: GlxMetadata): Promise<GlxWriteStats> {
  const file = await open(path, 'wx', 0o600)
  let complete = false
  try {
    let written = 0
    const stats = await encode(key, inputs, previous, meta, async bytes => {
      let offset = 0
      while (offset < bytes.length) {
        const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset)
        check(bytesWritten)
        written += bytesWritten
        offset += bytesWritten
      }
    })
    await file.sync()
    complete = true
    return { ...stats, bytesWritten: written }
  } finally {
    await file.close()
    if (!complete) await unlink(path).catch(() => undefined)
  }
}

/** An interrupted import must not look like a recoverable media file. */
export async function stageGlxMedia(path: string, key: GlxKey, input: GlxInput) {
  const candidate = path + '.part'
  const stats = await writeGlx(candidate, key, [input])
  try { await rename(candidate, path) }
  catch (error) { await unlink(candidate).catch(() => undefined); throw error }
  return stats
}

/** Compatibility for a small in-memory DocumentDriver snapshot. */
export async function serializeGlx(key: GlxKey, inputs: readonly GlxInput[], previous?: GlxContainer,
  meta?: GlxMetadata): Promise<Buffer> {
  const parts: Buffer[] = []
  await encode(key, inputs, previous, meta, async bytes => { parts.push(Buffer.from(bytes)) })
  return Buffer.concat(parts)
}
