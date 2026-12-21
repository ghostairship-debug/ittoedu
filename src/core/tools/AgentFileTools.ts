import { z } from 'zod'
import { documentRelativePathSchema } from '../../shared/document/resources'
import type { ConversationHome } from '../../shared/workbench/conversations'
import type { ExecutionPermissionMode } from '../../shared/workbench/executionPermission'
import type { DocumentKind, DocumentResources, DocumentSnapshot } from '../../shared/workbench/document'
import type { ModelJsonObject } from '../../shared/workbench/modelProvider'
import type { OfficeContentToolName } from './OfficeContentTools'
import type { ToolResult } from '../../shared/workbench/tools'
import type { ExecutionFileContext } from '../../shared/workbench/fileContext'
import { toolRegistrationFor } from './ToolRegistration'

export const fileReadDescription = '读取工作空间 UTF-8 当前稿，含未保存修改。正文在 data.text，整份可给 limit=64000。HTML 的 view 可用 author 读创作源码与手改，raw 读完整原文。nextCursor 传给 cursor 续页。工程内虚拟路径用 project.read。'
const path = z.string().min(1).max(32767)
const htmlView = z.enum(['author', 'raw']).optional()
const version = z.string().min(1)
const content = z.string()
const paths = z.array(path).min(1)
export const filePatchEdit = z.strictObject({ oldText: z.string().min(1), newText: content,
  range: z.strictObject({ from: z.number().int().min(0), to: z.number().int().min(0) }).optional() })
export const filePatchEdits = z.strictObject({ edits: z.array(filePatchEdit).min(1) })
const patchFile = { path, expectedVersion: version.optional() }
export const sourceDraft = z.strictObject({ kind: z.enum(['html', 'text', 'markdown']), content: content.min(1), from: z.string().min(1).optional().describe('从当前网页另建副本时填文档 target，继承人改和引用。') })
export const namedFile = z.object({ path: path.optional(), name: z.string().min(1), kind: z.enum(['markdown', 'text', 'html', 'course-v10']).optional(),
    prepareParent: z.literal(true).optional().describe('在工作区内按需创建目标父目录。') }).strict()
export const agentFileSchemas = {
  'file.list': z.object({ path: path.optional(), cursor: z.string().uuid().optional(), limit: z.number().int().min(1).optional() }).strict(),
  'file.search': z.object({ path: path.optional(), cursor: z.string().uuid().optional(), query: z.string().min(1), limit: z.number().int().min(1).optional() }).strict(),
  'file.open': z.object({ path }).strict(),
  'file.observe': z.object({ path, limit: z.number().int().min(1).optional() }).strict(),
  'file.versions': z.object({ path: documentRelativePathSchema }).strict(),
  'file.archive': z.object({ commit: z.string().regex(/^[0-9a-f]{40}$/), paths: z.array(documentRelativePathSchema).min(1),
    destination: documentRelativePathSchema.regex(/\.zip$/i) }).strict(),
  'file.reconcile': z.object({ path, choice: z.enum(['disk', 'local']), expectedVersion: version.nullable().optional() }).strict(),
  'file.create': z.union([sourceDraft, namedFile]),
  'file.read': z.object({ path, cursor: z.string().min(1).optional(), limit: z.number().int().min(1).optional(), view: htmlView,
    offset: z.number().int().nonnegative().optional().describe('从 0 开始的 UTF-16 偏移，可用 file.grep 同一视图的 offset，与 cursor 互斥。') }).strict(),
  'file.grep': z.object({ view: htmlView, path: path.optional(), query: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    cursor: z.string().uuid().optional(), limit: z.number().int().min(1).optional() }).strict(),
  'file.write': z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('create'), path, content, from: sourceDraft.shape.from }).strict(),
    z.object({ mode: z.literal('replace'), path, content, expectedVersion: version.optional() }).strict(),
  ]),
  'file.patch': z.union([filePatchEdit.extend(patchFile), filePatchEdits.extend(patchFile)]),
  'file.mkdir': z.object({ path: path.optional(), name: z.string().min(1) }).strict(),
  'file.copy': z.object({ sources: paths, destination: path, name: z.string().min(1).optional(),
    sourceVersion: z.enum(['disk', 'current']).optional(), flushFirst: z.boolean().optional(), resourcePolicy: z.enum(['copy', 'cancel']).optional() }).strict(),
  'file.move': z.object({ sources: paths, destination: path, resourcePolicy: z.enum(['copy', 'cancel']).optional() }).strict(),
  'file.rename': z.object({ path, name: z.string().min(1) }).strict(),
  'file.trash': z.object({ paths }).strict(),
} as const
export type AgentFileToolName = keyof typeof agentFileSchemas
const fileCapabilities = {
  'file.versions': 'read', 'file.archive': 'write',
  'file.list': 'read', 'file.search': 'read', 'file.open': 'read', 'file.observe': 'read', 'file.reconcile': 'write', 'file.create': 'write', 'file.read': 'read', 'file.grep': 'read',
  'file.write': 'write', 'file.patch': 'write', 'file.mkdir': 'write', 'file.copy': 'write', 'file.move': 'write', 'file.rename': 'write', 'file.trash': 'write',
} as const satisfies Record<AgentFileToolName, 'read' | 'write'>
export type AgentFileMutationName = { [Name in AgentFileToolName]: typeof fileCapabilities[Name] extends 'write' ? Name : never }[AgentFileToolName]
export const isAgentFileTool = (name: string): name is AgentFileToolName => Object.hasOwn(agentFileSchemas, name)
const fileDescriptors = (Object.keys(agentFileSchemas) as AgentFileToolName[]).map(name => ({
  name,
  description: ({
    'file.list': '列出文件夹内容。path 可用绝对路径或工作空间相对路径；省略时从工作空间根目录开始。返回有界列表；截断时用同 path 和返回的 nextCursor 续页，目录变化需重读。',
    'file.search': '按文件名搜索文件夹及子文件夹，返回有界路径列表；截断时用同 path/query 和 nextCursor 继续，不把一页无匹配当整个目录无结果。path 省略时从工作空间根目录开始。',
    'file.open': '打开 Markdown、UTF-8 源文件（含 JSON/CSV/代码/无后缀文件）、HTML 或 果铃工程并取得正式文档句柄；已有未保存稿和 History 保留，不执行源代码。二进制与办公压缩格式需相应入口。当前任务权限决定可否修改。',
    'file.observe': '比较正式文档当前稿与磁盘版本，返回真实版本差异、可选处理及正文片段；软件固定本次比较的文档、当前位置与版本。limit 可扩大文本显示范围，不执行源文件。file.read 仍读当前稿。外部修改造成保存冲突时，先查看此比较，再用 file.reconcile 采纳磁盘或保留当前稿。',
    'file.reconcile': '处理 file.observe 已比较的文件变化。choice=disk 采纳磁盘内容，保留正式撤回历史；choice=local 保留当前稿，并允许后续 file.save 保存覆盖刚比较的磁盘版本。软件沿用同任务最近比较的版本，无需抄文档 ID；expectedVersion 可省略，提供时必须与该比较一致。只协调当前文档，未执行保存。正文、文件位置或磁盘再次变化时重新比较；只读权限不能执行。',
    'file.create': '新建可编辑草稿用 kind 和 content，不传 name 或 path，不落盘。新建磁盘空文件传 name。kind 可省略，按扩展名自动识别；显式 kind=markdown/html/course-v10 且 name 无后缀时，软件补对应标准后缀。kind=text 适用任意 UTF-8 数据/源文件（.json/.csv/.svg/.xml/.yaml/代码/无后缀），.md、.glx 和二进制扩展名不可用此 kind。已有完整内容用 file.write mode=create 写入保存。path 指定父文件夹，name 只填写单独的文件名称；path 省略时放在工作空间根目录。新课件回执 course.surfaces[] 给出已建页面的 surfaceId、正式 path 和可直接使用的整页 target。',
    'file.read': fileReadDescription,
    'file.versions': '按工作空间相对路径查这份文件保存过的本地版本。按版本名称和实际日期核对，无法唯一确认请用户选择。路径用 / 分隔。',
    'file.archive': '仅将选定的本地历史版本文件打包为 ZIP。commit 和 paths 取自 file.versions，仅收录用户要交付的完整文件，destination 用工作空间相对路径。保留当前文件，不对外发送。',
    'file.grep': '在文件或目录按字面量搜索 UTF-8 正文。query 可给字符串数组，一次定位多个词，命中按源码位置排列。HTML 视图同 file.read，author 下手改另列 handEdits，range 供 file.patch 定位原文。截断用相同 query 和返回的 nextCursor 传入 cursor 续读。',
    'file.write': '直接写入完整普通 UTF-8 内容（含 Markdown、HTML 和代码）。mode=create 新建并保存文件，工作空间内自动补齐父目录，已有文件不覆盖，无需先 file.create。mode=replace 覆盖文件当前内容，无需先 file.read；如携带 expectedVersion 则校验版本一致后再写入，不一致时报版本冲突。替换已打开文件只提交文档事务，不自动保存。以返回的 saved 确认落盘。',
    'file.patch': '同一文件多处局改用 edits:[{oldText,newText,range?}]，各项匹配同一版原文、不可重叠，一次提交，失败全部不改。单处也可直接传 oldText 和 newText。oldText 须唯一或给出原文 range。可选 expectedVersion 校验版本。已打开文件不自动保存。',
    'file.mkdir': '在工作空间或已明确授权的位置新建文件夹，目标已存在时失败。path 指定父文件夹，name 只填写单独的文件夹名称；path 省略时放在工作空间根目录。',
    'file.copy': '把 sources 复制到已有文件夹 destination，保留原名，逐项返回结果，目标已存在时不覆盖。单个源可用 name 指定副本名称（含后缀，不含路径）。同目录改编可直接传 {"sources":["母稿.glx"],"destination":".","name":"改编稿.glx"}。sourceVersion=disk（默认）复制磁盘版本，未保存的源在 outcome 标记 copied=disk-version。sourceVersion=current 序列化当前已提交的编辑草稿，源文件保持未保存，不先保存源文件。flushFirst=true 等价 current。',
    'file.move': '把 sources 移动到 destination 文件夹，已打开文档的路径绑定由宿主协调；逐项返回结果。',
    'file.rename': '重命名文件或文件夹，已打开文档的路径绑定由宿主协调；不默认覆盖。',
    'file.trash': '把指定文件或文件夹移入系统回收站；逐项返回结果，不永久删除。',
  })[name],
  inputSchema: agentFileSchemas[name],
}))

export interface AgentFileToolHandler {
  /** Engine retains file preflight, opened-document attachment and the existing physical writer. */
  execute(name: AgentFileToolName, input: unknown): Promise<ToolResult>
}
const registerFile = toolRegistrationFor<AgentFileToolHandler>()
export const agentFileRegistrations = fileDescriptors.map(tool => registerFile({ ...tool,
  manual: { label: tool.name, group: fileCapabilities[tool.name] === 'read' ? 'read' : 'edit', targetKinds: [] },
}, {
  capability: fileCapabilities[tool.name], effect: fileCapabilities[tool.name] === 'write' ? 'file-write' : null,
  supports: context => context.files === true,
  // Physical paths come from the existing file preflight, rather than model-supplied document identities.
  targets: () => undefined,
  handler: (context, input) => context.execute(tool.name, input),
}))
export function agentFileRegistration(name: string) { return agentFileRegistrations.find(tool => tool.name === name) }
export const isAgentFileMutation = (name: string): name is AgentFileMutationName => agentFileRegistration(name)?.capability === 'write'
export const agentFileMutationNames: readonly AgentFileMutationName[] = agentFileRegistrations.map(tool => tool.name).filter(isAgentFileMutation)
export const agentFileTools = agentFileRegistrations.map(tool => ({ name: tool.name, description: tool.description,
  // Every file tool takes an object, including the create/replace union.
  inputSchema: { ...(z.toJSONSchema(tool.inputSchema) as ModelJsonObject), type: 'object' },
}))

export interface AgentFileContext {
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
  draftResources?: DocumentResources
  /** Last source the author saw or supplied, before any concurrent edits were merged. */
  sourceBasis?: (filename: string, document?: Pick<DocumentSnapshot, 'documentId' | 'epoch'>) =>
    number | { revision: number; source: string } | { diskVersion: string; revision?: number } | undefined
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
export interface AgentFileOutcome {
  data: unknown
  /** Ephemeral Office print pages. Never part of the serialized tool receipt. */
  proofImages?: { page: number; bytes: Uint8Array }[]
  opened?: { documentId: string; kind: DocumentKind; name: string; writable: boolean }
}
export interface AgentFileService {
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
  preflightOffice?(context: AgentFileContext, name: OfficeContentToolName, input: unknown): Promise<{ paths: string[]; outside: boolean }>
  executeOffice?(context: AgentFileContext, name: OfficeContentToolName, input: unknown, operationId: string): Promise<AgentFileOutcome>
}
export class AgentFileOutcomeUnknown extends Error { readonly code = 'tool-outcome-unknown' }
/** A refused create preflight; this diagnostic path carries no execution permission. */
export class AgentFileMissingParent extends Error {
  constructor(message: string, readonly pendingCreationPath: string) { super(message) }
}
