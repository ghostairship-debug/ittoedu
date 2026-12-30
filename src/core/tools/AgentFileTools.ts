import { z } from 'zod'
import { documentRelativePathSchema } from '../../shared/document/resources'
import type { ConversationHome } from '../../shared/workbench/conversations'
import type { ExecutionPermissionMode } from '../../shared/workbench/executionPermission'
import type { DocumentKind, DocumentModel, DocumentResources, DocumentSnapshot } from '../../shared/workbench/document'
import type { OfficeContentToolName } from './OfficeContentTools'
import type { OfficeContentInspection } from '../../shared/workbench/officeFiles'
import type { ExecutionFileContext } from '../../shared/workbench/fileContext'
import { officeFileKinds, ordinaryTools } from './ordinaryTools'
import { ToolError } from './ToolError'
import { filePatchEdit, filePatchEdits } from './textPatchMatch'
export { filePatchEdit, filePatchEdits }

export const fileReadDescription = ordinaryTools.find(tool => tool.name === 'file.read')!.description

/** Path and target reads use UTF-16 offsets. Keep a whole character even for a one-unit page. */
export function textPageEnd(text: string, offset: number, limit: number) {
  if (offset > text.length) throw new ToolError('invalid-input', '文本范围超过实际内容')
  if (/[\uDC00-\uDFFF]/u.test(text[offset] ?? '')) throw new ToolError('invalid-input', 'offset 切断了一个字符')
  let end = Math.min(offset + limit, text.length)
  if (/[\uD800-\uDBFF]/u.test(text[end - 1] ?? '') && /[\uDC00-\uDFFF]/u.test(text[end] ?? '')) end--
  return end === offset && limit > 0 ? Math.min(offset + 2, text.length) : end
}

const path = z.string().min(1).max(32767)
const htmlView = z.enum(['author', 'raw']).optional()
const version = z.string().min(1)
const content = z.string()
const paths = z.array(path).min(1)
const workspace = { source: z.literal('workspace').optional() }
const inlineImages = z.boolean().optional()
const patchFile = { ...workspace, path, expectedVersion: version.optional(), inlineImages }
const from = z.string().min(1).optional()
const prepareParent = z.boolean().optional()
// The host also creates drafts without a wire envelope during existing imports.
export const sourceDraft = z.strictObject({ ...workspace, mode: z.literal('create').optional(), kind: z.enum(['html', 'text', 'markdown']).default('text'),
  content: content.min(1), from, prepareParent })
export const namedFile = z.object({ path: path.optional(), name: z.string().min(1), kind: z.enum(['markdown', 'text', 'html', 'glx-v2']).optional(),
  prepareParent }).strict()
export function officeFileFormat(input: { kind?: string; name?: string; path?: string }) {
  const filename = (input.name ?? input.path)?.toLowerCase()
  return officeFileKinds.find(format => format === input.kind) ?? officeFileKinds.find(format => filename?.endsWith('.' + format))
}
const createFile = namedFile.extend({ ...workspace, mode: z.literal('create'), name: namedFile.shape.name.optional(), inlineImages,
  kind: z.enum([...namedFile.shape.kind.unwrap().options, ...officeFileKinds]).optional(), content: content.optional(), from })
  .superRefine((input, ctx) => {
    if (officeFileFormat(input)) {
      if (input.content || input.from) ctx.addIssue({ code: 'custom', message: '新建空白 Office 文件请省略 content 和 from，再用 office.edit 修改。' })
    } else if (input.kind === 'glx-v2' || /\.glx$/i.test(input.name ?? input.path ?? '')) {
      if (input.content || input.from) ctx.addIssue({ code: 'custom', message: '新建 GLX 请省略正文，创建后在工程内写入标准文件。' })
    } else if (input.content === undefined) ctx.addIssue({ code: 'custom', path: ['content'], message: '请提供正文。' })
  }).transform(input => ({ ...input, content: input.content ?? '' }))
export const agentFileSchemas = {
  'file.list': z.strictObject({ ...workspace, path: path.or(z.literal('').transform(() => undefined)).optional(), cursor: z.string().uuid().optional(), query: z.string().min(1).optional(), limit: z.number().int().min(1).optional() }),
  'file.open': z.object({ path }).strict(),
  'file.observe': z.object({ path, limit: z.number().int().min(1).optional() }).strict(),
  'file.versions': z.object({ path: documentRelativePathSchema }).strict(),
  'file.archive': z.object({ commit: z.string().regex(/^[0-9a-f]{40}$/), paths: z.array(documentRelativePathSchema).min(1),
    destination: documentRelativePathSchema.regex(/\.zip$/i) }).strict(),
  'file.reconcile': z.object({ path, choice: z.enum(['disk', 'local']), expectedVersion: version.nullable().optional() }).strict(),
  'file.read': z.object({ ...workspace, path, detail: z.literal('object').optional(),
    cursor: z.string().min(1).optional(), limit: z.number().int().min(1).optional(), view: htmlView,
    offset: z.number().int().nonnegative().optional().describe('从 0 开始的 UTF-16 偏移，可用 file.grep 同一视图的 offset，与 cursor 互斥。') }).strict(),
  'file.grep': z.object({ ...workspace, view: htmlView, path: path.optional(), query: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    cursor: z.string().uuid().optional(), limit: z.number().int().min(1).optional() }).strict(),
  'file.write': z.discriminatedUnion('mode', [
    createFile,
    z.strictObject({ ...patchFile, mode: z.literal('replace'), content }),
  ]),
  'file.patch': z.union([filePatchEdit.extend(patchFile), filePatchEdits.extend(patchFile)]),
  'file.mkdir': z.object({ path: path.optional(), name: z.string().min(1) }).strict(),
  'file.copy': z.object({ sources: paths, destination: path, name: z.string().min(1).optional(),
    prepareParent: prepareParent.describe('指定此项时仅复制单个文件。true 允许在工作区内创建所需的目标父目录。'),
    sourceVersion: z.enum(['disk', 'current']).optional(), flushFirst: z.boolean().optional(), resourcePolicy: z.enum(['copy', 'cancel']).optional() }).strict(),
  'file.move': z.object({ sources: paths, destination: path, resourcePolicy: z.enum(['copy', 'cancel']).optional() }).strict(),
  'file.rename': z.object({ path, name: z.string().min(1) }).strict(),
  'file.trash': z.object({ paths }).strict(),
} as const
/** Physical operations include host-only actions invoked by importers and recovery. */
export type AgentFileToolName = keyof typeof agentFileSchemas | 'file.create'
export const fileCapabilities = {
  'file.versions': 'read', 'file.archive': 'write',
  'file.list': 'read', 'file.open': 'read', 'file.observe': 'read', 'file.reconcile': 'write', 'file.create': 'write', 'file.read': 'read', 'file.grep': 'read',
  'file.write': 'write', 'file.patch': 'write', 'file.mkdir': 'write', 'file.copy': 'write', 'file.move': 'write', 'file.rename': 'write', 'file.trash': 'write',
} as const satisfies Record<AgentFileToolName, 'read' | 'write'>
export type AgentFileMutationName = { [Name in AgentFileToolName]: typeof fileCapabilities[Name] extends 'write' ? Name : never }[AgentFileToolName]
export const isAgentFileTool = (name: string): name is AgentFileToolName => Object.hasOwn(fileCapabilities, name)
export const isAgentFileMutation = (name: string): name is AgentFileMutationName => isAgentFileTool(name) && fileCapabilities[name] === 'write'
export const agentFileMutationNames: readonly AgentFileMutationName[] = Object.keys(fileCapabilities).filter(isAgentFileMutation)

export interface AgentFileContext {
  /** Resolved by the host from authorized workflow inputs, never parsed from model arguments. */
  glxDraft?: { model: DocumentModel; operations: import('../v2/projectEdit').ProjectEditInput['operations']; sourceDiagnostics?: string[]; liveWorkbook?: { path: string; filename: string } }
  runId: string
  signal?: AbortSignal
  workspaceRoot: string
  /** Canonical, host-created directory for this run's mechanical assembly only. */
  assemblyRoot?: string
  conversationHomeRoot?: string
  conversationHome?: ConversationHome
  permission: ExecutionPermissionMode
  approvedOutsideDirectory?: string
  /** Explicit, run-frozen outside read grants. These never authorize writes. */
  readOnlyRoots?: readonly string[]
  /** Prepared copy of the submitted page. Keep the model's original operation intact. */
  htmlCopy?: { source: string; notice?: string }
  /** Pack the resolved HTML after applying patches or merging a replacement. */
  inlineHtmlImages?: (filename: string, source: string) => Promise<string>
  draftResources?: DocumentResources
  /** Last source the author saw or supplied, before any concurrent edits were merged. */
  sourceBasis?: (filename: string, document?: Pick<DocumentSnapshot, 'documentId' | 'epoch'>) =>
    number | { revision: number; source: string } | { diskVersion: string; revision?: number } | undefined
  /** Single-call reference for a literal patch waiting for a human decision. */
  patchAtApproval?: { path: string; source: string }
  htmlCopyFrom?: string
  /** The ordinary web editor reads the author's work before the playback wrapper. */
  preferHtmlAuthorSource?: boolean | 'opened'
  /** Exact files explicitly bound by the user/host. Their parent directories are not granted. */
  boundPaths?: readonly string[]
  /** Exact outside paths approved for this one mutation after host preflight. */
  approvedOutsidePaths?: readonly string[]
  /** Original host call, for a single digest across file and document admission. */
  operationCall?: import('../../shared/workbench/tools').ModelToolCall
  /** Main-owned stop barrier, checked again immediately before a physical or document commit. */
  assertActive?: () => void
}
export interface AppliedTextRange {
  from: number
  to: number
  startLine: number
  endLine: number
}
export interface AgentFileOutcome {
  data: unknown
  /** Final disk edit after merging and inlining. Host only, outside the journal receipt. */
  savedHtml?: string
  /** Exact effective post-edit text for the committed write. Host only, outside the journal receipt. */
  writtenText?: string
  /** Effective post-edit coordinates (UTF-16 offsets and 1-based lines) in the committed version. Host only. */
  appliedRanges?: AppliedTextRange[]
  /** For the local review record only. Never part of the model-visible data. */
  reviewPreview?: import('../../shared/workbench/executionReview').ChangeReviewEntry['preview']
  /** Host-only event after binding an explicitly opened or newly created Office original. */
  openedOffice?: { path: string; format: typeof officeFileKinds[number]; writable: boolean }
  /** Ephemeral Office print pages. Never part of the serialized tool receipt. */
  proofImages?: { page: number; bytes: Uint8Array }[]
  opened?: { documentId: string; kind: DocumentKind; name: string; writable: boolean }
}
export type CurrentMaterial = { path: string; name: string; version: string; bytes: Uint8Array }
export type MaterialVersion = { version: string; bytes?: Uint8Array }
export interface AgentFileService {
  /** A newly opened document still supplies bytes for comparison with its original disk version. */
  readCurrentMaterial?(context: AgentFileContext, raw: string, reference: 'version'): Promise<MaterialVersion>
  /** Read the authorized working copy, including unsaved source edits, for a selected preset. */
  readCurrentMaterial?(context: AgentFileContext, raw: string,
    reference?: { fileVersion?: string; bindingVersion?: number }): Promise<CurrentMaterial>
  /** Project already authorized bytes for the same run as file.read. */
  workbookValues?(runId: string, source: { path: string; version: string; bytes: Uint8Array },
    signal?: AbortSignal): Promise<Extract<OfficeContentInspection, { format: 'xlsx' }>>
  /** Capture local dependencies of the submitted page, before a separate draft can be written. */
  pageResources?(context: AgentFileContext, page: DocumentSnapshot): Promise<DocumentResources | undefined>
  /** Resolve a page member through its current text owner, without publishing it. */
  pageSource?(context: AgentFileContext, filename: string, edit?: boolean): Promise<{ source: string; version: string }>
  releaseRun?(runId: string): void
  workspaceScripts?(context: AgentFileContext): Promise<string[]>
  captureOfficeDraftTargets?(runId: string, context: ExecutionFileContext): void
  verifyOfficeDraftTarget?(target: { path: string; fileVersion: string; bindingVersion: number }): Promise<string>
  preflightCreate(context: AgentFileContext, input: unknown): Promise<{ directory: string; outside: boolean }>
  preflightMutation(context: AgentFileContext, name: AgentFileMutationName, input: unknown): Promise<{ paths: string[]; outside: boolean }>
  execute(context: AgentFileContext, name: AgentFileToolName, input: unknown, operationId: string): Promise<AgentFileOutcome>
  preflightOffice?(context: AgentFileContext, name: OfficeContentToolName, input: unknown): Promise<{ paths: string[]; outside: boolean; writable?: boolean }>
  executeOffice?(context: AgentFileContext, name: OfficeContentToolName, input: unknown, operationId: string): Promise<AgentFileOutcome>
}
export class AgentFileOutcomeUnknown extends Error { readonly code = 'tool-outcome-unknown' }
/** A refused create preflight; this diagnostic path carries no execution permission. */
export class AgentFileMissingParent extends Error {
  constructor(message: string, readonly pendingCreationPath: string) { super(message) }
}
