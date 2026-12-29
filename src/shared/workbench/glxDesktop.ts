import type { DocumentSnapshot, DocumentSnapshotHead } from './document'
import type { RecentProjectEntry } from '../ipcTypes'
import type { GlxTransferRequest } from '../../core/v2/glxTransfer'
import type { GlxImageChange } from './glxImageDisplay'
import type { GlxExternalCommand, GlxExternalResult } from './glxExternal'
import type { GlxDeliveryRequest, GlxDeliveryReceipt } from './glxDelivery'
import { z } from 'zod'
import { id, sourcePath, type BackgroundScope, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { GlxOfficeData } from './glxOffice'
import type { ScheduleKey } from './embeddedWorkbook'
import type { ScheduleBinding } from '../../core/v2/guolingLinkage'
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

const locator = z.string().regex(/^#[^\s#]+$/)
const posterLocators = z.union([
  z.strictObject({ date: locator, badge: locator }),
  z.strictObject({ date: locator, remaining: locator }),
])
const original = { id, bytes: z.custom<Uint8Array>(value => value instanceof Uint8Array) }
const targetPath = sourcePath.regex(/\.html?$/i)
const scheduleKey = { sheet: id, keyColumn: id, keyValue: id }
const posterTarget = { targetPath, locators: posterLocators }
const identity = { documentId: id, epoch: id, projectId: id }

/** Only the host receives the originals. The handoff describes their approved use. */
export const posterAssemblySchema = z.strictObject({
  candidate: z.strictObject({
    stage: z.literal('candidate'), ...identity, ...posterTarget, ...scheduleKey,
    expectedRevision: z.string().regex(/^r\d+$/), scheduleSourceId: id, artworkSourceId: id,
    inputVersion: id, savedClaim: z.literal(false),
  }),
  page: z.strictObject({
    ...posterTarget, title: id, width: z.number().positive(), height: z.number().positive(),
    source: z.string(), before: z.string().optional(),
  }),
  materials: z.strictObject({
    schedule: z.strictObject({ ...original, ...scheduleKey, path: sourcePath.regex(/\.xlsx$/i) }),
    artwork: z.strictObject({ ...original, path: sourcePath.regex(/\.png$/i) }),
  }),
})
export type PosterAssembly = z.infer<typeof posterAssemblySchema>
export type PosterReceipt = Pick<PosterAssembly['candidate'],
  'documentId' | 'epoch' | 'projectId' | 'targetPath' | 'locators' | 'sheet' | 'keyColumn' | 'keyValue'> & {
  stage: 'receipt'
  schedulePath: string
  artworkPath: string
  artworkVersion: string
  appliedRevision: string
  savedPath: string | null
  savedRevision: string | null
  linksReadable: boolean
  targetReadable: boolean
  expected?: { date: string; remaining?: string }
  exportedRevision: string | null
  exportedStandalonePath: string | null
  openedOffline: boolean
}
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
  | { type: 'media-source'; path: string }
  | { type: 'media-chunk'; path: string; index: number }
  | { type: 'office'; action: 'office.inspect' | 'office.edit'; input: unknown }
  | { type: 'project'; operations: ProjectEditInput['operations']; headOnly?: boolean }
  | { type: 'source'; path: string; source: string; range?: { from: number; to: number }; edit?: GlxSourceEdit; headOnly?: boolean }
  | { type: 'sources'; changes: GlxSourceChange[]; operations?: ProjectEditInput['operations'] }
  | { type: 'image'; pageId: string; blockId?: string; change: GlxImageChange
      stateId?: string; point?: { x: number; y: number }; autoPlace?: boolean; replaceShared?: boolean }
  | { type: 'bindings'; bindings: ProjectData['bindings']; change?: { path: string; before: string; after: string } }
  | { type: 'bind-schedule'; path: string; bytes: Uint8Array; source: ScheduleKey; targets: ScheduleBinding[] }
  | { type: 'assemble-poster'; assembly: PosterAssembly }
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
  T extends { type: 'source' | 'project'; headOnly: true } ? DocumentSnapshotHead :
  T extends { type: 'recent-projects' } ? RecentProjectEntry[] :
  T extends { type: 'pick-original' } ? string | null :
  T extends { type: 'open' } ? DocumentSnapshot | 'locked' :
  T extends { type: 'preview' } ? string :
  T extends { type: 'media-source' } ? { url: string; mimeType: string; size: number; chunkSize: number } :
  T extends { type: 'media-chunk' } ? Uint8Array :
  T extends { type: 'transfer-source' } ? GlxTransferSnapshot :
  T extends { type: 'protection' } ? boolean :
  T extends { type: 'office' } ? GlxOfficeData :
  T extends { type: 'bind-schedule' } ? { revision: number; notices: string[] } :
  T extends { type: 'assemble-poster' } ? { receipt: PosterReceipt } :
  T extends { type: 'external' } ? GlxExternalResult :
  T extends { type: 'deliver' } ? GlxDeliveryReceipt | null :
  T extends { type: 'materials' } ? (DocumentSnapshot & { skipped?: string[] }) | null :
  T extends { type: 'import' | 'insert' | 'add-page' } ? DocumentSnapshot | null :
  DocumentSnapshot

export type GlxDesktopAPI = <T extends GlxDesktopRequest>(input: T) => Promise<GlxDesktopResponse<T>>
