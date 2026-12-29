import { randomUUID } from 'node:crypto'
import { watchFile, unwatchFile } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import type { GlxTransferRequest } from '../../../core/v2/glxTransfer'
import type { DocumentSnapshot, MediaBlobRef } from '../../../shared/workbench/document'
import type { GlxExternalSession } from '../../../shared/workbench/glxExternal'
import { originals, type Originals, type prepareExternalMerge } from './glxExternalMerge'

export interface ExternalState {
  info: GlxExternalSession
  material?: { key: string; request: GlxTransferRequest; projectId: string }
  initial?: Originals
  base?: Originals
  adoptedAt?: number
  previous?: Map<string, Originals>
  media?: Record<string, MediaBlobRef>
  upstream?: { documentId: string; epoch: string; sourcePath: string; projectId: string; filename?: string }
  pending?: { incoming: Originals; plan?: ReturnType<typeof prepareExternalMerge> }
  pin?: ReturnType<typeof prepareExternalMerge> & { incoming: Originals; versionId?: string }
  deferredFollow?: { saved?: DocumentSnapshot; seq: number }
  followSeq?: number
  stop?: () => void
  following?: Promise<void>
}
const stores = new WeakMap<DocumentSession, Map<string, ExternalState>>()
export const existingExternalSessions = (owner: DocumentSession) => stores.get(owner)?.values() ?? []
export function externalSessions(owner: DocumentSession) {
  let store = stores.get(owner)
  if (!store) {
    store = new Map()
    stores.set(owner, store)
    const release = owner.subscribeVersion(event => {
      if (event.type !== 'closed') return
      for (const item of store!.values()) item.stop?.()
      store!.clear()
      release()
    })
  }
  return store
}

export function installExternalSession(owner: DocumentSession, info: Omit<GlxExternalSession, 'sessionId' | 'pending' | 'paused'>,
  initial?: Originals, media?: Record<string, MediaBlobRef>, upstream?: ExternalState['upstream']) {
  const state: ExternalState = { info: { ...info, sessionId: randomUUID(), pending: 0, paused: false }, initial, base: initial, media, upstream }
  registerExternalSession(owner, state)
  return state
}

export function registerExternalSession(owner: DocumentSession, state: ExternalState) {
  const { info } = state
  externalSessions(owner).set(info.sessionId, state)
  if (info.linked && !state.upstream) {
    const changed = () => {
      if (!state.info.paused) void import('./GlxExternal.js').then(({ followSource }) => followSource(owner, state))
        .catch(() => { state.info.message = '无法刷新关联，当前稿已保留。' })
    }
    watchFile(info.origin, { persistent: false, interval: 1000 }, changed)
    state.stop = () => unwatchFile(info.origin, changed)
  }
}

/** Caller is the admitted workflow which just adopted this exact workbook. */
export async function linkAuthorizedGlxSource(session: DocumentSession, sourcePath: string, filename: string, version: 'current' | 'saved' = 'saved') {
  if (!isAbsolute(filename)) throw new Error('关联来源必须为已确认的文件绝对路径。')
  const { externalReady, persistExternal } = await import('./glxExternalHistory.js')
  await externalReady(session)
  for (const { info } of externalSessions(session).values())
    if (info.linked && info.sourcePath === sourcePath && info.origin === filename) return info.sessionId
  const snapshot = session.read(), initial = originals(modelToProjectData(snapshot.model), sourcePath)
  if (!Object.hasOwn(initial, sourcePath)) throw new Error('关联原件不在当前工程中。')
  const state = installExternalSession(session, { sourcePath, origin: filename, linked: true, version, revision: snapshot.revision }, initial)
  await persistExternal(session, state)
  return state.info.sessionId
}
