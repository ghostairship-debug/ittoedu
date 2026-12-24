import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { deserialize, serialize } from 'node:v8'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { protectGlx, unprotectGlx } from '../../../core/glx/auxiliary'
import { existingExternalSessions, registerExternalSession, type ExternalState } from './glxExternalSession'

// Only explicit checkouts and links live here. No paths or previous manuscripts
// are added to the GLX, to the undo log or to delivered HTML.
type History = {
  directory: string; id?: string; ready: Promise<void>; copies?: () => Promise<void>
  writes: Promise<void>; closed: boolean; warning?: string
}
const histories = new WeakMap<DocumentSession, History>()

export function externalFilename(path: string) {
  return process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
}

function identity(owner: DocumentSession) {
  const { binding } = owner.readIdentity()
  if (binding.kind === 'file' && owner.glx)
    return createHash('sha256').update(JSON.stringify([externalFilename(binding.path), owner.glx.key.header.fileId])).digest('hex')
}

export function attachExternalHistory(owner: DocumentSession, directory: string) {
  const history: History = { directory, id: identity(owner), ready: Promise.resolve(), writes: Promise.resolve(), closed: false }
  histories.set(owner, history)
  const release = owner.subscribeVersion(event => {
    if (event.type === 'closed') { history.closed = true; release() }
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

export async function persistExternal(owner: DocumentSession, state: ExternalState, remove = false) {
  const history = histories.get(owner)
  if (!history?.id || !owner.glx || state.info.material || history.closed) return
  const { id } = history, key = owner.glx.key
  const { info, initial, base, upstream, media, pending } = state
  const name = info.sessionId + (info.linked ? '.link' : '.copy')
  const root = join(history.directory, id), filename = join(root, name)
  // Delayed decisions are rebuilt against the reopened draft. A stale review
  // id and the closures that applied it never leave the running session.
  const record = { info: { ...info }, initial, base: info.linked || pending ? base : initial, upstream, media,
    pending: pending && { incoming: pending.incoming } }
  history.writes = history.writes.then(async () => {
    if (remove) {
      await unlink(filename).catch(error => { if (error.code !== 'ENOENT') throw error })
      return
    }
    const bytes = protectGlx(owner.documentId, 'external/' + id + '/' + name, serialize(record), key)
    await mkdir(root, { recursive: true })
    const temporary = join(root, randomUUID() + '.tmp')
    try {
      await writeFile(temporary, bytes)
      await rename(temporary, filename)
    } catch (error) { await unlink(temporary).catch(() => {}); throw error }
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
  history.id = id
  for (const state of existingExternalSessions(owner)) await persistExternal(owner, state)
}
