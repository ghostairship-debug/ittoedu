import type { MaterialRequest, MaterialRecordV1 } from './materialContract'
import type { originalImageExtensions } from './document/fileResourceMime'
import type { DynamicAdmissionRequest, DynamicAdmissionResult } from './dynamicAdmissionContract'
import type { SaveDirectoryContext } from './workbench/desktop'
import type { SpatialViewportRequest, SpatialViewportCapture } from './workbench/spatialViewport'
import type { OfficeDocumentSnapshot } from './workbench/officeDocument'
import type { OfficeView } from './contracts/component-platform/project'
import type {
  ComponentCatalogPackageFile,
  ComponentCatalogSnapshot,
} from './componentCatalog'

export interface OpenBinaryFileResult {
  path: string
  name: string
  bytes: Uint8Array
}

export interface LegacyPptImportResult { name: string; bytes: Uint8Array }

/** One adopted document and its requested crop. No project graph or file access. */
export interface OfficeProjectionRequest { snapshot: OfficeDocumentSnapshot; view: OfficeView }

export interface OpenProjectFileResult extends OpenBinaryFileResult {
  /** Opaque, process-local acknowledgement for one project-open attempt. */
  confirmationId: string
}

export interface ConfirmProjectOpenInput {
  confirmationId: string
}

export interface SaveBinaryFileInput {
  suggestedDirectory?: string
  path?: string
  suggestedName: string
  bytes: Uint8Array
}

export interface SaveBinaryFileResult {
  path: string
}

export type PreserveAndCloseResult = boolean | { ready: boolean; dirty?: boolean; suggestedDirectory?: SaveDirectoryContext }

export interface SelectedImageResult extends OpenBinaryFileResult {
  mimeType: string
}

export interface SelectedMediaResult extends OpenBinaryFileResult {
  mimeType: string
}

export interface BatchFileDigest {
  /** SHA-256 of the exact selected bytes, encoded as lowercase hexadecimal. */
  sha256: string
}

export type SelectedBinaryBatchFile = OpenBinaryFileResult & BatchFileDigest
export type SelectedImageBatchFile = SelectedImageResult & BatchFileDigest
export type SelectedMediaBatchFile = SelectedMediaResult & BatchFileDigest

export interface BatchFileRejection {
  path: string
  name: string
  code: string
  title: string
  message: string
  suggestion: string
}

/**
 * A cancelled system dialog returns `null`. Once the user confirms a selection,
 * every path is represented exactly once in either `accepted` or `rejected`.
 */
export interface SelectedFileBatch<T extends OpenBinaryFileResult> {
  selectedCount: number
  acceptedByteLength: number
  accepted: T[]
  rejected: BatchFileRejection[]
}

export interface RecentProjectEntry {
  path: string
  name: string
  lastOpenedAt: number
}

export interface RecoveryProjectInput {
  projectName: string
  projectPath?: string
  bytes: Uint8Array
}

export interface RecoveryProjectResult extends RecoveryProjectInput {
  savedAt: number
}

export interface PreviewNetworkPolicyInput {
  leaseId: string
  connectOrigins: string[]
  remoteAssetUrls: string[]
}

export interface ComponentBootstrapInput {
  resourceSources?: readonly { url: string; usage: 'image' | 'media' | 'stylesheet' | 'font' }[]
  leaseId: string
  html: string
  connectOrigins?: string[]
  remoteAssetUrls?: string[]
}
export interface ComponentBootstrapLease { leaseId: string; url: string }

export type EditorClipboardCommand = 'cut' | 'copy' | 'paste' | 'paste-plain'
export interface CourseObjectClipboardRequest {
  command: 'cut' | 'copy'
  requestId: string
}
export const COURSE_OBJECT_CLIPBOARD_COMMAND_EVENT = 'guoling:course-object-clipboard-command'

export type CaptureObservationInput = { x: number; y: number; width: number; height: number } | {
  kind: 'published'; published: import('./contracts/component-platform/published').PublishedCourseV3;
  surfaceId: string; stateId?: string | null; instanceId?: string; spatialFrameId?: string;
  staticExport?: true;
}

export interface DesktopAPI {
  launchFiles?(input: { type: 'list' } | { type: 'ack'; id: string }): Promise<Array<{ id: string; path: string }>>
  onLaunchFilesChanged?(handler: () => void): () => void
  editorClipboard?(command: EditorClipboardCommand | CourseObjectClipboardRequest): Promise<void>
  htmlImport?: import('./workbench/htmlImportDesktop').HtmlImportDesktopAPI
  flowImport?: import('./workbench/flowImportDesktop').FlowImportDesktopAPI
  imageResults?: import('./workbench/imageResultsDesktop').ImageResultsDesktopAPI
  attachments?: import('./workbench/attachmentsDesktop').AttachmentsDesktopAPI
  execution?: import('./workbench/executionDesktop').ExecutionDesktopAPI
  /** M15 renderer host publishes only already validated live authoring hits. Never model input. */
  publishDynamicContentTargets?(input: import('./workbench/dynamicContentTargets').DynamicContentTargetsPublication): Promise<boolean>
  externalMcp?: import('./workbench/external').ExternalMcpAPI
  executionSettings?: import('./workbench/executionSettingsDesktop').ExecutionSettingsAPI
  pixabaySettings?: import('./workbench/pixabaySettingsDesktop').PixabaySettingsAPI
  workspaceFiles?: import('./workbench/workspaceFiles').WorkspaceFilesAPI
  skillCatalog?: import('./workbench/skillCatalogDesktop').SkillCatalogAPI
  officeDocument?(input: import('./workbench/officeDocument').OfficeDocumentRequest): Promise<import('./workbench/officeDocument').OfficeDocumentSnapshot | undefined>
  xlsxTrialSeries?(input: import('./workbench/xlsxTrialSeries').XlsxTrialRequest): Promise<import('./workbench/xlsxTrialSeries').XlsxTrialSeries>
  getPathForFile?(file: File): string
  embeddedWorkbook?(input: import('./workbench/embeddedWorkbook').EmbeddedWorkbookRequest): Promise<import('./workbench/embeddedWorkbook').EmbeddedWorkbookResult>
  embeddedProgram?: (input: import('./workbench/embeddedProgramFiles').EmbeddedProgramInput) =>
    ReturnType<import('./workbench/embeddedProgramFiles').EmbeddedProgramRunner>
  extractWorkbook?(input: { name: string; bytes: Uint8Array }): Promise<boolean>
  embeddedOffice?(input: import('./workbench/embeddedOffice').EmbeddedOfficeRequest): Promise<import('./workbench/embeddedOffice').EmbeddedOfficeSnapshot>
  extractOffice?(input: import('./workbench/embeddedOffice').ExtractOfficeRequest): Promise<boolean>
  pptxPreview?(input: import('./workbench/officePreview').PptxPreviewRequest): Promise<import('./workbench/officePreview').PptxPreviewSnapshot>
  docxPreview?(input: import('./workbench/officePreview').DocxPreviewRequest): Promise<import('./workbench/officePreview').DocxPreviewSnapshot>
  cancelDocxPreview?(input: { requestId: string }): Promise<void>
  onDocxPreviewProgress?(handler: (progress: import('./workbench/officePreview').DocxPreviewProgress) => void): () => void
  mediaFiles?(input: import('./workbench/mediaFiles').MediaFilesRequest): Promise<import('./workbench/mediaFiles').MediaFileSnapshot>
  saveFileArtifactAs?(input: import('./workbench/fileArtifactSaveAs').FileArtifactSaveAsRequest): Promise<import('./workbench/fileArtifactSaveAs').FileArtifactSaveAsResult | null>
  releaseMediaFileDraft?(binding: import('./workbench/mediaFiles').FileArtifactBinding): Promise<void>
  onWorkspaceFilesChanged?(listener: (event: import('./workbench/workspaceFiles').WorkspaceFilesChange) => void): () => void
  documents?: import('./workbench/desktop').DocumentHostAPI
  lessonMaterials?: import('./lessonMaterialDesktop').LessonMaterialDesktopAPI
  lessonFiles?: import('./lessonDocumentDesktop').LessonDocumentDesktopAPI
  lesson?(input: import('./lessonDesktopContract').LessonDesktopRequest): Promise<import('./lessonDesktopContract').LessonDesktopResult>
  legacyPpt(input: { operation: 'select' | 'select-presentation' | 'cancel' }): Promise<LegacyPptImportResult | null>
  buildPptxImport?(input: import('./workbench/pptxImport').PptxImportBuildInput): Promise<import('./workbench/pptxImport').PptxImportBuildResult>
  cancelPptxImport?(input: { requestId: string }): Promise<boolean>
  captureAuthoringObservation?(input: CaptureObservationInput): Promise<{ dataUrl: string; capturedAt: number; width: number; height: number }>
  buildFrozenDelivery?(input: import('./workbench/frozenDelivery').FrozenDeliveryBuildInput): Promise<import('./workbench/frozenDelivery').BuiltComponentDelivery>
  cancelFrozenDelivery?(input: { requestId: string }): Promise<boolean>
  dynamicAdmission?(input: DynamicAdmissionRequest): Promise<DynamicAdmissionResult>
  materials(input: MaterialRequest): Promise<MaterialRecordV1[]>
  openProject(): Promise<OpenProjectFileResult | null>
  compileComponent(input: import('../core/components/compilation/types').ComponentCompilationInput): Promise<import('../core/components/compilation/types').ComponentCompilationResult>
  listRecentProjects(): Promise<RecentProjectEntry[]>
  openRecentProject(input: { path: string }): Promise<OpenProjectFileResult>
  confirmProjectOpen(input: ConfirmProjectOpenInput): Promise<void>
  saveProject(input: SaveBinaryFileInput): Promise<SaveBinaryFileResult | null>
  writeRecoveryProject(input: RecoveryProjectInput): Promise<void>
  readRecoveryProject(): Promise<RecoveryProjectResult | null>
  clearRecoveryProject(): Promise<void>
  selectImage(): Promise<SelectedImageResult | null>
  selectImages(): Promise<SelectedFileBatch<SelectedImageBatchFile> | null>
  selectAudio(): Promise<SelectedMediaResult | null>
  selectAudios(): Promise<SelectedFileBatch<SelectedMediaBatchFile> | null>
  selectVideo(): Promise<SelectedMediaResult | null>
  selectVideos(): Promise<SelectedFileBatch<SelectedMediaBatchFile> | null>
  selectComponentPackage(): Promise<OpenBinaryFileResult | null>
  selectComponentPackages(): Promise<SelectedFileBatch<SelectedBinaryBatchFile> | null>
  loadComponentCatalog(): Promise<ComponentCatalogSnapshot>
  selectComponentCatalogSource(): Promise<ComponentCatalogSnapshot | null>
  setComponentCatalogSourceTrust(input: {
    sourceId: string
    trust: 'trusted' | 'prompt'
  }): Promise<ComponentCatalogSnapshot>
  readComponentCatalogPackage(input: {
    sourceId: string
    packageId: string
    version: string
  }): Promise<ComponentCatalogPackageFile>
  installComponentLibraryEntry(input: { bytes: Uint8Array }): Promise<ComponentCatalogSnapshot>
  deleteComponentCatalogPackage(input: { sourceId: string; packageId: string; version: string }): Promise<ComponentCatalogSnapshot>
  /** Deletes one HTML component of the managed library (“我的资产库”). */
  deleteComponentCatalogHtmlComponent?(input: {
    sourceId: string
    entry: string
  }): Promise<ComponentCatalogSnapshot>
  onHtmlBuildStarted?(handler: (input: { documentId: string; requestId: string }) => void): () => void
  cancelHtmlBuild?(requestId: string): Promise<void>
  exportHtml(input: {
    suggestedName: string
    html: string
    projectPath?: string
  } | import('./workbench/htmlDocumentExport').HtmlDocumentExportRequest): Promise<{ path: string; warning?: string } | null>
  exportWebPackage(input: {
    suggestedName: string
    bytes: Uint8Array
    projectPath?: string
  }): Promise<{ path: string } | null>
  peekProjectArchive(input: { path: string }): Promise<OpenBinaryFileResult | null>
  exportBinary(input: {
    suggestedName: string
    extension: 'pptx' | 'json' | 'docx' | 'h5component' | 'webm' | 'vtt' | 'csv' | 'zip' | typeof originalImageExtensions[number]
    bytes: Uint8Array
    projectPath?: string
  }): Promise<{ path: string } | null>
  onDocumentExportBuildRequest?(handler: (request: import('./workbench/toolPorts').ExportBuildRequest) => void): () => void
  sendDocumentExportBuildReply?(reply: import('./workbench/toolPorts').ExportBuildReply): void
  onDocumentExportBuildCancel?(handler: (cancel: import('./workbench/toolPorts').ExportBuildCancel) => void): () => void
  sendDocumentExportBuildProgress?(progress: import('./workbench/toolPorts').ExportBuildProgress): void
  exportPdf(input: {
    suggestedName: string
    html: string
    projectPath?: string
    requestId?: string
  }): Promise<{ path: string } | null>
  cancelPdfExport?(input: { requestId: string }): Promise<boolean>
  onPdfExportPrepared?(handler: (input: { requestId: string }) => void): () => void
  setPreviewNetworkPolicy(input: PreviewNetworkPolicyInput): Promise<void>
  releasePreviewNetworkPolicy(input: { leaseId: string }): Promise<void>
  createComponentBootstrap?(input: ComponentBootstrapInput): Promise<ComponentBootstrapLease>
  releaseComponentBootstrap?(input: { leaseId: string }): Promise<void>
  setDirtyState(dirty: boolean): Promise<void>
  onRequestSave(handler: () => void): () => void
  onRequestFocusDocument?(handler: (documentId: string) => void): () => void
  onRequestPrepareDocumentInput?(handler: (documentId: string) => Promise<void>): () => void
  onRequestCaptureSpatialViewport?(handler: (input: SpatialViewportRequest) => Promise<SpatialViewportCapture>): () => void
  onRequestRenderOffice?(handler: (input: OfficeProjectionRequest) => Promise<string>): () => void
  onRequestRenderDesign?(handler: (bytes: Uint8Array) => Promise<string>): () => void
  onRequestCaptureMediaCopy?(handler: (source: string, kind: 'file' | 'directory') => readonly import('./workbench/mediaFiles').MediaFileDraftInput[] | Promise<readonly import('./workbench/mediaFiles').MediaFileDraftInput[]>): () => void
  onMediaArtifactBindingChanged?(handler: (change: import('./workbench/mediaFiles').MediaArtifactBindingChanged) => void): () => void
  onRequestPreserveAndClose?(handler: (documentIds?: readonly string[], finalizeInputs?: boolean) => Promise<PreserveAndCloseResult>): () => void
  onRequestSaveAndClose(handler: (documentIds?: readonly string[], finalizeInputs?: boolean) => Promise<PreserveAndCloseResult>): () => void
  onRequestDiscardAndClose?(handler: (documentIds?: readonly string[]) => Promise<boolean>): () => void
  onRequestResumeClose?(handler: (documentIds?: readonly string[]) => void): () => void
  reportDiagnostic(input: {
    source: 'renderer' | 'preview' | 'component'
    message: string
    stack?: string
    details?: Record<string, unknown>
  }): Promise<void>
  exportDiagnostics(): Promise<{ path: string } | null>
}

export const IPC_CHANNELS = {
  componentCompilation: 'component:compile',
  htmlImport: 'html-import:operate',
  flowImport: 'flow-import:read',
  imageResults: 'image-results:operate',
  imageResultsChanged: 'image-results:changed',
  externalMcp: 'external-mcp:operate',
  externalMcpUiStateRequest: 'external-mcp:ui-state-request',
  externalMcpUiStateReply: 'external-mcp:ui-state-reply',
  attachments: 'attachments:operate',
  execution: 'execution:operate',
  dynamicContentTargets: 'dynamic-content:publish-targets',
  executionEvent: 'execution:event',
  acpEvent: 'execution:acp-event',
  executionEdit: 'execution:edit',
  executionSettings: 'execution-settings:operate',
  pixabaySettings: 'pixabay-settings:operate',
  workspaceFiles: 'workspace-files:operate',
  skillCatalog: 'skills:catalog',
  officeDocument: 'office-document:operate',
  xlsxTrialSeries: 'office-document:xlsx-trial-series',
  embeddedWorkbook: 'office-document:embedded-workbook',
  embeddedProgram: 'component:embedded-program-files',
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
  lessonMaterial: 'lesson-material:operate',
  lessonDocument: 'lesson-document:operate',
  lesson: 'lesson:operate',
  materials: 'materials:operate',
  captureAuthoringObservation: 'local-agent:capture-observation',
  dynamicAdmission: 'dynamic-admission:operate',
  legacyPpt: 'ppt:resave-import',
  openProject: 'project:open',
  listRecentProjects: 'project:list-recent',
  openRecentProject: 'project:open-recent',
  confirmProjectOpen: 'project:confirm-open',
  saveProject: 'project:save',
  writeRecoveryProject: 'project:write-recovery',
  readRecoveryProject: 'project:read-recovery',
  clearRecoveryProject: 'project:clear-recovery',
  selectImage: 'asset:select-image',
  selectImages: 'asset:select-images',
  selectAudio: 'asset:select-audio',
  selectAudios: 'asset:select-audios',
  selectVideo: 'asset:select-video',
  selectVideos: 'asset:select-videos',
  selectComponent: 'component:select-package',
  selectComponents: 'component:select-packages',
  loadComponentCatalog: 'component-catalog:load',
  selectComponentCatalogSource: 'component-catalog:select-source',
  setComponentCatalogSourceTrust: 'component-catalog:set-source-trust',
  readComponentCatalogPackage: 'component-catalog:read-package',
  installComponentLibraryEntry: 'component-catalog:install-entry',
  deleteComponentCatalogPackage: 'component-catalog:delete-package',
  deleteComponentCatalogHtmlComponent: 'component-catalog:delete-html-component',
  peekProjectArchive: 'project:peek-archive',
  exportHtml: 'export:write-html',
  htmlBuildStarted: 'export:html-build-started',
  cancelHtmlBuild: 'export:cancel-html-build',
  exportWebPackage: 'export:write-web-package',
  exportBinary: 'export:write-binary',
  exportPdf: 'export:write-pdf',
  cancelPdfExport: 'export:cancel-pdf',
  pdfExportPrepared: 'export:pdf-prepared',
  documentExportBuildRequest: 'document-export:build-request',
  documentExportBuildReply: 'document-export:build-reply',
  frozenDeliveryBuild: 'document-export:frozen-build',
  frozenDeliveryCancel: 'document-export:frozen-cancel',
  pptxImportBuild: 'pptx-import:build',
  pptxImportCancel: 'pptx-import:cancel',
  documentExportBuildCancel: 'document-export:build-cancel',
  documentExportBuildProgress: 'document-export:build-progress',
  previewNetworkDocumentToken: 'preview-network:document-token',
  setPreviewNetworkPolicy: 'preview-network:set',
  releasePreviewNetworkPolicy: 'preview-network:release',
  createComponentBootstrap: 'component-bootstrap:create',
  releaseComponentBootstrap: 'component-bootstrap:release',
  dirtyState: 'app:dirty-state',
  editorClipboard: 'editor:clipboard',
  requestSave: 'app:request-save',
  launchFiles: 'app:launch-files',
  launchFilesChanged: 'app:launch-files-changed',
  requestFocusDocument: 'app:request-focus-document',
  requestPrepareDocumentInput: 'document-input:prepare-request',
  prepareDocumentInputResult: 'document-input:prepare-result',
  requestCaptureSpatialViewport: 'spatial-viewport:capture-request',
  captureSpatialViewportResult: 'spatial-viewport:capture-result',
  requestRenderOffice: 'embedded-office:render-request',
  renderOfficeResult: 'embedded-office:render-result',
  requestRenderDesign: 'embedded-design:render-request',
  renderDesignResult: 'embedded-design:render-result',
  requestCaptureMediaCopy: 'media-copy:capture-request',
  captureMediaCopyResult: 'media-copy:capture-result',
  mediaArtifactBindingChanged: 'media-file:binding-changed',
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
