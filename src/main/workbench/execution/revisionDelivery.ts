import path from 'node:path'
import type { DocumentRegistry } from '../../../core/documents/DocumentRegistry'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import type { AgentFileContext, AgentFileService } from '../../../core/tools/AgentFileTools'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { committedFact, currentExport, currentSave, exportFact, persistedFilePath, saveFact, savedFilePath, serviceToolOutcome, toolFailed } from '../../../core/tools/modelToolResult'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { SaveReceipt } from '../../../shared/workbench/toolPorts'
import { readDocumentFileVersion } from '../documentJournal'
import { sourceResourceDigest, sourceResourceFiles, sourceResourcesCurrent } from '../documentSourceResources'
import { referencedPageFiles, workflowFileSaves, type PageRun } from './effectivePageDraft'
import { isProductionWrite } from './executionOutcome'
import { deliveryConclusion, deliveryReuse } from './creationEntry'
import { htmlSourceInputs } from './ordinaryReply'
import { sourceVersionAt, sourceVersionKey, type SourcePreview } from './sourceContext'

type Version = NonNullable<ExecutionToolRecord['hostExpectedDocument']>
export type RevisionTarget = Version & {
  path: string; html: boolean; basis: DocumentSnapshot
  createdMembers?: ReadonlyMap<string, string>
  savedMembers?: { versions: ReadonlyMap<string, string>; historyStart: number; workspace?: true }
}
export type MovieDelivery = { mp4?: string; playback?: string; video: import('../../../shared/workbench/videoExport').VideoOptions }

type MovieTarget = Partial<MovieDelivery['video']> & { destination: string; duration: number }
export function movieDelivery(job: { mp4?: MovieTarget; playback?: MovieTarget }): MovieDelivery | undefined {
  const output = job.mp4 ?? job.playback
  if (!output) return
  const { destination: _, ...options } = output
  return { mp4: job.mp4?.destination, playback: job.playback?.destination,
    video: { width: 1920, height: 1080, fps: 30, audio: true, ...options } }
}

export type DeliveryRequest = { movie?: MovieDelivery; check?: unknown; destination?: string; reuseDestination?: boolean; finish?: boolean; note?: string }

/** An explicit offline entry can be a closed workspace page. Resolve it
 * before applying the batch, without selecting a tab or changing the
 * author's edit basis. The normal grant and delivery checks still apply. */
export async function workspaceRevisionTarget(entry: string, record: ExecutionRunRecord,
  host: { files?: AgentFileService; registry: DocumentRegistry; gateway: DocumentToolGateway },
  access: AgentFileContext): Promise<RevisionTarget | undefined> {
  const filename = path.resolve(access.workspaceRoot, entry)
  if (!host.files?.pageSource || access.permission === 'read-only' || !isInsideRoot(access.workspaceRoot, filename)
    || !/\.html?$/i.test(filename)) return
  access.assertActive?.()
  const opened = await host.files.pageSource(access, filename, true)
  const snapshot = await host.registry.findOpenFile(filename)?.drain()
  if (!snapshot || !isHtmlDocument(snapshot) || snapshot.binding.kind !== 'file' || snapshot.model.resources.glx
    || !sameWorkspacePath(snapshot.binding.path, filename) || sourceDocumentVersion(snapshot) !== opened.version) return
  const { documentId, epoch, revision } = snapshot
  const { resources, versions } = await htmlSourceInputs(record.input, snapshot, record.runId, snapshot.model.source, host)
  access.assertActive?.()
  if (!await host.gateway.attachRunDocument(record.runId, documentId, true)) return
  return { documentId, epoch, revision, path: snapshot.binding.path, html: true,
    basis: { ...snapshot, model: { ...snapshot.model, resources } },
    savedMembers: { versions: versions ?? new Map(), historyStart: record.tools.length, workspace: true } }
}

/** Continue from the single-page review's actual saved revision. An open
 * page or a fresh read cannot replace that save as the delivery basis. */
export function reviewedPageTarget(record: PageRun, basis: DocumentSnapshot, saveCallId: string): RevisionTarget | undefined {
  const { documentId, epoch, revision, binding } = basis
  const index = record.tools.findIndex(t => t.callId === saveCallId && t.call.name === 'file.save' && t.state === 'returned')
  const save = record.tools[index]
  const fact = save && saveFact(save.call.name, save.result)
  if (!fact || !currentSave(fact) || basis.dirty || binding.kind !== 'file' || !fact.fileVersion
    || fact.documentId !== documentId || fact.epoch !== epoch || fact.savedRevision !== revision
    || !sameWorkspacePath(binding.path, fact.path) || fact.fileVersion !== binding.version) return
  return { documentId, epoch, revision, path: binding.path, html: true, basis,
    savedMembers: { versions: new Map(), historyStart: index + 1 } }
}

/** A workflow publication and a direct create carry their original disk
 * versions on different receipts. A later file read cannot supply either. */
function pageCreations(record: PageRun, entryOnly = false) {
  const published = new Set(workflowFileSaves(record, entryOnly))
  // html.create writes the author's page through one host child operation.
  const pageWrites = new Map(record.tools.filter(t => !t.origin && t.call.name === 'html.create'
    && t.state === 'returned' && t.result?.kind === 'read').map(t => [t.callId + ':write', t.requestId]))
  const receipts = []
  for (const tool of record.tools) {
    if (tool.state !== 'returned' || tool.result?.kind !== 'read') continue
    const direct = tool.call.name === 'file.write' && (tool.call.input as { mode?: string } | null)?.mode === 'create'
      && (!tool.origin || tool.origin === 'host' && pageWrites.get(tool.callId) === tool.requestId || isProductionWrite(record, tool))
    if (!direct && !published.has(tool)) continue
    const file = savedFilePath(tool)
    const data = tool.result.data as { afterVersion?: string; version?: string } | null
    const version = direct ? data?.afterVersion : data?.version
    if (file && typeof version === 'string' && version.startsWith('sha256:')) receipts.push({ tool, file, version })
  }
  return receipts
}

export function createdPageWrites(target: RevisionTarget, record: PageRun) {
  const base = path.dirname(target.path)
  const written = new Map<string, string>()
  for (const { file, version } of pageCreations(record)) {
    if (path.relative(file, target.path) && isInsideRoot(base, file))
      written.set(file, sourceVersionAt(target.savedMembers?.versions, file) ?? version)
  }
  return written
}

/** Resolve actual links after edits, without using the observed versions as
 * edit or save authority. Unrelated writes never enter the delivery. */
export async function createdPageMembers(target: RevisionTarget, record: PageRun,
  registry: DocumentRegistry, read: (file: string) => Promise<string | undefined> | undefined, refused: string[] = []) {
  if (!target.html) return new Map<string, string>()
  const written = createdPageWrites(target, record)
  if (!written.size && !refused.length) return written
  const base = path.dirname(target.path)
  const entry = registry.findOpenFile(target.path)?.read()
  if (!entry || entry.documentId !== target.documentId || entry.epoch !== target.epoch) return
  const { linked, complete } = await referencedPageFiles(entry.model.source, base, read, [...written.keys(), ...refused])
  if (refused.length) {
    // A missing link in the edited page alone cannot prove independence.
    // Follow the author's original snapshot with its own retained resources.
    if (!complete || refused.some(file => linked.has(file))) return
    const before = await referencedPageFiles(target.basis.model.source, base, () => undefined, refused, false,
      sourceResourceFiles(target.basis.model.resources))
    if (!before.complete || before.linked.size) return
  }
  for (const file of written.keys()) if (!linked.has(file)) written.delete(file)
  return written
}

// Pick a candidate only from this run's receipts. This is not overwrite
// authority: the delivery service checks the actual publication and source.
export function previousDestination(target: Pick<RevisionTarget, 'documentId' | 'epoch'>, record: PageRun) {
  let previous: string | undefined
  for (const tool of record.tools) {
    const output = exportFact(tool.call.name, tool.result)
    if (tool.state !== 'returned' || !output?.path || !currentExport(output) || output.format !== 'html-offline'
      || output.documentId !== target.documentId || output.epoch !== target.epoch) continue
    if (previous && !sameWorkspacePath(previous, output.path)) return
    previous = output.path
  }
  return previous
}

/** A separate export has no save of its own. Report only writes in this run
 * that match the entry or a dependency at the version selected for export. */
export function priorPageSaves(record: PageRun, target: RevisionTarget, entry: Version,
  members: ReadonlyMap<string, string> | undefined) {
  const files = new Set<string>()
  for (const tool of record.tools) {
    if (tool.state !== 'returned' || tool.result?.kind !== 'read') continue
    const file = persistedFilePath(tool)
    if (!file) continue
    const fact = saveFact(tool.call.name, tool.result)
    const version = fact?.savedRevision !== undefined
      ? sourceDocumentVersion({ ...fact, revision: fact.savedRevision })
      : (tool.result.data as { afterVersion?: string }).afterVersion
    if (!version) continue
    if (sameWorkspacePath(file, target.path)) {
      if (version === sourceDocumentVersion(entry) || target.basis.binding.kind === 'file' && !target.basis.dirty
        && target.basis.revision === entry.revision && version === 'sha256:' + target.basis.binding.version) files.add(file)
    } else if (sourceVersionAt(members, file) === version) files.add(file)
  }
  return [...files]
}

export async function prepareRevisionDelivery(target: RevisionTarget, members: ReadonlyMap<string, string> | undefined,
  calls: readonly ExecutionToolRecord[], registry: DocumentRegistry, record: PageRun,
  root: string, read: (file: string) => Promise<string | undefined> | undefined, sources?: ReadonlyMap<string, SourcePreview>) {
  const refused = new Map<ExecutionToolRecord, string>()
  const intent = calls.find(tool => tool.revisionDelivery)?.revisionDelivery
  const destination = intent?.reuseDestination ? previousDestination(target, record) : intent?.destination
  if (target.html) for (const tool of calls) {
    if (tool.revisionDelivery || tool.call.name !== 'file.write' || (tool.call.input as { mode?: string })?.mode !== 'create'
      || tool.state !== 'returned' || tool.notInvokedReason || tool.effectPaths?.length !== 1) continue
    const refusedCreate = tool.result?.kind === 'error'
      ? ['file-tool-failed', 'user-denied'].includes(tool.result.code)
      : tool.result?.kind === 'read' && (tool.result.data as { saved?: boolean })?.saved === false
        && serviceToolOutcome(tool.call.name, tool.result)?.status === 'failed'
    if (!refusedCreate) continue
    const file = tool.effectPaths[0]!
    if (!path.isAbsolute(file) || sameWorkspacePath(file, target.path)
      || destination && sameWorkspacePath(file, path.resolve(root, destination))
      || [...members?.keys() ?? [], ...target.savedMembers?.versions.keys() ?? []].some(key => sameWorkspacePath(file, key))) return
    refused.set(tool, file)
  }
  const linked = await createdPageMembers(target, record, registry, read, [...refused.values()])
  if (!linked) return
  if (destination && [target.path, ...linked.keys()].some(file => sameWorkspacePath(file, path.resolve(root, destination)))) return
  if (target.createdMembers) target.createdMembers = linked
  const plan = revisionReceipts(target, members, refused.size ? calls.filter(tool => !refused.has(tool)) : calls, registry, record, linked, sources)
  if (plan) return { ...plan, destination }
}

// Delivery belongs to the patch that requested it, never to its position.
// The operations themselves retain their ordinary per-file permission checks.
export function revisionRequest(input: object, target: RevisionTarget, tools: ModelToolDefinition[],
  root: string, members: ReadonlyMap<string, string> | undefined, canDeliver: boolean, interactive: boolean) {
  members = target.createdMembers ?? target.savedMembers?.versions ?? members
  const { deliver, destination, reuseDestination, check, finish, note, ...edit } = input as {
    deliver: unknown; destination?: string; reuseDestination?: boolean; check?: unknown; finish?: unknown; note?: unknown; path?: string; target?: string; source?: string
  }
  if (typeof deliver !== 'boolean') throw new Error('deliver 只接受布尔值。')
  const conclusion = deliveryConclusion(finish, note)
  if (!deliver && conclusion.finish) throw new Error('补丁收尾需同时选择 deliver:true。')
  if (check !== undefined && !(deliver && interactive && target.html && tools.some(t => t.name === 'view.check')))
    throw new Error('随补丁提交的 check 只适用于可交互网页的 deliver:true。')
  const reuse = deliveryReuse(reuseDestination, destination)
  if ((reuse || destination !== undefined) && !(deliver && target.html && tools.some(t => t.name === 'document.export')
    && (reuse || typeof destination === 'string' && /\.html?$/i.test(destination)
    && path.relative(target.path, path.resolve(root, destination)) && !sourceVersionAt(members, path.resolve(root, destination)))))
    throw new Error('导出需有独立网页权限、deliver:true 和独立于源码的 HTML 目标。')
  if (!deliver) return { edit }
  if (!canDeliver || 'project' in edit || edit.source && edit.source !== 'workspace'
    || edit.path !== undefined && path.relative(target.path, path.resolve(root, edit.path))
      && !sourceVersionAt(members, path.resolve(root, edit.path)))
    throw new Error('仅能在可交付的当前稿或关联文件的补丁上请求交付。')
  if (!edit.target && !edit.path) edit.path = target.path
  return { edit, delivery: { check, destination, ...(reuse && { reuseDestination: true }), ...conclusion } }
}

// Clean HTML may have absorbed one or more disk writes between model turns.
// Prove each transition from document history, including intermediate frames:
// matching the final text alone would also admit a manual edit followed by undo.
function onlyDependencyRefreshes(target: RevisionTarget, session: DocumentSession,
  writes: ReadonlyMap<string, readonly string[]>, supplied: (file: string, bytes: Uint8Array) => boolean, through?: number) {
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
      // An edit can drop an import or background URL. A smaller resource
      // set alone neither proves nor invalidates a refresh. A surviving
      // file still has to advance through a confirmed write below.
      let changed = false
      for (const [name, current] of next) {
        const bytes = prior.get(name)
        if (bytes && Buffer.compare(bytes, current) === 0) continue
        const file = sourceVersionKey(remaining, path.resolve(root, name)), chain = remaining.get(file)
        // A newly added script can pull in an original the author was given.
        // It is evidence for this refresh only, never a write or save grant.
        if (!bytes && !chain && supplied(file, current)) continue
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
  calls: readonly ExecutionToolRecord[], registry: DocumentRegistry, record: PageRun,
  linked = target.createdMembers, sources?: ReadonlyMap<string, SourcePreview>) {
  const history = record.tools
  const entry = { documentId: target.documentId, epoch: target.epoch, revision: target.revision }
  const pending = new Map<string, { expected: Version; file: string; beforeDiskVersion: string }>()
  const versions = new Map(target.createdMembers ?? target.savedMembers?.versions ?? members)
  const writes = new Map<string, string[]>()
  const attached = new Map<string, string>()
  function supplied(file: string, bytes: Uint8Array) {
    const source = sourceVersionAt(sources, file)
    if (!source || source.sampled) return false
    const version = source.referenceVersion ?? source.version
    const snapshot = registry.findOpenFile(file)?.read()
    if (snapshot) {
      if (sourceDocumentVersion(snapshot) !== version || snapshot.binding.kind !== 'file'
        || !sameWorkspacePath(snapshot.binding.path, file) || !Buffer.from(snapshot.model.source).equals(bytes)) return false
    } else if (version !== 'sha256:' + sourceResourceDigest(bytes)) return false
    attached.set(file, version)
    return true
  }
  if (linked?.size) {
    // A page may have loaded before its first script existed. An external
    // refresh can consume that exact creation, never a newly discovered file.
    const base = path.dirname(target.path)
    const held = sourceResourceFiles(target.basis.model.resources)
    for (const [file, version] of linked) {
      if (!sourceVersionAt(versions, file)) versions.set(file, version)
      if (!held.has(path.relative(base, file).split(path.sep).join('/')) && version.startsWith('sha256:'))
        writes.set(file, ['', version])
    }
  }
  // Document revisions identify editor drafts. Only persisted byte versions
  // can explain a refresh of the entry's on-disk dependencies.
  function diskWrite(file: string, prior: string, next: string) {
    if (prior === next) return
    file = sourceVersionKey(writes, file)
    const chain = writes.get(file) ?? [prior]
    chain.push(next)
    writes.set(file, chain)
  }
  function advance(file: string, prior: string | undefined, next: string, beforeDiskVersion?: string) {
    if (!prior) return false
    file = sourceVersionKey(versions, file)
    if (!versions.has(file)) return false
    if (versions.get(file) !== prior) {
      // Opening a tracked script replaces its disk version with a
      // document identity. A later hand edit must not become the new base.
      const id = registry.findOpenFile(file)?.readIdentity()
      if (!id || id.binding.kind !== 'file' || versions.get(file) !== 'sha256:' + (beforeDiskVersion ?? id.binding.version)
        || prior !== sourceDocumentVersion(id, 0)) return false
    }
    if (prior.startsWith('sha256:') && next.startsWith('sha256:')) diskWrite(file, prior, next)
    versions.set(file, next)
    return true
  }
  function memberSaved(fact: SaveReceipt, historical = false) {
    const member = pending.get(fact.documentId)
    if (!member || !sameWorkspacePath(fact.path, member.file) || !fact.fileVersion || !currentSave(fact)
      || fact.epoch !== member.expected.epoch || fact.savedRevision !== member.expected.revision) return false
    if (!historical) {
      const binding = registry.findOpenFile(member.file)?.readIdentity().binding
      if (binding?.kind !== 'file' || binding.version !== fact.fileVersion) return false
    }
    diskWrite(member.file, 'sha256:' + member.beforeDiskVersion, 'sha256:' + fact.fileVersion)
    pending.delete(fact.documentId)
    return true
  }
  function editedMember(file: string, version: string, edit: NonNullable<ReturnType<typeof committedFact>>, beforeDiskVersion?: string) {
    const id = registry.findOpenFile(file)?.readIdentity()
    if (!id || id.documentId !== edit.documentId || sourceDocumentVersion(id, edit.revision) !== version
      || id.binding.kind !== 'file' || !id.binding.version) return false
    if (beforeDiskVersion || id.dirty || !sourceVersionAt(linked, file)) pending.set(id.documentId, { file, beforeDiskVersion: beforeDiskVersion ?? id.binding.version,
      expected: { documentId: id.documentId, epoch: id.epoch, revision: edit.revision } })
    return true
  }
  function editedEntry(edit: NonNullable<ReturnType<typeof committedFact>>) {
    if (edit.beforeRevision !== entry.revision) {
      // A late dependency may have refreshed the preview *before* the first
      // author patch. Verify exactly that prefix, excluding the patch itself.
      const session = writes.size && entry.revision === target.revision && registry.findOpenFile(target.path)
      if (!session || !onlyDependencyRefreshes(target, session, writes, supplied, edit.beforeRevision)) return false
    }
    entry.revision = edit.revision
    return true
  }
  function editReceipt(tool: ExecutionToolRecord) {
    if (tool.result?.kind === 'document-operation') {
      // A handle patch has no file path. Use only the gateway's whole-entry
      // binding, never infer a save target from a selection or another handle.
      const [scope, other] = tool.effectTargets ?? []
      if (tool.state !== 'returned' || other || scope?.target.kind !== 'document'
        || scope.documentId !== entry.documentId || scope.epoch !== entry.epoch) return
    }
    return committedFact(tool.call.name, tool.result)
  }
  // An earlier patch may already have advanced the frozen page. Follow only
  // receipted edits that connect to that exact basis, never adopt a newer read.
  for (let i = target.savedMembers?.historyStart ?? 0; i < history.length; i++) {
    const call = history[i]!
    if (call === calls[0]) break
    if (call.call.name === 'file.save' && call.state === 'returned') {
      // The editor may have saved an open member since it was patched. Its
      // current binding no longer describes the bytes before that edit.
      const fact = saveFact(call.call.name, call.result)
      if (fact && pending.has(fact.documentId)) memberSaved(fact, true)
      continue
    }
    if (call.call.name !== 'file.patch' && call.call.name !== 'file.write') continue
    const edit = editReceipt(call)
    if (edit?.documentId === entry.documentId) editedEntry(edit)
    if (call.result?.kind !== 'read') continue
    const data = call.result.data as { path?: string; beforeVersion?: string; afterVersion?: string; beforeDiskVersion?: string }
    if (data?.path && data.afterVersion && advance(data.path, data.beforeVersion, data.afterVersion, data.beforeDiskVersion)
      && edit && !editedMember(data.path, data.afterVersion, edit, data.beforeDiskVersion)) return
  }
  // A previous save of an existing dependency can explain an entry refresh.
  // A previous edit alone cannot ask this batch to save it.
  for (const [id, member] of pending) if (!sourceVersionAt(linked, member.file)) pending.delete(id)
  const requested = calls.find(tool => tool.revisionDelivery)
  let creation: ExecutionToolRecord | undefined
  if (requested?.call.name === 'file.write') {
    // The entry may precede the request (a later script) or follow it. Only
    // the author's actual create receipt can settle the clean entry save.
    if (!target.html || target.basis.binding.kind !== 'file'
      || !requested.revisionDelivery?.destination && !requested.revisionDelivery?.reuseDestination
      || (requested.call.input as { mode?: string })?.mode !== 'create') return
    if (!target.savedMembers?.workspace) {
      const entryWrite = pageCreations(record, true).findLast(receipt => sameWorkspacePath(receipt.file, target.path))
      if (target.basis.dirty || !entryWrite || !target.savedMembers && entryWrite.version !== 'sha256:' + target.basis.binding.version) return
      creation = entryWrite.tool
    }
  }
  let before = target.revision
  for (const call of calls) {
    if (call.call.name !== 'file.patch' && call.call.name !== 'file.write') continue
    if (call.state !== 'returned' || call.notInvokedReason || !call.result || toolFailed(call.call.name, call.result)) return
    if (call === creation) continue
    const edit = editReceipt(call)
    if (edit?.documentId === entry.documentId) {
      // The bound single-page save can already cover this patch when the
      // same response also submitted a dependency. Do not advance it twice.
      if (target.savedMembers && edit.revision <= target.revision
        && history.slice(0, target.savedMembers.historyStart).includes(call)) continue
      // A patch may merge with a user's unrelated typing. Only the chain
      // from the supplied version is covered by this batch's save request.
      if (!editedEntry(edit)) return
      before = edit.beforeRevision
      continue
    }
    if (call.result?.kind !== 'read') return
    const data = call.result.data as { path?: string; beforeVersion?: string; afterVersion?: string; saved?: boolean }
    if (!data?.path || !data.afterVersion) return
    if (!edit && !data.saved) return
    const suppliedVersion = sourceVersionAt(versions, data.path)
    if (!suppliedVersion) {
      // A successful sibling outside the linked files keeps its own receipt.
      // The requesting patch itself must still be linked after all edits.
      if (!requested || call.revisionDelivery || !path.relative(target.path, data.path)) return
      continue
    }
    if (call.call.name === 'file.write' && (call.call.input as { mode?: string })?.mode === 'create') {
      if (!data.saved || sourceVersionAt(linked, data.path) !== data.afterVersion || suppliedVersion !== data.afterVersion) return
      continue
    }
    if (!advance(data.path, data.beforeVersion, data.afterVersion)) return
    if (edit && !editedMember(data.path, data.afterVersion, edit)) return
  }
  // A new dependency can carry the export choice in the same batch as a
  // patch to its entry. Only an unchanged entry can skip its own save.
  const entryCreated = !!creation && entry.revision === target.revision
  const exportCurrent = requested?.call.name === 'produce' && !!requested.revisionDelivery?.format
  const dependenciesOnly = target.html && entry.revision === target.revision && (entryCreated || exportCurrent || versions.size > 0)
  const { basis } = target
  // Naming a workspace entry to package its dependencies does not ask
  // to save unrelated user typing. Export that exact live draft instead.
  const preserveDraft = exportCurrent || !!target.savedMembers?.workspace && dependenciesOnly && basis.dirty
  if (!dependenciesOnly) {
    const current = registry.findOpenFile(target.path)?.readIdentity()
    if (!current || sourceDocumentVersion(current) !== sourceDocumentVersion(entry)) return
  }
  // Never silently export an unsaved edit to a different source file.
  // Open members need a patch receipt from this response or a continuous
  // author-only chain from a creation in this run.
  async function membersCurrent(read: (file: string) => Promise<string | undefined>, refreshEntry?: () => Promise<string | undefined>) {
    for (const [file, version] of attached) if (await read(file) !== version) return false
    for (const [file, version] of versions) {
      const observed = await read(file)
      const id = registry.findOpenFile(file)?.readIdentity()
      // A clean tab opened after the disk write still represents those bytes.
      if (observed !== version && !(id && !id.dirty && id.binding.kind === 'file'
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
      || current.binding.bindingVersion !== basis.binding.bindingVersion || current.dirty !== ((preserveDraft || !!refreshEntry) && basis.dirty)) return false
    if (!refreshEntry) return current.revision === entry.revision
    if (observed !== sourceDocumentVersion(current)) return false
    // Only advance once, after the whole set has been confirmed. The save,
    // export and review all use that exact revision from here on.
    if (current.revision !== entry.revision) {
      if (current.dirty || !onlyDependencyRefreshes(target, session, writes, supplied)) return false
      if (!pending.size) entry.revision = current.revision
    }
    return true
  }
  // A confirmed entry save settles its dependency refreshes too. Advance the
  // delivery basis and its history cursor together, leaving the author's read
  // basis intact. Never absorb an edit that raced the save receipt.
  function savedEntry(fact: SaveReceipt) {
    if (!target.html || fact.path !== target.path || !fact.fileVersion || pending.size
      || !currentSave(fact) || fact.documentId !== entry.documentId || fact.epoch !== entry.epoch
      || fact.savedRevision !== entry.revision) return
    const saved = registry.findOpenFile(target.path)?.read()
    if (!saved || saved.dirty || sourceDocumentVersion(saved) !== sourceDocumentVersion(entry)
      || saved.binding.kind !== 'file' || saved.binding.version !== fact.fileVersion
      || basis.binding.kind !== 'file' || saved.binding.bindingVersion !== basis.binding.bindingVersion) return
    target.basis = saved
    target.revision = saved.revision
    target.savedMembers = { versions, historyStart: history.length }
  }
  if (requested?.revisionDelivery) {
    if (preserveDraft) requested.revisionDelivery.preserveDraft = true
    const saveEntry = requested.call.name === 'file.write' && !entryCreated && !preserveDraft
    requested.revisionDelivery.members = [...pending.keys(), ...(saveEntry ? [entry.documentId] : [])]
  }
  return { entry, versions, entryCreated, preserveDraft, before, opened: [...pending.values()].map(member => member.expected), memberSaved, membersCurrent, savedEntry }
}
