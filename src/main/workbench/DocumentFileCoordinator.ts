import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DocumentBinding, DurableDocumentState } from '../../shared/workbench/document'
import type { DocumentRegistry } from '../../core/documents/DocumentRegistry'
import type { createDocumentJournal } from './documentJournal'
import type { WorkspaceAroundMutation, WorkspaceMutationAction } from './WorkspaceFiles'
import { fileEntryKey, refersToFileEntry } from './fileEntry'
import { FileAccessQueue } from './FileAccessQueue'
import { readDocumentFileVersion, readVersionedBinaryDocument } from './documentJournal'

type FileBinding = Extract<DocumentBinding, { kind: 'file' }>
interface BindingIntent { schemaVersion: 1; operationId: string; source: string; target?: string; kind: 'rename' | 'move' | 'trash'; action?: WorkspaceMutationAction;
  sourceIdentity?: string; targetIdentity?: string;
  entries: { documentId: string; before: FileBinding; after: DocumentBinding; fileIdentity?: string; fileVersion?: string | null; documentKind?: DurableDocumentState['model']['kind'] }[] }
const key = (filename: string) => process.platform === 'win32' ? path.resolve(filename).toLowerCase() : path.resolve(filename)
const exists = async (filename: string) => { try { await fs.lstat(filename); return true } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error } }
async function physicalIdentity(filename: string, exactName = false) {
  try {
    // After a case-only rename both spellings can still open the same file.
    if (exactName && await fs.realpath(filename) !== filename) return null
    const stat = await fs.lstat(filename, { bigint: true })
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}
const inside = (filename: string, parent: string) => { const relative = path.relative(key(parent), key(filename)); return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)) }

type MutationSource = WorkspaceMutationAction['sources'][number]
// Resolve old bindings before moving the file. Once moved, the old name can
// already belong to somebody else and must not be queried to infer a binding.
export async function captureSourceSpelling(source: MutationSource, filename: string): Promise<boolean> {
  if (filename === source.resolvedPath) return true
  if (!await refersToFileEntry(filename, source.resolvedPath)) return false
  const spellings = source.priorSpellings ??= []
  if (!spellings.includes(filename)) spellings.push(filename)
  return true
}

async function sourceBinding(source: MutationSource, binding: DocumentBinding): Promise<FileBinding | undefined> {
  if (binding.kind !== 'file') return
  if (source.kind === 'directory') return inside(binding.path, source.resolvedPath) ? binding : undefined
  if (await captureSourceSpelling(source, binding.path)) return { ...binding, path: source.resolvedPath }
}

/** Relocate an existing identity only through the exact formal file-operation source. */
export function relocatedDocumentPath(action: WorkspaceMutationAction, filename: string): string | undefined {
  if (action.kind !== 'rename' && action.kind !== 'move') return
  if (action.partialMoveFiles && !action.partialMoveFiles.includes(filename)) return
  const source = action.sources[0]
  if (!source) return
  if (source.kind === 'file' ? filename !== source.resolvedPath && !source.priorSpellings?.includes(filename)
    : !inside(filename, source.resolvedPath)) return
  if (!action.target) throw new Error('文件移动缺少正式目标')
  return source.kind === 'file' ? action.target.resolvedPath : path.join(action.target.resolvedPath, path.relative(source.resolvedPath, filename))
}

/** A small physical-move intent repairs binding journals if the process dies between document ACKs. */
export class DocumentFileCoordinator {
  private readonly access = new FileAccessQueue()
  private readonly relocationListeners = new Set<(action: WorkspaceMutationAction) => Promise<void>>()
  private readonly targetChecks = new Set<(action: WorkspaceMutationAction) => Promise<void>>()
  /** Acknowledged disk-write versions, not source bytes or another document authority. */
  private readonly sourceWrites = new Map<string, { bases: Set<string>; version: string }>()
  private readonly sourceWriteListeners = new Set<(filename: string) => void>()
  private needsRepair = true
  private readonly unresolved = new Map<string, { paths: string[]; documentIds: string[]; message: string }>()
  get recoveryIssues(): string[] { return [...this.unresolved.values()].map(value => value.message) }
  /** Only unresolved locations and their ancestors are reserved; unrelated files remain usable. */
  assertResolved(paths: readonly string[] = [], documentIds: readonly string[] = [], readOnly = false): void {
    for (const issue of this.unresolved.values()) if (!readOnly && !issue.paths.length && !issue.documentIds.length
      || documentIds.some(id => issue.documentIds.includes(id))
      || paths.some(filename => issue.paths.some(held => inside(filename, held) || inside(held, filename))))
      throw new Error(issue.message)
  }
  constructor(private readonly registry: DocumentRegistry, private readonly journal: ReturnType<typeof createDocumentJournal>, private readonly directory: string) {}

  subscribeRelocations(listener: (action: WorkspaceMutationAction) => Promise<void>): () => void {
    this.relocationListeners.add(listener)
    return () => { this.relocationListeners.delete(listener) }
  }
  subscribeTargetChecks(check: (action: WorkspaceMutationAction) => Promise<void>): () => void {
    this.targetChecks.add(check)
    return () => { this.targetChecks.delete(check) }
  }

  subscribeSourceWrites(listener: (filename: string) => void): () => void {
    this.sourceWriteListeners.add(listener)
    return () => { this.sourceWriteListeners.delete(listener) }
  }

  /** Called inside the successful source writer's file-operation lease. */
  acknowledgeSourceWrite(filename: string, beforeVersion: string, afterVersion: string): void {
    const normalize = (value: string) => value.replace(/^sha256:/, '')
    const before = normalize(beforeVersion), after = normalize(afterVersion)
    if (!/^[a-f0-9]{64}$/.test(before) || !/^[a-f0-9]{64}$/.test(after)) return
    const filenameKey = fileEntryKey(filename), previous = this.sourceWrites.get(filenameKey)
    const bases = previous?.version === before ? new Set(previous.bases) : new Set<string>()
    bases.add(before)
    this.sourceWrites.set(filenameKey, { bases, version: after })
    if (before !== after) for (const listener of this.sourceWriteListeners) {
      try { listener(filename) } catch { /* Observation cannot veto a completed write. */ }
    }
  }

  /** Save/copy already holds the file-access lease. Unknown external edits never replace held bytes. */
  async acknowledgedSource(filename: string, heldVersion: string): Promise<Uint8Array | undefined> {
    const written = this.sourceWrites.get(fileEntryKey(filename))
    if (!written?.bases.has(heldVersion.replace(/^sha256:/, ''))) return undefined
    try {
      const stat = await fs.lstat(filename)
      if (!stat.isFile() || stat.isSymbolicLink() || key(await fs.realpath(path.dirname(filename))) !== key(path.dirname(filename))) return undefined
      const current = await readVersionedBinaryDocument(filename)
      return current?.version === written.version ? current.bytes : undefined
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  async withFileAccess<T>(work: () => Promise<T>): Promise<T> {
    await this.repairBindings()
    return this.access.run(false, async () => {
      return work()
    })
  }
  withFileOperation<T>(work: () => Promise<T>): Promise<T> {
    return this.access.run(true, async () => {
      if (this.needsRepair || this.unresolved.size) { await this.repair(); this.needsRepair = false }
      this.assertResolved()
      this.needsRepair = true
      try { return await work() }
      finally { await this.repair(); this.needsRepair = false }
    })
  }

  private filename(operationId: string, source: string) { return path.join(this.directory, `${createHash('sha256').update(`${operationId}\0${source}`).digest('hex')}.json`) }
  private async record(filename: string, intent: BindingIntent) {
    await fs.mkdir(this.directory, { recursive: true })
    const temporary = `${filename}.${randomUUID()}.tmp`
    const handle = await fs.open(temporary, 'wx')
    try { await handle.writeFile(JSON.stringify(intent)); await handle.sync() } finally { await handle.close() }
    try { await fs.rename(temporary, filename) } catch (error) { await fs.rm(temporary, { force: true }); throw error }
  }
  private async states(source: MutationSource) {
    const states: (DurableDocumentState & { binding: FileBinding })[] = []
    for (const entry of await this.journal.listBindings()) {
      if (!await sourceBinding(source, entry.binding)) continue
      const state = await this.journal.recover(entry.documentId)
      if (!state) continue
      const binding = await sourceBinding(source, state.binding)
      if (binding) states.push({ ...state, binding })
    }
    return states
  }
  private destination(action: WorkspaceMutationAction, binding: FileBinding): DocumentBinding {
    if (action.kind === 'trash') return { kind: 'untitled', suggestedName: path.basename(binding.path) }
    const destination = relocatedDocumentPath(action, binding.path)
    if (!destination) throw new Error('文件移动缺少正式目标')
    return { ...binding, path: destination, bindingVersion: binding.bindingVersion + 1 }
  }

  readonly aroundMutation: WorkspaceAroundMutation = async (action, perform) => {
    const result = await this.coordinateMutation(action, perform)
    if (result.status !== 'success' || action.kind !== 'rename' && action.kind !== 'move' && action.kind !== 'trash') return result
    try {
      for (const listener of this.relocationListeners) await listener(action)
      if (action.sources[0]) await fs.rm(this.filename(action.operationId, action.sources[0].resolvedPath), { force: true })
      return result
    } catch (error) {
      // The physical move and document rebind already succeeded. Throwing here would
      // make WorkspaceFiles roll the file back after durable run bindings changed.
      return { ...result, status: 'partial', error: { code: 'saved-binding-update-failed',
        message: `文件已移动，但续作绑定持久化未完成：${error instanceof Error ? error.message : String(error)}` } }
    }
  }

  private readonly coordinateMutation: WorkspaceAroundMutation = async (action, perform) => {
    const paths = [...action.sources.map(source => source.resolvedPath), ...(action.target ? [action.target.resolvedPath] : [])]
    this.assertResolved(paths)
    await this.journal.assertAvailable(paths)
    if (action.kind === 'create-file' || action.kind === 'copy' || action.kind === 'rename' || action.kind === 'move')
      for (const check of this.targetChecks) await check(action)
    if (action.kind !== 'rename' && action.kind !== 'move' && action.kind !== 'trash') return perform()
    const source = action.sources[0]
    if (!source) throw new Error('文件操作缺少源句柄')
    // Existing entries keep the filesystem's own collision result. A vacant
    // name can still be reserved by an open draft whose original disappeared.
    if (source.kind === 'file' && action.target && this.registry.size && !await exists(action.target.resolvedPath)) {
      for (const { binding } of this.registry.listIdentities()) {
        if (binding.kind === 'file' && await refersToFileEntry(binding.path, action.target.resolvedPath, true))
          throw new Error('文件目标已由其他文档占用')
      }
    }
    const sourceIdentity = await physicalIdentity(source.resolvedPath)
    if (action.kind !== 'trash' && !sourceIdentity) throw new Error('文件移动源身份无法确认，文件未移动')
    const filename = this.filename(action.operationId, source.resolvedPath)
    const performRecorded = async (intent: BindingIntent) => {
      await this.record(filename, intent)
      const result = await perform()
      // Repair only a proven partial move, never re-infer it from which copy
      // happens to match the old content after an external save.
      if (result.status === 'partial' && action.partialMoveFiles?.length) await this.record(filename, intent)
      else if (result.status !== 'success' && (result.status !== 'partial' || action.partialMoveFiles))
        await fs.rm(filename, { force: true })
      return result
    }
    const affected = await this.states(source)
    const performWithoutBindings = async () => {
      if (action.kind === 'trash' || !sourceIdentity) return perform()
      const intent: BindingIntent = { schemaVersion: 1, operationId: action.operationId, source: source.resolvedPath,
        ...(action.target ? { target: action.target.resolvedPath } : {}), kind: action.kind as BindingIntent['kind'], action, sourceIdentity, entries: [] }
      const result = await performRecorded(intent)
      if (result.status === 'success' && intent.target) {
        try {
          const targetIdentity = await physicalIdentity(intent.target)
          if (!targetIdentity) throw new Error('目标身份无法确认')
          await this.record(filename, { ...intent, targetIdentity })
        } catch (error) {
          return { ...result, status: 'partial' as const, error: { code: 'saved-binding-update-failed',
            message: `文件已移动，但目标身份记录未完成：${error instanceof Error ? error.message : String(error)}` } }
        }
      }
      return result
    }
    if (!affected.length) return performWithoutBindings()
    const live = affected.map(state => state.documentId).filter(id => this.registry.has(id))
    const entries = await Promise.all(affected.map(async state => ({ documentId: state.documentId, before: state.binding,
      after: this.destination(action, state.binding), fileIdentity: await physicalIdentity(state.binding.path) ?? undefined,
      fileVersion: await readDocumentFileVersion(state.binding.path, state.model.kind), documentKind: state.model.kind })))
    const destinations = entries.flatMap(entry => [entry.before, ...(entry.after.kind === 'file' ? [entry.after] : [])])
    return this.registry.withFileBindings(live, destinations, async leases => {
      // Capture after any earlier save finished; do not erase an existing external-file conflict.
      for (const entry of [...entries]) {
        const current = leases.get(entry.documentId)?.read().binding
        if (current) {
          const binding = await sourceBinding(source, current)
          if (!binding) {
            entries.splice(entries.indexOf(entry), 1)
          } else { entry.before = binding; entry.after = this.destination(action, binding) }
        }
      }
      if (!entries.length) return performWithoutBindings()
      const intent: BindingIntent = { schemaVersion: 1, operationId: action.operationId, source: source.resolvedPath,
        ...(action.target ? { target: action.target.resolvedPath } : {}), kind: action.kind as BindingIntent['kind'], action, entries,
        ...(sourceIdentity ? { sourceIdentity } : {}) }
      const result = await performRecorded(intent)
      if (result.status !== 'success') return result
      // On a journal failure leave the intent in place. WorkspaceFiles rolls back
      // reversible movement; repairBindings follows the actual physical outcome.
      for (const entry of entries) {
        const lease = leases.get(entry.documentId)
        if (lease) await lease.rebind(entry.after)
        else {
          const state = await this.journal.recover(entry.documentId)
          if (state) await this.journal.append({ ...state, binding: entry.after, sequence: state.sequence + 1,
            ...(entry.after.kind === 'untitled' ? { savedRevision: null } : {}) })
        }
      }
      return result
    })
  }

  /** Does not move/delete user files or rerun a task; only repairs proven file bindings. */
  repairBindings(): Promise<void> {
    if (!this.needsRepair && !this.unresolved.size) return Promise.resolve()
    return this.access.run(true, async () => { if (this.needsRepair || this.unresolved.size) { await this.repair(); this.needsRepair = false } })
  }

  private async repair(): Promise<void> {
    let names: string[]
    try { names = await fs.readdir(this.directory) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    for (const filename of this.unresolved.keys()) if (!names.includes(path.basename(filename))) this.unresolved.delete(filename)
    for (const name of names.filter(value => /^[a-f0-9]{64}\.json$/.test(value))) {
      const filename = path.join(this.directory, name)
      let intent: BindingIntent | undefined
      try {
      intent = JSON.parse(await fs.readFile(filename, 'utf8')) as BindingIntent
      if (intent.schemaVersion !== 1 || !Array.isArray(intent.entries) || !path.isAbsolute(intent.source) ||
        !['rename', 'move', 'trash'].includes(intent.kind) || (intent.target !== undefined && !path.isAbsolute(intent.target))) throw new Error('文件绑定恢复记录无效')
      const pending = new Set<number>()
      const exactName = process.platform === 'win32' && intent.kind === 'rename' && intent.action?.sources[0]?.kind === 'file'
      const partial = intent.action?.partialMoveFiles
      const choices = await Promise.all(intent.entries.map(async entry => {
        if (partial) return partial.includes(entry.before.path) ? 'after' : 'before'
        const source = await physicalIdentity(entry.before.path, exactName)
        const target = entry.after.kind === 'file' ? await physicalIdentity(entry.after.path, exactName) : null
        const atSource = source !== null, atTarget = target !== null
        const sourceOriginal = atSource && source === entry.fileIdentity
        const targetOriginal = atTarget && target === entry.fileIdentity
        const versionMatches = async (filename: string) => entry.documentKind && entry.fileVersion != null && await readDocumentFileVersion(filename, entry.documentKind) === entry.fileVersion
        const sourceVersion = !sourceOriginal && !targetOriginal && atSource && await versionMatches(entry.before.path)
        const targetVersion = !sourceOriginal && !targetOriginal && atTarget && entry.after.kind === 'file' && await versionMatches(entry.after.path)
        const physical = sourceOriginal && !targetOriginal || sourceVersion && !targetVersion ? 'before' as const
          : targetOriginal && !sourceOriginal || targetVersion && !sourceVersion ? 'after' as const
            : atSource && atTarget || entry.fileIdentity && (atSource || atTarget) ? 'unknown' as const
              : atSource ? 'before' as const : intent!.kind === 'trash' || atTarget ? 'after' as const : 'unknown' as const
        return physical
      }))
      const live = intent.entries.map(entry => entry.documentId).filter(id => this.registry.has(id))
      const bindings = intent.entries.flatMap(entry => [entry.before, ...(entry.after.kind === 'file' ? [entry.after] : [])])
      await this.registry.withFileBindings(live, bindings, async leases => {
        for (const [index, entry] of intent!.entries.entries()) {
          const lease = leases.get(entry.documentId)
          const state = lease ? null : await this.journal.recover(entry.documentId)
          const current = lease?.read().binding ?? state?.binding
          const matches = (candidate: DocumentBinding) => current?.kind === candidate.kind && (candidate.kind === 'file'
            ? current.kind === 'file' && current.bindingVersion === candidate.bindingVersion && (current.path === candidate.path ||
              candidate === entry.before && intent!.action?.sources[0]?.priorSpellings?.includes(current.path))
            : current.kind === 'untitled' && current.suggestedName === candidate.suggestedName)
          if (!matches(entry.before) && !matches(entry.after)) continue // A later Save As owns this binding now.
          const choice = choices[index]!
          if (choice === 'unknown') { pending.add(index); continue } // Keep only still-owned unresolved bindings.
          const binding = choice === 'after' ? entry.after : entry.before
          if (lease) await lease.rebind(binding)
          else if (state) await this.journal.append({ ...state, binding, sequence: state.sequence + 1, ...(binding.kind === 'untitled' ? { savedRevision: null } : {}) })
        }
      })
      if (pending.size) throw new Error('文件位置尚未确认，已保留相关路径与恢复稿；其他文件可继续使用')
      let moved = partial ? partial.length > 0 : choices.includes('after')
      if (!partial && !intent.entries.length && intent.sourceIdentity && intent.target) {
        const sourceMatches = await physicalIdentity(intent.source, exactName) === intent.sourceIdentity
        const targetMatches = await physicalIdentity(intent.target, exactName) === (intent.targetIdentity ?? intent.sourceIdentity)
        if (sourceMatches === targetMatches) throw new Error('文件移动身份尚未确认，已保留相关路径与恢复稿')
        moved = targetMatches
      }
      if (intent.action && moved) {
        for (const listener of this.relocationListeners) await listener(intent.action)
      }
      await fs.rm(filename, { force: true }); this.unresolved.delete(filename)
      } catch (error) {
        const entries = Array.isArray(intent?.entries) ? intent.entries : []
        const paths = [intent?.source, intent?.target, ...entries.flatMap(entry => [entry?.before?.path, entry?.after?.kind === 'file' ? entry.after.path : undefined])]
          .filter((value): value is string => typeof value === 'string' && path.isAbsolute(value))
        this.unresolved.set(filename, { paths, documentIds: entries.map(entry => entry?.documentId).filter((value): value is string => typeof value === 'string'),
          message: `文件绑定恢复未完成：${paths.length ? paths.join('、') : path.basename(filename)}；${error instanceof Error ? error.message : '原记录保留'}` })
      }
    }
  }
}
