import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readUtf8File } from '../readUtf8File'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import { textChangePreview, type ChangeReviewAvailability, type ChangeReviewEntry, type ChangeReviewPage, type ChangeRollbackResult } from '../../../shared/workbench/executionReview'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { DocumentHostService } from '../DocumentHostService'
import { createTextDriver } from '../../../core/drivers/TextDriver'
import { AgentFileOutcomeUnknown } from '../../../core/tools/AgentFileTools'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { prepareGlxRollback, rollbackDetails } from '../execution/GlxChangeTracker'
import { findOfficeDraft } from '../office/OfficeDrafts'
import { glxConflictExcerpt } from '../../../shared/html/v2/mergeGlxSource'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import { parseOrdinaryProjectInput } from '../../../core/tools/ordinaryProject'
import { proposedGlxSource } from '../glx/GlxSourceTools'
import { ChangeReviewStore, readChangeReviewBinaryFile, type ChangeReviewCapture } from './ChangeReviewStore'

const OFFICE_WRITES = new Set(['office.create', 'office.edit', 'office.deepEdit', 'office.acceptCandidate', 'office.save'])
const FILE_MUTATIONS = new Set(['file.create', 'file.write', 'file.patch', 'file.mkdir', 'file.copy', 'file.move', 'file.rename', 'file.trash', ...OFFICE_WRITES])
const OUTSIDE_EFFECTS = new Set(['mcp.invoke', 'compute.run', 'job.cancel', 'job.start', 'media.start',
  'agent.delegate', 'image.generate', 'image.edit', 'build.import'])
const textDriver = createTextDriver()
const hash = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const recordData = (result: ToolResult | undefined): Record<string, unknown> | null =>
  result?.kind === 'read' && result.data !== null && typeof result.data === 'object' ? result.data as Record<string, unknown> : null

type DocumentReceipt = { status?: string; documentId?: string; operationId?: string; revision?: number; beforeRevision?: number; epoch?: string; project?: boolean }
function documentReceipt(tool: ExecutionToolRecord): DocumentReceipt | undefined {
  if (tool.result?.kind === 'document-operation') return tool.result.result
  const data = recordData(tool.result)
  if (data?.documentResult) return data.documentResult as DocumentReceipt
  // Project writes use ordinary read-shaped results. Their inner file path
  // is relative to the project, never the path to authorize for this action.
  if (data && ['project.edit', 'file.patch', 'file.write'].includes(tool.call.name)
    && typeof data.documentId === 'string' && typeof data.epoch === 'string' && typeof data.operationId === 'string'
    && data.persistence === 'recoverable') return { ...data, project: true }
}

function projectRollback(session: DocumentSession, current: DocumentSnapshot, runId: string, tool: ExecutionToolRecord, receipt: DocumentReceipt) {
  const { beforeRevision, revision } = receipt
  if (!current.model.resources.glx || current.epoch !== receipt.epoch || typeof beforeRevision !== 'number' || revision !== beforeRevision + 1)
    throw new Error('原工程版本已无法确认')
  // project.edit exposes the caller's logical id. The canonical host receipt
  // is identified by the exact epoch, revision pair, actor and owning run.
  return prepareGlxRollback(session, current, { runId, from: beforeRevision, through: revision,
    ...(tool.call.name !== 'project.edit' && { toolOperationId: receipt.operationId }) })
}

export interface ChangeReviewAuthority {
  workspaceRoot: string
  permission: ExecutionPermissionMode
  /** Exact external paths approved for this user action; a historical run grant is never reused. */
  approvedOutsidePaths?: readonly string[]
  assertActive?(): void
}

/** Main-only review of real run receipts. File rollback is a new CAS mutation, never a replay of the old task. */
export class ExecutionChangeReviewService {
  readonly store: ChangeReviewStore
  constructor(private readonly host: DocumentHostService, directory: string) { this.store = new ChangeReviewStore(directory) }

  private live(filename: string) {
    return this.host.registry.listIdentities().find(snapshot => snapshot.binding.kind === 'file' && samePath(snapshot.binding.path, filename))
  }
  private isOpen(filename: string) {
    return !!this.live(filename) || !!findOfficeDraft(this.host.artifacts, filename)
  }

  private async ordinaryFile(filename: string) {
    return readUtf8File(filename, { limit: 4000 })
  }
  private currentFile(capture: ChangeReviewCapture) {
    return OFFICE_WRITES.has(capture.name)
      ? readChangeReviewBinaryFile(capture.path) : this.ordinaryFile(capture.path)
  }

  /** Call after file preflight and before the side effect. Missing/oversize before content is recorded as unavailable. */
  async prepareFileMutation(input: { runId: string; callId: string; name: string; paths: readonly string[]; toolInput?: unknown }): Promise<void> {
    const binary = OFFICE_WRITES.has(input.name)
    if (!input.paths[0] || !binary && !['file.write', 'file.patch', 'file.create'].includes(input.name)) return
    const filename = path.resolve(input.paths[0])
    const existing = await this.store.read(input.runId, input.callId)
    if (existing) {
      if (existing.name !== input.name || !samePath(existing.path, filename)) throw new Error('同一变更审阅编号对应不同文件操作')
      return
    }
    let before: ChangeReviewCapture['before']
    const live = binary ? undefined : this.live(filename)
    if (live) before = { kind: 'document', documentId: live.documentId, epoch: live.epoch, revision: live.revision }
    else {
      try {
        before = binary ? await this.store.captureBinaryFile(filename) : await this.store.captureFile(filename)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') before = { kind: 'missing' }
        else throw new Error('无法保全修改前正文，未开始覆盖；请检查源文件和快照目录', { cause: error })
      }
    }
    const kind = input.toolInput && typeof input.toolInput === 'object' ? (input.toolInput as { kind?: unknown }).kind : undefined
    const expectedCreatedVersion = input.name === 'file.create' && ['markdown', 'text', 'html'].includes(String(kind ?? 'markdown'))
      ? hash(Buffer.from('', 'utf8')) : undefined
    await this.store.save({ schemaVersion: 1, runId: input.runId, callId: input.callId, name: input.name, path: filename, before,
      ...(expectedCreatedVersion ? { expectedCreatedVersion } : {}) })
  }

  /** Call only after a committed tool return. A missing after snapshot keeps rollback unavailable. */
  async completeFileMutation(input: { runId: string; callId: string; result: ToolResult; preview?: ChangeReviewEntry['preview'] }): Promise<void> {
    try {
      const capture = await this.store.read(input.runId, input.callId)
      if (!capture) return
      const data = recordData(input.result)
      if (!data) return
      const documentResult = data.documentResult as { status?: string; documentId?: string; revision?: number; operationId?: string } | undefined
      if (documentResult?.status === 'applied' && documentResult.documentId && Number.isSafeInteger(documentResult.revision)) {
        const live = this.live(capture.path)
        if (live?.documentId !== documentResult.documentId || live.revision !== documentResult.revision) return
        capture.after = { version: `document:${live.documentId}:${live.epoch}:${live.revision}`,
          documentId: live.documentId, epoch: live.epoch, revision: live.revision }
      } else if (data.status === 'written' || data.saved === true || (data.operation && typeof data.operation === 'object'
        && (data.operation as { items?: Array<{ status?: unknown; targetPath?: unknown }> }).items?.some(item =>
          item.status === 'success' && typeof item.targetPath === 'string' && samePath(item.targetPath, capture.path)))) {
        const binding = data.binding as { path?: string; fileVersion?: string } | undefined
        const expected = typeof data.afterVersion === 'string' ? data.afterVersion
          : OFFICE_WRITES.has(capture.name) && binding?.path && samePath(binding.path, capture.path)
            ? binding.fileVersion : capture.expectedCreatedVersion ?? null
        if (!expected) return
        const current = await this.currentFile(capture)
        if (current.version !== expected) return
        capture.after = { version: expected, mode: current.mode, ...(current.identity ? { identity: current.identity } : {}) }
      }
      if (capture.after) await this.store.save(capture,
        capture.before.kind === 'file' && data.beforeVersion === capture.before.version ? input.preview : undefined)
    } catch {
      // The canonical file/document receipt already succeeded. A review indexing failure must not rewrite that fact.
    }
  }

  private async entry(run: ExecutionRunRecord, tool: ExecutionToolRecord,
    operationItem?: { index: number; status?: string; sourcePath?: string; targetPath?: string }): Promise<ChangeReviewEntry | null> {
    const { callId, call, result } = tool
    if (!result || tool.state !== 'returned') return null
    if (result.kind === 'error' && result.code === 'version-conflict' && result.data) {
      const details = result.data as { kind?: string; path: string; documentId: string; epoch: string; baseRevision: number; currentRevision: number }
      if (details.kind === 'glx-source-conflict') {
        const { path, documentId, epoch, baseRevision, currentRevision } = details
        const entry: ChangeReviewEntry = { entryId: callId, callId, runId: run.runId, name: call.name,
          source: 'host-document', documentId, path: run.documentPaths?.[documentId] ?? path, status: 'failed',
          availability: 'conflict', reason: path + ' 同处有改动或定位不明确，已保留手改。' }
        try {
          const session = this.host.registry.get(documentId)
          const base = session.readRevision(baseRevision), live = session.readRevision(currentRevision)
          if (base?.epoch !== epoch || live?.epoch !== epoch) throw new Error()
          const a = modelToProjectData(base.model).files[path], b = modelToProjectData(live.model).files[path]
          const input = parseOrdinaryProjectInput(call.name, call.input)
          if (typeof a !== 'string' || typeof b !== 'string' || !('mode' in input || 'oldText' in input || 'edits' in input)) throw new Error()
          const proposal = proposedGlxSource(path, a, input)
          if (proposal === undefined) throw new Error()
          entry.preview = glxConflictExcerpt(b, proposal)
        } catch { entry.reason += ' 该版本已无法定位，请打开原稿核对。' }
        return entry
      }
    }
    const capture = await this.store.read(run.runId, callId)
    const data = recordData(result)
    const documentResult = documentReceipt(tool)
    const operation = data?.operation as { items?: Array<{ status?: string; sourcePath?: string; targetPath?: string }> } | undefined
    const operationApplied = operationItem ? operationItem.status === 'success' || operationItem.status === 'partial'
      : operation?.items?.some(item => item.status === 'success' || item.status === 'partial') ?? false
    const officeDraftApplied = OFFICE_WRITES.has(call.name) && data?.status === 'draft' && data?.applied === true && data?.saved === false
    const officeNoOp = OFFICE_WRITES.has(call.name) && data?.applied === false
    const changed = documentResult?.status === 'applied' || officeDraftApplied
      || (!officeNoOp && (data?.status === 'written' || data?.status === 'saved' && data.saved === true)) || operationApplied
    const isFile = FILE_MUTATIONS.has(call.name) || call.name === 'project.edit'
    const isDocument = !!documentResult?.documentId
    if (!isFile && !isDocument && !OUTSIDE_EFFECTS.has(call.name)) return null
    const pathName = documentResult?.project ? run.documentPaths?.[documentResult.documentId!] ?? null
      : operationItem?.targetPath ?? operationItem?.sourcePath ?? capture?.path
      ?? (isDocument ? run.documentPaths?.[documentResult.documentId!] : undefined)
      ?? (typeof data?.path === 'string' ? data.path : operation?.items?.find(item => item.targetPath)?.targetPath
        ?? operation?.items?.find(item => item.sourcePath)?.sourcePath)
      ?? null
    const source = isDocument ? 'host-document' : isFile ? 'host-file' : 'external'
    const unknownEffect = result.kind === 'error' && /(?:outcome|effect)-unknown/u.test(result.code)
    const status: ChangeReviewEntry['status'] = unknownEffect ? 'unknown'
      : result.kind === 'error' || documentResult && !['applied', 'unchanged'].includes(documentResult.status ?? '')
      || operationItem?.status === 'failed' || operationItem?.status === 'cancelled'
      ? 'failed' : operationItem?.status === 'partial' || !operationItem && (operation as { status?: string } | undefined)?.status === 'partial'
        ? 'partial' : changed ? 'applied' : officeNoOp || documentResult?.status === 'unchanged' || data?.status === 'unchanged' ? 'unchanged'
          : source === 'external' ? data?.status === 'unknown' ? 'unknown' : 'reported'
            : result.kind === 'read' && isFile ? 'failed' : 'unknown'
    let availability: ChangeReviewAvailability = 'unsupported', reason = '此操作没有可验证的自动回退方法'
    if (source === 'external') { availability = 'external'; reason = '外部作用需到原系统核对，不能自动撤销' }
    else if (status === 'unknown') { availability = 'unverified'; reason = '原操作结果未知，不能自动撤销' }
    else if (officeDraftApplied) { availability = 'conflict'; reason = '已写入未保存的 Office 草稿，请在编辑器中撤销或核对' }
    else if (status === 'applied' && isDocument && documentResult?.operationId) {
      availability = 'ready'; reason = ''
    } else if (status === 'applied' && capture) {
      if (capture.before.kind === 'unavailable') { availability = 'no-before-snapshot'; reason = capture.before.reason }
      else if (!capture.after) { availability = 'unverified'; reason = '缺少提交后版本证据' }
      else if (capture.before.kind === 'missing' || capture.before.kind === 'file' || capture.before.kind === 'binary') { availability = 'ready'; reason = '' }
    } else if (status === 'applied' && isFile) { availability = 'no-before-snapshot'; reason = '此操作没有修改前快照' }
    const entry: ChangeReviewEntry = { entryId: operationItem ? `${callId}:${operationItem.index}` : callId,
      runId: run.runId, callId, name: call.name, path: pathName,
      ...(isDocument ? { documentId: documentResult!.documentId } : {}), status, source,
      ...(capture?.before.kind === 'file' || capture?.before.kind === 'binary' ? { beforeVersion: capture.before.version } : {}),
      ...(capture?.after ? { afterVersion: capture.after.version } : {}), availability, ...(reason ? { reason } : {}) }
    if (entry.availability === 'ready' && capture?.after && source === 'host-file') {
      const before = capture.before.kind === 'file' ? capture.before : undefined
      // A patch can legitimately land on a newer file than the one captured
      // before dispatch. That earlier snapshot cannot undo this receipt.
      if ((before || capture.before.kind === 'missing') && typeof data?.beforeVersion === 'string'
        && before?.version !== data.beforeVersion) {
        entry.beforeVersion = data.beforeVersion
        entry.availability = 'conflict'
        entry.reason = '写入前文件已有其他修改，缺少当时的完整原稿。已保留当前文件，无法自动回退。'
        return entry
      }
      if (before) entry.preview = this.store.preview(capture)
      try {
        const current = await this.currentFile(capture)
        // Older captures have only a prefix. Never pair it with a later user edit.
        if (before && !entry.preview && 'text' in current && current.version === capture.after.version) {
          const prefix = before.text.slice(0, 4000)
          entry.preview = textChangePreview(prefix, current.text)
          if (entry.preview && (current.total > current.text.length || (before.blob?.characters ?? before.text.length) > prefix.length))
            entry.preview.truncated = true
        }
        if (!this.matchesAfter(current, capture.after) || this.isOpen(capture.path)) {
          entry.availability = 'conflict'; entry.reason = '当前文件已改变或已由编辑器打开'
        } else if (capture.name === 'office.save' && capture.before.kind === 'binary') {
          entry.reason = '将从 Office 历史撤销本任务最后一组连续修改，保留此前的手改。'
        }
      } catch { entry.availability = 'conflict'; entry.reason = '当前文件已不存在或不可读取' }
      if (before && !entry.preview) entry.previewUnavailable = true
    }
    if (entry.availability === 'ready' && isDocument && documentResult?.operationId) {
      try {
        const session = this.host.registry.get(documentResult.documentId!)
        const current = documentResult.project ? session.read() : session.readHead()
        if ('model' in current) {
          if (!entry.path && current.binding.kind === 'file') entry.path = current.binding.path
          const plan = projectRollback(session, current, run.runId, tool, documentResult)
          if (!plan.command) entry.availability = 'conflict'
          entry.reason = rollbackDetails(plan).join('、') || '没有可单独回退的工程字段'
        } else if (current.undoHead?.operationId !== documentResult.operationId || current.undoHead.actor !== 'agent') {
          entry.availability = 'conflict'; entry.reason = '原修改已不是文档历史顶部'
        }
      } catch { entry.availability = 'conflict'; entry.reason = '文档当前未打开，请恢复文档后重新审阅' }
    }
    return entry
  }

  async inspect(run: ExecutionRunRecord, input: { offset?: number; limit?: number } = {}): Promise<ChangeReviewPage> {
    const limit = Math.max(1, Math.min(100, input.limit ?? 50)), offset = Math.max(0, input.offset ?? 0)
    const relevant = run.tools.filter(tool => tool.state === 'returned' && (FILE_MUTATIONS.has(tool.call.name)
      || tool.call.name === 'project.edit' || tool.result?.kind === 'document-operation' || OUTSIDE_EFFECTS.has(tool.call.name)))
    const units: Array<{ tool: ExecutionToolRecord; operationItem?: { index: number; status?: string; sourcePath?: string; targetPath?: string } }> = relevant.flatMap(tool => {
      const data = recordData(tool.result), operation = data?.operation as { items?: Array<{ status?: string; sourcePath?: string; targetPath?: string }> } | undefined
      return operation?.items && operation.items.length > 1
        ? operation.items.map((value, index) => ({ tool, operationItem: { ...value, index } })) : [{ tool }]
    })
    const entries = (await Promise.all(units.slice(offset, offset + limit).map(unit => this.entry(run, unit.tool, unit.operationItem))))
      .filter((value): value is ChangeReviewEntry => value !== null)
    const grouped = new Map<string, string[]>()
    for (const entry of entries) { const key = entry.path ?? '外部/未知'; grouped.set(key, [...(grouped.get(key) ?? []), entry.entryId]) }
    return { total: units.length, entries, ...(offset + limit < units.length ? { nextOffset: offset + limit } : {}),
      files: [...grouped].map(([file, entryIds]) => ({ path: file, entryIds })) }
  }

  private assertAuthority(filename: string, authority: ChangeReviewAuthority): void {
    if (authority.permission === 'read-only') throw new Error('当前权限不允许回退内容')
    if (!path.isAbsolute(authority.workspaceRoot)) throw new Error('缺少授权的工作空间根')
    if (authority.permission !== 'full' && !isInsideRoot(authority.workspaceRoot, filename)
      && !(authority.approvedOutsidePaths ?? []).some(approved => samePath(path.resolve(approved), path.resolve(filename))))
      throw new Error('工作空间外回退需要本次明确授权')
  }

  private matchesAfter(current: { version: string; mode: number; identity?: string }, after: NonNullable<ChangeReviewCapture['after']>): boolean {
    return current.version === after.version && (after.identity === undefined || current.identity === after.identity)
      && (after.mode === undefined || current.mode === after.mode)
  }

  private async revertFile(capture: ChangeReviewCapture, authority: ChangeReviewAuthority, entryId: string): Promise<ChangeRollbackResult> {
    const filename = capture.path
    this.assertAuthority(filename, authority)
    if (!capture.after) return { entryId, status: 'unavailable', message: '缺少提交后版本证据' }
    // Saving an open draft publishes earlier human edits too. Only the Office
    // history knows the boundary before this run's edits. Copies are new files.
    if (capture.name === 'office.save' && capture.before.kind === 'binary') {
      const artifacts = this.host.artifacts
      try {
        const binding = await artifacts.bind(filename)
        const history = await artifacts.history(binding)
        if (binding.fileVersion !== capture.after.version || history.headGroup !== capture.runId || history.entries.at(-1)?.actor !== 'ai')
          return { entryId, status: 'conflict', message: '本任务的修改已不在 Office 历史顶部，未覆盖当前文件' }
        await artifacts.moveHistory(binding, 'undo', undefined, () => {
          if (this.isOpen(filename)) throw new Error('文件已在编辑器中打开，请使用文档历史回退')
          authority.assertActive?.()
        })
        return { entryId, status: 'reverted', message: '已撤销本任务最后一组 Office 修改并保存', saved: true }
      } catch (error) {
        return { entryId, status: error instanceof AgentFileOutcomeUnknown ? 'unknown' : 'conflict',
          message: error instanceof Error ? error.message : '无法确认 Office 历史，请打开原件核对' }
      }
    }
    return this.host.fileCoordinator.withFileOperation(async () => {
      await this.host.assertFileAvailable(filename)
      if (this.isOpen(filename)) return { entryId, status: 'conflict', message: '文件已在编辑器中打开，请使用文档历史回退' }
      let current: Awaited<ReturnType<typeof this.currentFile>>
      try { current = await this.currentFile(capture) }
      catch { return { entryId, status: 'conflict', message: '文件已不存在或类型已改变' } }
      if (!this.matchesAfter(current, capture.after!)) return { entryId, status: 'conflict', message: '文件在原修改后已改变，未覆盖后续修改' }
      if (capture.before.kind === 'missing') {
        const preserved = this.store.preservationPath()
        await fs.mkdir(path.dirname(preserved), { recursive: true })
        try {
          await fs.copyFile(filename, preserved, 1)
          const handle = await fs.open(preserved, 'r+')
          try { await handle.sync() } finally { await handle.close() }
          if ((await this.currentFile({ ...capture, path: preserved })).version !== capture.after!.version ||
            !this.matchesAfter(await this.currentFile(capture), capture.after!) || this.isOpen(filename)) {
            await fs.rm(preserved, { force: true })
            return { entryId, status: 'conflict', message: '新建文件在回收前再次改变，未移走' }
          }
          authority.assertActive?.()
          await fs.unlink(filename)
          return { entryId, status: 'reverted', message: `新建文件已移走并保全于 ${preserved}`, saved: true }
        } catch (error) {
          return { entryId, status: 'unknown', message: `文件保全或移走结果需检查：${error instanceof Error ? error.message : String(error)}` }
        }
      }
      if (capture.before.kind !== 'file' && capture.before.kind !== 'binary') return { entryId, status: 'unavailable', message: '没有可恢复的修改前内容' }
      const temporary = path.join(path.dirname(filename), `.${path.basename(filename)}.${randomUUID()}.tmp`)
      try {
        await this.store.writeBefore(capture.before, temporary)
        await fs.chmod(temporary, capture.before.mode)
        if (!this.matchesAfter(await this.currentFile(capture), capture.after!) || this.isOpen(filename))
          return { entryId, status: 'conflict', message: '提交前文件再次改变，未覆盖' }
        authority.assertActive?.()
        await fs.rename(temporary, filename)
        return { entryId, status: 'reverted', message: '已恢复修改前内容并保存', saved: true }
      } catch (error) {
        return { entryId, status: 'unknown', message: `回退结果需检查：${error instanceof Error ? error.message : String(error)}` }
      } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    })
  }

  /** One item at a time: a multi-file review never claims an all-or-nothing transaction. */
  async rollback(run: ExecutionRunRecord, entryId: string, authority: ChangeReviewAuthority): Promise<ChangeRollbackResult> {
    if (authority.permission === 'read-only' || !path.isAbsolute(authority.workspaceRoot))
      return { entryId, status: 'unavailable', message: '当前授权不允许回退内容' }
    const tool = run.tools.find(value => value.callId === entryId && value.state === 'returned')
    if (!tool) return { entryId, status: 'unavailable', message: '找不到已返回的原操作回执' }
    const entry = await this.entry(run, tool)
    if (!entry || entry.status !== 'applied' || entry.availability !== 'ready')
      return { entryId, status: entry?.availability === 'conflict' ? 'conflict' : 'unavailable',
        message: entry?.reason ?? '原操作没有确认应用' }
    const capture = await this.store.read(run.runId, tool.callId)
    const documentResult = documentReceipt(tool)
    if (documentResult?.documentId && documentResult.operationId) {
      const session = this.host.registry.get(documentResult.documentId)
      const current = documentResult.project ? await session.drain() : await session.drainHead()
      if (current.binding.kind === 'file') this.assertAuthority(current.binding.path, authority)
      if (entry.path && current.binding.kind === 'file' && !samePath(current.binding.path, entry.path))
        return { entryId, status: 'conflict', message: '文档文件绑定已改变，未撤销' }
      if ('model' in current) {
        const plan = projectRollback(session, current, run.runId, tool, documentResult)
        if (!plan.command) return { entryId, status: 'conflict', message: '当前稿已改变，未覆盖后续修改' }
        authority.assertActive?.()
        const result = await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
          operationId: 'review:' + randomUUID(), actor: 'human', mutation: { type: 'command', command: plan.command } })
        return result.status === 'applied'
          ? { entryId, status: 'reverted', message: '已回退 ' + rollbackDetails(plan).join('、') + '。保存后写入文件。', documentId: current.documentId, saved: false }
          : { entryId, status: 'conflict', message: '工程已改变，未覆盖后续修改', documentId: current.documentId }
      }
      if (current.undoHead?.operationId !== documentResult.operationId || current.undoHead.actor !== 'agent')
        return { entryId, status: 'conflict', message: '原修改已不是历史顶部，未覆盖后续修改' }
      authority.assertActive?.()
      const result = await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
        operationId: `review:${randomUUID()}`, actor: 'human', mutation: { type: 'undo', expectedTopOperationId: documentResult.operationId } })
      return result.status === 'applied' ? { entryId, status: 'reverted', message: '已从文档历史撤销；保存后写入文件', documentId: current.documentId, saved: false }
        : { entryId, status: result.status === 'conflict' ? 'conflict' : 'unknown', message: '文档历史回退未确认', documentId: current.documentId }
    }
    if (!capture || capture.before.kind === 'unavailable' || !capture.after || !entry.path)
      return { entryId, status: 'unavailable', message: '缺少安全回退所需的前后版本' }
    return this.revertFile(capture, authority, entryId)
  }
}
