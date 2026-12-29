import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DocumentHostService } from '../DocumentHostService'
import type { ExecutionDesktopService } from '../execution/ExecutionDesktopService'
import { trustedRunDocumentIds } from '../execution/executionOutcome'
import type { ImageGenerationService } from './ImageGenerationService'
import type { ImageJobSnapshot, ImageModelSelection } from '../../../shared/workbench/images'
import { imageEditorReceiptSchema, imageResultsRequestSchema, type ImageEditorRequest, type ImageResultEvent, type ImageResultOwner, type ImageResultView, type WorkspaceImageChoice } from '../../../shared/workbench/imageResultsDesktop'
import { editorReceipt, prepareImageEditorJob } from './imageEditorJob'
import { imageThumbnail } from '../imageThumbnail'
import type { DocumentOperationResult } from '../../../shared/workbench/document'
import type { ToolResult } from '../../../shared/workbench/tools'
import { documentDigest } from '../../../core/documents/documentDigest'
import { committedFact } from '../../../core/tools/modelToolResult'
import { prepareHtmlAuthorFieldEdit, readHtmlAuthorField } from '../../../core/tools/ToolTargets'
import { locateHtmlAuthorRecordSource } from '../../../shared/html/htmlSourceLocator'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { prepareGlxImage } from '../../../core/v2/glxImage'

type Request = ReturnType<typeof imageResultsRequestSchema.parse>
type ActionRequest = Extract<Request, { type: 'apply' | 'edit' }>
interface Action { version: 1; input: ActionRequest | ReturnType<typeof imageEditorReceiptSchema.parse>; digest: string; runId: string; source: ImageResultEvent['source']; result?: DocumentOperationResult; childJobId?: string }
interface ReleaseIntent { version: 1; workspaceId: string; conversationId: string; runIds: string[] }
export interface ImageResultsDesktopOptions {
  directory: string
  images: ImageGenerationService
  documents: DocumentHostService
  execution: Pick<ExecutionDesktopService, 'conversations' | 'runs' | 'events' | 'appendExternalEvent'>
  selection(runId: string, operation: 'generate' | 'edit'): ImageModelSelection | Promise<ImageModelSelection>
  onError?(error: unknown): void
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const imageOperations = new Set(['image.generate', 'image.edit', 'image.status', 'file.read'])
function applicationReceipt(name: string, result: ToolResult | undefined, jobId: string) {
  if (!imageOperations.has(name) || result?.kind !== 'read') return
  const data = result.data as { job?: unknown; jobId?: unknown; kind?: unknown } | null
  if (name === 'file.read' ? data?.kind !== 'image' || data.jobId !== jobId : data?.job !== jobId) return
  return committedFact(name, result)
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const labels = { preparing: '正在准备图片', running: '正在生成图片', ready: '图片已生成', unapplied: '任务停止后取得图片，尚未应用', stopped: '已停止', unknown: '结果未知，不自动重试', failed: '图片请求失败' }

/** UI authority is checked against durable conversation ownership, never against a caller-provided path. */
export class ImageResultsDesktopService {
  private sink?: (event: ImageResultEvent) => void
  private readonly pending = new Map<string, { digest: string; promise: Promise<unknown>; workspaceId: string; conversationId: string; controller?: AbortController }>()
  private readonly ownerCache = new Map<string, ImageResultOwner>()
  private readonly deleting = new Set<string>()
  private tail = Promise.resolve()
  private disposed = false
  private readonly stop: () => void
  private readonly stopSettled: () => void
  constructor(private readonly options: ImageResultsDesktopOptions) {
    this.stop = options.images.subscribe(job => this.enqueue(() => this.publish(job)))
    this.stopSettled = options.images.subscribeSettled(() => this.requestCollect())
    this.requestCollect()
  }
  setEventSink(sink?: (event: ImageResultEvent) => void) { this.sink = sink }
  private report(error: unknown) { try { this.options.onError?.(error) } catch { /* Diagnostics cannot alter a successful operation. */ } }
  private enqueue(work: () => Promise<void>) {
    if (this.disposed) return
    this.tail = this.tail.then(work).catch(error => this.report(error))
  }
  async flush() { await this.tail }
  dispose() { this.disposed = true; this.stop(); this.stopSettled(); this.sink = undefined }
  private actionFile(actionId: string) { return path.join(this.options.directory, `${actionId}.json`) }
  private deletionKey(owner: Pick<ImageResultOwner, 'workspaceId' | 'conversationId'>) { return `${owner.workspaceId}:${owner.conversationId}` }
  private releaseFile(owner: Pick<ImageResultOwner, 'workspaceId' | 'conversationId'>) {
    return path.join(this.options.directory, 'released', `${createHash('sha256').update(this.deletionKey(owner)).digest('hex')}.json`)
  }
  private async releaseIntent(filename: string): Promise<ReleaseIntent | undefined> {
    let value: ReleaseIntent
    try { value = JSON.parse(await fs.readFile(filename, 'utf8')) as ReleaseIntent }
    catch (error) { if (missing(error)) return; throw error }
    if (value.version !== 1 || !value.workspaceId || !value.conversationId || !Array.isArray(value.runIds)
      || value.runIds.some(runId => typeof runId !== 'string' || !runId)
      || this.releaseFile(value) !== filename) throw new Error('图片资源释放记录损坏，已停止清理')
    return value
  }
  /** Called before the durable conversation delete. A surviving conversation keeps every result. */
  async prepareConversationDeletion(input: { workspaceId: string; conversationId: string; runIds: readonly string[] }): Promise<void> {
    const key = this.deletionKey(input), filename = this.releaseFile(input)
    this.deleting.add(key)
    try {
      const pending = [...this.pending.values()].filter(item => this.deletionKey(item) === key)
      for (const item of pending) item.controller?.abort()
      await Promise.allSettled(pending.map(item => item.promise))
      const prior = await this.releaseIntent(filename)
      const intent: ReleaseIntent = { version: 1, workspaceId: input.workspaceId, conversationId: input.conversationId,
        runIds: [...new Set([...(prior?.runIds ?? []), ...input.runIds])] }
      await fs.mkdir(path.dirname(filename), { recursive: true })
      const temporary = `${filename}.${randomUUID()}.tmp`
      try { const file = await fs.open(temporary, 'wx'); try { await file.writeFile(JSON.stringify(intent)); await file.sync() } finally { await file.close() }; await fs.rename(temporary, filename) }
      finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    } catch (error) { this.deleting.delete(key); throw error }
  }
  abortConversationDeletion(owner: Pick<ImageResultOwner, 'workspaceId' | 'conversationId'>) { this.deleting.delete(this.deletionKey(owner)) }
  requestCollect() { this.enqueue(() => this.collectReleased()) }
  private async collectReleased(): Promise<void> {
    const root = path.join(this.options.directory, 'released')
    const names = await fs.readdir(root).catch(error => { if (missing(error)) return [] as string[]; throw error })
    for (const name of names.filter(value => /^[a-f0-9]{64}\.json$/.test(value))) {
      const filename = path.join(root, name), intent = await this.releaseIntent(filename)
      if (!intent || await this.options.execution.conversations.readConversation(intent)) continue
      const live = (await Promise.all((await this.options.execution.conversations.listWorkspaces())
        .map(space => this.options.execution.conversations.listConversations(space.workspaceId)))).flat()
      const protectedRuns = new Set(live.flatMap(conversation => [...conversation.runIndex.builtinRunIds, ...conversation.runIndex.externalRunIds]))
      const actions = (await this.actions()).filter(action => action.input.workspaceId === intent.workspaceId && action.input.conversationId === intent.conversationId)
      const released = [...new Set([...intent.runIds, ...actions.map(action => action.runId)])].filter(runId => !protectedRuns.has(runId))
      const result = await this.options.images.releaseRunJobs(released)
      if (result.deferred) continue
      for (const action of actions) await fs.rm(this.actionFile(action.input.actionId), { force: true })
      await fs.rm(filename, { force: true })
      this.deleting.delete(this.deletionKey(intent))
    }
  }
  private async action(actionId: string): Promise<Action | undefined> {
    if (!/^[a-f0-9-]{36}$/i.test(actionId)) return
    try {
      const value = JSON.parse(await fs.readFile(this.actionFile(actionId), 'utf8')) as Action
      // Receipt history only needs a document identity. Older addresses must
      // never execute, but must not block reading independent jobs either.
      const parsed = value.input.type === 'apply' && typeof value.input.target?.documentId === 'string'
        ? value.input : value.input.type === 'from-editor' ? imageEditorReceiptSchema.parse(value.input) : imageResultsRequestSchema.parse(value.input)
      if (value.version !== 1 || !('actionId' in parsed) || parsed.actionId !== actionId || value.digest !== digest(parsed) || value.runId !== `image-result:${actionId}`) throw new Error('图片操作票据无效，未重新执行')
      return value
    } catch (error) { if (missing(error)) return; throw error }
  }
  private async store(value: Action) {
    await fs.mkdir(this.options.directory, { recursive: true })
    const filename = this.actionFile(value.input.actionId), temporary = `${filename}.${randomUUID()}.tmp`
    try { const file = await fs.open(temporary, 'wx'); try { await file.writeFile(JSON.stringify(value)); await file.sync() } finally { await file.close() }; await fs.rename(temporary, filename) }
    finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
  }
  private async actions(): Promise<Action[]> {
    let names: string[]
    try { names = await fs.readdir(this.options.directory) } catch (error) { if (missing(error)) return []; throw error }
    const result: Action[] = []
    for (const name of names.filter(value => /^[a-f0-9-]{36}\.json$/i.test(value))) { const value = await this.action(name.slice(0, -5)); if (value) result.push(value) }
    return result
  }
  private async ownership(owner: ImageResultOwner, job: ImageJobSnapshot): Promise<ImageResultEvent['source']> {
    if (owner.runId !== job.runId || owner.jobId !== job.jobId) throw new Error('图片任务与请求身份不一致')
    const conversation = await this.options.execution.conversations.readConversation(owner)
    if (!conversation) throw new Error('图片所属会话已不存在')
    if (conversation.runIndex.builtinRunIds.includes(job.runId)) {
      const run = await this.options.execution.runs.read(job.runId)
      const owned = run && run.input.conversationId === owner.conversationId && (job.documentId.startsWith('workspace:')
        ? run.input.workspaceRoot && job.documentId === `workspace:${documentDigest({ root: run.input.workspaceRoot })}`
        : trustedRunDocumentIds(run).includes(job.documentId))
      if (!owned) throw new Error('图片运行不属于该会话文档')
      return 'builtin'
    }
    if (conversation.runIndex.externalRunIds.includes(job.runId)) return 'external-mcp'
    if (job.runId.startsWith('image-result:')) {
      const action = await this.action(job.runId.slice('image-result:'.length))
      if (action?.input.type === 'from-editor' && action.childJobId === job.jobId && action.input.documentId === job.documentId
        && action.input.workspaceId === owner.workspaceId && action.input.conversationId === owner.conversationId) return 'builtin'
      if (action?.input.type === 'edit' && action.childJobId === job.jobId && action.input.workspaceId === owner.workspaceId && action.input.conversationId === owner.conversationId) {
        const parent = await this.options.images.read(action.input.jobId)
        return this.ownership(action.input, parent)
      }
    }
    throw new Error('图片运行不属于当前会话')
  }
  private async locate(job: ImageJobSnapshot): Promise<ImageResultOwner | undefined> {
    const cached = this.ownerCache.get(job.jobId)
    if (cached) { try { await this.ownership(cached, job); return cached } catch { this.ownerCache.delete(job.jobId); return } }
    if (job.runId.startsWith('image-result:')) {
      const action = await this.action(job.runId.slice('image-result:'.length))
      if (action) {
        const owner = { workspaceId: action.input.workspaceId, conversationId: action.input.conversationId, runId: job.runId, jobId: job.jobId }
        await this.ownership(owner, job); this.ownerCache.set(job.jobId, owner); return owner
      }
    }
    for (const workspace of await this.options.execution.conversations.listWorkspaces()) for (const conversation of await this.options.execution.conversations.listConversations(workspace.workspaceId)) {
      if (!conversation.runIndex.builtinRunIds.includes(job.runId) && !conversation.runIndex.externalRunIds.includes(job.runId)) continue
      const owner = { workspaceId: workspace.workspaceId, conversationId: conversation.conversationId, runId: job.runId, jobId: job.jobId }
      await this.ownership(owner, job); this.ownerCache.set(job.jobId, owner); return owner
    }
  }
  /** An unavailable historical owner excludes only its job. Direct reads still verify the owner. */
  private async listedOwner(job: ImageJobSnapshot) {
    try { return await this.locate(job) }
    catch (error) { this.report(error); return undefined }
  }
  private async publish(job: ImageJobSnapshot) {
    const owner = await this.locate(job)
    if (!owner || this.disposed) return
    const source = await this.ownership(owner, job), event = { ...owner, job, source, userRequested: job.runId.startsWith('image-result:') }
    try { this.sink?.(structuredClone(event)) } catch (error) { this.report(error) }
    await this.options.execution.appendExternalEvent({ eventId: `image:${job.jobId}:${digest(job)}`, itemId: `image:${job.jobId}`,
      conversationId: owner.conversationId, runId: job.runId, taskId: job.jobId, source, type: 'image', update: 'snapshot', time: Date.parse(job.updatedAt),
      data: { jobId: job.jobId, documentId: job.documentId, status: job.status, label: labels[job.status], resourceIds: job.resources.map(resource => resource.resourceId), ...(job.failure ? { error: job.failure.message } : {}) } })
  }
  async read(owner: ImageResultOwner): Promise<ImageResultView> {
    const job = await this.options.images.read(owner.jobId), source = await this.ownership(owner, job)
    this.ownerCache.set(job.jobId, owner)
    const applications = (await this.actions()).filter(action => action.input.type === 'apply' && action.input.jobId === job.jobId && action.input.conversationId === owner.conversationId && action.result)
      .map(action => ({ actionId: action.input.actionId, documentId: (action.input as Extract<ActionRequest, { type: 'apply' }>).target.documentId, result: action.result! }))
    // Automatic composition is already durable in the normal execution receipt;
    // reading it does not create another application/action store.
    const run = source === 'builtin' ? await this.options.execution.runs.read(job.runId) : undefined
    for (const tool of run?.tools ?? []) {
      const receipt = applicationReceipt(tool.call.name, tool.result, job.jobId)
      if (receipt && !applications.some(value => value.result.operationId === receipt.operationId))
        applications.push({ actionId: receipt.operationId, documentId: receipt.documentId, result: receipt })
    }
    if (source === 'external-mcp') {
      const projection = await this.options.execution.events.snapshot(owner.conversationId)
      for (const item of projection.items) {
        if (item.source !== 'external-mcp' || item.runId !== job.runId || item.type !== 'tool'
          || !imageOperations.has(item.data.toolName ?? '')) continue
        // Ordinary file reads have no application receipt. Avoid pulling their
        // potentially large source blobs into every image card refresh.
        if (item.data.toolName === 'file.read' && !item.data.operationId) continue
        const output = item.data.output ?? (item.data.outputRef
          ? Buffer.from(await this.options.execution.events.readBlob(owner.conversationId, item.data.outputRef)).toString('utf8') : undefined)
        if (!output) continue
        let result: ToolResult
        try { result = JSON.parse(output) as ToolResult } catch { continue }
        const receipt = applicationReceipt(item.data.toolName!, result, job.jobId)
        if (receipt && !applications.some(value => value.result.operationId === receipt.operationId))
          applications.push({ actionId: receipt.operationId, documentId: receipt.documentId, result: receipt })
      }
    }
    return { workspaceId: owner.workspaceId, conversationId: owner.conversationId, runId: job.runId, job, source, applications, userRequested: job.runId.startsWith('image-result:') }
  }
  async list(owner: Pick<ImageResultOwner, 'workspaceId' | 'conversationId'>): Promise<ImageResultView[]> {
    if (!await this.options.execution.conversations.readConversation(owner)) throw new Error('会话已不存在')
    const results: ImageResultView[] = []
    for (const job of await this.options.images.list()) {
      const located = await this.listedOwner(job)
      if (located?.workspaceId === owner.workspaceId && located.conversationId === owner.conversationId) { results.push(await this.read(located)); this.enqueue(() => this.publish(job)) }
    }
    return results
  }
  async preview(owner: ImageResultOwner & { resourceId: string }) {
    return this.resultImage(await this.read(owner), owner.resourceId)
  }
  private async resultImage(view: ImageResultView, resourceId: string) {
    const resource = view.job.resources.find(value => value.resourceId === resourceId)
    if (!resource) throw new Error('资源不属于该图片成果')
    const image = await this.options.images.readOwnedResultResourceFromJob({ jobId: view.job.jobId,
      sourceRunId: view.job.runId, sourceDocumentId: view.job.documentId, resourceId: resource.resourceId })
    return { bytes: image.bytes, mimeType: image.mimeType, width: resource.width, height: resource.height }
  }
  private async workspaceScope(workspaceId: string) {
    const workspace = await this.options.execution.conversations.readWorkspace(workspaceId)
    if (!workspace) throw new Error('当前工作空间不存在')
    return `workspace:${documentDigest({ root: workspace.rootPath })}`
  }
  /** Read-only image picker. Do not publish timeline events or start tools. */
  private async choices(workspaceId: string): Promise<WorkspaceImageChoice[]> {
    const scope = await this.workspaceScope(workspaceId)
    const [jobs, downloaded] = await Promise.all([
      this.options.images.list('completed'), this.options.images.listWorkspaceResources(scope),
    ])
    const entries: Array<{ time: number; item: WorkspaceImageChoice }> = []
    for (const job of jobs) {
      const owner = await this.listedOwner(job)
      if (owner?.workspaceId !== workspaceId || this.deleting.has(this.deletionKey(owner))) continue
      for (const { resourceId, width, height } of job.resources) {
        entries.push({ time: Date.parse(job.updatedAt), item: {
          ref: { kind: 'job', workspaceId, conversationId: owner.conversationId, runId: job.runId, jobId: job.jobId, resourceId },
          kind: job.operation, width, height,
        } })
      }
    }
    for (const { resourceId, source, width, height, time } of downloaded) {
      entries.push({ time, item: { ref: { kind: 'workspace', workspaceId, resourceId },
        kind: source.kind === 'agent-result' ? 'agent' : 'search', source, width, height } })
    }
    return entries.sort((a, b) => b.time - a.time).map(entry => entry.item)
  }
  private async readChoice(ref: WorkspaceImageChoice['ref'], thumbnail: boolean) {
    const image = ref.kind === 'workspace'
      ? await this.options.images.readWorkspaceResource(await this.workspaceScope(ref.workspaceId), ref.resourceId)
      : await this.preview(ref)
    if (thumbnail) return imageThumbnail(image.bytes)
    return { bytes: image.bytes, mimeType: image.mimeType }
  }
  async operate(raw: unknown): Promise<unknown> {
    const input = imageResultsRequestSchema.parse(raw)
    if (input.type === 'choices') return this.choices(input.workspaceId)
    if (input.type === 'read-choice') return this.readChoice(input.ref, input.thumbnail)
    if (input.type === 'list') return this.list(input)
    if (input.type === 'read') return this.read(input)
    if (input.type === 'stop') { await this.read(input); await this.options.images.stop(input.jobId); return this.read(input) }
    if (input.type === 'preview') return this.preview(input)
    if (this.deleting.has(this.deletionKey(input))) throw new Error('会话正在删除，图片操作已停止')
    const existing = this.pending.get(input.actionId)
    const stored = input.type === 'from-editor' ? editorReceipt(input) : input
    const fingerprint = digest(stored)
    if (existing) { if (existing.digest !== fingerprint) throw new Error('同一操作编号不能用于不同图片请求'); return existing.promise }
    const controller = input.type === 'from-editor' ? new AbortController() : undefined
    const work = input.type === 'from-editor'
      ? this.fromEditor(input, { version: 1, input: stored, digest: fingerprint, runId: `image-result:${input.actionId}`, source: 'builtin' }, controller!.signal)
      : this.perform(input)
    this.pending.set(input.actionId, { digest: fingerprint, promise: work, workspaceId: input.workspaceId, conversationId: input.conversationId, controller })
    try { return await work } finally { this.pending.delete(input.actionId) }
  }
  private async fromEditor(input: ImageEditorRequest, action: Action, signal: AbortSignal) {
    const { workspaceId, conversationId, documentId, actionId } = input
    const conversation = await this.options.execution.conversations.readConversation({ workspaceId, conversationId })
    if (!conversation || conversation.element?.documentId !== documentId) throw new Error('图片所属编辑会话已失效，请重新打开图片。')
    const prior = await this.action(actionId)
    const runId = action.runId, jobId = `image-editor:${actionId}`
    const owner = { workspaceId, conversationId, runId, jobId }
    if (prior) {
      if (prior.digest !== action.digest) throw new Error('同一操作编号不能用于不同图片请求')
      return this.read(owner)
    }
    const { tools, registry } = this.options.documents
    const session = registry.get(documentId)
    await tools.beginRun({ runId, actor: 'human', documents: [] })
    try {
      const selection = await this.options.selection(runId, input.mode === 'generate' ? 'generate' : 'edit')
      const { request, admittedReferences, prepareResult } = await prepareImageEditorJob(input, selection, runId, jobId)
      await this.store({ ...action, childJobId: jobId })
      await this.options.images.run(request, { admittedReferences, prepareResult, signal, beforeDispatch: () => {
        if (registry.get(documentId) !== session) throw new Error('图片所属文档已关闭，已取消请求。')
      } })
      return this.read(owner)
    } finally { await tools.stop(runId).catch(error => this.report(error)) }
  }
  private async perform(input: ActionRequest): Promise<unknown> {
    const view = await this.read(input)
    const gateway = this.options.documents.tools, prior = await this.action(input.actionId)
    if (prior) {
      if (prior.digest !== digest(input)) throw new Error('同一操作编号不能用于不同图片请求')
      if (input.type === 'edit' && prior.childJobId) return this.read({ ...input, runId: prior.runId, jobId: prior.childJobId })
      if (prior.result) return prior.result
      if (input.type === 'apply') {
        const { documentId } = input.target
        const result = this.options.documents.registry.get(documentId).lookupRequest({ documentId,
          actor: 'human', operationId: input.actionId, requestDigest: prior.digest })
        if (result) { prior.result = result; await this.store(prior); return result }
      }
      throw new Error('上次图片操作结果未知；未重新请求模型或重复应用，请重新观察文档。')
    }
    const image = await this.resultImage(view, input.resourceId)
    const action: Action = { version: 1, input, digest: digest(input), runId: `image-result:${input.actionId}`, source: view.source }
    if (input.type === 'edit') {
      action.childJobId = `image-edit:${input.actionId}`
      await this.store(action)
      // Freeze the human action's existing image roles without inventing a course document.
      await gateway.beginRun({ runId: action.runId, actor: 'human', documents: [] })
      try {
        const selection = await this.options.selection(action.runId, 'edit')
        await this.options.images.editFromResult({ jobId: action.childJobId, runId: action.runId, documentId: view.job.documentId,
          prompt: input.prompt, selection }, { jobId: view.job.jobId, runId: view.job.runId, resourceId: input.resourceId })
        return this.read({ ...input, runId: action.runId, jobId: action.childJobId })
      } finally { await gateway.stop(action.runId).catch(error => this.report(error)) }
    }
    const { documentId, epoch, revision, address } = input.target
    if (input.frame && address.kind !== 'glx-page') throw new Error('替换图片不接受插入位置与尺寸')
    const session = this.options.documents.registry.get(documentId)
    const current = await session.drain()
    if (current.epoch !== epoch || current.revision !== revision) throw new Error('目标文档已改变，请重新选择图片应用位置')
    const identity = { documentId, epoch, actor: 'human' as const, operationId: input.actionId, requestDigest: action.digest }
    let result: DocumentOperationResult
    if (address.kind === 'html-author-field') {
      if (!isHtmlDocument(current) || current.model.resources.glx) throw new Error('请选择网页中的图片')
      const { value } = readHtmlAuthorField(current.model, address)
      if (value !== (address.record.overrides.src ?? address.record.binding.baseline)) throw new Error('所选图片已改变，请重新选择')
      if (address.source) {
        const span = locateHtmlAuthorRecordSource(current.model.source, address.record, address.authorKey)?.valueSpan
        if (!span || span.start !== address.source.from || span.end !== address.source.to) throw new Error('所选图片位置已改变，请重新选择')
      }
      const url = `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString('base64')}`
      const { source, splices } = prepareHtmlAuthorFieldEdit(current.model, address, url)
      await this.store(action)
      result = await session.execute({ ...identity, baseRevision: revision, mutation: {
        type: 'command', command: { type: 'markdown.replace', source },
      } }, { sourceChangeHints: splices })
    } else {
      if (!current.model.resources.glx) throw new Error('请选择果铃工程中的页面')
      await this.store(action)
      result = await session.executeGlx(identity, latest => {
        if (latest.revision !== revision) throw new Error('目标文档已改变，请重新选择图片应用位置')
        return prepareGlxImage(latest.model, { pageId: address.pageId,
          blockId: address.kind === 'glx-block' ? address.blockId : undefined, frame: input.frame }, image, input.actionId)
      })
    }
    action.result = result
    await this.store(action)
    if ('revision' in result) await this.options.execution.appendExternalEvent({ eventId: `image-apply:${input.actionId}`, itemId: `image-apply:${input.actionId}`, conversationId: input.conversationId, runId: input.runId, taskId: input.jobId, source: view.source,
      type: 'document.commit', update: 'snapshot', time: Date.now(), data: { label: '用户应用图片', documentId, revision: result.revision, operationId: result.operationId, applicationStatus: result.status, jobId: input.jobId } }).catch(error => this.report(error))
    return result
  }
}
