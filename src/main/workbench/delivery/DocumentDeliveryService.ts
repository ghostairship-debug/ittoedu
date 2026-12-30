import { DocumentSaveFailure, type DocumentSaveIdentity } from '../../../shared/workbench/documentSave'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { documentDigest } from '../../../core/documents/documentDigest'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import type { prepareGlxReader } from '../glx/GlxDelivery'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { readDocumentFileVersion } from '../documentJournal'
import { sourceResourcesCurrent } from '../documentSourceResources'
import { matchesHtmlSource } from '../selectedExport'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { validateExportDestination } from '../../../shared/workbench/documentDelivery'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { DocumentDeliveryServicePort, ExportFormat, ExportReceipt, SaveReceipt } from '../../../shared/workbench/toolPorts'
import { DocumentDeliveryOperationStore, type DeliveryOperationRecord } from './DocumentDeliveryOperationStore'

/** The same inspected file must survive from ownership verification to publication. */
export interface ExportTargetVersion { fileVersion: string; sha256: string; publicationIdentity?: string | null }

export interface DocumentDeliveryServiceOptions {
  documents: {
    read(documentId: string): Promise<DocumentSnapshot>
    glxSession?(documentId: string): DocumentSession
    renderGlxOffice?(path: string, bytes: Uint8Array, view?: import('../glx/GlxOffice').GlxOfficeView): Promise<string>
    readRevision?(documentId: string, revision: number): DocumentSnapshot | undefined
    saveWithFact(documentId: string, filename?: string, identity?: DocumentSaveIdentity): Promise<{ snapshot: DocumentSnapshot; savedRevision: number; warnings?: string[] }>
    lookupSave?(documentId: string, identity: DocumentSaveIdentity): Promise<SaveReceipt | null>
    withFileLease<T>(documentId: string, work: (read: () => DocumentSnapshot) => Promise<T>): Promise<T>
  }
  operations: DocumentDeliveryOperationStore
  workspaceRoot?(runId: string): string | null | undefined
  /** Main enforces the frozen access profile here, including ask approval. */
  authorize(input: { runId: string; documentId: string; operation: 'save' | 'export' }): Promise<void>
  /** Main applies workspace/conversation-home naming and path authorization. */
  resolveSaveDestination(input: { runId: string; snapshot: DocumentSnapshot; requested?: string }): Promise<string | undefined>
  /** null leaves a generated artifact in the receipt without claiming disk delivery. */
  resolveExportDestination(input: { runId: string; snapshot: DocumentSnapshot; requested?: string; format: ExportFormat; suggestedName: string }): Promise<string | null>
  buildHtml?(runId: string, snapshot: DocumentSnapshot, options?: { readerProfile?: 'safe' | 'enhanced'; signal?: AbortSignal }):
    Promise<{ bytes: Uint8Array; warnings: readonly string[]; offlineHtml?: string; matchesSavedSources?: () => boolean
      sourcePaths?: readonly string[]; navigationPaths?: readonly string[] }>
  writer: {
    /** Must reject an existing destination and atomically publish complete bytes. */
    writeNew(filename: string, bytes: Uint8Array, signal?: AbortSignal, prepared?: (identity: string | null) => Promise<void>): Promise<{ fileVersion: string }>
    writeStream?(filename: string, chunks: AsyncIterable<Uint8Array>, expected: ExportTargetVersion | undefined, signal?: AbortSignal,
      prepared?: (identity: string | null, sha256: string) => Promise<void>): Promise<{ fileVersion: string }>
    inspect(filename: string): Promise<ExportTargetVersion | null>
    replaceExisting?(filename: string, bytes: Uint8Array, expected: ExportTargetVersion, signal?: AbortSignal, prepared?: (identity: string | null) => Promise<void>): Promise<{ fileVersion: string }>
  }
  withFileOperation?<T>(work: () => Promise<T>): Promise<T>
  assertExportTarget?(filename: string): Promise<void>
  signalForRun?(runId: string): AbortSignal | undefined
  taskRunIds?(runId: string): Promise<readonly string[]>
}

export class DocumentDeliveryOutcomeUnknown extends Error {
  readonly code = 'tool-outcome-unknown'
  constructor(cause?: unknown) { super('保存或导出落盘结果尚未确定；请查询原操作，不要重做覆盖', { cause }) }
}

function failedSave(input: { documentId: string; epoch: string; revision: number }, reason: string, dirty: boolean): SaveReceipt {
  return { status: 'rejected', documentId: input.documentId, epoch: input.epoch, currentRevision: input.revision, dirty, warnings: [], reason }
}

function failedExport(input: { documentId: string; epoch: string; revision: number; format: ExportFormat }, reason: string, status: 'rejected' | 'failed' = 'rejected'): ExportReceipt {
  return { status, documentId: input.documentId, epoch: input.epoch, format: input.format, currentRevision: input.revision, warnings: [], reason }
}

export class DocumentDeliveryService implements DocumentDeliveryServicePort {
  constructor(private readonly options: DocumentDeliveryServiceOptions) {}

  private async started(record: DeliveryOperationRecord): Promise<void> {
    const result = await this.options.operations.start(record)
    if (!result.created) throw new DocumentDeliveryOutcomeUnknown()
  }

  async lookup(input: { runId: string; operationId: string; requestDigest: string }): Promise<SaveReceipt | ExportReceipt | null> {
    const record = await this.options.operations.lookup(input.runId, input.operationId)
    if (!record) return null
    if (record.requestDigest !== input.requestDigest) throw new Error('同一保存/导出操作编号不能改变请求')
    if (record.kind === 'export' && record.status === 'writing' && (record.receipt as ExportReceipt | undefined)?.files?.length) {
      const prior = record.receipt as ExportReceipt
      const files = await Promise.all(prior.files!.map(async (file, index) => {
        if (file.path) return file
        const child = await this.options.operations.lookup(input.runId, `${input.operationId}/file/${index}`)
        if (!child) return file // This destination was never attempted; query does not write it.
        if (child.status === 'started' || child.status === 'generated' && !child.receipt) return file
        const receipt = await this.lookup({ ...input, operationId: `${input.operationId}/file/${index}` }) as ExportReceipt | null
        return receipt?.status === 'written' ? { ...file, path: receipt.path, fileVersion: receipt.fileVersion ?? undefined } : file
      }))
      const complete = files.every(file => !!file.path)
      const writtenPaths = files.flatMap(file => file.path ? [file.path] : [])
      const partial = !complete && writtenPaths.length > 0
      const reason = partial ? `导出在部分文件写盘后中断；已写文件：${writtenPaths.join('、')}；其余文件未写盘，也未重放。` : undefined
      const receipt: ExportReceipt = { ...prior, status: complete ? 'written' : partial ? 'failed' : 'generated', files,
        ...(reason ? { reason } : {}), warnings: prior.warnings }
      await this.options.operations.patch(input.runId, input.operationId, { status: complete ? 'completed' : partial ? 'failed' : 'generated', receipt })
      return receipt
    }
    if (record.kind === 'save' && record.status !== 'completed' && record.status !== 'failed'
      && record.documentId && this.options.documents.lookupSave) {
      const receipt = await this.options.documents.lookupSave(record.documentId, { runId: input.runId, operationId: input.operationId, requestDigest: input.requestDigest,
        ...(record.expectedDocument ? { expectedDocument: record.expectedDocument } : {}) })
      if (receipt) {
        if (record.expectedDocument && (receipt.documentId !== record.expectedDocument.documentId || receipt.epoch !== record.expectedDocument.epoch
          || receipt.savedRevision !== record.expectedDocument.revision)) throw new DocumentDeliveryOutcomeUnknown()
        await this.options.operations.patch(input.runId, input.operationId, { status: 'completed', receipt, path: receipt.path, fileVersion: receipt.fileVersion })
        return receipt
      }
    }
    if (record.kind === 'export' && record.status === 'writing' && record.path && record.contentSha256 && record.receipt) {
      const observed = await this.options.writer.inspect(record.path)
      if (!observed || !record.publicationIdentity || observed.publicationIdentity !== record.publicationIdentity
        || observed.sha256 !== record.contentSha256) throw new DocumentDeliveryOutcomeUnknown()
      const receipt: ExportReceipt = { ...(record.receipt as ExportReceipt), status: 'written', path: record.path, fileVersion: observed.fileVersion }
      await this.options.operations.patch(input.runId, input.operationId, { status: 'completed', receipt, fileVersion: observed.fileVersion })
      return receipt
    }
    if (record.status === 'completed' || record.status === 'failed' || record.status === 'generated') return record.receipt ?? null
    throw new DocumentDeliveryOutcomeUnknown()
  }

  async save(input: { runId: string; operationId: string; requestDigest: string; documentId: string; epoch: string; baseRevision: number; destination?: string }): Promise<SaveReceipt> {
    const known = await this.options.operations.lookup(input.runId, input.operationId)
    if (known) return (await this.lookup(input)) as SaveReceipt
    this.options.signalForRun?.(input.runId)?.throwIfAborted()
    await this.started({ runId: input.runId, operationId: input.operationId, requestDigest: input.requestDigest, kind: 'save', status: 'started' })
    const expectedDocument = { documentId: input.documentId, epoch: input.epoch, revision: input.baseRevision }
    await this.options.operations.patch(input.runId, input.operationId, { documentId: input.documentId, expectedDocument })
    let before: DocumentSnapshot | undefined
    try {
      before = await this.options.documents.read(input.documentId)
      if (before.epoch !== input.epoch || before.revision !== input.baseRevision)
        throw new Error('文档版本已变化，请重新读取后再保存')
      this.options.signalForRun?.(input.runId)?.throwIfAborted()
      await this.options.authorize({ runId: input.runId, documentId: input.documentId, operation: 'save' })
      const filename = await this.options.resolveSaveDestination({ runId: input.runId, snapshot: before, requested: input.destination })
      if (!filename && before.binding.kind !== 'file') throw new Error('未命名文档尚无可保存位置')
      this.options.signalForRun?.(input.runId)?.throwIfAborted()
      const justBefore = await this.options.documents.read(input.documentId)
      if (justBefore.epoch !== before.epoch || justBefore.revision !== before.revision
        || documentDigest(justBefore.binding) !== documentDigest(before.binding)) throw new Error('保存准备期间文档或文件绑定已变化')
      const { snapshot, savedRevision, warnings = [] } = await this.options.documents.saveWithFact(input.documentId, filename,
        { runId: input.runId, operationId: input.operationId, requestDigest: input.requestDigest, expectedDocument }).catch(error => {
          throw error instanceof DocumentSaveFailure ? error : new DocumentDeliveryOutcomeUnknown(error)
        })
      if (snapshot.binding.kind !== 'file' || snapshot.documentId !== expectedDocument.documentId || snapshot.epoch !== expectedDocument.epoch
        || savedRevision !== expectedDocument.revision) throw new DocumentDeliveryOutcomeUnknown()
      const receipt: SaveReceipt = { status: 'saved', path: snapshot.binding.path, documentId: snapshot.documentId, epoch: snapshot.epoch,
        savedRevision, currentRevision: snapshot.revision, fileVersion: snapshot.binding.version, dirty: snapshot.dirty,
        warnings: [...warnings, ...(snapshot.dirty ? ['保存期间又有新修改；当前文档仍未全部保存'] : [])] }
      if (!snapshot.dirty && savedRevision === snapshot.revision && isHtmlDocument(snapshot)) {
        try {
          const root = this.options.workspaceRoot?.(input.runId)
          if (root && isInsideRoot(root, snapshot.binding.path)) {
            const { savedPageAnalysis } = await import('../execution/effectivePageDraft.js')
            const analysis = await savedPageAnalysis(root, snapshot.binding.path, snapshot.model.source)
            receipt.missing = analysis.missing
            if (analysis.syntaxErrors.length) receipt.syntaxErrors = analysis.syntaxErrors
          }
        } catch {
          receipt.warnings = [...receipt.warnings, '网页已保存，未能核实所引用的资源。']
        }
      }
      try { await this.options.operations.patch(input.runId, input.operationId, { status: 'completed', receipt, path: receipt.path, fileVersion: receipt.fileVersion }) }
      catch (error) { throw new DocumentDeliveryOutcomeUnknown(error) }
      return receipt
    } catch (error) {
      if (error instanceof DocumentDeliveryOutcomeUnknown || error instanceof DocumentSaveFailure && error.publication === 'unknown')
        throw error instanceof DocumentDeliveryOutcomeUnknown ? error : new DocumentDeliveryOutcomeUnknown(error)
      const receipt = failedSave({ documentId: input.documentId, epoch: input.epoch, revision: input.baseRevision },
        error instanceof Error ? error.message : String(error), before?.dirty ?? true)
      await this.options.operations.patch(input.runId, input.operationId, { status: 'failed', receipt })
      return receipt
    }
  }

  async export(input: Parameters<DocumentDeliveryServicePort['export']>[0]): Promise<ExportReceipt> {
    const known = await this.options.operations.lookup(input.runId, input.operationId)
    if (known) return (await this.lookup(input)) as ExportReceipt
    this.options.signalForRun?.(input.runId)?.throwIfAborted()
    await this.started({ runId: input.runId, operationId: input.operationId, requestDigest: input.requestDigest, kind: 'export', status: 'started' })
    let writing = false, destinationConflict = false
    try {
      const signal = this.options.signalForRun?.(input.runId)
      signal?.throwIfAborted()
      await this.options.authorize({ runId: input.runId, documentId: input.documentId, operation: 'export' })
      signal?.throwIfAborted()
      const currentDraft = await this.options.documents.read(input.documentId)
      if (currentDraft.epoch !== input.epoch || !isGlxV2Model(currentDraft.model) && !isHtmlDocument(currentDraft))
        throw new Error('请选择当前的 GLX 工程或 HTML 文档。目标文档已关闭或重开时请重新选择。')
      if (input.reuseDestination && (!input.destination || input.expectedRevision === undefined
        || input.format !== 'html-offline' || !isHtmlDocument(currentDraft)))
        throw new Error('未找到本次同一网页唯一已交付的离线目标，未更新文件。')
      const snapshot = input.expectedRevision === undefined || currentDraft.revision === input.expectedRevision
        ? currentDraft : this.options.documents.readRevision?.(input.documentId, input.expectedRevision)
      if (!snapshot || snapshot.epoch !== input.epoch || snapshot.documentId !== input.documentId
        || (isGlxV2Model(currentDraft.model) && input.expectedRevision !== undefined
          ? !isGlxV2Model(snapshot.model) || JSON.parse(snapshot.model.source).projectId !== JSON.parse(currentDraft.model.source).projectId
          : snapshot.revision !== currentDraft.revision || snapshot.revision !== input.revision)
        || input.expectedRevision !== undefined && snapshot.revision !== input.expectedRevision)
        throw new Error('未能取得已选的工程修订，未导出其他版本。')
      let bytes: Uint8Array, warnings: readonly string[]
      let matchesSavedSources: (() => boolean) | undefined, offlineHtml: string | undefined
      let sourcePaths: readonly string[] | undefined, navigationPaths: readonly string[] | undefined
      let reader: Awaited<ReturnType<typeof prepareGlxReader>> | undefined
      const archive = input.format === 'web-package'
      const readerProfile = input.options?.readerProfile
      const otherOptions = Object.keys(input.options ?? {}).some(key => key !== 'readerProfile' && key !== 'scope')
      if (isGlxV2Model(snapshot.model)) {
        if ((!archive && input.format !== 'html-offline' && input.format !== 'html-online') || otherOptions)
          throw new Error('请选择读者网页或网页包。使用 scope 指定选页或独立程序。')
        const session = this.options.documents.glxSession?.(snapshot.documentId)
        if (!session) throw new Error('GLX v2 导出服务尚未连接。')
        const { prepareGlxReader } = await import('../glx/GlxDelivery.js')
        reader = await prepareGlxReader(session, snapshot, { signal, profile: readerProfile, scope: input.options?.scope,
          renderOffice: this.options.documents.renderGlxOffice?.bind(this.options.documents) })
        bytes = reader.bytes
        warnings = reader.warnings(archive)
      } else {
        if (input.format !== 'html-offline' || otherOptions || input.options?.scope)
          throw new Error('独立 HTML 文档只支持离线网页，不使用课件页面或程序选项。')
        if (!this.options.buildHtml) throw new Error('独立网页导出尚未连接。')
        const built = await this.options.buildHtml(input.runId, snapshot, { readerProfile, signal })
        signal?.throwIfAborted()
        if (!built.bytes.byteLength) throw new Error('网页为空，未导出。')
        bytes = built.bytes
        warnings = built.warnings
        offlineHtml = built.offlineHtml
        matchesSavedSources = built.matchesSavedSources
        sourcePaths = built.sourcePaths
        navigationPaths = built.navigationPaths
      }
      const current = await this.options.documents.read(input.documentId)
      if (current.epoch !== snapshot.epoch || documentDigest(current.binding) !== documentDigest(snapshot.binding))
        throw new Error('文档身份或文件绑定在导出期间已变化')
      const generated: ExportReceipt = { status: 'generated', documentId: snapshot.documentId, epoch: snapshot.epoch, format: input.format,
        exportedRevision: snapshot.revision, currentRevision: current.revision, warnings, ...(offlineHtml && { offlineHtml }) }
      const exportSource = snapshot.binding.kind === 'file' ? { path: snapshot.binding.path,
        ...(isGlxV2Model(snapshot.model) && { projectId: JSON.parse(snapshot.model.source).projectId }) } : undefined
      await this.options.operations.patch(input.runId, input.operationId, { status: 'generated', receipt: generated, exportSource })
      const name = snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName
      const suggestedName = path.parse(name).name + (archive ? ' - 网页包.zip' : input.format === 'html-online' ? ' - 网页.html' : ' - 离线.html')
      const filename = await this.options.resolveExportDestination({ runId: input.runId, snapshot, requested: input.destination,
        format: input.format, suggestedName })
      if (input.reuseDestination && !sameWorkspacePath(filename, input.destination))
        throw new Error('原交付目标已变化，未更新文件。')
      if (!filename) return generated
      validateExportDestination(filename, input.format)
      // The target check drains open documents. Never wait on our own file lease.
      if (snapshot.binding.kind === 'file' && !path.relative(snapshot.binding.path, filename))
        throw new Error('离线网页不能覆盖当前原稿，请另选文件名。')
      signal?.throwIfAborted()
      const write = () => this.options.documents.withFileLease(input.documentId, async read => {
        const final = read()
        if (final.epoch !== snapshot.epoch || documentDigest(final.binding) !== documentDigest(snapshot.binding)
          || (input.expectedRevision === undefined || !reader) && final.revision !== snapshot.revision)
          throw new Error('导出写盘前文档身份或文件绑定已变化')
        signal?.throwIfAborted()
        await this.options.assertExportTarget?.(filename)
        const existing = await this.options.writer.inspect(filename)
        if (input.reuseDestination && !existing) throw new Error('原交付文件已不存在，未另建文件。')
        // A previous export may now be embedded or linked by the document.
        if (sourcePaths && await matchesHtmlSource(filename, sourcePaths, !!existing, navigationPaths)) {
          destinationConflict = true
          throw new Error('离线网页不能覆盖原稿引用的文件，请另选文件名。')
        }
        if (existing && (!this.options.writer.replaceExisting || !await this.options.operations.ownsExportVersion({
          runId: input.runId, documentId: input.documentId, epoch: input.epoch, path: filename, format: input.format, fileVersion: existing.fileVersion,
          taskRunIds: await this.options.taskRunIds?.(input.runId),
          explicitDestination: !input.reuseDestination && input.destination !== undefined,
          reuseDestination: input.reuseDestination,
          exportSource, publicationIdentity: existing.publicationIdentity,
        }))) {
          destinationConflict = true
          throw new Error('无法确认目标是本原件导出且未被改动的文件，已保留原文件。请用新文件名导出。')
        }
        const sha256 = reader && archive ? undefined : createHash('sha256').update(bytes).digest('hex')
        const prepared = async (publicationIdentity: string | null, contentSha256 = sha256) => {
          await this.options.operations.patch(input.runId, input.operationId,
            { status: 'writing', path: filename, contentSha256, publicationIdentity, receipt: generated })
        }
        signal?.throwIfAborted()
        // Only GLX can export a pinned historical revision. A saved HTML
        // revision includes the dependencies that its save just captured.
        if (!reader && input.expectedRevision !== undefined && !snapshot.dirty && snapshot.binding.kind === 'file') {
          const { path: file, version } = snapshot.binding
          if (await readDocumentFileVersion(file, snapshot.model.kind) !== version
            || !await sourceResourcesCurrent(path.dirname(file), snapshot.model.resources) || matchesSavedSources?.() === false)
            throw new Error('导出写盘前网页或关联文件已变化')
        }
        await prepared(null) // Without publication proof, a lost acknowledgement remains queryable as unknown.
        const publish = () => {
          if (reader && archive) {
            if (!this.options.writer.writeStream) throw new Error('流式网页包导出服务尚未连接')
            writing = true
            return this.options.writer.writeStream(filename, reader.archive(), existing ?? undefined, signal, prepared)
          }
          writing = true
          return existing
            ? this.options.writer.replaceExisting!(filename, bytes, existing, signal, prepared)
            : this.options.writer.writeNew(filename, bytes, signal, prepared)
        }
        const result = reader && !archive ? (await reader.withMedia(filename, publish)).result : await publish()
        writing = false
        return { ...generated, status: 'written' as const, path: filename, fileVersion: result.fileVersion, currentRevision: read().revision }
      })
      const receipt = this.options.withFileOperation ? await this.options.withFileOperation(write) : await write()
      try { await this.options.operations.patch(input.runId, input.operationId, { status: 'completed', receipt, fileVersion: receipt.fileVersion }) }
      catch (error) { throw new DocumentDeliveryOutcomeUnknown(error) }
      return receipt
    } catch (error) {
      if (error instanceof DocumentDeliveryOutcomeUnknown || writing && !(error instanceof DocumentSaveFailure && error.publication === 'not-published'))
        throw error instanceof DocumentDeliveryOutcomeUnknown ? error : new DocumentDeliveryOutcomeUnknown(error)
      const receipt = failedExport(input, error instanceof Error ? error.message : String(error))
      if (destinationConflict || error instanceof DocumentSaveFailure && error.code === 'export-version-conflict') receipt.destinationConflict = true
      await this.options.operations.patch(input.runId, input.operationId, { status: 'failed', receipt })
      return receipt
    }
  }
}
