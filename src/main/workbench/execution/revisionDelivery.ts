import path from 'node:path'
import type { DocumentRegistry } from '../../../core/documents/DocumentRegistry'
import { committedFact } from '../../../core/tools/modelToolResult'
import { sourceDocumentVersion } from '../../../shared/workbench/document'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'

type Version = NonNullable<ExecutionToolRecord['hostExpectedDocument']>
export type RevisionTarget = Version & { path: string; html: boolean }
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

/** A path patch already persisted to disk needs no second save. For open
 * members only a successful operation on the supplied document grants a save.
 * An interrupted/failed batch never dispatches a dependent delivery. */
export function revisionReceipts(target: RevisionTarget, members: ReadonlyMap<string, string> | undefined,
  calls: readonly ExecutionToolRecord[], registry: DocumentRegistry, history: readonly ExecutionToolRecord[]) {
  const entry = { documentId: target.documentId, epoch: target.epoch, revision: target.revision }
  const opened = new Map<string, Version>()
  const versions = new Map(members)
  // An earlier patch may already have advanced the frozen page. Follow only
  // receipted edits that connect to that exact basis, never adopt a newer read.
  for (const call of history) {
    if (call === calls[0]) break
    if (call.call.name !== 'file.patch' || call.result?.kind !== 'read') continue
    const edit = committedFact(call.call.name, call.result)
    if (edit?.documentId === entry.documentId && edit.beforeRevision === entry.revision) entry.revision = edit.revision
    const data = call.result.data as { path?: string; beforeVersion?: string; afterVersion?: string }
    if (data?.path && data.beforeVersion && data.afterVersion && versions.get(data.path) === data.beforeVersion)
      versions.set(data.path, data.afterVersion)
  }
  let before = target.revision
  for (const call of calls) {
    if (call.call.name !== 'file.patch' || call.result?.kind !== 'read') return
    const data = call.result.data as { path?: string; afterVersion?: string; saved?: boolean }
    const edit = committedFact(call.call.name, call.result)
    if (edit?.documentId === entry.documentId) {
      before = edit.beforeRevision
      entry.revision = edit.revision
      continue
    }
    if (!data?.path || !members?.has(data.path) || !data.afterVersion) return
    if (!edit && !data.saved) return
    versions.set(data.path, data.afterVersion)
    if (edit) {
      const id = registry.findOpenFile(data.path)?.readIdentity()
      if (!id || id.documentId !== edit.documentId || sourceDocumentVersion(id, edit.revision) !== data.afterVersion) return
      opened.set(id.documentId, { documentId: id.documentId, epoch: id.epoch, revision: edit.revision })
    }
  }
  const current = registry.findOpenFile(target.path)?.readIdentity()
  if (!current || sourceDocumentVersion(current) !== sourceDocumentVersion(entry)) return
  // Never silently export an unsaved edit to a different source file.
  // Only a member patched in this response is included in the save request.
  async function membersCurrent(read: (file: string) => Promise<string | undefined>) {
    for (const [file, version] of versions) {
      const id = registry.findOpenFile(file)?.readIdentity()
      if (id ? (id.dirty && !opened.has(id.documentId)) || sourceDocumentVersion(id) !== version
        : await read(file) !== version) return false
    }
    return true
  }
  return { entry, before, opened: [...opened.values()], membersCurrent }
}
