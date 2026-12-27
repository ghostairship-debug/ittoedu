import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { readUtf8File } from '../readUtf8File'
import type { ChangeReviewEntry } from '../../../shared/workbench/executionReview'
import { getGlxKey, getGlxRunKey, GlxLockedError, glxOwnerForPath, glxOwnerForRun, isGlxDocument, parseGlxJson, protectGlxJson, rememberGlxRun } from '../../../core/glx/auxiliary'
import { createGlxKey, GLX_SEAL_OVERHEAD, sealGlx, unlockGlxAppKey, unsealGlx, type GlxHeader } from '../../../core/glx/crypto'

async function stableRead<T>(filename: string, read: (file: FileHandle) => Promise<T>) {
  const [actual, entry] = await Promise.all([fs.realpath(filename), fs.lstat(filename)])
  const same = process.platform === 'win32' ? actual.toLowerCase() === filename.toLowerCase() : actual === filename
  if (!same || !entry.isFile() || entry.isSymbolicLink()) throw new Error('文件位置或类型已改变')
  const file = await fs.open(filename, 'r')
  try {
    const before = await file.stat({ bigint: true }), result = await read(file)
    const after = await file.stat({ bigint: true }), current = await fs.lstat(filename, { bigint: true })
    const unchanged = (a: typeof before, b: typeof before) => a.dev === b.dev && a.ino === b.ino
      && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.mode === b.mode
    if (!unchanged(before, after) || !unchanged(after, current) || current.isSymbolicLink()) throw new Error('读取期间文件已改变，请重新读取')
    return { ...result, mode: Number(before.mode),
      ...(before.ino ? { identity: `${before.dev}:${before.ino}` } : {}) }
  } finally { await file.close() }
}

/** FileArtifactService binds binary files with documentJournal's raw digest token. */
export async function readChangeReviewBinaryFile(filename: string) {
  return stableRead(filename, async file => {
    const bytes = await file.readFile()
    return { bytes, version: createHash('sha256').update(bytes).digest('hex') }
  })
}

function streamBinary(filename: string, consume: (bytes: Buffer) => Promise<void>) {
  return stableRead(filename, async file => {
    const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(65536)
    let byteLength = 0
    for (;;) {
      const { bytesRead } = await file.read(chunk)
      if (!bytesRead) break
      const bytes = chunk.subarray(0, bytesRead)
      byteLength += bytesRead
      hash.update(bytes)
      await consume(bytes)
    }
    return { version: hash.digest('hex'), byteLength }
  })
}

interface ReviewBlob { id: string; byteLength: number; glxDocumentId?: string; wrappedKey?: GlxHeader }
const reviewScope = (runId: string, callId: string) => `review:${JSON.stringify([runId, callId])}`

/** Each frame authenticates its blob ID and position. The encrypted capture
 * supplies the exact plaintext length and digest, including for an empty file. */
async function restoreEncrypted(filename: string, blob: ReviewBlob, wrappedKey: GlxHeader, output: FileHandle, text: boolean) {
  const key = unlockGlxAppKey(wrappedKey)
  return stableRead(filename, async file => {
    const hash = createHash('sha256'), decoder = text ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }) : null
    let byteLength = 0, characters = 0, index = 0
    const read = async (length: number) => {
      const buffer = Buffer.allocUnsafe(length)
      let offset = 0
      while (offset < length) {
        const { bytesRead } = await file.read(buffer, offset, length - offset)
        if (!bytesRead) throw new Error('修改前快照被截断')
        offset += bytesRead
      }
      return buffer
    }
    while (byteLength < blob.byteLength) {
      const size = (await read(4)).readUInt32BE()
      if (size <= GLX_SEAL_OVERHEAD || size > 65536 + GLX_SEAL_OVERHEAD) throw new Error('修改前快照分块大小无效')
      const bytes = unsealGlx(key.dek, `review-blob:${blob.id}:${index++}`, await read(size))
      if (byteLength + bytes.length > blob.byteLength) throw new Error('修改前快照分块长度无效')
      hash.update(bytes)
      byteLength += bytes.length
      if (decoder) characters += decoder.decode(bytes, { stream: true }).length
      await output.writeFile(bytes)
    }
    if ((await file.read(Buffer.alloc(1))).bytesRead) throw new Error('修改前快照含多余分块')
    if (decoder) characters += decoder.decode().length
    return { version: (text ? 'sha256:' : '') + hash.digest('hex'), characters }
  })
}

export interface ChangeReviewCapture {
  schemaVersion: 1
  runId: string
  callId: string
  name: string
  path: string
  /** Deterministic empty text creation only; a generated archive has no predeclared byte identity. */
  expectedCreatedVersion?: string
  before: { kind: 'missing' } | { kind: 'file'; version: string; text: string; mode: number; blob?: ReviewBlob & { characters: number } }
    | { kind: 'binary'; version: string; mode: number; blob: ReviewBlob }
    | { kind: 'document'; documentId: string; epoch: string; revision: number }
    | { kind: 'unavailable'; reason: string }
  after?: { version: string; identity?: string; mode?: number; documentId?: string; epoch?: string; revision?: number; sealedPreview?: string }
}

/** One durable preparation per tool call. A crash after a write leaves an unverified capture, never a rollback grant. */
export class ChangeReviewStore {
  constructor(private readonly directory: string, private readonly documentId?: string) {}

  private async capture<T>(filename: string, documentId: string | undefined,
    read: (consume: (bytes: Uint8Array) => Promise<void>) => Promise<T>) {
    const owner = isGlxDocument(documentId) ? documentId : glxOwnerForPath(filename)
    if (owner && !getGlxKey(owner)) throw new GlxLockedError()
    // prepareFileMutation supplies runId only at save(). Encrypt even before
    // that association is known. Only the metadata holds the wrapped blob key,
    // so a password-protected run never leaves an independently usable blob.
    const key = await createGlxKey()
    const id = randomUUID(), destination = this.beforePath(id)
    await fs.mkdir(path.dirname(destination), { recursive: true })
    const file = await fs.open(destination, 'wx', 0o600)
    let success = false
    try {
      let index = 0
      const current = await read(async bytes => {
        const frame = sealGlx(key.dek, `review-blob:${id}:${index++}`, bytes)
        const length = Buffer.alloc(4)
        length.writeUInt32BE(frame.length)
        await file.writeFile(length)
        await file.writeFile(frame)
      })
      await file.sync(); success = true
      return { current, blob: { id, wrappedKey: key.header, ...(owner ? { glxDocumentId: owner } : {}) } }
    } finally { await file.close(); if (!success) await fs.rm(destination, { force: true }).catch(() => undefined) }
  }
  async captureFile(filename: string, documentId = this.documentId): Promise<Extract<ChangeReviewCapture['before'], { kind: 'file' }>> {
    const { current, blob } = await this.capture(filename, documentId, onChunk => readUtf8File(filename, { limit: 4000, onChunk }))
    return { kind: 'file', version: current.version, text: current.text, mode: current.mode,
      blob: { ...blob, byteLength: current.byteLength, characters: current.total } }
  }
  async captureBinaryFile(filename: string, documentId = this.documentId): Promise<Extract<ChangeReviewCapture['before'], { kind: 'binary' }>> {
    const { current, blob } = await this.capture(filename, documentId, onChunk => streamBinary(filename, onChunk))
    return { kind: 'binary', version: current.version, mode: current.mode, blob: { ...blob, byteLength: current.byteLength } }
  }
  private beforePath(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('修改前快照标识无效')
    return path.join(this.directory, 'before', `${id}.utf8`)
  }
  async writeBefore(before: Extract<ChangeReviewCapture['before'], { kind: 'file' | 'binary' }>, destination: string): Promise<void> {
    const output = await fs.open(destination, 'wx', 0o600)
    let success = false
    try {
      if (before.blob?.wrappedKey) {
        const checked = await restoreEncrypted(this.beforePath(before.blob.id), before.blob, before.blob.wrappedKey, output, before.kind === 'file')
        if (checked.version !== before.version || before.kind === 'file' && checked.characters !== before.blob.characters)
          throw new Error('修改前加密快照校验失败')
      } else if (before.kind === 'binary') {
        const checked = await streamBinary(this.beforePath(before.blob.id), bytes => output.writeFile(bytes))
        if (checked.version !== before.version || checked.byteLength !== before.blob.byteLength) throw new Error('修改前原格式快照校验失败')
      } else if (before.blob) {
        const checked = await readUtf8File(this.beforePath(before.blob.id), { limit: 0, onChunk: async bytes => { await output.writeFile(bytes) } })
        if (checked.version !== before.version || checked.byteLength !== before.blob.byteLength || checked.total !== before.blob.characters)
          throw new Error('修改前完整快照校验失败')
      } else {
        const bytes = Buffer.from(before.text, 'utf8')
        if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== before.version) throw new Error('修改前快照校验失败')
        await output.writeFile(bytes)
      }
      await output.sync(); success = true
    } finally { await output.close(); if (!success) await fs.rm(destination, { force: true }).catch(() => undefined) }
  }

  preservationPath(): string { return path.join(this.directory, 'preserved', `${randomUUID()}.bak`) }

  private filename(runId: string, callId: string): string {
    if (!runId || !callId || runId.length > 512 || callId.length > 512) throw new Error('变更审阅编号无效')
    const digest = createHash('sha256').update(`${runId}\0${callId}`).digest('hex')
    return path.join(this.directory, `${digest}.json`)
  }

  async read(runId: string, callId: string): Promise<ChangeReviewCapture | null> {
    let bytes: string
    try { bytes = await fs.readFile(this.filename(runId, callId), 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
    const value = parseGlxJson(reviewScope(runId, callId), bytes, header => rememberGlxRun(runId, header)) as ChangeReviewCapture
    if (value.schemaVersion !== 1 || value.runId !== runId || value.callId !== callId || !value.path || !value.before)
      throw new Error('变更审阅前稿损坏')
    return value
  }

  /** This is historical display data only. Keep it with the original encrypted snapshot. */
  preview(value: ChangeReviewCapture): ChangeReviewEntry['preview'] {
    const blob = value.before.kind === 'file' && value.before.blob
    if (!blob || !blob.wrappedKey || !value.after?.sealedPreview) return
    try {
      const bytes = unsealGlx(unlockGlxAppKey(blob.wrappedKey).dek, `review-preview:${blob.id}:${value.after.version}`,
        Buffer.from(value.after.sealedPreview, 'base64'))
      return JSON.parse(bytes.toString('utf8'))
    } catch { return undefined }
  }

  async save(value: ChangeReviewCapture, preview?: ChangeReviewEntry['preview']): Promise<void> {
    const blob = value.before.kind === 'file' && value.before.blob
    if (preview && value.after && blob && blob.wrappedKey) {
      try {
        value.after.sealedPreview = sealGlx(unlockGlxAppKey(blob.wrappedKey).dek, `review-preview:${blob.id}:${value.after.version}`,
          Buffer.from(JSON.stringify(preview))).toString('base64')
      } catch { /* Missing display data must not invalidate the original receipt. */ }
    }
    const filename = this.filename(value.runId, value.callId)
    const captured = 'blob' in value.before ? value.before.blob?.glxDocumentId : undefined
    const owners = [this.documentId, value.before.kind === 'document' ? value.before.documentId : undefined,
      value.after?.documentId, glxOwnerForPath(value.path), glxOwnerForRun(value.runId), captured].filter(isGlxDocument)
    const owner = owners.find(id => getGlxKey(id)?.header.keySlots[0].type === 'passphrase') ?? owners[0]
    const key = (owner && getGlxKey(owner)) || getGlxRunKey(value.runId)
    if (captured && !key) throw new GlxLockedError()
    const bytes = protectGlxJson(owner, reviewScope(value.runId, value.callId), value, key)
    await fs.mkdir(this.directory, { recursive: true })
    const temporary = `${filename}.${randomUUID()}.tmp`
    try {
      const handle = await fs.open(temporary, 'wx')
      try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      await fs.rename(temporary, filename)
    } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }
}
