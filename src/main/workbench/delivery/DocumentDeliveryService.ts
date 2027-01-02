import { DocumentSaveFailure, type DocumentSaveIdentity } from '../../../shared/workbench/documentSave'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { documentDigest, documentOperationDigest } from '../../../core/documents/documentDigest'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { matchesHtmlSource } from '../selectedExport'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import type { prepareGlxReader } from '../glx/GlxDelivery'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { readDocumentFileVersion } from '../documentJournal'
import { sourceResourcesCurrent } from '../documentSourceResources'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { isVideoFormat, validateExportDestination, type DeliveryExportRequest, type DeliveryFormat as ExportFormat,
  type DeliveryExportReceipt as ExportReceipt } from '../../../shared/workbench/documentDelivery'
import { gifDefaults, videoExportSchema, type VideoExportRequest, type VideoFormat } from '../../../shared/workbench/videoExport'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { DocumentDeliveryServicePort, ExportReceipt as ReaderReceipt, SaveReceipt } from '../../../shared/workbench/toolPorts'
import { DocumentDeliveryOperationStore, type DeliveryOperationRecord } from './DocumentDeliveryOperationStore'
import { workspacePicture } from '../video/originalPicture'
import type { PublishedPicture } from '../video/pictureReuse'

type RenderedAudio = Pick<ExportReceipt, 'hasAudio' | 'speechEnd'>
export function playbackSourceVersion(snapshot: DocumentSnapshot) {
  if (snapshot.dirty || snapshot.binding.kind !== 'file' || !snapshot.binding.version) return
  return documentOperationDigest([snapshot.binding.version, snapshot.model.resources])
}
type PreparedMovie = RenderedAudio & {
  path: string; warnings: readonly string[]; dispose(): Promise<void>
  pictureFrames?: string
  renderStats?: ExportReceipt['renderStats']
  playback?(signal: AbortSignal): Promise<PreparedPlayer>
  checkTarget?(filename: string): Promise<void>
  captureStatus?(): 'saved' | 'draft' | 'mismatch'
}
type PreparedPlayer = RenderedAudio & Pick<ExportReceipt, 'playerCheck'> & {
  bytes: Uint8Array; sourcePaths: string[]; navigationPaths?: string[]; warnings: readonly string[]
  matchesSavedSources?(): boolean
}

// Share only the temporary render of one explicit host submission. The two
// exports still enter through the gateway and publish independently.
export type RenderSamples = { seconds: number[]; frames: { seconds: number; url: string; sound?: string }[] }
export type VideoRenderOptions = {
  destination: string; paired?: boolean; samples?: RenderSamples; original?: string; keepUntil?: number
  submitted?: boolean; previous?: PublishedPicture
}
type VideoPair = {
  paired?: boolean
  submitted?: boolean
  previous?: { runId: string; operationId: string }
  samples?: () => RenderSamples | undefined
  rendered?: { source: string; key: string; settings: NonNullable<ExportReceipt['video']>; movie: PreparedMovie
    snapshot?: DocumentSnapshot; playbackSourceVersion?: string }
}
const videoPair = new AsyncLocalStorage<VideoPair>()

// Ctrl+S may advance the file contents while a movie is encoding. A Save As
// changes the binding even if the user later switches back to the same path.
function sameExportSource(snapshot: DocumentSnapshot, current: DocumentSnapshot, captured = false) {
  if (snapshot.documentId !== current.documentId || snapshot.epoch !== current.epoch) return false
  const before = snapshot.binding, now = current.binding
  if (captured && current.revision > snapshot.revision && before.kind === 'file' && now.kind === 'file')
    return before.bindingVersion === now.bindingVersion && sameWorkspacePath(before.path, now.path)
  return documentDigest(before) === documentDigest(now)
}

export async function withVideoPlaybackPair<T>(work: () => Promise<T>, options?: Omit<VideoPair, 'rendered'>): Promise<T> {
  const pair: VideoPair = { ...options }
  try {
    return await videoPair.run(pair, work)
  } finally {
    const movie = pair.rendered?.movie
    delete pair.rendered
    await movie?.dispose()
  }
}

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
  buildHtml?(runId: string, snapshot: DocumentSnapshot, options?: { archive?: boolean; readerProfile?: 'safe' | 'enhanced'; signal?: AbortSignal }):
    Promise<{ bytes: Uint8Array; warnings: readonly string[]; offlineHtml?: string; matchesSavedSources?: () => boolean
      sourcePaths?: readonly string[]; navigationPaths?: readonly string[] }>
  buildVideo?(snapshot: DocumentSnapshot, input: VideoExportRequest, signal: AbortSignal,
    render?: VideoRenderOptions):
    Promise<PreparedMovie | PreparedPlayer>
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

async function* movieChunks(filename: string) {
  yield* createReadStream(filename)
}

class SourceChanged extends Error {}

export function deliveryFailureCode(error: unknown): SaveReceipt['failureCode'] {
  const code = (error as { code?: string } | null)?.code
  if (error instanceof SourceChanged || code === 'version-conflict' || code === 'write-conflict') return 'write-conflict'
  if (error instanceof SyntaxError || code === 'source-syntax') return 'source-syntax'
  if (code === 'missing-audio') return code
}

function failedSave(input: { documentId: string; epoch: string; revision: number }, reason: string, dirty: boolean): SaveReceipt {
  return { status: 'rejected', documentId: input.documentId, epoch: input.epoch, currentRevision: input.revision, dirty, warnings: [], reason }
}

function failedExport(input: { documentId: string; epoch: string; revision: number; format: ExportFormat }, reason: string, status: 'rejected' | 'failed' = 'rejected'): ExportReceipt {
  return { status, documentId: input.documentId, epoch: input.epoch, format: input.format, currentRevision: input.revision, warnings: [], reason }
}

export class DocumentDeliveryService implements DocumentDeliveryServicePort {
  constructor(private readonly options: DocumentDeliveryServiceOptions) {}

  private async previousPicture(runId: string, snapshot: DocumentSnapshot, previous: NonNullable<VideoPair['previous']>) {
    const root = this.options.workspaceRoot?.(runId)
    if (!root || snapshot.binding.kind !== 'file') return
    const record = await this.options.operations.lookup(previous.runId, previous.operationId)
    if (record?.kind !== 'export' || record.status !== 'completed' || !record.path || !record.pictureFrames
      || !record.contentSha256 || !record.exportSource || !sameWorkspacePath(snapshot.binding.path, record.exportSource.path)
      || !isInsideRoot(root, record.path)) return
    const receipt = record.receipt as ExportReceipt | undefined
    if (receipt?.status !== 'written' || receipt.format !== 'mp4') return
    const file = await realpath(record.path)
    if (isInsideRoot(await realpath(root), file)) return { file, sha256: record.contentSha256, pictureFrames: record.pictureFrames }
  }

  private async started(record: DeliveryOperationRecord): Promise<void> {
    const result = await this.options.operations.start(record)
    if (!result.created) throw new DocumentDeliveryOutcomeUnknown()
  }

  async lookup(input: Parameters<DocumentDeliveryServicePort['lookup']>[0] & { format: VideoFormat }): Promise<ExportReceipt | null>
  async lookup(input: Parameters<DocumentDeliveryServicePort['lookup']>[0]): Promise<SaveReceipt | ReaderReceipt | null>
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
        throw new SourceChanged('文档版本已变化，请重新读取后再保存')
      this.options.signalForRun?.(input.runId)?.throwIfAborted()
      await this.options.authorize({ runId: input.runId, documentId: input.documentId, operation: 'save' })
      const filename = await this.options.resolveSaveDestination({ runId: input.runId, snapshot: before, requested: input.destination })
      if (!filename && before.binding.kind !== 'file') throw new Error('未命名文档尚无可保存位置')
      this.options.signalForRun?.(input.runId)?.throwIfAborted()
      const justBefore = await this.options.documents.read(input.documentId)
      if (justBefore.epoch !== before.epoch || justBefore.revision !== before.revision
        || documentDigest(justBefore.binding) !== documentDigest(before.binding)) throw new SourceChanged('保存准备期间文档或文件绑定已变化')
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
            const analysis = await savedPageAnalysis(root, snapshot.binding.path, snapshot.model.source, snapshot.model.resources)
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
      receipt.failureCode = deliveryFailureCode(error)
      await this.options.operations.patch(input.runId, input.operationId, { status: 'failed', receipt })
      return receipt
    }
  }

  async export(input: Parameters<DocumentDeliveryServicePort['export']>[0]): Promise<ReaderReceipt>
  async export(input: DeliveryExportRequest): Promise<ExportReceipt>
  async export(input: DeliveryExportRequest): Promise<ExportReceipt> {
    const known = await this.options.operations.lookup(input.runId, input.operationId)
    if (known) return (await this.lookup(input)) as ExportReceipt
    this.options.signalForRun?.(input.runId)?.throwIfAborted()
    await this.started({ runId: input.runId, operationId: input.operationId, requestDigest: input.requestDigest, kind: 'export', status: 'started' })
    let writing = false, destinationConflict = false
    let building: DocumentSnapshot | undefined
    let movie: PreparedMovie | undefined
    const pair = videoPair.getStore()
    let pairKey: string | undefined, pairSource: string | undefined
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
      // Only a player built from the already captured submission may follow
      // an edit. Never rebuild a past HTML revision from live dependencies.
      const captured = input.format === 'playback-html' && input.expectedRevision !== undefined
        && pair?.rendered?.snapshot?.revision === input.expectedRevision ? pair.rendered.snapshot : undefined
      const snapshot = captured ?? (input.expectedRevision === undefined || currentDraft.revision === input.expectedRevision
        ? currentDraft : this.options.documents.readRevision?.(input.documentId, input.expectedRevision))
      if (!snapshot || snapshot.epoch !== input.epoch || snapshot.documentId !== input.documentId
        || (captured ? !sameExportSource(captured, currentDraft, true)
          : isGlxV2Model(currentDraft.model) && input.expectedRevision !== undefined
          ? !isGlxV2Model(snapshot.model) || JSON.parse(snapshot.model.source).projectId !== JSON.parse(currentDraft.model.source).projectId
          : snapshot.revision !== currentDraft.revision || snapshot.revision !== input.revision)
        || input.expectedRevision !== undefined && snapshot.revision !== input.expectedRevision)
        throw new SourceChanged('未能取得已选的工程修订，未导出其他版本。')
      const submittedMovie = pair?.submitted && input.expectedRevision !== undefined && !snapshot.dirty
        && snapshot.binding.kind === 'file' && isHtmlDocument(snapshot) && (input.format === 'mp4' || !!captured)
      let body: Uint8Array | AsyncIterable<Uint8Array>, warnings: readonly string[]
      let video: ExportReceipt['video'], movieDestination: string | null = null
      const rendered: RenderedAudio & Pick<ExportReceipt, 'playerCheck' | 'renderStats' | 'playbackSourceVersion'> = {}
      let matchesSavedSources: (() => boolean) | undefined, offlineHtml: string | undefined
      let sourcePaths: readonly string[] | undefined, navigationPaths: readonly string[] | undefined
      let reader: Awaited<ReturnType<typeof prepareGlxReader>> | undefined
      const archive = input.format === 'web-package'
      const name = snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName
      const resolveDestination = (suffix: string) => this.options.resolveExportDestination({ runId: input.runId, snapshot,
        requested: input.destination, format: input.format, suggestedName: path.parse(name).name + suffix })
      const readerProfile = input.options?.readerProfile
      const otherOptions = Object.keys(input.options ?? {}).some(key => key !== 'readerProfile' && key !== 'scope')
      if (isVideoFormat(input.format)) {
        const player = input.format === 'playback-html'
        const gif = input.format === 'gif'
        if (!this.options.buildVideo || !player && !this.options.writer.writeStream) throw new Error('视频导出服务尚未连接。')
        const buildSignal = signal ?? new AbortController().signal
        if (pair) pairSource = JSON.stringify([input.runId, snapshot.documentId, snapshot.epoch, snapshot.revision, snapshot.binding])
        const previous = player && pairSource && pair?.rendered?.source === pairSource ? pair.rendered : undefined
        const { pictureFrom, keepUntil } = input.options ?? {}
        if (keepUntil !== undefined && (!pictureFrom || !Number.isFinite(keepUntil) || keepUntil <= 0))
          throw new Error('保留片头需要指定原 MP4 和大于零的截止秒数。')
        if (pictureFrom && (gif || input.format === 'webm' || !isHtmlDocument(snapshot) || input.options?.audio === false))
          throw new Error('沿用画面需要独立网页原稿和有声 MP4。')
        const original = pictureFrom && previous?.settings.pictureFrom !== pictureFrom
          ? await workspacePicture(this.options.workspaceRoot?.(input.runId), pictureFrom, buildSignal) : undefined
        const { duration: defaultDuration, width = gif ? gifDefaults.width : 1920, height = gif ? gifDefaults.height : 1080,
          fps = gif ? gifDefaults.fps : 30, audio = !gif, pageId, scope, framing, stageSelector, hideSelector,
          startTime = gif ? gifDefaults.startTime : undefined, loop = gif ? gifDefaults.loop : undefined } = {
            ...previous?.settings, ...input.options, ...original?.options }
        // Replacing the ending keeps the original frame geometry and rate,
        // but the new cut may end earlier or later. A pure remix still keeps all frames.
        const duration = keepUntil ? input.options?.duration ?? defaultDuration : defaultDuration
        if (duration === undefined) throw new Error('请用 options.duration 指定播放时长（秒）。')
        if (keepUntil && original && keepUntil > original.options.duration) throw new Error('保留画面的时长超过原片。')
        if (keepUntil && keepUntil > duration) throw new Error('保留画面的时长超过新片。')
        if (scope || readerProfile || pageId && !isGlxV2Model(snapshot.model))
          throw new Error('成片不使用读者网页选项，仅 GLX 可指定起始页 pageId。')
        if (isGlxV2Model(snapshot.model) && (player || framing || stageSelector || hideSelector))
          throw new Error('自定义取景与纯播放 HTML 仅适用于独立 HTML 原稿。')
        video = { duration, width, height, fps, audio, ...(pageId && { pageId }),
          ...(startTime !== undefined && { startTime }), ...(loop !== undefined && { loop }),
          ...(isHtmlDocument(snapshot) && { framing: framing ?? 'page' }),
          ...(stageSelector && { stageSelector }), ...(hideSelector && { hideSelector }) }
        const request = videoExportSchema.parse({ ...video, requestId: randomUUID(), documentId: snapshot.documentId,
          epoch: snapshot.epoch, revision: snapshot.revision, format: input.format, mode: 'frames',
          bindingVersion: snapshot.binding.kind === 'file' ? snapshot.binding.bindingVersion : null })
        movieDestination = await resolveDestination(player ? ' - 纯播放.html' : '.' + input.format)
        if (!movieDestination) throw new Error('没有获准写入成品的目录。')
        validateExportDestination(movieDestination, input.format)
        if (original && sameWorkspacePath(original.file, movieDestination)) throw new Error('请另存到不同于原片的文件。')
        // The player uses the same mix whether the MP4 reused an earlier picture or drew it here.
        if (pair && pair.paired !== false && isHtmlDocument(snapshot) && (player || input.format === 'mp4'))
          pairKey = JSON.stringify([width, height, fps, duration, audio, request.stageSelector, request.hideSelector])
        // Only the MP4 copies the picture stream. An independently requested
        // player can still take its timing from that file and play the source.
        if (pictureFrom && !player) {
          video.pictureFrom = pictureFrom
          if (keepUntil) video.keepUntil = keepUntil
        }
        const playback = pairKey && previous?.key === pairKey ? previous.movie.playback : undefined
        if (captured && !playback) throw new Error('播放页与已捕获的成片设置不一致，未使用其他修订。')
        const samples = input.format === 'mp4' ? pair?.samples?.() : undefined
        const paired = !!pairKey && !player && !pair?.rendered
        const submitted = !!submittedMovie && !player && !pictureFrom
        const prior = submitted && pair?.previous
          ? await this.previousPicture(input.runId, snapshot, pair.previous).catch(() => undefined) : undefined
        building = snapshot
        const built = playback ? await playback(buildSignal)
          : player ? await this.options.buildVideo(snapshot, request, buildSignal)
          : await this.options.buildVideo(snapshot, request, buildSignal,
            { destination: movieDestination, paired, samples, original: original?.file, keepUntil, submitted, previous: prior })
        building = undefined
        if ('bytes' in built) {
          if (built.playerCheck) rendered.playerCheck = built.playerCheck
          if (playback) {
            rendered.renderStats = { frames: 0, redrawn: 0, encoded: 0, reusedPrefix: 0, reusedSuffix: 0, sharedMix: !!built.hasAudio }
            if (previous?.playbackSourceVersion) rendered.playbackSourceVersion = previous.playbackSourceVersion
          }
          matchesSavedSources = built.matchesSavedSources
          sourcePaths = built.sourcePaths
          navigationPaths = built.navigationPaths
          body = built.bytes
        } else {
          movie = built
          if (built.renderStats) rendered.renderStats = built.renderStats
          body = movieChunks(movie.path)
        }
        if (built.hasAudio !== undefined) rendered.hasAudio = built.hasAudio
        if (built.speechEnd !== undefined) rendered.speechEnd = built.speechEnd
        warnings = built.warnings
      } else if (isGlxV2Model(snapshot.model)) {
        if ((!archive && input.format !== 'html-offline' && input.format !== 'html-online') || otherOptions)
          throw new Error('请选择读者网页或网页包。使用 scope 指定选页或独立程序。')
        const session = this.options.documents.glxSession?.(snapshot.documentId)
        if (!session) throw new Error('GLX v2 导出服务尚未连接。')
        const { prepareGlxReader } = await import('../glx/GlxDelivery.js')
        reader = await prepareGlxReader(session, snapshot, { signal, profile: readerProfile, scope: input.options?.scope,
          renderOffice: this.options.documents.renderGlxOffice?.bind(this.options.documents) })
        body = archive ? reader.archive() : reader.bytes
        warnings = reader.warnings(archive)
      } else {
        if (!archive && input.format !== 'html-offline' || otherOptions || input.options?.scope)
          throw new Error('独立 HTML 支持离线网页、网页包、纯播放 HTML、MP4、WebM 和 GIF，请使用对应格式的选项。')
        if (!this.options.buildHtml) throw new Error('独立网页导出尚未连接。')
        const built = await this.options.buildHtml(input.runId, snapshot, { readerProfile, signal, archive })
        signal?.throwIfAborted()
        if (!built.bytes.byteLength) throw new Error('网页为空，未导出。')
        body = built.bytes
        warnings = built.warnings
        offlineHtml = built.offlineHtml
        matchesSavedSources = built.matchesSavedSources
        sourcePaths = built.sourcePaths
        navigationPaths = built.navigationPaths
      }
      const current = await this.options.documents.read(input.documentId)
      if (!sameExportSource(snapshot, current, submittedMovie))
        throw new SourceChanged('文档身份或文件绑定在导出期间已变化')
      const generated: ExportReceipt = { status: 'generated', documentId: snapshot.documentId, epoch: snapshot.epoch, format: input.format,
        exportedRevision: snapshot.revision, currentRevision: current.revision, warnings, ...(offlineHtml && { offlineHtml }),
        ...(video && { video }), ...rendered }
      if (input.format === 'playback-html' && video && !captured && matchesSavedSources?.() === true)
        generated.playbackSourceVersion = playbackSourceVersion(snapshot)
      if (input.format === 'mp4' && submittedMovie && movie?.captureStatus?.() === 'saved')
        generated.playbackSourceVersion = playbackSourceVersion(snapshot)
      const exportSource = snapshot.binding.kind === 'file' ? { path: snapshot.binding.path,
        ...(isGlxV2Model(snapshot.model) && { projectId: JSON.parse(snapshot.model.source).projectId }) } : undefined
      await this.options.operations.patch(input.runId, input.operationId, { status: 'generated', receipt: generated, exportSource,
        ...(movie?.pictureFrames && { pictureFrames: movie.pictureFrames }) })
      const filename = movieDestination ?? await resolveDestination(archive ? ' - 网页包.zip' : input.format === 'html-online' ? ' - 网页.html' : ' - 离线.html')
      if (input.reuseDestination && !sameWorkspacePath(filename, input.destination))
        throw new Error('原交付目标已变化，未更新文件。')
      if (!filename) return generated
      if (!movieDestination) validateExportDestination(filename, input.format)
      // The target check drains open documents. Never wait on our own file lease.
      if (snapshot.binding.kind === 'file' && !path.relative(snapshot.binding.path, filename))
        throw new Error('离线网页不能覆盖当前原稿，请另选文件名。')
      signal?.throwIfAborted()
      const write = () => this.options.documents.withFileLease(input.documentId, async read => {
        const final = read()
        if (!sameExportSource(snapshot, final, submittedMovie))
          throw new SourceChanged('导出写盘前文档身份或文件绑定已变化')
        if (final.revision !== snapshot.revision && !submittedMovie && !(reader && input.expectedRevision !== undefined))
          throw new SourceChanged('导出期间原稿已有修改，未写入其他版本。')
        signal?.throwIfAborted()
        await this.options.assertExportTarget?.(filename)
        const existing = await this.options.writer.inspect(filename)
        if (input.reuseDestination && !existing) throw new Error('原交付文件已不存在，未另建文件。')
        await movie?.checkTarget?.(filename)
        // A previous export may now be embedded or linked by the document.
        if (sourcePaths && await matchesHtmlSource(filename, sourcePaths, !!existing, navigationPaths)) {
          destinationConflict = true
          throw new Error('导出文件不能覆盖原稿引用的文件，请另选文件名。')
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
        const sha256 = body instanceof Uint8Array ? createHash('sha256').update(body).digest('hex') : undefined
        const prepared = async (publicationIdentity: string | null, contentSha256 = sha256) => {
          await this.options.operations.patch(input.runId, input.operationId,
            { status: 'writing', path: filename, contentSha256, publicationIdentity, receipt: generated })
        }
        signal?.throwIfAborted()
        // Check the bound file against the version known to the session.
        // A later save cannot substitute dependencies for the captured ones.
        if (isHtmlDocument(snapshot) && input.expectedRevision !== undefined && !snapshot.dirty && snapshot.binding.kind === 'file') {
          const file = snapshot.binding.path
          const version = submittedMovie && final.binding.kind === 'file' ? final.binding.version : snapshot.binding.version
          // A separate export may also be pinned to a saved edit. Its live
          // capture can include an unsaved script even when disk is unchanged.
          const capture = (movie ?? (submittedMovie ? pair?.rendered?.movie : undefined))?.captureStatus?.()
          if (await readDocumentFileVersion(file, snapshot.model.kind) !== version
            || capture === 'mismatch' || matchesSavedSources?.() === false)
            throw new SourceChanged('导出写盘前网页或关联文件已变化')
          // A verified movie and its player no longer read the live files.
          // A post-capture script edit belongs to the next revision.
          if (submittedMovie && capture === 'draft' || !await sourceResourcesCurrent(path.dirname(file), snapshot.model.resources)) {
            if (!submittedMovie || !capture) throw new SourceChanged('导出写盘前网页或关联文件已变化')
            generated.warnings = [...warnings, '使用已捕获的原稿，未包含关联文件的新改动。']
          }
        }
        await prepared(null) // Without publication proof, a lost acknowledgement remains queryable as unknown.
        const publish = () => {
          if (!(body instanceof Uint8Array)) {
            if (!this.options.writer.writeStream) throw new Error('流式导出服务尚未连接')
            writing = true
            return this.options.writer.writeStream(filename, body, existing ?? undefined, signal, prepared)
          }
          writing = true
          return existing
            ? this.options.writer.replaceExisting!(filename, body, existing, signal, prepared)
            : this.options.writer.writeNew(filename, body, signal, prepared)
        }
        const result = reader && !archive ? (await reader.withMedia(filename, publish)).result : await publish()
        writing = false
        return { ...generated, status: 'written' as const, path: filename, fileVersion: result.fileVersion, currentRevision: read().revision }
      })
      const receipt = this.options.withFileOperation ? await this.options.withFileOperation(write) : await write()
      try { await this.options.operations.patch(input.runId, input.operationId, { status: 'completed', receipt, fileVersion: receipt.fileVersion }) }
      catch (error) {
        // The writer succeeded. Resolve this ticket before disposing the only
        // capture that can still supply the submitted movie's player.
        const published = submittedMovie && movie?.playback ? await this.lookup(input).catch(() => null) : null
        if (published?.status !== 'written') throw new DocumentDeliveryOutcomeUnknown(error)
      }
      if (pair && pairSource && pairKey && video && movie?.playback && !pair.rendered) {
        pair.rendered = { source: pairSource, key: pairKey, settings: video, movie, snapshot: submittedMovie ? snapshot : undefined,
          playbackSourceVersion: receipt.playbackSourceVersion }
        movie = undefined // The submission now owns cleanup, including on early return.
      }
      return receipt
    } catch (error) {
      if (error instanceof DocumentDeliveryOutcomeUnknown || writing && !(error instanceof DocumentSaveFailure && error.publication === 'not-published'))
        throw error instanceof DocumentDeliveryOutcomeUnknown ? error : new DocumentDeliveryOutcomeUnknown(error)
      const receipt = failedExport(input, error instanceof Error ? error.message : String(error))
      receipt.failureCode = deliveryFailureCode(error)
      if (building && !this.options.signalForRun?.(input.runId)?.aborted) {
        if (input.format === 'mp4') receipt.playbackSourceVersion = playbackSourceVersion(building)
        // Only a transient interruption before publication may be retried.
        // Syntax errors, missing inputs and lost write receipts need different handling.
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (code && ['EBUSY', 'ETIMEDOUT', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED', 'ECONNRESET'].includes(code))
          receipt.videoBuildFailed = true
      }
      // A failed companion refers to the movie's captured submission, not
      // whichever draft happens to be open when its build fails.
      const original = pair?.rendered
      if (input.format === 'playback-html' && original?.snapshot && original.source === pairSource && original.key === pairKey) {
        const capture = original.movie.captureStatus?.()
        if (capture === 'saved' || capture === 'draft')
          receipt.playbackSourceVersion = playbackSourceVersion(original.snapshot)
      }
      if (destinationConflict || error instanceof DocumentSaveFailure && error.code === 'export-version-conflict') receipt.destinationConflict = true
      await this.options.operations.patch(input.runId, input.operationId, { status: 'failed', receipt })
      return receipt
    } finally {
      await movie?.dispose()
    }
  }
}
