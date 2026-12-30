import { z } from 'zod'
import { documentRelativePathSchema } from '../document/resources'
import { normalizeWorkspacePath } from '../workspaceIdentity'
import { slideCanvasSchema } from '../slideCanvas'
import { htmlPreviewRequestSchema, type HtmlPreviewRequest, type HtmlPreviewResponse } from './htmlPreview'
import { workspaceVersionsRequestSchema, type WorkspaceVersionsRequest, type WorkspaceVersionsResponse } from './workspaceVersions'
import { workspaceLinksRequestSchema, type WorkspaceLinksRequest, type WorkspaceLinksResponse } from './workspaceLinks'
import { workspaceOfficeLinksRequestSchema, type WorkspaceOfficeLinksRequest, type WorkspaceOfficeLinksResponse } from './workspaceOfficeLinks'

export type WorkspaceEntryKind = 'file' | 'directory'
export type WorkspaceOperationStatus = 'success' | 'cancelled' | 'partial' | 'failed'
export type WorkspaceMutationKind = 'create-file' | 'mkdir' | 'rename' | 'copy' | 'move' | 'trash'

export interface RegisteredWorkspaceRoot {
  workspaceId: string
  rootEntryId: string
  resolvedPath: string
}

export interface ResolvedWorkspaceEntry {
  workspaceId: string
  entryId: string
  kind: WorkspaceEntryKind
  resolvedPath: string
}

export interface WorkspaceMediaFile {
  workspaceId: string
  entryId: string
  name: string
  mimeType: string
  bytes: Uint8Array
  mediaKind: 'image' | 'video' | 'audio'
}

/** A PowerPoint file in the workspace, read to make a new H5 presentation from it (M21). */
export interface WorkspacePptxFile {
  workspaceId: string
  entryId: string
  name: string
  bytes: Uint8Array
}

export type WorkspaceListItem =
  | { status: 'accessible'; entryId: string; name: string; kind: WorkspaceEntryKind }
  | { status: 'blocked'; name: string; reason: 'outside-workspace' | 'unsupported-entry' }

export interface WorkspaceListPage {
  entries: WorkspaceListItem[]
  nextCursor?: string
}

export interface WorkspaceItemResult {
  status: WorkspaceOperationStatus
  sourceEntryId?: string
  entryId?: string
  sourcePath?: string
  targetPath?: string
  affectedPaths: string[]
  copied?: 'disk-version' | 'current-draft'
  error?: { code: string; message: string }
}

export interface WorkspaceOperationResult {
  operationId: string
  status: WorkspaceOperationStatus
  items: WorkspaceItemResult[]
  affectedPaths: string[]
}

export interface WorkspaceMutationAction {
  operationId: string
  workspaceId: string
  kind: WorkspaceMutationKind
  /** Prior spellings are verified before the rename, while the entry is still there. */
  sources: Array<{ entryId: string; resolvedPath: string; kind: WorkspaceEntryKind; priorSpellings?: string[] }>
  /** On a partial move, only these source files actually left for the verified copy. */
  partialMoveFiles?: string[]
  target?: { workspaceId: string; directoryEntryId: string; resolvedDirectoryPath: string; resolvedPath: string }
  affectedPaths: string[]
  overwrite: boolean
  resourcePolicy?: 'copy' | 'cancel'
  sourceVersion?: 'disk' | 'current'
}


const id = z.string().min(1).max(256)
const name = z.string().min(1).max(200)
const scope = { workspaceId: id }
const mutation = { ...scope, operationId: id }
export const workspaceFilesRequestSchema = z.discriminatedUnion('type', [
  workspaceVersionsRequestSchema,
  workspaceLinksRequestSchema,
  workspaceOfficeLinksRequestSchema,
  z.object({ type: z.literal('root'), directory: z.string().min(1).max(32767) }).strict(),
  z.object({ type: z.literal('watch'), ...scope, watchId: id }).strict(),
  z.object({ type: z.literal('unwatch'), ...scope, watchId: id }).strict(),
  // The optional archive is an already prepared GLX v2 project.
  z.object({ type: z.literal('create-course'), ...mutation, targetDirectoryId: id, name, canvas: slideCanvasSchema.optional(),
    archive: z.instanceof(Uint8Array).optional() }).strict(),
  z.object({ type: z.literal('create-text'), ...mutation, targetDirectoryId: id, name }).strict(),
  z.object({ type: z.literal('import-files'), ...mutation, targetDirectoryId: id, directories: z.array(documentRelativePathSchema).optional(), files: z.array(z.object({ name: documentRelativePathSchema, bytes: z.instanceof(Uint8Array) }).strict()) }).strict(),
  z.object({ type: z.literal('list'), ...scope, directoryEntryId: id, cursor: z.string().optional(), limit: z.number().int().min(1).max(200).optional() }).strict(),
  z.object({ type: z.literal('resolve'), ...scope, entryId: id }).strict(),
  z.object({ type: z.literal('read-media'), ...scope, entryId: id }).strict(),
  z.object({ type: z.literal('read-pptx'), ...scope, entryId: id }).strict(),
  z.object({ type: z.literal('create-markdown'), ...mutation, targetDirectoryId: id, name }).strict(),
  z.object({ type: z.literal('mkdir'), ...mutation, targetDirectoryId: id, name }).strict(),
  z.object({ type: z.literal('rename'), ...mutation, sourceEntryId: id, name }).strict(),
  z.object({ type: z.literal('copy'), ...mutation, sourceEntryIds: z.array(id).min(1), targetDirectoryId: id,
    sourceVersion: z.enum(['disk', 'current']).optional(), resourcePolicy: z.enum(['copy', 'cancel']).optional() }).strict(),
  z.object({ type: z.literal('move'), ...mutation, sourceEntryIds: z.array(id).min(1), targetWorkspaceId: id.optional(), targetDirectoryId: id, resourcePolicy: z.enum(['copy', 'cancel']).optional() }).strict(),
  z.object({ type: z.literal('trash'), ...mutation, entryIds: z.array(id).min(1) }).strict(),
  z.object({ type: z.literal('reveal'), ...mutation, entryId: id }).strict(),
  // HTML preview lease/edit family (M23). It carries no workspaceId on purpose: the
  // open document session already bounds what the preview may read, and the router
  // recognises this family before the workspace-authorization branch.
  ...htmlPreviewRequestSchema.options,
])
export type WorkspaceFilesRequest = z.infer<typeof workspaceFilesRequestSchema>
export type WorkspaceFilesResponse<T extends WorkspaceFilesRequest> = T extends { type: 'root' } ? RegisteredWorkspaceRoot
  : T extends WorkspaceVersionsRequest ? WorkspaceVersionsResponse<T>
  : T extends WorkspaceLinksRequest ? WorkspaceLinksResponse<T>
  : T extends WorkspaceOfficeLinksRequest ? WorkspaceOfficeLinksResponse
  : T extends { type: 'watch' | 'unwatch' } ? { workspaceId: string; watching: boolean }
  : T extends { type: 'list' } ? WorkspaceListPage : T extends { type: 'resolve' } ? ResolvedWorkspaceEntry
  : T extends { type: 'read-media' } ? WorkspaceMediaFile : T extends { type: 'read-pptx' } ? WorkspacePptxFile
  : T extends HtmlPreviewRequest ? HtmlPreviewResponse<T> : WorkspaceOperationResult
/** Only confirmed moves inside the same workspace, in operation order. */
export type WorkspaceSourceMove = { from: string; to: string }

export function movedWorkspaceSourcePath(path: string, moves: readonly WorkspaceSourceMove[]): string | undefined {
  let next = path
  for (const { from, to } of moves) {
    const source = normalizeWorkspacePath(from), current = normalizeWorkspacePath(next)
    if (current === source || current.startsWith(source + '/')) next = to + next.slice(from.length)
  }
  return next === path ? undefined : next
}

export interface WorkspaceFilesChange {
  workspaceId: string
  /** Root-relative changed entries; absent means the watcher could not identify the affected path. */
  changedPaths?: readonly string[]
  /** The resolved base for confirmed relocations, even if the active workspace changed. */
  resolvedRoot?: string
  relocations?: readonly WorkspaceSourceMove[]
  /** Root-relative files or directories confirmed removed by a trash operation. */
  trashedPaths?: readonly string[]
}
export interface WorkspaceFilesAPI {
  subscribe?(listener: (event: WorkspaceFilesChange) => void): () => void
  <T extends WorkspaceFilesRequest>(request: T): Promise<WorkspaceFilesResponse<T>>
}
