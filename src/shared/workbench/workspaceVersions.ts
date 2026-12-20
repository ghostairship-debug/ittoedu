import { z } from 'zod'
import { documentRelativePathSchema } from '../document/resources'
import type { EmbeddedWorkbookOrigin } from '../contracts/component-platform/project'
import type { OfficeFieldParagraph } from './officeFields'
import type { WorkspaceCourseDiff } from './workspaceCourseDiff'

const id = z.string().min(1).max(256)
const entryIds = z.array(id).min(1)
const gitId = z.string().regex(/^[0-9a-f]{40}$/)
const commit = gitId
const versionSelection = { commit, paths: z.array(documentRelativePathSchema).min(1).optional() }
export const workspaceVersionsRequestSchema = z.object({
  type: z.literal('workspace-versions'),
  workspaceId: id,
  request: z.discriminatedUnion('action', [
    z.object({ action: z.literal('list'), entryIds: entryIds.optional() }).strict(),
    z.object({ action: z.literal('disk'), commit }).strict(),
    z.strictObject({ action: z.literal('sources'), commit }),
    z.object({ action: z.literal('create'), name: z.string().trim().min(1).max(200).regex(/^[^\r\n\0]+$/),
      entryIds, includeSources: z.boolean().optional() }).strict(),
    z.object({ action: z.literal('read'), commit, diskBlob: gitId.optional(), path: documentRelativePathSchema }).strict(),
    z.strictObject({ action: z.literal('office-base'), path: documentRelativePathSchema.refine(name => /\.(docx|pptx)$/i.test(name)),
      version: z.string().regex(/^[0-9a-f]{64}$/) }),
    z.object({ action: z.literal('text'), commit, diskBlob: gitId.optional(), path: documentRelativePathSchema.refine(name => /\.(docx|pptx)$/i.test(name)) }).strict(),
    z.object({ action: z.literal('course-diff'), before: commit, after: z.union([commit, z.strictObject({ diskBlob: gitId })]),
      path: documentRelativePathSchema.refine(name => /\.(glx|design\.json)$/i.test(name)) }).strict(),
    z.strictObject({ action: z.literal('restore'), ...versionSelection }),
    z.strictObject({ action: z.literal('archive'), ...versionSelection }),
  ]),
}).strict()

export type WorkspaceVersionsRequest = z.infer<typeof workspaceVersionsRequestSchema>
export interface WorkspaceVersionFile { path: string; bytes: number; blob: string }
/** A read of the selected version's paths on disk. No new commit is made. */
export interface WorkspaceDiskVersion {
  files: WorkspaceVersionFile[]
  missing: string[]
  unavailable: { path: string; message: string }[]
}
/** Compare the adopted source to the copy saved in this commit. Local edits
 * are independent: an embedded copy can differ even if its source is the same. */
export interface WorkspaceVersionRelation {
  destination: string
  source: string
  embedded?: EmbeddedWorkbookOrigin
  mode: 'live' | 'manual' | 'pinned'
  state: 'same' | 'different' | 'missing' | 'pinned' | 'unknown'
  locallyEdited: boolean
  locations: string[]
  commit?: string
  missing?: string[]
}
export interface WorkspaceVersionSources { relations: WorkspaceVersionRelation[]; skipped: string[] }
export interface WorkspaceVersion {
  commit: string
  name: string
  createdAt: string
  files: WorkspaceVersionFile[]
}
export interface WorkspaceVersionRestore { directory: string; entryId: string; paths: string[]; errors: string[] }
interface VersionsResponse {
  sources: WorkspaceVersionSources
  disk: WorkspaceDiskVersion
  'course-diff': WorkspaceCourseDiff
  text: OfficeFieldParagraph[]
  list: { versions: WorkspaceVersion[] }
  create: WorkspaceVersion
  read: { path: string; bytes: Uint8Array }
  'office-base': Uint8Array | null
  restore: WorkspaceVersionRestore
  archive: { bytes: Uint8Array; suggestedName: string }
}
export type WorkspaceVersionsResponse<T extends WorkspaceVersionsRequest> = VersionsResponse[T['request']['action']]
