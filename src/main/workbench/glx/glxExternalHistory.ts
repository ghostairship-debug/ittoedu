import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { deserialize, serialize } from 'node:v8'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { protectGlx, unprotectGlx } from '../../../core/glx/auxiliary'
import { openGlx, stageGlxMedia, type GlxKey } from '../../../core/glx/container'
import type { MediaBlobRef } from '../../../shared/workbench/document'
import type { Originals } from './glxExternalMerge'
import { existingExternalSessions, registerExternalSession, type ExternalState } from './glxExternalSession'

// Only explicit checkouts and links live here. No paths or previous manuscripts
// are added to the GLX, to the undo log or to delivered HTML.
type History = {
  directory: string; id?: string; key?: GlxKey; ready: Promise<void>; copies?: () => Promise<void>
  writes: Promise<void>; closed: boolean; warning?: string
}
const histories = new WeakMap<DocumentSession, History>()
type PriorHistory = { id: string; root: string; key: GlxKey }

export function externalFilename(path: string) {
  return process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
}

function identity(owner: DocumentSession) {
  const { binding } = owner.readIdentity()
  if (binding.kind === 'file' && owner.glx)
    return createHash('sha256').update(JSON.stringify([externalFilename(binding.path), owner.glx.key.header.fileId])).digest('hex')
}

export function attachExternalHistory(owner: DocumentSession, directory: string) {
  const history: History = { directory, id: identity(owner), key: owner.glx?.key, ready: Promise.resolve(), writes: Promise.resolve(), closed: false }
  histories.set(owner, history)
  const release = owner.subscribeVersion(event => {
    if (event.type === 'closed') { history.closed = true; history.key = undefined; release() }
  })
  const { id } = history
  if (!id) return
  const root = join(directory, id)
  const restore = async (names: string[]) => {
    for (const name of names) {
      if (history.closed) break
      try {
        const bytes = await readFile(join(root, name))
        if (history.closed) break
        const state = deserialize(unprotectGlx('external/' + id + '/' + name, bytes, true)) as ExternalState
        registerExternalSession(owner, state)
      } catch { history.warning = '部分本机外改记录无法恢复，已保留原记录。' }
    }
  }
  // Start only opted-in watchers on open. Defer loading ZIP baselines until
  // the user actually requests the external editing tools.
  history.ready = readdir(root).then(async names => {
    history.copies = () => restore(names.filter(name => name.endsWith('.copy')))
    await restore(names.filter(name => name.endsWith('.link')))
  }).catch(error => {
    if (error.code !== 'ENOENT') history.warning = '本机外改记录暂时无法读取。'
  })
}

export async function externalReady(owner: DocumentSession, includeCopies = false) {
  const history = histories.get(owner)
  if (!history) return
  await history.ready
  if (includeCopies) {
    if (history.copies) {
      history.ready = history.copies()
      history.copies = undefined
    }
    await history.ready
  }
  return history.warning
}

// Displace only an accepted source, never a proposed return or a whole GLX.
// The initial and active originals already live in the link record.
export function adoptSource(state: ExternalState, source: Originals, pin = false) {
  if (state.adoptedAt && state.base) {
    const version = { id: randomUUID(), at: state.adoptedAt }
    state.info.versions ??= []
    state.info.versions.unshift(version)
    state.previous ??= new Map()
    state.previous.set(version.id, state.base)
  }
  state.adoptedAt = pin || !state.initial ? undefined : Date.now()
  state.initial ??= source
  state.base = source
}

export async function historicalSource(owner: DocumentSession, state: ExternalState, versionId: string) {
  if (!state.info.versions?.some(v => v.id === versionId)) throw new Error('该版本已不在本次关联中。')
  const recent = state.previous?.get(versionId)
  if (recent) return recent
  const history = histories.get(owner)
  if (!history?.id) throw new Error('找不到关联历史，仍可使用当前稿。')
  const name = versionId + '.version'
  const bytes = await readFile(join(history.directory, history.id, name))
  return deserialize(unprotectGlx('external/' + history.id + '/' + name, bytes, true)) as Originals
}

export async function* retainedMedia(owner: DocumentSession, ref: MediaBlobRef) {
  const history = histories.get(owner)
  if (!history?.id || !history.key) throw new Error('此基稿未保留媒体，当前稿保持不变。')
  const archived = await openGlx(join(history.directory, history.id, ref.digest + '.media'), history.key)
  try {
    const entry = [...archived.entries.values()].find(value => value.digest === ref.digest && value.size === ref.size)
    if (!entry) throw new Error('无法定位基稿中的媒体。')
    for (let i = 0; i * ref.chunkSize < ref.size; i++) yield await archived.readChunk(entry.id, i)
  } finally { await archived.close() }
}

async function archiveMedia(owner: DocumentSession, root: string, key: GlxKey, ref: MediaBlobRef, previous?: PriorHistory) {
  const file = ref.digest + '.media'
  const target = join(root, file)
  if (await access(target).then(() => true, () => false)) return
  const source = owner.glx?.mediaSource(ref)
  const prior = !source && previous ? await openGlx(join(previous.root, file), previous.key) : undefined
  const original = source ?? prior
  try {
    const entry = original && [...original.entries.values()].find(value => value.digest === ref.digest && value.size === ref.size)
    if (!entry) throw new Error('当前工程的媒体已不可用。')
    await stageGlxMedia(target, key, { id: entry.id, size: ref.size, digest: ref.digest, previous: original })
  } finally { await prior?.close() }
}

export async function persistExternal(owner: DocumentSession, state: ExternalState, remove = false, previous?: PriorHistory) {
  const history = histories.get(owner)
  if (!history?.id || !owner.glx || state.info.material || history.closed) return
  const { id } = history, key = owner.glx.key
  const { info, initial, base, upstream, media, pending } = state
  const name = info.sessionId + (info.linked ? '.link' : '.copy')
  const root = join(history.directory, id), filename = join(root, name)
  // Delayed decisions are rebuilt against the reopened draft. A stale review
  // id and the closures that applied it never leave the running session.
  const record = { info: { ...info }, initial, base: info.linked || pending ? base : initial, upstream, media, adoptedAt: state.adoptedAt,
    pending: pending && { incoming: pending.incoming } }
  history.writes = history.writes.then(async () => {
    if (remove) {
      const discard = (file: string) => unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error })
      await discard(filename)
      for (const version of info.versions ?? []) await discard(join(root, version.id + '.version'))
      const used = new Set([...existingExternalSessions(owner)].flatMap(item => Object.values(item.media ?? {}).map(ref => ref.digest)))
      for (const ref of Object.values(media ?? {})) if (!used.has(ref.digest)) await discard(join(root, ref.digest + '.media'))
      return
    }
    await mkdir(root, { recursive: true })
    const save = async (name: string, value: unknown) => {
      const bytes = protectGlx(owner.documentId, 'external/' + id + '/' + name, serialize(value), key)
      const temporary = join(root, randomUUID() + '.tmp')
      try {
        await writeFile(temporary, bytes)
        await rename(temporary, join(root, name))
      } catch (error) { await unlink(temporary).catch(() => {}); throw error }
    }
    if (previous) for (const version of info.versions ?? []) {
      if (state.previous?.has(version.id)) continue
      const name = version.id + '.version'
      const bytes = await readFile(join(previous.root, name))
      await save(name, deserialize(unprotectGlx('external/' + previous.id + '/' + name, bytes, true)))
    }
    for (const [version, original] of state.previous ?? []) {
      await save(version + '.version', original)
      state.previous!.delete(version)
    }
    for (const ref of Object.values(media ?? {})) await archiveMedia(owner, root, key, ref, previous)
    await save(name, record)
    history.warning = undefined
  }).catch(() => {
    history.warning = '未能更新本机外改记录，重开后请核对基稿和关联。'
    info.message = history.warning
  })
  await history.writes
  return history.warning
}

// Untitled manuscripts acquire a durable identity on their first publication.
// A normal subsequent save does not rewrite any baseline.
export async function bindExternalHistory(owner: DocumentSession) {
  const history = histories.get(owner)
  if (!history) return
  const id = identity(owner)
  if (!id || id === history.id) return
  await externalReady(owner, true)
  await history.writes
  const previous = history.id && history.key ? { id: history.id, root: join(history.directory, history.id), key: history.key } : undefined
  history.id = id
  history.key = owner.glx?.key
  for (const state of existingExternalSessions(owner)) await persistExternal(owner, state, false, previous)
}
