import { z } from 'zod'
import { documentRelativePathSchema } from '../document/resources'
import { embeddedWorkbookOriginSchema, type EmbeddedWorkbookOrigin } from './workbookStructureSchema'
import type { WorkbookChanges, WorkbookStructureEdit } from './workbookStructure'
import type { OfficeWordSource } from './officeFields'

const id = z.string().min(1).max(256)
export const workspaceSourceFormat = z.enum(['xlsx', 'docx', 'pptx', 'design.json', 'html', 'image'])
export type WorkspaceSourceFormat = z.infer<typeof workspaceSourceFormat>
export function workspaceFormatMatches(path: string, format: WorkspaceSourceFormat) {
  if (format === 'image') return /\.(png|jpe?g|webp|gif|avif|svg)$/i.test(path)
  return format === 'html' ? /\.html?$/i.test(path) : path.toLowerCase().endsWith('.' + format)
}
export const workspaceSourceType = (path: string) => workspaceSourceFormat.options.find(format => workspaceFormatMatches(path, format))
export const workspaceSourceName = (path: string) => !!workspaceSourceType(path)
export const workspaceLinksRequestSchema = z.strictObject({
  type: z.literal('workspace-links'),
  workspaceId: id,
  request: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('workbooks') }),
    z.strictObject({ action: z.literal('project-workbooks'), commit: z.string().regex(/^[0-9a-f]{40}$/).optional() }),
    z.strictObject({ action: z.literal('sources'), format: workspaceSourceFormat }),
    z.strictObject({ action: z.literal('read'), path: documentRelativePathSchema, workbookFrom: z.array(z.string().min(1)).optional(),
      embedded: embeddedWorkbookOriginSchema.optional(), commit: z.string().regex(/^[0-9a-f]{40}$/).optional() }),
    z.strictObject({ action: z.literal('program'), path: documentRelativePathSchema.refine(name => workspaceFormatMatches(name, 'html')),
      includeDrafts: z.literal(true).optional(), includeOriginal: z.literal(true).optional(),
      commit: z.string().regex(/^[0-9a-f]{40}$/).optional() }),
    z.strictObject({ action: z.literal('inspect'), entryId: id }),
    z.strictObject({ action: z.literal('scope'), path: documentRelativePathSchema }),
  ]),
})
export type WorkspaceLinksRequest = z.infer<typeof workspaceLinksRequestSchema>
export interface WorkspaceOfficeSource {
  embedded?: EmbeddedWorkbookOrigin
  workbookMoves?: WorkbookStructureEdit[]
  workbookChanges?: WorkbookChanges
  path: string
  name: string
  bytes: Uint8Array
  version: string
}
export interface WorkspaceObjectTarget { projectId: string; instanceId: string }
export type WorkspaceCellTarget = { sheet: string; cell: string; version: string; embedded?: EmbeddedWorkbookOrigin }
export type WorkspaceWordTarget = { word: OfficeWordSource['target'] }
export type WorkspaceLinkTarget = WorkspaceObjectTarget | { fieldId: string } | WorkspaceCellTarget | WorkspaceWordTarget
/** Search visible ranges and explicit program inputs without enumerating cells. */
export function workbookAreas(book: { sheet: string; range?: string; read?: string[]; input?: string }) {
  const ranges = book.range ? [book.range] : []
  if (book.read) {
    if (book.input) ranges.push(book.input)
    ranges.push(...book.read)
  }
  return { sheet: book.sheet, ranges }
}
type WorkbookUse = { areas?: ReturnType<typeof workbookAreas> }
export interface WorkspaceReference extends WorkbookUse {
  embedded?: EmbeddedWorkbookOrigin
  source: string
  destination: string
  placement?: WorkspaceObjectTarget | { fieldId: string }
  origin?: WorkspaceCellTarget | WorkspaceWordTarget
  location: string
  mode: 'live' | 'manual' | 'pinned'
  state: 'current' | 'changed' | 'unavailable' | 'pinned' | 'local' | 'linked'
  commit?: string
}
export interface WorkspaceEmbeddedSource {
  id: string
  name: string
  format: WorkspaceSourceFormat
  origin?: { path: string; mode: 'live' | 'manual' | 'pinned'; commit?: string; embedded?: EmbeddedWorkbookOrigin }
  views: Array<WorkbookUse & { instanceId: string; location: string; detail: string }>
  readers: Array<WorkbookUse & { id: string; name: string; format: WorkspaceSourceFormat; location: string; fields: string[] }>
}
export interface WorkspaceLinkInspection {
  path: string
  projectId?: string
  references: WorkspaceReference[]
  internal?: WorkspaceEmbeddedSource[]
  via: Array<{ source: string; document: string; intermediate?: string[]; project: string; mode: 'live' | 'manual' }>
  skipped: string[]
}
interface LinksResponse {
  program: WorkspaceProgramSource
  read: WorkspaceOfficeSource
  workbooks: string[]
  'project-workbooks': Array<{ path: string; embedded: EmbeddedWorkbookOrigin; hint?: string }>
  sources: string[]
  inspect: WorkspaceLinkInspection
  scope: string | null
}
/** The files actually read at adoption, relative to their common directory. */
export interface WorkspaceProgramOriginal {
  entry: string
  files: Array<{ path: string; bytes: Uint8Array }>
}
export interface WorkspaceProgramSource {
  original?: WorkspaceProgramOriginal
  version: string
  paths: string[]
  unavailable?: string
  notices: string[]
}
export type WorkspaceLinksResponse<T extends WorkspaceLinksRequest> = LinksResponse[T['request']['action']]
