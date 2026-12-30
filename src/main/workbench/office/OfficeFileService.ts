import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { UserFacingError } from '../../../shared/errors'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import type { WorkspaceOperationResult } from '../../../shared/workbench/workspaceFiles'
import { fileEntryKey } from '../fileEntry'
import { WorkspaceFilesError, validateWorkspaceEntryName } from '../WorkspaceFiles'
import { AgentFileOutcomeUnknown } from '../../../core/tools/AgentFileTools'
import { applyOfficeContentOffThread, applyOfficeFieldsOffThread, applyOfficeObjectEditOffThread, inspectOfficeContentOffThread, mergeOfficeDraftOffThread, prepareOfficeFileCandidateOffThread } from './officeContentWorker'
import type { OfficeExcelCell, OfficeFieldEdit } from '../../../shared/workbench/officeFields'
import type { OfficeCandidatePlan } from '../../../shared/workbench/officeCandidate'
import type { OfficeCardTarget } from '../../../shared/workbench/fileContext'
import { officeContentRequestSchema, type OfficeCalculation, type OfficeContentInspection, type OfficeContentRequest, type OfficeContentResult, type OfficeDiagnostic, type OfficeFormat, type OfficeHistoryEntry, type OfficeHistorySnapshot } from '../../../shared/workbench/officeFiles'
import type { OfficeObjectEdit } from '../../../shared/workbench/officeObjectEdit'
import type { WorkbookStructureEdit } from '../../../shared/workbench/workbookStructure'
import { xlsxAxisChange } from '../../../shared/workbench/xlsxReferenceSyntax'
import { validateOfficeCandidate } from './officeCandidate'
import { OfficeDraftMergeConflict } from './officeDraftMergeError'
import type { ArtifactHistoryMetadata, ArtifactHistorySnapshot, OfficeDraftRecovery } from '../FileArtifactHistory'
import { advanceOfficeDraft, appendWorkbookEdits, assertOfficeDraft, assertOfficeDraftSession, closeOfficeDraft, findOfficeDraft, mergedWorkbookEdits, retainsWorkbookSelection,
  OfficeDraftUpdatedError, officeDraftSession, openOfficeDraft, readOfficeDraftObservation, type OfficeDraft, type OfficeDraftChange } from './OfficeDrafts'

export interface OfficeFileContext {
  signal?: AbortSignal
  expectedVersion?: string
  /** Main retains the bytes read at this exact issued binding for an in-flight edit. */
  observedBytes?: Uint8Array
  /** The frozen selection for a confined edit, including a returned file candidate. */
  selection?: OfficeCardTarget['selection']
  /** Supplied by the frozen task owner; checked again at the physical commit. */
  assertActive?(): void
  /** Trusted entry point supplies actor/label; the format request cannot impersonate a human edit. */
  actor?: 'human' | 'ai'
  historyLabel?: string
  historyGroup?: string
  operationId?: string
}
export interface OfficeFileDestination {
  exclusive?: true
  workspaceId: string
  targetDirectoryId: string
  name: string
  operationId: string
}
export interface OfficeFileResult {
  status: 'saved' | 'draft'
  binding: FileArtifactBinding
  inspection: OfficeContentInspection
  diagnostics: OfficeDiagnostic[]
  calculation?: OfficeCalculation
  /** Computed by the package owner, never trusted from a model declaration. */
  changedParts?: string[]
  /** Main-only exact receipt snapshot. Never publish to the model or persist it as tool data. */
  observedBytes?: Uint8Array
  /** Whether this operation changed the staged bytes. */
  applied?: boolean
}
export interface OfficeFileHost {
  artifacts: {
    bind(path: string, selectedStamp?: string, published?: Uint8Array): Promise<FileArtifactBinding>
    read(binding: FileArtifactBinding, signal?: AbortSignal): Promise<Uint8Array>
    replace(binding: FileArtifactBinding, bytes: Uint8Array, signal?: AbortSignal, beforeCommit?: () => void, metadata?: ArtifactHistoryMetadata): Promise<FileArtifactBinding>
    saveCopy?(source: FileArtifactBinding, target: string, bytes: Uint8Array, overwrite?: FileArtifactBinding): Promise<FileArtifactBinding>
    history?(binding: FileArtifactBinding, signal?: AbortSignal, offset?: number): Promise<ArtifactHistorySnapshot>
    readHistoryAtOffset?(binding: FileArtifactBinding, offset: number, signal?: AbortSignal): Promise<Uint8Array>
    moveHistory?(binding: FileArtifactBinding, action: 'undo' | 'redo', signal?: AbortSignal, beforeCommit?: () => void): Promise<FileArtifactBinding>
    notifyOfficeDraft?(before: FileArtifactBinding, binding: FileArtifactBinding, officeDraftSave?: boolean): void
    nextOfficeDraftVersion?(): number
    readOfficeDraft?(binding: FileArtifactBinding): Promise<OfficeDraftRecovery | undefined>
    removeOfficeDraft?(binding: FileArtifactBinding): Promise<void>
  }
  files: {
    createFile(input: OfficeFileDestination & { format: 'file'; bytes: Uint8Array }, beforeCommit?: () => void): Promise<WorkspaceOperationResult>
  }
}

// A background cell read can finish after typing begins but before the editor
// submits its local input. Only recorded live refreshes may be reapplied by
// field id. Any other intervening change still requires the normal merge.
function liveChangesSince(draft: OfficeDraft, original: Uint8Array) {
  let cursor = draft.bytes
  const values: Record<string, string> = Object.create(null)
  const adoptedVersions: Record<string, string> = Object.create(null)
  const cells: Record<string, OfficeExcelCell> = Object.create(null)
  for (let i = draft.past.length - 1; i >= 0; --i) {
    const { before, after, liveRefresh } = draft.past[i]
    if (!liveRefresh || after !== cursor) return
    for (const [id, value] of Object.entries(liveRefresh.values)) {
      if (Object.hasOwn(values, id)) continue
      values[id] = value
      const version = liveRefresh.adoptedVersions?.[id]
      if (version) adoptedVersions[id] = version
      const cell = liveRefresh.cells?.[id]
      if (cell) cells[id] = cell
    }
    if (before === original) return { type: 'refresh' as const, values, adoptedVersions, cells }
    cursor = before
  }
}

/** Both the numeric id and the ZIP part can be recycled. Preserve a sheet's
 * original name and the operation that introduced it, even across grouped saves. */
function sheetOrigins(changes: ArtifactHistorySnapshot['sheetChanges'] = []) {
  const current = new Map<string, NonNullable<OfficeHistorySnapshot['sheetOrigins']>[number]>()
  let group: string | undefined, added = 0, shifted = 0, sheetHistoryBreak: string | undefined
  for (const { entry, workbookEdits } of changes) {
    if (entry.id !== group) { group = entry.id; added = shifted = 0 }
    if (workbookEdits === null) { current.clear(); sheetHistoryBreak = entry.id }
    for (const edit of workbookEdits ?? []) {
      if (edit.type === 'sheetAdd') {
        current.set(edit.name, { name: edit.name, original: edit.name, addedBy: entry.id + ':' + added++ })
      } else if (edit.type === 'sheetRename') {
        const origin = current.get(edit.sheet) ?? { original: edit.sheet }
        current.delete(edit.sheet)
        current.set(edit.name, { ...origin, name: edit.name })
      } else if (edit.type === 'sheetDelete') current.delete(edit.sheet)
      else if ('index' in edit) {
        const { sheet, ...shift } = xlsxAxisChange(edit)
        const origin = current.get(sheet) ?? { name: sheet, original: sheet }
        origin.shifts ??= []
        origin.shifts.push({ ...shift, id: entry.id + ':' + shifted++ })
        current.set(sheet, origin)
      }
    }
  }
  return { ...(current.size && { sheetOrigins: [...current.values()] }), ...(sheetHistoryBreak && { sheetHistoryBreak }) }
}

/** Authority resolves paths and issues bindings before this service. Format mechanics use the existing file writer. */
export class OfficeFileService {
  constructor(private readonly host: OfficeFileHost) {}
  private active(context: OfficeFileContext): void { context.signal?.throwIfAborted(); context.assertActive?.() }
  private draft(filename: string) { return findOfficeDraft(this.host.artifacts, filename) }
  async bindWorking(filename: string, open = false): Promise<FileArtifactBinding> {
    const base = await this.host.artifacts.bind(filename)
    let draft = this.draft(base.path)
    if (!draft && open) {
      const recovery = await this.host.artifacts.readOfficeDraft?.(base)
      const original = recovery ? await this.host.artifacts.read(base) : undefined
      draft = this.draft(base.path)
      if (!draft) {
        draft = openOfficeDraft(this.host.artifacts, base)
        if (recovery) {
          draft.recoveryBinding = base
          if (Buffer.from(original!).equals(recovery.bytes)) {
            draft.original = original; draft.bytes = original
            await this.clearRecovery(draft).catch(() => {})
          } else {
            Object.assign(draft, recovery)
            advanceOfficeDraft(this.host.artifacts, draft, recovery.bytes, true)
          }
        }
      }
    }
    if (draft?.saveOutcomeUnknown && !draft.saving && base.fileVersion !== draft.baseVersion) {
      const binding = draft.binding, bytes = await this.host.artifacts.read(base)
      assertOfficeDraft(this.host.artifacts, draft, binding)
      if (Buffer.from(bytes).equals(draft.bytes!)) {
        this.finishSave(draft, base, bytes)
        await this.clearRecovery(draft).catch(() => {})
      }
    }
    if (draft && !draft.saving && base.bindingVersion !== draft.base.bindingVersion) {
      if (draft.dirty && draft.bytes) {
        draft.base = base
        advanceOfficeDraft(this.host.artifacts, draft, draft.bytes, true)
      } else {
        draft = openOfficeDraft(this.host.artifacts, base)
      }
    }
    return draft?.binding ?? base
  }
  isDraftDirty(filename: string): boolean { return this.draft(filename)?.dirty ?? false }
  /** A pending editor input can use the opened original before the first
   * edit makes the draft dirty. It must not trigger a fresh disk read. */
  holdsDraftBytes(binding: FileArtifactBinding): boolean {
    const draft = this.draft(binding.path)
    return !!draft?.bytes && !draft.saving && readOfficeDraftObservation(draft, binding) === draft.bytes
  }
  verifyDraftTarget(binding: FileArtifactBinding): string {
    const draft = this.draft(binding.path)
    if (!draft) throw new Error('目标 Office 文件已关闭，请重新打开并选择。')
    assertOfficeDraft(this.host.artifacts, draft, binding)
    return draft.binding.path
  }
  /** A foreground AI operation may have observed a physical file. Never
   * reinterpret an expired draft as permission to write its disk original. */
  verifyFieldTarget(binding: FileArtifactBinding, context: OfficeFileContext): string {
    this.active(context)
    if (context.expectedVersion !== undefined && context.expectedVersion !== binding.fileVersion)
      throw new Error('Office 文件版本已改变，请重新读取后修改关联。')
    if (context.actor === 'ai' && !officeDraftSession(binding.fileVersion) && !this.draft(binding.path)) return binding.path
    return this.verifyDraftTarget(binding)
  }
  verifyDraftSession(binding: FileArtifactBinding): string {
    const draft = this.draft(binding.path)
    if (!draft) throw new Error('目标 Office 文件已关闭，请重新打开并选择。')
    assertOfficeDraftSession(this.host.artifacts, draft, binding)
    return draft.binding.path
  }
  baseBinding(binding: FileArtifactBinding): FileArtifactBinding { return this.draft(binding.path)?.base ?? binding }
  async closeWorking(filename: string, discard: boolean): Promise<void> {
    if (!discard && this.isDraftDirty(filename)) throw new Error('Office 文件有未保存的修改。')
    const draft = this.draft(filename)
    if (draft?.recoveryBinding) {
      assertOfficeDraft(this.host.artifacts, draft, draft.binding)
      draft.saving = true
      try { await this.clearRecovery(draft) }
      finally { draft.saving = false }
    }
    closeOfficeDraft(this.host.artifacts, filename)
  }
  async readWorking(binding: FileArtifactBinding, context: OfficeFileContext = {}): Promise<Uint8Array> {
    this.active(context)
    const draft = this.draft(binding.path)
    if (!draft) return this.host.artifacts.read(binding, context.signal)
    if (context.actor === 'ai') {
      assertOfficeDraftSession(this.host.artifacts, draft, binding)
      const observed = readOfficeDraftObservation(draft, binding)
      if (observed) return observed
    }
    assertOfficeDraft(this.host.artifacts, draft, binding)
    if (draft.bytes) return draft.bytes
    const original = await this.host.artifacts.read(draft.base, context.signal)
    this.active(context)
    assertOfficeDraft(this.host.artifacts, draft, binding)
    draft.bytes = original; draft.original = original
    return original
  }
  private async readMutationBase(draft: OfficeDraft | undefined, binding: FileArtifactBinding, context: OfficeFileContext) {
    if (!draft) return this.readWorking(binding, context)
    this.active(context)
    assertOfficeDraftSession(this.host.artifacts, draft, binding)
    const observed = context.observedBytes ?? readOfficeDraftObservation(draft, binding)
    if (observed) return observed
    return this.readWorking(binding, context)
  }
  private async recordDraft(draft: OfficeDraft, binding: FileArtifactBinding, before: Uint8Array, after: Uint8Array,
    context: OfficeFileContext, { liveRefresh, workbookEdits, partialSorts }: Pick<OfficeDraftChange, 'liveRefresh' | 'workbookEdits' | 'partialSorts'> = {}): Promise<FileArtifactBinding> {
    const historyGroup = context.actor === 'human' ? undefined : context.historyGroup
    const previous = draft.past.at(-1)
    const entry: OfficeHistoryEntry = { id: context.operationId ?? randomUUID(), actor: context.actor ?? 'ai',
      label: context.historyLabel ?? (context.actor === 'human' ? '手动编辑 Office 文件' : 'AI 编辑 Office 文件'), at: new Date().toISOString() }
    let persisted: { before: Uint8Array; entry: typeof entry } | undefined
    if (historyGroup && !previous && !draft.future.length && draft.offset === 0) {
      const history = await this.draftHistory(draft, 0, context)
      if (history.headGroup === historyGroup && !history.redoDepth) {
        const original = await this.host.artifacts.readHistoryAtOffset?.(draft.base, -1, context.signal)
        const head = history.entries.at(-1)
        if (original && head) persisted = { before: original, entry: head }
      }
    }
    assertOfficeDraft(this.host.artifacts, draft, binding); this.active(context)
    if (draft.saveOutcomeUnknown) throw new Error('上次保存结果待确认，请重新载入原件。')
    if (persisted) draft.offset = -1
    draft.branchOffset = draft.offset
    if (historyGroup && previous?.historyGroup === historyGroup && !draft.future.length) {
      previous.after = after
      if (partialSorts) (previous.partialSorts ??= []).push(...partialSorts)
      if (previous.workbookEdits !== undefined || workbookEdits !== undefined)
        previous.workbookEdits = appendWorkbookEdits(previous.workbookEdits, workbookEdits)
    } else {
      draft.past.push({ before, after, entry, ...persisted, ...(historyGroup ? { historyGroup } : {}), ...(liveRefresh ? { liveRefresh } : {}),
        ...(workbookEdits !== undefined && { workbookEdits }), ...(partialSorts && { partialSorts }),
        ...(persisted && path.extname(binding.path).toLowerCase() === '.xlsx' && { extendsHead: true }) })
    }
    draft.future = []
    advanceOfficeDraft(this.host.artifacts, draft, after)
    const accepted = draft.binding
    this.host.artifacts.notifyOfficeDraft?.(binding, accepted)
    return accepted
  }
  private finishSave(draft: OfficeDraft, base: FileArtifactBinding, bytes: Uint8Array): void {
    draft.base = base; draft.baseVersion = base.fileVersion; draft.original = bytes; draft.saveOutcomeUnknown = false
    draft.offset = 0; draft.branchOffset = 0
    draft.past = []; draft.future = []; draft.history.clear()
    draft.bytes = bytes; draft.dirty = false
  }
  private async clearRecovery(draft: OfficeDraft): Promise<void> {
    if (!draft.recoveryBinding) return
    await this.host.artifacts.removeOfficeDraft?.(draft.recoveryBinding)
    draft.recoveryBinding = undefined
  }
  async saveWorking(binding: FileArtifactBinding, context: OfficeFileContext = {}): Promise<FileArtifactBinding> {
    this.active(context)
    const draft = this.draft(binding.path)
    if (!draft) return binding
    assertOfficeDraft(this.host.artifacts, draft, binding)
    if (!draft.dirty || !draft.bytes) return draft.binding
    if (draft.saveOutcomeUnknown) throw new Error('上次保存结果待确认，请重新载入原件。')
    if (draft.base.fileVersion !== draft.baseVersion) throw new Error('磁盘原件已改变，不能覆盖；Office 草稿仍保留。')
    draft.saving = true
    try {
      const entry = draft.past.at(-1)?.entry
      const saved = await this.host.artifacts.replace(draft.base, draft.bytes, context.signal, () => this.active(context), {
        actor: entry?.actor ?? 'human', label: entry?.label ?? '保存 Office 文件',
        sequence: { offset: draft.offset, branchOffset: draft.branchOffset, past: draft.past, future: draft.future },
      })
      this.finishSave(draft, saved, draft.bytes)
      await this.clearRecovery(draft).catch(() => {})
      return draft.binding
    } catch (reason) {
      if (reason instanceof AgentFileOutcomeUnknown) draft.saveOutcomeUnknown = true
      throw reason
    } finally { draft.saving = false }
  }
  /** Publish the exact working version. A task copy must leave the author's tab and recovery intact. */
  async saveTaskDraft(binding: FileArtifactBinding, destination: OfficeFileDestination | undefined,
    context: OfficeFileContext): Promise<FileArtifactBinding> {
    this.active(context)
    const draft = this.draft(binding.path)
    if (!draft?.dirty || !draft.bytes) throw new Error('当前 Office 草稿已关闭或没有待保存的修改。')
    assertOfficeDraft(this.host.artifacts, draft, binding)
    if (draft.saveOutcomeUnknown) throw new Error('上次保存结果待确认，请重新载入原件。')
    if (!destination) {
      await this.saveWorking(binding, context)
      // The normal save event identifies the disk file. The editor needs the exact draft that became clean.
      this.host.artifacts.notifyOfficeDraft?.(binding, binding, true)
      return draft.base
    }
    const bytes = draft.bytes
    const created = await this.publishNewFile(destination, bytes, () => {
      this.active(context)
      assertOfficeDraft(this.host.artifacts, draft, binding)
    })
    try { return await this.host.artifacts.bind(created.targetPath, undefined, bytes) }
    catch (cause) {
      throw new AgentFileOutcomeUnknown(`Office 副本已写入，但回读结果未确认，请先检查目标文件：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
  async saveWorkingAs<T>(binding: FileArtifactBinding, target: string, overwrite: FileArtifactBinding | undefined,
    openSaved: (saved: FileArtifactBinding) => Promise<T>): Promise<T> {
    const artifacts = this.host.artifacts
    const draft = this.draft(binding.path)
    if (!draft || !artifacts.saveCopy) throw new Error('Office 草稿已关闭，请重新打开后另存。')
    const bytes = await this.readWorking(binding)
    assertOfficeDraft(artifacts, draft, binding)
    draft.saving = true
    let copied = false
    let savedPath: string | undefined
    try {
      // Copy the held draft without adopting a disk revision the editor never loaded.
      const fromDraft = fileEntryKey(target) !== fileEntryKey(binding.path)
      const saved = await artifacts.saveCopy(fromDraft ? draft.binding : draft.base, target, bytes, overwrite)
      const sameTarget = fileEntryKey(saved.path) === fileEntryKey(draft.binding.path)
      if (!sameTarget) openOfficeDraft(artifacts, saved)
      let snapshot: T
      try { snapshot = await openSaved(saved) }
      catch (error) { if (!sameTarget) closeOfficeDraft(artifacts, saved.path); throw error }
      copied = true
      savedPath = saved.path
      if (sameTarget) this.finishSave(draft, saved, bytes)
      await this.clearRecovery(draft).catch(() => {})
      return snapshot
    } finally {
      draft.saving = false
      if (copied && savedPath && fileEntryKey(savedPath) !== fileEntryKey(draft.binding.path)) closeOfficeDraft(artifacts, draft.binding.path)
    }
  }
  async inspect(binding: FileArtifactBinding, format: OfficeFormat, context: OfficeFileContext = {},
    workbookValues?: (bytes: Uint8Array) => Promise<Extract<OfficeContentInspection, { format: 'xlsx' }>>): Promise<{
    binding: FileArtifactBinding; inspection: OfficeContentInspection; observedBytes: Uint8Array
  }> {
    this.active(context)
    const bytes = await this.readWorking(binding, context)
    this.active(context)
    const inspection = format === 'xlsx' && workbookValues ? await workbookValues(bytes)
      : await inspectOfficeContentOffThread(bytes, format, context.signal)
    this.active(context)
    const draft = this.draft(binding.path)
    if (draft) {
      if (context.actor === 'ai') assertOfficeDraftSession(this.host.artifacts, draft, binding)
      else assertOfficeDraft(this.host.artifacts, draft, binding)
    }
    return { binding, inspection, observedBytes: bytes }
  }
  /** Read the published version once. Both structure and any print proof use this snapshot. */
  private async readPublished(binding: FileArtifactBinding, format: OfficeFormat) {
    const observedBytes = await this.host.artifacts.read(binding)
    const inspection = await inspectOfficeContentOffThread(observedBytes, format)
    return { binding, inspection, observedBytes }
  }
  private async publishNewFile(destination: OfficeFileDestination, bytes: Uint8Array, beforeCommit: () => void) {
    const receipt = await this.host.files.createFile({ ...destination, format: 'file', bytes }, beforeCommit)
    const created = receipt.items.find(item => (item.status === 'success' || item.status === 'partial') && item.targetPath)
    if (!created?.targetPath) {
      const failure = receipt.items.find(item => item.error)?.error
      if (failure) throw new WorkspaceFilesError(failure.code, failure.message)
      throw new Error('Office 文件尚未保存')
    }
    return { targetPath: created.targetPath, error: created.error }
  }
  async create(destination: OfficeFileDestination, input: Extract<OfficeContentRequest, { operation: 'create' }>, context: OfficeFileContext = {}): Promise<OfficeFileResult> {
    const request = officeContentRequestSchema.parse(input)
    if (request.operation !== 'create') throw new Error('新建 Office 文件需要 create 内容请求')
    validateWorkspaceEntryName(destination.name)
    if (path.extname(destination.name).toLowerCase() !== `.${request.format}`) throw new Error(`此内容需要 .${request.format} 文件名`)
    this.active(context)
    const prepared = await applyOfficeContentOffThread(undefined, request, context.signal)
    this.active(context)
    const created = await this.publishNewFile(destination, prepared.bytes, () => this.active(context))
    let snapshot
    try {
      snapshot = await this.readPublished(await this.host.artifacts.bind(created.targetPath, undefined, prepared.bytes), request.format)
    } catch (cause) {
      throw new AgentFileOutcomeUnknown(`Office 文件已创建，但回读结果未确认；请先读取原件，不要重复新建：${cause instanceof Error ? cause.message : String(cause)}`)
    }
    // A stop after publication cannot turn an existing saved file into a claim that no write happened.
    return { status: 'saved', ...snapshot, diagnostics: [
      ...prepared.diagnostics,
      ...(created.error ? [{ code: created.error.code, message: created.error.message }] : []),
    ], ...(prepared.calculation ? { calculation: prepared.calculation } : {}) }
  }
  async edit(binding: FileArtifactBinding, input: Extract<OfficeContentRequest, { operation: 'edit' }>, context: OfficeFileContext = {}): Promise<OfficeFileResult> {
    const request = officeContentRequestSchema.parse(input)
    if (request.operation !== 'edit') throw new Error('已有 Office 文件修改需要 edit 内容请求')
    if (context.expectedVersion !== undefined && context.expectedVersion !== binding.fileVersion) throw new Error('Office 文件版本已改变，请读取当前内容后修改')
    this.active(context)
    const draft = this.draft(binding.path)
    const transfer = request.format === 'xlsx' ? request.edits.find(edit => 'type' in edit && edit.type === 'rangeTransfer') : undefined
    if (transfer && 'sourceVersion' in transfer) {
      if (transfer.sourceVersion !== binding.fileVersion) throw this.staleRangeTransfer()
      if (draft) {
        assertOfficeDraftSession(this.host.artifacts, draft, binding)
        if (binding.fileVersion !== draft.binding.fileVersion || binding.bindingVersion !== draft.binding.bindingVersion) throw this.staleRangeTransfer()
      }
    }
    const current = await this.readMutationBase(draft, binding, context)
    this.active(context)
    const prepared = await applyOfficeContentOffThread(current, request, context.signal)
    this.active(context)
    const workbookEdits = prepared.workbookMoves
    if (draft) return this.stageContent(draft, binding, current, prepared, request.format, context, { workbookEdits, requireUnchangedVersion: Boolean(transfer) })
    return this.saveDirectEdit(binding, current, prepared, context, workbookEdits)
  }
  private async saveDirectEdit(binding: FileArtifactBinding, current: Uint8Array,
    prepared: Pick<OfficeContentResult, 'format' | 'bytes' | 'diagnostics' | 'calculation'>, context: OfficeFileContext,
    workbookEdits?: WorkbookStructureEdit[]): Promise<OfficeFileResult> {
    if (Buffer.from(current).equals(prepared.bytes)) {
      // Revalidate through the physical owner, but do not manufacture a new file version for a no-op.
      const snapshot = await this.inspect(binding, prepared.format, context)
      return { status: 'saved', ...snapshot, diagnostics: prepared.diagnostics,
        ...(prepared.calculation ? { calculation: prepared.calculation } : {}) }
    }
    const metadata: ArtifactHistoryMetadata = {
      actor: context.actor ?? 'ai', label: context.historyLabel ?? (context.actor === 'human' ? '手动编辑 Office 文件' : 'AI 编辑 Office 文件'),
      ...(context.operationId ? { operationId: context.operationId } : {}),
      ...(context.historyGroup ? { historyGroup: context.historyGroup } : {}),
      ...(workbookEdits !== undefined && { workbookEdits }),
    }
    const saved = await this.host.artifacts.replace(binding, prepared.bytes, context.signal, () => this.beforeDirectWrite(binding, context), metadata)
    let snapshot
    try { snapshot = await this.readPublished(saved, prepared.format) }
    catch (cause) { throw new AgentFileOutcomeUnknown(`Office 修改已写入，但回读结果未确认；请先读取原件后继续：${cause instanceof Error ? cause.message : String(cause)}`) }
    return { status: 'saved', ...snapshot, diagnostics: prepared.diagnostics,
      ...(prepared.calculation ? { calculation: prepared.calculation } : {}) }
  }
  async editObject(binding: FileArtifactBinding, input: OfficeObjectEdit, context: OfficeFileContext = {}): Promise<OfficeFileResult> {
    const draft = this.draft(binding.path)
    if (!draft) throw new Error('请先在工作台打开目标 Office 文件。')
    if (context.expectedVersion !== undefined && context.expectedVersion !== binding.fileVersion)
      throw new Error('Office 文件版本已改变，请读取当前内容后修改')
    if (path.extname(binding.path).toLowerCase() !== '.' + input.format)
      throw new Error('对象编辑格式与当前文件不一致')
    const current = await this.readMutationBase(draft, binding, context)
    const prepared = await applyOfficeObjectEditOffThread(current, input, context.signal)
    return this.stageContent(draft, binding, current, prepared, input.format, context, { objectEdit: input })
  }
  /** Field positions must match the exact inspection. Automatic changes belong
   * only to an open draft. Explicit AI edits share the ordinary physical writer. */
  async editWorkspaceFields(binding: FileArtifactBinding, edit: OfficeFieldEdit, automatic = false, context: OfficeFileContext = {}) {
    this.verifyFieldTarget(binding, context)
    const draft = this.draft(binding.path)
    if (!draft && automatic) throw new Error('请先打开要自动刷新的文稿。')
    const before = await this.readWorking(binding, context)
    const { bytes, changed, inspection, conflicts, range } = await applyOfficeFieldsOffThread(before, edit, context.signal)
    this.verifyFieldTarget(binding, context)
    const labels = { bind: '关联文件内容', bindRange: '关联 Excel 区域', relink: '更换关联来源', relocate: '重新连接移动的来源', unlink: '解除文件关联',
      unlinkMany: '解除所选文件关联', recover: '找回文稿关联', mode: '更改关联更新方式', refresh: '刷新关联内容' }
    const author = { ...context, actor: context.actor ?? 'human', historyLabel: context.historyLabel ?? labels[edit.type] }
    if (!draft) {
      const officeResult = await this.saveDirectEdit(binding, before, { bytes, format: inspection.format, diagnostics: [] }, author)
      return { binding: officeResult.binding, inspection, changed, conflicts, officeResult }
    }
    // Prepare the tool receipt before accepting the edit. A cancelled worker or
    // an intervening human edit cannot leave a changed draft with no receipt.
    const content = author.actor === 'ai' ? await inspectOfficeContentOffThread(bytes, inspection.format, context.signal) : undefined
    assertOfficeDraft(this.host.artifacts, draft, binding); this.active(context)
    const liveRefresh = automatic && edit.type === 'refresh' ? { ...edit,
      values: Object.fromEntries(Object.entries(edit.values).filter(([id]) => !conflicts.includes(id))) } : undefined
    const next = changed ? await this.recordDraft(draft, binding, before, bytes, author, { liveRefresh }) : binding
    const officeResult: OfficeFileResult | undefined = content && { status: 'draft', binding: next, inspection: content,
      diagnostics: [], observedBytes: bytes, applied: changed }
    return { binding: next, inspection, changed, conflicts, ...(range && { rangeCells: range }), ...(officeResult && { officeResult }) }
  }
  private staleRangeTransfer() {
    return new UserFacingError('复制来源已改变', '复制或剪切后共同草稿发生了变化，当前粘贴未应用，源单元格仍保留。', '请重新复制或剪切所需区域后再粘贴。')
  }
  private async stageContent(draft: OfficeDraft, binding: FileArtifactBinding, original: Uint8Array, prepared: OfficeContentResult,
    format: OfficeFormat, context: OfficeFileContext, { objectEdit, requireUnchangedVersion, workbookEdits }:
      { objectEdit?: OfficeObjectEdit; requireUnchangedVersion?: boolean; workbookEdits?: WorkbookStructureEdit[] } = {}): Promise<OfficeFileResult> {
    // Rebase the original intent against the latest draft every time. An intervening
    // edit during off-thread inspection or merge must also be retained on undo.
    for (;;) {
      this.active(context); assertOfficeDraftSession(this.host.artifacts, draft, binding)
      if (draft.saveOutcomeUnknown) throw new Error('上次保存结果待确认，请重新载入原件。')
      const latest = draft.binding
      // A transfer reads a rectangular source as well as writing its target. A
      // three-way merge cannot prove that copied cells and dependencies stayed current.
      if (requireUnchangedVersion && (binding.fileVersion !== latest.fileVersion || binding.bindingVersion !== latest.bindingVersion)) throw this.staleRangeTransfer()
      if (binding.fileVersion !== latest.fileVersion && context.selection?.format === 'xlsx'
        && !retainsWorkbookSelection(draft, original, context.selection))
        throw new Error('表格选区已变化。请重新选中要修改的单元格。')
      try {
        const current = draft.bytes ?? await this.readWorking(latest, context)
        const refresh = binding.fileVersion !== latest.fileVersion && context.actor === 'human' && format !== 'xlsx'
          ? liveChangesSince(draft, original) : undefined
        const result = binding.fileVersion === latest.fileVersion ? prepared
          : refresh ? { ...prepared, bytes: (await applyOfficeFieldsOffThread(prepared.bytes, refresh, context.signal)).bytes }
          : await mergeOfficeDraftOffThread(original, prepared, current, context.signal, objectEdit)
        const inspection = await inspectOfficeContentOffThread(result.bytes, format, context.signal)
        assertOfficeDraft(this.host.artifacts, draft, latest); this.active(context)
        const unchanged = Buffer.from(current).equals(result.bytes)
        const accepted = unchanged ? latest : await this.recordDraft(draft, latest, current, result.bytes, context, {
          partialSorts: prepared.partialSorts,
          workbookEdits: binding.fileVersion === latest.fileVersion ? workbookEdits : mergedWorkbookEdits(draft, original, workbookEdits),
        })
        return { status: 'draft', binding: accepted, inspection, diagnostics: result.diagnostics, observedBytes: result.bytes, applied: !unchanged,
          changedParts: unchanged ? [] : result.changedParts,
          ...(result.calculation ? { calculation: result.calculation } : {}) }
      } catch (error) {
        if (latest === draft.binding || !(error instanceof OfficeDraftUpdatedError || error instanceof OfficeDraftMergeConflict)) throw error
      }
    }
  }
  /** Editor bytes are candidates, never a second physical save path. */
  async acceptFileCandidate(binding: FileArtifactBinding, bytes: Uint8Array, plan: OfficeCandidatePlan,
    context: OfficeFileContext): Promise<OfficeFileResult> {
    this.active(context)
    if (!context.operationId || !context.observedBytes || context.expectedVersion !== binding.fileVersion)
      throw new Error('AI 候选须绑定已观察的原件版本与操作身份')
    if (path.extname(binding.path).toLowerCase() !== '.' + plan.format) throw new Error('候选格式与原件不一致')
    const draft = this.draft(binding.path)
    const original = await this.readMutationBase(draft, binding, context)
    const prepared = await prepareOfficeFileCandidateOffThread(original, bytes, plan, context.signal, context.selection)
    this.active(context)
    if (draft) return this.stageContent(draft, binding, original, prepared, plan.format, context)
    const inspection = await inspectOfficeContentOffThread(prepared.bytes, plan.format, context.signal)
    this.active(context)
    if (Buffer.from(original).equals(prepared.bytes)) {
      // Even a no-op must not acknowledge an obsolete physical file version.
      await this.host.artifacts.read(binding); this.active(context)
      return { status: 'saved', binding, inspection, diagnostics: prepared.diagnostics, applied: false, changedParts: [] }
    }
    const saved = await this.host.artifacts.replace(binding, prepared.bytes, context.signal, () => this.beforeDirectWrite(binding, context), {
      actor: 'ai', label: context.historyLabel ?? 'AI 接受 Office 候选', operationId: context.operationId,
      ...(context.historyGroup ? { historyGroup: context.historyGroup } : {}),
    })
    try {
      const observedBytes = await this.host.artifacts.read(saved)
      const actual = await inspectOfficeContentOffThread(observedBytes, plan.format)
      return { status: 'saved', binding: saved, inspection: actual, observedBytes, diagnostics: prepared.diagnostics, applied: true, changedParts: prepared.changedParts,
        ...(prepared.calculation ? { calculation: prepared.calculation } : {}) }
    } catch (cause) { throw new AgentFileOutcomeUnknown(`Office 候选已写入，但回读未确认；请核对原操作，不要重复接受：${cause instanceof Error ? cause.message : String(cause)}`) }
  }
  /** Ordinary canvas policy stays narrower than the explicit AI candidate protocol. */
  async commitCandidate(binding: FileArtifactBinding, bytes: Uint8Array, format: OfficeFormat, context: OfficeFileContext = {}): Promise<OfficeFileResult> {
    this.active(context)
    if (context.expectedVersion !== binding.fileVersion) throw new Error('候选文件须绑定当前原件版本')
    if (path.extname(binding.path).toLowerCase() !== '.' + format) throw new Error('候选文件格式与原件不一致')
    const draft = this.draft(binding.path)
    const current = await this.readMutationBase(draft, binding, context)
    validateOfficeCandidate(current, bytes, format)
    if (draft) return this.stageContent(draft, binding, current, { format, bytes, diagnostics: [], changedParts: [] }, format,
      { ...context, actor: context.actor ?? 'human' })
    const inspection = await inspectOfficeContentOffThread(bytes, format, context.signal)
    this.active(context)
    if (Buffer.from(current).equals(bytes)) return { status: 'saved', binding, inspection, diagnostics: [] }
    const saved = await this.host.artifacts.replace(binding, bytes, context.signal, () => this.beforeDirectWrite(binding, context), {
      actor: context.actor ?? 'human', label: context.historyLabel ?? '手动编辑 Office 文件',
      ...(context.operationId ? { operationId: context.operationId } : {}),
      ...(context.historyGroup ? { historyGroup: context.historyGroup } : {}),
    })
    return { status: 'saved', binding: saved, inspection, diagnostics: [] }
  }
  async history(binding: FileArtifactBinding, context: OfficeFileContext = {}): Promise<OfficeHistorySnapshot> {
    this.active(context)
    const draft = this.draft(binding.path)
    if (draft) {
      assertOfficeDraft(this.host.artifacts, draft, binding)
      const offset = draft.offset
      const persisted = await this.draftHistory(draft, offset, context)
      // A continued undo group rewinds its undo baseline, but its new edits
      // start at the saved head and must retain that head's sheet identities.
      const start = draft.past[0]?.extendsHead ? await this.draftHistory(draft, 0, context) : persisted
      assertOfficeDraft(this.host.artifacts, draft, binding)
      const redoDepth = draft.past.length || draft.branchOffset === offset && draft.future.length ? draft.future.length
        : draft.future.length && offset < draft.branchOffset ? draft.branchOffset - offset + draft.future.length : persisted.redoDepth
      const sheetShifts = [...(persisted.sheetShifts ?? []), ...draft.future.flatMap(change =>
        change.workbookEdits?.filter(edit => 'index' in edit) ?? [])]
      return { ...(persisted.notice ? { notice: persisted.notice } : {}), undoDepth: persisted.undoDepth + draft.past.length, redoDepth,
        ...(persisted.sheetExternalBase && { sheetExternalBase: persisted.sheetExternalBase }),
        ...(sheetShifts.length && { sheetShifts }),
        ...sheetOrigins([...(start.sheetChanges ?? []), ...draft.past]),
        entries: [...persisted.entries, ...draft.past.map(change => change.entry)] }
    }
    if (!this.host.artifacts.history) throw new Error('当前文件 owner 尚未提供共同编辑历史')
    const { headGroup: _headGroup, sheetChanges, ...snapshot } = await this.host.artifacts.history(binding, context.signal)
    return { ...snapshot, ...sheetOrigins(sheetChanges) }
  }
  private async draftHistory(draft: OfficeDraft, offset: number, context: OfficeFileContext): Promise<ArtifactHistorySnapshot> {
    if (draft.base.fileVersion !== draft.baseVersion)
      return { undoDepth: 0, redoDepth: 0, entries: [], notice: '磁盘原件已改变；未保存草稿已保留。' }
    const known = draft.history.get(offset)
    if (known) return known
    if (!this.host.artifacts.history) return { undoDepth: 0, redoDepth: 0, entries: [] }
    const base = draft.base
    const snapshot = await this.host.artifacts.history(base, context.signal, offset)
    if (draft.base === base) draft.history.set(offset, snapshot)
    return snapshot
  }
  private beforeDirectWrite(binding: FileArtifactBinding, context: OfficeFileContext): void {
    this.active(context)
    if (this.draft(binding.path)) throw new Error('文件已在工作台中打开，请读取当前 Office 草稿后再修改。')
  }
  async moveHistory(binding: FileArtifactBinding, action: 'undo' | 'redo', context: OfficeFileContext = {}): Promise<OfficeFileResult> {
    this.active(context)
    if (context.expectedVersion !== undefined && context.expectedVersion !== binding.fileVersion) throw new Error('Office 文件版本已改变，请重新读取后操作')
    const draft = this.draft(binding.path)
    if (draft) {
      if (draft.saveOutcomeUnknown) throw new Error('上次保存结果待确认，请重新载入原件。')
      assertOfficeDraft(this.host.artifacts, draft, binding)
      if (!draft.original) await this.readWorking(binding, context)
      const source = action === 'undo' ? draft.past : draft.future, destination = action === 'undo' ? draft.future : draft.past
      const change = action === 'undo' || draft.offset === draft.branchOffset ? source.at(-1) : undefined
      if (action === 'redo' && !change && draft.past.length) throw new Error('没有可重做的草稿修改')
      const offset = change ? draft.offset : draft.offset + (action === 'undo' ? -1 : 1)
      if (!change && draft.base.fileVersion !== draft.baseVersion) throw new Error('磁盘原件已改变，无法读取旧历史。')
      const bytes = change ? action === 'undo' ? change.before : change.after
        : await this.host.artifacts.readHistoryAtOffset?.(draft.base, offset, context.signal)
      if (!bytes) throw new Error(action === 'undo' ? '没有可撤销的文件修改' : '没有可重做的文件修改')
      if (!change) await this.draftHistory(draft, offset, context)
      const inspection = await inspectOfficeContentOffThread(bytes, path.extname(binding.path).slice(1).toLowerCase() as OfficeFormat, context.signal)
      assertOfficeDraft(this.host.artifacts, draft, binding); this.active(context)
      if (change) { source.pop(); destination.push(change) }
      draft.offset = offset
      advanceOfficeDraft(this.host.artifacts, draft, bytes)
      this.host.artifacts.notifyOfficeDraft?.(binding, draft.binding)
      return { status: 'draft', binding: draft.binding, inspection, diagnostics: [] }
    }
    if (!this.host.artifacts.moveHistory) throw new Error('当前文件 owner 尚未提供共同编辑历史')
    const saved = await this.host.artifacts.moveHistory(binding, action, context.signal, () => this.beforeDirectWrite(binding, context))
    let inspection: OfficeContentInspection
    try { inspection = await inspectOfficeContentOffThread(await this.host.artifacts.read(saved), path.extname(saved.path).slice(1).toLowerCase() as OfficeFormat) }
    catch (cause) { throw new AgentFileOutcomeUnknown(`Office 撤销/重做已写入，但回读未确认；请重新读取原件：${cause instanceof Error ? cause.message : String(cause)}`) }
    return { status: 'saved', binding: saved, inspection, diagnostics: [] }
  }
}
