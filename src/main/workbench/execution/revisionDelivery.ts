import path from 'node:path'
import type { DocumentRegistry } from '../../../core/documents/DocumentRegistry'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { committedFact } from '../../../core/tools/modelToolResult'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { readDocumentFileVersion } from '../documentJournal'
import { sourceResourceDigest, sourceResourceFiles, sourceResourcesCurrent } from '../documentSourceResources'

type Version = NonNullable<ExecutionToolRecord['hostExpectedDocument']>
export type RevisionTarget = Version & { path: string; html: boolean; basis: DocumentSnapshot }
export type DeliveryRequest = { check?: unknown; destination?: string }

// Delivery belongs to the model's last patch, never to the text of a reply.
// The operations themselves retain their ordinary per-file permission checks.
export function revisionRequest(input: object, target: RevisionTarget, tools: ModelToolDefinition[],
  root: string, members: ReadonlyMap<string, string> | undefined, lastPatch: boolean, interactive: boolean) {
  const { deliver, destination, check, ...edit } = input as {
    deliver: unknown; destination?: string; check?: unknown; path?: string; target?: string; source?: string
  }
  if (typeof deliver !== 'boolean') throw new Error('deliver 只接受布尔值。')
  if (check !== undefined && !(deliver && interactive && target.html && tools.some(t => t.name === 'view.check')))
    throw new Error('随补丁提交的 check 只适用于可交互网页的 deliver:true。')
  if (destination !== undefined && !(deliver && target.html && tools.some(t => t.name === 'document.export')
    && typeof destination === 'string' && /\.html?$/i.test(destination)
    && path.relative(target.path, path.resolve(root, destination)) && !members?.has(path.resolve(root, destination))))
    throw new Error('导出需有独立网页权限、deliver:true 和独立于源码的 HTML 目标。')
  if (!deliver) return { edit }
  if (!lastPatch || 'project' in edit || edit.source && edit.source !== 'workspace'
    || edit.path !== undefined && path.relative(target.path, path.resolve(root, edit.path))
      && !members?.has(path.resolve(root, edit.path)))
    throw new Error('仅在同批当前稿及其关联文件的最后一个 file.patch 上请求交付。')
  if (!edit.target && !edit.path) edit.path = target.path
  return { edit, delivery: { check, destination } }
}

// Clean HTML may have absorbed one or more disk writes between model turns.
// Prove each transition from document history, including intermediate frames:
// matching the final text alone would also admit a manual edit followed by undo.
function onlyDependencyRefreshes(target: RevisionTarget, session: DocumentSession,
  writes: Map<string, string[]>) {
  const root = path.dirname(target.path)
  try {
    const changes = session.committedChangesSince(target.revision)
    for (const { actor, before, after } of changes) {
      if (actor !== 'external' || !before || !after || before.source !== target.basis.model.source
        || after.source !== before.source || before.kind !== 'text' || after.kind !== 'text') return false
      const prior = sourceResourceFiles(before.resources), next = sourceResourceFiles(after.resources)
      if (prior.size !== next.size) return false
      let changed = false
      for (const [name, bytes] of prior) {
        const current = next.get(name)
        if (!current) return false
        if (Buffer.compare(bytes, current) === 0) continue
        const chain = writes.get(path.resolve(root, name))
        if (!chain || chain[0] !== 'sha256:' + sourceResourceDigest(bytes)) return false
        const index = chain.indexOf('sha256:' + sourceResourceDigest(current), 1)
        if (index < 1) return false
        chain.splice(0, index)
        changed = true
      }
      if (!changed) return false
    }
    return changes.length > 0
  } catch { return false } // No recoverable history, no promotion.
}

/** A path patch already persisted to disk needs no second save. For open
 * members only a successful operation on the supplied document grants a save.
 * An interrupted/failed batch never dispatches a dependent delivery. */
export function revisionReceipts(target: RevisionTarget, members: ReadonlyMap<string, string> | undefined,
  calls: readonly ExecutionToolRecord[], registry: DocumentRegistry, history: readonly ExecutionToolRecord[]) {
  const entry = { documentId: target.documentId, epoch: target.epoch, revision: target.revision }
  const opened = new Map<string, Version>()
  const versions = new Map(members)
  const writes = new Map<string, string[]>()
  function advance(file: string, prior: string | undefined, next: string) {
    if (!prior || versions.get(file) !== prior) return false
    if (prior !== next) {
      const chain = writes.get(file) ?? [prior]
      chain.push(next)
      writes.set(file, chain)
    }
    versions.set(file, next)
    return true
  }
  // An earlier patch may already have advanced the frozen page. Follow only
  // receipted edits that connect to that exact basis, never adopt a newer read.
  for (const call of history) {
    if (call === calls[0]) break
    if (call.call.name !== 'file.patch' || call.result?.kind !== 'read') continue
    const edit = committedFact(call.call.name, call.result)
    if (edit?.documentId === entry.documentId && edit.beforeRevision === entry.revision) entry.revision = edit.revision
    const data = call.result.data as { path?: string; beforeVersion?: string; afterVersion?: string }
    if (data?.path && data.afterVersion) advance(data.path, data.beforeVersion, data.afterVersion)
  }
  let before = target.revision
  for (const call of calls) {
    if (call.call.name !== 'file.patch' || call.result?.kind !== 'read') return
    const data = call.result.data as { path?: string; beforeVersion?: string; afterVersion?: string; saved?: boolean }
    const edit = committedFact(call.call.name, call.result)
    if (edit?.documentId === entry.documentId) {
      before = edit.beforeRevision
      entry.revision = edit.revision
      continue
    }
    if (!data?.path || !members?.has(data.path) || !data.afterVersion) return
    if (!edit && !data.saved) return
    if (!advance(data.path, data.beforeVersion, data.afterVersion)) return
    if (edit) {
      const id = registry.findOpenFile(data.path)?.readIdentity()
      if (!id || id.documentId !== edit.documentId || sourceDocumentVersion(id, edit.revision) !== data.afterVersion) return
      opened.set(id.documentId, { documentId: id.documentId, epoch: id.epoch, revision: edit.revision })
    }
  }
  const dependenciesOnly = target.html && entry.revision === target.revision && versions.size > 0
  const { basis } = target
  if (!dependenciesOnly) {
    const current = registry.findOpenFile(target.path)?.readIdentity()
    if (!current || sourceDocumentVersion(current) !== sourceDocumentVersion(entry)) return
  }
  // Never silently export an unsaved edit to a different source file.
  // Only a member patched in this response is included in the save request.
  async function membersCurrent(read: (file: string) => Promise<string | undefined>, refreshEntry?: () => Promise<string | undefined>) {
    for (const [file, version] of versions) {
      if (await read(file) !== version) return false
      const id = registry.findOpenFile(file)?.readIdentity()
      if (id && (id.dirty && !opened.has(id.documentId) || sourceDocumentVersion(id) !== version
        || id.binding.kind !== 'file' || await readDocumentFileVersion(file, id.kind).catch(() => undefined) !== id.binding.version)) return false
    }
    if (!dependenciesOnly) return true
    if (!await sourceResourcesCurrent(path.dirname(target.path), basis.model.resources, versions)) return false
    const disk = await readDocumentFileVersion(target.path, basis.model.kind).catch(() => undefined)
    if (basis.binding.kind !== 'file' || !disk || refreshEntry && disk !== basis.binding.version) return false
    // Settle the last disk patch through the same clean-source read used by
    // the editor. Otherwise its watcher can advance the revision during save.
    const refresh = refreshEntry && !basis.dirty && writes.size > 0
    const refreshed = refresh ? await refreshEntry() : undefined
    const session = registry.findOpenFile(target.path)
    const current = session?.readIdentity()
    if (!session || !current || current.documentId !== entry.documentId || current.epoch !== entry.epoch
      || current.binding.kind !== 'file' || current.binding.version !== disk
      || current.binding.bindingVersion !== basis.binding.bindingVersion || current.dirty !== (!!refreshEntry && basis.dirty)) return false
    if (!refreshEntry) return current.revision === entry.revision
    if (refresh && refreshed !== sourceDocumentVersion(current)) return false
    // Only advance once, after the whole set has been confirmed. The save,
    // export and review all use that exact revision from here on.
    if (current.revision !== entry.revision) {
      if (current.dirty || !onlyDependencyRefreshes(target, session, writes)) return false
      entry.revision = current.revision
    }
    return true
  }
  return { entry, before, opened: [...opened.values()], membersCurrent }
}
