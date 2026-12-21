import type { DelegationTarget, PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import { parseContentObjectSource } from '../../contentApply/planning/objectSource'
import { componentFlowStylePolicy } from '../../../shared/flowNativeLayout'
import { componentContainers, componentSurfaces, embeddedSourceVersion } from '../../../shared/contracts/component-platform/project'
import { SourceLinkConflict, WorkspaceViewConflict } from '../../course/embeddedSourceLink'
import { z } from 'zod'
import { documentSourceReplacement, sourceEditsFromChanges, type SourceRangeChange } from '../../../shared/document/sourceMerge'
import { literalTextMatches, sourceExcerpt } from '../../tools/literalTextSearch'
import { ordinaryProjectSchemas } from '../../tools/ordinaryProject'
import { applyTextPatches, matchTextPatches } from '../../tools/textPatchMatch'
import { mapSequenceRange } from '../../tools/ToolTargets'
import { taskTargetRegion, type TaskTargetMetadata } from '../../../shared/workbench/taskTargetContext'
import { compactToolInputError } from '../../tools/ToolInputDiagnostic'
import { ToolError } from '../../tools/ToolError'
import { componentProjectApplyReceiptFiles, sameComponentProjectFile as sameFile } from './applyReceiptFiles'
import { observeSpatialSource, prepareSpatialSourceEdit, prepareSpatialGraphSourceEdit } from '../../course/courseSpatialEdits'
import type { ComponentSpatialPose } from '../../../shared/contracts/component-platform'
import { programWorkbooks, type WorkbookProgram } from '../../../shared/contracts/component-platform/project'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ToolResult } from '../../../shared/workbench/tools'
import { componentDefinitionSchema, componentFrameSchema, jsonValueSchema, resolveComponentPresentation, type ComponentAsset, type ComponentEdit, type ComponentFrame, type ComponentOperationBatch, type CourseProjectV10 } from '../../../shared/contracts/component-platform'
import { contentPlacementRegion } from '../../contentApply/planning/placement'
import { captureComponentOperation, componentValueAt, presentationComponentEdits } from '../../drivers/courseV10Operations'
import { equalComponentValue } from '../../../shared/componentValue'
import { applyComponentStylePatch, cssStyleName } from '../../../shared/componentStylePatch'
import { CourseV10Driver } from '../../drivers/CourseV10Driver'
import type { ContentApplyDiagnostic, ContentApplyIntent, ContentApplyRequest, ContentApplyTarget, ContentApplyResult, ContentApplySource, ContentChangeRequest, SurfaceApplyRequest } from '../../contentApply/planning/types'
import { componentProjectApiReferencePath, componentProjectFiles, componentProjectFileSummary, componentProjectLayoutViewports, componentProjectScopeFiles, copyComponentProjectFile, prepareComponentProjectFileSource, selectedWorkbookSource, type ComponentProjectFile, type ComponentProjectFileScope, type ComponentProjectFileState } from './projection'
import { assetReferencePath, cssUrlReferences } from '../../../shared/composition/projectReferences'
import { flowDocumentEdits } from '../../components/document/flowDocumentProjection'
import { parseDocumentMarkdown } from '../../../shared/document/markdown'
import { bindMarkdownIdentities } from '../../../shared/document/markdownIdentity'
import { alignFlowBlocks, parseFlowHtml } from '../../../shared/document/html'
import { componentSourceAuthoringEdits } from '../../components/source/sourceAuthoringEdits'
import { componentAuthorSourceEdits, componentAuthorEnhancementEdits } from '../../components/source/componentAuthorSource'
import { ComponentEnhancementContractError } from '../../components/source/componentEnhancementContract'
import { courseSettingsInputSchema } from '../../tools/CourseSettingsInput'
import { courseSettingsEdits } from '../../course/courseSemanticEdits'
import { owningContainer, componentDefinitionBuiltinKey, isComponentVisibleAtSurface } from '../../../shared/contracts/component-platform'
import { textComponentDataSchema } from '../../../components/text/data'
import { plainDocumentText } from '../../../shared/document/content'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { applyPageDraftStyle } from '../../../shared/html/pageDraftStyle'
import { bindPresentationNavigation, pageFromHtml, parsePresentationScriptPages, type ScriptIssue, type ScriptPage } from '../../../shared/html/presentationScriptPages'
import { publicContentApplyReceipt, publicOperationReceipt } from '../../tools/publicWriteReceipt'
import { MODEL_DELIVERY_BYTES, modelTextEnd, modelJsonBytes } from '../../tools/modelDeliveryBudget'
import { loadBuiltinComponentSource } from '../../components/source/builtinSources'
import { projectDocumentRanges } from '../../../shared/document/textInteraction'
import { componentModuleSpecifier } from '../../components/source/moduleSpecifier'
import { liveSourceOwners } from '../../components/compilation/liveSourceReferences'
import { sourceModuleBindings } from '../../components/library/references'
import { TaskSourceBindingError } from '../../../shared/workbench/taskSourceBindings'
import { pagePlaybackChecks } from './pagePlaybackChecks'
import { webAuthorChanges } from '../../course/webAuthorContent'
import { planEmbeddedWorkbookEdit, planProgramWorkbook, planWorkbookBinding, planWorkbookInsertion, planWorkbookUnbinding, type WorkbookRunner } from '../../course/embeddedWorkbook'
import { mergedDocumentSource } from '../../../shared/document/sourceMerge'
import { planProgramScriptMerge } from '../../../shared/html/programScriptMerge'
import { planProgramMemberEdit, programMemberText } from '../../course/embeddedProgramFiles'
import { isLinkableProgram, resolveProgramOriginal, singleProgramInstance } from '../../course/embeddedProgram'
import type { ToolTarget } from '../../../shared/workbench/tools'
import type { EmbeddedProgramRunner } from '../../../shared/workbench/embeddedProgramFiles'
import type { OfficeRunner, OfficeRenderer } from '../../course/embeddedOffice'
import type { EmbeddedOfficeSnapshot } from '../../../shared/workbench/embeddedOffice'
import { inspectProjectOffice, prepareOfficeInsertion, prepareProjectOfficeEdit } from './officeOriginal'
import { inspectProjectDesign, prepareDesignInsertion, prepareProjectDesignEdit } from './designOriginal'
import { originalTarget, prepareWorkspaceLink, projectWorkspaceLink, workspaceLinkInfo, type SavedWorkspaceReader } from './workspaceOriginal'
import { xlsxTrialInputs, xlsxTrialSeriesRequest } from '../../../shared/workbench/xlsxTrialSeries'
import { officeEditContentSchema, type OfficeAgentEditContent, type OfficeEditContent } from '../../../shared/workbench/officeFiles'
import { isProjectPythonScript } from '../../tools/projectPythonScript'
import type { ComputeProgramMember } from '../../../shared/workbench/compute'
import { resolveJobArtifactSource } from '../../tools/HostArtifactTools'
import { programWorkbookSchema } from '../../tools/WorkflowIntent'

export type ComponentProjectSnapshot = DocumentSnapshot & { model: Extract<DocumentSnapshot['model'], { kind: 'course-v10' }> }
const sourceVersion = (snapshot: ComponentProjectSnapshot) => [snapshot.documentId, snapshot.epoch, snapshot.revision].join(':')
export interface ComponentProjectFileInput {
  metadata?: TaskTargetMetadata
  filename: string
  bytes: Uint8Array
  text?: string
  /** Already confined by the Main file owner; the content service handles resource preparation. */
  siblingFiles?: ReadonlyMap<string, Uint8Array>
  /** Source admission's logical entry within the same captured owner file set. */
  sourceEntry?: string
  /** Fresh program owners keep the captured local directory as editable author files. */
  programEntry?: string
  /** Captured project bytes used only by Main's existing resource preparation. */
  assetContext?: { assets: CourseProjectV10['assets']; bytes: ComponentProjectSnapshot['model']['resources']['assets']; references?: Record<string, string> }
  /** Set by the virtual HTML source owner, never inferred from incoming resource strings. */
  resourceNamespace?: 'project'
  resourceEdits?: Extract<ComponentEdit, { type: 'asset.add' }>[]
  resourceBindings?: Record<string, ComponentAsset>
  preparedHtml?: string
  assetReplacement?: Pick<ComponentAsset, 'mimeType' | 'width' | 'height'>
  diagnostics?: ContentApplyDiagnostic[]
}
export interface ComponentProjectFileHost {
  computeBasis?(runId: string, jobId: string, member: ComputeProgramMember): Promise<string | undefined>
  embeddedWorkbook?: WorkbookRunner
  embeddedProgram?: EmbeddedProgramRunner
  embeddedOffice?: OfficeRunner
  renderOffice?: OfficeRenderer
  renderDesign?: (bytes: Uint8Array) => Promise<string>
  savedWorkspaceReader?(runId: string, current: ComponentProjectSnapshot): SavedWorkspaceReader
  resolveEmbeddedOfficeEdit?(runId: string, input: OfficeAgentEditContent, snapshot: EmbeddedOfficeSnapshot): Promise<OfficeEditContent>
  document(runId: string, selector: string | undefined, access: 'read' | 'write'): Promise<ComponentProjectSnapshot>
  coeditRevision?(runId: string, documentId: string): number | undefined
  committedRevision?(snapshot: ComponentProjectSnapshot, revision: number): ComponentProjectSnapshot | undefined
  currentTarget?(runId: string): string | undefined
  /** Fresh run authorization and a new scoped selector for a prior task's formal destination. */
  rebaseTarget?(runId: string, context: unknown): Promise<{ snapshot: ComponentProjectSnapshot; project: string;
    target: ContentApplyTarget; fileKind?: string; region?: ComponentFrame }>
  scope?(runId: string, selector: string | undefined, snapshot: ComponentProjectSnapshot): ComponentProjectFileScope
  /** Prepare a native owner handle from this exact observation; publish only when its receipt is delivered. */
  target?(runId: string, snapshot: ComponentProjectSnapshot, file: ComponentProjectFile, selector?: string): { target: string; publish(): void } | undefined
  /** Complete this exact file observation before its native handle becomes callable. */
  didRead?(runId: string, snapshot: ComponentProjectSnapshot, file: ComponentProjectFile): void
  /** I binds this baseline to L19 planning and dispatches through the current canonical Session. */
  apply(runId: string, operationId: string, requestDigest: string, baseline: ComponentProjectSnapshot,
    request: ContentApplyRequest): Promise<ContentApplyResult>
  applyBatch?(runId: string, operationId: string, requestDigest: string,
    operations: ComponentProjectFileBatchItem[]): Promise<ContentApplyResult[]>
  source(runId: string, from: string, snapshot: ComponentProjectSnapshot, sourceHtml?: string, sharedCss?: string): Promise<ComponentProjectFileInput>
  presentationScript?(runId: string, path: string): Promise<{ markdown: string; directory: string }>
  inlinePage?(runId: string, assetBase: string, content: string): Promise<ComponentProjectFileInput>
  /** Inline programs and slides use only the referenced files from this submission. */
  inlineProgramFiles?(runId: string, html: string): Promise<ComponentProjectFileInput['siblingFiles']>
  workbookAttachment?(runId: string, id: string): Promise<{ name: string; bytes: Uint8Array }>
  /** Existing Markdown/professional/image parsers can normalize real source formats without another writer. */
  prepareSource?(input: ComponentProjectFileInput, file: ComponentProjectFile, intent: ContentApplyIntent, runId: string): Promise<ContentApplySource>
  settings?(runId: string, snapshot: ComponentProjectSnapshot, settings: ReturnType<typeof componentProjectSettings>): Promise<ComponentEdit[]>
  spatialViewport?(runId: string, snapshot: ComponentProjectSnapshot, surfaceId: string): Promise<ComponentSpatialPose>
}
export interface ComponentProjectFileBatchItem {
  baseline: ComponentProjectSnapshot
  request: ContentApplyRequest
  reprepare?(candidate: ComponentProjectSnapshot): Promise<{ baseline: ComponentProjectSnapshot; request: ContentApplyRequest }>
  /** Only a target created by an earlier item uses the batch candidate as its read basis. */
  candidateTarget?: boolean
  /** Guard a host-created blank project through source preparation and final commit. */
  requireBaselineRevision?: boolean
  /** A newly established source owner and its initial content cannot commit separately. */
  required?: boolean
  acknowledge?(command: ComponentOperationBatch): void
}
const selector = z.string().min(1).optional(), path = z.string().min(1)
const workbookCells = z.array(z.string().trim().min(1))
const append = z.boolean().optional()
const readings = z.strictObject({ sheet: path, read: workbookCells.min(1, '请指定至少一个可见单元格。'), append })
const trials = xlsxTrialSeriesRequest.omit({ binding: true }).extend({ read: workbookCells.default([]), append })
const workbookLink = z.union([
  readings.extend({ program: path }),
  trials.extend({ program: path }),
  z.strictObject({ program: path, unlink: z.literal(true) }),
])
const workbookView = z.strictObject({ sheet: path.optional(), range: path.optional() })
const live = z.boolean().optional()
const insertWorkbookReader = z.union([readings.extend({ live }), trials.extend({ live })])

/** Keep the active draft as the import. Following a saved workbook additionally
 * requires the ordinary workspace grant and the matching revision at insertion. */
async function programWorkbookSource(host: ComponentProjectFileHost, runId: string, baseline: ComponentProjectSnapshot,
  from: string, follow = false, actual?: ComponentProjectFileInput) {
  const { bytes } = actual ?? await host.source(runId, from, baseline)
  const path = from.replaceAll('\\', '/')
  const name = path.split('/').at(-1)!
  if (!follow) return { name, bytes }
  if (!host.savedWorkspaceReader) throw new Error('当前宿主无法关联工作空间原表。')
  const saved = await host.savedWorkspaceReader(runId, baseline)({ action: 'read', path })
  if (!('bytes' in saved)) throw new Error('请选择已保存的工作空间原表。')
  return { name, bytes, workspaceLink: { path, mode: 'live' as const, version: saved.version } }
}
const workbookReadHint = 'sheet 填本工作簿的一张表名，同本跨表用 read:["B2","另一表!C3"]。另加一本请在另一本的工程路径提交 {"program":"同一网页路径","sheet":"新表名","read":["B2"],"append":true}。工作空间新文件则向网页路径用 intent:"insert" 和 from 插入，content 同上省略 program。各本开放的表名须可区分。'
function multipleWorkbookSyntax(change: { sheet?: unknown; sheets?: unknown; read?: unknown }) {
  const external = (ref: unknown) => typeof ref === 'string' && /^\s*'?\[[^\]]+\.xlsx\]/i.test(ref)
  return Array.isArray(change.sheet) || change.sheets !== undefined || external(change.sheet)
    || Array.isArray(change.read) && change.read.some(external)
}
function workbookProgramError(values: string) {
  const result = JSON.parse(values)
  return typeof result.error === 'string' ? result.error as string : undefined
}

/** Only the requested XLSX is inspected. Its compact text follows ordinary
 * search and pagination; binary source bytes never enter the model result. */
async function inspectWorkbook(snapshot: ComponentProjectSnapshot, file: ComponentProjectFile, run: WorkbookRunner, scope: ComponentProjectFileScope = { kind: 'document' }) {
  if (file.binding?.kind !== 'asset' || !file.bytes) throw new Error('内嵌工作簿的原件不可用。')
  const id = file.binding.assetId
  const { snapshot: current } = await run({ id, name: file.name, bytes: file.bytes })
  const sheets = current.inspection.sheets.map(sheet => ({
    name: sheet.name, state: sheet.state, inputs: xlsxTrialInputs(sheet),
    ...(sheet.hiddenRows?.length && { hiddenRows: sheet.hiddenRows }),
    ...(sheet.hiddenColumns?.length && { hiddenColumns: sheet.hiddenColumns }),
    cells: sheet.cells.map(({ cell, value, formula, display }) => ({ cell, value, formula, display })),
  }))
  const programs = componentProjectScopeFiles(snapshot.model.project, authoringFiles(snapshot), scope).flatMap(candidate => {
    if (candidate.kind !== 'html' || candidate.target?.kind !== 'instance' || candidate.path === 'entry.html') return []
    const links = programWorkbooks(snapshot.model.project.instances[candidate.target.instanceId]?.authoring)
    const link = links.find(item => item.assetId === id)
    if (!link) return []
    return [{ program: candidate.path, sheet: link.sheet, input: link.input, range: link.range, read: link.read, error: workbookProgramError(link.values),
      ...(links.length > 1 && { otherWorkbooks: links.filter(item => item !== link).map(item => snapshot.model.project.assets[item.assetId]?.path) }),
      ...(link.sheetAlias && { sheetAlias: link.sheetAlias }),
      ...(link.aliases && Object.keys(link.aliases).length && { aliases: link.aliases }) }]
  })
  const usage = 'project.apply 同一路径，content 传 JSON 字符串。改表用 {"edits":[{"sheet":"表名","cell":"A1","value":12}]}，公式值为 {"formula":"SUM(B2:B5)"}。' +
    '网页取可见读数用 {"program":"网页的 .content.html 路径","sheet":"表名","read":["B2"]}，网页用 workbook.sheet("表名").cell("B2")。' +
    workbookReadHint + '同本重设请带齐该本读数。新工作簿省略 append 会替换原关联。' +
    (sheets.some(sheet => sheet.inputs.length) ? '要试算时同时加 input（从 inputs 选整数输入格）和 range（公式区域），用 .trial({输入格:整数}) 取公式格的显示值，以及 .minimum、.maximum、.original。' : '') +
    '解除本工作簿用 {"program":"网页的 .content.html 路径","unlink":true}，保留读数快照。向页面 insert 时，from 用此路径可复用同一工作簿，content 给 {"sheet":"表名","range":"A1:C3"}。'
  const office = scope.kind === 'document' && !scope.state ? Object.values(snapshot.model.project.assets).flatMap(asset =>
    Object.entries(asset.officeCells ?? {}).flatMap(([field, ref]) => ref.assetId === id && 'cell' in ref
      ? [{ document: asset.path, field, sheet: ref.sheet, cell: ref.cell }] : [])) : []
  return { ...file, content: JSON.stringify({ programs, ...(office.length && { office }), sheets, diagnostics: current.diagnostics }),
    note: originalTarget(snapshot.model, file) ? usage : '此表暂无使用位置。可在本路径用 project.apply 的 content 传 JSON 字符串连接网页。' +
      workbookReadHint + '也可向页面结构路径提交 intent:"insert"，from 取此表路径。复用后可编辑原表。' }
}

const textEdits = z.array(z.object({
  old: z.string().min(1).describe('已读内容中唯一命中的最短充分原文；无需复制整个JSON字段或文件。'),
  new: z.string().describe('该段原文的替换内容；未改字段和内部身份由软件保留。'),
}).strict()).min(1).describe('局部文字或JSON改动用edits；省略intent即修改内容。只传变化片段，不重抄完整data及选项ID；edits不是intent值。')
const textEditIntent = z.enum(['content', 'style']).optional().describe('edits局改通常省略本字段，默认修改内容；修改样式才用style。')
const region = componentFrameSchema.optional().describe('一次新内容放置范围；width/height 是局部测量视口，transform 将局部坐标映射到父容器。采用后由正式 frame 持有；已有对象 content/redo 保当前外框，改变外框用 object.update。省略时沿用当前目标和默认视口。')
const common = { project: selector, path, region, intent: z.enum(['content', 'insert', 'style', 'redo', 'enhance']).optional() }
const batchFileCommon = { path, region, intent: common.intent }
const newFiles = z.record(z.string(), z.string()).optional().describe('仅网页原稿。与本次修改一同新建文件，键为原稿目录相对路径，值为全文。')
const reveals = z.array(z.object({ title: z.string().trim(), show: z.array(z.string()) }).strict()).optional()
const firstPage = path.optional().describe('可传 file.write 返回的首个空白页 path，用它承载第一个首稿；省略则所有页面均新增。首条类型须与该页一致。')
const contentApplyFileSchema = z.union([
  z.object({ ...batchFileCommon, content: z.string() }).strict(), z.object({ ...batchFileCommon, from: z.string().min(1), content: z.string().optional() }).strict(),
  z.object({ path, region, intent: textEditIntent, edits: textEdits }).strict(),
])
export const componentProjectFileSchemas = {
  ...ordinaryProjectSchemas,
  // Existing host-side consumers share the readers, without additional model registrations.
  'project.list': ordinaryProjectSchemas['file.list'],
  'project.read': ordinaryProjectSchemas['file.read'],
  'project.apply': z.union([
    z.strictObject({ project: selector, path, workspaceLink: projectWorkspaceLink }),
    z.object({ project: selector, path: z.literal('entry.html'), intent: z.literal('program.set'), content: z.string(), workbook: programWorkbookSchema.optional() }).strict(),
    z.object({ project: selector, path: z.literal('entry.html'), intent: z.literal('program.set'), from: z.string().min(1), content: z.string().optional(), workbook: programWorkbookSchema.optional() }).strict(),
    z.object({ project: selector, operations: z.array(contentApplyFileSchema).min(1) }).strict(),
    z.object({ project: selector, path, intent: z.literal('source.imports'),
      imports: z.record(z.string().min(1), z.string().min(1).nullable()).refine(value => Object.keys(value).length > 0,
        '至少提供一个模块连接').describe('局部连接：键为源码中 import 的原始名称，值为已读取的 components 共享 Source 主入口路径；null 解除该名称的显式连接，恢复原工作区解析。由软件维护身份，不接收 definitionId/ownerId。'),
    }).strict(),
    z.object({ ...common, content: z.string(), newFiles, finish: z.boolean().optional() }).strict(),
    z.object({ ...common, from: z.string().min(1), content: z.string().optional(), finish: z.boolean().optional() }).strict(),
    z.object({ project: selector, path, region, intent: textEditIntent, edits: textEdits, finish: z.boolean().optional(), newFiles }).strict(),
    z.object({ project: selector, path: z.literal('pages'), intent: z.literal('surface.add').describe('总是新增页面，不替换同名页；续改使用回执中的现有内容路径。'),
      kind: z.enum(['slide', 'flow', 'spatial']), title: z.string().optional(), before: path.optional(), content: z.string().optional(), from: z.string().min(1).optional(), region, reveals }).strict(),
    z.object({ project: selector, path: z.literal('pages'), intent: z.literal('surface.add').describe('按数组顺序准备正式页面及各页首稿，在同一次事务交回页面和内容目标。'),
      firstPage,
      sharedCss: z.string().optional().describe('本组 HTML 首稿共用的 CSS；每页仍可自由布局并用自己的规则覆盖。from HTML 中的相对资源沿该页源文件解析。'),
      assetBase: path.optional().describe('内联页面 content 和 sharedCss 中图片、字体等相对资源的授权目录，可填工作区相对路径，如 assets。from 仍使用源文件所在目录。'),
      pages: z.array(z.object({ kind: z.enum(['slide', 'flow', 'spatial']), title: z.string().optional(), before: path.optional(), content: z.string().optional(), from: z.string().min(1).optional(), region, reveals }).strict()).min(1) }).strict(),
    z.object({ project: selector, path: z.literal('pages'), intent: z.literal('surface.add'), firstPage,
      pagesFrom: path.describe('直接采用已授权 Markdown 呈现脚本。每个顶层 html 围栏是一张自由设计的 Slide，前面的 Markdown 标题命名该页，css 围栏供各页共用。围栏外为讲者说明。页内可给有 aria-label 的独立对象加 data-guoling-reveal="状态名"。'),
      assetBase: path.optional().describe('画面引用相对素材时默认从呈现脚本所在目录读取；若本作使用其他已授权素材目录，在这里指定。'),
    }).strict(),
    z.object({ project: selector, path, intent: z.literal('surface.move'), before: path.optional() }).strict(),
    z.object({ project: selector, path, intent: z.literal('surface.remove') }).strict(),
    z.object({ project: selector, path, intent: z.literal('surface.title'), title: z.string() }).strict(),
  ]),
} as const
export type ComponentProjectFileToolName = keyof typeof componentProjectFileSchemas
const failure = (code: string, message: string, data?: unknown): ToolResult => ({ kind: 'error', code, message, ...(data !== undefined ? { data } : {}) })
/** The patch names one exact span of its observed source. Never find a
 * substitute occurrence elsewhere in a version that changed in the meantime. */
function rebaseProgramEdit(before: string, current: string, from: number, edit: { old: string; new: string }) {
  const span = { from, to: from + edit.old.length }
  if (before === current) return { from, text: before.slice(0, from) + edit.new + before.slice(span.to) }
  const first = current.indexOf(edit.old)
  if (first >= 0 && current.indexOf(edit.old, first + 1) < 0) try {
    const next = mapSequenceRange(before, current, span)
    // A prefix/suffix inserted into the same text node or literal is not
    // disjoint just because the old substring can still be found.
    if (next.from === first && next.to === first + edit.old.length
      && before[from - 1] === current[next.from - 1] && before[span.to] === current[next.to])
      return { from: next.from, text: current.slice(0, next.from) + edit.new + current.slice(next.to) }
  } catch { /* Show the conflict without picking a different occurrence. */ }
  let start = from
  try { start = mapSequenceRange(before, current, span, true).from } catch { /* Context only, never a new address. */ }
  const excerpt = current.slice(Math.max(0, start - 32), start + 128)
  return { conflict: '当前稿附近「' + excerpt + '」，未采用的建议「' + edit.new.slice(0, 160) + '」。' }
}

/** Same projected text as file.read. The submitted replacements only
 * locate edits; prove the unchanged spans and quote the committed file. */
function updatedHtml(original: ComponentProjectFile, current: ComponentProjectFile, revision: number,
  changes: SourceRangeChange[], pageEnd?: number, project?: string) {
  const before = original.content, after = current.content
  if (before === undefined || after === undefined || before === after) return
  const edits = sourceEditsFromChanges(before, after, changes)
  // Import can normalize other parts of the file. Then only the first
  // observed difference is certain, and the old cursor cannot be shifted.
  const ranges = edits ?? [documentSourceReplacement(before, after)!]
  let shift = 0
  const excerpts = ranges.slice(0, 6).map(edit => {
    const offset = edit.from + shift
    shift += edit.text.length - (edit.to - edit.from)
    // A whole function may be submitted just to change its last line.
    const excerpt = sourceExcerpt(after, offset)
    const first = documentSourceReplacement(before.slice(edit.from, edit.to), edit.text)?.from ?? 0
    return { offset, ...(offset + first < excerpt.excerptOffset + excerpt.excerpt.length
      ? excerpt : sourceExcerpt(after, offset + first)) }
  })
  const path = current.path
  let offset = 0
  if (edits && pageEnd !== undefined) {
    offset = pageEnd
    for (const edit of edits) {
      if (edit.from >= pageEnd) break
      if (edit.to > pageEnd) { offset -= pageEnd - edit.from; break }
      offset += edit.text.length - (edit.to - edit.from)
    }
  }
  return { path, revision, total: after.length, offsetUnit: 'utf-16-code-unit', excerpts,
    ...(ranges.length > excerpts.length && { totalChanges: ranges.length }),
    ...(offset > 0 && offset < after.length && { read: { tool: 'file.read', input: { source: 'project',
      ...(project && { project }), path, offset, refresh: true } } }) }
}

const projectDirectoryRepair = (project?: string) => ({
  read: [{ tool: 'file.list', input: { source: 'project', ...(project ? { project } : {}) } }],
  next: '该路径当前不存在；先从当前工程目录取得实际路径，再读取所需文件，不刷新或猜测原路径。',
})
const key = (documentId: string, path: string) => `${documentId}\u0000${path}`
const fileKey = (documentId: string, path: string, scope: ComponentProjectFileScope = { kind: 'document' }) => key(documentId, `${JSON.stringify(scope)}\u0000${path}`)

const surfaceIdOf = (file: ComponentProjectFile | undefined): string | undefined => file?.target?.kind === 'container'
  ? file.target.container.kind === 'surface' ? file.target.container.surfaceId
    : file.target.container.kind === 'instance' ? file.target.container.instanceId : undefined : undefined
const layoutContext = (file: ComponentProjectFile | undefined) => ({
  ...(file?.frame ? { frame: structuredClone(file.frame) } : {}),
  ...(file?.programViewport ? { viewport: { ...file.programViewport } } : {}),
})
function fileWriteContext(file: ComponentProjectFile): { target?: ContentApplyTarget; editingContext?: ComponentProjectFile['editingContext'] } {
  const target = file.target ?? (file.binding?.kind === 'flow' || file.binding?.kind === 'spatial'
    ? { kind: 'container' as const, container: { kind: 'surface' as const, surfaceId: file.binding.surfaceId } } : undefined)
  return { ...(target ? { target } : {}), ...(file.editingContext ? { editingContext: file.editingContext } : {}) }
}
function projectAssetContext(snapshot: ComponentProjectSnapshot, file: ComponentProjectFile): NonNullable<ComponentProjectFileInput['assetContext']> {
  const project = file.editingContext ? resolveComponentPresentation(snapshot.model.project, file.editingContext.surfaceId, file.editingContext.stateId)
    : snapshot.model.project
  const data = file.target?.kind === 'instance' ? project.instances[file.target.instanceId]?.data : undefined
  const bindings = data && typeof data === 'object' && !Array.isArray(data) ? data.resourceBindings : undefined
  const references = bindings && typeof bindings === 'object' && !Array.isArray(bindings)
    ? Object.fromEntries(Object.entries(bindings).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : undefined
  return { assets: project.assets, bytes: snapshot.model.resources.assets, ...(references ? { references } : {}) }
}
const listedFiles = (files: ComponentProjectFile[]) => files.map(file => ({ path: file.path, type: file.kind,
  ...(file.name ? { name: file.name } : {}),
  ...layoutContext(file), ...(file.summary ? { summary: file.summary } : {}), ...(file.references ? { references: file.references } : {}), ...(file.note ? { note: file.note } : {}) }))

const memberHelp = '请先读取对应网页的 .content.html。展示状态请切回基础原件，仍在关联的网页请修改工作空间来源或先解除关联。'

function programOriginalInfo(project: CourseProjectV10, instance: CourseProjectV10['instances'][string], files: ComponentProjectFile[]) {
  const original = resolveProgramOriginal(project, instance).authoring?.programOriginal
  if (!original) return
  if (instance.authoring?.programLink) return { note: '请修改工作空间来源，或先解除关联再编辑工程内网页原稿。' }
  const members = files.filter(file => file.programMember && file.target?.kind === 'instance' && file.target.instanceId === instance.id)
  if (!members.length) return { note: memberHelp }
  const paths = members.map(file => file.programMember!.path)
  const directory = members[0]!.path.slice(0, -paths[0]!.length)
  return { entry: original.entry, directory,
    ...(instance.authoring?.programView && { shared: true, sharedSource: instance.authoring.programView.assetId }),
    ...(modelJsonBytes(paths) <= MODEL_DELIVERY_BYTES / 4 ? { files: paths } : { fileCount: paths.length }),
    note: '在 directory 后接原稿相对路径。project.apply 用 content、edits 或 from 修改此文件并更新网页。拆分时用 content 或 edits 同传 newFiles（原稿相对路径到全文），一次更新。完整路径见 file.list。' }
}

/** For a single web work, expose the same paths as file.read without reading
 * the page, capturing an edit basis or expanding the source into the prompt. */
export function projectEntryDirectory(model: DocumentSnapshot['model'], selection?: readonly ToolTarget[]) {
  if (model.kind !== 'course-v10') return
  const { project, resources } = model
  const instance = singleProgramInstance(project, selection)
  if (!instance) return
  const files = componentProjectFiles(project, resources, 'entry.html')
  const entry = instance.id === project.entry?.rootInstanceId ? files.find(file => file.path === 'entry.html')
    : files.find(file => file.kind === 'html' && file.target?.kind === 'instance' && file.target.instanceId === instance.id
      && !file.webModule && !file.programMember && !file.authorSource)
  if (!entry) return
  const original = programOriginalInfo(project, instance, files)
  const modules = original ? [] : files.filter(file => file.webModule &&
    file.target?.kind === 'instance' && file.target.instanceId === instance.id).map(file => file.path)
  const records = Object.values(instance.authoring?.records ?? {})
  const authorPath = records.length && files.find(file => file.binding?.kind === 'instance-authoring' &&
    file.binding.instanceId === instance.id)?.path
  // Drawings can move without changing the source or the script that paints
  // them. Report the saved overrides, not an inferred CSS transform.
  const placement = records.flatMap(record => {
    if (record.kind !== 'image' || !record.overrides.geometry) return []
    const last = record.binding.path.at(-1)
    return [{ tag: last?.tag, id: last?.attributes?.id, geometry: record.overrides.geometry }]
  })
  const workbook = selectedWorkbookSource(model, instance.id, files)
  return { path: entry.path, ...(original && { original }), ...(workbook && { workbook }),
    ...(authorPath && { authorPath, ...(placement.length && { imageOverrides: placement.slice(0, 8) }) }),
    ...(modules.length && { modules: modules.slice(0, 8), ...(modules.length > 8 && { moreModules: modules.length - 8 }) }) }
}

const fileCaptures = new WeakMap<ComponentProjectSnapshot, Map<string, ComponentProjectFile[]>>()
function authoringFiles(snapshot: ComponentProjectSnapshot, state?: ComponentProjectFileState, requested?: string | ComponentProjectFile): ComponentProjectFile[] {
  const requestKey = typeof requested === 'string' ? `path:${requested}` : requested ? `binding:${requested.path}\u0000${JSON.stringify(requested.target)}` : 'all:'
  const key = `${JSON.stringify(state ?? null)}\u0000${requestKey}`, captures = fileCaptures.get(snapshot) ?? new Map<string, ComponentProjectFile[]>()
  const captured = captures.get(key)
  if (captured) return captured
  const files = componentProjectFiles(snapshot.model.project, snapshot.model.resources, requested)
  fileCaptures.set(snapshot, captures)
  if (!state) { captures.set(key, files); return files }
  const surface = componentContainers(snapshot.model.project).find(value => value.id === state.surfaceId)
  if (!surface?.presentation?.states.some(value => value.id === state.stateId)) throw new Error('展示状态已不存在，请读取当前目标。')
  const project = resolveComponentPresentation(snapshot.model.project, state.surfaceId, state.stateId)
  const layouts = componentProjectLayoutViewports(project)
  // Module keys can be added or removed by a presentation override; enumerate their effective data, not the base keys.
  const stateModules = componentProjectFiles(project, snapshot.model.resources, requested).filter(file => file.webModule)
  const effectiveFiles = [...files.filter(file => !file.webModule), ...stateModules]
  const projected = effectiveFiles.map(file => {
    if (file.target?.kind !== 'instance') return copyComponentProjectFile(file, { observedState: state })
    const instance = project.instances[file.target.instanceId]
    const current = copyComponentProjectFile(file, { observedState: state, frame: instance.frame,
      programViewport: layouts.instances.get(instance.id) })
    if (file.webModule) {
      return copyComponentProjectFile(current, { editingContext: state })
    }
    if (file.binding?.kind === 'instance-source' || file.kind !== 'data' && file.kind !== 'style') return current
    let content: string | undefined, summary: string | undefined
    return copyComponentProjectFile(current, { editingContext: state,
      get content() { return content ??= JSON.stringify(file.binding?.kind === 'instance-authoring' ? instance.authoring ?? {} : file.kind === 'data' ? instance.data : instance.style ?? {}, null, 2) },
      get summary() { return summary ??= componentProjectFileSummary({ kind: file.kind, content: this.content }) } })
  })
  captures.set(key, projected)
  return projected
}

/** A scoped directory does not need page HTML outside that scope merely to discover paths. */
const scopeFileRequest = (scope: ComponentProjectFileScope): ComponentProjectFile | string | undefined => scope.kind === 'document' || scope.kind === 'surfaces' ? undefined
  : scope.kind === 'graph' ? '' : { path: '', kind: 'structure', target: scope.kind === 'instance'
    ? { kind: 'instance', instanceId: scope.instanceId } : { kind: 'container', container: { kind: 'surface', surfaceId: scope.surfaceId } } }
type ObservedFile = { snapshot: ComponentProjectSnapshot; file: ComponentProjectFile; unavailable?: boolean
  /** ACK projections are explained values, not actual Session captures of that revision. */
  captured?: boolean
  /** Offset continuation reads this immutable capture, even after an ACK advances other observations. */
  pagination?: { snapshot: ComponentProjectSnapshot; file: ComponentProjectFile; query?: string | string[]; end?: number;
    search?: { offset: number; pending: number[] } } }

/** The file adapter accepts authored settings; canonical identity and structure stay with their owners. */
export function componentProjectSettings(snapshot: ComponentProjectSnapshot, content: string) {
  const value: unknown = JSON.parse(content)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('工程设置需要 JSON 对象')
  const settings: Record<string, unknown> = {}, project = snapshot.model.project
  for (const [key, item] of Object.entries(value)) {
    if (['title', 'background', 'designTokens', 'playback'].includes(key)) settings[key] = item
    else if (!['id', 'revision', 'schemaVersion'].includes(key)
      && !equalComponentValue(item, project[key as keyof CourseProjectV10]))
      throw new Error(`project.json 的 ${key} 不是设置字段；请通过已观察的对象、页面或资源路径修改，原输入已保留。`)
  }
  return courseSettingsInputSchema.parse(settings)
}

/** Translate a captured file projection into the existing formal edits; never a second store. */
export function canonicalComponentFileEdits(snapshot: ComponentProjectSnapshot, file: ComponentProjectFile,
  content: string | undefined, source?: ContentApplySource, input?: ComponentProjectFileInput, diagnostics: ContentApplyDiagnostic[] = [], currentSpatialViewport?: ComponentSpatialPose): ComponentEdit[] {
  const originalProject = snapshot.model.project, binding = file.binding
  const project = input?.resourceEdits?.length ? { ...originalProject, assets: { ...originalProject.assets,
    ...Object.fromEntries(input.resourceEdits.map(edit => [edit.asset.id, edit.asset])) } } : originalProject
  if (!binding) throw new Error('工程文件没有正式字段绑定')
  if (binding.kind === 'project-settings') {
    if (content === undefined) throw new Error('工程设置需要 JSON 源文')
    const settings = componentProjectSettings(snapshot, content)
    if (settings.background?.source) throw new Error('背景图片来源请使用 course.configure，软件会登记图片资源')
    return courseSettingsEdits(project, settings)
  }
  if (binding.kind === 'theme') {
    if (content === undefined) throw new Error('主题文件需要 CSS 源文')
    const assets: Record<string, { assetId: string }> = {}
    for (const { reference } of cssUrlReferences(content)) {
      const path = assetReferencePath(reference)
      const asset = path && Object.values(project.assets).find(asset => asset.path === path)
      if (asset) assets[path!] = { assetId: asset.id }
    }
    const { assets: _oldBindings, ...theme } = project.theme ?? {}
    return [{ type: 'project.theme.set', theme: { ...theme, css: content, ...(Object.keys(assets).length ? { assets } : {}) } }]
  }
  if (binding.kind === 'definition') {
    if (content === undefined) throw new Error('共享定义需要 JSON 源文')
    const previous = project.definitions[binding.definitionId]
    if (!previous) throw new Error('共享定义已不存在')
    const metadata = componentDefinitionSchema.omit({ id: true, implementation: true }).parse(JSON.parse(content))
    return [{ type: 'definition.set', definition: { ...metadata, id: previous.id, implementation: previous.implementation } }]
  }
  if (binding.kind === 'instance-authoring') {
    if (content === undefined) throw new Error('局部作者记录需要 JSON 源文')
    const value = jsonValueSchema.parse(JSON.parse(content))
    const previous = originalProject.instances[binding.instanceId]?.authoring
    for (const key of ['workbook', 'workbookProgram', 'workbookSnapshot', 'officeView', 'designView', 'programLink', 'programView', 'programOriginal'] as const) {
      if (equalComponentValue(previous?.[key], value && typeof value === 'object' && !Array.isArray(value) ? value[key] : undefined)) continue
      if (key === 'designView') throw new Error('请从分层设计原件修改图层，保留已有的画板引用。')
      if (key === 'programLink') throw new Error('工作空间关联由原件属性管理。请从网页的源码文件或模块路径修改程序。')
      if (key === 'programOriginal' || key === 'programView') throw new Error('保留采用时的网页原稿。请从网页的源码文件或模块路径修改程序。')
      if (key === 'workbookSnapshot') throw new Error('请保留解除联动时的读数快照。通过工作簿原件重新连接此网页可替换快照。')
      throw new Error(key === 'officeView' ? '请从内嵌文档修改显示范围，保留已有的原件引用。' : '请通过工作簿原件路径修改联动，保留作者记录中已有的原件引用。')
    }
    const edits: ComponentEdit[] = [{ type: 'authoring.set', instanceId: binding.instanceId, path: [], value }]
    const context = file.editingContext
    return context ? presentationComponentEdits(originalProject, context.surfaceId, context.stateId, edits) : edits
  }
  if (binding.kind === 'definition-source' || binding.kind === 'instance-source') {
    const target = binding.kind === 'definition-source'
      ? { kind: 'definition' as const, definition: project.definitions[binding.definitionId]! }
      : { kind: 'instance' as const, instanceId: binding.instanceId }
    if (target.kind === 'definition' && !target.definition) throw new Error('共享定义已不存在')
    const sourceEdits = (implementation: Extract<import('../../../shared/contracts/component-platform').ComponentImplementation, { kind: 'source' }>, files?: Extract<ComponentEdit, { type: 'component.files.set' }>) => file.authorSource
      ? componentAuthorSourceEdits(project, snapshot.model.resources, target, file.authorSource.prepared, implementation, files, file.authorSource.dependencyId)
      : componentSourceAuthoringEdits(target, implementation, files)
    if (file.kind === 'asset' && file.sourceFile && file.implementation?.workspace) {
      const bytes = input?.bytes ?? (content !== undefined ? new TextEncoder().encode(content) : undefined)
      if (!bytes) throw new Error('组件原文件需要原始字节或文本')
      const captured = file.sourceFile, ownerId = captured.privateOwner ? file.implementation.workspace.ownerId : crypto.randomUUID()
      return sourceEdits(
        { ...file.implementation, workspace: { ...file.implementation.workspace, ownerId } },
        { type: 'component.files.set', ownerId, expectedFiles: captured.privateOwner ? captured.files : null, files: { ...captured.files, [captured.path]: bytes } })
    }
    const prepared = source ?? (content !== undefined ? componentFileContentSource(file, content, input) : undefined)
    if (prepared?.kind !== 'data' || !prepared.implementation) throw new Error('共享源码没有可应用实现')
    if (prepared.implementation.kind !== 'source') throw new Error('源码入口需要源码实现')
    return [...(prepared.componentFiles ?? []).slice(1), ...sourceEdits(prepared.implementation, prepared.componentFiles?.[0])]
  }
  if (binding.kind === 'spatial') {
    if (content === undefined) throw new Error('空间镜头需要 JSON 源文')
    const edit = binding.graphScope
      ? prepareSpatialGraphSourceEdit(project, binding.graphScope, JSON.parse(content), binding.refs, binding.objectPaths, currentSpatialViewport)
      : prepareSpatialSourceEdit(project, binding.surfaceId, JSON.parse(content), binding.refs, binding.objectPaths, currentSpatialViewport)
    const previousDefault = componentContainers(project).find(surface => surface.id === binding.surfaceId)?.spatial?.defaultPathId
    if (edit.type === 'spatial.set' && previousDefault && !edit.spatial.paths?.some(path => path.id === previousDefault)
      && edit.spatial.defaultPathId === null) diagnostics.push({ level: 'info', code: 'spatial-default-route-reset', message: '已删除默认路径，默认播放路线已回到按镜头顺序。' })
    return [edit]
  }
  if (binding.kind === 'asset') {
    const previous = project.assets[binding.assetId]
    if (!previous) throw new Error('工程素材已不存在')
    if (file.original || embeddedSourceVersion(previous))
      throw new Error('请读取原件路径并按其说明编辑，不能用普通文本或文件覆盖原件。')
    const bytes = input?.bytes ?? (content !== undefined ? new TextEncoder().encode(content) : undefined)
    if (!bytes) throw new Error('工程素材需要原始字节或文本')
    const expectedBytes = snapshot.model.resources.assets[previous.id]
    if (!expectedBytes) throw new Error('工程素材原始字节尚未提供')
    return [{ type: 'asset.replace', asset: { ...previous, ...input?.assetReplacement, byteLength: bytes.byteLength }, bytes, expectedBytes }]
  }
  if (content === undefined) throw new Error('正文文件需要可读取的源文')
  if (binding.format === 'markdown') {
    const previous = parseDocumentMarkdown(file.content!, { createId: () => crypto.randomUUID() })
    if (previous.status !== 'valid') throw new Error('当前正文投影无法解析')
    bindMarkdownIdentities(previous, binding.document)
    const parsed = parseDocumentMarkdown(content, { previous, recoverUnsupportedBlocks: true, createId: () => crypto.randomUUID(),
      resolveImage: href => {
        const asset = input?.resourceBindings?.[href] ?? Object.values(project.assets).find(asset => asset.path === assetReferencePath(href))
        if (!asset) throw new Error(`正文引用的素材尚未提供：${href}`)
        return { assetId: asset.id, source: { kind: 'project' } }
      } })
    if (parsed.status === 'valid') {
      const edits = flowDocumentEdits(project, binding.surfaceId, parsed.document.content.blocks, project, projectDocumentRanges(parsed.document.content))
      if (parsed.diagnostics.length) {
        diagnostics.push(...parsed.diagnostics.map(issue => ({ level: 'warning' as const, code: 'flow-markdown-partial', message: issue.message, repairable: true })))
        const id = crypto.randomUUID(), bytes = input?.bytes ?? new TextEncoder().encode(content)
        edits.push({ type: 'asset.add', asset: { id, path: `assets/${id}.md`, filename: input?.filename ?? '正文源文.md',
          mimeType: 'text/markdown', byteLength: bytes.byteLength }, bytes })
      }
      return edits
    }
    diagnostics.push(...parsed.diagnostics.map(issue => ({ level: 'warning' as const, code: 'flow-markdown-partial', message: issue.message, repairable: true })))
    // Whole-body HTML fallback loses formal object fences. Keep an unrepresentable draft for repair.
    throw new Error(parsed.diagnostics.map(issue => issue.message).join('\n'))
  }
  const instanceByPath = (path: string) => Object.entries(binding.objectPaths).find(([, observed]) => observed === path)?.[0]
  const context = { assets: project.assets, packageName: (id: string) => id,
    instanceHtml: (id: string, childrenHtml?: string) => `<guoling-instance path="${(binding.objectPaths[id] ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"${childrenHtml === undefined ? '' : ' data-flow-layout-group="true"'}>${childrenHtml ?? ''}</guoling-instance>` }
  const parsed = parseFlowHtml(content, { assets: project.assets, requireResolvedAssets: true, instanceByPath })
  diagnostics.push(...parsed.diagnostics.map(issue => ({ ...issue, repairable: true })))
  const aligned = alignFlowBlocks(parsed.blocks, binding.document.content.blocks, context)
  if (aligned.unresolved.length) throw new Error(`正文引用的组件尚未提供：${aligned.unresolved.join('、')}`)
  const edits = flowDocumentEdits(project, binding.surfaceId, aligned.blocks, project, projectDocumentRanges({ blocks: aligned.blocks }))
  if (diagnostics.some(issue => issue.level !== 'info')) {
    const id = crypto.randomUUID(), bytes = input?.bytes ?? new TextEncoder().encode(content)
    edits.push({ type: 'asset.add', asset: { id, path: `assets/${id}.html`, filename: input?.filename ?? '正文源文.html',
      mimeType: 'text/html', byteLength: bytes.byteLength }, bytes })
  }
  return edits
}

/** Extract changed fields so an unrelated human field is never overwritten by a complete data file. */
function dataFields(before: unknown, next: z.infer<typeof jsonValueSchema>, path: string[] = []): { path: string[]; value: z.infer<typeof jsonValueSchema> }[] {
  if (equalComponentValue(before, next)) return []
  if (before && typeof before === 'object' && !Array.isArray(before) && next && typeof next === 'object' && !Array.isArray(next)
    && Object.keys(before).every(name => Object.hasOwn(next, name))) {
    return Object.entries(next).flatMap(([name, value]) => dataFields((before as Record<string, unknown>)[name], value, [...path, name]))
  }
  return [{ path, value: next }]
}
export function componentFileContentSource(file: ComponentProjectFile, content: string, input?: ComponentProjectFileInput): ContentApplySource {
  if (file.webModule) return { kind: 'data', fields: content === file.content ? []
    : [{ path: ['modules', file.webModule.path], value: content }] }
  if (file.kind === 'structure' && content.trimStart().startsWith('{')) return parseContentObjectSource(JSON.parse(content))
  if (file.kind === 'page' || file.kind === 'html' || file.kind === 'structure') return { kind: 'html', html: content,
    scope: 'target', ...(input?.siblingFiles ? { siblingFiles: input.siblingFiles } : {}),
    ...(input?.resourceNamespace ? { resourceNamespace: input.resourceNamespace } : {}) }
  if (file.kind === 'data') return { kind: 'data', fields: dataFields(JSON.parse(file.content!), jsonValueSchema.parse(JSON.parse(content))) }
  if (file.kind === 'style') {
    const style = z.record(z.string(), jsonValueSchema).parse(JSON.parse(content))
    const previous = JSON.parse(file.content!) as Record<string, unknown>
    for (const name of Object.keys(previous)) if (!Object.keys(style).some(alias => cssStyleName(alias) === cssStyleName(name))) style[name] = null
    return { kind: 'style', style: Object.fromEntries(Object.entries(style).filter(([name, value]) => !equalComponentValue(previous[name], value))) }
  }
  if (file.kind === 'source') {
    const implementation = file.implementation
    if (!implementation) throw new Error('组件源码目标尚未提供实现')
    if (implementation.workspace) {
      const captured = file.sourceFile
      if (!captured) throw new Error('组件源码文件尚未读取')
      const ownerId = captured.privateOwner ? implementation.workspace.ownerId : crypto.randomUUID()
      const files = { ...captured.files, [captured.path]: new TextEncoder().encode(content) }
      return { kind: 'data', fields: [],
        implementation: { ...implementation, workspace: { ...implementation.workspace, ownerId } },
        componentFiles: [{ type: 'component.files.set', ownerId, files, expectedFiles: captured.privateOwner ? captured.files : null }] }
    }
    return { kind: 'data', fields: [], implementation: { ...implementation, source: content } }
  }
  throw new Error('该文件不能作为内容修改目标；素材请通过内容资源入口应用。')
}

/** Thin path adapter. Captured observations are read baselines, never a mutable author store. */
export class ComponentProjectFileCoordinator {
  private readonly focusedTargets = new Map<string, { path: string; project?: string }>()
  private readonly reads = new Map<string, Map<string, ObservedFile>>()
  private readonly listings = new Map<string, Map<string, { snapshot: ComponentProjectSnapshot; files: ComponentProjectFile[] }>>()
  constructor(private readonly host: ComponentProjectFileHost) {}
  stopRun(runId: string): void {
    this.reads.delete(runId); this.listings.delete(runId); this.focusedTargets.delete(runId)
  }

  /** Only paths actually included in the initial selection brief become edit bases. */
  observeProgramFiles(runId: string, snapshot: ComponentProjectSnapshot, paths: readonly string[]) {
    if (!paths.length) return
    this.remember(runId, snapshot, authoringFiles(snapshot, undefined, 'entry.html').filter(file => paths.includes(file.path)))
  }

  computeMember(runId: string, snapshot: ComponentProjectSnapshot, path: string) {
    const seen = this.reads.get(runId)?.get(fileKey(snapshot.documentId, path))
    const sameRevision = seen?.captured && !seen.unavailable && seen.snapshot.epoch === snapshot.epoch && seen.snapshot.revision === snapshot.revision
    const file = sameRevision ? seen.file : this.explicitTaskFile(runId, snapshot, path, undefined, { kind: 'document' },
      authoringFiles(snapshot, undefined, path)).file
    if (file.target?.kind !== 'instance') return
    // The current HTML and the adopted source folder can differ. Pass the
    // requested projection without rebasing a member edit onto the live page.
    if (!file.programMember) {
      if (file.kind !== 'html' || file.content === undefined) return
      return { name: path, bytes: new TextEncoder().encode(file.content) }
    }
    const text = file.content
    if (text === undefined) throw new Error(`网页原稿「${path}」无法按 UTF-8 文本读取。`)
    if (!sameRevision) this.remember(runId, snapshot, [copyComponentProjectFile(file, { path })])
    return { name: file.programMember.path, bytes: new TextEncoder().encode(text), instanceId: file.target.instanceId }
  }

  /** Real current file entrances accompany a repairable failure; no synthetic Source API. */
  private repairDetails(runId: string, snapshot: ComponentProjectSnapshot, original: ComponentProjectFile, inputPath: string, selector?: string) {
    const all = authoringFiles(snapshot, original.observedState)
    const current = all.find(file => sameFile(original, file))
    const target = current?.target ?? original.target
    const scope: ComponentProjectFileScope = target?.kind === 'instance' ? { kind: 'instance', instanceId: target.instanceId }
      : target?.container.kind === 'surface' ? { kind: 'surface', surfaceId: target.container.surfaceId } : { kind: 'document' }
    const binding = current?.binding ?? original.binding
    const definitionId = binding?.kind === 'definition' || binding?.kind === 'definition-source' ? binding.definitionId : undefined
    const scoped = target ? componentProjectScopeFiles(snapshot.model.project, all, scope) : all.filter(file => sameFile(original, file)
      || definitionId && (file.binding?.kind === 'definition' || file.binding?.kind === 'definition-source') && file.binding.definitionId === definitionId)
    const candidates = scoped.filter(file => sameFile(original, file)
      || (original.kind === 'structure' || original.contentEditUnavailable)
        && (['html', 'data'].includes(file.kind) || file.binding?.kind === 'flow'))
    const observationScope = this.host.scope?.(runId, selector, snapshot) ?? { kind: 'document' }
    const prefix = fileKey(snapshot.documentId, '', observationScope), reads = this.reads.get(runId)
    const observations = [...(reads?.entries() ?? [])].filter(([savedKey, seen]) => savedKey.startsWith(prefix)
      && !seen.unavailable && seen.snapshot.epoch === snapshot.epoch).map(([, seen]) => seen)
    const refreshPaths: string[] = []
    const files = candidates.flatMap(file => {
      // A natural path may now name another object under an old read alias.
      // Prefer the already observed identity, exactly as successful receipts do.
      const known = observations.find(seen => sameFile(seen.file, file))
      if (known) return [{ ...file, path: known.file.path }]
      const occupied = reads?.get(fileKey(snapshot.documentId, file.path, observationScope))
      if (occupied && (occupied.unavailable || !sameFile(occupied.file, file))) refreshPaths.push(file.path)
      return [file]
    })
    return { path: inputPath, currentRevision: snapshot.revision, ...layoutContext(current),
      files: listedFiles(files), ...(refreshPaths.length ? { refreshPaths, next: '部分当前路径与旧观察别名重名；按 repair.read 用 file.read refresh:true 局部刷新该文件。' } : {}),
      repair: { read: files.filter(file => sameFile(original, file)).map(file => ({ tool: 'file.read', input: { source: 'project', ...(selector ? { project: selector } : {}), path: file.path, ...(refreshPaths.includes(file.path) ? { refresh: true } : {}) } })),
        write: '读取对应当前源文后，用 project.apply 的 content/from/edits 修改同一路径；.content.html 可直接改 HTML/CSS/页内脚本，.data.json 需保留专业数据合同，主 Source 及依赖可完整续读和改写。',
        ...(current?.frame ? { geometry: { tool: 'object.update', properties: ['frame', 'rotation'],
          next: '用该对象已观察的 target 显式修改 properties.frame；内容改写保留当前正式 frame。' } } : {}) } }
  }

  private directory(runId: string, current: ComponentProjectSnapshot, scope: ComponentProjectFileScope, offset: number,
    filter?: { path?: string; query?: string; refresh?: boolean }, search?: string | string[]) {
    const prefix = filter?.path?.replace(/\/$/, ''), query = filter?.query?.toLowerCase()
    const listingKey = key(current.documentId, JSON.stringify([scope, prefix, query, search]))
    const listings = this.listings.get(runId) ?? new Map<string, { snapshot: ComponentProjectSnapshot; files: ComponentProjectFile[] }>()
    let captured = offset && !filter?.refresh ? listings.get(listingKey) : undefined
    if (captured && captured.snapshot.epoch !== current.epoch) throw new Error('工程身份已变化，请从目录开头重新读取。')
    if (offset && !captured && !filter?.refresh) throw new Error('目录续页尚未读取，请从目录开头重新读取。')
    if (!captured) {
      const files = componentProjectScopeFiles(current.model.project, authoringFiles(current, scope.state, scopeFileRequest(scope)), scope)
      captured = { snapshot: current, files: files.filter(file => (!prefix || file.path === prefix || file.path.startsWith(prefix + '/'))
        && (!query || file.path.toLowerCase().includes(query) || file.name?.toLowerCase().includes(query))) }
      listings.set(listingKey, captured); this.listings.set(runId, listings)
    }
    return captured
  }

  private async grepScope(runId: string, current: ComponentProjectSnapshot, scope: ComponentProjectFileScope,
    { query, offset = 0, limit = 20, version, refresh }: z.infer<typeof ordinaryProjectSchemas['file.grep']>): Promise<ToolResult> {
    const { snapshot, files } = this.directory(runId, current, scope, offset, { refresh }, query)
    if (version && version !== sourceVersion(snapshot)) return failure('version-conflict', '工程文件版本已经改变，请读取当前稿。')
    const matches = [], observed: ComponentProjectFile[] = []
    const count = Math.min(limit, 1000)
    let skip = offset, used = 0, more = false
    // Search the authorized text projections. Binary originals remain available
    // through their explicit file readers without launching a conversion here.
    search: for (const file of files) {
      await prepareComponentProjectFileSource(file)
      if (!file.content) continue
      const found = literalTextMatches(file.content, query, { limit: skip + count - matches.length + 1 })
      if (found.matches.length <= skip) { skip -= found.matches.length; continue }
      const previous = this.reads.get(runId)?.get(fileKey(current.documentId, file.path, scope))
      const conflict = previous && !sameFile(previous.file, file)
      for (const match of found.matches.slice(skip)) {
        const row = { ...match, path: file.path, ...(conflict && { refresh: true }) }
        used += modelJsonBytes(row) + 1
        if (matches.length >= count || (matches.length && used > MODEL_DELIVERY_BYTES - 1024)) { more = true; break search }
        if (!conflict && observed.at(-1) !== file) observed.push(file)
        matches.push(row)
      }
      skip = 0
    }
    this.remember(runId, snapshot, observed, true, scope)
    return { kind: 'read', data: { query, matches, offset, hasMore: more, ...(more && { nextOffset: offset + matches.length }),
      revision: snapshot.revision, currentRevision: current.revision, version: sourceVersion(snapshot),
      ...(snapshot.revision !== current.revision && { staleSnapshot: true }),
      ...(matches.some(hit => hit.refresh) && { next: '标记 refresh 的命中与先前路径重名，请按 path 用 file.read refresh:true 读取当前文件。' }) } }
  }

  /** Ordinary target reads and file.list introduce paths through this existing observation owner. */
  listScope(runId: string, current: ComponentProjectSnapshot, scope: ComponentProjectFileScope, offset = 0, limit = 100, selector?: string,
    filter?: { path?: string; query?: string; refresh?: boolean }) {
    const captured = this.directory(runId, current, scope, offset, filter)
    const metadata = { offset, total: captured.files.length, revision: captured.snapshot.revision, currentRevision: current.revision,
      version: sourceVersion(captured.snapshot),
      ...(captured.snapshot.revision !== current.revision ? { staleSnapshot: true } : {}),
      basis: scope.state ? 'state-data-style-and-base-source' : 'base',
      note: `${scope.state ? 'data/style 为所选展示状态的有效内容；组件源码仍是基态。HTML/页面结构的状态修改使用该状态目标的 object.update、presentation.update。' : '这些工程文件是基础作者内容。'}limit 是目录项数上限，交付容量可能提前分页；续页把返回的 nextOffset 传给 file.list 的 offset，并沿用 project 或 source=project。` }
    const requestedEnd = Math.min(captured.files.length, offset + Math.min(limit, 1000))
    const files: Array<ReturnType<typeof listedFiles>[number] & { target?: string }> = []
    const publishTargets: Array<() => void> = []
    let end = Math.min(offset, captured.files.length)
    // Page complete directory records before the generic public preview can
    // shorten their paths or replace items with null. Reserve the same envelope
    // headroom as file.read; the largest possible cursor is counted upfront.
    let used = modelJsonBytes({ kind: 'read', data: { files, ...metadata, nextOffset: captured.files.length } })
    while (end < requestedEnd) {
      const file = captured.files[end]!, target = this.host.target?.(runId, captured.snapshot, file, selector)
      const entry = { ...listedFiles([file])[0]!, ...(target ? { target: target.target } : {}) }
      const bytes = modelJsonBytes(entry) + (files.length ? 1 : 0)
      if (used + bytes > MODEL_DELIVERY_BYTES - 1024) {
        if (!files.length) throw new Error('单个目录项超出本次交付容量；请按已知路径 file.read，或用已观察的页面/对象 target 限定 project。')
        break
      }
      files.push(entry); used += bytes; end++
      if (target) publishTargets.push(target.publish)
    }
    const result = { files, ...metadata, ...(end < captured.files.length ? { nextOffset: end } : {}) }
    const delivered = captured.files.slice(offset, end)
    const start = this.host.coeditRevision?.(runId, current.documentId)
    if (start === undefined || start === captured.snapshot.revision) this.remember(runId, captured.snapshot, delivered, true, scope)
    else {
      // A directory conveys names, not the author's latest source. Keep
      // explicit reads and introduce new aliases only on the send-time basis.
      const initial = this.host.committedRevision?.(current, start)
      if (initial) {
        const prior = new Map(authoringFiles(initial, scope.state, scopeFileRequest(scope)).map(file => [file.path, file]))
        const reads = this.reads.get(runId)
        this.remember(runId, initial, delivered.flatMap(file => {
          const original = prior.get(file.path)
          return original && sameFile(file, original) && !reads?.has(fileKey(current.documentId, file.path, scope)) ? [original] : []
        }), true, scope)
      }
    }
    publishTargets.forEach(publish => publish())
    return result
  }

  private remember(runId: string, snapshot: ComponentProjectSnapshot, files: ComponentProjectFile[], captured = true, scope: ComponentProjectFileScope = { kind: 'document' }): void {
    const reads = this.reads.get(runId) ?? new Map()
    // Session reads clone the same immutable version. Share that capture inside this observation owner.
    if (captured) snapshot = [...reads.values()].find(seen => seen.captured && seen.snapshot.documentId === snapshot.documentId
      && seen.snapshot.epoch === snapshot.epoch && seen.snapshot.revision === snapshot.revision)?.snapshot ?? snapshot
    for (const file of files) {
      const savedKey = fileKey(snapshot.documentId, file.path, scope), seen = reads.get(savedKey)
      // Browsing an unchanged directory is not a new content read. Keep the
      // immutable continuation, but never carry it across an identity/version change.
      const pagination = seen && seen.snapshot.epoch === snapshot.epoch && seen.snapshot.revision === snapshot.revision
        && sameFile(seen.file, file) ? seen.pagination : undefined
      reads.set(savedKey, { snapshot, file, captured, ...(pagination ? { pagination } : {}) })
    }
    this.reads.set(runId, reads)
  }

  /** Initial create publishes the actual page addresses together with its document target. */
  createdSurfaceReceipts(runId: string, snapshot: ComponentProjectSnapshot) {
    const files = componentProjectFiles(snapshot.model.project, snapshot.model.resources)
      .filter(file => file.kind === 'structure' && surfaceIdOf(file))
    this.remember(runId, snapshot, files, false)
    return componentSurfaces(snapshot.model.project).map(surface => ({
      surfaceId: surface.id, title: surface.title, kind: surface.kind, childCount: surface.childIds.length,
      ...this.pageAddress(runId, snapshot, files.find(file => surfaceIdOf(file) === surface.id)),
    }))
  }

  private pageAddress(runId: string, snapshot: ComponentProjectSnapshot, file: ComponentProjectFile | undefined, selector?: string): { path?: string; target?: string } {
    if (!file) return {}
    const target = this.host.target?.(runId, snapshot, file, selector)
    target?.publish()
    return { path: file.path, ...(target ? { target: target.target } : {}) }
  }

  forgetDocument(runId: string, documentId: string): void {
    const reads = this.reads.get(runId)
    for (const savedKey of reads?.keys() ?? []) if (savedKey.startsWith(`${documentId}\u0000`)) reads!.delete(savedKey)
  }

  /** Advance only values explained by this run's durable command; never absorb unread human edits. */
  acknowledge(runId: string, documentId: string, epoch: string, revision: number | undefined, command: ComponentOperationBatch): void {
    const reads = this.reads.get(runId)
    if (!reads) return
    const driver = new CourseV10Driver()
    const projected = new Map<ComponentProjectSnapshot, { snapshot: ComponentProjectSnapshot; files: ComponentProjectFile[] } | null>()
    for (const [pathKey, seen] of reads) {
      if (seen.snapshot.documentId !== documentId || seen.snapshot.epoch !== epoch || seen.unavailable) continue
      // A rebuilt program may include unpublished manual edits. Only the
      // member actually submitted is acknowledged, in contentReceipt.
      if (seen.file.programMember) continue
      if (!projected.has(seen.snapshot)) {
        try {
          // A candidate contains just our earlier edits. Only a committed
          // receipt may advance the observation to a new session revision.
          const projectedRevision = revision === undefined ? seen.snapshot.revision : Math.max(revision, seen.snapshot.revision)
          const model = driver.withRevision(driver.apply(seen.snapshot.model,
            captureComponentOperation(seen.snapshot.model.project, command.edits)), projectedRevision)
          if (model.kind !== 'course-v10') throw new Error('工程格式已变化')
          const snapshot = { ...seen.snapshot, revision: projectedRevision, model }
          projected.set(seen.snapshot, { snapshot, files: componentProjectFiles(model.project, model.resources) })
        } catch {
          // A command that cannot be expressed on this older observation does not make current content read.
          projected.set(seen.snapshot, null)
        }
      }
      const next = projected.get(seen.snapshot)
      if (!next) continue
      let candidates: ComponentProjectFile[]
      try { candidates = seen.file.observedState ? authoringFiles(next.snapshot, seen.file.observedState) : next.files }
      catch { reads.set(pathKey, { ...seen, unavailable: true }); continue }
      let file = candidates.find(file => sameFile(seen.file, file))
      const dependencyId = seen.file.authorSource?.dependencyId
      if (!file && dependencyId) {
        // A local Source edit may fork a shared dependency. Follow only that command's actual copy.
        const copies = command.edits.filter((edit): edit is Extract<ComponentEdit, { type: 'definition.set' }> =>
          edit.type === 'definition.set' && edit.sourceOriginId === dependencyId)
        file = candidates.find(candidate => copies.some(edit => candidate.authorSource?.dependencyId === edit.definition.id)
          && sameFile({ ...seen.file, authorSource: { ...seen.file.authorSource!, dependencyId: candidate.authorSource!.dependencyId } }, candidate))
      }
      if (file?.binding?.kind === 'spatial' && seen.file.binding?.kind === 'spatial') {
        const observed = observeSpatialSource(next.snapshot.model.project, file.binding.surfaceId, file.binding.objectPaths, seen.file.binding.refs)
        file = { ...file, content: JSON.stringify(observed.source, null, 2), binding: { ...file.binding, refs: observed.refs, ...(seen.file.binding.graphScope ? { graphScope: seen.file.binding.graphScope } : {}) } }
      }
      reads.set(pathKey, file ? { snapshot: next.snapshot, file: copyComponentProjectFile(file, { path: seen.file.path }), ...(seen.pagination ? { pagination: seen.pagination } : {}) }
        : { ...seen, unavailable: true })
    }
  }

  /** Other file-addressed tools share the observed identity instead of resolving a renamed path again. */
  captureFile(runId: string, current: ComponentProjectSnapshot, path: string, requireObserved = false, selector?: string): { snapshot: ComponentProjectSnapshot; file: ComponentProjectFile } {
    const scope = this.host.scope?.(runId, selector, current)
    const seen = this.reads.get(runId)?.get(fileKey(current.documentId, path, scope))
    if (seen && seen.snapshot.epoch !== current.epoch) throw new Error('工程身份已变化，请读取当前工程文件。')
    if (seen?.unavailable) throw new Error('原工程文件目标已不存在或类型已变化；请用 file.list 或 file.read 指定 source=project 读取当前文件。')
    if (seen) return seen
    if (requireObserved) throw new Error('对象路径尚未观察；请先用 file.list 或 file.read 指定 source=project 读取当前工程文件。')
    const file = componentProjectScopeFiles(current.model.project, authoringFiles(current, scope?.state, path), scope ?? { kind: 'document' }).find(value => value.path === path)
    if (!file) throw new Error(`没有这个工程文件：${path}`)
    return { snapshot: current, file }
  }

  private observedTaskPage(runId: string, snapshot: ComponentProjectSnapshot, path: string, scope: ComponentProjectFileScope) {
    const observed = this.reads.get(runId)?.get(fileKey(snapshot.documentId, path, scope))
    return observed?.file.kind === 'page' && observed.file.target?.kind === 'container'
      && observed.file.target.container.kind === 'surface' ? observed : undefined
  }

  private explicitTaskFile(runId: string, snapshot: ComponentProjectSnapshot, path: string, selector: string | undefined,
    scope: ComponentProjectFileScope, scoped: ComponentProjectFile[]) {
    // Optional page HTML can disappear after native edits. Keep the observed
    // page's identity, without reviving its old writable file content.
    const observedPage = this.observedTaskPage(runId, snapshot, path, scope)
    if (observedPage && (observedPage.snapshot.documentId !== snapshot.documentId || observedPage.snapshot.epoch !== snapshot.epoch))
      throw new Error('工程身份已变化，请读取当前工程文件。')
    const observed = this.reads.get(runId)?.get(fileKey(snapshot.documentId, path, scope))
    const captured = observedPage ?? (observed ? this.captureFile(runId, snapshot, path, true, selector) : undefined)
    const file = captured ? scoped.find(value => sameFile(captured.file, value))
      ?? (observedPage && scoped.find(value => value.kind === 'structure' && equalComponentValue(value.target, observedPage.file.target)))
      : scoped.find(value => value.path === path)
    if (!file) throw new Error(captured ? '原目标已不存在或已移出当前范围；请读取当前目标，不按重名路径替换它。' : `没有这个工程文件：${path}`)
    return { file, captured }
  }

  /** Resolve declared page scopes from a single current snapshot without preparing worker content. */
  creationPageFiles(runId: string, snapshot: ComponentProjectSnapshot, selector: string, paths: readonly string[]) {
    const scope = this.host.scope?.(runId, selector, snapshot) ?? { kind: 'document' }
    const needsHtmlProjection = paths.some(path => /^pages\/[^/]+\.html$/u.test(path)
      && !this.observedTaskPage(runId, snapshot, path, scope))
    const files = componentProjectScopeFiles(snapshot.model.project, authoringFiles(snapshot, scope.state, needsHtmlProjection ? undefined : ''), scope)
    return paths.map(path => {
      try {
        const { file } = this.explicitTaskFile(runId, snapshot, path, selector, scope, files)
        if (file.target?.kind === 'container' && file.target.container.kind === 'surface') return file
      } catch (error) {
        throw new ToolError('invalid-target', `工作单元的页面路径「${path}」不可用。${error instanceof Error ? error.message : ''}请用 file.list 取得当前 pages/ 下的结构路径。`)
      }
      throw new ToolError('invalid-target', `「${path}」不是正式页面目标。请用 file.list 取得现有 pages/ 下的结构路径；需要的新页面先用 project.apply 的 surface.add 建立。`)
    })
  }

  /** Freeze current target geometry for a child task without adopting unread Source or advancing CAS. */
  async taskTargetContext(runId: string, target?: { project?: string; path: string; region?: ComponentFrame }, resumeContext?: unknown,
    captureSnapshot?: (snapshot: ComponentProjectSnapshot) => void) {
    if (!target && resumeContext) {
      if (!this.host.rebaseTarget) throw new Error('当前宿主没有正式子任务目标续接入口')
      const current = await this.host.rebaseTarget(runId, resumeContext)
      const scope = this.host.scope?.(runId, current.project, current.snapshot) ?? { kind: 'document' }
      const files = componentProjectScopeFiles(current.snapshot.model.project, authoringFiles(current.snapshot, scope.state), scope)
      const sameTarget = files.filter(file => {
        const actual = file.target, expected = current.target
        if (!actual || actual.kind !== expected.kind) return false
        return actual.kind === 'instance' ? expected.kind === 'instance' && actual.instanceId === expected.instanceId
          : expected.kind === 'container' && equalComponentValue(actual.container, expected.container)
      })
      const file = sameTarget.find(file => file.kind === current.fileKind)
        ?? sameTarget.find(file => ['html', 'data', 'structure'].includes(file.kind)) ?? sameTarget[0]
      if (!file) throw new Error('原子任务的正式目标已不存在；不能按旧路径或编辑器当前焦点替换它。')
      target = { project: current.project, path: file.path, ...(current.region ? { region: current.region } : {}) }
    }
    const explicit = target, currentTarget = !target ? this.host.currentTarget?.(runId) : undefined
    target ??= currentTarget ? undefined : this.focusedTargets.get(runId)
    const selector = target?.project ?? currentTarget
    let snapshot: ComponentProjectSnapshot
    try { snapshot = await this.host.document(runId, selector, 'read') }
    catch (error) {
      if (explicit) throw error
      return { regionStatus: 'unresolved' as const, reason: '当前任务没有可解析的课件目标；由本次创作意图选择新区域。' }
    }
    const scope = this.host.scope?.(runId, selector, snapshot) ?? { kind: 'document' }
    if (!target && scope.kind === 'document') {
      const focused = this.focusedTargets.get(runId)
      if (focused && (!focused.project || focused.project === selector)) target = focused
    }
    const all = authoringFiles(snapshot, scope.state)
    const scoped = componentProjectScopeFiles(snapshot.model.project, all, scope)
    const selected = target ? this.explicitTaskFile(runId, snapshot, target.path, selector, scope, scoped) : undefined
    const captured = selected?.captured
    const file = selected ? selected.file
      : scope.kind === 'instance' ? scoped.find(value => value.target?.kind === 'instance' && value.target.instanceId === scope.instanceId && ['html', 'data'].includes(value.kind))
        : scope.kind === 'surface' ? scoped.find(value => value.kind === 'structure' && surfaceIdOf(value) === scope.surfaceId) : undefined
    if (!file) {
      return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
        regionStatus: 'unresolved' as const, reason: '当前任务没有明确的局部区域；现有页面不是默认的新内容范围。' }
    }
    const project = scope.state ? resolveComponentPresentation(snapshot.model.project, scope.state.surfaceId, scope.state.stateId) : snapshot.model.project
    const instanceId = file.target?.kind === 'instance' ? file.target.instanceId
      : file.target?.kind === 'container' && file.target.container.kind === 'instance' ? file.target.container.instanceId : undefined
    const container = file.target?.kind === 'container' ? file.target.container
      : instanceId ? owningContainer(project, instanceId) : undefined
    let owner = container
    while (owner?.kind === 'instance' && !project.instances[owner.instanceId]?.container) owner = owningContainer(project, owner.instanceId)
    const surfaceId = owner?.kind === 'surface' ? owner.surfaceId : owner?.kind === 'instance' ? owner.instanceId
      : file.binding?.kind === 'flow' || file.binding?.kind === 'spatial' ? file.binding.surfaceId : undefined
    const surface = componentContainers(project).find(value => value.id === surfaceId)
    const snippets = (id: string) => {
      const instance = project.instances[id]!, definition = project.definitions[instance.definitionId]
      const title = instance.name ?? definition?.title
      const native = textComponentDataSchema.safeParse(instance.data)
      if (native.success) return { ...(title ? { title } : {}), text: plainDocumentText(native.data.content).slice(0, 240) }
      const data = instance.data
      if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return title ? { title } : {}
      const visible = (node: DefaultTreeAdapterTypes.Node): string => node.nodeName === '#text' ? (node as DefaultTreeAdapterTypes.TextNode).value
        : 'tagName' in node && ['script', 'style', 'template'].includes(node.tagName) ? ''
          : 'childNodes' in node ? node.childNodes.map(visible).join(' ') : ''
      const found: string[] = []
      const visit = (node: DefaultTreeAdapterTypes.Node): void => {
        if (found.length >= 4) return
        if ('tagName' in node && ['script', 'style', 'template'].includes(node.tagName)) return
        if ('tagName' in node && /^(h[1-6]|nav|button|a)$/.test(node.tagName)) {
          const text = visible(node).replace(/\s+/g, ' ').trim().slice(0, 80)
          if (text && !found.includes(text)) found.push(text)
        }
        if (found.length < 4 && 'childNodes' in node) node.childNodes.forEach(visit)
      }
      visit(parseFragment(data.html))
      const changes = id === instanceId ? webAuthorChanges(instance) : undefined
      return { ...(title ? { title } : {}), ...(found.length ? { text: found.join(' · ').slice(0, 240) } : {}),
        ...(changes ? { currentEdits: changes } : {}) }
    }
    // Sibling and global frames describe the existing composition, including
    // custom HTML navigation. No neighbor Source or extra write target is exposed.
    const siblingIds = container?.kind === 'instance' ? project.instances[container.instanceId]?.childIds ?? [] : surface?.childIds ?? []
    const globalIds = !surface ? [] : [...project.global.underlay, ...project.global.overlay].filter(id => {
      const instance = project.instances[id]
      return instance && isComponentVisibleAtSurface(instance, surface.id)
    })
    const neighbors = [...new Set([...siblingIds, ...globalIds])].filter(id => id !== instanceId).flatMap(id => {
      const instance = project.instances[id]
      if (!instance || instance.visible === false || !instance.frame) return []
      const parent = owningContainer(project, id)
      return [{ ...snippets(id), frame: structuredClone(instance.frame),
        coordinates: parent?.kind === 'global' ? `global-${parent.plane}` : parent?.kind ?? 'surface' }]
    })
    captureSnapshot?.(snapshot)
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      path: captured?.file.path ?? file.path, ...(captured && captured.file.path !== file.path ? { currentPath: file.path,
        pathNote: 'path 保留本次 run 的已观察身份别名；currentPath 是此快照自然地址，跨 run 需按当前目标重新读取。' } : {}),
      ...layoutContext(file), fileKind: file.kind, target: file.target, ...(file.editingContext ? { editingContext: file.editingContext } : {}),
      ...(selector ? { project: selector } : {}), regionStatus: target?.region ? 'explicit' : instanceId ? 'current-object' : 'unresolved',
      ...(target?.region ? { region: structuredClone(target.region) } : {}),
      ...(!instanceId && !target?.region ? { regionNote: 'viewport 是当前目标的内部尺寸；新内容区域仍由本次意图确定，未默认整页。' } : {}),
      ...(surface ? { surface: { title: surface.title, kind: surface.kind } } : {}),
      ...(instanceId ? { content: snippets(instanceId) } : {}), neighbors }
  }


  /** Materialize the resolved current target for a candidate, without granting a parent document writer. */
  async prepareTaskTargetInputs(runId: string, target?: DelegationTarget, resumeContext?: unknown,
    existingSources: readonly PreparedTaskSource[] = [], includeSnapshot = false): Promise<{
      context: unknown; sources: readonly PreparedTaskSource[]; snapshot?: ComponentProjectSnapshot
    }> {
    let capturedSnapshot: ComponentProjectSnapshot | undefined
    const context = structuredClone(await this.taskTargetContext(runId, target, resumeContext, value => { capturedSnapshot = value }))
    if (!('path' in context)) return { context, sources: [] }
    const { documentId, epoch, revision } = context
    const snapshot = capturedSnapshot!
    if (snapshot.documentId !== documentId || snapshot.epoch !== epoch || snapshot.revision !== revision)
      throw Object.assign(new Error('子任务目标在输入准备期间已变化；请重新准备当前目标。'), { code: 'stale-revision' })
    const scope = this.host.scope?.(runId, context.project, snapshot) ?? { kind: 'document' }
    const all = authoringFiles(snapshot, scope.state)
    const scoped = componentProjectScopeFiles(snapshot.model.project, all, scope)
    // currentPath is the canonical address of an observed alias; never resolve that old alias as another object.
    const entry = scoped.find(file => file.path === (context.currentPath ?? context.path))
    if (!entry) throw new Error('子任务目标已离开本次授权范围，未准备来源。')
    const destination = entry.target
    const localScope: ComponentProjectFileScope | undefined = destination?.kind === 'instance'
      ? { kind: 'instance', instanceId: destination.instanceId, ...(scope.state ? { state: scope.state } : {}) }
      : destination?.kind === 'container' && destination.container.kind === 'instance'
        ? { kind: 'instance', instanceId: destination.container.instanceId, ...(scope.state ? { state: scope.state } : {}) }
        : destination?.kind === 'container' && destination.container.kind === 'surface'
          ? { kind: 'surface', surfaceId: destination.container.surfaceId, ...(scope.state ? { state: scope.state } : {}) }
          : entry.binding?.kind === 'flow' || entry.binding?.kind === 'spatial'
            ? { kind: 'surface', surfaceId: entry.binding.surfaceId, ...(scope.state ? { state: scope.state } : {}) } : undefined
    const sameOwner = (file: ComponentProjectFile) => {
      if (!entry.binding || !file.binding) return false
      if (entry.binding.kind === 'definition' || entry.binding.kind === 'definition-source')
        return (file.binding.kind === 'definition' || file.binding.kind === 'definition-source')
          && file.binding.definitionId === entry.binding.definitionId
      return equalComponentValue(file.binding, entry.binding)
    }
    const selected = localScope ? componentProjectScopeFiles(snapshot.model.project, scoped, localScope)
      : scoped.filter(file => file === entry || sameOwner(file) || entry.references?.some(ref => ref.path === file.path))
    const { files, sources } = await ComponentProjectFileCoordinator.captureTaskFiles(snapshot, selected, existingSources)
    const entryInput = files.find(file => file.projectPath === entry.path)
    if (!entryInput) throw new Error('子任务目标未包含在已准备来源中。')
    // A run-local selector cannot authorize a child. Formal identity is enough
    // for the existing rebase owner; child tools use their own current grants.
    const { project: _parentProject, ...frozenContext } = context
    return {
      ...(includeSnapshot ? { snapshot } : {}),
      context: { ...frozenContext, inputs: {
        entry: { ...entryInput, read: { tool: 'file.read', path: entryInput.path } },
        files, access: 'frozen-input',
        note: '这些路径是任务工作空间内的冻结来源，用 file.read 读取；材料副本不是正式工程写入。实际交付方式和可写目标以本次宿主授权为准。',
      } },
      sources,
    }
  }

  /** Project only the already authorized producer pages from their original snapshot. */
  static async captureSurfaceSources(snapshot: ComponentProjectSnapshot, surfaces: readonly { surfaceId: string; stateId?: string }[]) {
    const selected = new Map<string, ComponentProjectFile>()
    for (const { surfaceId, stateId } of surfaces) {
      const state = stateId ? { surfaceId, stateId } : undefined
      const files = authoringFiles(snapshot, state)
      for (const file of componentProjectScopeFiles(snapshot.model.project, files, { kind: 'surface', surfaceId, state }))
        selected.set(file.path, file)
    }
    return (await this.captureTaskFiles(snapshot, [...selected.values()], [])).sources
  }

  private static async captureTaskFiles(snapshot: ComponentProjectSnapshot, selected: ComponentProjectFile[],
    existingSources: readonly PreparedTaskSource[]) {
    const { documentId, epoch, revision } = snapshot
    const version = `document:${documentId}:${epoch}:${revision}`
    const captures: Array<{ file: ComponentProjectFile; bytes: Uint8Array }> = []
    for (const file of selected) {
      await prepareComponentProjectFileSource(file)
      const bytes = file.bytes ?? (file.content === undefined ? undefined : new TextEncoder().encode(file.content))
      if (bytes === undefined) throw new Error(`子任务目标依赖没有可读取内容：${file.path}`)
      captures.push({ file, bytes: new Uint8Array(bytes) })
    }
    const sourceIdentity = (file: ComponentProjectFile) => `project:${documentId}#project:${file.path}`
    const sourceImports = new Map<string, string[] | undefined>()
    const moduleBindings = captures.map(({ file }) => {
      if (!file.implementation) return undefined
      const bindings = Object.entries(sourceModuleBindings(file.implementation)).flatMap(([specifier, owner]) => {
        const isEntry = (candidate: ComponentProjectFile) => candidate.implementation
          && (!candidate.implementation.workspace || candidate.sourceFile?.path === candidate.implementation.workspace.entry)
        const local = captures.filter(({ file: candidate }) => isEntry(candidate)
          && equalComponentValue(candidate.binding, file.binding) && candidate.authorSource?.dependencyId === owner)
        const shared = local.length ? local : captures.filter(({ file: candidate }) => isEntry(candidate)
          && (file.imports?.[specifier] === candidate.path || candidate.binding?.kind === 'definition-source'
            && candidate.binding.definitionId === owner && !candidate.authorSource?.dependencyId))
        if (shared.length !== 1) {
          // Existing source health permits dormant unresolved declarations. Only
          // an actually consumed owner may turn absence into a capture failure.
          const live = liveSourceOwners(snapshot.model.project, file.implementation!, snapshot.model.resources, sourceImports)
          if (!shared.length && !live.modules.get(file.implementation!)?.has(owner)) return []
          throw new TaskSourceBindingError(`源码 ${file.path} 的模块 ${specifier} 未包含唯一的已授权实现入口`)
        }
        return [[specifier, { source: sourceIdentity(shared[0]!.file), version }] as const]
      })
      return bindings.length ? Object.fromEntries(bindings) : undefined
    })
    // Existing explicit current-project captures can be reused only as a complete set from the same version.
    const reused = captures.map(({ file, bytes }, captureIndex) => existingSources.find(source => source.version === version
      && source.source.endsWith(`#project:${file.path}`) && source.name.endsWith('/' + file.path)
      && equalComponentValue(source.moduleBindings, moduleBindings[captureIndex])
      && source.bytes.byteLength === bytes.byteLength && source.bytes.every((value, index) => value === bytes[index])))
    const prefixes = reused.map((source, index) => source?.name.slice(0, -(captures[index]!.file.path.length + 1)))
    const reuseAll = captures.length > 0 && reused.every(source => source !== undefined) && new Set(prefixes).size === 1
    const occupied = existingSources.map(source => source.name.replace(/\\/g, '/').toLowerCase())
    let prefix = '__task_target'
    for (let suffix = 2; occupied.some(name => name === prefix || name.startsWith(prefix + '/') || prefix.startsWith(name + '/')); suffix++)
      prefix = `__task_target-${suffix}`
    const files = captures.map(({ file }, index) => ({
      projectPath: file.path, path: reuseAll ? reused[index]!.name : `${prefix}/${file.path}`, kind: file.kind,
      ...(file.sourceFile ? { sourcePath: file.sourceFile.path } : {}),
      ...(file.authorSource?.dependencyId ? { dependencyId: file.authorSource.dependencyId } : {}),
      ...(file.implementation?.moduleBindings ? { moduleBindings: file.implementation.moduleBindings } : {}),
      ...(file.implementation?.resourceBindings ? { resourceBindings: file.implementation.resourceBindings } : {}),
    }))
    return {
      files,
      sources: reuseAll ? [] : captures.map(({ file, bytes }, index) => ({
        source: sourceIdentity(file), name: files[index]!.path,
        mimeType: file.mimeType ?? (file.kind === 'asset' ? 'application/octet-stream' : 'text/plain'), bytes, version,
        ...(moduleBindings[index] ? { moduleBindings: moduleBindings[index] } : {}),
        modelRole: file.builtinSource || file.path === componentProjectApiReferencePath ? 'standard-runtime' as const : file.kind === 'asset' ? 'asset' as const : 'author-content' as const,
      })),
    }
  }

  /** Introduce result addresses only from existing ACK projections; never adopt unread human values. */
  private async contentReceipt(runId: string, selector: string | undefined, inputPath: string,
    baseline: ComponentProjectSnapshot, original: ComponentProjectFile, result: ContentApplyResult,
    scope: ComponentProjectFileScope = { kind: 'document' }, enhancementId?: string,
    committedSnapshot?: ComponentProjectSnapshot, patch?: { changes: SourceRangeChange[]; pageEnd?: number }): Promise<ToolResult> {
    const data = { path: inputPath, ...publicContentApplyReceipt(result) }
    if (result.commit !== 'committed' && result.commit !== 'unchanged') {
      const needsObservation = result.receipt?.status === 'conflict'
        || result.diagnostics.some(item => /(?:stale|conflict|read-basis|project-changed|target-not-found|not-observed)/.test(item.code))
      if (result.commit === 'not_committed' && !needsObservation) return { kind: 'read', data: { ...data,
        diagnostics: result.diagnostics.map(item => ({ ...item, file: item.file ?? inputPath, repairable: item.repairable ?? true })),
        repair: { kind: 'input', next: '仅修正本项诊断指出的输入；本批已提交项保留，不重新应用成功项。' } } }
      let repair = this.repairDetails(runId, baseline, original, inputPath, selector)
      try { repair = this.repairDetails(runId, committedSnapshot ?? await this.host.document(runId, selector, 'read'), original, inputPath, selector) } catch { /* captured paths remain readable repair context */ }
      if (result.commit === 'unknown') return { kind: 'read', data: { ...data, ...repair,
        repair: { read: repair.repair.read, next: '本次提交效果未知；保留原回执，先沿原操作和当前文件查证，不重新应用原输入。' } } }
      return { kind: 'read', data: { ...data, ...repair, diagnostics: result.diagnostics.map(item => ({ ...item, file: item.file ?? inputPath, repairable: item.repairable ?? true })) } }
    }
    if (original.programMember) this.remember(runId, baseline, [original], false, scope)
    const resolvesPaths = result.insertedIds.length > 0 || ['definition', 'definition-source', 'instance-source'].includes(original.binding?.kind ?? '')
    if (!resolvesPaths && !original.programViewport && !patch)
      return { kind: 'read', data }
    try {
      const after = committedSnapshot ?? await this.host.document(runId, selector, 'read')
      if (!resolvesPaths) {
        // Content writes preserve identity. Read geometry from its owner instead
        // of materializing every source/project file once per batch child.
        const state = scope.state
        if (state && !componentContainers(after.model.project).find(value => value.id === state.surfaceId)
          ?.presentation?.states.some(value => value.id === state.stateId)) throw new Error('展示状态已不存在，请读取当前目标。')
        const project = state ? resolveComponentPresentation(after.model.project, state.surfaceId, state.stateId) : after.model.project
        const layouts = componentProjectLayoutViewports(project), target = original.target
        const instanceId = target?.kind === 'instance' ? target.instanceId
          : target?.kind === 'container' && target.container.kind === 'instance' ? target.container.instanceId : undefined
        const instance = instanceId ? project.instances[instanceId] : undefined
        const viewport = instanceId ? layouts.instances.get(instanceId)
          : target?.kind === 'container' ? target.container.kind === 'surface' ? layouts.surfaces.get(target.container.surfaceId)
            : target.container.kind === 'global' ? layouts.fallback : undefined : undefined
        let updatedSource
        const ack = result.receipt
        if (patch && instance && ack?.status === 'applied' && ack.beforeRevision === baseline.revision
          && after.revision === ack.revision && after.documentId === baseline.documentId && after.epoch === baseline.epoch) {
          const files = componentProjectScopeFiles(after.model.project, authoringFiles(after, state, original), scope)
          const file = files.find(item => item.path === inputPath && sameFile(item, original)) ?? files.find(item => sameFile(item, original))
          if (file) updatedSource = updatedHtml(original, file, after.revision, patch.changes, patch.pageEnd, selector)
        }
        return { kind: 'read', data: { ...data, ...(updatedSource && { updatedSource }), ...(instance?.frame ? { frame: structuredClone(instance.frame) } : {}),
          ...(viewport ? { viewport } : {}) } }
      }
      const currentFiles = authoringFiles(after, scope.state)
      const resolved = componentProjectApplyReceiptFiles(baseline, original, result, after, scope, currentFiles)
      // Result paths are lazy metadata. Prepare only their builtin closures before
      // copying or returning Source values, just as an explicit file.read does.
      await Promise.all(resolved.files.map(prepareComponentProjectFileSource))
      const prefix = fileKey(baseline.documentId, '', scope), reads = this.reads.get(runId)
      const observations = [...(reads?.entries() ?? [])].filter(([savedKey, seen]) => savedKey.startsWith(prefix)
        && !seen.unavailable && seen.snapshot.epoch === baseline.epoch).map(([, seen]) => seen)
      const explained = [...new Set(observations.map(seen => seen.snapshot))].map(snapshot => ({ snapshot,
        files: authoringFiles(snapshot, scope.state) }))
      const collisions: string[] = [], unread: string[] = [], available = new Set<string>()
      let entryBytesRemaining = Math.floor(MODEL_DELIVERY_BYTES / 3)
      const sourceFacts = new Map<string, { content?: string; complete: boolean; revision: number; currentRevision: number; staleSnapshot?: true } & ReturnType<typeof layoutContext>>()
      for (const file of resolved.files) {
        const writtenEnhancement = enhancementId !== undefined && file.authorSource?.dependencyId === enhancementId
        const occupied = reads?.get(fileKey(baseline.documentId, file.path, scope))
        if (occupied && (occupied.unavailable || !sameFile(occupied.file, file))) { collisions.push(file.path); continue }
        let known = occupied ?? observations.find(seen => sameFile(seen.file, file))
          ?? explained.flatMap(({ snapshot, files }) => {
            const match = files.find(value => sameFile(value, file))
            return match ? [{ snapshot, file: match }] : []
          })[0]
        const committedRevision = result.receipt && 'revision' in result.receipt ? result.receipt.revision : undefined
        if (!known && writtenEnhancement && after.revision === committedRevision) {
          this.remember(runId, after, [file], true, scope)
          known = { snapshot: after, file }
        }
        if (!known) { unread.push(file.path); continue }
        // Metadata relocates only an existing ACK baseline. It never adopts an
        // unread value from the current document just because its path is listed.
        if (!occupied) this.remember(runId, known.snapshot, [copyComponentProjectFile(known.file, { path: file.path })], false, scope)
        available.add(file.path)
        if (file.kind !== 'source' || file.programMember || file.authorSource?.dependencyId && !writtenEnhancement || known.file.content === undefined) continue
        const instanceId = file.target?.kind === 'instance' ? file.target.instanceId : undefined
        const instance = instanceId ? known.snapshot.model.project.instances[instanceId] : undefined
        const implementation = instance && (instance.implementationOverride ?? known.snapshot.model.project.definitions[instance.definitionId]?.implementation)
        const generatedProgramEntry = result.insertedIds.length > 0 && instanceId && !baseline.model.project.instances[instanceId]
          && implementation?.kind === 'builtin' && ['guoling.web', 'guoling.html-program'].includes(implementation.key)
        const writtenSource = original.kind === 'source' && sameFile(original, file)
        if (!generatedProgramEntry && !writtenSource && !writtenEnhancement) continue
        // At the exact commit revision the returned Source is an actual read.
        // Otherwise retain only the command's ACK facts, not a later human edit.
        const captured = after.revision === committedRevision
        const source = captured ? { snapshot: after, file } : known
        if (committedRevision !== undefined && source.snapshot.revision < committedRevision || source.file.content === undefined) continue
        // Submitted bodies are already known through the command ACK. Only a useful,
        // actually delivered generated entry can introduce a new read baseline.
        const entryBytes = new TextEncoder().encode(source.file.content).byteLength
        const complete = !!generatedProgramEntry && !writtenSource && !writtenEnhancement && entryBytes <= entryBytesRemaining
        if (complete) {
          entryBytesRemaining -= entryBytes
          this.remember(runId, source.snapshot, [{ ...source.file, path: file.path }], captured, scope)
        }
        sourceFacts.set(file.path, { ...(complete ? { content: source.file.content } : {}), complete,
          ...layoutContext(source.file), revision: source.snapshot.revision,
          currentRevision: after.revision, ...(source.snapshot.revision !== after.revision ? { staleSnapshot: true } : {}) })
      }
      const currentPath = resolved.primary?.path
      const primary = resolved.primary
      const currentLayout = primary && currentFiles.find(file => sameFile(primary, file))
      return { kind: 'read', data: { ...data, ...layoutContext(currentLayout),
        ...(enhancementId ? { enhancementPath: resolved.files.find(file => file.authorSource?.dependencyId === enhancementId)?.path } : {}),
        files: listedFiles(resolved.files).map(file => ({ ...file, ...sourceFacts.get(file.path) })), currentRevision: after.revision,
        ...(currentPath ? available.has(currentPath) ? { path: currentPath } : { currentPath } : {}),
        ...(collisions.length ? { next: '部分当前文件路径与此前观察重名；按 repair.read 的 file.read refresh:true 局部刷新对应文件。', refreshPaths: collisions,
          repair: { read: collisions.map(path => ({ tool: 'file.read', input: { source: 'project', ...(selector ? { project: selector } : {}), path, refresh: true } })) } }
          : unread.length ? { next: '这些文件路径已有结果，但尚无已观察内容；继续修改前使用 file.read。', readPaths: unread } : {}) } }
    } catch (error) {
      return { kind: 'read', data: { ...data, diagnostics: [...result.diagnostics,
        { level: 'warning', code: 'content-paths-unavailable', message: error instanceof Error ? error.message : String(error) }] } }
    }
  }

  private async applyFiles(runId: string, operationId: string, requestDigest: string,
    input: { project?: string; operations: z.infer<typeof contentApplyFileSchema>[] },
    preparedDocument?: ComponentProjectSnapshot): Promise<ToolResult> {
    if (!this.host.applyBatch) return failure('service-unavailable', '当前宿主没有同批工程内容规划服务。')
    const prepared: { baseline: ComponentProjectSnapshot; request: ContentApplyRequest; path: string; file: ComponentProjectFile }[] = []
    const outcomes: ToolResult[] = []
    const positions: number[] = []
    const itemOutcome = (result: ToolResult, operationIndex: number, phase: string): ToolResult => {
      if (result.kind !== 'error' && result.kind !== 'read') return result
      const data = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : {}
      const facts = { operationIndex, tool: 'project.apply', path: input.operations[operationIndex]!.path, operationId,
        phase: typeof data.phase === 'string' ? data.phase : phase }
      const diagnostics = Array.isArray(data.diagnostics) ? data.diagnostics.map(item => item && typeof item === 'object'
        ? { ...facts, ...item, operationIndex } : item) : []
      return { ...result, ...(result.kind === 'error' ? { message: `operations[${operationIndex}] ${result.message}` } : {}),
        data: { ...(result.kind === 'error' ? { commit: 'not_committed', usability: 'unusable', delivery: 'not_requested', insertedIds: [] } : {}),
          ...data, ...facts, ...(diagnostics.length ? { diagnostics } : {}) } }
    }
    const current = preparedDocument ?? await this.host.document(runId, input.project, 'write')
    for (const [operationIndex, operation] of input.operations.entries()) {
      let captured: ReturnType<ComponentProjectFileCoordinator['captureFile']>
      try { captured = this.captureFile(runId, current, operation.path, false, input.project) }
      catch (error) {
        const seen = this.reads.get(runId)?.get(fileKey(current.documentId, operation.path, this.host.scope?.(runId, input.project, current)))
        const repair = seen ? { read: [{ tool: 'file.read', input: { source: 'project', ...(input.project ? { project: input.project } : {}), path: operation.path, refresh: true } }] }
          : projectDirectoryRepair(input.project)
        outcomes.push(itemOutcome(failure('target-not-found', error instanceof Error ? error.message : String(error),
          { inputField: 'path', repair }), operationIndex, 'preparation')); continue
      }
      let item: typeof prepared[number] | undefined
      const result = await this.execute(runId, operationId, requestDigest, 'project.apply', { ...operation, project: input.project },
        async (_run, _operation, _digest, baseline, request, member) => {
          item = { baseline, request, path: operation.path, file: member ?? captured.file }
          return { commit: 'not_committed', usability: 'unverified', delivery: 'not_requested', diagnostics: [], insertedIds: [], input: request }
        }, current)
      positions.push(outcomes.length)
      outcomes.push(itemOutcome(result, operationIndex, 'preparation'))
      if (item) prepared.push(item)
      else positions.pop()
    }
    const preparationDiagnostics = outcomes.flatMap(result => result.kind === 'error'
      ? [{ level: 'error' as const, code: result.code, message: result.message, repairable: true,
        ...(result.data && typeof result.data === 'object' ? Object.fromEntries(Object.entries(result.data)
          .filter(([key]) => ['operationIndex', 'tool', 'path', 'inputField', 'phase'].includes(key))) : {}) }] : [])
    // A host-prepared reply changes one work. Never combine a new unit
    // with a rejected calculation, even when preparation fails before planning.
    if (!prepared.length || preparedDocument && preparationDiagnostics.length) return { kind: 'read', data: { commit: 'not_committed', operationId, usability: 'unusable', delivery: 'not_requested',
      diagnostics: preparationDiagnostics, insertedIds: [], operations: outcomes } }
    // Project only this batch's successful edits onto old observations; current unread human values stay unread.
    const planning = new ComponentProjectFileCoordinator(this.host)
    planning.reads.set(runId, new Map(this.reads.get(runId)))
    const items: ComponentProjectFileBatchItem[] = prepared.map((item, index) => ({ ...item,
      ...(preparedDocument && { required: true, requireBaselineRevision: true }),
      acknowledge: command => planning.acknowledge(runId, item.baseline.documentId, item.baseline.epoch, undefined, command),
      ...(item.file.authorSource || item.file.sourceFile || item.file.programMember
        || item.file.kind === 'html' && prepared.slice(0, index).some(other => other.file.webModule
          && other.file.target?.kind === 'instance' && item.file.target?.kind === 'instance'
          && other.file.target.instanceId === item.file.target.instanceId) ? { reprepare: async (candidate: ComponentProjectSnapshot) => {
        let refreshed: { baseline: ComponentProjectSnapshot; request: ContentApplyRequest } | undefined
        const operation = input.operations[positions[index]!]!
        const result = await planning.execute(runId, operationId, requestDigest, 'project.apply', { ...operation, project: input.project },
          async (_run, _id, _digest, baseline, request) => {
            refreshed = { baseline, request }
            return { commit: 'not_committed', usability: 'unverified', delivery: 'not_requested', input: request, insertedIds: [], diagnostics: [] }
          }, candidate)
        if (!refreshed) throw new Error(result.kind === 'error' ? result.message : '原Source文件不能在本批候选上继续准备。')
        return refreshed
      } } : {}),
    }))
    const results = await this.host.applyBatch(runId, operationId, requestDigest, items)
    let committedSnapshot: ComponentProjectSnapshot | undefined
    try { committedSnapshot = await this.host.document(runId, input.project, 'read') } catch { /* Each receipt retains its existing captured repair path. */ }
    for (const [index, item] of prepared.entries()) {
      const scope = this.host.scope?.(runId, input.project, item.baseline)
      const outcome = await this.contentReceipt(runId, input.project, item.path, item.baseline, item.file, results[index]!, scope, undefined, committedSnapshot)
      if (outcome.kind === 'read' && outcome.data && typeof outcome.data === 'object') {
        const { receipt: _commonReceipt, ...local } = outcome.data as Record<string, unknown>
        outcomes[positions[index]!] = itemOutcome({ ...outcome, data: local }, positions[index]!,
          results[index]!.commit === 'unknown' ? 'settlement' : results[index]!.commit === 'not_committed' ? 'planning' : 'commit')
      } else outcomes[positions[index]!] = outcome
    }
    const first = results.find(result => result.receipt || result.commit === 'unknown') ?? results[0]!
    return { kind: 'read', data: { commit: first.commit, operationId, ...(first.receipt ? { receipt: publicOperationReceipt(first.receipt) } : {}), delivery: 'not_requested',
      usability: outcomes.some(result => result.kind === 'error') || results.some(result => result.usability === 'partial' || result.usability === 'unusable')
        ? 'partial' : results.some(result => result.usability === 'unverified') ? 'unverified' : 'usable',
      diagnostics: [...preparationDiagnostics, ...outcomes.flatMap(result => result.kind === 'read' && result.data && typeof result.data === 'object'
        && 'diagnostics' in result.data && Array.isArray(result.data.diagnostics) ? result.data.diagnostics : [])],
      insertedIds: results.flatMap(result => result.insertedIds), operations: outcomes } }
  }

  /** New-page identities stay inside the existing sequential candidate batch. */
  private async addSurfaceDrafts(runId: string, operationId: string, requestDigest: string,
    baseline: ComponentProjectSnapshot, request: Extract<SurfaceApplyRequest, { intent: 'surface.add' }>,
    drafts: { content?: string; from?: string; region?: ComponentFrame; reveals?: ContentChangeRequest['reveals']; navigation?: ScriptPage['navigation'] }[], options: { sharedCss?: string; assetBase?: string },
    scriptDiagnostics: Map<number | undefined, ContentApplyDiagnostic[]>, requireBaselineRevision: boolean): Promise<ContentApplyResult & {
      draftResults: { surfaceId: string; result: ContentApplyResult }[]
    }> {
    if (!this.host.applyBatch) throw new Error('当前宿主没有同批工程内容规划服务。')
    let surfaceIds: string[] = []
    const draftIndices: number[] = []
    const operations: ComponentProjectFileBatchItem[] = [{ baseline, request, required: true, requireBaselineRevision,
      acknowledge: command => {
        surfaceIds = command.edits.flatMap(edit => edit.type === 'surface.insert' ? [edit.surface.id] : [])
        if ('firstPageId' in request && request.firstPageId !== undefined) surfaceIds.unshift(request.firstPageId)
      } }]
    for (const [index, draft] of drafts.entries()) {
      const diagnostics = scriptDiagnostics.get(index) ?? []
      if (draft.content === undefined && draft.from === undefined && !draft.reveals?.length && !diagnostics.length) continue
      draftIndices.push(index)
      operations.push({ baseline, request: { intent: 'canonical', edits: [] }, candidateTarget: true,
        reprepare: async candidate => {
          const surfaceId = surfaceIds[index]
          const file = authoringFiles(candidate, undefined, 'pages').find(file => file.kind === 'structure'
            && file.target?.kind === 'container' && file.target.container.kind === 'surface' && file.target.container.surfaceId === surfaceId)
          if (!file?.target) throw new Error('本批新页面尚未准备，首稿未应用。')
          if (draft.content === undefined && draft.from === undefined) {
            if (diagnostics.length) return { baseline: candidate, request: { intent: 'canonical', target: file.target, edits: [], diagnostics } }
            throw new Error('逐步揭示需要页面首稿 content 或 from，其中包含要显示的独立对象。')
          }
          const preparationFile = draft.region ? { ...file, programViewport: { width: draft.region.width, height: draft.region.height } } : file
          let actual: ComponentProjectFileInput
          if (draft.from !== undefined) {
            actual = await this.host.source(runId, draft.from, candidate, draft.content, options.sharedCss)
          } else {
            const text = applyPageDraftStyle(bindPresentationNavigation(draft, surfaceIds), options.sharedCss)
            if (options.assetBase !== undefined && !text.trimStart().startsWith('{')) {
              if (!this.host.inlinePage) throw new Error('当前宿主无法读取内联页面的素材目录。')
              actual = await this.host.inlinePage(runId, options.assetBase, text)
            } else {
              const siblingFiles = text.trimStart().startsWith('{') ? undefined : await this.host.inlineProgramFiles?.(runId, text)
              actual = { filename: file.path.replace(/\.json$/, '.html'), bytes: new TextEncoder().encode(text), text, siblingFiles }
            }
          }
          actual.assetContext = projectAssetContext(candidate, file)
          let source = this.host.prepareSource ? await this.host.prepareSource(actual, preparationFile, 'insert', runId)
            : actual.text !== undefined ? componentFileContentSource(file, actual.text, actual)
              : (() => { throw new Error('新页首稿需要可读取的内容源文。') })()
          if (draft.from === undefined && source.kind === 'html') { const { original: _original, ...literal } = source; source = literal }
          return { baseline: candidate, request: { intent: 'insert', target: file.target, source,
            ...(draft.reveals?.length ? { reveals: draft.reveals } : {}),
            diagnostics: [...diagnostics, ...actual.diagnostics ?? []], ...(draft.region ? { region: draft.region } : {}) } }
        } })
    }
    const results = await this.host.applyBatch(runId, operationId, requestDigest, operations)
    const first = results[0]!
    const sharedDiagnostics = scriptDiagnostics.get(undefined) ?? []
    return { ...first, diagnostics: [...sharedDiagnostics, ...results.flatMap(result => result.diagnostics)],
      draftResults: results.slice(1).map((result, index) => ({ surfaceId: surfaceIds[draftIndices[index]!]!, result })),
      usability: sharedDiagnostics.length || results.some(result => result.usability === 'unusable' || result.usability === 'partial') ? 'partial'
        : results.some(result => result.usability === 'unverified') ? 'unverified' : 'usable' }
  }

  /** Establish the program owner, then let the existing HTML/resource planner fill it in the same transaction. */
  private async setProgramEntry(runId: string, operationId: string, requestDigest: string,
    baseline: ComponentProjectSnapshot, input: { project?: string; content?: string; from?: string; workbook?: z.infer<typeof programWorkbookSchema> },
    scope: ComponentProjectFileScope = { kind: 'document' }, requireBaselineRevision = false): Promise<ToolResult> {
    const project = baseline.model.project, entry = project.entry && project.instances[project.entry.rootInstanceId]
    const isProgram = entry && !entry.container && componentDefinitionBuiltinKey(project.definitions[entry.definitionId]) === 'guoling.html-program'
    if (scope.kind !== 'document' && (!isProgram || scope.kind !== 'instance' || scope.instanceId !== entry.id))
      return failure('not-authorized', '当前所选范围不包含作品入口；请选择入口程序或当前工程，原有内容未改变。')
    const instanceId = isProgram ? entry.id : crypto.randomUUID()
    const operations: ComponentProjectFileBatchItem[] = []
    let factoryEmptyRootId: string | undefined
    if (!isProgram) {
      if (!this.host.applyBatch) throw new Error('当前宿主没有同批工程内容规划服务。')
      const definitionId = crypto.randomUUID(), implementation = await loadBuiltinComponentSource('guoling.html-program')
      if (!implementation) throw new Error('程序组件源码尚未就绪。')
      const edits: ComponentEdit[] = [
        { type: 'definition.set', definition: { id: definitionId, role: 'mixed', title: 'Web 程序', implementation, professionalBuiltinKey: 'guoling.html-program' } },
        { type: 'instance.insert', container: { kind: 'project' }, index: project.rootIds.length,
          rootIds: [instanceId], instances: [{ id: instanceId, definitionId, name: project.title, data: { html: '' } }] },
        { type: 'project.entry.set', entry: { rootInstanceId: instanceId } },
      ]
      // The untouched factory placeholder is not authored content. Real existing roots always remain.
      const placeholder = project.rootIds.length === 1 && project.instances[project.rootIds[0]!]
      const placeholderDefinition = placeholder && project.definitions[placeholder.definitionId]
      if (project.revision === 0 && placeholder && placeholder.container?.kind === 'slide'
        && placeholderDefinition && placeholderDefinition.role === 'mixed' && placeholderDefinition.title === '幻灯片容器'
        && placeholderDefinition.implementation.kind === 'builtin' && placeholderDefinition.implementation.key === placeholder.definitionId
        && Object.keys(placeholderDefinition).every(key => ['id', 'role', 'title', 'implementation'].includes(key))
        && placeholder.name === '第 1 页' && equalComponentValue(placeholder.data, {})
        && equalComponentValue(placeholder.container, { kind: 'slide', designSize: { width: 1280, height: 720 } })
        && Object.keys(placeholder).every(key => ['id', 'definitionId', 'name', 'data', 'childIds', 'container'].includes(key))
        && !placeholder.childIds?.length && Object.keys(project.definitions).length === 1
        && !Object.keys(project.assets).length && !project.global.underlay.length && !project.global.overlay.length) {
        edits.push({ type: 'instance.remove', instanceId: placeholder.id })
        factoryEmptyRootId = placeholder.id
      }
      operations.push({ baseline, request: { intent: 'canonical', edits }, required: true, requireBaselineRevision })
    }
    const siblings = input.from === undefined && input.content
      ? await this.host.inlineProgramFiles?.(runId, input.content) : undefined
    const prepare = async (candidate: ComponentProjectSnapshot): Promise<{ baseline: ComponentProjectSnapshot; request: ContentApplyRequest }> => {
      const file: ComponentProjectFile = { path: 'entry.html', kind: 'html', target: { kind: 'instance', instanceId } }
      const actual = input.from !== undefined ? await this.host.source(runId, input.from, candidate, input.content)
        : { filename: 'entry.html', bytes: new TextEncoder().encode(input.content ?? ''), text: input.content ?? '', siblingFiles: siblings }
      if (!isProgram && input.from && input.content === undefined && /\.html?$/i.test(input.from)) {
        actual.programEntry = input.from.replace(/\\/g, '/')
      }
      actual.assetContext = projectAssetContext(candidate, file)
      let source = this.host.prepareSource ? await this.host.prepareSource(actual, file, 'content', runId)
        : actual.text !== undefined ? componentFileContentSource(file, actual.text, actual)
          : (() => { throw new Error('完整程序需要可读取的 HTML 源文。') })()
      if (input.from === undefined && source.kind === 'html') { const { original: _original, ...literal } = source; source = literal }
      return { baseline: candidate, request: { intent: 'content', target: file.target!, source,
        ...(actual.diagnostics?.length ? { diagnostics: actual.diagnostics } : {}) } }
    }
    let results: ContentApplyResult[]
    if (isProgram && !input.workbook) {
      results = [await this.host.apply(runId, operationId, requestDigest, baseline, (await prepare(baseline)).request)]
    } else {
      if (!this.host.applyBatch) throw new Error('当前宿主没有同批工程内容规划服务。')
      operations.push(isProgram ? { ...await prepare(baseline), required: true, requireBaselineRevision }
        : { baseline, request: { intent: 'canonical', edits: [] }, candidateTarget: true, required: true, reprepare: prepare })
      if (input.workbook) {
        if (scope.kind !== 'document' || scope.state) return failure('document-required', '向程序内嵌原表需要整件工程范围。')
        const run = this.host.embeddedWorkbook
        if (!run) return failure('service-unavailable', '当前宿主无法内嵌工作簿。')
        const { from, attachmentId, sheet, read, append, live } = input.workbook
        const source = from ? await programWorkbookSource(this.host, runId, baseline, from, live)
          : await this.host.workbookAttachment?.(runId, attachmentId!)
        if (!source) return failure('service-unavailable', '当前宿主无法读取工作簿附件。')
        // Bind to the admitted HTML, not the factory placeholder. A previously
        // open program keeps the workbook link observed before the request.
        const bind = async (candidate: ComponentProjectSnapshot) => ({
          baseline: candidate, request: { intent: 'canonical' as const,
            edits: await planProgramWorkbook(candidate.model, source, instanceId, { sheet }, read, run, append) },
        })
        operations.push(isProgram ? { ...await bind(baseline), required: true }
          : { baseline, request: { intent: 'canonical', edits: [] }, candidateTarget: true, required: true, reprepare: bind })
      }
      results = await this.host.applyBatch(runId, operationId, requestDigest, operations)
    }
    const first = results[0]!
    const result = { ...first, insertedIds: isProgram ? first.insertedIds : first.commit === 'committed' ? [instanceId] : [],
      diagnostics: results.flatMap(item => item.diagnostics),
      usability: results.some(item => item.usability === 'partial' || item.usability === 'unusable') ? 'partial' as const
        : results.some(item => item.usability === 'unverified') ? 'unverified' as const : 'usable' as const }
    let shape: { rootCount: number; containerCount: number; replacedFactoryEmptyRoot: boolean } | undefined
    if (result.commit === 'committed' || result.commit === 'unchanged') try {
      const after = await this.host.document(runId, input.project, 'read')
      const committedRevision = result.receipt && 'revision' in result.receipt ? result.receipt.revision : undefined
      // Only the actual commit snapshot describes this operation. A concurrent
      // edit or an inaccessible document must not be reported as its result.
      if (after.documentId === baseline.documentId && after.epoch === baseline.epoch && after.revision === committedRevision) {
        const committed = after.model.project
        shape = { rootCount: committed.rootIds.length, containerCount: componentContainers(committed).length,
          replacedFactoryEmptyRoot: result.commit === 'committed' && factoryEmptyRootId !== undefined
            && !committed.instances[factoryEmptyRootId] && !committed.rootIds.includes(factoryEmptyRootId) }
      }
    } catch { /* The commit receipt remains authoritative; file.list can read current shape. */ }
    return { kind: 'read', data: { path: 'entry.html', ...publicContentApplyReceipt(result), ...shape,
      next: '通过 file.read 指定 source=project 读取 entry.html，或 file.list 读取同一入口的参数和源码文件。' } }
  }

  async execute(runId: string, operationId: string, requestDigest: string, name: ComponentProjectFileToolName, raw: unknown,
    captureApply?: (...args: [...Parameters<ComponentProjectFileHost['apply']>, member?: ComponentProjectFile]) => Promise<ContentApplyResult>,
    preparedDocument?: ComponentProjectSnapshot): Promise<ToolResult> {
    let repairContext: { snapshot: ComponentProjectSnapshot; file: ComponentProjectFile; path: string; project?: string } | undefined
    try {
      const apply = captureApply ?? this.host.apply.bind(this.host)
      if (name === 'file.list' || name === 'project.list') {
        const input = componentProjectFileSchemas[name].parse(raw)
        const snapshot = await this.host.document(runId, input.project, 'read')
        const scope = this.host.scope?.(runId, input.project, snapshot) ?? { kind: 'document' }
        // A partial listing observes only its delivered entries. Unrelated
        // revisions must not erase previously published path identities; the
        // existing identity, epoch and command checks still govern their use.
        return { kind: 'read', data: this.listScope(runId, snapshot, scope, input.offset, input.limit, input.project, input) }
      }
      if (name === 'file.read' || name === 'file.grep' || name === 'project.read') {
        const input = componentProjectFileSchemas[name].parse(raw)
        const current = await this.host.document(runId, input.project, 'read')
        const scope = this.host.scope?.(runId, input.project, current)
        if (!input.path) return await this.grepScope(runId, current, scope ?? { kind: 'document' }, ordinaryProjectSchemas['file.grep'].parse(raw))
        const seen = this.reads.get(runId)?.get(fileKey(current.documentId, input.path, scope))
        const offset = input.offset ?? 0
        const reread = { tool: input.query ? 'file.grep' : 'file.read', input: { source: 'project', ...(input.project ? { project: input.project } : {}), path: input.path,
          ...(input.query ? { query: input.query } : {}), refresh: true, ...(offset ? { offset } : {}) } }
        const continuing = !input.refresh && (offset > 0 || input.offset === 0 && seen?.pagination?.search?.offset === 0)
        if (continuing && (!seen?.pagination || !equalComponentValue(seen.pagination.query, input.query)))
          return failure('read-page-unavailable', '此文件没有对应的固定来源续页；可局部读取当前稿。', { repair: { read: [reread] } })
        if (continuing && seen?.pagination?.snapshot.epoch !== current.epoch)
          return failure('project-changed', '工程身份已变化；可局部读取当前稿。', { repair: { read: [reread] } })
        const captured = continuing ? seen?.pagination : undefined
        const snapshot = captured?.snapshot ?? current
        if (input.version && input.version !== sourceVersion(snapshot))
          return failure('version-conflict', '工程文件版本已经改变，请读取当前稿。')
        const projected = captured ? [] : componentProjectScopeFiles(snapshot.model.project,
          authoringFiles(snapshot, scope?.state, seen && !input.refresh ? seen.file : input.path), scope ?? { kind: 'document' })
        const currentFile = seen && !input.refresh && seen.snapshot.epoch === current.epoch
          ? projected.find(file => sameFile(seen.file, file)) : projected.find(file => file.path === input.path)
        await prepareComponentProjectFileSource(currentFile)
        let file = captured?.file ?? (currentFile ? { ...currentFile, path: input.path } : undefined)
        if (!file) return failure('not-found', input.path.includes('.program/') ? memberHelp : `没有这个工程文件：${input.path}`,
          { repair: projectDirectoryRepair(input.project) })
        if (file.programMember && file.content === undefined)
          return failure('file-text-required', '此网页原件无法按 UTF-8 文本读取，请取出原稿后处理。')
        if (!captured && file.original?.kind === 'workbook') {
          if (!this.host.embeddedWorkbook) return failure('service-unavailable', '当前宿主无法读取工程内工作簿。')
          file = await inspectWorkbook(snapshot, file, this.host.embeddedWorkbook, scope)
        } else if (!captured && file.original?.kind === 'office') {
          if (!this.host.embeddedOffice) return failure('service-unavailable', '当前宿主无法读取工程内文稿。')
          file = await inspectProjectOffice(snapshot.model, file, this.host.embeddedOffice, !scope || scope.kind === 'document' && !scope.state)
        } else if (!captured && file.original?.kind === 'design') {
          file = inspectProjectDesign(snapshot.model, file)
        }
        this.remember(runId, snapshot, [file], true, scope)
        if (file.target) this.focusedTargets.set(runId, { path: input.path, ...(input.project ? { project: input.project } : {}) })
        const saved = this.reads.get(runId)!.get(fileKey(current.documentId, input.path, scope))!
        saved.pagination = captured ?? { snapshot: saved.snapshot, file: saved.file, ...(input.query ? { query: input.query } : {}) }
        const version = { documentId: snapshot.documentId, epoch: snapshot.epoch, version: sourceVersion(snapshot), revision: snapshot.revision, currentRevision: current.revision,
          basis: captured ? 'captured' : 'current',
          ...(snapshot.revision !== current.revision ? { staleSnapshot: true, refresh: reread, next: '正在续读固定来源；用 refresh 入口可局部读取当前稿。' } : {}) }
        const target = this.host.target?.(runId, snapshot, file, input.project)
        const readResult = (data: Record<string, unknown>): ToolResult => {
          const result = { kind: 'read' as const, data }
          this.host.didRead?.(runId, snapshot, file)
          target?.publish()
          return result
        }
        // Preserve literal source and all paging offsets. A visible title may
        // instead belong to the same instance's state-scoped author record.
        const instanceId = file.kind === 'html' && file.target?.kind === 'instance' ? file.target.instanceId : undefined
        const instance = instanceId && !offset ? (scope?.state
          ? resolveComponentPresentation(snapshot.model.project, scope.state.surfaceId, scope.state.stateId)
          : snapshot.model.project).instances[instanceId] : undefined
        const terms = typeof input.query === 'string' ? [input.query] : input.query
        const authoredText = (edit: { current: string } | { unverified: string }) => 'current' in edit ? edit.current : edit.unverified
        const changes = instance && webAuthorChanges(instance)?.filter(change => !terms ||
          terms.some(term => change.original.includes(term) || authoredText(change).includes(term)))
        const authorPath = changes && projected.find(candidate => candidate.binding?.kind === 'instance-authoring'
          && candidate.binding.instanceId === instanceId)?.path
        const metadata = { path: file.path, type: file.kind, ...(target ? { target: target.target } : {}), ...layoutContext(file), ...version,
          ...await workspaceLinkInfo(snapshot.model, file, !scope || scope.kind === 'document' && !scope.state),
          ...(instance?.authoring?.programOriginal || instance?.authoring?.programView ? { programOriginal: currentFile?.path !== file.path
            ? { note: '网页在工程中的位置已变化，请用 file.list 更新原稿目录后再按新路径读取。' }
            : programOriginalInfo(snapshot.model.project, instance, projected) } : {}),
          ...(file.programMember ? { programMember: file.programMember } : {}),
          ...(changes?.length ? { currentEdits: changes, authorPath,
            editNote: 'current 是对应位置原文匹配时的作者值。unverified 尚未定位。源码只给原程序，局部改字沿当前选区或整课模板字段。' } : {}),
          ...(file.name ? { name: file.name } : {}),
          ...(file.imports ? { imports: file.imports } : {}),
          ...(file.summary ? { summary: file.summary } : {}), ...(file.references ? { references: file.references } : {}) }
        if (file.content === undefined) return readResult({ ...metadata, mimeType: file.mimeType, byteLength: file.bytes?.byteLength ?? 0 })
        if (input.query) {
          const found = literalTextMatches(file.content, input.query, { offset,
            pending: captured?.search?.offset === offset ? captured.search.pending : undefined,
            limit: Math.min(input.limit ?? 20, Math.max(1, Math.floor(MODEL_DELIVERY_BYTES / 512))) })
          saved.pagination.search = found.pending ? { offset: found.offset, pending: found.pending } : undefined
          const matches = found.matches.map(match => ({ ...match, read: { tool: 'file.read', input: { source: 'project',
            ...(input.project ? { project: input.project } : {}), path: input.path, offset: match.excerptOffset,
            limit: Math.max(1200, match.excerpt.length), refresh: true,
          } } }))
          if (!matches.length && changes && authorPath) {
            const hits = changes.flatMap(change => terms!.some(term => authoredText(change).includes(term))
              ? [{ path: authorPath, excerpt: authoredText(change), place: change.place,
                ...('unverified' in change && { unverified: true }), read: { tool: 'file.grep', input: { source: 'project',
                  ...(input.project ? { project: input.project } : {}), path: authorPath, query: input.query, refresh: true } } }] : [])
            if (hits.length) return readResult({ ...metadata, query: input.query, matches: hits,
              offset, total: file.content.length, hasMore: false, next: '命中同一对象的作者修改。源码中没有这段文字，改写应按选区或模板字段。' })
          }
          return readResult({ ...metadata, query: input.query, matches, offset, total: file.content.length, hasMore: found.truncated,
            next: file.original ? file.note
              : changes?.length ? 'matches 是源码命中。对应位置另有作者修改，修改共用源会影响原文匹配，请先核对 currentEdits。'
              : 'matches中的excerpt属于上述版本，可直接用于唯一命中的局部edits；read入口读取调用时的当前正文，以其返回版本为准。nextOffset仅继续同一查询，不是正文续页。',
            ...(found.truncated ? { nextOffset: found.offset } : {}) })
        }
        const requestedEnd = Math.min(file.content.length, offset + (input.limit ?? file.content.length))
        let end = modelTextEnd(file.content, offset, requestedEnd, Math.max(1024, MODEL_DELIVERY_BYTES - modelJsonBytes(metadata) - 1024))
        if (end < file.content.length && /[\uD800-\uDBFF]/u.test(file.content[end - 1] ?? '') && /[\uDC00-\uDFFF]/u.test(file.content[end] ?? '')) end--
        if (end === offset && offset < file.content.length) end = Math.min(offset + 2, file.content.length)
        // A complete structure read already delivers its direct objects' paths
        // and geometry. Introduce those addresses just like a directory page,
        // without requiring one extra content read per object before a layout
        // batch. Partial/query reads introduce nothing beyond the requested file.
        if (file.kind === 'structure' && offset === 0 && end === file.content.length) {
          const structure = JSON.parse(file.content) as { objects?: Array<{ path?: unknown }> }
          const deliveredPaths = new Set((Array.isArray(structure.objects) ? structure.objects : [])
            .flatMap(object => typeof object.path === 'string' ? [object.path] : []))
          if (deliveredPaths.size) {
            const files = componentProjectScopeFiles(snapshot.model.project,
              authoringFiles(snapshot, scope?.state), scope ?? { kind: 'document' })
            const reads = this.reads.get(runId)!
            // Preserve an old identity/continuation when a natural path now
            // names another object. Only an explicit refresh may rebind it.
            this.remember(runId, snapshot, files.filter(child => deliveredPaths.has(child.path)
              && !reads.has(fileKey(snapshot.documentId, child.path, scope))), true, scope)
          }
        }
        saved.pagination.end = end < file.content.length ? end : undefined
        return readResult({ ...metadata, content: file.content.slice(offset, end),
          complete: offset === 0 && end === file.content.length, hasMore: end < file.content.length,
          ...('full' in input && input.full && end < file.content.length ? { requestedFull: true,
            next: '本次容量内仅交付此页；nextOffset继续同一固定版本，完整内容仍在原工程文件。' } : {}),
          ...(file.note ? { note: file.note } : {}), ...(offset || end < file.content.length ? { offset, total: file.content.length } : {}),
          ...(end < file.content.length ? { nextOffset: end } : {}) })
      }
      const ordinary = name === 'project.apply' ? undefined : ordinaryProjectSchemas[name].parse(raw)
      const parsedInput = !ordinary ? componentProjectFileSchemas['project.apply'].parse(raw)
        : 'mode' in ordinary ? { project: ordinary.project, path: ordinary.path, content: ordinary.content, intent: undefined, region: undefined }
        : { project: ordinary.project, path: ordinary.path, patch: ordinary, intent: undefined, region: undefined, newFiles: undefined }
      if ('operations' in parsedInput) return this.applyFiles(runId, operationId, requestDigest, parsedInput, preparedDocument)
      const current = preparedDocument ?? await this.host.document(runId, parsedInput.project, 'write')
      const scope = this.host.scope?.(runId, parsedInput.project, current)
      const seen = this.reads.get(runId)?.get(fileKey(current.documentId, parsedInput.path, scope))
      if (ordinary?.expectedVersion && (ordinary.expectedVersion !== sourceVersion(current)
        || seen && ordinary.expectedVersion !== sourceVersion(seen.snapshot)))
        return failure('version-conflict', '工程文件版本已改变，未提交修改。请重新读取当前稿。',
          { commit: 'not_committed', currentRevision: current.revision })
      if (seen && seen.snapshot.epoch !== current.epoch) return failure('project-changed', '工程身份已变化，请读取当前工程文件。')
      if (seen?.unavailable) return failure('target-not-found', '原工程文件目标已不存在或类型已变化；请用 file.list 或 file.read 指定 source=project 读取当前文件。')
      if ('workspaceLink' in parsedInput) {
        const { project, path, workspaceLink } = parsedInput
        if (scope && (scope.kind !== 'document' || scope.state))
          return failure('document-required', '工作空间关联影响共享原件，请在整件工程范围内操作。')
        if (!seen?.pagination || !seen.captured)
          return failure('source-file-not-read', '请用 file.read 读取要关联的工程原件或网页，再提交 workspaceLink。')
        if (!this.host.savedWorkspaceReader) return failure('service-unavailable', '当前宿主不支持工作空间关联。')
        const read = this.host.savedWorkspaceReader(runId, current)
        const { snapshot, file } = seen
        let plan: Awaited<ReturnType<typeof prepareWorkspaceLink>>
        try { plan = await prepareWorkspaceLink(snapshot.model, file, workspaceLink, read, this.host) }
        catch (error) {
          if (error instanceof ToolError) throw error
          const conflict = error instanceof SourceLinkConflict || error instanceof WorkspaceViewConflict
          return failure(conflict ? 'workspace-link-conflict' : 'workspace-link-unavailable',
            (error instanceof Error ? error.message : String(error)) + (conflict ? '请在原件属性中核对。' : ''),
            { commit: 'not_committed', path, inputField: 'workspaceLink' })
        }
        const result = await apply(runId, operationId, requestDigest, snapshot, { intent: 'canonical', ...plan })
        return this.contentReceipt(runId, project, path, snapshot, file, result, scope)
      }
      let input = parsedInput
      const projectionEdit = 'edits' in input || 'patch' in input
      let baseline = seen?.snapshot ?? current
      // A fresh alias (or a dynamic selection without a static source hit)
      // is not an observation of changes made while the assistant was waiting.
      const start = !seen && !projectionEdit ? this.host.coeditRevision?.(runId, current.documentId) : undefined
      if (start !== undefined && start !== current.revision) {
        const initial = this.host.committedRevision?.(current, start)
        if (!initial) return failure('target-conflict', '已保留当前稿。原修订已不可用，请读取当前文件再改。')
        baseline = initial
      }
      let file = seen?.file ?? componentProjectScopeFiles(baseline.model.project, authoringFiles(baseline, scope?.state, input.path), scope ?? { kind: 'document' }).find(file => file.path === input.path)
      if (ordinary && 'mode' in ordinary) {
        if (ordinary.mode === 'create') {
          if (file) return failure('already-exists', '该工程文件已经存在，未覆盖原稿。')
          if (baseline.revision !== current.revision) return failure('target-conflict', '当前稿已改变，请重新核对新建文件路径。')
          if (ordinary.path === 'entry.html') return this.setProgramEntry(runId, operationId, requestDigest, baseline, ordinary, scope, true)
          if (!isProjectPythonScript(ordinary.path)) return failure('unsupported-path', '可在工程中新建 entry.html 或 tools/ 下的 Python 脚本。')
        } else if (!file) return failure('not-found', '要替换的工程文件不存在，未新建文件。', { repair: projectDirectoryRepair(ordinary.project) })
      }
      await prepareComponentProjectFileSource(file)
      if ('newFiles' in input && input.newFiles && !file?.programMember)
        return failure('program-original-required', memberHelp)
      if (input.intent === 'program.set') return this.setProgramEntry(runId, operationId, requestDigest, baseline, input, scope, preparedDocument !== undefined)
      if (input.path === 'pages' && input.intent === 'surface.title') {
        const pages = authoringFiles(current).filter(file => file.kind === 'structure' && surfaceIdOf(file))
        const currentPage = componentSurfaces(current.model.project).length === 1 ? componentSurfaces(current.model.project)[0] : undefined
        const prefix = fileKey(current.documentId, '', scope)
        const observed = [...(this.reads.get(runId)?.entries() ?? [])]
          .filter(([savedKey, value]) => savedKey.startsWith(prefix) && !value.unavailable && value.snapshot.epoch === current.epoch)
          .map(([, value]) => value.snapshot).reduce<ComponentProjectSnapshot | undefined>((latest, snapshot) =>
            !latest || snapshot.revision > latest.revision ? snapshot : latest, seen?.snapshot)
        if (scope && scope.kind !== 'document' || !currentPage
          || observed && (componentSurfaces(observed.model.project).length !== 1 || componentSurfaces(observed.model.project)[0]!.id !== currentPage.id))
          return failure('target-not-found', 'pages 只有在当前与已观察工程均确定为同一唯一页面时才能命名；请使用实际页面路径。', { pages: listedFiles(pages) })
        baseline = observed ?? current
        file = authoringFiles(baseline).find(value => value.kind === 'structure' && surfaceIdOf(value) === currentPage.id)
      }
      if (file) repairContext = { snapshot: current, file, path: input.path, project: input.project }
      if (scope?.kind === 'graph' && (input.intent && input.intent !== 'content' || file?.binding?.kind !== 'spatial'))
        return failure('not-authorized', '空间图项目标只能修改已观察的当前空间源文中的所选图项')
      if (scope?.state && (input.intent?.startsWith('surface.') || file?.binding?.kind === 'flow' || file?.binding?.kind === 'spatial'
        || file?.target && !['data', 'style', 'source', 'asset'].includes(file.kind)))
        return failure('state-file-target-required', '该工程路径是基础结构或 HTML 源文，不能写入展示状态。请沿用此状态 target 使用 object.update 或 presentation.update；状态 data/style 文件可直接 project.apply。')
      if (input.intent === 'source.imports') {
        if (!seen?.pagination || !seen.captured || seen.pagination.snapshot.epoch !== current.epoch)
          return failure('source-file-not-read', '连接模块前请用 file.read 读取使用方和共享 Source 主入口的当前版本；旧观察或修改回执不代替本次读取。')
        if (scope?.state || !file || file.kind !== 'source' || file.builtinSource || !file.implementation || !file.authorSource
          || !['definition-source', 'instance-source'].includes(file.binding?.kind ?? '') || file.authorSource.dependencyId
          || file.sourceFile && file.sourceFile.path !== file.implementation.workspace?.entry)
          return failure('source-import-target-required', '模块连接只作用已读 Source 主入口；使用 components 下的共享定义入口可同步其引用者。')
        const readPaths: string[][] = []
        const verifySourceRead = (observed: ComponentProjectSnapshot, source: ComponentProjectFile): boolean => {
          const binding = source.binding
          if (!source.implementation || observed.epoch !== current.epoch
            || binding?.kind !== 'definition-source' && binding?.kind !== 'instance-source') return false
          const closure = liveSourceOwners(observed.model.project, source.implementation, observed.model.resources)
          const paths = [...closure.definitions].map(id => ['definitions', id])
          paths.push(...[...closure.owners].map(id => ['@component-files', id]))
          if (binding.kind === 'definition-source') paths.push(['definitions', binding.definitionId])
          else {
            paths.push(['instances', binding.instanceId, 'implementationOverride'], ['instances', binding.instanceId, 'definitionId'])
            const definitionId = observed.model.project.instances[binding.instanceId]?.definitionId
            if (definitionId) paths.push(['definitions', definitionId, 'implementation'])
          }
          if (!paths.every(path => equalComponentValue(componentValueAt(observed.model.project, path, observed.model.resources),
            componentValueAt(current.model.project, path, current.model.resources)))) return false
          readPaths.push(...paths)
          return true
        }
        if (!verifySourceRead(seen.pagination.snapshot, file))
          return failure('source-file-not-read', '使用方源码或其依赖已修改，请 file.read 当前主入口后继续。')
        baseline = current
        const destination = file.binding as Extract<NonNullable<ComponentProjectFile['binding']>, { kind: 'definition-source' | 'instance-source' }>
        const target = destination.kind === 'definition-source'
          ? { kind: 'definition' as const, definition: baseline.model.project.definitions[destination.definitionId]! }
          : { kind: 'instance' as const, instanceId: destination.instanceId }
        if (target.kind === 'definition' && target.definition.implementation.kind !== 'source')
          return failure('source-import-target-required', '模块连接不能替代默认内置组件；先沿正式 Source 内容或 enhance 建立可编辑实现。')
        const previousBindings = file.implementation.moduleBindings
          ?? Object.fromEntries((file.implementation.dependencies ?? []).map(id => [id, id]))
        const bindings = { ...previousBindings }
        for (const [specifier, sourcePath] of Object.entries(input.imports)) {
          const parsed = componentModuleSpecifier(specifier)
          if (!parsed.pathname || parsed.diagnostic || specifier.includes('\0'))
            return failure('source-import-specifier-invalid', parsed.diagnostic ?? '模块名称必须是源码中的有效 import 名称。')
          if (sourcePath === null) { delete bindings[specifier]; continue }
          const sourceSeen = this.reads.get(runId)?.get(fileKey(current.documentId, sourcePath, scope))
          if (!sourceSeen?.pagination || !sourceSeen.captured || sourceSeen.unavailable)
            return failure('source-file-not-read', `共享入口尚未读取：${sourcePath}。请 file.read 后继续。`)
          const shared = sourceSeen.file, binding = shared.binding
          if (binding?.kind !== 'definition-source' || shared.kind !== 'source' || shared.builtinSource
            || shared.authorSource?.dependencyId || shared.sourceFile && shared.sourceFile.path !== shared.implementation?.workspace?.entry
            || baseline.model.project.definitions[binding.definitionId]?.implementation.kind !== 'source')
            return failure('source-import-shared-entry-required', `共享模块需使用 components 下已存在的 Source 主入口，不能把工作区子文件或实例依赖地址当作共享定义：${sourcePath}`)
          if (!verifySourceRead(sourceSeen.pagination.snapshot, shared))
            return failure('source-import-version-mismatch', `共享入口或其依赖已改变：${sourcePath}。请 file.read 当前入口后继续。`)
          Object.defineProperty(bindings, specifier, { value: binding.definitionId, enumerable: true, configurable: true, writable: true })
        }
        const implementation = { ...file.implementation, moduleBindings: bindings }
        const edits = equalComponentValue(previousBindings, bindings) ? []
          : componentAuthorSourceEdits(baseline.model.project, baseline.model.resources, target, file.authorSource.prepared, implementation)
        // Cycles and named exports retain the actual compiler's semantics.
        // The ordinary Source admission reports compile failures as unusable;
        // this path does not claim that merely recording a binding is runnable.
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', edits, readPaths, ...fileWriteContext(file) })
        const receipt = captureApply ? { kind: 'read' as const, data: publicContentApplyReceipt(result) }
          : await this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope)
        return receipt.kind === 'read' && result.commit === 'committed' ? { ...receipt,
          data: { ...(receipt.data as Record<string, unknown>), importChanges: input.imports,
            sharing: result.usability === 'unusable' ? '连接已保留为可修复作者输入；当前编译未通过，请按诊断修正，不代表可运行。'
              : '已连接正式共享 Source 定义；继续修改 components 共享入口会更新其全部引用，局部依赖编辑仍遵守原 COW。' } } : receipt
      }
      const scriptDiagnostics = new Map<number | undefined, ContentApplyDiagnostic[]>()
      function recordPageIssues(issues: ScriptIssue[], file?: string): void {
        for (const issue of issues) {
          const diagnostics = scriptDiagnostics.get(issue.pageIndex) ?? []
          diagnostics.push({ level: issue.code ? 'warning' : 'error', code: issue.code ?? 'presentation-script-incomplete',
            ...(file ? { file } : {}), message: issue.message, repairable: true })
          scriptDiagnostics.set(issue.pageIndex, diagnostics)
        }
      }
      if ('pagesFrom' in input) {
        if (!this.host.presentationScript) return failure('service-unavailable', '当前宿主无法读取呈现脚本。')
        const { pagesFrom, ...destination } = input
        try {
          const source = await this.host.presentationScript(runId, pagesFrom)
          const { pages, sharedCss, issues } = parsePresentationScriptPages(source.markdown)
          if (issues) recordPageIssues(issues, pagesFrom)
          input = { ...destination, pages, sharedCss, assetBase: destination.assetBase ?? source.directory }
        } catch (error) {
          if (error instanceof ToolError) throw error
          return failure('presentation-script-unresolved', `呈现脚本 ${pagesFrom}：${error instanceof Error ? error.message : String(error)}`,
            { commit: 'not_committed', phase: 'preparation', inputField: 'pagesFrom', path: pagesFrom })
        }
      } else if ('pages' in input) {
        // Use the same author navigation and reveal bindings as Markdown pages.
        // Explicit batch metadata wins, and a source file keeps its own parser.
        const issues: ScriptIssue[] = []
        const pages = input.pages.map((draft, index, batch) => {
          if (draft.kind !== 'slide' || draft.from !== undefined || !draft.content?.trimStart().startsWith('<')) return draft
          const page = pageFromHtml(draft.content, draft.title ?? '', index, batch.length, issues, 'inline')
          return { ...draft, title: page.title, navigation: page.navigation, reveals: draft.reveals ?? page.reveals }
        })
        input = { ...input, pages }
        recordPageIssues(issues)
      }
      let proposedMember: string | undefined
      let patch: { changes: SourceRangeChange[]; pageEnd?: number } | undefined
      if ('edits' in input || 'patch' in input) {
        if (file?.original)
          return failure('office-edit-required', '原件请用 project.apply 的 content 传 JSON 编辑指令。' + (file.note ?? ''))
        if (!seen) return failure('file-not-observed', '局部替换需要已观察的工程文件；请先用 file.list 或 file.read 指定 source=project 读取该路径。')
        if (seen.file.content === undefined) return failure('file-text-required', '该工程文件不是文本；请沿用 content 或授权工作区 from 修改原格式内容。')
        let content = seen.file.content
        const owner = seen.file.target?.kind === 'instance' && baseline.model.project.instances[seen.file.target.instanceId]
        const programSource = seen.file.programMember || seen.file.webModule || seen.file.kind === 'html'
          && owner && !owner.authoring?.programLink && isLinkableProgram(baseline.model.project, owner)
        const latest = programSource && (baseline.revision !== current.revision || seen.file.programMember && !seen.captured)
          ? authoringFiles(current, scope?.state, seen.file).find(candidate => sameFile(seen.file, candidate)) : undefined
        let rebased = latest?.content
        if (seen.file.kind === 'html' && !seen.file.programMember && !seen.file.projection) {
          const page = seen.pagination
          patch = { changes: [], pageEnd: page && page.snapshot.revision === (latest ? current : baseline).revision ? page.end : undefined }
        }
        if ('patch' in input) {
          // Resolve the complete set against one immutable source. Never match a
          // literal introduced by another replacement from this same request.
          let matches: ReturnType<typeof matchTextPatches>
          try { matches = matchTextPatches(content, input.patch, false) }
          catch (error) { return failure('edit-mismatch', error instanceof Error ? error.message : String(error),
            { commit: 'not_committed', path: input.path }) }
          if (rebased !== undefined) {
            const located = []
            for (const [index, edit] of matches.entries()) {
              const next = rebaseProgramEdit(content, rebased, edit.from, { old: content.slice(edit.from, edit.to), new: edit.text })
              if (next.text === undefined)
                return failure('target-conflict', `「${input.path}」第 ${index + 1} 处原文已改变或无法唯一定位，已保留当前稿。${next.conflict}`,
                  { commit: 'not_committed', path: input.path, currentRevision: current.revision })
              located.push({ ...edit, from: next.from, to: next.from + edit.to - edit.from })
            }
            if (seen.file.programMember) proposedMember = applyTextPatches(content, matches)
            matches = located
            rebased = applyTextPatches(rebased, matches)
          } else content = applyTextPatches(content, matches)
          patch?.changes.push(...matches.sort((a, b) => b.from - a.from).map(({ from, to, text }) => ({ from, to, inserted: text.length })))
        } else for (const [index, edit] of input.edits.entries()) {
          const start = content.indexOf(edit.old)
          if (start < 0) return failure('edit-mismatch', `第 ${index + 1} 处原文未出现在已观察的文件中；请重新读取并提供准确原文。`)
          if (content.indexOf(edit.old, start + 1) >= 0)
            return failure('edit-ambiguous', `第 ${index + 1} 处原文出现多次；请提供更长且唯一的原文。`)
          if (rebased !== undefined) {
            const next = rebaseProgramEdit(content, rebased, start, edit)
            if (next.text === undefined)
              return failure('target-conflict', `「${input.path}」第 ${index + 1} 处原文已改变或无法唯一定位，已保留当前稿。${next.conflict}`,
                { commit: 'not_committed', path: input.path, currentRevision: current.revision })
            patch?.changes.push({ from: next.from, to: next.from + edit.old.length, inserted: edit.new.length })
            rebased = next.text
          } else patch?.changes.push({ from: start, to: start + edit.old.length, inserted: edit.new.length })
          content = content.slice(0, start) + edit.new + content.slice(start + edit.old.length)
        }
        if (seen.file.programMember) proposedMember ??= content
        if (latest && rebased !== undefined) {
          baseline = current
          file = latest
          content = rebased
        }
        // Only the candidate changes: keep the captured file/baseline and the original request digest.
        input = { project: input.project, path: input.path, intent: input.intent, region: input.region, content, newFiles: input.newFiles }
      }
      if (!seen && file) this.remember(runId, baseline, [file], true, scope)
      if (input.intent === 'surface.add' || input.intent === 'surface.move' || input.intent === 'surface.remove' || input.intent === 'surface.title') {
        let beforeSurfaceId: string | undefined
        if ('before' in input && input.before !== undefined) {
          const observedBefore = this.reads.get(runId)?.get(fileKey(current.documentId, input.before, scope))
          if (observedBefore?.unavailable) return failure('target-not-found', `原页面位置已不存在：${input.before}`)
          const before = observedBefore?.file
            ?? componentProjectFiles(baseline.model.project, baseline.model.resources).find(value => value.path === input.before)
          beforeSurfaceId = surfaceIdOf(before)
          if (!beforeSurfaceId) return failure('target-not-found', `没有这个页面位置：${input.before}`)
        }
        let request: SurfaceApplyRequest
        if (input.intent === 'surface.add') {
          if ('pages' in input) {
            let firstPageId: string | undefined
            if (input.firstPage !== undefined) {
              const first = this.reads.get(runId)?.get(fileKey(current.documentId, input.firstPage, scope))
              if (first?.unavailable || first && first.snapshot.epoch !== current.epoch)
                return failure('target-not-found', 'firstPage 对应的原页面已不可用。请使用当前首个空白页路径。')
              const firstFile = first?.file ?? authoringFiles(baseline, undefined, input.firstPage).find(value => value.path === input.firstPage)
              firstPageId = firstFile?.kind === 'structure' ? surfaceIdOf(firstFile) : undefined
              if (!firstPageId) return failure('target-not-found', 'firstPage 需要指向首个空白页的正式结构路径。')
              if (first) baseline = first.snapshot
            }
            const pages = input.pages.map(page => {
              const before = page.before === undefined ? undefined : this.reads.get(runId)?.get(fileKey(current.documentId, page.before, scope))
                ?? { file: componentProjectFiles(baseline.model.project, baseline.model.resources).find(value => value.path === page.before) }
              const id = surfaceIdOf(before?.file)
              if (page.before !== undefined && (!id || 'unavailable' in before! && before!.unavailable)) throw new Error(`没有这个页面位置：${page.before}`)
              return { kind: page.kind, title: page.title, ...(id ? { beforeSurfaceId: id } : {}) }
            })
            request = { intent: input.intent, pages, firstPageId }
          } else request = { intent: input.intent, kind: input.kind, title: input.title,
            ...(beforeSurfaceId !== undefined ? { beforeSurfaceId } : {}) }
        }
        else {
          const surfaceId = surfaceIdOf(file)
          if (!surfaceId) return failure('target-not-found', `没有这个页面：${input.path}`)
          request = input.intent === 'surface.move' ? { intent: input.intent, surfaceId,
            ...(beforeSurfaceId !== undefined ? { beforeSurfaceId } : {}) }
            : input.intent === 'surface.title' ? { intent: input.intent, surfaceId, title: input.title }
              : { intent: input.intent, surfaceId }
        }
        const drafts = input.intent === 'surface.add' ? ('pages' in input ? input.pages : [input]) : []
        const result: ContentApplyResult & { draftResults?: { surfaceId: string; result: ContentApplyResult }[] } =
          request.intent === 'surface.add' && drafts.some(draft => draft.content !== undefined || draft.from !== undefined || draft.reveals?.length)
          ? await this.addSurfaceDrafts(runId, operationId, requestDigest, baseline, request, drafts, 'pages' in input ? input : {}, scriptDiagnostics, preparedDocument !== undefined)
          : await apply(runId, operationId, requestDigest, baseline, request)
        if (result.commit !== 'committed' && result.commit !== 'unchanged') return { kind: 'read', data: { path: input.path, ...publicContentApplyReceipt(result) } }
        try {
          const exportsPageAddress = request.intent === 'surface.add' || request.intent === 'surface.title'
          const receipt = result.receipt
          const revision = receipt?.status === 'applied' || receipt?.status === 'unchanged' ? receipt.revision : undefined
          const exact = !exportsPageAddress ? undefined
            : revision !== undefined ? this.host.committedRevision?.(current, revision)
            : result.commit === 'unchanged' ? baseline : undefined
          const after = exact ?? await this.host.document(runId, input.project, 'read')
          const acknowledged = (exact || after.revision === revision) && after.epoch === current.epoch
          const files = componentProjectFiles(after.model.project, after.model.resources)
          if (request.intent === 'surface.add') {
            const observations = this.reads.get(runId)
            const targetFiles: ComponentProjectFile[] = []
            const pageIds = 'firstPageId' in request && request.firstPageId !== undefined
              ? [request.firstPageId, ...result.insertedIds] : result.insertedIds
            const targets = pageIds.map(surfaceId => {
              const nextFile = files.find(value => value.kind === 'structure' && surfaceIdOf(value) === surfaceId)
              if (!nextFile) throw new Error(`新页面没有正式文件路径：${surfaceId}`)
              let resolvedPath = nextFile.path, suffix = 2
              while (observations?.has(fileKey(current.documentId, resolvedPath, scope))
                && !sameFile(observations.get(fileKey(current.documentId, resolvedPath, scope))!.file, nextFile)) {
                resolvedPath = nextFile.path.replace(/\.json$/, '') + `-${suffix++}.json`
              }
              const targetFile = { ...nextFile, path: resolvedPath }
              targetFiles.push(targetFile)
              const surface = componentContainers(after.model.project).find(value => value.id === surfaceId)!
              return { surfaceId, path: resolvedPath, kind: surface.kind, title: surface.title,
                order: componentSurfaces(after.model.project).findIndex(value => value.id === surface.id),
                ...(acknowledged ? this.pageAddress(runId, after, targetFile, input.project) : {}) }
            })
            const pageDiagnostics: Array<ContentApplyDiagnostic & { surfaceId: string; path: string }> = []
            const contents = await Promise.all((result.draftResults ?? []).map(async draft => {
              const nextFile = files.find(value => value.kind === 'structure' && surfaceIdOf(value) === draft.surfaceId)
              if (!nextFile) throw new Error('首稿内容没有所属页面文件：' + draft.surfaceId)
              const path = targets.find(target => target.surfaceId === draft.surfaceId)?.path ?? nextFile.path
              for (const diagnostic of draft.result.diagnostics) {
                if (diagnostic.level !== 'info') pageDiagnostics.push({ ...diagnostic, surfaceId: draft.surfaceId, path })
              }
              const content = await this.contentReceipt(runId, input.project, path, baseline, nextFile, draft.result, scope, undefined, after)
              if (content.kind !== 'read' || !content.data || typeof content.data !== 'object' || Array.isArray(content.data))
                throw new Error('首稿内容没有正式回执')
              // The single batch receipt above remains the transaction owner.
              // Child facts add their actual result files, not another copy of it.
              const { receipt: _receipt, ...facts } = content.data as Record<string, unknown>
              return { surfaceId: draft.surfaceId, ...facts }
            }))
            // A later page observation must not become evidence for unseen child
            // values when the original command ACK could not project them.
            this.remember(runId, after, targetFiles, acknowledged, scope)
            const drafted = new Set(result.draftResults?.filter(draft => draft.result.commit === 'committed' || draft.result.commit === 'unchanged')
              .map(draft => draft.surfaceId))
            const playbackChecks = pagePlaybackChecks(after.model.project, acknowledged ? targets.filter(target => drafted.has(target.surfaceId)) : [], input.project)
            return { kind: 'read', data: { path: targets[0]?.path ?? input.path, ...publicContentApplyReceipt(result), targets,
              playbackChecks, ...(pageDiagnostics.length ? { pageDiagnostics } : {}), ...(contents.length ? { contents } : {}) } }
          }
          const surfaceId = request.intent === 'surface.remove' ? undefined : request.surfaceId
          const nextFile = files.find(value => value.kind === 'structure' && surfaceIdOf(value) === surfaceId)
          const occupied = nextFile && this.reads.get(runId)?.get(fileKey(current.documentId, nextFile.path, scope))
          const collision = occupied && (occupied.unavailable || !sameFile(occupied.file, nextFile!))
          if (request.intent === 'surface.title' && acknowledged && nextFile) {
            // Keep older aliases bound to their original page even when a new title collides with one.
            const path = collision && file ? file.path : nextFile.path
            const targetFile = { ...nextFile, path }
            this.remember(runId, after, [targetFile], false, scope)
            const surface = componentContainers(after.model.project).find(value => value.id === request.surfaceId)!
            return { kind: 'read', data: { path, ...publicContentApplyReceipt(result), targets: [{
              surfaceId: surface.id, kind: surface.kind, title: surface.title, ...this.pageAddress(runId, after, targetFile, input.project),
            }] } }
          }
          let introduced = false
          // The receipt can introduce this changed path, but cannot rebind an old alias to another page.
          if (nextFile && !collision) {
            const observations = [...(this.reads.get(runId)?.values() ?? [])].filter(value => !value.unavailable
              && value.snapshot.documentId === current.documentId && value.snapshot.epoch === baseline.epoch)
            const known = observations.find(value => sameFile(value.file, nextFile))
              ?? [...new Set(observations.map(value => value.snapshot))].flatMap(snapshot => {
                const file = componentProjectFiles(snapshot.model.project, snapshot.model.resources).find(value => sameFile(value, nextFile))
                return file ? [{ snapshot, file }] : []
              })[0]
            if (known) {
              this.remember(runId, known.snapshot, [{ ...known.file, path: nextFile.path }], false, scope)
              introduced = true
            }
          }
          return { kind: 'read', data: { path: introduced && nextFile ? nextFile.path : input.path, ...publicContentApplyReceipt(result),
            ...(collision ? { next: '页面路径与此前观察重名；调用 file.list 读取当前目录。' }
              : nextFile && !introduced ? { next: '页面已提交；调用 file.list 读取当前目录。' } : {}) } }
        } catch (error) {
          // A subsequent observation failure cannot erase the canonical commit receipt.
          return { kind: 'read', data: { path: input.path, ...publicContentApplyReceipt(result), diagnostics: [...result.diagnostics,
            { level: 'warning', code: 'framework-paths-unavailable', message: error instanceof Error ? error.message : String(error) }] } }
        }
      }
      if (input.intent === 'enhance') {
        if (file?.binding?.kind !== 'instance-source' || file.authorSource?.dependencyId
          || file.sourceFile && file.sourceFile.path !== file.implementation?.workspace?.entry)
          return failure('enhancement-target-required', '局部增强需使用当前实例的主 .view.js/.view.ts 或 workspace 入口路径；共享定义与依赖继续用 content 修改实际源码。')
        const actual = 'from' in input ? await this.host.source(runId, input.from, baseline, input.content) : undefined
        const content = actual ? actual.text : 'content' in input ? input.content : undefined
        const fresh: ComponentProjectFile = { ...file, sourceFile: undefined, authorSource: undefined,
          implementation: { kind: 'source', language: file.language ?? 'javascript', source: '' } }
        const source = actual && this.host.prepareSource ? await this.host.prepareSource(actual, fresh, 'content', runId)
          : content !== undefined ? componentFileContentSource(fresh, content, actual) : undefined
        if (source?.kind !== 'data' || source.implementation?.kind !== 'source') throw new Error('局部增强需要普通 JavaScript/TypeScript 业务模块')
        const enhancementResources = { ...baseline.model.resources, components: { ...baseline.model.resources.components } }
        for (const edit of source.componentFiles ?? []) if (edit.type === 'component.files.set' && edit.files)
          enhancementResources.components[edit.ownerId] = edit.files
        const edits = [...actual?.resourceEdits ?? [], ...source.componentFiles ?? [],
          ...componentAuthorEnhancementEdits(baseline.model.project, enhancementResources, file.binding.instanceId, source.implementation)]
        const instanceId = file.binding.instanceId
        const id = edits.filter(edit => edit.type === 'implementation.set' && edit.instanceId === instanceId).at(-1)
        const enhancementId = id?.type === 'implementation.set' && id.implementation?.kind === 'source' ? id.implementation.moduleBindings?.['./enhancement'] : undefined
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', edits, ...fileWriteContext(file), diagnostics: actual?.diagnostics })
        return captureApply ? { kind: 'read', data: publicContentApplyReceipt(result) }
          : this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope, enhancementId)
      }
      if (file?.programMember) {
        if (scope?.state || file.target?.kind !== 'instance') return failure('program-original-required', memberHelp)
        if (input.intent && input.intent !== 'content' || input.region || 'from' in input && input.content !== undefined)
          return failure('program-content-required', '网页原稿请用 content 提交全文、edits 局部替换，或用 from 指定一份文件或成果。')
        if (!this.host.embeddedProgram) return failure('service-unavailable', '当前宿主无法更新工程内的网页原稿。')
        let content = 'from' in input
          ? programMemberText(file.programMember.path, (await this.host.source(runId, input.from, baseline)).bytes)
          : input.content
        if (content === undefined) return failure('file-text-required', '来源无法按 UTF-8 文本读取，已保留网页原稿。')
        const submitted = copyComponentProjectFile(file, { content: proposedMember ?? content })
        // A job's frozen input remains its basis even after a later file read.
        const source = 'from' in input ? resolveJobArtifactSource(input.from) : null
        const frozen = source?.kind === 'compute' ? await this.host.computeBasis?.(runId, source.job, {
          projectId: current.model.project.id, instanceId: file.target.instanceId, name: file.programMember.path,
        }) : undefined
        if (baseline.revision !== current.revision || frozen !== undefined || !projectionEdit && seen && !seen.captured) {
          const observed = file
          const latest = authoringFiles(current, undefined, observed).find(candidate => sameFile(observed, candidate))
          const before = frozen ?? observed.content
          const conflict = () => failure('program-member-changed', '网页原稿已被修改或移除，已保留当前稿。请重新读取该文件并核对改动。',
            { commit: 'not_committed', ...this.repairDetails(runId, current, observed, input.path, input.project) })
          if (latest?.content === undefined) return conflict()
          if (latest.content !== before && latest.content !== content) {
            const path = file.programMember.path
            if (before === undefined || !/\.(?:[cm]?js|html?)$/i.test(path)) return conflict()
            const plan = planProgramScriptMerge(before, latest.content, content, /\.html?$/i.test(path) ? 'html' : 'module')
            if (plan.conflicts.length) return conflict()
            content = mergedDocumentSource(plan)
          }
          baseline = current
        }
        const { edits, readPaths, notices, diagnostics = [] } = await planProgramMemberEdit(baseline.model, file.target.instanceId,
          { [file.programMember.path]: content }, this.host.embeddedProgram, 'newFiles' in input ? input.newFiles : undefined)
        const reported = new Set(diagnostics.map(item => item.message))
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', target: file.target, edits, readPaths,
          diagnostics: [...diagnostics, ...notices.filter(message => !reported.has(message))
            .map(message => ({ level: 'warning' as const, code: 'program-original', message }))] }, submitted)
        return captureApply ? { kind: 'read', data: publicContentApplyReceipt(result) }
          : this.contentReceipt(runId, input.project, input.path, baseline, submitted, result, scope)
      }
      if (!file && isProjectPythonScript(input.path)) {
        if (scope && (scope.kind !== 'document' || scope.state) || input.intent && input.intent !== 'content')
          return failure('document-required', '工程脚本请用整件工程的 content 或 from 创建。')
        const bytes = 'from' in input ? (await this.host.source(runId, input.from, baseline)).bytes
          : new TextEncoder().encode(input.content)
        const asset = { id: crypto.randomUUID(), path: input.path, filename: input.path.split('/').at(-1)!,
          mimeType: 'text/x-python', byteLength: bytes.byteLength }
        const result = await apply(runId, operationId, requestDigest, baseline, {
          intent: 'canonical', edits: [{ type: 'asset.add', asset, bytes }],
        })
        return { kind: 'read', data: { path: input.path, ...publicContentApplyReceipt(result) } }
      }
      if (file?.original && file.original.kind !== 'workbook' && file.binding?.kind === 'asset') {
        if (scope && (scope.kind !== 'document' || scope.state))
          return failure('document-required', '原件可能在多处使用，请在整件工程范围内修改。')
        if ('from' in input || input.intent && input.intent !== 'content' || !input.content)
          return failure('office-edit-required', '请读取工程内原件，再用 content 提交文档修改或字段关联。')
        const change = JSON.parse(input.content)
        const plan = file.original.kind === 'design'
          ? await prepareProjectDesignEdit(baseline.model, file, change, this.host)
          : await prepareProjectOfficeEdit(baseline.model, file, runId, change, this.host,
            path => this.captureFile(runId, current, path, false, input.project))
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', ...plan })
        return captureApply ? { kind: 'read', data: publicContentApplyReceipt(result) }
          : this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope)
      }
      if (file?.original?.kind === 'workbook' && file.binding?.kind === 'asset') {
        if (!this.host.embeddedWorkbook) return failure('service-unavailable', '当前宿主无法编辑工程内工作簿。')
        if (scope && (scope.kind !== 'document' || scope.state))
          return failure('document-required', '工作簿可能在多处使用，请在整件工程范围内更新原件。')
        const original = originalTarget(baseline.model, file), assetId = file.binding.assetId
        if ('from' in input || input.intent && input.intent !== 'content' || projectionEdit || !input.content)
          return failure('workbook-edit-required', '请用 file.read 查看原表，再用 content 提交 Excel edits 或程序关联，原件保持不变。')
        const change = JSON.parse(input.content)
        if (!original && (change?.program === undefined || change.unlink))
          return failure('workbook-view-required', '请先连接网页，或在页面结构路径用 intent:"insert" 和 from 复用此工作簿，再编辑原表。' + workbookReadHint)
        const readPaths = original?.readPaths ?? [['assets', assetId]]
        let edits: ComponentEdit[]
        const diagnostics: ContentApplyDiagnostic[] = []
        if (change?.program !== undefined) {
          if (multipleWorkbookSyntax(change)) return failure('workbook-program-required', workbookReadHint)
          if ((change.input === undefined) !== (change.range === undefined))
            return failure('workbook-program-required', '试算需要同时提供 input 和 range。只读可见单元格时省略两者，用 read 指定地址。')
          const link = workbookLink.parse(change)
          const target = this.captureFile(runId, current, link.program, false, input.project).file
          if (target.kind !== 'html' || target.target?.kind !== 'instance')
            return failure('workbook-program-required', '请选择网页程序的 .content.html 路径。')
          const programId = target.target.instanceId
          if ('unlink' in link) {
            edits = planWorkbookUnbinding(baseline.model, original!.address, programId)
          } else {
            const { program: _path, read, append, ...selection } = link
            edits = original
              ? await planWorkbookBinding(baseline.model, original.address, programId, selection, read, this.host.embeddedWorkbook, append)
              : await planProgramWorkbook(baseline.model, { assetId }, programId, selection, read, this.host.embeddedWorkbook, append)
            const snapshot = baseline.model.project.instances[programId]?.authoring?.workbookSnapshot
            if (snapshot && edits.some(edit => edit.type === 'authoring.set' && !edit.path.length && edit.value
              && typeof edit.value === 'object' && !Array.isArray(edit.value) && edit.value.workbookSnapshot !== snapshot))
              diagnostics.push({ level: 'info', code: 'workbook-snapshot-replaced', instanceId: programId,
                message: '重新连接工作簿已更新此网页保留的读数快照。' })
          }
        } else {
          const content = officeEditContentSchema.parse({ format: 'xlsx', ...change })
          if (content.format !== 'xlsx') return failure('workbook-edit-required', '内嵌工作簿使用 Excel 编辑操作。')
          const plan = await planEmbeddedWorkbookEdit(baseline.model, original!.address, content, this.host.embeddedWorkbook, undefined, this.host)
          edits = plan.edits
          for (const item of plan.snapshot.diagnostics ?? []) diagnostics.push({ level: 'warning', code: item.code, message: item.message })
          for (const edit of edits) {
            if (edit.type !== 'authoring.set' || edit.path[0] !== 'workbookProgram' || !edit.value
              || typeof edit.value !== 'object' || Array.isArray(edit.value) || typeof edit.value.values !== 'string') continue
            const link = programWorkbooks({ workbookProgram: edit.value as WorkbookProgram }).find(item => item.assetId === assetId)
            const message = link && workbookProgramError(link.values)
            if (message) diagnostics.push({ level: 'warning', code: 'workbook-program-unavailable',
              instanceId: edit.instanceId, message, repairable: true })
          }
        }
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', edits, readPaths, diagnostics })
        return captureApply ? { kind: 'read', data: publicContentApplyReceipt(result) }
          : this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope)
      }
      if (file?.target?.kind === 'instance' && baseline.model.project.instances[file.target.instanceId]?.authoring?.workbook
        && (file.kind === 'html' || file.kind === 'data' && !file.binding))
        return failure('workbook-edit-required', '当前表格是 Excel 原件的局部显示。请使用其 XLSX 路径修改单元格和公式。')
      if (file?.target?.kind === 'instance' && baseline.model.project.instances[file.target.instanceId]?.authoring?.officeView
        && (file.kind === 'html' || file.kind === 'data' && !file.binding))
        return failure('office-edit-required', '当前内容是 Office 原件的显示区域。请用 file.read 和 project.apply 编辑对应的 DOCX 或 PPTX。')
      if (file?.target?.kind === 'instance' && baseline.model.project.instances[file.target.instanceId]?.authoring?.designView
        && (file.kind === 'html' || file.kind === 'data' && !file.binding))
        return failure('design-edit-required', '请双击画布上的分层设计修改图层。')
      if (file?.binding) {
        const intent = input.intent ?? 'content'
        if (intent === 'insert' || intent === 'redo') return failure('file-content-required', '此路径修改已存在的正式字段；向页面插入或重做请使用页面结构路径。')
        let actual = 'from' in input ? await this.host.source(runId, input.from, baseline, input.content) : undefined
        let content = actual ? actual.text : 'content' in input ? input.content : undefined
        let source: ContentApplySource | undefined
        if (file.binding.kind === 'flow' || file.binding.kind === 'theme') {
          actual ??= { filename: file.path, bytes: new TextEncoder().encode(content ?? ''), text: content }
          actual.assetContext = projectAssetContext(baseline, file)
          if (this.host.prepareSource) {
            source = await this.host.prepareSource(actual, file, intent, runId)
            if (source.kind === 'html') content = source.html
            else if (source.kind === 'data' && typeof source.fields[0]?.value === 'string') content = source.fields[0].value
          }
        } else if ((file.binding.kind === 'definition-source' || file.binding.kind === 'instance-source') && !(file.kind === 'asset' && actual?.text === undefined)) {
          source = actual && this.host.prepareSource ? await this.host.prepareSource(actual, file, intent, runId)
            : content !== undefined ? componentFileContentSource(file, content, actual) : undefined
        } else if (file.binding.kind === 'asset' && file.mimeType?.startsWith('image/')) {
          actual ??= { filename: file.path, bytes: new TextEncoder().encode(content ?? ''), text: content }
          if (this.host.prepareSource) await this.host.prepareSource(actual, file, intent, runId)
        }
        const diagnostics: ContentApplyDiagnostic[] = [...actual?.diagnostics ?? []]
        let viewport: ComponentSpatialPose | undefined
        if (file.binding.kind === 'spatial' && content !== undefined) {
          const value = JSON.parse(content)
          if (value.home === 'currentViewport' || Array.isArray(value.stops) && value.stops.some((stop: { pose?: unknown }) => stop.pose === 'currentViewport')) {
            if (!this.host.spatialViewport) throw new Error('当前宿主没有空间视口，请打开原空间页面后重试')
            viewport = await this.host.spatialViewport(runId, baseline, file.binding.surfaceId)
          }
        }
        const edits = file.binding.kind === 'project-settings' && this.host.settings
          ? await this.host.settings(runId, baseline, componentProjectSettings(baseline, content ?? ''))
          : [...actual?.resourceEdits ?? [], ...canonicalComponentFileEdits(baseline, file, content, source, actual, diagnostics, viewport)]
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', edits, ...fileWriteContext(file), diagnostics })
        return captureApply ? { kind: 'read', data: publicContentApplyReceipt(result) }
          : this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope)
      }
      if (!file?.target) return failure('target-not-found', input.path.includes('.program/') ? memberHelp : `没有可应用的工程目标：${input.path}`)
      // Literal CSS/JS inside .content.html belongs to the observed HTML owner,
      // not to the canonical theme/style planner. Normalize before source preparation.
      const intent = input.intent === 'style' && file.kind === 'html' && file.path.endsWith('.content.html')
        ? 'content' : input.intent ?? (file.kind === 'style' ? 'style' : 'content')
      if (file.webModule && intent !== 'content') return failure('module-content-required', '作者模块文件仅修改该模块内容；插入或重做对象请使用对象或页面路径。')
      if (file.kind === 'structure' && intent === 'content') return failure('content-target-required', '这是工程结构观察；请修改同名目录中的对象内容，或明确插入/重做意图。',
        { commit: 'not_committed', ...this.repairDetails(runId, current, file, input.path, input.project) })
      if (file.kind === 'html' && file.contentEditUnavailable && !file.projection && intent === 'content') return failure('professional-target-required', file.contentEditUnavailable,
        { commit: 'not_committed', ...this.repairDetails(runId, current, file, input.path, input.project) })
      const seenSource = intent === 'insert' && 'from' in input
        ? this.reads.get(runId)?.get(fileKey(current.documentId, input.from, scope)) : undefined
      const existing = seenSource?.file.original?.kind === 'workbook' && seenSource.file.binding?.kind === 'asset'
        ? seenSource.file.binding.assetId : undefined
      if (existing && seenSource && (seenSource.unavailable || seenSource.snapshot.epoch !== current.epoch))
        return failure('project-changed', '复用的工作簿已变化，请重新读取。')
      const documentAsset = seenSource?.file.original && !existing && seenSource.file.binding?.kind === 'asset'
        ? seenSource.file.binding.assetId : undefined
      const sourcePath = !existing && !documentAsset && 'from' in input ? input.from : undefined
      const actual = sourcePath ? await this.host.source(runId, sourcePath, baseline, input.content) : undefined
      if (intent === 'insert' && (documentAsset || actual && /\.(docx|pptx|design\.json)$/i.test(actual.filename))) {
        const surfaceId = surfaceIdOf(file)
        if (!surfaceId || scope?.state) return failure('surface-required', '请把文稿插入目标页的基础画布。')
        const asset = documentAsset ? baseline.model.project.assets[documentAsset] : undefined
        if (documentAsset && (!(asset?.officeVersion || asset?.designVersion) || seenSource?.unavailable || seenSource?.snapshot.epoch !== current.epoch))
          return failure('project-changed', '复用的文稿已变化，请重新读取。')
        const original = asset ? { filename: asset.filename || asset.path, bytes: baseline.model.resources.assets[asset.id] } : actual
        if (!original?.bytes) return failure('not-found', '找不到文稿原件。')
        const design = asset ? !!asset.designVersion : /\.design\.json$/i.test(original.filename)
        const { edits } = design
          ? await prepareDesignInsertion(baseline.model, surfaceId, original, documentAsset, input.region, this.host)
          : await prepareOfficeInsertion(baseline.model, surfaceId, original, documentAsset, input.region, input.content, this.host)
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', edits, ...fileWriteContext(file),
          ...(documentAsset && { readPaths: [['assets', documentAsset]] }) })
        const receipt = captureApply ? { kind: 'read' as const, data: publicContentApplyReceipt(result) }
          : await this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope)
        const office = asset?.path ?? edits.find(edit => edit.type === 'asset.add')?.asset.path
        return receipt.kind === 'read' && result.commit === 'committed' && office
          ? { kind: 'read', data: { ...receipt.data as object, [design ? 'design' : 'office']: office } } : receipt
      }
      if (intent === 'insert' && (existing || actual && /\.xlsx$/i.test(actual.filename))) {
        if (!this.host.embeddedWorkbook) return failure('service-unavailable', '当前宿主无法内嵌工作簿。')
        const surfaceId = surfaceIdOf(file)
        const name = actual?.filename.split(/[\\/]/).at(-1) || '工作簿.xlsx'
        const options = input.content ? JSON.parse(input.content) : {}
        let edits: ComponentEdit[]
        if (file.kind === 'html' && file.target.kind === 'instance' && !file.projection && !input.region) {
          if (scope && (scope.kind !== 'document' || scope.state))
            return failure('document-required', '向程序内嵌原表需要整件工程范围。')
          const binding = insertWorkbookReader.safeParse(options)
          if (!binding.success || multipleWorkbookSyntax(binding.data)) return failure('workbook-program-required',
            '向网页开放读数，content 用 {"sheet":"表名","read":["B2"]}，试算另给 input 和 range。' + workbookReadHint + '需要显示表格请插入页面结构路径。')
          const { read, append, live, ...selection } = binding.data
          if (existing && live) return failure('workbook-source-required', '关联已有工程原表，请在原件路径用 workspaceLink 指定外部来源。')
          const source = existing ? { assetId: existing }
            : await programWorkbookSource(this.host, runId, baseline, sourcePath!, live, actual)
          edits = await planProgramWorkbook(baseline.model, source, file.target.instanceId, selection, read, this.host.embeddedWorkbook, append)
        } else {
          if (!surfaceId || scope?.state) return failure('surface-required', '请把工作簿插入目标页的基础画布，或向网页程序开放读数。')
          const view = workbookView.parse(options)
          edits = (await planWorkbookInsertion(baseline.model, surfaceId, {
            assetId: existing, name, bytes: actual?.bytes, ...view,
            ...(input.region && { width: input.region.width, height: input.region.height,
              x: input.region.transform[4], y: input.region.transform[5] }),
          }, this.host.embeddedWorkbook)).edits
        }
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', edits, ...fileWriteContext(file),
          ...(existing && { readPaths: [['assets', existing]] }) })
        const receipt = captureApply ? { kind: 'read' as const, data: publicContentApplyReceipt(result) }
          : await this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope)
        const workbook = existing ? baseline.model.project.assets[existing]?.path : edits.find(edit => edit.type === 'asset.add')?.asset.path
        return receipt.kind === 'read' && result.commit === 'committed' && workbook
          ? { kind: 'read', data: { ...receipt.data as object, workbook } } : receipt
      }
      const effectiveRegion = input.region ?? taskTargetRegion(actual?.metadata?.targetContext, {
        documentId: baseline.documentId, epoch: baseline.epoch, target: file.target, editingContext: file.editingContext })
      const placement = contentPlacementRegion({ intent, target: file.target, region: effectiveRegion })
      const preparationFile = placement ? { ...file, programViewport: { width: placement.width, height: placement.height } } : file
      let source: ContentApplySource
      let sourceDiagnostics: ContentApplyDiagnostic[] | undefined
      if (actual) {
        actual.assetContext = projectAssetContext(baseline, file)
        source = this.host.prepareSource ? await this.host.prepareSource(actual, preparationFile, intent, runId)
          : actual.text !== undefined ? componentFileContentSource(file, actual.text, actual) : (() => { throw new Error('当前文件需要专业资源适配；原始字节已保留。') })()
        sourceDiagnostics = actual.diagnostics
      } else {
        source = componentFileContentSource(file, input.content!)
        const resourceNamespace = file.kind === 'html' || file.kind === 'page' ? 'project' as const : undefined
        if (source.kind === 'html' && resourceNamespace) source = { ...source, resourceNamespace }
        if (this.host.prepareSource && (source.kind === 'html' || file.webModule)) {
          const actual: ComponentProjectFileInput = { filename: file.path, bytes: new TextEncoder().encode(input.content!), text: input.content!,
            assetContext: projectAssetContext(baseline, file), ...(resourceNamespace ? { resourceNamespace } : {}) }
          const prepared = await this.host.prepareSource(actual, preparationFile, intent, runId)
          sourceDiagnostics = actual.diagnostics
          // Literal tool content is already journaled; only a supplied file has an original file asset.
          if (prepared.kind === 'html') { const { original: _original, ...content } = prepared; source = content }
          else source = prepared
        }
      }
      if (file.kind === 'style' && intent === 'style' && source.kind === 'style' && file.target.kind === 'instance') {
        const diagnostics: ContentApplyDiagnostic[] = []
        const context = file.editingContext
        const project = context ? resolveComponentPresentation(baseline.model.project, context.surfaceId, context.stateId) : baseline.model.project
        const instance = project.instances[file.target.instanceId]!
        const style = applyComponentStylePatch(instance.style, source.style, (name, reason) => diagnostics.push(reason === 'geometry'
          ? { level: 'info', code: 'frame-style-preserved', message: `外层 ${name} 由正式 frame 持有，样式修改未改变它。` }
          : { level: 'warning', code: 'unsupported-css-value', message: `${name} 不是当前 CSS consumer 支持的标量样式值，已保留其余样式。`, repairable: true }), componentFlowStylePolicy(project, instance, source.style))
        const edits: ComponentEdit[] = equalComponentValue(instance.style ?? {}, style) ? []
          : [{ type: 'style.set', instanceId: instance.id, path: [], value: style }]
        const mapped = context ? presentationComponentEdits(baseline.model.project, context.surfaceId, context.stateId, edits) : edits
        const result = await apply(runId, operationId, requestDigest, baseline, { intent: 'canonical', edits: mapped, ...fileWriteContext(file), diagnostics })
        return captureApply ? { kind: 'read', data: publicContentApplyReceipt(result) }
          : this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope)
      }
      if (source.kind === 'html') source = { ...source, scope: projectionEdit && file.projection ? 'projection' : 'target' }
      const request: ContentApplyRequest = { intent, target: file.target, source, ...(file.projection ? { projection: file.projection } : {}),
        ...(sourceDiagnostics?.length ? { diagnostics: sourceDiagnostics } : {}),
        ...(effectiveRegion ? { region: effectiveRegion } : {}),
        ...(file.editingContext ? { editingContext: file.editingContext } : {}) }
      const result = await apply(runId, operationId, requestDigest, baseline, request)
      return captureApply ? { kind: 'read', data: publicContentApplyReceipt(result) }
        : this.contentReceipt(runId, input.project, input.path, baseline, file, result, scope, undefined, undefined, patch)
    } catch (error) {
      if (error instanceof ToolError) throw error
      if (error instanceof ComponentEnhancementContractError) return failure(error.code, error.message, {
        commit: 'not_committed', input: raw, diagnostics: [{ level: 'error', code: error.code, stage: error.stage,
          file: error.file, line: error.line, column: error.column, lineText: error.lineText, message: error.message, repairable: true }],
        ...(repairContext ? this.repairDetails(runId, repairContext.snapshot, repairContext.file, repairContext.path, repairContext.project) : {}),
      })
      if (error instanceof z.ZodError) {
        const detail = compactToolInputError(error, { name, input: raw as Record<string, unknown> },
          repairContext ? { phase: 'preparation', inputFieldPrefix: 'content' } : {})
        return { ...detail, data: { ...(detail.data as object), commit: 'not_committed',
          ...(repairContext ? { path: repairContext.path, currentRevision: repairContext.snapshot.revision } : {}) } }
      }
      return failure('project-file-unresolved', error instanceof Error ? error.message : String(error),
        { commit: 'not_committed', tool: name, phase: repairContext ? 'preparation' : 'admission',
          ...(repairContext ? { path: repairContext.path, inputField: raw && typeof raw === 'object' && 'from' in raw ? 'from' : 'content',
            repair: { kind: 'input', next: '按本项诊断修正所提供的内容；当前已观察路径无需重复读取。' } } : {}) })
    }
  }
}
