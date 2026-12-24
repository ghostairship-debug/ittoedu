import type { BrowserWindow } from 'electron'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { applyGuolingLinkage, commitGuolingOffice, retainScheduleMembers } from '../../../core/v2/guolingLinkage'
import { materialRevision } from '../../../core/v2/glxTransfer'
import { isBinaryAsset, modelToProjectData } from '../../../core/v2/glxDocumentModel'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import type { ProjectData, ProjectSessionPort } from '../../../core/v2/guolingProject'
import { pathKey } from '../../../core/v2/projectPaths'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { GlxExternalCommand, GlxExternalDecision, GlxExternalResult } from '../../../shared/workbench/glxExternal'
import type { DocumentHostService } from '../DocumentHostService'
import { uiDocumentSnapshot } from '../uiDocumentSnapshot'
import { createGlxProjectSession } from './GlxV2ProjectAdapter'
import { originals, prepareExternalMerge, type MergedBooks, type Originals } from './glxExternalMerge'
import { checkCaches, checkedWorkbookMerge } from './keyedWorkbookMerge'
import { existingExternalSessions, externalSessions, type ExternalState } from './glxExternalSession'

export function decodeExternalFile(path: string, bytes: Uint8Array) {
  if (!isBinaryAsset(path, bytes)) {
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { /* Keep unknown encodings as opaque originals. */ }
  }
  return bytes
}

export function compareExternal(state: ExternalState, snapshot: DocumentSnapshot, incoming: Originals) {
  const { sourcePath, sessionId } = state.info
  const plan = prepareExternalMerge({ sessionId, sourcePath, project: modelToProjectData(snapshot.model),
    revision: snapshot.revision, base: state.base, incoming })
  state.pending = plan.review.items.length ? { incoming, plan } : undefined
  state.info.pending = plan.review.items.length
  state.info.message = plan.review.items.find(row => row.kind === 'conflict')?.reason ??
    (state.info.pending ? '等待核对外部修改' : '没有未采用的更新')
  return plan.review
}

// Project all accepted changes on a detached draft. The live document gets
// exactly one CAS history entry even when several linked originals change.
async function projectLinkedFiles(previous: ProjectData, next: ProjectData, mergedBooks: MergedBooks, notices: string[]) {
  retainScheduleMembers(previous, next)
  // parseProject resolved each group to the actual spelling in the returned
  // package. The same workbook may have had a different case in the local one.
  const prior = new Map(Object.entries(previous.files).map(([path, file]) => [pathKey(path), file]))
  const schedules = new Set(next.bindings.scheduleGroups?.map(group => group.path))
  const touched = new Set([
    ...next.bindings.links.flatMap(link => [link.from.path, link.to.path]),
    ...schedules,
  ])
  const paths = [...new Set([...touched, ...mergedBooks.keys()])].filter(path =>
    /\.(xlsx|docx|pptx)$/i.test(path) && !isDeepStrictEqual(prior.get(pathKey(path)), next.files[path]))
  if (!paths.length) return next
  const { projectEmbeddedWorkbookOffThread: workbook, projectEmbeddedOfficeOffThread: office } = await import('../office/officeContentWorker.js')
  const staging: ProjectSessionPort = { revision: 0, snapshot: () => next, commit(data) { next = data; return 0 } }
  for (const path of paths.sort((a, b) => Number(/\.xlsx$/i.test(b)) - Number(/\.xlsx$/i.test(a)))) {
    const bytes = next.files[path]
    if (!(bytes instanceof Uint8Array)) throw new Error('关联原件已不存在：' + path)
    const source = { id: path, bytes, name: path.split('/').at(-1) }
    if (/\.xlsx$/i.test(path)) {
      // Only a merged workbook needs fresh formula caches. A plain original
      // continues to be transferred verbatim.
      const prepared = await workbook(mergedBooks.has(path) ? { ...source, delivery: true } : source)
      const local = prior.get(pathKey(path))
      if (!mergedBooks.has(path) && prepared.cacheMismatches?.length) {
        const selected = next.bindings.links.filter(link => link.from.path === path)
        // Schedule groups retain their members after unlinking. Let applyGuolingLinkage
        // report missing members together with cache conflicts and safe candidates.
        if (!selected.some(link => link.from.keyColumn) && !schedules.has(path))
          checkCaches(prepared, selected, local instanceof Uint8Array ? local : bytes)
      }
      if (!touched.has(path)) {
        next.files[path] = prepared.snapshot.bytes
        continue
      }
      if (local instanceof Uint8Array) next.files[path] = local
      const linked = await applyGuolingLinkage(staging, { path, expectedRevision: 0, prepared }, { workbook, office })
      notices.push(...linked.notices)
    } else {
      const snapshot = await office({ ...source, format: /\.docx$/i.test(path) ? 'docx' : 'pptx' })
      await commitGuolingOffice(staging, next, 0, path, snapshot, office)
    }
  }
  return next
}

export async function applyExternal(owner: DocumentSession, state: ExternalState, snapshot: DocumentSnapshot,
  reviewId: string, decisions: GlxExternalDecision[], automatic = false) {
  const pending = state.pending
  if (!pending || pending.plan.review.reviewId !== reviewId || pending.plan.review.revision !== snapshot.revision)
    throw new Error('当前稿已变化，请重新对照。')
  const result = pending.plan.apply(decisions)
  const previous = modelToProjectData(snapshot.model)
  const notices: string[] = []
  for (const [path, { local, incoming, merge }] of result.mergedBooks) {
    const { projectEmbeddedWorkbookOffThread } = await import('../office/officeContentWorker.js')
    const links = result.project.bindings.links.filter(link => link.from.path === path)
    try { result.project.files[path] = await checkedWorkbookMerge(projectEmbeddedWorkbookOffThread, links, local, incoming, merge) }
    catch (error) {
      const item = pending.plan.review.items.find(row => row.path === path)!
      item.kind = 'conflict'
      item.suggested = 'defer'
      item.reason = error instanceof Error ? error.message : '工作簿合并冲突，已保留当前稿。'
      if (pending === state.pending) state.info.message = item.reason
      throw error
    }
  }
  const next = await projectLinkedFiles(previous, result.project, result.mergedBooks, notices)
  const assertActive = () => {
    if (externalSessions(owner).get(state.info.sessionId) !== state || pending !== state.pending
      || automatic && state.info.paused || owner.readIdentity().epoch !== snapshot.epoch) throw new Error('本次合回已取消。')
    if (owner.readIdentity().revision !== snapshot.revision) throw new Error('当前稿已变化，请重新对照。')
  }
  assertActive()
  if (!isDeepStrictEqual(previous, next)) {
    const session = createGlxProjectSession(owner, { actor: 'human', assertActive })
    await session.commit(next, snapshot.revision)
  }
  const current = await owner.drain()
  const accepted = { ...pending.incoming }
  for (const path of result.pending) {
    if (state.base && Object.hasOwn(state.base, path)) accepted[path] = state.base[path]!
    else delete accepted[path]
  }
  if (state.base || Object.keys(accepted).length) state.base = accepted
  if (state.info.linked && !state.initial && !result.pending.size) state.initial = accepted
  state.pending = undefined
  state.info.pending = 0
  state.info.message = ['已核对并保留当前稿', ...notices].join('；')
  if (result.pending.size) compareExternal(state, current, pending.incoming)
  return current
}

export async function followSource(owner: DocumentSession, state: ExternalState, saved?: DocumentSnapshot) {
  const { info, upstream } = state
  if (!info.linked || info.paused || !info.sourcePath || externalSessions(owner).get(info.sessionId) !== state) return
  const prior = state.following
  const operation = (async () => {
    try {
      await prior
      if (!info.linked || info.paused || state.pending || externalSessions(owner).get(info.sessionId) !== state) return
      let value: Originals[string] | undefined
      if (upstream) {
        if (!saved || saved.documentId !== upstream.documentId || saved.epoch !== upstream.epoch) return
        const source = modelToProjectData(saved.model)
        if (source.manifest.projectId !== upstream.projectId) throw new Error('来源工程已改变，请重新指定工作簿。')
        value = source.files[upstream.sourcePath]
      } else value = decodeExternalFile(info.sourcePath!, await readFile(info.origin))
      if (value === undefined) throw new Error('来源原件已移除，请重新选择。')
      const snapshot = await owner.drain()
      if (info.paused || state.pending || externalSessions(owner).get(info.sessionId) !== state) return
      const review = compareExternal(state, snapshot, { [info.sourcePath!]: value })
      if (review.items.length && review.items.every(row => row.suggested !== 'defer'))
        await applyExternal(owner, state, snapshot, review.reviewId, [], true)
    } catch (error) { info.message = error instanceof Error ? error.message : '关联更新失败，保留当前稿。' }
  })()
  state.following = operation
  try { await operation }
  finally { if (state.following === operation) state.following = undefined }
}

/** A downstream refresh must not change the result of a completed save. */
export async function afterExternalSave(host: DocumentHostService, snapshot: DocumentSnapshot) {
  try {
    let saved: DocumentSnapshot | undefined
    for (const identity of host.registry.listIdentities()) {
      const owner = host.registry.get(identity.documentId)
      if (!owner.glx || owner.documentId === snapshot.documentId) continue
      for (const state of existingExternalSessions(owner)) {
        if (!state.info.linked || state.info.paused) continue
        if (state.upstream?.documentId === snapshot.documentId) {
          if (!saved) {
            const model = host.registry.get(snapshot.documentId).readSavedModel()
            if (!model) return
            saved = { ...snapshot, model }
          }
          await followSource(owner, state, saved)
        } else if (!state.upstream && snapshot.binding.kind === 'file' && state.info.origin === snapshot.binding.path)
          await followSource(owner, state)
      }
    }
  } catch { /* The source save is already durable. The target may have been closed. */ }
}

export async function operateGlxExternal(window: BrowserWindow, host: DocumentHostService, owner: DocumentSession,
  snapshot: DocumentSnapshot, command: GlxExternalCommand): Promise<GlxExternalResult> {
  const sessions = externalSessions(owner)
  const result = (data: Partial<GlxExternalResult> = {}): GlxExternalResult =>
    ({ sessions: [...sessions.values()].map(state => ({ ...state.info, hasBaseline: !!state.initial })), ...data })
  if (command.action === 'inspect') {
    const upstreams: NonNullable<GlxExternalResult['upstreams']> = []
    for (const id of host.registry.listIdentities()) {
      if (id.documentId === owner.documentId) continue
      const source = host.registry.get(id.documentId)
      if (!source.glx) continue
      const project = modelToProjectData(source.read().model)
      for (const sourcePath of Object.keys(project.files)) {
        if (/\.(xlsx|docx|pptx)$/i.test(sourcePath)) upstreams.push({ documentId: id.documentId, epoch: id.epoch,
          sourcePath, title: project.manifest.title, dirty: id.dirty })
      }
    }
    return result({ upstreams })
  }
  if (command.action === 'apply') {
    const state = [...sessions.values()].find(item => item.pending?.plan.review.reviewId === command.reviewId)
    if (!state) throw new Error('找不到这次对照，请重新选择回件。')
    const current = await applyExternal(owner, state, snapshot, command.reviewId, command.decisions)
    return result({ snapshot: uiDocumentSnapshot(current), review: state.pending?.plan.review, message: state.info.message })
  }
  const state = 'sessionId' in command && command.sessionId ? sessions.get(command.sessionId) : undefined
  if ('sessionId' in command && command.sessionId && !state) throw new Error('本次外改会话已结束。')
  if (state && command.action === 'unlink') {
    state.stop?.()
    sessions.delete(state.info.sessionId)
    return result({ message: '已断开，工程内容保持不变。' })
  }
  if (state && (command.action === 'pause' || command.action === 'resume')) {
    state.info.paused = command.action === 'pause'
    return result({ message: state.info.paused ? '已暂停跟随，保留当前稿。' : '已恢复跟随后续保存。' })
  }
  if (state && (command.action === 'recover' || command.action === 'refresh' && state.pending)) {
    if (!state.pending) return result({ message: '没有待核对的回件。' })
    return result({ review: compareExternal(state, snapshot, state.pending.incoming),
      message: command.action === 'refresh' ? '上次回件还未核对完毕，已保留，完成后可再次刷新。' : undefined })
  }
  if (state?.material && command.action === 'refresh') {
    const { request, key, projectId } = state.material
    const id = request.source.documentId
    const other = host.registry.has(id) && await host.registry.get(id).drain()
    if (!other || other.epoch !== request.source.epoch)
      throw new Error('取材的来源工程已关闭，当前副本仍可独立编辑。')
    const source = modelToProjectData(other.model)
    if (source.manifest.projectId !== projectId) throw new Error('来源工程已更换，请重新取材。')
    const current = modelToProjectData(snapshot.model)
    if (!Object.keys(current.files).some(p => p.startsWith('imports/' + key + '/')))
      throw new Error('本次取材已经撤销或原件均已移除。')
    const { originals, unassigned } = materialRevision(source, request, key)
    // Losing a placement or a dependency upstream does not delete an adopted file.
    const review = compareExternal(state, snapshot, { ...state.base, ...originals })
    const message = unassigned.size ? [...unassigned].join('、') + ' 出现新的范围外去向，已保留当前版本。请重新取材选择去向。' :
      review.items.length ? '已取得来源当前稿。确认后才会合入。' : '来源的已取用原件没有新改动。'
    return result({ review: review.items.length ? review : undefined, message })
  }
  const { externalFiles } = await import('./glxExternalFiles.js')
  return result(await externalFiles(window, host, owner, snapshot, command, state))
}
