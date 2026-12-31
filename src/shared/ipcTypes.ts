import type { MaterialRequest, MaterialRecordV1 } from './materialContract'
import type { VideoExportProgress, VideoExportRequest, VideoExportResult } from './workbench/videoExport'
import type { originalImageExtensions } from './document/fileResourceMime'
import type { SaveDirectoryContext } from './workbench/desktop'
import type { OfficeDocumentSnapshot } from './workbench/officeDocument'
import type { OfficeView } from '../core/office/linkage/model'

export interface OpenBinaryFileResult {
  path: string
  name: string
  bytes: Uint8Array
}

export interface LegacyPptImportResult { name: string; bytes: Uint8Array }

/** One adopted document and its requested crop. No project graph or file access. */
export interface OfficeProjectionRequest { snapshot: OfficeDocumentSnapshot; view: OfficeView }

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

export interface PreviewNetworkPolicyInput {
  leaseId: string
  connectOrigins: string[]
  remoteAssetUrls: string[]
}

export type EditorClipboardCommand = 'cut' | 'copy' | 'paste' | 'paste-plain'
export type CaptureObservationInput = { x: number; y: number; width: number; height: number }

export interface DesktopAPI {
  launchFiles?(input: { type: 'list' } | { type: 'ack'; id: string }): Promise<Array<{ id: string; path: string }>>
  onLaunchFilesChanged?(handler: () => void): () => void
  editorClipboard?(command: EditorClipboardCommand): Promise<void>
  imageResults?: import('./workbench/imageResultsDesktop').ImageResultsDesktopAPI
  attachments?: import('./workbench/attachmentsDesktop').AttachmentsDesktopAPI
  execution?: import('./workbench/executionDesktop').ExecutionDesktopAPI
  workflowLibrary?: import('./workbench/workflowLibrary').WorkflowLibraryAPI
  externalMcp?: import('./workbench/external').ExternalMcpAPI
  executionSettings?: import('./workbench/executionSettingsDesktop').ExecutionSettingsAPI
    & import('./workbench/speechSettings').LocalSpeechSettingsAPI
  pixabaySettings?: import('./workbench/pixabaySettingsDesktop').PixabaySettingsAPI
  workspaceFiles?: import('./workbench/workspaceFiles').WorkspaceFilesAPI
  studioFiles?: import('./workbench/studioFiles').StudioFilesAPI
  pickWorkspaceFile?(): Promise<string | null>
  glx?: import('./workbench/glxDesktop').GlxDesktopAPI
  skillCatalog?: import('./workbench/skillCatalogDesktop').SkillCatalogAPI
  officeDocument?(input: import('./workbench/officeDocument').OfficeDocumentRequest): Promise<import('./workbench/officeDocument').OfficeDocumentSnapshot | undefined>
  xlsxTrialSeries?(input: import('./workbench/xlsxTrialSeries').XlsxTrialRequest): Promise<import('./workbench/xlsxTrialSeries').XlsxTrialSeries>
  getPathForFile?(file: File): string
  embeddedWorkbook?(input: import('./workbench/embeddedWorkbook').EmbeddedWorkbookRequest): Promise<import('./workbench/embeddedWorkbook').EmbeddedWorkbookResult>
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
  materials(input: MaterialRequest): Promise<MaterialRecordV1[]>
  selectImage(): Promise<SelectedImageResult | null>
  selectImages(): Promise<SelectedFileBatch<SelectedImageBatchFile> | null>
  selectAudio(): Promise<SelectedMediaResult | null>
  selectAudios(): Promise<SelectedFileBatch<SelectedMediaBatchFile> | null>
  selectVideo(): Promise<SelectedMediaResult | null>
  selectVideos(): Promise<SelectedFileBatch<SelectedMediaBatchFile> | null>
  onHtmlBuildStarted?(handler: (input: { documentId: string; requestId: string }) => void): () => void
  cancelHtmlBuild?(requestId: string): Promise<void>
  exportVideo?(input: VideoExportRequest): Promise<VideoExportResult | null>
  sampleRegionFrames?(input: import('./workbench/visualRegion').RegionFrameRequest): Promise<import('./workbench/visualRegion').RegionFrameResult>
  cancelVideoExport?(requestId: string): Promise<void>
  onVideoExportProgress?(handler: (update: VideoExportProgress) => void): () => void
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
  exportBinary(input: {
    suggestedName: string
    extension: 'pptx' | 'json' | 'docx' | 'webm' | 'vtt' | 'csv' | 'zip' | typeof originalImageExtensions[number]
    bytes: Uint8Array
    projectPath?: string
  }): Promise<{ path: string } | null>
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
  setDirtyState(dirty: boolean): Promise<void>
  onRequestSave(handler: () => void): () => void
  onRequestFocusDocument?(handler: (documentId: string) => void): () => void
  onRequestPrepareDocumentInput?(handler: (documentId: string) => Promise<void>): () => void
  onRequestRenderOffice?(handler: (input: OfficeProjectionRequest) => Promise<string>): () => void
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
  requestPrepareDocumentInput: 'document-input:prepare-request',
  prepareDocumentInputResult: 'document-input:prepare-result',
  requestRenderOffice: 'embedded-office:render-request',
  renderOfficeResult: 'embedded-office:render-result',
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
