import { isNativeProjectFilename } from '../shared/nativeProjectFile'
import { rememberSavedProject } from './projectPersistence'
import { originalImageExtensions } from '../shared/document/fileResourceMime'
import { saveDocumentWithDialog } from './workbench/documentSaveDialog'
import { saveIndependentCourseCopy, previewOfficeCopy } from './workbench/independentCourseCopy'
import { installWorkbenchToolServices, workbenchImageService, workbenchImageSelection, setWorkbenchHtmlPreview, releaseWorkbenchHtmlDocument, buildWorkbenchPptxImport, showTouchPreview } from './workbench/workbenchToolServices'
import { pptxImportBuildSchema, pptxImportCancelSchema } from '../shared/workbench/pptxImport'
import { ImageResultsDesktopService } from './workbench/images/ImageResultsDesktopService'
import { exportHtmlDocument } from './workbench/htmlImport/exportHtmlDocument'
import { regionFrameRequestSchema } from '../shared/workbench/visualRegion'
import { linkedSourceVersion } from './workbench/htmlPreview/htmlPreviewResources'
import { exportVideo, samplePageFrames } from './workbench/video/exportVideo'
import { videoExportSchema } from '../shared/workbench/videoExport'
import { htmlDocumentExportSchema } from '../shared/workbench/htmlDocumentExport'
import { closeDocumentWithDialog } from './workbench/documentCloseDialog'
import { trashWorkspaceWithDialog } from './workbench/workspaceTrashDialog'
import { workspaceFilesRequestSchema } from '../shared/workbench/workspaceFiles'
import { mediaFilesRequestSchema, mediaFileDraftInputSchema, fileArtifactBindingSchema } from '../shared/workbench/mediaFiles'
import { operateMediaFiles } from './workbench/mediaFilesDesktopService'
import { fileArtifactSaveAsRequestSchema } from '../shared/workbench/fileArtifactSaveAs'
import { saveFileArtifactAs } from './workbench/fileArtifactSaveAs'
import { officeDocumentRequestSchema } from '../shared/workbench/officeDocument'
import { operateOfficeDocument, prepareXlsxTrialSeries } from './workbench/officeDocumentDesktopService'
import { xlsxTrialSeriesRequest } from '../shared/workbench/xlsxTrialSeries'
import { embeddedWorkbook } from './workbench/office/embeddedWorkbook'
import { embeddedWorkbookRequestSchema } from '../shared/workbench/embeddedWorkbook'
import { embeddedOffice } from './workbench/office/embeddedOffice'
import { embeddedOfficeRequestSchema, extractOfficeRequestSchema } from '../shared/workbench/embeddedOffice'
import { extractOfficeFile, extractWorkbookFile } from './fileDialogs'
import { docxPreviewCancelSchema, docxPreviewRequestSchema, pptxPreviewRequestSchema } from '../shared/workbench/officePreview'
import { WORD_PREVIEW_RETRY, WordPreviewError } from './workbench/office/WordPreviewError'
import { UserFacingError } from '../shared/errors'
import { readDocxPreview, readPptxPreview } from './workbench/officePreviewDesktopService'
import { operateExternalMcp, closeExternalMcpService, attachExternalMcpWindow } from './workbench/external/externalDesktopService'
import { operateExecutionSettings } from './workbench/providers/executionSettingsService'
import { operatePixabaySettings } from './workbench/assetSources/pixabayDesktopService'
import { executionDesktopService } from './workbench/execution/ExecutionDesktopService'
import { installDocumentSaveEvents } from './workbench/execution/DocumentSaveEvents'
import { attachmentsDesktopService } from './workbench/attachments/attachmentsDesktopService'
import { attachHtmlPreviewHost, operateWorkspaceFiles, subscribeWorkspaceFilesChanges, assertAuthorizedWorkspacePath } from './workbench/workspaceFilesDesktopService'
import { workbenchSkillCatalog } from './workbench/workbenchToolServices'
import { skillCatalogRequestSchema } from '../shared/workbench/skillCatalogDesktop'
import { HtmlPreviewService } from './workbench/htmlPreview/HtmlPreviewService'
import { captureProjectSources } from './workbench/viteProjectCopy'
import { HtmlSourceEditService } from './workbench/htmlPreview/HtmlSourceEditService'
import { setHtmlPreviewProtocolHandler } from './protocols'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { app, dialog, ipcMain, nativeImage, shell } from 'electron'
import { documentHost } from './workbench/documentHost'
import { uiDocumentEvent, uiDocumentResult } from './workbench/uiDocumentSnapshot'
import { documentHostRequestSchema } from '../shared/workbench/desktop'
import type { DocumentSnapshot } from '../shared/workbench/document'
import { z } from 'zod'
import { IPC_CHANNELS } from '../shared/ipcTypes'
import type { AppState } from './appState'
import { normalizeDesktopError, type DesktopErrorPayload } from './errors'
import { selectAudioFile, selectAudioFiles, selectImageFile, selectImageFiles, selectVideoFile, selectVideoFiles, writeHtmlFile, writeBinaryExportFile, writeWebPackageFile } from './fileDialogs'
import { exportPdfFromHtml } from './pdfExport'
import { assertTrustedIpcSender } from './security'
import { diagnosticLog, exportDiagnosticReport } from './diagnosticLog'
import { operateMaterials } from './materialService'
import { operateLessonDesktop } from './lessonDesktopService'
import { operateLessonDocument } from './lessonDocumentDesktopService'
import { operateLessonMaterial } from './lessonMaterialDesktopService'
import { operateLegacyPpt } from './pptImportService'
import {
  mainPreviewNetworkPolicy,
  type PreviewNetworkDocumentOwner,
} from './previewNetworkPolicy'

interface IpcSuccess<T> {
  ok: true
  value: T
}

interface IpcFailure {
  ok: false
  error: DesktopErrorPayload
}

type IpcEnvelope<T> = IpcSuccess<T> | IpcFailure

export interface IpcContext {
  getMainWindow(): BrowserWindow | null
  getRendererEntryUrl(): string | null
  appState: AppState
}

const bytesSchema = z.custom<Uint8Array>(
  (value) => value instanceof Uint8Array,
  'bytes 必须是 Uint8Array',
)

const projectPathSchema = z
  .string()
  .min(1)
  .max(32_767)
  .refine((value) => path.isAbsolute(value), '工程路径必须是绝对路径')
  .refine(
    (value) => isNativeProjectFilename(value),
    '工程路径扩展名无效',
  )


const htmlSchema = z
  .object({
    suggestedName: z.string().trim().min(1),
    html: z.string().min(1),
    projectPath: projectPathSchema.optional(),
  })
  .strict()

const binaryExportSchema = z.object({
  suggestedName: z.string().trim().min(1),
  extension: z.enum(['pptx', 'json', 'docx', 'webm', 'vtt', 'csv', 'zip', ...originalImageExtensions]),
  bytes: bytesSchema,
  projectPath: projectPathSchema.optional(),
}).strict()

const webPackageSchema = z
  .object({
    suggestedName: z.string().trim().min(1),
    projectPath: projectPathSchema.optional(),
    bytes: bytesSchema.refine(
      (bytes) => bytes.byteLength > 0,
      '网页包大小无效',
    ),
  })
  .strict()

const previewNetworkLeaseIdSchema = z.string().min(1).regex(/^[A-Za-z0-9._:-]+$/)
const previewNetworkPolicySchema = z.object({
  leaseId: previewNetworkLeaseIdSchema,
  connectOrigins: z.array(z.string().min(1)),
  remoteAssetUrls: z.array(z.string().min(1)),
  documentToken: z.string().uuid(),
}).strict()
const previewNetworkReleaseSchema = z.object({
  leaseId: previewNetworkLeaseIdSchema,
  documentToken: z.string().uuid(),
}).strict()
const dirtySchema = z.boolean()

const diagnosticSchema = z.object({
  source: z.enum(['renderer', 'preview', 'component']),
  message: z.string().min(1).max(8_000),
  stack: z.string().max(24_000).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
}).strict()

function requireNoArguments(args: unknown[]): void {
  if (args.length !== 0) {
    throw new z.ZodError([
      {
        code: 'custom',
        path: [],
        message: '该操作不接受参数',
        input: args,
      },
    ])
  }
}

function requireSingleArgument(args: unknown[]): unknown {
  if (args.length !== 1) {
    throw new z.ZodError([
      {
        code: 'custom',
        path: [],
        message: '该操作需要一个参数',
        input: args,
      },
    ])
  }
  return args[0]
}

function requireWindow(context: IpcContext): BrowserWindow {
  const window = context.getMainWindow()
  if (window === null || window.isDestroyed()) {
    throw new Error('主窗口已经关闭。')
  }
  return window
}

function previewNetworkDocumentOwner(
  event: IpcMainInvokeEvent,
  documentToken: string,
): PreviewNetworkDocumentOwner {
  const frame = event.senderFrame
  if (frame === null || frame.detached) {
    throw new Error('Preview network policy source document is unavailable')
  }
  return {
    processId: frame.processId,
    frameToken: frame.frameToken,
    documentToken,
  }
}

function registerSafeHandler<T>(
  channel: string,
  context: IpcContext,
  fallback: DesktopErrorPayload,
  operation: (
    event: IpcMainInvokeEvent,
    args: unknown[],
  ) => Promise<T> | T,
): void {
  ipcMain.removeHandler(channel)
  ipcMain.handle(
    channel,
    async (event, ...args: unknown[]): Promise<IpcEnvelope<T>> => {
      try {
        assertTrustedIpcSender(
          event,
          context.getMainWindow(),
          context.getRendererEntryUrl(),
        )
        return { ok: true, value: await operation(event, args) }
      } catch (error) {
        return { ok: false, error: normalizeDesktopError(error, fallback) }
      }
    },
  )
}

let stopWorkspaceFileEvents: (() => void) | undefined
let stopRecentSaves: (() => void) | undefined
let stopExecutionTimelineClients: (() => void) | undefined
let documentSaveEvents: ReturnType<typeof installDocumentSaveEvents> | undefined
let elementCardCleanup: (() => void) | undefined
let imageResults: ImageResultsDesktopService | undefined
let workspaceFileEventGeneration = 0
const pptxImportJobs = new Map<string, AbortController>()
const docxPreviewJobs = new Map<string, { controller: AbortController; settled: Promise<void> }>()
let docxPreviewsStopping = false
/** Native Word is a DCOM server, so host exit must await its existing request cleanup. */
export async function shutdownDocxPreviews(): Promise<void> {
  docxPreviewsStopping = true
  const jobs = [...docxPreviewJobs.values()]
  for (const job of jobs) job.controller.abort(new Error('Word 预览服务正在退出'))
  await Promise.all(jobs.map(job => job.settled))
}
const pdfExportJobs = new Map<string, AbortController>()
const htmlBuildJobs = new Map<string, AbortController>()
const videoJobs = new Map<string, AbortController>()
let htmlPreview: HtmlPreviewService | undefined
let htmlPreviewClosedCleanup: (() => void) | undefined
export function releaseAllHtmlPreviewLeases(): void { htmlPreview?.releaseAll() }
let detachExternalMcpWindow: (() => void) | undefined
let stopMediaBindingEvents: (() => void) | undefined
let stopDocumentInputOwners: (() => void) | undefined

/** Input capture uses the existing renderer owner, without saving or changing the foreground. */
function requestRendererInput<T>(window: BrowserWindow, requestChannel: string, resultChannel: string,
  input: unknown, decode: (value: unknown) => T): Promise<T> {
  if (window.isDestroyed() || window.webContents.isCrashed() || window.webContents.isLoadingMainFrame())
    return Promise.reject(new Error('文档界面尚未就绪，当前输入未确认'))
  const requestId = randomUUID()
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      ipcMain.removeListener(resultChannel, receive)
      window.removeListener('closed', unavailable)
      window.webContents.removeListener('render-process-gone', unavailable)
      window.webContents.removeListener('did-start-navigation', navigating)
    }
    const unavailable = () => { cleanup(); reject(new Error('文档界面已断开，当前输入未确认')) }
    const navigating = (details: { isMainFrame: boolean; isSameDocument: boolean }) => { if (details.isMainFrame && !details.isSameDocument) unavailable() }
    const receive = (event: IpcMainEvent, id: unknown, ready: unknown, value: unknown) => {
      if (event.sender !== window.webContents || id !== requestId) return
      cleanup()
      if (ready !== true) { reject(new Error(typeof value === 'string' ? value : '文档输入尚未确认，原输入已保留')); return }
      try { resolve(decode(value)) } catch (error) { reject(error) }
    }
    ipcMain.on(resultChannel, receive)
    window.once('closed', unavailable)
    window.webContents.once('render-process-gone', unavailable)
    window.webContents.on('did-start-navigation', navigating)
    try { window.webContents.send(requestChannel, requestId, input) }
    catch (error) { cleanup(); reject(error) }
  })
}

export function registerIpcHandlers(context: IpcContext): void {
  installWorkbenchToolServices(context)
  stopExecutionTimelineClients?.()
  const timelineRegistrationId = randomUUID()
  const timelineClients = new Map<number, { current(): { id: string; isCurrent(): boolean }; dispose(): void }>()
  const timelineClient = (sender: IpcMainInvokeEvent['sender']) => {
    let client = timelineClients.get(sender.id)
    if (!client) {
      let generation = 0, disposed = false
      const id = () => `${timelineRegistrationId}:${sender.id}:${generation}`
      const invalidate = () => {
        const previous = id(); generation++
        void executionDesktopService().then(service => service.releaseTimelineClient(previous)).catch(() => undefined)
      }
      const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => { if (details.isMainFrame && !details.isSameDocument) invalidate() }
      const dispose = () => {
        if (disposed) return
        disposed = true; invalidate(); timelineClients.delete(sender.id)
        sender.removeListener('destroyed', dispose)
        sender.removeListener('render-process-gone', invalidate)
        sender.removeListener('did-start-navigation', navigated)
      }
      sender.on('destroyed', dispose)
      sender.on('render-process-gone', invalidate)
      sender.on('did-start-navigation', navigated)
      client = { current: () => {
        const expected = generation
        return { id: id(), isCurrent: () => !disposed && !sender.isDestroyed() && expected === generation }
      }, dispose }
      timelineClients.set(sender.id, client)
    }
    return client.current()
  }
  stopExecutionTimelineClients = () => { for (const client of [...timelineClients.values()]) client.dispose() }
  const generation = ++workspaceFileEventGeneration
  const imageResultsReady = executionDesktopService().then(execution => {
    if (generation !== workspaceFileEventGeneration) throw new Error('图片结果服务已关闭')
    imageResults?.dispose()
    const service = new ImageResultsDesktopService({
      directory: path.join(app.getPath('userData'), 'workbench-v2', 'image-actions'),
      images: workbenchImageService(), documents: documentHost(), execution, selection: workbenchImageSelection,
      onError: error => diagnosticLog.append({ source: 'main', message: '图片结果状态未能更新', details: { reason: error instanceof Error ? error.message : String(error) } }),
    })
    execution.setImageRetention({
      prepare: input => service.prepareConversationDeletion(input),
      abort: input => service.abortConversationDeletion(input),
      collect: () => service.requestCollect(),
    })
    service.setEventSink(event => {
      const window = context.getMainWindow()
      if (window && !window.isDestroyed()) window.webContents.send(IPC_CHANNELS.imageResultsChanged, event)
    })
    imageResults = service
    return service
  })
  void imageResultsReady.catch(error => diagnosticLog.append({ source: 'main', message: '图片结果服务未能启动', details: { reason: error instanceof Error ? error.message : String(error) } }))
  registerSafeHandler(IPC_CHANNELS.imageResults, context, {
    code: 'IMAGE_RESULT_FAILED', title: '图片操作未完成', message: '图片操作未完成，请查看具体原因。', suggestion: '已生成的图片和已应用的修改已保留。',
  }, async (_event, args) => (await imageResultsReady).operate(requireSingleArgument(args)))
  const saveEventsReady = executionDesktopService().then(service => {
    if (generation !== workspaceFileEventGeneration) return
    documentSaveEvents?.dispose()
    elementCardCleanup?.()
    // M15: an element's AI card ends with its document.
    elementCardCleanup = documentHost().subscribeClosed(documentId => {
      void service.clearElementConversations(documentId).catch(error => diagnosticLog.append({ source: 'main', message: '元素 AI 卡记录未能清理',
        details: { reason: error instanceof Error ? error.message : String(error) } }))
    })
    documentSaveEvents = installDocumentSaveEvents({ documents: documentHost(), execution: service,
      onError: error => diagnosticLog.append({ source: 'main', message: '保存状态记录未能更新', details: { reason: error instanceof Error ? error.message : String(error) } }),
    })
  }).catch(error => { diagnosticLog.append({ source: 'main', message: '保存状态订阅未能启动', details: { reason: error instanceof Error ? error.message : String(error) } }) })
  void subscribeWorkspaceFilesChanges(event => {
    const window = context.getMainWindow()
    if (window && !window.isDestroyed()) window.webContents.send(IPC_CHANNELS.workspaceFilesChanged, event)
  }).then(stop => { if (generation !== workspaceFileEventGeneration) stop(); else stopWorkspaceFileEvents = stop })
    .catch(error => diagnosticLog.append({ source: 'main', message: '文件变更订阅未能启动', details: { reason: error instanceof Error ? error.message : String(error) } }))
  registerSafeHandler(IPC_CHANNELS.launchFiles, context, {
    code: 'LAUNCH_FILE_FAILED', title: '打开文件未完成', message: '启动文件尚未打开。', suggestion: '当前文件和恢复稿保留。',
  }, async (_event, args) => {
    const input = z.discriminatedUnion('type', [z.object({ type: z.literal('list') }).strict(), z.object({ type: z.literal('ack'), id: z.uuid() }).strict()]).parse(requireSingleArgument(args))
    if (input.type === 'ack') context.appState.acknowledgeOpenFile(input.id)
    return context.appState.pendingOpenFiles()
  })
  detachExternalMcpWindow?.()
  detachExternalMcpWindow = attachExternalMcpWindow(context.getMainWindow)
  registerSafeHandler(IPC_CHANNELS.externalMcp, context, {
    code: 'EXTERNAL_MCP_FAILED', title: '外部连接操作未完成', message: '外部连接未完成，请查看具体原因。', suggestion: '文档和已应用的修改已保留。',
  }, async (_event, args) => operateExternalMcp(requireSingleArgument(args)))
  registerSafeHandler(IPC_CHANNELS.attachments, context, {
    code: 'ATTACHMENT_FAILED', title: '附件操作未完成', message: '附件未能处理，请查看具体原因。', suggestion: '已有草稿和原件快照已保留。',
  }, async (event, args) => (await attachmentsDesktopService()).operate(requireSingleArgument(args), requireWindow(context), progress => {
    if (!event.sender.isDestroyed()) event.sender.send(`${IPC_CHANNELS.attachments}:progress`, progress)
  }))
  registerSafeHandler(IPC_CHANNELS.execution, context, {
    // The service maps its own failures to specific reasons; this is left for a service that could not be reached.
    code: 'EXECUTION_FAILED', title: '会话操作未完成', message: '会话服务暂时不可用。', suggestion: '请重试；若仍失败，请重新启动编辑器。当前输入和已应用的修改已保留。',
  }, async (event, args) => {
    const client = timelineClient(event.sender)
    const service = await executionDesktopService()
    const input = requireSingleArgument(args)
    if (input && typeof input === 'object' && (input as { type?: unknown }).type === 'delete-conversation') await imageResultsReady
    const send = (channel: string, event: unknown) => {
      const window = context.getMainWindow()
      if (window && !window.isDestroyed()) window.webContents.send(channel, event)
    }
    service.setSinks(event => send(IPC_CHANNELS.executionEvent, event), event => send(IPC_CHANNELS.executionEdit, event),
      event => send(IPC_CHANNELS.acpEvent, event), workspaceId => {
        if (generation === workspaceFileEventGeneration) send(IPC_CHANNELS.elementDraftRecovered, workspaceId)
      })
    return service.operate(input, client)
  })
  registerSafeHandler(IPC_CHANNELS.executionSettings, context, {
    code: 'EXECUTION_SETTINGS_FAILED', title: '模型连接设置未完成',
    message: '连接配置未能保存，请保留当前设置。', suggestion: '请检查连接配置及系统安全存储。',
  }, async (_event, args) => operateExecutionSettings(requireSingleArgument(args)))
  registerSafeHandler(IPC_CHANNELS.pixabaySettings, context, {
    code: 'PIXABAY_SETTINGS_FAILED', title: 'Pixabay 设置未完成',
    message: 'Pixabay 设置未能保存，原配置已保留。', suggestion: '请检查系统安全存储。',
  }, async (_event, args) => operatePixabaySettings(requireSingleArgument(args)))
  const documents = documentHost()
  stopRecentSaves?.()
  stopRecentSaves = documents.subscribeSaves(rememberSavedProject)
  registerSafeHandler(IPC_CHANNELS.pptxImportBuild, context, {
    code: 'PPTX_IMPORT_FAILED', title: 'PPTX 导入未完成', message: '源文件和当前工程已保留。', suggestion: '请查看具体原因后重试。',
  }, async (event, args) => {
    const input = pptxImportBuildSchema.parse(requireSingleArgument(args)), key = `${event.sender.id}:${input.requestId}`
    if (pptxImportJobs.has(key)) throw new Error('PPTX 转换请求编号重复')
    const controller = new AbortController(), destroyed = () => controller.abort(new Error('PPTX 导入窗口已关闭'))
    pptxImportJobs.set(key, controller); event.sender.once('destroyed', destroyed)
    if (event.sender.isDestroyed()) destroyed()
    try {
      controller.signal.throwIfAborted()
      const result = await buildWorkbenchPptxImport(input, controller.signal)
      controller.signal.throwIfAborted(); return result
    }
    finally { event.sender.removeListener('destroyed', destroyed); if (pptxImportJobs.get(key) === controller) pptxImportJobs.delete(key) }
  })
  registerSafeHandler(IPC_CHANNELS.pptxImportCancel, context, {
    code: 'PPTX_CANCEL_FAILED', title: 'PPTX 转换停止未完成', message: '源文件和当前工程已保留。', suggestion: '请查看转换状态。',
  }, async (event, args) => {
    const input = pptxImportCancelSchema.parse(requireSingleArgument(args)), job = pptxImportJobs.get(`${event.sender.id}:${input.requestId}`)
    if (!job) return false
    job.abort(new Error('PPTX 导入已取消')); return true
  })
  const documentInputOwners = new Map<string, { ownerId: string; frameToken: string }>()
  stopDocumentInputOwners?.()
  stopDocumentInputOwners = documents.subscribeClosed(documentId => { documentInputOwners.delete(documentId) })
  documents.setDocumentInputPreparer(documentId => {
    const owner = documentInputOwners.get(documentId)
    const window = context.getMainWindow()
    if (!owner || !window || window.isDestroyed() || window.webContents.mainFrame.frameToken !== owner.frameToken) return Promise.resolve()
    return requestRendererInput(window, IPC_CHANNELS.requestPrepareDocumentInput, IPC_CHANNELS.prepareDocumentInputResult, documentId, () => undefined)
  })
  documents.setOfficeRenderer((snapshot, view) => requestRendererInput(requireWindow(context),
    IPC_CHANNELS.requestRenderOffice, IPC_CHANNELS.renderOfficeResult, { snapshot, view }, value => z.string().min(1).parse(value)))
  documents.setMediaCopyPreparer((source, kind) => requestRendererInput(requireWindow(context),
    IPC_CHANNELS.requestCaptureMediaCopy, IPC_CHANNELS.captureMediaCopyResult, { source, kind }, value => z.array(mediaFileDraftInputSchema).parse(value)))
  stopMediaBindingEvents?.()
  stopMediaBindingEvents = documents.artifacts.subscribeBindings(change => {
    const window = context.getMainWindow()
    if (window && !window.isDestroyed()) window.webContents.send(IPC_CHANNELS.mediaArtifactBindingChanged, change)
  })
  htmlPreviewClosedCleanup?.()
  htmlPreview?.dispose()
  const preview = new HtmlPreviewService({
    draftOriginsDirectory: path.join(app.getPath('userData'), 'workbench-v2', 'html-draft-origins'),
    captureProjectSources: root => captureProjectSources(documents, root),
    confirmDevelopment: async ({ root, script, command, drafts }) => {
      const { response } = await dialog.showMessageBox(requireWindow(context), {
        type: 'question', title: '启动开发服务', message: '允许在这台电脑上运行该项目的开发服务吗？',
        detail: [
          `项目目录　${root}`, `执行命令　${command}`, `项目脚本　${script}`, '',
          ...(drafts ? ['本次在临时副本运行当前稿，原文件不变。重新加载会重置页面中的输入、选择和展开状态。可取消并继续当前演示。',
            ...(drafts.length ? ['含未保存修改　' + drafts.join('、')] : [])] : []),
          '项目的配置和插件会以你的本机权限运行。只启动你信任的项目。',
          '可随时停止，关闭此标签页也会停止。果铃不会自动安装依赖或运行构建。',
        ].join('\n'),
        buttons: ['取消', '启动开发服务'], defaultId: 0, cancelId: 0, noLink: true,
      })
      return response === 1
    },
    readDocument: documentId => documents.registry.get(documentId).drain(),
    readDocumentIdentity: documentId => documents.registry.get(documentId).drainIdentity(),
    readOpenedSource: filename => documents.readOpenedSource(filename),
    readCapturedHtmlPreviewSources: (documentId, source, root) => documents.readCapturedHtmlPreviewSources(documentId, source, root),
    networkOwner: () => mainPreviewNetworkPolicy.currentDocumentOwner(),
    currentMainFrame: () => {
      const window = context.getMainWindow()
      if (!window || window.isDestroyed() || window.webContents.mainFrame.detached) return null
      const frame = window.webContents.mainFrame
      return { webContentsId: window.webContents.id, processId: frame.processId, frameToken: frame.frameToken }
    },
    agentBundlePath: path.join(app.getAppPath(), 'dist-renderer', 'html-preview-agent.iife.js'),
  })
  preview.setEditPort(new HtmlSourceEditService({
    readDocument: documentId => documents.internalAPI.read(documentId),
    execute: operation => documents.internalAPI.dispatch(operation),
    withFileAccess: work => documents.fileCoordinator.withFileAccess(work),
  }))
  htmlPreview = preview
  setWorkbenchHtmlPreview(preview)
  setHtmlPreviewProtocolHandler(preview.handleProtocolRequest)
  const stopPreviewClosed = documents.subscribeClosed(documentId => { preview.releaseDocument(documentId); releaseWorkbenchHtmlDocument(documentId) })
  htmlPreviewClosedCleanup = () => { stopPreviewClosed() }
  void attachHtmlPreviewHost(preview, input => showTouchPreview(input, requireWindow(context)))
    .catch(error => diagnosticLog.append({ source: 'main', message: 'HTML 预览服务未能启动', details: { reason: error instanceof Error ? error.message : String(error) } }))
  documents.setEventSink(event => {
    if (event.type === 'state') preview.releaseChangedBinding(event.head)
    else if (event.type === 'changed') preview.releaseChangedBinding(event.head ?? event.snapshot)
    const window = context.getMainWindow()
    if (window && !window.isDestroyed()) window.webContents.send(IPC_CHANNELS.documentEvent, uiDocumentEvent(event))
  })
  registerSafeHandler(IPC_CHANNELS.glx, context, {
    code: 'WORKSPACE_FILE_OPERATION_FAILED', title: '工程操作未完成',
    message: '未能完成此次工程操作。', suggestion: '请核对当前稿和文件位置。',
  }, async (_event, args) => {
    const { operateGlx } = await import('./workbench/glx/GlxDesktopService.js')
    return operateGlx(documents, requireWindow(context), requireSingleArgument(args))
  })
  registerSafeHandler(IPC_CHANNELS.pickWorkspaceFile, context, {
    code: 'WORKSPACE_FILE_OPERATION_FAILED', title: '未能打开所选文件',
    message: '文件选择未完成。', suggestion: '请确认文件仍在原位置。',
  }, async () => {
    const choice = await dialog.showOpenDialog(requireWindow(context), { title: '打开文件', properties: ['openFile'],
      filters: [{ name: '常用文件', extensions: ['glx', 'html', 'htm', 'docx', 'xlsx', 'pptx', 'md', 'txt', 'pdf'] },
        { name: '全部文件', extensions: ['*'] }] })
    return choice.canceled || !choice.filePaths[0] ? null
      : (await import('./workbench/workspaceFilesDesktopService.js')).authorizeSelectedFile(choice.filePaths[0])
  })
  registerSafeHandler(IPC_CHANNELS.studioFiles, context, {
    code: 'STUDIO_FILE_OPERATION_FAILED', title: '工作室文件操作未完成',
    message: '工作室文件未能读取或保存。', suggestion: '请保留当前稿并核对工作区。',
  }, async (_event, args) => {
    const { operateStudioFiles } = await import('./workbench/studio/studioFilesDesktopService.js')
    return operateStudioFiles(requireSingleArgument(args))
  })
  registerSafeHandler(IPC_CHANNELS.workspaceFiles, context, {
    code: 'WORKSPACE_FILE_OPERATION_FAILED', title: '文件操作未完成',
    message: '文件操作未完成，请查看每项结果。', suggestion: '请保留原件并检查具体原因。',
  }, async (_event, args) => {
    const input = workspaceFilesRequestSchema.parse(requireSingleArgument(args))
    return input.type === 'trash' ? trashWorkspaceWithDialog(requireWindow(context), documents, input) : operateWorkspaceFiles(input)
  })
  registerSafeHandler(IPC_CHANNELS.skillCatalog, context, {
    code: 'SKILL_CATALOG_FAILED', title: 'Skill目录未能读取', message: 'Skill目录未能读取。', suggestion: '请检查当前工作空间后重试。',
  }, async (_event, args) => {
    const input = skillCatalogRequestSchema.parse(requireSingleArgument(args))
    const root = input.workspaceDirectory ? await assertAuthorizedWorkspacePath(input.workspaceDirectory) : undefined
    return workbenchSkillCatalog(root)
  })
  registerSafeHandler(IPC_CHANNELS.documents, context, {
    code: 'DOCUMENT_OPERATION_FAILED', title: '文档操作未完成',
    message: '当前更改尚未完成，请保留编辑内容。', suggestion: '请查看具体原因后重试或另存。',
  }, async (event, args) => {
    const input = documentHostRequestSchema.parse(requireSingleArgument(args))
    if (input.type === 'input-owner') {
      if (input.active && documents.registry.has(input.documentId)) {
        documents.attachTab(input.documentId)
        documentInputOwners.set(input.documentId, { ownerId: input.ownerId, frameToken: event.sender.mainFrame.frameToken })
      } else if (documentInputOwners.get(input.documentId)?.ownerId === input.ownerId) documentInputOwners.delete(input.documentId)
      return
    }
    await saveEventsReady
    if (input.type === 'inspect-course-sources') {
      const { model, revision, epoch } = await documents.internalAPI.read(input.documentId)
      if (epoch !== input.epoch || !model.resources.glx) throw new Error('工程已关闭或重开，请重新选择。')
      const { workspaceEmbeddedInventory } = await import('./workbench/workspaceEmbeddedReferences.js')
      const { modelToProjectData } = await import('./workbench/glx/GlxV2ProjectAdapter.js')
      return { ...workspaceEmbeddedInventory({ snapshot: () => modelToProjectData(model) }), revision }
    }
    if (input.type === 'preview-office-copy') return previewOfficeCopy(documents, input.documentId, input.epoch, input.directory)
    if (input.type === 'independent-course-copy') return saveIndependentCourseCopy(requireWindow(context), documents, input.documentId, input.epoch, input.office)
    if (input.type === 'reveal') {
      const snapshot = await documents.internalAPI.read(input.documentId)
      if (snapshot.binding.kind !== 'file') throw new Error('文档尚未保存，没有所在文件夹')
      shell.showItemInFolder(snapshot.binding.path)
      return
    }
    if (input.type === 'close-dialog') {
      const owner = documentInputOwners.get(input.documentId)
      const closed = await closeDocumentWithDialog(requireWindow(context), documents, input.documentId, input.suggestedDirectory, input.discardOnly)
      if (closed && documentInputOwners.get(input.documentId) === owner) {
        documentInputOwners.delete(input.documentId)
        documents.detachTab(input.documentId)
      }
      return closed
    }
    const result = input.type === 'open' ? await documents.open(input.path, true) : input.type === 'save-dialog'
      ? await saveDocumentWithDialog(requireWindow(context), documents, input.documentId, input.saveAs, input.suggestedDirectory)
      : await documents.operate(input)
    if (input.type === 'restore') documents.attachTab((result as DocumentSnapshot).documentId)
    return uiDocumentResult(input, result)
  })
  registerSafeHandler(IPC_CHANNELS.embeddedWorkbook, context, {
    code: 'OFFICE_EDIT_FAILED', title: '内嵌工作簿编辑未完成',
    message: '原件仍保留在工程内。', suggestion: '请核对公式或当前工作表。',
  }, (_event, args) => embeddedWorkbook(embeddedWorkbookRequestSchema.parse(requireSingleArgument(args))))
  registerSafeHandler(IPC_CHANNELS.extractWorkbook, context, {
    code: 'OFFICE_EDIT_FAILED', title: '工作簿取出失败',
    message: '工程内的工作簿未改变。', suggestion: '请选择可写入的 Excel 文件位置。',
  }, (_event, args) => {
    const { name, bytes } = embeddedWorkbookRequestSchema.parse({ ...requireSingleArgument(args) as object, id: 'extract' })
    if (!bytes) throw new Error('内嵌工作簿缺少原件')
    return extractWorkbookFile(requireWindow(context), name ?? '工作簿.xlsx', bytes)
  })
  registerSafeHandler(IPC_CHANNELS.embeddedOffice, context, {
    code: 'OFFICE_EDIT_FAILED', title: '内嵌文档编辑未完成',
    message: '工程内原件保持不变。', suggestion: '请核对选中的文档与编辑内容。'
  }, (_event, args) => embeddedOffice(embeddedOfficeRequestSchema.parse(requireSingleArgument(args))))
  registerSafeHandler(IPC_CHANNELS.extractOffice, context, {
    code: 'OFFICE_EDIT_FAILED', title: '内嵌文档取出失败',
    message: '工程内原件保持不变。', suggestion: '请选择可写入的文件位置。'
  }, (_event, args) => {
    const { format, name, bytes } = extractOfficeRequestSchema.parse(requireSingleArgument(args))
    return extractOfficeFile(requireWindow(context), format, name, bytes)
  })
  registerSafeHandler(IPC_CHANNELS.xlsxTrialSeries, context, {
    code: 'XLSX_TRIAL_FAILED', title: '试算未完成',
    message: '未能从当前工作簿生成试算结果。', suggestion: '请检查原公式和输入范围，也可以只插入图表和读数。',
  }, (_event, args) => prepareXlsxTrialSeries(xlsxTrialSeriesRequest.parse(requireSingleArgument(args))))
  registerSafeHandler(IPC_CHANNELS.officeDocument, context, {
    code: 'OFFICE_EDIT_FAILED', title: 'Office 编辑未完成',
    message: '当前输入仍保留。', suggestion: '请核对原件版本和具体提示。',
  }, async (_event, args) => {
    const input = officeDocumentRequestSchema.parse(requireSingleArgument(args))
    if (input.type !== 'office-document.close') return operateOfficeDocument(input)
    const execution = await executionDesktopService()
    return operateOfficeDocument(input, filename => execution.hasOfficeDraftTaskReferences(filename))
  })
  registerSafeHandler(IPC_CHANNELS.pptxPreview, context, {
    code: 'PPTX_PREVIEW_FAILED', title: 'PPTX 操作未完成',
    message: '请保留当前输入并核查原件最新状态。', suggestion: '请查看具体原因后重新载入。',
  }, async (_event, args) => readPptxPreview(pptxPreviewRequestSchema.parse(requireSingleArgument(args))))
  registerSafeHandler(IPC_CHANNELS.docxPreview, context, {
    code: 'DOCX_PREVIEW_FAILED', title: 'Word 分页预览未完成',
    message: '原件保持不变。', suggestion: WORD_PREVIEW_RETRY,
  }, async (event, args) => {
    if (docxPreviewsStopping) throw new Error('Word 预览服务正在退出')
    const input = docxPreviewRequestSchema.parse(requireSingleArgument(args)), requestId = input.requestId ?? randomUUID()
    const key = `${event.sender.id}:${requestId}`
    if (docxPreviewJobs.has(key)) throw new Error('Word 预览请求编号重复')
    const controller = new AbortController(), destroyed = () => controller.abort(new Error('Word 预览窗口已关闭'))
    let settle!: () => void
    const job = { controller, settled: new Promise<void>(resolve => { settle = resolve }) }
    docxPreviewJobs.set(key, job); event.sender.once('destroyed', destroyed)
    if (event.sender.isDestroyed()) destroyed()
    try {
      return await readDocxPreview(input, { signal: controller.signal, log: message => {
        if (!event.sender.isDestroyed()) event.sender.send(IPC_CHANNELS.docxPreviewProgress, { requestId, message })
      } })
    } catch (error) {
      if (error instanceof WordPreviewError) throw new UserFacingError('Word 分页预览未完成', error.message, `原件保持不变。${WORD_PREVIEW_RETRY}`, { cause: error })
      throw error
    } finally {
      event.sender.removeListener('destroyed', destroyed)
      if (docxPreviewJobs.get(key) === job) docxPreviewJobs.delete(key)
      settle()
    }
  })
  registerSafeHandler(IPC_CHANNELS.docxPreviewCancel, context, {
    code: 'DOCX_PREVIEW_CANCEL_FAILED', title: 'Word 预览停止未完成',
    message: '原件保持不变。', suggestion: '请查看具体原因。',
  }, async (event, args) => {
    const input = docxPreviewCancelSchema.parse(requireSingleArgument(args))
    docxPreviewJobs.get(`${event.sender.id}:${input.requestId}`)?.controller.abort(new Error('Word 预览已取消'))
  })
  registerSafeHandler(IPC_CHANNELS.mediaFiles, context, {
    code: 'MEDIA_FILE_OPERATION_FAILED', title: '媒体文件操作未完成',
    message: '当前修改已保留。', suggestion: '请查看具体原因后重试。',
  }, async (_event, args) => operateMediaFiles(mediaFilesRequestSchema.parse(requireSingleArgument(args))))
  registerSafeHandler(IPC_CHANNELS.saveFileArtifactAs, context, {
    code: 'FILE_ARTIFACT_SAVE_AS_FAILED', title: '另存为未完成',
    message: '当前修改已保留。', suggestion: '请查看具体原因后重试。',
  }, async (_event, args) => saveFileArtifactAs(requireWindow(context), fileArtifactSaveAsRequestSchema.parse(requireSingleArgument(args))))
  registerSafeHandler(IPC_CHANNELS.mediaFileRelease, context, {
    code: 'MEDIA_DRAFT_RELEASE_FAILED', title: '媒体预览未能释放', message: '原文件保持不变。', suggestion: '关闭后可重新打开。',
  }, async (_event, args) => { documents.artifacts.media.release(fileArtifactBindingSchema.parse(requireSingleArgument(args))) })
  registerSafeHandler(IPC_CHANNELS.lessonMaterial, context, {
    code: 'LESSON_MATERIAL_FAILED', title: '材料操作未完成',
    message: '无法读取或保存课例材料。', suggestion: '请检查材料文件和课例目录。',
  }, async (event, args) => operateLessonMaterial(requireWindow(context), requireSingleArgument(args), progress => {
    if (!event.sender.isDestroyed()) event.sender.send(`${IPC_CHANNELS.lessonMaterial}:progress`, progress)
  }))
  registerSafeHandler(IPC_CHANNELS.lessonDocument, context, {
    code: 'LESSON_DOCUMENT_FAILED', title: '文档操作未完成',
    message: '无法完成课例文档操作。', suggestion: '请保留当前稿并检查文件状态。',
  }, async (_event, args) => operateLessonDocument(requireSingleArgument(args)))
  registerSafeHandler(IPC_CHANNELS.lesson, context, {
    code: 'LESSON_OPERATION_FAILED', title: '课例操作未完成',
    message: '无法完成工作空间或课例操作。', suggestion: '请检查目录和文件状态后重试。',
  }, async (_event, args) => operateLessonDesktop(requireWindow(context), requireSingleArgument(args)))
  registerSafeHandler(IPC_CHANNELS.captureAuthoringObservation, context, {
    code: 'OBSERVATION_CAPTURE_FAILED', title: '当前画面尚未同步',
    message: '无法读取当前画面。', suggestion: '请等待画面呈现完成后重试。',
  }, async (event, args) => {
    const rect = z.object({ x: z.number().finite().nonnegative(), y: z.number().finite().nonnegative(),
      width: z.number().finite().positive().max(16384), height: z.number().finite().positive().max(16384) }).strict().parse(requireSingleArgument(args))
    const window = context.getMainWindow()
    if (!window || event.sender.isDestroyed()) throw new Error('观察窗口已关闭')
    const zoom = event.sender.getZoomFactor()
    const bounds = window.getContentBounds()
    const region = { x: Math.floor(rect.x * zoom), y: Math.floor(rect.y * zoom), width: Math.ceil(rect.width * zoom), height: Math.ceil(rect.height * zoom) }
    if (region.x + region.width > bounds.width + 1 || region.y + region.height > bounds.height + 1) throw new Error('观察区域已离开当前窗口，请重新同步')
    const captured = await event.sender.capturePage(region)
    if (captured.isEmpty()) throw new Error('当前画面未就绪')
    return { dataUrl: captured.toDataURL(), capturedAt: Date.now(), ...captured.getSize() }
  })
  registerSafeHandler(IPC_CHANNELS.legacyPpt, context, {
    code: 'PPT_RESAVE_FAILED', title: '旧 PPT 转换失败',
    message: '无法转换旧版 PPT。', suggestion: '请使用本机 Microsoft PowerPoint 另存为 PPTX 后导入。',
  }, async (_event, args) => operateLegacyPpt(requireWindow(context), requireSingleArgument(args)))
  registerSafeHandler(IPC_CHANNELS.materials, context, {
    code: 'MATERIAL_OPERATION_FAILED', title: '材料操作失败',
    message: '无法完成本地材料操作。', suggestion: '请检查工程路径或材料文件后重试。',
  }, async (_event, args) => operateMaterials(requireWindow(context), requireSingleArgument(args)))
  registerSafeHandler(
    IPC_CHANNELS.selectImage,
    context,
    {
      code: 'IMAGE_SELECT_FAILED',
      title: '图片导入失败',
      message: '无法读取所选图片。',
      suggestion: '请确认图片格式正确并重试。',
    },
    async (_event, args) => {
      requireNoArguments(args)
      return selectImageFile(requireWindow(context))
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.selectImages,
    context,
    {
      code: 'IMAGE_BATCH_SELECT_FAILED',
      title: '图片批量导入失败',
      message: '无法读取所选图片。',
      suggestion: '请确认图片格式正确并重试。',
    },
    async (_event, args) => {
      requireNoArguments(args)
      return selectImageFiles(requireWindow(context))
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.selectAudio,
    context,
    {
      code: 'AUDIO_SELECT_FAILED',
      title: '声音导入失败',
      message: '无法读取所选声音。',
      suggestion: '请确认声音格式正确并重试。',
    },
    async (_event, args) => {
      requireNoArguments(args)
      return selectAudioFile(requireWindow(context))
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.selectAudios,
    context,
    {
      code: 'AUDIO_BATCH_SELECT_FAILED',
      title: '声音批量导入失败',
      message: '无法读取所选声音。',
      suggestion: '请确认声音格式正确并重试。',
    },
    async (_event, args) => {
      requireNoArguments(args)
      return selectAudioFiles(requireWindow(context))
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.selectVideo,
    context,
    {
      code: 'VIDEO_SELECT_FAILED',
      title: '视频导入失败',
      message: '无法读取所选视频。',
      suggestion: '请确认视频格式正确并重试。',
    },
    async (_event, args) => {
      requireNoArguments(args)
      return selectVideoFile(requireWindow(context))
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.selectVideos,
    context,
    {
      code: 'VIDEO_BATCH_SELECT_FAILED',
      title: '视频批量导入失败',
      message: '无法读取所选视频。',
      suggestion: '请确认视频格式正确并重试。',
    },
    async (_event, args) => {
      requireNoArguments(args)
      return selectVideoFiles(requireWindow(context))
    },
  )

  async function withVideoJob<T>(event: IpcMainInvokeEvent, input: { requestId: string; documentId: string },
    run: (window: BrowserWindow, controller: AbortController) => Promise<T>) {
    const key = `${event.sender.id}:${input.requestId}`
    if (videoJobs.has(key)) throw new Error('该视频正在导出。')
    const window = requireWindow(context)
    const controller = new AbortController(), abort = () => controller.abort()
    const unsubscribe = documents.subscribeClosed(id => { if (id === input.documentId) abort() })
    window.once('closed', abort)
    event.sender.once('destroyed', abort)
    videoJobs.set(key, controller)
    try {
      return await run(window, controller)
    } finally {
      videoJobs.delete(key)
      unsubscribe()
      window.removeListener('closed', abort)
      event.sender.removeListener('destroyed', abort)
    }
  }
  registerSafeHandler(IPC_CHANNELS.exportVideo, context, {
    code: 'VIDEO_EXPORT_FAILED', title: '视频导出失败', message: '无法写出视频。', suggestion: '请检查作品和保存位置。',
  }, async (event, args) => {
    const input = videoExportSchema.parse(requireSingleArgument(args))
    return withVideoJob(event, input, (window, controller) => exportVideo(window, documents, input, controller, update => {
      if (!event.sender.isDestroyed()) event.sender.send(IPC_CHANNELS.videoExportProgress, update)
    }))
  })
  registerSafeHandler(IPC_CHANNELS.sampleRegionFrames, context, {
    code: 'REGION_SAMPLE_FAILED', title: '未能补充画面', message: '无法复演当前网页。', suggestion: '原截图仍可发送。',
  }, async (event, args) => {
    const input = regionFrameRequestSchema.parse(requireSingleArgument(args))
    return withVideoJob(event, input, async (_, { signal }) => {
      const snapshot = await documents.registry.get(input.documentId).drain()
      if (input.epoch !== snapshot.epoch || input.revision !== snapshot.revision)
        throw new UserFacingError('未能补充画面', '网页已变化，请重新选取。', '原截图仍可发送。')
      // Use one closure for both the version check and the isolated renderer.
      const captured = await documents.captureHtmlExport({ type: 'html-document', documentId: snapshot.documentId,
        epoch: snapshot.epoch, revision: snapshot.revision,
        bindingVersion: snapshot.binding.kind === 'file' ? snapshot.binding.bindingVersion : null })
      const version = linkedSourceVersion(captured.closure.siblingFiles)
      if ((!input.wholeFrame || input.linkedSourceVersion !== undefined) && input.linkedSourceVersion !== version)
        throw new Error('网页关联文件已变化，请重新选取。')
      const frozen = Object.create(documents, { captureHtmlExport: { value: async () => captured } })
      const result = await samplePageFrames(frozen, snapshot, input.seconds, signal, {
        ...input.viewport, duration: Math.max(...input.seconds) + 1 / (input.fps ?? 25), fps: input.fps ?? 25, framing: 'page',
      })
      const current = documents.registry.get(input.documentId).readIdentity()
      if (current.epoch !== input.epoch || current.revision !== input.revision) throw new Error('网页已变化，请重新选取。')
      // The picker persists PNGs. Review frames can be JPEG for the model.
      const frames = result.frames.map(({ seconds, url }) => ({
        seconds, url: url.startsWith('data:image/png;') ? url : nativeImage.createFromDataURL(url).toDataURL(),
      }))
      return { frames, warnings: result.warnings, linkedSourceVersion: version }
    })
  })
  registerSafeHandler(IPC_CHANNELS.cancelVideoExport, context, {
    code: 'VIDEO_CANCEL_FAILED', title: '未能取消导出', message: '无法停止视频导出。', suggestion: '请检查导出进度。',
  }, (event, args) => {
    const id = z.string().min(1).max(128).parse(requireSingleArgument(args))
    videoJobs.get(`${event.sender.id}:${id}`)?.abort()
  })

  registerSafeHandler(
    IPC_CHANNELS.exportHtml,
    context,
    {
      code: 'HTML_EXPORT_FAILED',
      title: 'HTML 导出失败',
      message: '无法写出 HTML。',
      suggestion: '请改存到有足够空间且可写的位置。',
    },
    async (event, args) => {
      const input = htmlDocumentExportSchema.or(htmlSchema).parse(requireSingleArgument(args))
      const window = requireWindow(context)
      if (!('type' in input)) return writeHtmlFile(window, input.suggestedName, input.html, input.projectPath)
      const requestId = randomUUID(), key = `${event.sender.id}:${requestId}`
      const controller = new AbortController(), abort = () => controller.abort()
      const unsubscribe = documents.subscribeClosed(id => { if (id === input.documentId) abort() })
      window.once('closed', abort)
      event.sender.once('destroyed', abort)
      try {
        return await exportHtmlDocument(window, documents, input, {
          signal: controller.signal,
          started() {
            htmlBuildJobs.set(key, controller)
            if (!event.sender.isDestroyed()) event.sender.send(IPC_CHANNELS.htmlBuildStarted, { documentId: input.documentId, requestId })
          },
        })
      } finally {
        htmlBuildJobs.delete(key)
        unsubscribe()
        window.removeListener('closed', abort)
        event.sender.removeListener('destroyed', abort)
      }
    },
  )

  registerSafeHandler(IPC_CHANNELS.cancelHtmlBuild, context, {
    code: 'HTML_BUILD_CANCEL_FAILED', title: '未能取消构建', message: '未能停止本次构建。', suggestion: '请检查项目状态。',
  }, (event, args) => {
    const requestId = z.string().uuid().parse(requireSingleArgument(args))
    htmlBuildJobs.get(`${event.sender.id}:${requestId}`)?.abort()
  })

  registerSafeHandler(
    IPC_CHANNELS.exportBinary,
    context,
    {
      code: 'BINARY_EXPORT_FAILED',
      title: '文件导出失败',
      message: '无法写出所选文件。',
      suggestion: '请改存到有足够空间且可写的位置。',
    },
    async (_event, args) => {
      const input = binaryExportSchema.parse(requireSingleArgument(args))
      return writeBinaryExportFile(
        requireWindow(context),
        input.suggestedName,
        input.extension,
        input.bytes,
        input.projectPath,
      )
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.exportWebPackage,
    context,
    {
      code: 'WEB_PACKAGE_EXPORT_FAILED',
      title: '网页包导出失败',
      message: '无法写出网页包。',
      suggestion: '请改存到有足够空间且可写的位置。',
    },
    async (_event, args) => {
      const input = webPackageSchema.parse(requireSingleArgument(args))
      return writeWebPackageFile(
        requireWindow(context),
        input.suggestedName,
        input.bytes,
        input.projectPath,
      )
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.exportPdf,
    context,
    {
      code: 'PDF_EXPORT_FAILED',
      title: 'PDF 导出失败',
      message: '无法生成 PDF 文档。',
      suggestion: '请减少大图片数量，或改存到其他位置后重试。',
    },
    async (event, args) => {
      const input = htmlSchema.extend({ requestId: z.string().uuid().optional() }).parse(requireSingleArgument(args))
      const window = requireWindow(context), requestId = input.requestId ?? randomUUID()
      const key = `${event.sender.id}:${requestId}`
      if (pdfExportJobs.has(key)) throw new Error('此 PDF 导出仍在进行')
      const controller = new AbortController(), abort = () => controller.abort(new Error('PDF 导出已取消'))
      pdfExportJobs.set(key, controller)
      window.once('closed', abort)
      event.sender.once('destroyed', abort)
      try {
        return await exportPdfFromHtml(window, input.suggestedName, input.html, input.projectPath, {
          signal: controller.signal,
          onPrepared: () => { if (input.requestId && !event.sender.isDestroyed()) event.sender.send(IPC_CHANNELS.pdfExportPrepared, { requestId }) },
        })
      } finally {
        window.removeListener('closed', abort)
        event.sender.removeListener('destroyed', abort)
        pdfExportJobs.delete(key)
      }
    },
  )

  registerSafeHandler(IPC_CHANNELS.cancelPdfExport, context, {
    code: 'PDF_CANCEL_FAILED', title: 'PDF 取消未完成', message: '未能取消 PDF 导出。', suggestion: '已写出的文件保持不变。',
  }, (event, args) => {
    const input = z.object({ requestId: z.string().uuid() }).strict().parse(requireSingleArgument(args))
    const controller = pdfExportJobs.get(`${event.sender.id}:${input.requestId}`)
    if (!controller) return false
    controller.abort(new Error('PDF 导出已取消'))
    return true
  })

  registerSafeHandler(
    IPC_CHANNELS.setPreviewNetworkPolicy,
    context,
    {
      code: 'PREVIEW_NETWORK_POLICY_FAILED',
      title: '预览网络配置失败',
      message: '无法应用当前 果铃工程的网络声明。',
      suggestion: '请检查工程网络声明并重新打开预览。',
    },
    (event, args) => {
      const input = previewNetworkPolicySchema.parse(requireSingleArgument(args))
      mainPreviewNetworkPolicy.replacePreviewLease(
        input,
        previewNetworkDocumentOwner(event, input.documentToken),
      )
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.releasePreviewNetworkPolicy,
    context,
    {
      code: 'PREVIEW_NETWORK_RELEASE_FAILED',
      title: '预览网络清理失败',
      message: '无法撤销已关闭预览的网络声明。',
      suggestion: '请关闭当前工程或重启编辑器。',
    },
    (event, args) => {
      const input = previewNetworkReleaseSchema.parse(requireSingleArgument(args))
      mainPreviewNetworkPolicy.releasePreviewLease(
        input.leaseId,
        previewNetworkDocumentOwner(event, input.documentToken),
      )
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.dirtyState,
    context,
    {
      code: 'DIRTY_STATE_FAILED',
      title: '状态更新失败',
      message: '无法更新未保存状态。',
      suggestion: '请立即保存工程，以免修改丢失。',
    },
    (_event, args) => {
      const dirty = dirtySchema.parse(requireSingleArgument(args))
      context.appState.setDirty(dirty)
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.editorClipboard,
    context,
    {
      code: 'EDITOR_CLIPBOARD_FAILED',
      title: '编辑命令失败',
      message: '剪贴板操作未完成。',
      suggestion: '请聚焦主编辑窗口后重试。',
    },
    async (event, args) => {
      const command = z.enum(['cut', 'copy', 'paste', 'paste-plain']).parse(requireSingleArgument(args))
      const window = requireWindow(context)
      if (event.sender !== window.webContents || !window.isFocused() || !event.sender.isFocused()) {
        throw new Error('主编辑窗口未获得焦点。')
      }
      switch (command) {
        case 'cut': event.sender.cut(); break
        case 'copy': event.sender.copy(); break
        case 'paste': event.sender.paste(); break
        case 'paste-plain': event.sender.pasteAndMatchStyle(); break
      }
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.reportDiagnostic,
    context,
    {
      code: 'DIAGNOSTIC_REPORT_FAILED',
      title: '错误记录失败',
      message: '无法写入本地诊断日志。',
      suggestion: '请保存工程并重新启动编辑器。',
    },
    async (_event, args) => {
      const input = diagnosticSchema.parse(requireSingleArgument(args))
      await diagnosticLog.append(input)
    },
  )

  registerSafeHandler(
    IPC_CHANNELS.exportDiagnostics,
    context,
    {
      code: 'DIAGNOSTIC_EXPORT_FAILED',
      title: '诊断报告导出失败',
      message: '无法导出本地诊断报告。',
      suggestion: '请换一个可写目录后重试。',
    },
    async (_event, args) => {
      requireNoArguments(args)
      return exportDiagnosticReport(requireWindow(context))
    },
  )
}

export function unregisterIpcHandlers(): void {
  stopRecentSaves?.(); stopRecentSaves = undefined
  stopExecutionTimelineClients?.(); stopExecutionTimelineClients = undefined
  workspaceFileEventGeneration++
  for (const controller of pptxImportJobs.values()) controller.abort(new Error('PPTX 导入服务已关闭'))
  pptxImportJobs.clear()
  for (const job of docxPreviewJobs.values()) job.controller.abort(new Error('Word 预览服务已关闭'))
  docxPreviewJobs.clear()
  for (const controller of pdfExportJobs.values()) controller.abort(new Error('PDF 导出服务已关闭'))
  pdfExportJobs.clear()
  for (const controller of htmlBuildJobs.values()) controller.abort()
  htmlBuildJobs.clear()
  for (const controller of videoJobs.values()) controller.abort(new Error('视频导出服务已关闭'))
  videoJobs.clear()
  stopDocumentInputOwners?.(); stopDocumentInputOwners = undefined
  htmlPreviewClosedCleanup?.(); htmlPreviewClosedCleanup = undefined
  htmlPreview?.dispose(); htmlPreview = undefined
  setHtmlPreviewProtocolHandler(null)
  stopWorkspaceFileEvents?.(); stopWorkspaceFileEvents = undefined
  const saves = documentSaveEvents; documentSaveEvents = undefined
  elementCardCleanup?.(); elementCardCleanup = undefined
  if (saves) void saves.flush().finally(() => saves.dispose())
  const images = imageResults; imageResults = undefined
  if (images) { images.setEventSink(undefined); void images.flush().finally(() => images.dispose()) }
  detachExternalMcpWindow?.(); detachExternalMcpWindow = undefined
  void closeExternalMcpService().catch(() => undefined)
  documentHost().setEventSink(undefined)
  documentHost().setDocumentInputPreparer(undefined)
  documentHost().setOfficeRenderer(undefined)
  documentHost().setMediaCopyPreparer(undefined)
  stopMediaBindingEvents?.(); stopMediaBindingEvents = undefined
  for (const channel of Object.values(IPC_CHANNELS)) {
    if (channel !== IPC_CHANNELS.requestSave) ipcMain.removeHandler(channel)
  }
}
