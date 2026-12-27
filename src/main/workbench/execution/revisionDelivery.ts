import path from 'node:path'
import type { DocumentRegistry } from '../../../core/documents/DocumentRegistry'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { committedFact, savedFilePath } from '../../../core/tools/modelToolResult'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { SaveReceipt } from '../../../shared/workbench/toolPorts'
import { readDocumentFileVersion } from '../documentJournal'
import { sourceResourceDigest, sourceResourceFiles, sourceResourcesCurrent } from '../documentSourceResources'
import { analyzeHtmlResources } from '../htmlImport/htmlResourceAnalysis'
import { captureHtmlClosure } from '../htmlImport/readHtmlClosure'

type Version = NonNullable<ExecutionToolRecord['hostExpectedDocument']>
export type RevisionTarget = Version & {
  path: string; html: boolean; basis: DocumentSnapshot
  createdMembers?: ReadonlyMap<string, string>
  savedMembers?: { versions: ReadonlyMap<string, string>; historyStart: number }
}
export type DeliveryRequest = { check?: unknown; destination?: string }

/** A new work has no manuscript at dispatch. The same batch can still attach
 * a script to its page. Only an actual create receipt supplies a candidate. */
export function createdPageWrites(target: RevisionTarget, history: readonly ExecutionToolRecord[]) {
  const base = path.dirname(target.path)
  const written = new Map<string, string>()
  for (const tool of history) {
    if (tool.state !== 'returned' || tool.call.name !== 'file.write' || tool.result?.kind !== 'read'
      || (tool.call.input as { mode?: string } | null)?.mode !== 'create') continue
    const file = savedFilePath(tool)
    const version = (tool.result.data as { afterVersion?: string } | null)?.afterVersion
    if (file && path.relative(file, target.path) && isInsideRoot(base, file) && version?.startsWith('sha256:'))
      written.set(file, target.savedMembers?.versions.get(file) ?? version)
  }
  return written
}

/** Resolve actual links after edits, without using the observed versions as
 * edit or save authority. Unrelated writes never enter the delivery. */
export async function createdPageMembers(target: RevisionTarget, history: readonly ExecutionToolRecord[],
  registry: DocumentRegistry, read: (file: string) => Promise<string | undefined> | undefined) {
  const written = createdPageWrites(target, history)
  if (!written.size) return written
  const base = path.dirname(target.path)
  const entry = registry.findOpenFile(target.path)?.read()
  if (!entry || entry.documentId !== target.documentId || entry.epoch !== target.epoch) return new Map<string, string>()
  const { localReferences } = await captureHtmlClosure({
    html: entry.model.source, portableData: true, extractResources: analyzeHtmlResources,
    readRelative: async name => {
      const file = path.resolve(base, name)
      if (!isInsideRoot(base, file) || !/\.(?:css|[cm]?js|html?)$/i.test(name)) return
      const source = await read(file)
      return source === undefined ? undefined : new TextEncoder().encode(source)
    },
  })
  const members = new Map<string, string>()
  for (const name of localReferences) {
    const file = path.resolve(base, name), version = written.get(file)
    if (version) members.set(file, version)
  }
  return members
}

// Delivery belongs to the model's last patch, never to the text of a reply.
// The operations themselves retain their ordinary per-file permission checks.
export function revisionRequest(input: object, target: RevisionTarget, tools: ModelToolDefinition[],
  root: string, members: ReadonlyMap<string, string> | undefined, lastPatch: boolean, interactive: boolean) {
  members = target.createdMembers ?? members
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
  writes: ReadonlyMap<string, readonly string[]>, through?: number) {
  const root = path.dirname(target.path)
  // Preflight and the final entry save must both prove the complete history.
  const remaining = new Map(writes)
  try {
    const changes = session.committedChangesSince(target.revision).filter(change => through === undefined || change.result.revision <= through)
    if (through !== undefined && changes.at(-1)?.result.revision !== through) return false
    for (const { actor, before, after } of changes) {
      if (actor !== 'external' || !before || !after || before.source !== target.basis.model.source
        || after.source !== before.source || before.kind !== 'text' || after.kind !== 'text') return false
      const prior = sourceResourceFiles(before.resources), next = sourceResourceFiles(after.resources)
      if ([...prior.keys()].some(name => !next.has(name))) return false
      let changed = false
      for (const [name, current] of next) {
        const bytes = prior.get(name)
        if (bytes && Buffer.compare(bytes, current) === 0) continue
        const file = path.resolve(root, name), chain = remaining.get(file)
        if (!chain || chain[0] !== (bytes ? 'sha256:' + sourceResourceDigest(bytes) : '')) return false
        const index = chain.indexOf('sha256:' + sourceResourceDigest(current), 1)
        if (index < 1) return false
        remaining.set(file, chain.slice(index))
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
  const pending = new Map<string, { expected: Version; file: string; beforeDiskVersion: string }>()
  const versions = new Map(target.createdMembers ?? target.savedMembers?.versions ?? members)
  const writes = new Map<string, string[]>()
  if (target.createdMembers?.size) {
    // A page may have loaded before its first script existed. An external
    // refresh can consume that exact creation, never a newly discovered file.
    const base = path.dirname(target.path)
    const held = sourceResourceFiles(target.basis.model.resources)
    for (const [file, version] of versions) {
      if (!held.has(path.relative(base, file).split(path.sep).join('/')) && version.startsWith('sha256:'))
        writes.set(file, ['', version])
    }
  }
  // Document revisions identify editor drafts. Only persisted byte versions
  // can explain a refresh of the entry's on-disk dependencies.
  function diskWrite(file: string, prior: string, next: string) {
    if (prior === next) return
    const chain = writes.get(file) ?? [prior]
    chain.push(next)
    writes.set(file, chain)
  }
  function advance(file: string, prior: string | undefined, next: string) {
    if (!prior) return false
    if (versions.get(file) !== prior) {
      // Opening a just-written script replaces its disk version with a
      // document identity. A later hand edit must not become the new base.
      const id = target.createdMembers && registry.findOpenFile(file)?.readIdentity()
      if (!id || id.binding.kind !== 'file' || versions.get(file) !== 'sha256:' + id.binding.version
        || prior !== sourceDocumentVersion(id, 0)) return false
    }
    if (prior.startsWith('sha256:') && next.startsWith('sha256:')) diskWrite(file, prior, next)
    versions.set(file, next)
    return true
  }
  function memberSaved(fact: SaveReceipt) {
    const member = pending.get(fact.documentId)
    if (!member || fact.path !== member.file || !fact.fileVersion) return false
    const binding = registry.findOpenFile(member.file)?.readIdentity().binding
    if (binding?.kind !== 'file' || binding.version !== fact.fileVersion) return false
    diskWrite(member.file, 'sha256:' + member.beforeDiskVersion, 'sha256:' + fact.fileVersion)
    pending.delete(fact.documentId)
    return true
  }
  function editedMember(file: string, version: string, edit: NonNullable<ReturnType<typeof committedFact>>) {
    const id = registry.findOpenFile(file)?.readIdentity()
    if (!id || id.documentId !== edit.documentId || sourceDocumentVersion(id, edit.revision) !== version
      || id.binding.kind !== 'file' || !id.binding.version) return false
    if (id.dirty || !target.createdMembers) pending.set(id.documentId, { file, beforeDiskVersion: id.binding.version,
      expected: { documentId: id.documentId, epoch: id.epoch, revision: edit.revision } })
    return true
  }
  function editedEntry(edit: NonNullable<ReturnType<typeof committedFact>>) {
    if (edit.beforeRevision !== entry.revision) {
      // A late dependency may have refreshed the preview *before* the first
      // author patch. Verify exactly that prefix, excluding the patch itself.
      const session = target.createdMembers && entry.revision === target.revision && registry.findOpenFile(target.path)
      if (!session || !onlyDependencyRefreshes(target, session, writes, edit.beforeRevision)) return false
    }
    entry.revision = edit.revision
    return true
  }
  function editReceipt(tool: ExecutionToolRecord) {
    if (tool.result?.kind === 'document-operation') {
      // A handle patch has no file path. Use only the gateway's whole-entry
      // binding, never infer a save target from a selection or another handle.
      const [scope, other] = tool.effectTargets ?? []
      if (tool.call.name !== 'file.patch' || tool.state !== 'returned' || other || scope?.target.kind !== 'document'
        || scope.documentId !== entry.documentId || scope.epoch !== entry.epoch) return
    }
    return committedFact(tool.call.name, tool.result)
  }
  // An earlier patch may already have advanced the frozen page. Follow only
  // receipted edits that connect to that exact basis, never adopt a newer read.
  for (let i = target.savedMembers?.historyStart ?? 0; i < history.length; i++) {
    const call = history[i]!
    if (call === calls[0]) break
    if (call.call.name !== 'file.patch' && !(target.createdMembers && call.call.name === 'file.write')) continue
    const edit = editReceipt(call)
    if (edit?.documentId === entry.documentId) editedEntry(edit)
    if (call.result?.kind !== 'read') continue
    const data = call.result.data as { path?: string; beforeVersion?: string; afterVersion?: string }
    if (data?.path && data.afterVersion && advance(data.path, data.beforeVersion, data.afterVersion)
      && target.createdMembers && edit && !editedMember(data.path, data.afterVersion, edit)) return
  }
  let before = target.revision
  for (const call of calls) {
    if (call.call.name !== 'file.patch') return
    const edit = editReceipt(call)
    if (edit?.documentId === entry.documentId) {
      // A patch may merge with a user's unrelated typing. Only the chain
      // from the supplied version is covered by this batch's save request.
      if (!editedEntry(edit)) return
      before = edit.beforeRevision
      continue
    }
    if (call.result?.kind !== 'read') return
    const data = call.result.data as { path?: string; beforeVersion?: string; afterVersion?: string; saved?: boolean }
    if (!data?.path || !versions.has(data.path) || !data.afterVersion) return
    if (!edit && !data.saved) return
    if (!advance(data.path, data.beforeVersion, data.afterVersion)) return
    if (edit && !editedMember(data.path, data.afterVersion, edit)) return
  }
  const dependenciesOnly = target.html && entry.revision === target.revision && versions.size > 0
  const { basis } = target
  if (!dependenciesOnly) {
    const current = registry.findOpenFile(target.path)?.readIdentity()
    if (!current || sourceDocumentVersion(current) !== sourceDocumentVersion(entry)) return
  }
  // Never silently export an unsaved edit to a different source file.
  // Open members need a patch receipt from this response or a continuous
  // author-only chain from a creation in this run.
  async function membersCurrent(read: (file: string) => Promise<string | undefined>, refreshEntry?: () => Promise<string | undefined>) {
    for (const [file, version] of versions) {
      const observed = await read(file)
      const id = registry.findOpenFile(file)?.readIdentity()
      if (observed !== version && !(target.createdMembers && id && !id.dirty && id.binding.kind === 'file'
        && version === 'sha256:' + id.binding.version && observed === sourceDocumentVersion(id))) return false
      if (!id) continue
      const member = pending.get(id.documentId)
      if (id.dirty && !member || sourceDocumentVersion(id) !== observed || id.binding.kind !== 'file'
        || member && id.binding.version !== member.beforeDiskVersion
        || await readDocumentFileVersion(file, id.kind).catch(() => undefined) !== id.binding.version) return false
    }
    if (!dependenciesOnly) return true
    if (!await sourceResourcesCurrent(path.dirname(target.path), basis.model.resources, versions)) return false
    const disk = await readDocumentFileVersion(target.path, basis.model.kind).catch(() => undefined)
    if (basis.binding.kind !== 'file' || !disk || refreshEntry && disk !== basis.binding.version) return false
    // Flush pending editor input before saving any member. Only refresh clean
    // resources once all member writes have their disk receipts.
    const refresh = !pending.size && !basis.dirty && writes.size > 0
    const observed = refreshEntry && (refresh ? await refreshEntry() : await read(target.path))
    const session = registry.findOpenFile(target.path)
    const current = session?.readIdentity()
    if (!session || !current || current.documentId !== entry.documentId || current.epoch !== entry.epoch
      || current.binding.kind !== 'file' || current.binding.version !== disk
      || current.binding.bindingVersion !== basis.binding.bindingVersion || current.dirty !== (!!refreshEntry && basis.dirty)) return false
    if (!refreshEntry) return current.revision === entry.revision
    if (observed !== sourceDocumentVersion(current)) return false
    // Only advance once, after the whole set has been confirmed. The save,
    // export and review all use that exact revision from here on.
    if (current.revision !== entry.revision) {
      if (current.dirty || !onlyDependencyRefreshes(target, session, writes)) return false
      if (!pending.size) entry.revision = current.revision
    }
    return true
  }
  // A confirmed entry save settles its dependency refreshes too. Advance the
  // delivery basis and its history cursor together, leaving the author's read
  // basis intact. Never absorb an edit that raced the save receipt.
  function savedEntry(fact: SaveReceipt) {
    if (!target.html || !versions.size || fact.path !== target.path || !fact.fileVersion) return
    const saved = registry.findOpenFile(target.path)?.read()
    if (!saved || saved.dirty || sourceDocumentVersion(saved) !== sourceDocumentVersion(entry)
      || saved.binding.kind !== 'file' || saved.binding.version !== fact.fileVersion
      || basis.binding.kind !== 'file' || saved.binding.bindingVersion !== basis.binding.bindingVersion) return
    target.basis = saved
    target.revision = saved.revision
    target.savedMembers = { versions, historyStart: history.length }
  }
  return { entry, before, opened: [...pending.values()].map(member => member.expected), memberSaved, membersCurrent, savedEntry }
}
