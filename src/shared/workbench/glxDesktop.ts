import type { DocumentSnapshot, DocumentSnapshotHead } from './document'
import type { RecentProjectEntry } from '../ipcTypes'
import type { GlxTransferRequest } from '../../core/v2/glxTransfer'
import type { GlxImageChange } from './glxImageDisplay'
import type { GlxExternalCommand, GlxExternalResult } from './glxExternal'
import type { GlxDeliveryRequest, GlxDeliveryReceipt } from './glxDelivery'
import type { BackgroundScope, ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { GlxOfficeData } from './glxOffice'
import type { EmbeddedWorkbookOrigin } from './workbookStructureSchema'
import type { FileArtifactBinding, MediaFileDraftInput } from './mediaFiles'

export const glxImageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'svg']
export const glxImportExtensions = ['docx','xlsx','pptx','html','htm','md','markdown','txt', ...glxImageExtensions,'mp4','webm','mp3','m4a','wav','ogg']
export const canImportGlx = (name: string) => name.includes('.') && glxImportExtensions.includes(name.slice(name.lastIndexOf('.') + 1).toLowerCase())
export type GlxImportSource = { path: string; embedded?: EmbeddedWorkbookOrigin }
  | { documentId: string; epoch: string; embedded?: EmbeddedWorkbookOrigin }
  | { officeDraft: FileArtifactBinding }
  | { blankOffice: 'docx' | 'xlsx' | 'pptx' }
  | { mediaDraft: MediaFileDraftInput }

export type GlxDocumentScope = { documentId: string; epoch: string; baseRevision: number }
export type GlxSourcePlacement = { pageId: string; blockId?: string; path: string }
export type GlxSourceEdit = GlxSourcePlacement & { scope: 'one' | 'all' }
export type GlxTransferSnapshot = Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision' | 'binding' | 'dirty' | 'model'> &
  { sourceFile?: string }
export type GlxSourceChange = { path: string; before?: string; after: string
  /** Create an offline calculation for this web original in the placement transaction. */
  trial?: NonNullable<ProjectData['bindings']['trials']>[number]
  /** The new page and, for a local placement, the original block it was copied from. */
  copy?: { pageId: string; blockId?: string } }
export type GlxAction =
  | { type: 'preview'; pageId: string; path?: string; blockId?: string; editing?: boolean }
  | { type: 'office'; action: 'office.inspect' | 'office.edit'; input: unknown }
  | { type: 'project'; operations: ProjectEditInput['operations'] }
  | { type: 'source'; path: string; source: string; range?: { from: number; to: number }; edit?: GlxSourceEdit; headOnly?: boolean }
  | { type: 'sources'; changes: GlxSourceChange[]; operations?: ProjectEditInput['operations'] }
  | { type: 'image'; pageId: string; blockId?: string; change: GlxImageChange
      stateId?: string; point?: { x: number; y: number }; replaceShared?: boolean }
  | { type: 'bindings'; bindings: ProjectData['bindings']; change?: { path: string; before: string; after: string } }
  | { type: 'external'; command: GlxExternalCommand }
  | { type: 'transfer'; request: GlxTransferRequest }
  | { type: 'transfer-source'; path: string }
  | { type: 'materials'; pageId: string; stateId?: string; remove?: string[]; point?: { x: number; y: number }; libraryOnly?: boolean
      files?: File[]; workspacePaths?: string[] }
  | { type: 'insert'; replaceMedia?: boolean; pickCaptions?: boolean; pageId: string; blockId?: string; source?: GlxImportSource; background?: BackgroundScope }
  | { type: 'add-page'; pageId: string; importFile?: boolean; keepTogether?: boolean }
  | { type: 'deliver'; request: GlxDeliveryRequest }
  | { type: 'embed-office-links'; selected: string[]; directory?: string }
  | { type: 'protection' }

export type GlxDesktopRequest = { type: 'new'; title?: string }
  | { type: 'recent-projects'; forget?: string }
  | { type: 'import'; source: GlxImportSource }
  | { type: 'import-ppt'; name: string; bytes: Uint8Array }
  | { type: 'pick-original'; includeCaptions?: boolean }
  | { type: 'open'; path: string; passphrase?: string }
  | { type: 'restore'; documentId: string; passphrase: string; unbound?: boolean }
  | (GlxAction & GlxDocumentScope)

export type GlxDesktopResponse<T extends GlxDesktopRequest> =
  T extends { type: 'source'; headOnly: true } ? DocumentSnapshotHead :
  T extends { type: 'recent-projects' } ? RecentProjectEntry[] :
  T extends { type: 'pick-original' } ? string | null :
  T extends { type: 'open' } ? DocumentSnapshot | 'locked' :
  T extends { type: 'preview' } ? string :
  T extends { type: 'transfer-source' } ? GlxTransferSnapshot :
  T extends { type: 'protection' } ? boolean :
  T extends { type: 'office' } ? GlxOfficeData :
  T extends { type: 'external' } ? GlxExternalResult :
  T extends { type: 'deliver' } ? GlxDeliveryReceipt | null :
  T extends { type: 'materials' } ? (DocumentSnapshot & { skipped?: string[] }) | null :
  T extends { type: 'import' | 'insert' | 'add-page' } ? DocumentSnapshot | null :
  DocumentSnapshot

export type GlxDesktopAPI = <T extends GlxDesktopRequest>(input: T) => Promise<GlxDesktopResponse<T>>
