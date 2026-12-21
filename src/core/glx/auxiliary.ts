import path from 'node:path'
import { sealGlx, unsealGlx, unlockGlxAppKey, unlockGlxKey, type GlxHeader, type GlxKey } from './crypto'

// Host process only. Never attach keys to document snapshots, history or IPC.
// Keep the identity after close so late async writes cannot downgrade to plaintext.
interface Binding { key?: GlxKey; previous?: GlxKey; filename?: string; workspace?: string }
const documents = new Map<string, Binding>()
const runs = new Map<string, string>()
const runHeaders = new Map<string, GlxHeader>()
const canonical = (name: string) => process.platform === 'win32' ? path.resolve(name).toLowerCase() : path.resolve(name)

export function bindGlxDocument(documentId: string, key: GlxKey, filename?: string): void {
  const old = documents.get(documentId)
  documents.set(documentId, { key, filename: filename && canonical(filename), workspace: old?.workspace,
    // A Save As / key rotation is followed by refresh of the input draft under the new key.
    previous: old?.key?.header.fileId === key.header.fileId ? old.previous : old?.key })
}

export function bindGlxWorkspace(documentId: string, directory: string): void {
  documents.set(documentId, { ...documents.get(documentId), workspace: canonical(directory) })
}

export function unbindGlxDocument(documentId: string): void {
  const old = documents.get(documentId)
  if (old) documents.set(documentId, { filename: old.filename, workspace: old.workspace })
}

export const isGlxDocument = (documentId?: string): documentId is string => !!documentId && documents.has(documentId)
export const getGlxKey = (documentId: string) => documents.get(documentId)?.key
export function glxOwnerForPath(filename: string): string | undefined {
  const file = canonical(filename)
  let closed: string | undefined
  for (const [id, binding] of documents) {
    if (binding.filename !== file && !(binding.workspace && file.startsWith(binding.workspace + path.sep))) continue
    if (binding.key) return id
    closed = id
  }
  return closed
}

export const glxOwnerForRun = (runId: string) => runs.get(runId)
export function bindGlxRun(runId: string, documentId: string): void {
  if (!isGlxDocument(documentId)) throw new GlxLockedError()
  const prior = runs.get(runId)
  if (!prior || getGlxKey(documentId)?.header.keySlots[0].type === 'passphrase') runs.set(runId, documentId)
}

// A restarted execution store can republish an interrupted run before a
// DocumentSession has reclaimed its former ID. Retain the wrapped header only.
export function rememberGlxRun(runId: string, header: GlxHeader): void { runHeaders.set(runId, header) }
export function getGlxRunKey(runId: string): GlxKey | undefined {
  const owner = runs.get(runId)
  const key = owner && getGlxKey(owner)
  if (key) return key
  const header = runHeaders.get(runId)
  if (header) return resolveKey(header)
  if (owner) throw new GlxLockedError()
}

export class GlxLockedError extends Error {
  constructor() { super('请先解锁关联的 GLX 工程，原加密记录已保留'); this.name = 'GlxLockedError' }
}

// Reuse only the wrapped file key. This also lets an untitled draft recover without
// an existing project file. Authenticate the exact wrapper and the store-specific identity.
const magic = Buffer.from('GLXAUX02')
const prefix = magic.length + 4
const aad = (scope: string, header: string) => JSON.stringify(['glx-aux', 2, scope, header])
export function protectGlx(documentId: string | undefined, scope: string, bytes: Buffer, key?: GlxKey): Buffer {
  if (!key && !isGlxDocument(documentId)) return bytes
  key ??= documentId ? getGlxKey(documentId) : undefined
  if (!key) throw new GlxLockedError()
  const header = JSON.stringify(key.header), size = Buffer.byteLength(header)
  const start = Buffer.alloc(prefix + size)
  magic.copy(start)
  start.writeUInt32BE(size, magic.length)
  start.write(header, prefix)
  return Buffer.concat([start, sealGlx(key.dek, aad(scope, header), bytes)])
}

function frame(bytes: Buffer) {
  if (!bytes.subarray(0, magic.length).equals(magic)) return
  const end = prefix + bytes.readUInt32BE(magic.length)
  if (end >= bytes.length) throw new Error('GLX 辅助记录已截断')
  const header = bytes.toString('utf8', prefix, end)
  const parsed = JSON.parse(header) as GlxHeader
  const open = (scope: string, key: GlxKey) => unsealGlx(key.dek, aad(scope, header), bytes.subarray(end))
  return { parsed, open }
}

function activeKey(header: GlxHeader): GlxKey | undefined {
  for (const { key, previous } of documents.values()) {
    if (key && key.header.fileId === header.fileId) return key
    if (previous && previous.header.fileId === header.fileId) return previous
  }
}

function resolveKey(header: GlxHeader): GlxKey {
  const key = activeKey(header) ?? (header.keySlots[0]?.type === 'app-wrap' ? unlockGlxAppKey(header) : undefined)
  if (!key) throw new GlxLockedError()
  return key
}

export function unprotectGlx(scope: string, bytes: Buffer, required = false, verified?: (header: GlxHeader) => void): Buffer {
  const sealed = frame(bytes)
  if (!sealed) {
    if (required) throw new Error('缺失 GLX 辅助记录保护')
    return bytes
  }
  const clear = sealed.open(scope, resolveKey(sealed.parsed))
  verified?.(sealed.parsed)
  return clear
}

export async function readGlxJournalPayload(scope: string, bytes: Buffer, passphrase?: string, cached?: GlxKey) {
  const sealed = frame(bytes)
  if (!sealed) return { bytes }
  let key = cached?.header.fileId === sealed.parsed.fileId ? cached : passphrase === undefined ? activeKey(sealed.parsed) : undefined
  if (!key) {
    if (sealed.parsed.keySlots[0]?.type === 'passphrase' && passphrase === undefined) throw new GlxLockedError()
    key = await unlockGlxKey(sealed.parsed, passphrase)
  }
  return { bytes: sealed.open(scope, key), key }
}

export function protectGlxJson(documentId: string | undefined, scope: string, value: unknown, key?: GlxKey): string {
  const json = JSON.stringify(value)
  if (!key && !isGlxDocument(documentId)) return json
  return JSON.stringify({ glxAux: protectGlx(documentId, scope, Buffer.from(json), key).toString('base64') })
}

export function parseGlxJson(scope: string, bytes: string, verified?: (header: GlxHeader) => void): unknown {
  const value = JSON.parse(bytes)
  if (typeof value?.glxAux !== 'string') return value
  return JSON.parse(unprotectGlx(scope, Buffer.from(value.glxAux, 'base64'), true, verified).toString('utf8'))
}

export async function readGlxJson(scope: string, bytes: string, passphrase?: string, cached?: GlxKey) {
  const value = JSON.parse(bytes)
  if (typeof value?.glxAux !== 'string') return { value }
  const payload = await readGlxJournalPayload(scope, Buffer.from(value.glxAux, 'base64'), passphrase, cached)
  if (!payload.key) throw new Error('缺失 GLX 辅助记录保护')
  return { value: JSON.parse(payload.bytes.toString('utf8')), key: payload.key }
}
