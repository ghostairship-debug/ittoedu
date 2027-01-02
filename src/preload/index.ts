import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DesktopAPI, OfficeProjectionRequest } from '../shared/ipcTypes'
import type { VideoExportProgress } from '../shared/workbench/videoExport'
import type { LessonMaterialImportProgress } from '../shared/lessonMaterialDesktop'
import type { AttachmentReadProgress } from '../shared/workbench/attachmentsDesktop'

// Sandboxed preloads cannot require local CommonJS modules at runtime. Keep this
// whitelist self-contained; the shared declaration remains the source of API types.
const IPC_CHANNELS = {
  imageResults: 'image-results:operate',
  imageResultsChanged: 'image-results:changed',
  externalMcp: 'external-mcp:operate',
  externalMcpUiStateRequest: 'external-mcp:ui-state-request',
  externalMcpUiStateReply: 'external-mcp:ui-state-reply',
  attachments: 'attachments:operate',
  execution: 'execution:operate',
  executionEvent: 'execution:event',
  elementDraftRecovered: 'execution:element-draft-recovered',
  acpEvent: 'execution:acp-event',
  executionEdit: 'execution:edit',
  executionSettings: 'execution-settings:operate',
  pixabaySettings: 'pixabay-settings:operate',
  workspaceFiles: 'workspace-files:operate',
  studioFiles: 'studio-files:operate',
  pickWorkspaceFile: 'workspace:pick-file',
  glx: 'glx:operate',
  skillCatalog: 'skills:catalog',
  officeDocument: 'office-document:operate',
  xlsxTrialSeries: 'office-document:xlsx-trial-series',
  embeddedWorkbook: 'office-document:embedded-workbook',
  extractWorkbook: 'office-document:extract-workbook',
  embeddedOffice: 'office-document:embedded-office',
  extractOffice: 'office-document:extract-office',
  pptxPreview: 'pptx-preview:read',
  docxPreview: 'docx-preview:read',
  docxPreviewCancel: 'docx-preview:cancel',
  docxPreviewProgress: 'docx-preview:progress',
  mediaFiles: 'media-files:operate',
  saveFileArtifactAs: 'file-artifact:save-as',
  mediaFileRelease: 'media-files:release-draft',
  workspaceFilesChanged: 'workspace-files:changed',
  documents: 'documents:operate',
  documentEvent: 'documents:event',
  requestPrepareDocumentInput: 'document-input:prepare-request',
  prepareDocumentInputResult: 'document-input:prepare-result',
  requestRenderOffice: 'embedded-office:render-request',
  renderOfficeResult: 'embedded-office:render-result',
  requestCaptureMediaCopy: 'media-copy:capture-request',
  captureMediaCopyResult: 'media-copy:capture-result',
  mediaArtifactBindingChanged: 'media-file:binding-changed',
  lessonMaterial: 'lesson-material:operate',
  lessonDocument: 'lesson-document:operate',
  lesson: 'lesson:operate',
  materials: 'materials:operate',
  captureAuthoringObservation: 'local-agent:capture-observation',
  legacyPpt: 'ppt:resave-import',
  selectImage: 'asset:select-image',
  selectImages: 'asset:select-images',
  selectAudio: 'asset:select-audio',
  selectAudios: 'asset:select-audios',
  selectVideo: 'asset:select-video',
  selectVideos: 'asset:select-videos',
  exportHtml: 'export:write-html',
  exportVideo: 'export:video',
  sampleRegionFrames: 'region:sample-frames',
  cancelVideoExport: 'export:cancel-video',
  videoExportProgress: 'export:video-progress',
  htmlBuildStarted: 'export:html-build-started',
  cancelHtmlBuild: 'export:cancel-html-build',
  exportWebPackage: 'export:write-web-package',
  exportBinary: 'export:write-binary',
  exportPdf: 'export:write-pdf',
  cancelPdfExport: 'export:cancel-pdf',
  pdfExportPrepared: 'export:pdf-prepared',
  pptxImportBuild: 'pptx-import:build',
  pptxImportCancel: 'pptx-import:cancel',
  previewNetworkDocumentToken: 'preview-network:document-token',
  setPreviewNetworkPolicy: 'preview-network:set',
  releasePreviewNetworkPolicy: 'preview-network:release',
  dirtyState: 'app:dirty-state',
  editorClipboard: 'editor:clipboard',
  requestSave: 'app:request-save',
  launchFiles: 'app:launch-files',
  launchFilesChanged: 'app:launch-files-changed',
  requestFocusDocument: 'app:request-focus-document',
  requestSaveAndClose: 'app:request-save-and-close',
  requestDiscardAndClose: 'app:request-discard-and-close',
  discardAndCloseResult: 'app:discard-and-close-result',
  requestResumeClose: 'app:request-resume-close',
  requestPreserveAndClose: 'app:request-preserve-and-close',
  preserveAndCloseResult: 'app:preserve-and-close-result',
  saveAndCloseResult: 'app:save-and-close-result',
  reportDiagnostic: 'diagnostics:report',
  exportDiagnostics: 'diagnostics:export',
} as const

interface DesktopErrorPayload {
  code: string
  title: string
  message: string
  suggestion: string
}

interface IpcSuccess<T> {
  ok: true
  value: T
}

interface IpcFailure {
  ok: false
  error: DesktopErrorPayload
}

type IpcEnvelope<T> = IpcSuccess<T> | IpcFailure

let previewNetworkDocumentToken: string | null = null

// A tool can request a view before React has mounted (or after it unmounts).
// Keep the receiver alive for the preload lifetime so that Main gets an answer.
function projectionReceiver<T>(request: string, result: string) {
  let render: ((input: T) => Promise<string>) | undefined
  ipcRenderer.on(request, async (_event, requestId: string, input: T) => {
    try {
      if (!render) throw new Error('文档渲染界面尚未就绪，请稍后重试。')
      const html = await render(input)
      ipcRenderer.send(result, requestId, true, html)
    } catch (error) {
      ipcRenderer.send(result, requestId, false, error instanceof Error ? error.message : String(error))
    }
  })
  return (handler: (input: T) => Promise<string>) => {
    render = handler
    return () => { if (render === handler) render = undefined }
  }
}
ipcRenderer.on(IPC_CHANNELS.previewNetworkDocumentToken, (_event, value: unknown) => {
  previewNetworkDocumentToken = typeof value === 'string' && value.length > 0
    ? value
    : null
})

function requirePreviewNetworkDocumentToken(): string {
  if (previewNetworkDocumentToken === null) {
    throw new Error('预览网络文档尚未就绪。请关闭预览后重试。')
  }
  return previewNetworkDocumentToken
}

function isDesktopErrorPayload(value: unknown): value is DesktopErrorPayload {
  if (typeof value !== 'object' || value === null) return false
  const payload = value as Record<string, unknown>
  return (
    typeof payload.code === 'string' &&
    typeof payload.title === 'string' &&
    typeof payload.message === 'string' &&
    typeof payload.suggestion === 'string'
  )
}

function isIpcEnvelope<T>(value: unknown): value is IpcEnvelope<T> {
  if (typeof value !== 'object' || value === null) return false
  const envelope = value as Record<string, unknown>
  if (envelope.ok === true) return 'value' in envelope
  return envelope.ok === false && isDesktopErrorPayload(envelope.error)
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  let result: unknown
  try {
    result = await ipcRenderer.invoke(channel, ...args)
  } catch (error) {
    console.error('桌面 IPC 调用失败', error)
    throw new Error('桌面功能暂时不可用。请重新启动编辑器后重试。')
  }

  if (!isIpcEnvelope<T>(result)) {
    console.error('桌面 IPC 返回了无效响应', result)
    throw new Error('桌面功能返回了无效结果。请重新启动编辑器后重试。')
  }
  if (result.ok) return result.value

  const { code, title, message, suggestion } = result.error
  const error = new Error(`${title}：${message}\n${suggestion}`)
  error.name = `DesktopAPIError:${code}`
  throw error
}

// Tabs share one IPC subscription while retaining independent unsubscriptions.
function subscribeToChanges<T>(channel: string) {
  const listeners = new Set<(event: T) => void>()
  const receive = (_event: Electron.IpcRendererEvent, event: T) => {
    for (const listener of [...listeners]) listener(event)
  }
  return (listener: (event: T) => void) => {
    const notify = (event: T) => listener(event)
    if (!listeners.size) ipcRenderer.on(channel, receive)
    listeners.add(notify)
    return () => {
      if (listeners.delete(notify) && !listeners.size) ipcRenderer.removeListener(channel, receive)
    }
  }
}

const desktopAPI = Object.freeze<DesktopAPI>({
  externalMcp: {
    status: () => invoke(IPC_CHANNELS.externalMcp, { type: 'status' }),
    configure: patch => invoke(IPC_CHANNELS.externalMcp, { type: 'configure', patch }),
    configureSession: (sessionId, permission) => invoke(IPC_CHANNELS.externalMcp, { type: 'configure-session', sessionId, permission }),
    stopSession: sessionId => invoke(IPC_CHANNELS.externalMcp, { type: 'stop-session', sessionId }),
    serveUiState(provider) {
      const receive = (_event: Electron.IpcRendererEvent, requestId: unknown) => {
        if (typeof requestId !== 'string') return
        void provider().catch(() => ({})).then(state => ipcRenderer.send(IPC_CHANNELS.externalMcpUiStateReply, { requestId, state }))
      }
      ipcRenderer.on(IPC_CHANNELS.externalMcpUiStateRequest, receive)
      return () => { ipcRenderer.removeListener(IPC_CHANNELS.externalMcpUiStateRequest, receive) }
    },
  },
  attachments: {
    clipboardFiles: input => invoke(IPC_CHANNELS.attachments, { type: 'clipboard-files', ...input }),
    workspaceFiles: input => invoke(IPC_CHANNELS.attachments, { type: 'workspace-files', ...input }),
    receiveGranted: input => invoke(IPC_CHANNELS.attachments, { type: 'receive-granted', ...input }),
    subscribeProgress(listener) {
      const receive = (_event: Electron.IpcRendererEvent, progress: AttachmentReadProgress) => listener(progress)
      ipcRenderer.on(`${IPC_CHANNELS.attachments}:progress`, receive)
      return () => ipcRenderer.removeListener(`${IPC_CHANNELS.attachments}:progress`, receive)
    },
    release: authorizationIds => invoke(IPC_CHANNELS.attachments, { type: 'release', authorizationIds }),
    select: () => invoke(IPC_CHANNELS.attachments, { type: 'select' }),
    receive: input => invoke(IPC_CHANNELS.attachments, { type: 'receive', ...input }),
    snapshot: attachmentId => invoke(IPC_CHANNELS.attachments, { type: 'snapshot', attachmentId }),
    readRepresentation: (attachmentId, representationId) => invoke(IPC_CHANNELS.attachments, { type: 'representation', attachmentId, representationId }),
    readThumbnail: (attachmentId, representationId) => invoke(IPC_CHANNELS.attachments, { type: 'thumbnail', attachmentId, representationId }),
    extract: input => invoke(IPC_CHANNELS.attachments, { type: 'extract', ...input }),
    cancel: requestId => invoke(IPC_CHANNELS.attachments, { type: 'cancel', requestId }),
  },
  imageResults: {
    fromEditor: input => invoke(IPC_CHANNELS.imageResults, { type: 'from-editor', ...input }),
    choices: workspaceId => invoke(IPC_CHANNELS.imageResults, { type: 'choices', workspaceId }),
    readChoice: (ref, thumbnail) => invoke(IPC_CHANNELS.imageResults, { type: 'read-choice', ref, thumbnail }),
    list: input => invoke(IPC_CHANNELS.imageResults, { type: 'list', ...input }),
    read: input => invoke(IPC_CHANNELS.imageResults, { type: 'read', ...input }),
    stop: input => invoke(IPC_CHANNELS.imageResults, { type: 'stop', ...input }),
    preview: input => invoke(IPC_CHANNELS.imageResults, { type: 'preview', ...input }),
    apply: input => invoke(IPC_CHANNELS.imageResults, { type: 'apply', ...input }),
    edit: input => invoke(IPC_CHANNELS.imageResults, { type: 'edit', ...input }),
    subscribe(listener) {
      const receive = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
      ipcRenderer.on(IPC_CHANNELS.imageResultsChanged, receive)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.imageResultsChanged, receive)
    },
  },
  workflowLibrary: {
    list: workspaceId => invoke(IPC_CHANNELS.execution, { type: 'workflow-library', workspaceId, request: { action: 'list', includeBuiltins: true } }),
    save: (workspaceId, draft, previous) => invoke(IPC_CHANNELS.execution, { type: 'workflow-library', workspaceId,
      request: { action: 'save', draft, previous: previous && { id: previous.id, revision: previous.revision, updatedAt: previous.updatedAt } } }),
    remove: (workspaceId, { id, revision, updatedAt }) => invoke(IPC_CHANNELS.execution, { type: 'workflow-library', workspaceId,
      request: { action: 'remove', previous: { id, revision, updatedAt } } }),
  },
  execution: {
    acp: request => invoke(IPC_CHANNELS.execution, { type: 'acp', request }),
    sendAcp: input => invoke(IPC_CHANNELS.execution, { type: 'acp-send', ...input }),
    subscribeAcp: listener => {
      const receive = (_event: Electron.IpcRendererEvent, event: import('../shared/workbench/acpDesktop').AcpSnapshotEvent) => listener(event)
      ipcRenderer.on(IPC_CHANNELS.acpEvent, receive)
      return () => { ipcRenderer.removeListener(IPC_CHANNELS.acpEvent, receive) }
    },
    workspace: root => invoke(IPC_CHANNELS.execution, { type: 'workspace', root }),
    conversations: workspaceId => invoke(IPC_CHANNELS.execution, { type: 'conversations', workspaceId }),
    subscribeElementDraftRecovered: subscribeToChanges<string>(IPC_CHANNELS.elementDraftRecovered),
    createConversation: (workspaceId, title, home, element) => invoke(IPC_CHANNELS.execution, { type: 'create-conversation', workspaceId, title, ...(home ? { home } : {}), ...(element ? { element } : {}) }),
    setConversationHome: input => invoke(IPC_CHANNELS.execution, { type: 'set-conversation-home', ...input }),
    conversation: (workspaceId, conversationId) => invoke(IPC_CHANNELS.execution, { type: 'conversation', workspaceId, conversationId }),
    draft: input => invoke(IPC_CHANNELS.execution, { type: 'draft', ...input }),
    renameConversation: input => invoke(IPC_CHANNELS.execution, { type: 'rename-conversation', ...input }),
    setAdvancementMode: input => invoke(IPC_CHANNELS.execution, { type: 'set-advancement-mode', ...input }),
    setDefaultWorkflow: input => invoke(IPC_CHANNELS.execution, { type: 'set-default-workflow', ...input }),
    deleteConversation: input => invoke(IPC_CHANNELS.execution, { type: 'delete-conversation', ...input }),
    prepareDocuments: input => invoke(IPC_CHANNELS.execution, { type: 'prepare-documents', ...input }),
    send: input => invoke(IPC_CHANNELS.execution, { type: 'send', ...input }),
    timing: input => invoke(IPC_CHANNELS.execution, { type: 'timing', ...input }),
    submission: input => invoke(IPC_CHANNELS.execution, { type: 'submission', ...input }),
    submissions: input => invoke(IPC_CHANNELS.execution, { type: 'submissions', ...input }),
    runQueued: input => invoke(IPC_CHANNELS.execution, { type: 'run-queued', ...input }),
    deleteSubmission: input => invoke(IPC_CHANNELS.execution, { type: 'delete-submission', ...input }),
    pauseQueue: input => invoke(IPC_CHANNELS.execution, { type: 'pause-queue', ...input }),
    resumeQueue: input => invoke(IPC_CHANNELS.execution, { type: 'resume-queue', ...input }),
    run: runId => invoke(IPC_CHANNELS.execution, { type: 'run', runId }),
    runDisplay: runId => invoke(IPC_CHANNELS.execution, { type: 'run', runId, display: true }),
    delegationChild: input => invoke(IPC_CHANNELS.execution, { type: 'delegation-child', ...input }),
    delegationArtifact: input => invoke(IPC_CHANNELS.execution, { type: 'delegation-artifact', ...input }),
    delegationStop: input => invoke(IPC_CHANNELS.execution, { type: 'delegation-stop', ...input }),
    delegationMessage: input => invoke(IPC_CHANNELS.execution, { type: 'delegation-message', ...input }),
    delegationResume: input => invoke(IPC_CHANNELS.execution, { type: 'delegation-resume', ...input }),
    browserControl: input => invoke(IPC_CHANNELS.execution, { type: 'browser-control', ...input }),
    browserViewport: input => invoke(IPC_CHANNELS.execution, { type: 'browser-viewport', ...input }),
    changeReview: input => invoke(IPC_CHANNELS.execution, { type: 'change-review', ...input }),
    changeRollback: input => invoke(IPC_CHANNELS.execution, { type: 'change-rollback', ...input }),
    checkpoint: input => invoke(IPC_CHANNELS.execution, { type: 'checkpoint', ...input }),
    forkCheckpoint: input => invoke(IPC_CHANNELS.execution, { type: 'fork-checkpoint', ...input }),
    stop: runId => invoke(IPC_CHANNELS.execution, { type: 'stop', runId }),
    answer: input => invoke(IPC_CHANNELS.execution, { type: 'answer', ...input }),
    approve: input => invoke(IPC_CHANNELS.execution, { type: 'approve', ...input }),
    elementChange: submissionId => invoke(IPC_CHANNELS.execution, { type: 'element-change', submissionId }),
    revertElement: input => invoke(IPC_CHANNELS.execution, { type: 'element-revert', ...input }),
    events: (conversationId, after, limit) => invoke(IPC_CHANNELS.execution, { type: 'events', conversationId, after, limit }),
    searchEvents: input => invoke(IPC_CHANNELS.execution, { type: 'search-events', ...input }),
    timeline: (conversationId, consumerId) => invoke(IPC_CHANNELS.execution, { type: 'timeline', conversationId, consumerId }),
    timelineWindow: input => invoke(IPC_CHANNELS.execution, { ...input, type: 'timeline-window' }),
    timelineGroup: input => invoke(IPC_CHANNELS.execution, { ...input, type: 'timeline-group' }),
    timelineBody: input => invoke(IPC_CHANNELS.execution, { ...input, type: 'timeline-body' }),
    openReplyHtml: input => invoke(IPC_CHANNELS.execution, { ...input, type: 'open-reply-html' }),
    releaseTimeline: (conversationId, consumerId) => invoke(IPC_CHANNELS.execution, { type: 'release-timeline', conversationId, consumerId }),
    blob: (conversationId, ref) => invoke(IPC_CHANNELS.execution, { type: 'blob', conversationId, ref }),
    edits: documentId => invoke(IPC_CHANNELS.execution, { type: 'edits', documentId }),
    subscribe: listener => {
      const receive = (_event: Electron.IpcRendererEvent, event: import('../shared/workbench/executionEvents').ExecutionEvent) => listener(event)
      ipcRenderer.on(IPC_CHANNELS.executionEvent, receive)
      return () => { ipcRenderer.removeListener(IPC_CHANNELS.executionEvent, receive) }
    },
    subscribeEdits: listener => {
      const receive = (_event: Electron.IpcRendererEvent, event: import('../shared/workbench/editSession').EditEvent) => listener(event)
      ipcRenderer.on(IPC_CHANNELS.executionEdit, receive)
      return () => { ipcRenderer.removeListener(IPC_CHANNELS.executionEdit, receive) }
    },
  },
  pixabaySettings: {
    read: () => invoke(IPC_CHANNELS.pixabaySettings, { type: 'read' }),
    saveKey: key => invoke(IPC_CHANNELS.pixabaySettings, { type: 'save-key', key }),
  },
  executionSettings: {
    setCodexSoundDefault: enabled => invoke(IPC_CHANNELS.executionSettings, { type: 'set-codex-sound-default', enabled }),
    localSpeechVoices: () => invoke(IPC_CHANNELS.executionSettings, { type: 'local-speech-voices' }),
    kokoroInstallation: action => invoke(IPC_CHANNELS.executionSettings, { type: 'kokoro-installation', action }),
    previewLocalSpeech: input => invoke(IPC_CHANNELS.executionSettings, { type: 'preview-local-speech', input }),
    testSearch: query => invoke(IPC_CHANNELS.executionSettings, { type: 'test-search', query }),
    startOAuthLogin: (id, revision) => invoke(IPC_CHANNELS.executionSettings, { type: 'oauth-login-start', id, revision }),
    oauthLoginStatus: loginId => invoke(IPC_CHANNELS.executionSettings, { type: 'oauth-login-status', loginId }),
    cancelOAuthLogin: loginId => invoke(IPC_CHANNELS.executionSettings, { type: 'oauth-login-cancel', loginId }),
    read: () => invoke(IPC_CHANNELS.executionSettings, { type: 'read' }),
    chatGPTUsage: (id, revision) => invoke(IPC_CHANNELS.executionSettings, { type: 'chatgpt-usage', id, revision }),
    saveConnection: input => invoke(IPC_CHANNELS.executionSettings, { type: 'save-connection', input }),
    saveProfile: input => invoke(IPC_CHANNELS.executionSettings, { type: 'save-profile', input }),
    setModelFavorite: input => invoke(IPC_CHANNELS.executionSettings, { type: 'set-model-favorite', input }),
    revokeConnection: id => invoke(IPC_CHANNELS.executionSettings, { type: 'revoke-connection', id }),
    discoverModels: (id, revision, mode) => invoke(IPC_CHANNELS.executionSettings, { type: 'discover-models', id, revision, ...(mode ? { mode } : {}) }),
    knownModels: () => invoke(IPC_CHANNELS.executionSettings, { type: 'known-models' }),
    probeCapabilities: input => invoke(IPC_CHANNELS.executionSettings, { type: 'probe-capabilities', ...input }),
  },
  documents: {
    list: () => invoke(IPC_CHANNELS.documents, { type: 'list' }),
    rename: (documentId, epoch, name) => invoke(IPC_CHANNELS.documents, { type: 'rename', documentId, epoch, name }),
    reveal: documentId => invoke(IPC_CHANNELS.documents, { type: 'reveal', documentId }),
    create: (model, suggestedName) => invoke(IPC_CHANNELS.documents, { type: 'create', model, suggestedName }),
    open: path => invoke(IPC_CHANNELS.documents, { type: 'open', path }),
    openForTab: path => invoke(IPC_CHANNELS.documents, { type: 'open', path, forTab: true }),
    read: documentId => invoke(IPC_CHANNELS.documents, { type: 'read', documentId }),
    readHead: documentId => invoke(IPC_CHANNELS.documents, { type: 'read-head', documentId }),
    readOriginalHtml: (documentId, epoch, revision, path) => invoke(IPC_CHANNELS.documents,
      { type: 'read-original-html', documentId, epoch, revision, path }),
    readAuthoringDrafts: documentId => invoke(IPC_CHANNELS.documents, { type: 'read-authoring-drafts', documentId }),
    writeAuthoringDrafts: (documentId, drafts, epoch) => invoke(IPC_CHANNELS.documents, { type: 'write-authoring-drafts', documentId, drafts, ...(epoch ? { epoch } : {}) }),
    claimAuthoringDrafts: (documentId, epoch, records) => invoke(IPC_CHANNELS.documents, { type: 'claim-authoring-drafts', documentId, epoch, records }),
    clearAuthoringDrafts: documentId => invoke(IPC_CHANNELS.documents, { type: 'clear-authoring-drafts', documentId }),
    dispatch: (operation, options) => invoke(IPC_CHANNELS.documents, { type: 'dispatch', operation,
      ...(options?.sourceChangeHints ? { sourceChangeHints: options.sourceChangeHints } : {}) }),
    lookup: (documentId, operationId) => invoke(IPC_CHANNELS.documents, { type: 'lookup', documentId, operationId }),
    save: (documentId, path) => invoke(IPC_CHANNELS.documents, { type: 'save', documentId, ...(path ? { path } : {}) }),
    saveKnownRevision: (documentId, epoch, revision) => invoke(IPC_CHANNELS.documents, { type: 'save', documentId, known: { epoch, revision } }),
    inspectCourseSources: (documentId, epoch) => invoke(IPC_CHANNELS.documents, { type: 'inspect-course-sources', documentId, epoch }),
    previewOfficeCopy: (documentId, epoch, directory) => invoke(IPC_CHANNELS.documents, { type: 'preview-office-copy', documentId, epoch, directory }),
    saveIndependentCopy: (documentId, epoch, office) => invoke(IPC_CHANNELS.documents, { type: 'independent-course-copy', documentId, epoch, office }),
    saveWithDialog: (documentId, saveAs, suggestedDirectory) => invoke(IPC_CHANNELS.documents, { type: 'save-dialog', documentId,
      ...(saveAs === undefined ? {} : { saveAs }), ...(suggestedDirectory ? { suggestedDirectory } : {}) }),
    observeFile: (documentId, knownVersion, strongCheckBindingVersion) => invoke(IPC_CHANNELS.documents, { type: 'observe-file', documentId,
      ...(knownVersion === undefined ? {} : { knownVersion }), ...(strongCheckBindingVersion === undefined ? {} : { strongCheckBindingVersion }) }),
    reconcileFile: input => invoke(IPC_CHANNELS.documents, { type: 'reconcile-file', ...input }),
    close: (documentId, discardDirty) => invoke(IPC_CHANNELS.documents, { type: 'close', documentId, ...(discardDirty === undefined ? {} : { discardDirty }) }),
    closeWithDialog: (documentId, suggestedDirectory, discardOnly) => invoke(IPC_CHANNELS.documents, { type: 'close-dialog', documentId, ...(discardOnly === undefined ? {} : { discardOnly }),
      ...(suggestedDirectory ? { suggestedDirectory } : {}) }),
    setInputOwner: (documentId, ownerId, active) => invoke(IPC_CHANNELS.documents, { type: 'input-owner', documentId, ownerId, active }),
    recoverable: () => invoke(IPC_CHANNELS.documents, { type: 'recoverable' }),
    recoverySummaries: () => invoke(IPC_CHANNELS.documents, { type: 'recovery-summaries' }),
    restore: (documentId, mode) => invoke(IPC_CHANNELS.documents, { type: 'restore', documentId, ...(mode ? { mode } : {}) }),
    discardRecovery: documentId => invoke(IPC_CHANNELS.documents, { type: 'discard-recovery', documentId }),
    subscribe: subscribeToChanges<import('../shared/workbench/document').DocumentHostEvent>(IPC_CHANNELS.documentEvent),
  },
  lessonMaterials: {
    selectSource: input => invoke(IPC_CHANNELS.lessonMaterial, { operation: 'select', ...input }),
    importMaterial: (target, input) => invoke(IPC_CHANNELS.lessonMaterial, { operation: 'import', target, input }),
    importPdf: (target, input) => invoke(IPC_CHANNELS.lessonMaterial, { operation: 'import-pdf', target, input }),
    extractOffice: input => invoke(IPC_CHANNELS.lessonMaterial, { operation: 'extract-office', input }),
    cancelImport: requestId => invoke(IPC_CHANNELS.lessonMaterial, { operation: 'cancel-import', requestId }),
    subscribeImportProgress(listener) {
      const receive = (_event: Electron.IpcRendererEvent, progress: LessonMaterialImportProgress) => listener(progress)
      ipcRenderer.on(`${IPC_CHANNELS.lessonMaterial}:progress`, receive)
      return () => ipcRenderer.removeListener(`${IPC_CHANNELS.lessonMaterial}:progress`, receive)
    },
    list: target => invoke(IPC_CHANNELS.lessonMaterial, { operation: 'list', target }),
    read: (target, input) => invoke(IPC_CHANNELS.lessonMaterial, { operation: 'read', target, input }),
  },
  lessonFiles: {
    readResource: (ref, relativePath) => invoke(IPC_CHANNELS.lessonDocument, { operation: 'read-resource', ref, relativePath }),
    openDocument: ref => invoke(IPC_CHANNELS.lessonDocument, { operation: 'open', ref }),
    saveDocument: request => invoke(IPC_CHANNELS.lessonDocument, { operation: 'save', request }),
    readRecovery: ref => invoke(IPC_CHANNELS.lessonDocument, { operation: 'recovery', ref }),
    preserveDraft: (ref, source, expectedVersion, attachments) => invoke(IPC_CHANNELS.lessonDocument, { operation: 'preserve', ref, source, expectedVersion, attachments }),
  },
  workspaceFiles: input => invoke(IPC_CHANNELS.workspaceFiles, input),
  studioFiles: input => invoke(IPC_CHANNELS.studioFiles, input),
  pickWorkspaceFile: () => invoke(IPC_CHANNELS.pickWorkspaceFile),
  // Browser File grants cannot be serialized over IPC. Only the isolated
  // preload can supply these paths. Workspace entries are checked by the host.
  glx: input => invoke(IPC_CHANNELS.glx, input.type === 'materials'
    ? { ...input, files: input.files && Array.from(input.files, file => webUtils.getPathForFile(file)) } : input),
  skillCatalog: input => invoke(IPC_CHANNELS.skillCatalog, input),
  officeDocument: input => invoke(IPC_CHANNELS.officeDocument, input),
  xlsxTrialSeries: input => invoke(IPC_CHANNELS.xlsxTrialSeries, input),
  getPathForFile: file => webUtils.getPathForFile(file),
  embeddedWorkbook: input => invoke(IPC_CHANNELS.embeddedWorkbook, input),
  extractWorkbook: input => invoke(IPC_CHANNELS.extractWorkbook, input),
  embeddedOffice: input => invoke(IPC_CHANNELS.embeddedOffice, input),
  extractOffice: input => invoke(IPC_CHANNELS.extractOffice, input),
  pptxPreview: input => invoke(IPC_CHANNELS.pptxPreview, input),
  docxPreview: input => invoke(IPC_CHANNELS.docxPreview, input),
  cancelDocxPreview: input => invoke(IPC_CHANNELS.docxPreviewCancel, input),
  onDocxPreviewProgress: handler => {
    const listener = (_event: Electron.IpcRendererEvent, progress: import('../shared/workbench/officePreview').DocxPreviewProgress) => handler(progress)
    ipcRenderer.on(IPC_CHANNELS.docxPreviewProgress, listener)
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.docxPreviewProgress, listener) }
  },
  mediaFiles: input => invoke(IPC_CHANNELS.mediaFiles, input),
  saveFileArtifactAs: input => invoke(IPC_CHANNELS.saveFileArtifactAs, input),
  releaseMediaFileDraft: binding => invoke(IPC_CHANNELS.mediaFileRelease, binding),
  onWorkspaceFilesChanged: subscribeToChanges<import('../shared/workbench/workspaceFiles').WorkspaceFilesChange>(IPC_CHANNELS.workspaceFilesChanged),
  lesson: (input) => invoke(IPC_CHANNELS.lesson, input),
  legacyPpt: (input) => invoke(IPC_CHANNELS.legacyPpt, input),
  captureAuthoringObservation: (input) => invoke(IPC_CHANNELS.captureAuthoringObservation, input),
  buildPptxImport: input => invoke(IPC_CHANNELS.pptxImportBuild, input),
  cancelPptxImport: input => invoke(IPC_CHANNELS.pptxImportCancel, input),
  materials: (input) => invoke(IPC_CHANNELS.materials, input),
  selectImage: () => invoke(IPC_CHANNELS.selectImage),
  selectImages: () => invoke(IPC_CHANNELS.selectImages),
  selectAudio: () => invoke(IPC_CHANNELS.selectAudio),
  selectAudios: () => invoke(IPC_CHANNELS.selectAudios),
  selectVideo: () => invoke(IPC_CHANNELS.selectVideo),
  selectVideos: () => invoke(IPC_CHANNELS.selectVideos),
  exportHtml: (input) => invoke(IPC_CHANNELS.exportHtml, input),
  exportVideo: input => invoke(IPC_CHANNELS.exportVideo, input),
  sampleRegionFrames: input => invoke(IPC_CHANNELS.sampleRegionFrames, input),
  cancelVideoExport: requestId => invoke(IPC_CHANNELS.cancelVideoExport, requestId),
  onVideoExportProgress: handler => {
    const receive = (_event: Electron.IpcRendererEvent, value: VideoExportProgress) => handler(value)
    ipcRenderer.on(IPC_CHANNELS.videoExportProgress, receive)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.videoExportProgress, receive)
  },
  onHtmlBuildStarted: handler => {
    const receive = (_event: Electron.IpcRendererEvent, value: { documentId: string; requestId: string }) => handler(value)
    ipcRenderer.on(IPC_CHANNELS.htmlBuildStarted, receive)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.htmlBuildStarted, receive)
  },
  cancelHtmlBuild: requestId => invoke(IPC_CHANNELS.cancelHtmlBuild, requestId),
  exportWebPackage: (input) => invoke(IPC_CHANNELS.exportWebPackage, input),
  exportBinary: (input) => invoke(IPC_CHANNELS.exportBinary, input),
  exportPdf: (input) => invoke(IPC_CHANNELS.exportPdf, input),
  cancelPdfExport: input => invoke(IPC_CHANNELS.cancelPdfExport, input),
  onPdfExportPrepared: handler => {
    const listener = (_event: Electron.IpcRendererEvent, input: unknown) => {
      if (input && typeof input === 'object' && 'requestId' in input && typeof input.requestId === 'string') handler({ requestId: input.requestId })
    }
    ipcRenderer.on(IPC_CHANNELS.pdfExportPrepared, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.pdfExportPrepared, listener)
  },
  setPreviewNetworkPolicy: (input) => invoke(IPC_CHANNELS.setPreviewNetworkPolicy, {
    ...input,
    documentToken: requirePreviewNetworkDocumentToken(),
  }),
  releasePreviewNetworkPolicy: (input) => invoke(
    IPC_CHANNELS.releasePreviewNetworkPolicy,
    {
      ...input,
      documentToken: requirePreviewNetworkDocumentToken(),
    },
  ),
  setDirtyState: (dirty) => invoke(IPC_CHANNELS.dirtyState, dirty),
  editorClipboard: command => invoke(IPC_CHANNELS.editorClipboard, command),
  launchFiles: input => invoke(IPC_CHANNELS.launchFiles, input),
  onLaunchFilesChanged: handler => {
    const listener = () => handler()
    ipcRenderer.on(IPC_CHANNELS.launchFilesChanged, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.launchFilesChanged, listener)
  },
  onRequestFocusDocument: handler => {
    const listener = (_event: Electron.IpcRendererEvent, id: unknown) => { if (typeof id === 'string' && id.length > 0 && id.length <= 512) handler(id) }
    ipcRenderer.on(IPC_CHANNELS.requestFocusDocument, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.requestFocusDocument, listener)
  },
  onRequestSave: (handler) => {
    if (typeof handler !== 'function') {
      throw new TypeError('保存请求处理器必须是函数。')
    }

    const listener = (): void => {
      try {
        handler()
      } catch (error) {
        console.error('执行保存请求失败', error)
      }
    }
    ipcRenderer.on(IPC_CHANNELS.requestSave, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.requestSave, listener)
    }
  },
  onRequestPrepareDocumentInput: handler => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: unknown, documentId: unknown) => {
      if (typeof requestId !== 'string' || typeof documentId !== 'string') return
      void Promise.resolve().then(() => handler(documentId)).then(
        () => ipcRenderer.send(IPC_CHANNELS.prepareDocumentInputResult, requestId, true),
        error => ipcRenderer.send(IPC_CHANNELS.prepareDocumentInputResult, requestId, false, error instanceof Error ? error.message : String(error)),
      )
    }
    ipcRenderer.on(IPC_CHANNELS.requestPrepareDocumentInput, listener)
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.requestPrepareDocumentInput, listener) }
  },
  onRequestCaptureMediaCopy: handler => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: unknown, input: unknown) => {
      if (typeof requestId !== 'string' || !input || typeof input !== 'object') return
      const { source, kind } = input as { source?: unknown; kind?: unknown }
      if (typeof source !== 'string' || kind !== 'file' && kind !== 'directory') return
      void Promise.resolve().then(() => handler(source, kind)).then(
        drafts => ipcRenderer.send(IPC_CHANNELS.captureMediaCopyResult, requestId, true, drafts),
        error => ipcRenderer.send(IPC_CHANNELS.captureMediaCopyResult, requestId, false, error instanceof Error ? error.message : String(error)),
      )
    }
    ipcRenderer.on(IPC_CHANNELS.requestCaptureMediaCopy, listener)
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.requestCaptureMediaCopy, listener) }
  },
  onRequestRenderOffice: projectionReceiver<OfficeProjectionRequest>(IPC_CHANNELS.requestRenderOffice, IPC_CHANNELS.renderOfficeResult),
  onMediaArtifactBindingChanged: handler => {
    const listener = (_event: Electron.IpcRendererEvent, change: import('../shared/workbench/mediaFiles').MediaArtifactBindingChanged) => handler(change)
    ipcRenderer.on(IPC_CHANNELS.mediaArtifactBindingChanged, listener)
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.mediaArtifactBindingChanged, listener) }
  },
  onRequestPreserveAndClose: handler => {
    if (typeof handler !== 'function') throw new TypeError('关闭前恢复稿处理器必须是函数。')
    const listener = (_event: Electron.IpcRendererEvent, requestId: unknown, ids: unknown, finalizeInputs: unknown) => {
      if (typeof requestId !== 'string' || ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))) return
      void Promise.resolve().then(() => handler(ids as string[] | undefined, finalizeInputs === true)).then(result => {
        const ready = result === true || typeof result === 'object' && result.ready === true
        const suggestedDirectory = typeof result === 'object' ? result.suggestedDirectory : undefined
        ipcRenderer.send(IPC_CHANNELS.preserveAndCloseResult, requestId, ready, suggestedDirectory, typeof result === 'object' && result.dirty === true)
      }, () => ipcRenderer.send(IPC_CHANNELS.preserveAndCloseResult, requestId, false))
    }
    ipcRenderer.on(IPC_CHANNELS.requestPreserveAndClose, listener)
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.requestPreserveAndClose, listener) }
  },
  onRequestSaveAndClose: (handler) => {
    if (typeof handler !== 'function') {
      throw new TypeError('关闭前保存处理器必须是函数。')
    }

    const listener = (_event: Electron.IpcRendererEvent, requestId: unknown, ids: unknown, finalizeInputs: unknown): void => {
      if (typeof requestId !== 'string' || ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))) return
      void Promise.resolve()
        .then(() => handler(ids as string[] | undefined, finalizeInputs === true))
        .then((result) => {
          const ready = result === true || typeof result === 'object' && result.ready === true
          ipcRenderer.send(IPC_CHANNELS.saveAndCloseResult, requestId, ready, typeof result === 'object' ? result.suggestedDirectory : undefined, typeof result === 'object' && result.dirty === true)
        })
        .catch((error) => {
          console.error('执行关闭前保存失败', error)
          ipcRenderer.send(IPC_CHANNELS.saveAndCloseResult, requestId, false)
        })
    }
    ipcRenderer.on(IPC_CHANNELS.requestSaveAndClose, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.requestSaveAndClose, listener)
    }
  },
  onRequestDiscardAndClose: handler => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: unknown, ids: unknown) => {
      if (typeof requestId !== 'string' || ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))) return
      void Promise.resolve().then(() => handler(ids as string[] | undefined)).then(
        ready => ipcRenderer.send(IPC_CHANNELS.discardAndCloseResult, requestId, ready === true),
        () => ipcRenderer.send(IPC_CHANNELS.discardAndCloseResult, requestId, false))
    }
    ipcRenderer.on(IPC_CHANNELS.requestDiscardAndClose, listener)
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.requestDiscardAndClose, listener) }
  },
  onRequestResumeClose: handler => {
    const listener = (_event: Electron.IpcRendererEvent, ids: unknown) => {
      if (ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))) return
      handler(ids as string[] | undefined)
    }
    ipcRenderer.on(IPC_CHANNELS.requestResumeClose, listener)
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.requestResumeClose, listener) }
  },
  reportDiagnostic: (input) => invoke(IPC_CHANNELS.reportDiagnostic, input),
  exportDiagnostics: () => invoke(IPC_CHANNELS.exportDiagnostics),
})

contextBridge.exposeInMainWorld('desktopAPI', desktopAPI)
if (process.env.COURSEWARE_E2E_BACKGROUND === '1') {
  contextBridge.exposeInMainWorld('__COURSEWARE_E2E_BACKGROUND__', true)
}
