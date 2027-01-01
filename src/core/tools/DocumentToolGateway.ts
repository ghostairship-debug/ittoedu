import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { modelToProjectData } from '../v2/glxDocumentModel'
import type { ProjectEditInput } from '../v2/projectEdit'
import { glxEditTargets } from './GlxEditScope'
import { projectSummary } from '../v2/guolingProject'
import { mapAcknowledgedRange, type SourceSplice } from './ToolReadCoverage'
import { HostToolCoordinator, hostTaskTargetContexts, hostImageSchemas, type imageInput, isHostToolName, type HostToolServices, type WorkflowArtifactAssembler } from './HostToolServices'
import { nativeTaskDelivery, nativeAgentMessage } from './NativeTaskDelivery'
import { hostArtifactSaveSchema, resolveJobArtifactSource } from './HostArtifactTools'
import { completedViewActions, executeViewCheck, viewCheckInputSchema, type ViewActionToolName, type ViewCheckReceipt } from './ViewActionTools'
import { htmlObservationAction } from './ViewObserveTools'
import { connectedOrdinaryTools, isOrdinaryTool, ordinaryToolEffect } from './ordinaryTools'
import { targetPatch, targetWrite, targetRead, targetGrep, type OrdinaryExternalCall } from './ordinaryInput'
import { textReplaceInputSchema } from './TextReplaceInput'
import { computeRunSchema, jobRef, ordinaryJobCall } from './ordinaryJobs'
import { grepText, isOrdinarySource, readOrdinarySource } from './ordinarySources'
import { parseOrdinaryProjectInput } from './ordinaryProject'
import { applyTextPatches, matchTextPatches, type LocatedEdit } from './textPatchMatch'
import { applySourceEdits, authorSourceAfterEdits, planSourceEdit } from './sourceEdit'
import type { ToolTargetResolver } from './ToolRegistration'
import type { HostImageInput, HostImageRunOptions, PrepareImageResourcePort } from './imageResource'
import type { PrepareMediaResourcePort } from './mediaResource'
import type { AssetSource } from '../../shared/contracts/media-v1/types'
import type { ImageAssetResource } from './imageAssetMetadata'
import { z } from 'zod'
import { publicWriteToolResult } from './publicWriteReceipt'
import { compactToolInputError } from './ToolInputDiagnostic'
import { ToolError } from './ToolError'
import { textPageEnd } from './AgentFileTools'
import { sameWorkspacePath } from '../../shared/workspaceIdentity'
import { isSourceDocumentModel, sourceDocumentVersion, type DocumentCommand, type DocumentDriver, type DocumentSnapshot, type DocumentModel } from '../../shared/workbench/document'
import type { ModelToolCall, PreparedToolImage, ToolDefinition, ToolGateway, ToolResult, ToolRunGrant, ToolTarget, ToolAdvisory } from '../../shared/workbench/tools'
import type { LocalToolRunIntent, LocalToolRunPreview, WorkflowSource } from '../../shared/workbench/toolPorts'
import type { DocumentSaveExpectedDocument } from '../../shared/workbench/documentSave'
import { DocumentRegistry } from '../documents/DocumentRegistry'
import { documentDigest } from '../documents/documentDigest'
import type { BatchMutationCall, InitialToolProfile, RunToolScope, ToolFamily } from './ToolCatalog'
import { docxToolInspection, projectOfficePath } from './OfficeContentTools'
import { viewObserveInputSchema, glxObservationTarget, observationProjectId, observationSnapshotMatches } from '../../shared/workbench/viewObservation'
import { childTargets, containsTarget, mapMarkdownRange, readTarget, readSemanticTarget, targetFootprint, readEditableTargetContent, editableReplacementFormat, recoverEditableTargetAfterReplacement, prepareHtmlAuthorFieldEdit, mapHtmlAuthorFieldTarget, planTextSelectionReplacement } from './ToolTargets'
import { formatMarkdownSource } from './textFormatting'
import { equalComponentValue } from '../../shared/componentValue'
import { skillReadInputSchema } from './SkillTools'
import { profileSkillNames, selectedTaskSkill, skillCapabilityProfile, taskCapabilitySelectionSchema, type TaskCapabilitySelection } from '../../shared/workbench/taskCapabilities'
import { readHtmlAuthoringRecords } from '../../shared/html/htmlAuthoringRecords'
import { htmlAuthorReadForEditing, htmlAuthorReadHint } from './htmlAuthorRead'
import { replacePageSource } from '../../shared/html/pageSources'
import { htmlElementCommand, selectedHtmlElement } from '../../shared/html/htmlElementProperties'
import { isHtmlDocument } from '../../shared/workbench/htmlDocumentExport'
import { prepareHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { applyPageDraftStyle } from '../../shared/html/pageDraftStyle'
import { planAggregateMarkdownTextEdit } from '../../shared/document/aggregateTextEdit'
import { applyCreationLinks, planCreationSceneLinks, type CreationLinkOperation } from './creationSceneLinks'
import type { CreationSceneLink } from '../../shared/workbench/creationWorkflow'
import { currentGlxSourceIssues, formalCreationScopeChanged } from './creationReviewScope'
import { freezeGlxPage, glxPageContext, glxWorkflowPage, type GlxWorkflowSnapshot } from './GlxWorkflowScope'

type RunSource = { text: string; document?: {
  epoch: string; revision: number; footprint: string
  reads?: Map<string, [number, number][]>
} }

// Pages can arrive out of order. Keep disjoint intervals per view of this revision.
function recordSourcePage(document: NonNullable<RunSource['document']>, digest: string, start: number, end: number, total: number) {
  const reads = document.reads ??= new Map()
  const ranges = reads.get(digest) ?? []
  let i = 0
  while (i < ranges.length && ranges[i][1] < start) i++
  let j = i
  while (j < ranges.length && ranges[j][0] <= end) {
    start = Math.min(start, ranges[j][0])
    end = Math.max(end, ranges[j++][1])
  }
  ranges.splice(i, j - i, [start, end])
  reads.set(digest, ranges)
  return ranges[0][0] === 0 && ranges[0][1] === total
}
type ExportedPage = { path: string; fileVersion: string }

function assertExportedPage(page: ExportedPage | undefined, snapshot?: DocumentSnapshot) {
  if (page && (!snapshot || snapshot.dirty || snapshot.binding.kind !== 'file'
    || !sameWorkspacePath(page.path, snapshot.binding.path) || page.fileVersion !== snapshot.binding.version))
    throw new ToolError('observation-stale', '交付页已变化或有未保存修改，未在其他版本上试用。请核对交付页后重新实测。')
}

interface Run {
  /** Exact file reads in this run, pointing into the existing session history. */
  glxSourceReads?: Map<string, number>
  glxOfficeVersions?: Map<string, string>
  glxOfficeCopy?: string
  grant: ToolRunGrant
  inlineProgramFiles?: (html: string) => Promise<ReadonlyMap<string, Uint8Array>>
  readWorkbookAttachment?: (id: string) => Promise<{ snapshot: { name: string }; bytes: Uint8Array }>
  inlinePageEdit?: (source: string, edit: LocatedEdit) => Promise<string>
  stopBarrier?: Promise<void>
  stopCleanup?: Promise<void>
  /** A creation parent coordinates this one document. Active workers and review ranges still guard their own writes. */
  creationDocument?: { documentId: string; epoch: string }
  /** Temporary ranges of the existing Workflow check; no persisted lock owner. */
  creationReviews?: Map<string, Array<{ path: string; documentId: string; epoch: string; surfaceId: string; snapshot?: GlxWorkflowSnapshot }>>
  toolScopes: RunToolScope[]
  /** Frozen authorization categories; target continuity may suspend a range, never revoke a grant. */
  authorizedTargets: Map<string, readonly ToolTarget[]>
  historySuspended?: Map<string, { target: ToolTarget; footprint: string; source?: string }[]>
  loadedFamilies: Set<ToolFamily>
  loadedNames: Set<string>
  /** Ephemeral catalog generation; no document authority or persisted task state. */
  catalogRevision?: number
  extensionProfiles?: Set<NonNullable<TaskCapabilitySelection['capabilityProfile']>>
  initialToolProfile?: InitialToolProfile
  taskCapabilities?: TaskCapabilitySelection
  loadedSkills?: Set<string>
  currentCourseDocumentId?: string
  currentHtmlDocumentId?: string
  currentObservationCarrier?: 'html' | 'course'
  currentDocumentId?: string
  contentTarget?: string
  documentEdits?: Set<string>
  advertised?: { messageOnly?: boolean; definitions: ToolDefinition[]; names: Set<string>; allowed: Set<string>; discoverable: string[];
    availableFamilies: { family: ToolFamily; description: string; count: number }[] }
  epochs: Map<string, string>
  documentLeases: Map<string, string>
  sources: Map<string, RunSource>
  stopped: boolean
  history: Map<string, { undoDepth: number; redoDepth: number }>
  /** Receipt lookup survives detaching a document; these ids carry no authority. */
  detachedDocuments?: Set<string>
  watches: Map<string, () => void>
}
interface Handle {
  runId: string
  lease: string
  documentId: string
  epoch: string
  revision: number
  target: ToolTarget
  footprint: string
  expectedFootprint: string
  conflicted: boolean
  /** Complete coverage at the revision captured by this read. */
  completeSource?: true
  /** Only an uninterrupted canonical undo/redo sequence can restore this acknowledged target. */
  historyConflict?: boolean
  /** A conflict may still have an exact current range for an explicit reread. */
  recoveryTarget?: ToolTarget
  source?: string
  writable: boolean
  readOnly?: boolean
}
interface Cursor { runId: string; documentId: string; epoch: string; revision: number; target: string; method: string; digest: string; offset: number }
const DEFAULT_READ_CHARS = 12_000

// Preview and semantic read page through the same HTML before and after saving.
// Explicit object reads and source ranges still address the full source.
function documentAuthorSource(snapshot: DocumentSnapshot, target: ToolTarget) {
  if (target.kind === 'document' && snapshot.model.kind === 'text' && isHtmlDocument(snapshot))
    return htmlAuthorReadForEditing(snapshot.model.source, true)
}
interface ImageApplicationCapture { runId: string; sourceOperationId: string; operationId: string; requestDigest: string; snapshot: DocumentSnapshot;
  target: Extract<ToolTarget, { kind: 'course-surface' | 'course-instance' }>; mode: 'insert' | 'replace'; handle: Handle; result?: ToolResult }
/** Current Session facts are distinct from a historical save/export receipt. */
export function documentSnapshotFacts(snapshot: DocumentSnapshot) {
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, dirty: snapshot.dirty,
    kind: snapshot.model.kind, ...(snapshot.model.resources.glx ? { glx: true } : {}),
    ...(snapshot.binding.kind === 'file' ? { path: snapshot.binding.path } : { suggestedName: snapshot.binding.suggestedName }) }
}
function sourceField(target: ToolTarget): boolean { return target.kind === 'text-selection' ? target.fragments.every(fragment => sourceField(fragment.target)) : target.kind === 'markdown-range' || target.kind === 'html-author-field' && Boolean(target.source) }
function mapSourceTarget(before: string, after: string, target: ToolTarget): ToolTarget {
  if (target.kind === 'text-selection') return { ...target, fragments: target.fragments.map(fragment => ({ ...fragment, target: mapSourceTarget(before, after, fragment.target) as typeof fragment.target })) }
  return target.kind === 'markdown-range' ? mapMarkdownRange(before, after, target)
    : target.kind === 'html-author-field' ? mapHtmlAuthorFieldTarget(before, after, target) : target
}
function mapAcknowledgedSourceTarget(target: ToolTarget, edits: readonly SourceSplice[], before?: string, after?: string): ToolTarget {
  if (target.kind === 'text-selection') return { ...target, fragments: target.fragments.map(fragment => ({ ...fragment, target: mapAcknowledgedSourceTarget(fragment.target, edits, before, after) as typeof fragment.target })) }
  if (target.kind === 'html-author-field' && target.source && before !== undefined && after !== undefined
    && readHtmlAuthoringRecords(after)[target.authorKey]) return mapHtmlAuthorFieldTarget(before, after, target, true)
  return target.kind === 'markdown-range' ? mapAcknowledgedRange(target, edits)
    : target.kind === 'html-author-field' && target.source ? { ...target, source: mapAcknowledgedRange(target.source, edits) } : target
}
/** A conservative upper bound on kinds reachable under the frozen grant. Gateway still checks every concrete target. */
function writableKinds(model: DocumentModel, writable: readonly ToolTarget[]): ToolTarget['kind'][] {
  const kinds = new Set<ToolTarget['kind']>()
  for (const target of writable) {
    kinds.add(target.kind)
    if (target.kind === 'text-selection') for (const fragment of target.fragments) kinds.add(fragment.target.kind)
    if (target.kind === 'document') {
      if (isSourceDocumentModel(model)) { kinds.add('markdown-range'); kinds.add('html-author-field') }
    }
  }
  return [...kinds]
}

export interface DocumentToolGatewayOptions { prepareImage?: PrepareImageResourcePort; prepareMedia?: PrepareMediaResourcePort; services?: HostToolServices;
  glx?: {
    edit: typeof import('../../main/workbench/glx/GlxV2ProjectAdapter').applyProjectEditToSession
    session: typeof import('../../main/workbench/glx/GlxV2ProjectAdapter').createGlxProjectSession
    source: typeof import('../../main/workbench/glx/GlxSourceTools').executeGlxSourceTool
    office: typeof import('../../main/workbench/glx/GlxOffice').executeGlxOffice
  }
  /** Main's existing read path owner canonicalizes a physical path; virtual project paths stay in their owner. */
  resolveFilePath?(from: string, fileAccess: ToolRunGrant['fileAccess'], runId: string): Promise<string>
  openHtmlPreview?(filename: string, fileAccess: ToolRunGrant['fileAccess'], runId: string, operationId: string): Promise<{ documentId: string; writable: boolean }>
  refreshHtmlFile?(snapshot: DocumentSnapshot, assertActive: () => void): Promise<DocumentSnapshot>
  readRunOfficeFile?(from: string, fileAccess: ToolRunGrant['fileAccess'], runId: string): Promise<Uint8Array>
  readRunTextFile?(from: string, fileAccess: ToolRunGrant['fileAccess'], runId: string): Promise<string>
  prepareInput?(documentId: string): Promise<void>
  workflowSources?: {
    source(from: string, fileAccess: ToolRunGrant['fileAccess'], sourceHtml?: string, sharedCss?: string): Promise<WorkflowSource>
    presentationScript(from: string, fileAccess: ToolRunGrant['fileAccess']): Promise<{ markdown: string; directory: string }>
    inlinePage(assetBase: string, content: string, fileAccess: ToolRunGrant['fileAccess']): Promise<WorkflowSource>
  }
}

/** Pure host service. It never consults focus/selection and returns success only after durable Session ACK. */
export class DocumentToolGateway implements ToolGateway {
  private readonly images = new Map<string, { runId: string; documentId: string; epoch: string; asset: ImageAssetResource; source?: AssetSource }>()
  private readonly imageApplications = new Map<string, ImageApplicationCapture>()
  private readonly runs = new Map<string, Run>()
  private readonly startingRuns = new Map<string, { parent?: string; documents: ReadonlySet<string> }>()
  private readonly revokedRuns = new Set<string>()
  private readonly operationLeases = new Map<string, { runId: string; leases: ReadonlyMap<string, string>; generations: ReadonlyMap<string, number>; historyGroup?: string }>()
  private readonly writeTaskBarriers = new Map<string, number>()
  private readonly writeTaskGenerations = new Map<string, number>()
  private hostServicesConfigured = false
  private readonly handles = new Map<string, Handle>()
  private readonly cursors = new Map<string, Cursor>()
  private readonly pending = new Map<string, { digest: string; result: Promise<ToolResult> }>()
  private readonly callDigests = new Map<string, { runId: string; digest: string; retain: boolean }>()
  private readonly catalogListeners = new Set<(runId: string) => void>()
  /** One live call keeps its observed identities through effects, approval preflight and commit. */
  private readonly mutationCaptures = new WeakMap<object, { runId: string; digest: string; handles: Promise<Handle[]> }>()

  private readonly hostTools: HostToolCoordinator

  async currentDocumentFacts(runId: string, observeGlx?: (snapshot: DocumentSnapshot, writable: boolean) => void) {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    return Promise.all(run.grant.documents.map(async document => {
      const snapshot = await this.registry.get(document.documentId).drain()
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      this.authorizeDocument(run, snapshot)
      const writable = this.canWrite(run, snapshot, { kind: 'document' })
      if (snapshot.model.resources.glx) observeGlx?.(snapshot, writable)
      return { ...documentSnapshotFacts(snapshot), target: this.capture(runId, snapshot, { kind: 'document' }, writable) }
    }))
  }

  constructor(private readonly registry: DocumentRegistry, private readonly drivers: readonly DocumentDriver[], private readonly createId: () => string, private readonly options: DocumentToolGatewayOptions = {}) {
    this.hostServicesConfigured = options.services !== undefined
    this.hostTools = new HostToolCoordinator(options.services ?? {}, registry, {
      currentComputeProject: async runId => {
        const session = this.glxDocument(runId, this.selectedProjectForRead(runId, 'compute.run'))
        if (!session) throw new ToolError('target-required', '请先打开 GLX 工程')
        const current = await session.drain()
        return this.issueTarget(runId, current.documentId, { kind: 'document' }, { observed: current })
      },
      resolveComputeProject: async (runId, project) => {
        const { snapshot, target } = await this.resolveEditSnapshot(runId, project)
        return { target, model: snapshot.model }
      },
      resolveImage: async (runId, id) => {
        const run = this.run(runId), handle = this.handle(runId, id)
        const snapshot = await this.registry.get(handle.documentId).drain()
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        this.authorizeDocument(run, snapshot)
        if (handle.epoch !== snapshot.epoch) throw new ToolError('stale-epoch', '图片目标会话已失效')
        if (!handle.writable) throw new ToolError('not-authorized', '图片目标不在本次任务的可写范围')
        const target = handle.target
        try { readTarget(snapshot.model, target) }
        catch { throw new ToolError('target-conflict', '图片目标身份已不存在或改变') }
        if (!this.canWrite(run, snapshot, target)) throw new ToolError('not-authorized', '图片目标不在本次任务的可写范围')
        return { snapshot, target }
      },
      active: (runId, documentId, epoch) => { const run = this.run(runId); if (run.stopped) throw new ToolError('run-stopped', '任务已停止'); this.assertNativeDocumentAuthority(run.grant); const current = this.registry.get(documentId).readIdentity(); this.authorizeDocument(run, current); if (current.epoch !== epoch) throw new ToolError('stale-epoch', '文档会话已改变') },
      ownsDocument: (runId, documentId) => this.run(runId).grant.documents.some(document => document.documentId === documentId),
      documentIds: runId => this.run(runId).grant.documents.map(document => document.documentId),
      taskTargetContext: (runId, target, resumeContext) => this.taskTargetContext(runId, target, resumeContext),
      prepareNativeDocument: (runId, target, hostTaskTargets) => this.prepareNativeDocument(runId, target, hostTaskTargets),
      prepareTaskTargetInputs: (runId, target, resumeContext, sources) => this.prepareTaskTargetInputs(runId, target, resumeContext, sources),
      ownsReceiptDocument: (runId, documentId) => {
        const run = this.run(runId)
        return run.grant.documents.some(document => document.documentId === documentId) || run.detachedDocuments?.has(documentId) === true
      },
      provideImage: (runId, documentId, source) => this.provideImage(runId, documentId, source),
      readImage: (runId, documentId, resource) => this.readImageResource(runId, documentId, resource),
      readRunImage: async (runId, resource) => {
        const documentId = this.images.get(resource)?.documentId ?? this.handles.get(resource)?.documentId
        // The existing reader checks the current run, document grant, epoch and whole-image target.
        return documentId ? this.readImageResource(runId, documentId, resource) : null
      },
    })
  }

  /** Compiled workflows share the run's existing material and workspace grants. */
  readonly workflowSourceReaders = {
    presentationScript: async (runId: string, from: string) => {
      const run = this.run(runId), read = this.options.workflowSources?.presentationScript
      if (!read) throw new ToolError('service-unavailable', '当前宿主无法读取呈现脚本。')
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      const result = await read(from, run.grant.fileAccess)
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      return result
    },
    inlinePage: async (runId: string, assetBase: string, content: string) => {
      const run = this.run(runId), port = this.options.workflowSources
      if (!port?.inlinePage) throw new ToolError('service-unavailable', '当前宿主无法读取内联页面的素材目录。')
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      const result = await port.inlinePage(assetBase, content, run.grant.fileAccess)
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      return result
    },
    inlineProgramFiles: async (runId: string, html: string) => {
      const run = this.run(runId)
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      const files = await run.inlineProgramFiles?.(html)
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      return files
    },
    workbookAttachment: async (runId: string, id: string) => {
      const run = this.run(runId)
      if (run.stopped || !run.grant.materialIds?.includes(id) || !run.readWorkbookAttachment)
        throw new ToolError('not-authorized', '请选择本次委托已提供的 Excel 附件。')
      const { snapshot, bytes } = await run.readWorkbookAttachment(id)
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      if (!/\.xlsx$/i.test(snapshot.name)) throw new Error('请选择 XLSX 工作簿原件。')
      return { name: snapshot.name, bytes }
    },
  }

  workflowSource(runId: string, from: string) {
    return this.readWorkflowSource(runId, from)
  }

  async verifyContentDiagnostics(runId: string, documentId: string) {
    const run = this.run(runId), session = this.glxDocument(runId, documentId)
    if (!session || run.grant.delegatedDocument) throw new ToolError('not-authorized', '无法核对原工程的完整来源')
    const snapshot = await session.drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.authorizeDocument(run, snapshot)
    const issues = currentGlxSourceIssues(snapshot.model)
    return { documentId, epoch: snapshot.epoch, revision: snapshot.revision, issues }
  }

  private async readWorkflowSource(runId: string, from: string, sourceHtml?: string, sharedCss?: string): Promise<WorkflowSource> {
    const run = this.run(runId), port = this.options.workflowSources
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (!port) throw new ToolError('service-unavailable', '内容源服务不可用')
    const group = await this.hostTools.readArtifactGroup(runId, from)
    const input = group ?? await port.source(from, run.grant.fileAccess, sourceHtml, sharedCss)
    if (group && sharedCss && group.text !== undefined && /\.html?$/i.test(group.filename))
      input.text = applyPageDraftStyle(group.text, sharedCss)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    return input
  }

  get hasHostServices() { return this.hostServicesConfigured }

  /** Main finishes service wiring once, before any task has started. */
  configureHostServices(services: HostToolServices): void {
    if (this.hostServicesConfigured || this.runs.size || this.startingRuns.size) throw new Error('宿主服务只能在首个任务前配置一次')
    this.hostTools.configure(services)
    this.hostServicesConfigured = true
  }

  /** Cancel only this admitted task operation; the parent run and unrelated jobs remain active. */
  cancelTaskOperation(runId: string, callId: string): Promise<void> {
    return this.hostTools.cancelTaskOperation(runId, this.operationIdentity(runId, callId))
  }
  sealWorkflowSources(runId: string, callId: string, sources: readonly import('../../shared/workbench/toolPorts').PreparedTaskSource[]): Promise<ToolResult> {
    return this.hostTools.sealWorkflowSources(runId, this.operationIdentity(runId, callId), sources)
  }

  prepareFrozenReviewSources(runId: string, sources: readonly string[], signal: AbortSignal) {
    return this.hostTools.prepareFrozenReviewSources(runId, sources, signal)
  }

  runFrozenReview(runId: string, callId: string, request: { goal: string; sources: string[] },
    grant: import('../../shared/workbench/toolPorts').FrozenReviewGrant): Promise<ToolResult> {
    return this.hostTools.runFrozenReview(runId, this.operationIdentity(runId, callId), request, grant)
  }

  isFrozenReviewRun(runId: string): boolean { return !!this.run(runId).grant.frozenReview }
  nativeTaskTargetReceipt(runId: string, jobId: string, expected: { runId: string; childRunId: string }) {
    return this.hostTools.nativeTaskTargetReceipt(runId, jobId, expected)
  }

  /** Resolve stable Job targets directly from the formal Session, without
   * expanding the optional author-file projection or materializing a candidate. */
  async readCreationTargets(runId: string, contexts: ReadonlyMap<string, unknown>) {
    const run = this.run(runId), snapshots = new Map<string, GlxWorkflowSnapshot>()
    const prepared = []
    for (const [path, raw] of contexts) {
      const original = glxPageContext.parse(raw)
      const session = this.glxDocument(runId, original.documentId)
      if (!session?.glx) throw new ToolError('invalid-target', '原生产工程不可用')
      const snapshot = snapshots.get(original.documentId) ?? await session.drain() as GlxWorkflowSnapshot
      snapshots.set(original.documentId, snapshot)
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      this.authorizeDocument(run, snapshot)
      this.assertNativeDocumentAuthority(run.grant)
      const { scope, context } = glxWorkflowPage(snapshot, path, original)
      if (!run.authorizedTargets.get(snapshot.documentId)?.some(allowed => containsTarget(allowed, scope, snapshot.model)))
        throw new ToolError('not-authorized', '原生产页面已离开当前任务范围')
      prepared.push({ context, sources: [], glx: { snapshot, driver: session.glx } })
    }
    return prepared
  }

  async holdCreationReview(runId: string, key: string, contexts: ReadonlyMap<string, unknown>) {
    const run = this.run(runId)
    const ranges = [...contexts].map(([path, raw]) => {
      const value = glxPageContext.parse(raw)
      return { path, documentId: value.documentId, epoch: value.epoch, surfaceId: value.target.container.pageId }
    })
    ;(run.creationReviews ??= new Map()).set(key, ranges)
    for (const range of ranges) this.projectHumanEditingAuthority(range.documentId)
    try {
      const prepared = await this.readCreationTargets(runId, contexts)
      if (run.stopped || run.creationReviews.get(key) !== ranges
        || ranges.some(range => run.epochs.get(range.documentId) !== range.epoch))
        throw new ToolError('run-stopped', '检查准备期间原任务范围已结束')
      run.creationReviews.set(key, ranges.map((range, index) => ({ ...range, snapshot: prepared[index]!.glx.snapshot })))
      return prepared
    } catch (error) { run.creationReviews.delete(key); throw error }
  }

  creationReviewSnapshots(runId: string, key: string) {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    return new Map((run.creationReviews?.get(key) ?? []).flatMap(scope => scope.snapshot ? [[scope.path, scope.snapshot] as const] : []))
  }

  releaseCreationReview(runId: string, key?: string): void {
    const run = this.runs.get(runId)
    if (key === undefined) run?.creationReviews?.clear()
    else run?.creationReviews?.delete(key)
  }

  /** Image consumption checks the same frozen authority, never today's editor revision. */
  frozenReviewObservationAuthorized(runId: string, observation: import('../../shared/workbench/toolPorts').ObservationResult): boolean {
    const run = this.run(runId), grant = run.grant.frozenReview, binding = observation.frozenCandidate
    const scope = grant?.scopes.find(scope => scope.path === binding?.scope && scope.version === binding.scopeVersion)
    return !run.stopped && !!grant && binding?.candidateId === grant.candidateId && !!scope
      && observation.source === 'isolated-published' && observationSnapshotMatches(scope.snapshot, observation.identity, observationProjectId(scope.snapshot))
  }

  supportsLocalHtmlPreview(): boolean {
    return !!this.options.resolveFilePath && !!this.options.openHtmlPreview && !!this.hostTools.supportContext().htmlActions
  }

  supportsPlanAuthors() { return this.hostTools.supportContext().nativeDelegation }
  ordinaryTools(options?: { external?: boolean; runId?: string }) {
    const support = this.hostTools.supportContext()
    const roles = options?.runId && options.external ? this.runImageRoles(options.runId) : undefined
    return connectedOrdinaryTools(!options?.external ? {} : options.runId ? {
      web: support.web, images: roles?.generate.status === 'configured', editImages: roles?.edit.status === 'configured',
    } : support).filter(({ name }) => {
      switch (name) {
        case 'ask_user': return false
        case 'file.save': return support.deliveries || support.artifacts
        case 'document.export': return support.deliveries
        case 'compute.run': return support.compute
        case 'local.run': return support.localTools && support.delegation
        case 'view.check': return support.viewActions || support.htmlActions
        case 'view.observe': return support.observations || support.htmlActions
        default: return true
      }
    })
  }
  async describe(names?: readonly string[]) {
    const { describeTools, toolRegistration } = await import('./ToolCatalog.js')
    const support = { ...this.hostTools.supportContext() }
    return describeTools(names).filter(tool => toolRegistration(tool.name)?.supports(support))
  }

  setInitialToolProfile(runId: string, profile: InitialToolProfile, selection?: TaskCapabilitySelection): void {
    const run = this.run(runId)
    const taskCapabilities = selection ? taskCapabilitySelectionSchema.parse(selection) : undefined
    if (run.initialToolProfile === profile && JSON.stringify(run.taskCapabilities) === JSON.stringify(taskCapabilities)) return
    run.initialToolProfile = profile
    run.taskCapabilities = taskCapabilities
    this.catalogChanged(runId)
  }

  /** Read only explicitly selected files through the same owner as skills.read. */
  async prepareTaskSkills(runId: string, signal?: AbortSignal): Promise<Array<{ skill: string; path?: string; result: ToolResult }>> {
    const run = this.run(runId), context: Array<{ skill: string; path?: string; result: ToolResult }> = []
    if (run.grant.frozenReview) return context
    for (const selector of new Set(run.taskCapabilities?.skills ?? [])) {
      const { skill, path } = selectedTaskSkill(selector)
      signal?.throwIfAborted()
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止；未装配 Skill 正文')
      let result: ToolResult
      try {
        // The existing per-file page limit bounds unusually large user Skills.
        // Keep the owner's version/cursor and explicit truncation, never follow links.
        result = await this.readSkill(runId, { skill, path, offset: 0, limit: 64_000 }, signal)
      } catch (error) {
        signal?.throwIfAborted()
        if (run.stopped) throw error
        result = { kind: 'error', code: typeof (error as { code?: unknown })?.code === 'string'
          ? (error as { code: string }).code : 'skill-read-failed',
          message: error instanceof Error ? error.message : '指定 Skill 正文未能读取' }
      }
      context.push({ skill, ...(path !== 'SKILL.md' ? { path } : {}), result })
    }
    return context
  }

  private async readSkill(runId: string, input: unknown, signal?: AbortSignal): Promise<ToolResult> {
    const run = this.run(runId)
    signal?.throwIfAborted()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止；未读取 Skill')
    const result = await this.hostTools.readSkill(runId, input)
    signal?.throwIfAborted()
    const parsed = skillReadInputSchema.safeParse(input)
    if (result.kind === 'read' && parsed.success && parsed.data.path === 'SKILL.md') {
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止；未继续披露 Skill 能力')
      run.loadedSkills ??= new Set()
      run.loadedSkills.add(parsed.data.skill)
      if (skillCapabilityProfile(parsed.data.skill) === 'office') run.loadedFamilies.add('office')
      this.catalogChanged(runId)
    }
    return result
  }

  /** Derived disclosure follows the existing per-run catalog state, never the permission grant. */
  runCapabilitySelection(runId: string): TaskCapabilitySelection {
    return this.capabilitySelection(this.run(runId))
  }
  private capabilitySelection(run: Run): TaskCapabilitySelection {
    const initialProfile = run.taskCapabilities?.capabilityProfile
      ?? (run.initialToolProfile === 'glx-page' ? 'glx'
        : run.initialToolProfile === 'glx' || run.initialToolProfile === 'office' ? run.initialToolProfile
        : run.toolScopes.some(scope => scope.glxV2) ? 'glx' : 'general')
    const profiles = new Set([initialProfile, ...run.extensionProfiles ?? []])
    if (run.loadedFamilies.has('office')) profiles.add('office')
    if (run.loadedFamilies.has('layout') || run.loadedNames.has('project.edit')) profiles.add('glx')
    const skills = new Set([...run.taskCapabilities?.skills ?? [], ...run.loadedSkills ?? []])
    for (const profile of profiles) for (const name of profileSkillNames(profile))
      for (const identity of [name, `user/${name}`, `workspace/${name}`]) skills.add(identity)
    const capabilityProfile = profiles.has('glx') ? 'glx' : profiles.has('office') ? 'office' : 'general'
    return { capabilityProfile, skills: [...skills] }
  }

  /** Explicit professional sessions only. Ordinary connections never consult this projection. */
  async describeRun(runId: string): Promise<readonly ToolDefinition[]> {
    const run = this.run(runId)
    // Per-round recomputation drains every granted document; cached advertised stays valid until
    // the frozen grant shape changes (attachRunDocument / loadToolFamilies invalidate it below).
    for (;;) {
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      if (run.advertised) return structuredClone(run.advertised.definitions)
      const revision = run.catalogRevision ?? 0
      const candidate = { ...run, loadedFamilies: new Set(run.loadedFamilies), loadedNames: new Set(run.loadedNames) }
      const advertised = await this.buildRunCatalog(runId, candidate)
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      if (revision !== (run.catalogRevision ?? 0)) continue
      run.extensionProfiles = candidate.extensionProfiles
      run.toolScopes = candidate.toolScopes
      run.advertised = advertised
      return structuredClone(advertised.definitions)
    }
  }

  /** Prepare disclosure off the live run, so cancellation cannot publish half a catalog. */
  private async buildRunCatalog(runId: string, run: Run): Promise<NonNullable<Run['advertised']>> {
    if (run.grant.frozenReview) {
      const definitions = this.ordinaryTools().filter(tool => tool.name.startsWith('view.')).map(tool => ({
        name: tool.name, description: tool.description, schema: tool.inputSchema,
        manual: { label: tool.name, group: 'read' as const, targetKinds: [] },
      }))
      const names = definitions.map(tool => tool.name)
      return { definitions, names: new Set(names), allowed: new Set(names), discoverable: names, availableFamilies: [] }
    }
    const { describeTools, describeInput, describeToolFamily, familyOfTool, selectRunToolNames, toolCatalog, toolFamilies, visibleRunToolNames,
      toolCapabilityProfile, familyCapabilityProfile } = await import('./ToolCatalog.js')
    run.extensionProfiles = new Set([...[...run.loadedFamilies].map(familyCapabilityProfile), ...[...run.loadedNames].map(toolCapabilityProfile)])
    const scopes: RunToolScope[] = []
    for (const doc of run.grant.documents) {
      const snapshot = await this.registry.get(doc.documentId).drain()
      this.authorizeDocument(run, snapshot)
      const scope = this.runScope(snapshot.model, run.authorizedTargets.get(doc.documentId) ?? [])
      scopes.push(scope)
    }
    const standaloneImage = this.canCreateWorkspaceImage(run.grant)
    const support = {
      ...this.hostTools.supportContext(),
      imageRoles: this.hostTools.describeImages(runId),
      htmlElement: run.grant.contentOutput?.htmlElement === true,
      workbenchServices: !!run.grant.fileAccess,
      fileAccess: run.grant.fileAccess?.permission === 'read-only' ? 'read' as const : 'write' as const,
    }
    // Readiness and the current document shape select the initial disclosure only.
    // Explicit discovery and execution use the registered, connected catalog; the
    // target/service owners still enforce the frozen grants at actual dispatch.
    const allowed = toolCatalog.filter(tool => tool.supports(tool.name === 'project.edit' ? { ...support, scopes } : support)).map(tool => tool.name)
    if (scopes.some(s => s.glxV2) && this.options.glx) {
      if (!allowed.includes('office.inspect')) allowed.push('office.inspect')
      if (allowed.includes('project.edit') && scopes.some(s => s.glxV2 && s.wholeDocumentWritable)) {
        for (const name of ['office.edit', 'office.deepEdit'] as const) if (!allowed.includes(name)) allowed.push(name)
      }
    }
    const messageOnly = run.grant.actor === 'agent' && !!run.grant.delegatedBy && this.hostTools.canMessageDelegate() && !allowed.includes('delegate.agent')
    if (messageOnly) allowed.push('delegate.agent')
    run.toolScopes = scopes
    const profile = run.initialToolProfile ?? (scopes.some(scope => scope.glxV2) ? 'glx' : 'general')
    const discoverable = selectRunToolNames(scopes, { standaloneImage }, support)
    const initial = new Set(visibleRunToolNames(discoverable, new Set(), profile))
    const names = visibleRunToolNames(allowed, run.loadedFamilies, profile, run.loadedNames)
      .filter(name => initial.has(name) || run.loadedNames.has(name)
        || !!familyOfTool(name) && run.loadedFamilies.has(familyOfTool(name)!))
    if (messageOnly && !names.includes('delegate.agent')) names.push('delegate.agent')
    const definitions = describeTools(names)
    if (messageOnly) {
      const agent = definitions.find(tool => tool.name === 'delegate.agent')!
      agent.schema = describeInput(nativeAgentMessage)
      agent.description = '仅向当前协作会话的父任务或同伴发消息，传 job 和 text。'
    }
    return {
      definitions, messageOnly, names: new Set(names), allowed: new Set(allowed),
      discoverable,
      availableFamilies: toolFamilies.map(family => ({ family, description: describeToolFamily(family, allowed, scopes) + this.toolFamilyConfiguration(runId, family),
        count: allowed.filter(name => familyOfTool(name) === family).length })).filter(item => item.count > 0),
    }
  }

  private runScope(model: DocumentModel, writable: readonly ToolTarget[]): RunToolScope {
    const glxV2 = model.kind === 'text' && !!model.resources.glx
    return { kind: model.kind, glxV2, writableTargetKinds: glxV2 ? writable.map(value => value.kind) : writableKinds(model, writable),
      wholeDocumentWritable: writable.some(target => target.kind === 'document') }
  }

  private canCreateWorkspaceImage(grant: ToolRunGrant) {
    return grant.actor === 'agent' && !!grant.fileAccess?.workspaceRoot && grant.fileAccess.permission !== 'read-only'
  }

  /** Ordinary file.write creates workspace candidates before any family catalog is built. */
  runImageRoles(runId: string) {
    const run = this.run(runId)
    if (run.stopped || !this.canCreateWorkspaceImage(run.grant)) return
    return this.hostTools.describeImages(runId)
  }

  isPlanGeneration(runId: string, call: ModelToolCall) {
    const run = this.run(runId)
    return !run.stopped && run.grant.actor === 'agent' && run.grant.fileAccess?.permission !== 'read-only'
      && this.hostTools.isPlanGeneration(runId, call.name, call.input)
  }

  private toolFamilyConfiguration(runId: string, family: ToolFamily): string {
    const search = family === 'external' ? this.hostTools.describeSearch(runId) : undefined
    if (search) return ` 联网搜索配置：${search.detail}；这说明冻结配置，不是本次真实执行成功。`
    const images = family === 'media' ? this.hostTools.describeImages(runId) : undefined
    if (!images) return ''
    const roles = (['generate', 'edit'] as const).map(operation => {
      const role = images[operation]
      return `${operation === 'generate' ? '生成' : '编辑'}：${role.status === 'configured' ? '已配置' : `不可用（${role.reason}）`}`
    }).join('；')
    return ` 本任务启动时冻结的图片角色：${roles}。已配置不代表供应商真实执行成功；file.read source=jobs 可查作业。`
  }

  /** Mixed families must not leak undisclosed domain tools into the initial system context. */
  async initialToolFamilies(runId: string): Promise<readonly { family: ToolFamily; description: string; count: number }[]> {
    const { describeToolFamily, toolCapabilityProfile, familyOfTool, toolFamilies } = await import('./ToolCatalog.js')
    const run = this.run(runId)
    if (!run.advertised) await this.describeRun(runId)
    const names = run.initialToolProfile === 'glx-page'
      ? [...run.advertised!.allowed].filter(name => toolCapabilityProfile(name) !== 'office')
      : [...run.advertised!.names]
    return toolFamilies.flatMap(family => {
      const count = names.filter(name => familyOfTool(name) === family).length
      return count ? [{ family, description: describeToolFamily(family, names, run.toolScopes) + this.toolFamilyConfiguration(runId, family), count }] : []
    })
  }

  /** Names suitable for the current targets, including deferred tools. No schema load or new grant. */
  async discoverRunToolNames(runId: string): Promise<string[]> {
    const run = this.run(runId)
    if (!run.advertised) await this.describeRun(runId)
    return [...run.advertised!.discoverable]
  }

  async availableToolFamilies(runId: string): Promise<readonly { family: ToolFamily; description: string; count: number }[]> {
    const run = this.run(runId)
    if (!run.advertised) await this.describeRun(runId)
    return structuredClone(run.advertised!.availableFamilies)
  }

  /** Exact capability discovery shares the authorization owner with execute, never a second load gate. */
  async resolveRunTool(runId: string, name: string): Promise<ToolDefinition | null> {
    const run = this.run(runId)
    if (!run.advertised) await this.describeRun(runId)
    if (!run.advertised!.allowed.has(name)) return null
    if (!run.advertised!.names.has(name)) await this.loadToolFamilies(runId, [], [name])
    return structuredClone(run.advertised!.definitions.find(tool => tool.name === name) ?? null)
  }

  async loadToolFamilies(runId: string, families: readonly ToolFamily[], names: readonly string[] = [], signal?: AbortSignal): Promise<readonly { family: ToolFamily; description: string; count: number }[]> {
    const run = this.run(runId)
    const assertActive = () => {
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      signal?.throwIfAborted()
    }
    for (;;) {
      assertActive()
      const available = await this.availableToolFamilies(runId)
      assertActive()
      const revision = run.catalogRevision ?? 0
      const candidate = { ...run, loadedFamilies: new Set(run.loadedFamilies), loadedNames: new Set(run.loadedNames) }
      // Retain explicit family requests before a document is created. Connected
      // services and the canonical permission owner still decide availability.
      for (const family of families) candidate.loadedFamilies.add(family)
      for (const name of names) if (run.advertised!.allowed.has(name)) candidate.loadedNames.add(name)
      if (candidate.loadedFamilies.size === run.loadedFamilies.size && candidate.loadedNames.size === run.loadedNames.size) return available
      const advertised = await this.buildRunCatalog(runId, candidate)
      assertActive()
      // A concurrent discovery or grant change is merged from its committed
      // catalog; never overwrite it with an earlier projection.
      if (revision !== (run.catalogRevision ?? 0)) continue
      run.loadedFamilies = candidate.loadedFamilies
      run.loadedNames = candidate.loadedNames
      run.extensionProfiles = candidate.extensionProfiles
      run.toolScopes = candidate.toolScopes
      this.catalogChanged(runId, advertised)
      return available
    }
  }

  subscribeCatalogChanges(listener: (runId: string) => void): () => void {
    this.catalogListeners.add(listener)
    return () => { this.catalogListeners.delete(listener) }
  }
  private catalogChanged(runId: string, advertised?: Run['advertised']): void {
    const run = this.run(runId)
    run.advertised = advertised
    run.catalogRevision = (run.catalogRevision ?? 0) + 1
    for (const listener of this.catalogListeners) try { listener(runId) } catch { /* A disconnected client cannot change authority. */ }
  }

  /** Host-only lifecycle gate. Existing tasks are stopped by the caller before file work. */
  async withWriteTaskBarrier<T>(documentIds: readonly string[], work: () => T | Promise<T>): Promise<T> {
    const ids = [...new Set(documentIds)]
    for (const id of ids) {
      this.writeTaskBarriers.set(id, (this.writeTaskBarriers.get(id) ?? 0) + 1)
      this.writeTaskGenerations.set(id, (this.writeTaskGenerations.get(id) ?? 0) + 1)
    }
    try { return await work() }
    finally {
      for (const id of ids) {
        const count = this.writeTaskBarriers.get(id)! - 1
        if (count) this.writeTaskBarriers.set(id, count)
        else this.writeTaskBarriers.delete(id)
      }
    }
  }

  private assertWriteTasksAllowed(grant: ToolRunGrant, generations?: Map<string, number>): void {
    for (const doc of grant.documents) {
      if (doc.writable.length && (this.writeTaskBarriers.has(doc.documentId) || generations && generations.get(doc.documentId) !== (this.writeTaskGenerations.get(doc.documentId) ?? 0))) {
        throw new ToolError('document-write-tasks-blocked', '文档正在关闭或处理文件变更，请完成后重新发起编辑任务')
      }
    }
  }

  async inlinePageEdits(runId: string, source: string, edits: LocatedEdit[]) {
    const inline = this.runs.get(runId)?.inlinePageEdit
    if (inline) for (const edit of edits) edit.text = await inline(source, edit)
  }
  async beginRun(input: ToolRunGrant, inlineProgramFiles?: Run['inlineProgramFiles'], readWorkbookAttachment?: Run['readWorkbookAttachment'],
    inlinePageEdit?: Run['inlinePageEdit']): Promise<void> {
    if (!input.runId || this.runs.has(input.runId) || this.startingRuns.has(input.runId)) throw new Error('任务编号已存在或无效')
    if (this.revokedRuns.has(input.runId)) throw new ToolError('run-stopped', '任务已停止，未发布新写权限')
    if (input.documents.some(doc => this.registry.isClosing(doc.documentId)))
      throw new ToolError('document-closing', '文档正在释放，请重新打开后继续')
    this.startingRuns.set(input.runId, { parent: input.delegatedBy?.runId, documents: new Set(input.documents.map(doc => doc.documentId)) })
    let preparedRun: Run | undefined, hostAttempted = false
    try {
      const grant = structuredClone(input)
      if (grant.frozenReview && (!grant.delegatedBy || grant.documents.length || grant.delegatedDocument
        || grant.fileAccess?.permission !== 'read-only' || !grant.frozenReview.candidateId || !grant.frozenReview.sourceJob
        || !grant.frozenReview.scopes.length || new Set(grant.frozenReview.scopes.map(scope => scope.path)).size !== grant.frozenReview.scopes.length))
        throw new ToolError('invalid-frozen-review', '冻结检查只接受独立只读子任务和明确候选范围，不授予正式文档写权')
      this.assertNativeDocumentAuthority(grant, true)
      if (!grant.delegatedDocument) this.assertGenerationOwnership(grant)
      this.assertWriteTasksAllowed(grant)
      const generations = new Map(grant.documents.map(doc => [doc.documentId, this.writeTaskGenerations.get(doc.documentId) ?? 0]))
      const epochs = new Map<string, string>()
      const sources = new Map<string, RunSource>()
      const toolScopes: RunToolScope[] = []
      const courses: string[] = [], writableCourses: string[] = []
      for (const doc of grant.documents) {
        if (epochs.has(doc.documentId)) throw new Error('授权文档不能重复')
        const snapshot = await this.registry.get(doc.documentId).drain()
        if (snapshot.model.resources.glx) {
          courses.push(doc.documentId)
          if (doc.writable.some(target => target.kind === 'document')) writableCourses.push(doc.documentId)
        }
        for (const target of doc.writable) {
          readTarget(snapshot.model, target)
        }
        epochs.set(doc.documentId, snapshot.epoch)
        toolScopes.push(this.runScope(snapshot.model, doc.writable))
        if (isSourceDocumentModel(snapshot.model)) sources.set(doc.documentId, { text: snapshot.model.source })
      }
      if (this.runs.has(grant.runId)) throw new Error('任务编号已存在')
      hostAttempted = true
      await this.hostTools.beginRun(grant)
      const run: Run = { grant, inlineProgramFiles, toolScopes, authorizedTargets: new Map(grant.documents.map(doc => [doc.documentId, structuredClone(doc.writable)])), loadedFamilies: new Set(), loadedNames: new Set(), epochs, sources,
        readWorkbookAttachment, inlinePageEdit, currentDocumentId: grant.documents.length === 1 ? grant.documents[0]!.documentId : undefined,
        currentCourseDocumentId: courses.length === 1 ? courses[0] : writableCourses.length === 1 ? writableCourses[0] : undefined,
        documentLeases: new Map(grant.documents.map(doc => [doc.documentId, grant.runId])),
        stopped: false, history: new Map(), watches: new Map() }
      preparedRun = run
      if (grant.contentOutput) {
        const binding = grant.contentOutput
        const snapshot = await this.registry.get(binding.documentId).drain()
        this.authorizeDocument(run, snapshot)
        if (!this.canWrite(run, snapshot, binding.target)) throw new ToolError('not-authorized', '默认文字目标不属于本次已授权范围')
        readTarget(snapshot.model, binding.target)
        run.contentTarget = this.capturePrepared(run, snapshot, binding.target, true)
      } else if (grant.delegatedDocument) {
        // A delegated page grant is independent of the model's visible catalog.
        const { toolCatalog } = await import('./ToolCatalog.js')
        run.documentEdits = new Set(toolCatalog.filter(tool => tool.effect === 'document-edit').map(tool => tool.name))
        const snapshot = this.registry.get(grant.delegatedDocument.documentId).read()
        run.contentTarget = this.capturePrepared(run, snapshot, grant.delegatedDocument.target, true)
      }
      this.assertWriteTasksAllowed(grant, generations)
      if (this.revokedRuns.has(grant.runId)) throw new ToolError('run-stopped', '任务准备期间已停止')
      this.assertNativeDocumentAuthority(grant, true)
      if (!grant.delegatedDocument) this.assertGenerationOwnership(grant)
      this.runs.set(grant.runId, run)
      for (const doc of grant.documents) {
        this.watchDocument(grant.runId, doc.documentId)
        this.projectHumanEditingAuthority(doc.documentId)
      }
    } catch (error) {
      if (preparedRun) {
        for (const unwatch of preparedRun.watches.values()) unwatch()
        preparedRun.watches.clear()
        if (this.runs.get(input.runId) === preparedRun) this.runs.delete(input.runId)
      }
      for (const [id, handle] of this.handles) if (handle.runId === input.runId) this.handles.delete(id)
      try { if (hostAttempted) await this.hostTools.stop(input.runId) }
      catch (cleanup) { throw new AggregateError([error, cleanup], '任务初始化失败，宿主清理也未完成', { cause: error }) }
      finally {
        // A view may already have seen a published grant before setup failed.
        // Reproject the remaining live owners after removing this failed run.
        const live = new Set(this.registry.listIdentities().map(doc => doc.documentId))
        for (const doc of preparedRun?.grant.documents ?? []) if (live.has(doc.documentId))
          this.registry.get(doc.documentId).notifyAccessState()
      }
      throw error
    } finally { this.startingRuns.delete(input.runId) }
  }

  /** Main-only: a file tool has opened a supported document during this live run. */
  async attachRunDocument(runId: string, documentId: string, writable: boolean, currentCourse?: 'select' | 'initialize'): Promise<boolean> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (this.registry.isClosing(documentId) && !run.epochs.has(documentId))
      throw new ToolError('document-closing', '文档正在释放，请重新打开后继续')
    const generation = this.writeTaskGenerations.get(documentId) ?? 0
    const snapshot = await this.registry.get(documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (this.registry.isClosing(documentId) && !run.epochs.has(documentId))
      throw new ToolError('document-closing', '文档正在释放，请重新打开后继续')
    const targets = writable ? [{ kind: 'document' as const }] : []
    this.assertWriteTasksAllowed({ ...run.grant, documents: [{ documentId, writable: targets }] }, new Map([[documentId, generation]]))
    const selectDocument = () => {
      if (currentCourse === 'select' || currentCourse === 'initialize' && !run.currentDocumentId) run.currentDocumentId = documentId
      if (currentCourse === 'select' && isHtmlDocument(snapshot))
        run.currentHtmlDocumentId = documentId
    }
    if (run.epochs.has(documentId)) {
      this.authorizeDocument(run, snapshot)
      selectDocument()
      if (snapshot.model.resources.glx && (currentCourse === 'select' || currentCourse === 'initialize' && !run.currentCourseDocumentId))
        run.currentCourseDocumentId = documentId
      return !!run.grant.documents.find(item => item.documentId === documentId)?.writable.some(item => item.kind === 'document')
    }
    this.assertGenerationOwnership({ ...run.grant, documents: [{ documentId, writable: targets }] })
    run.grant = { ...run.grant, documents: [...run.grant.documents, { documentId, writable: targets }],
      ...(writable && snapshot.binding.kind === 'file' && run.grant.fileAccess ? { fileAccess: {
        ...run.grant.fileAccess, boundPaths: { ...run.grant.fileAccess.boundPaths, [documentId]: snapshot.binding.path },
      } } : {}) }
    run.epochs.set(documentId, snapshot.epoch)
    run.authorizedTargets.set(documentId, structuredClone(targets))
    run.historySuspended?.delete(documentId)
    selectDocument()
    run.documentLeases.set(documentId, run.detachedDocuments?.has(documentId) ? `${runId}:document:${this.createId()}` : runId)
    if (snapshot.model.resources.glx && (currentCourse === 'select' || currentCourse === 'initialize' && !run.currentCourseDocumentId))
      run.currentCourseDocumentId = documentId
    run.toolScopes.push(this.runScope(snapshot.model, targets))
    if (isSourceDocumentModel(snapshot.model)) run.sources.set(documentId, { text: snapshot.model.source })
    this.watchDocument(runId, documentId)
    this.projectHumanEditingAuthority(documentId)
    run.advertised = undefined
    return writable
  }

  /** A successful file/open producer supplies facts; all consumers continue the same captured target here. */
  async completeOpenedDocument(runId: string, opened: { documentId: string; writable: boolean },
    options: { selection?: 'select' | 'initialize' | 'preserve'; sourcePreviewChars?: number; authoredDiskVersion?: string
      htmlPreview?: (source: string, limit: number) => { chars: number; authorIndex: string } | undefined } = {}) {
    const writable = await this.attachRunDocument(runId, opened.documentId, opened.writable,
      options.selection === 'preserve' ? undefined : options.selection ?? 'select')
    await this.options.prepareInput?.(opened.documentId)
    const run = this.run(runId), snapshot = await this.registry.get(opened.documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.authorizeDocument(run, snapshot)
    const target = this.capture(runId, snapshot, { kind: 'document' }, writable)
    // Compare at the same revision that supplies the target, after preparation
    // and drain. Keep the read cursor and hand edits even on an exact match.
    const authored = options.authoredDiskVersion && snapshot.binding.kind === 'file' && !snapshot.dirty
      && options.authoredDiskVersion === 'sha256:' + snapshot.binding.version && isHtmlDocument(snapshot)
    const preview = isSourceDocumentModel(snapshot.model) && !snapshot.model.resources.glx
      ? this.previewSnapshot(runId, snapshot, { kind: 'document' }, authored ? 0 : options.sourcePreviewChars ?? 4000,
        authored ? undefined : options.htmlPreview) : null
    const source = preview ? { content: preview.text, truncated: preview.truncated,
      ...(authored && { unchangedSinceWrite: true }),
      ...(preview.authoring ? { authoring: preview.authoring } : isHtmlDocument(snapshot) && htmlAuthorReadHint(preview.text)),
      ...(preview.nextCursor ? { nextCursor: preview.nextCursor } : {}),
      ...(writable ? { writableTarget: this.capture(runId, snapshot,
        { kind: 'markdown-range', from: 0, to: preview.authoring?.rawLength ?? preview.total }, true) } : {}) } : undefined
    const project = snapshot.model.resources.glx ? projectSummary(modelToProjectData(snapshot.model), snapshot.revision) : undefined
    return { documentId: snapshot.documentId, kind: project ? 'glx-v2' as const : snapshot.model.kind, revision: snapshot.revision, target, writable,
      ...(preview?.authorIndex && { authorIndex: preview.authorIndex }), ...(project && { project }),
      ...(source ? { source, version: sourceDocumentVersion(snapshot) } : {}) }
  }

  /** Recovery registers receipt-query identity only. It cannot renew old target authority. */
  recoverRun(input: ToolRunGrant): void {
    if (!input.runId) throw new Error('任务编号无效')
    const ids = input.documents.map(document => document.documentId)
    if (new Set(ids).size !== ids.length || ids.some(id => !id)) throw new Error('恢复文档身份重复或无效')
    const existing = this.runs.get(input.runId)
    if (existing) {
      // An Engine can restart while its DocumentHost still owns the stopped run's receipts.
      // Keep that owner and its receipt metadata; recovery must not restart its authority.
      const knownIds = new Set([...existing.grant.documents.map(document => document.documentId), ...(existing.detachedDocuments ?? [])])
      if (!existing.stopped || existing.grant.actor !== input.actor || ids.some(id => !knownIds.has(id)))
        throw new Error('恢复身份与现有任务不一致，或任务仍在运行')
      return
    }
    const grant: ToolRunGrant = { runId: input.runId, actor: input.actor, documents: ids.map(documentId => ({ documentId, writable: [] })) }
    this.runs.set(input.runId, { grant, toolScopes: [], authorizedTargets: new Map(), loadedFamilies: new Set(), loadedNames: new Set(), epochs: new Map(), sources: new Map(),
      documentLeases: new Map(), stopped: true, history: new Map(), watches: new Map() })
  }

  /** Host-only: never expose arbitrary addresses as model tool input. */
  async issueTarget(runId: string, documentId: string, target: ToolTarget, options?: { readOnly?: boolean; observed?: DocumentSnapshot }): Promise<string> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    // File/source tools already observed this content before attaching the document.
    // Preserve that basis: a later drain must not silently renew stale write intent.
    const snapshot = options?.observed ?? await this.registry.get(documentId).drain()
    if (snapshot.documentId !== documentId) throw new ToolError('invalid-target', '观察文档与目标不一致')
    const prepared = this.prepareObservedTarget(runId, snapshot, target, options?.readOnly)
    prepared.publish()
    return prepared.target
  }

  private prepareObservedTarget(runId: string, snapshot: DocumentSnapshot, target: ToolTarget, readOnly?: boolean) {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.authorizeDocument(run, snapshot)
    return this.prepareCapture(run, snapshot, target, !readOnly && this.canWrite(run, snapshot, target), readOnly)
  }

  /** Host-only: issue a separate editable handle for an already selected target only when the frozen grant contains it. */
  async issueWritableTargetWithinGrant(runId: string, documentId: string, target: ToolTarget, selectionHandleId?: string): Promise<string | null> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const snapshot = await this.registry.get(documentId).drain()
    this.authorizeDocument(run, snapshot)
    if (selectionHandleId) {
      const selected = this.handle(runId, selectionHandleId)
      if (selected.documentId !== documentId || JSON.stringify(selected.target) !== JSON.stringify(target)) throw new ToolError('invalid-target', '选区句柄与目标不一致')
      if (selected.epoch !== snapshot.epoch || selected.revision !== snapshot.revision) throw new ToolError('target-conflict', '签发期间选区内容已改变')
    }
    readTarget(snapshot.model, target)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (!this.canWrite(run, snapshot, target)) return null
    return this.capture(runId, snapshot, target, true)
  }

  /** Main-only task-frozen file scope; absent for external MCP grants. */
  runFileAccess(runId: string): ToolRunGrant['fileAccess'] {
    return this.run(runId).grant.fileAccess && structuredClone(this.run(runId).grant.fileAccess)
  }

  /** Host-only compound-tool check of one frozen document handle. */
  async resolveWholeDocumentHandle(runId: string, handleId: string, access: 'read' | 'write'): Promise<{
    documentId: string; epoch: string; revision: number; bindingVersion: number | null
  }> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const handle = this.handle(runId, handleId)
    await this.options.prepareInput?.(handle.documentId)
    const snapshot = await this.registry.get(handle.documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const target = this.resolve(handle, snapshot, access === 'write', true)
    if (target.kind !== 'document') throw new ToolError('invalid-target', '复合工具需要整份文档句柄')
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      bindingVersion: snapshot.binding.kind === 'file' ? snapshot.binding.bindingVersion : null }
  }

  /** Host-only source map for provisional projections; never a model capability or a commit receipt. */
  async resolveEditTarget(runId: string, handleId: string): Promise<{ documentId: string; epoch: string; revision: number; target: ToolTarget; model: DocumentModel }> {
    const { snapshot, target } = await this.resolveEditSnapshot(runId, handleId)
    return structuredClone({ documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, target, model: snapshot.model })
  }

  /** Match a local patch on the manuscript the author saw. Only the derived
   * range, never the whole document, can then be resolved for writing. */
  async draftPatchBasis(runId: string, handleId: string, documentId: string | undefined) {
    const handle = this.handle(runId, handleId)
    if (handle.documentId !== documentId || handle.target.kind !== 'document' || handle.readOnly
      || handle.lease !== this.run(runId).documentLeases.get(documentId))
      throw new ToolError('invalid-target', '请使用当前网页的文档 target')
    const { snapshot } = await this.resolveEditSnapshot(runId, handleId, false)
    const basis = handle.revision === snapshot.revision ? snapshot : this.registry.get(documentId).readRevision(handle.revision)
    if (!basis || basis.epoch !== snapshot.epoch || basis.model.kind !== 'text' || snapshot.model.kind !== 'text')
      throw new ToolError('target-conflict', '网页原稿已不可用，请重新读取')
    return { basis, source: basis.model.source }
  }

  private async resolveEditSnapshot(runId: string, handleId: string, verifyFootprint = true) {
    const handle = this.handle(runId, handleId)
    const snapshot = await this.drainEditTarget(handle)
    return { snapshot, target: this.resolve(handle, snapshot, true, verifyFootprint) }
  }

  private async drainEditTarget(handle: Handle) {
    const run = this.run(handle.runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    await this.options.prepareInput?.(handle.documentId)
    const snapshot = await this.registry.get(handle.documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    return snapshot
  }

  /** Host-only identity check for streamed argument aliases. Reads issue fresh handles;
   *  both must still resolve to the exact same writable target in the current Session.
   *  This neither renews authority nor replaces prepareInput/drain and final commit checks. */
  sameEditTarget(runId: string, originalId: string, candidateId: string): boolean {
    try {
      const run = this.run(runId)
      if (run.stopped) return false
      const original = this.handle(runId, originalId), candidate = this.handle(runId, candidateId)
      if (original.documentId !== candidate.documentId || original.epoch !== candidate.epoch
        || original.lease !== candidate.lease || original.lease !== run.documentLeases.get(original.documentId)
        || original.readOnly || candidate.readOnly) return false
      const snapshot = this.registry.get(original.documentId).read()
      return equalComponentValue(this.resolve(original, snapshot, true), this.resolve(candidate, snapshot, true))
    } catch { return false }
  }

  /** Host-only current-draft view. Only an exact renderer ACK renews its original logical write scope. */
  async prepareQuestionDraft(runId: string, handleId: string, acknowledged?: { epoch: string; revision: number }): Promise<{
    documentId: string; epoch: string; revision: number; target: ToolTarget; handle: string; content: string
  }> {
    const run = this.run(runId), handle = this.handle(runId, handleId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    await this.options.prepareInput?.(handle.documentId)
    const session = this.registry.get(handle.documentId), snapshot = await session.drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.authorizeDocument(run, snapshot)
    if (handle.epoch !== snapshot.epoch || handle.lease !== run.documentLeases.get(handle.documentId))
      throw new ToolError('stale-epoch', '确认稿的原授权已失效')
    if (acknowledged && (acknowledged.epoch !== snapshot.epoch || acknowledged.revision !== snapshot.revision))
      throw new ToolError('target-conflict', '确认后作品又有修改，请核对当前稿')
    const currentTarget = (observed: Handle): ToolTarget => {
      const followSource = (value: ToolTarget): ToolTarget => {
        if (value.kind === 'text-selection') return { ...value, fragments: value.fragments.map(fragment => ({ ...fragment,
          target: followSource(fragment.target) as typeof fragment.target })) }
        if (!isSourceDocumentModel(snapshot.model) || observed.source === undefined) return value
        return value.kind === 'markdown-range' ? mapMarkdownRange(observed.source, snapshot.model.source, value, true)
          : value.kind === 'html-author-field' ? mapHtmlAuthorFieldTarget(observed.source, snapshot.model.source, value, true) : value
      }
      let target = followSource(structuredClone(observed.target))
      return target
    }
    const target = currentTarget(handle)
    const current = readTarget(snapshot.model, target)
    let refreshed = handleId
    if (acknowledged) {
      const writable = handle.writable && !handle.readOnly
      if (writable && !this.canWrite(run, snapshot, target)) {
        const document = run.grant.documents.find(document => document.documentId === snapshot.documentId)!
        // The user confirmed this existing captured range, never an arbitrary new address.
        document.writable = [...document.writable, structuredClone(target)]
      }
      if (isSourceDocumentModel(snapshot.model)) run.sources.set(snapshot.documentId, { text: snapshot.model.source })
      refreshed = this.capture(runId, snapshot, target, writable, handle.readOnly)
      const defaultHandle = run.contentTarget ? this.handles.get(run.contentTarget) : undefined
      if (run.contentTarget === handleId || defaultHandle && defaultHandle.documentId === handle.documentId
        && defaultHandle.epoch === handle.epoch && defaultHandle.lease === handle.lease
        && equalComponentValue(currentTarget(defaultHandle), target)) run.contentTarget = refreshed
      run.advertised = undefined
    }
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      target, handle: refreshed, content: typeof current === 'string' ? current : JSON.stringify(current) }
  }

  /** Host-only first observation of a frozen handle: the same content `read` returns, without receipts. A capped
   *  preview carries the `read` cursor for the rest, so the model continues where the snapshot ended. */
  async previewTarget(runId: string, handleId: string, maxChars = DEFAULT_READ_CHARS) {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const handle = this.handle(runId, handleId)
    await this.options.prepareInput?.(handle.documentId)
    const snapshot = await this.registry.get(handle.documentId).drain()
    const target = this.resolve(handle, snapshot, false)
    return this.previewSnapshot(runId, snapshot, target, maxChars)
  }

  private previewSnapshot(runId: string, snapshot: DocumentSnapshot, target: ToolTarget, maxChars: number,
    htmlPreview?: (source: string, limit: number) => { chars: number; authorIndex: string } | undefined) {
    const author = documentAuthorSource(snapshot, target)
    const index = author && htmlPreview?.(author.source, maxChars)
    if (index) maxChars = index.chars
    const current = author?.source ?? readSemanticTarget(snapshot.model, target)
    const content = typeof current === 'string' ? current : JSON.stringify(current)
    maxChars = textPageEnd(content, 0, maxChars)
    const nextCursor = content.length > maxChars ? `c${this.createId()}` : undefined
    if (nextCursor) this.cursors.set(nextCursor, { ...this.readIdentity(runId, snapshot, target), method: 'read', digest: documentDigest(content), offset: maxChars })
    return { kind: target.kind, ...(index && { authorIndex: index.authorIndex }), text: content.slice(0, maxChars), total: content.length, truncated: !!nextCursor,
      ...(nextCursor && { nextCursor }), ...(author?.authoring && { authoring: author.authoring }) }
  }

  /** Diagnostic/settlement identity only. Does not validate or widen the writable grant. */
  async effectTargets(runId: string, call: ModelToolCall, expected?: DocumentSaveExpectedDocument): Promise<Array<{ documentId: string; target: ToolTarget; epoch?: string }> | undefined> {
    // Preview input is an effect in an isolated runtime, never a formal writer lease.
    if (this.run(runId).grant.frozenReview) return undefined
    if (call.name === 'web.search' || call.name === 'web.open') return []
    if (call.name === 'image.generate' || call.name === 'image.edit') {
      const image = call.input as { application?: unknown; target?: unknown } | null
      if (!image?.application && !image?.target) return []
    }
    const checkTarget = call.name === 'view.check' && call.input && typeof call.input === 'object'
      && ('target' in call.input || 'path' in call.input)
    if (!checkTarget && ['view.check', 'view.click', 'view.input', 'html.click', 'html.input'].includes(call.name)) {
      const run = this.run(runId)
      if (run.currentHtmlDocumentId && run.currentObservationCarrier === 'html') {
        const identity = this.registry.get(run.currentHtmlDocumentId).readIdentity()
        return [{ documentId: identity.documentId, epoch: identity.epoch, target: { kind: 'document' } }]
      }
      const identity = this.hostTools.viewActionIdentity(runId)
      if (identity) return [{ documentId: identity.documentId, epoch: identity.epoch,
        target: { kind: 'course-surface', surfaceId: identity.locationId } }]
    }
    if (call.name === 'task.delivery' || call.name === 'document.export' || ordinaryToolEffect(call.name, call.input) === 'document-save') {
      try {
        const input = call.input as { target?: string }
        const target = await this.currentDeliveryDocument(runId, input.target, expected)
        return [{ documentId: target.documentId, epoch: target.epoch, target: { kind: 'document' } }]
      } catch { return undefined }
    }
    const resolver: ToolTargetResolver = {
      resolveHandle: id => {
        try {
          const handle = this.handle(runId, id)
          return { documentId: handle.documentId, epoch: handle.epoch, target: structuredClone(handle.target) }
        } catch { return undefined }
      },
      resolveProject: async (selector, path) => {
        const project = this.glxDocument(runId, selector ?? expected?.documentId ?? this.selectedProjectForRead(runId, call.name), true)
        if (project) {
          const { documentId, epoch } = project.readIdentity()
          if (path && this.run(runId).grant.delegatedDocument)
            return { documentId, epoch, target: glxWorkflowPage(project.read(), path).scope }
          return { documentId, epoch, target: { kind: 'document' } }
        }
        return undefined
      },
    }
    if (projectOfficePath(call) !== undefined) {
      try {
        const project = (call.input as { project?: string }).project
        const target = await resolver.resolveProject(project)
        return target ? [target] : undefined
      } catch { return undefined }
    }
    if (isOrdinaryTool(call.name)) {
      const input = call.input as { target?: string; path?: string; project?: string; source?: string } | null
      const resolved = input?.target ? resolver.resolveHandle(input.target)
        : input?.path && (input.project || input.source === 'project' || checkTarget)
          ? await Promise.resolve(resolver.resolveProject(input.project, input.path)).catch(() => undefined) : undefined
      return resolved ? [resolved] : undefined
    }
    const { canonicalToolRegistration, mutationCallSchema, batchInputSchema, toolEffectTargets } = await import('./ToolCatalog.js')
    if (call.name === 'batch' || canonicalToolRegistration(call.name)) {
      try {
        const mutations = call.name === 'batch'
          ? batchInputSchema.parse(call.input).operations
          : [mutationCallSchema.parse(call)]
        const handles = await this.captureMutationHandles(runId, mutations, call.input)
        return handles.map(handle => ({ documentId: handle.documentId, epoch: handle.epoch, target: structuredClone(handle.target) }))
      } catch { return undefined }
    }
    return toolEffectTargets(call, resolver)
  }

  /** Host-only: documents named by any of these strings when they are handles issued to this run. */
  async effectWriteScopes(runId: string, call: ModelToolCall,
    capturedTargets?: readonly { documentId: string; target: ToolTarget }[]): Promise<Array<{ documentId: string; epoch: string; paths: string[][] }> | undefined> {
    // These are intended authored fields, not CAS dependencies or all fields read by a planner.
    try {
      if (isOrdinaryTool(call.name) || call.name === 'web.search' || call.name === 'web.open'
        || call.name === 'image.generate' || call.name === 'image.edit') return undefined
      const { canonicalToolRegistration, mutationCallSchema, batchInputSchema } = await import('./ToolCatalog.js')
      if (call.name !== 'batch' && !canonicalToolRegistration(call.name)) return undefined
      const mutations = call.name === 'batch'
        ? batchInputSchema.parse(call.input).operations
        : [mutationCallSchema.parse(call)]
      const handles = capturedTargets ? await Promise.all(capturedTargets.map(async captured => {
        const run = this.run(runId), snapshot = await this.registry.get(captured.documentId).drain()
        this.authorizeDocument(run, snapshot)
        if (run.stopped || snapshot.model.resources.glx
          || !this.canWrite(run, snapshot, captured.target)) throw new Error('旧字段身份不能绑定到当前授权')
        readTarget(snapshot.model, captured.target)
        return { documentId: snapshot.documentId, epoch: snapshot.epoch, target: captured.target }
      })) : await this.captureMutationHandles(runId, mutations, call.input)
      if (handles.length !== mutations.length) return undefined
      const scopes: Array<{ documentId: string; epoch: string; paths: string[][] }> = []
      for (let index = 0; index < mutations.length; index++) {
        const mutation = mutations[index], handle = handles[index], target = handle.target
        let paths: string[][] | undefined
        if (mutation.name === 'text.replace' || mutation.name === 'text.format' || mutation.name === 'html.update') {
          const fields = target.kind === 'text-selection' ? target.fragments.map(fragment => fragment.target) : [target]
          paths = fields.flatMap(field => {
            if (field.kind === 'markdown-range') return [['source', '@range', String(field.from), String(field.to)]]
            if (field.kind === 'html-author-field') return [['source', '@author', field.authorKey, field.field]]
            return []
          })
        }
        if (!paths?.length) return undefined
        scopes.push({ documentId: handle.documentId, epoch: handle.epoch, paths })
      }
      return scopes
    } catch { return undefined }
  }

  /** Host-only: documents named by any of these strings when they are handles issued to this run. */
  documentsOfHandles(runId: string, values: readonly string[]): string[] {
    const found = new Set<string>()
    for (const value of values) {
      try { found.add(this.handle(runId, value).documentId) } catch { /* Not a handle of this run. */ }
    }
    return [...found]
  }

  /** An explicit live page grant already authorizes its document edits and local
   * preview controls, even though the formal file is outside the child's copy.
   * Effect targets locate work only; current Gateway authority decides here. */
  nativeDocumentActionAuthorized(runId: string, callId: string, call: ModelToolCall,
    effects?: readonly { documentId: string; epoch?: string; target: ToolTarget }[]): boolean {
    return this.nativeDocumentActionPreflight(runId, callId, call, effects) === true
  }

  /** A known page-scope refusal is terminal input evidence, never an approval request. */
  nativeDocumentActionPreflight(runId: string, callId: string, call: ModelToolCall,
    effects?: readonly { documentId: string; epoch?: string; target: ToolTarget }[]): boolean | Extract<ToolResult, { kind: 'error' }> {
    const checked = this.checkNativeDocumentAction(runId, this.operationIdentity(runId, callId), call, effects)
    return checked instanceof ToolError ? { kind: 'error', code: checked.code, message: checked.message } : checked
  }

  private checkNativeDocumentAction(runId: string, operationId: string, call: ModelToolCall,
    effects?: readonly { documentId: string; epoch?: string; target: ToolTarget }[]): boolean | ToolError {
    const run = this.runs.get(runId), delegated = run?.grant.delegatedDocument
    if (!run || !delegated) return false
    try {
      const startingTarget = call.name === 'view.check' && call.input && typeof call.input === 'object'
        && ('target' in call.input || 'path' in call.input)
      const preview = call.name === 'view.click' || call.name === 'view.input' || call.name === 'view.check'
      if (!preview) {
        if (!effects?.length) return false
        if (call.name === 'file.patch' || call.name === 'file.write') {
          const input = call.input as { target?: string; project?: string; source?: string } | null
          if (!input?.target && !input?.project && input?.source !== 'project') return false
        } else if (call.name !== 'batch' && !run.documentEdits?.has(call.name)) return false
      }
      this.operationLease(runId, operationId, delegated.documentId)
      const snapshot = this.registry.get(delegated.documentId).read()
      this.authorizeDocument(run, snapshot)
      let targets = effects
      if (preview && !startingTarget) {
        if (run.currentHtmlDocumentId && run.currentObservationCarrier === 'html') return false
        const identity = this.hostTools.viewActionIdentity(runId)
        if (!identity || identity.documentId !== snapshot.documentId || identity.epoch !== snapshot.epoch
          || !snapshot.model.resources.glx) return false
        targets = [{ documentId: identity.documentId, epoch: identity.epoch,
          target: { kind: 'course-surface', surfaceId: identity.locationId } }]
      }
      if (!targets?.length) return false
      return targets.every(value => value.documentId === snapshot.documentId
        && (value.epoch === undefined || value.epoch === snapshot.epoch)
        && (delegated.targets ?? [delegated.target]).some(target => containsTarget(target, value.target, snapshot.model)) && this.canWrite(run, snapshot, value.target))
        ? true : new ToolError('not-authorized', '当前操作超出本子任务已授权页面；请在已分配的页面范围内工作。')
    } catch (error) { return error instanceof ToolError ? error : false }
  }

  private assertFrozenReviewAction(runId: string, identity: NonNullable<ReturnType<HostToolCoordinator['viewActionIdentity']>>): void {
    const run = this.run(runId), frozen = run.grant.frozenReview, binding = identity.frozenCandidate
    const scope = frozen?.scopes.find(scope => scope.path === binding?.scope && scope.version === binding.scopeVersion)
    if (run.stopped || !frozen || binding?.candidateId !== frozen.candidateId || !scope
      || identity.documentId !== scope.snapshot.documentId || identity.epoch !== scope.snapshot.epoch
      || identity.revision !== scope.snapshot.revision || identity.locationId !== scope.locationId
      || scope.stateId !== undefined && (identity.stateId ?? null) !== scope.stateId)
      throw new ToolError('observation-stale', '当前预览不是本检查范围的原候选；请重新观察明确范围，旧句柄不能跨候选使用')
  }

  /** Check a redundant path without opening, refreshing or retargeting the active preview. */
  private async currentHtmlObservationPath(runId: string, path: string): Promise<boolean> {
    const run = this.run(runId)
    if (!run.currentHtmlDocumentId || run.currentObservationCarrier !== 'html' || run.grant.frozenReview) return false
    const session = this.registry.get(run.currentHtmlDocumentId)
    const binding = session.readIdentity().binding
    if (binding.kind !== 'file') return false
    const resolved = path === binding.path ? path
      : await this.options.resolveFilePath?.(path, run.grant.fileAccess, runId).catch(() => undefined)
    if (!resolved || run.currentObservationCarrier !== 'html' || run.currentHtmlDocumentId !== session.documentId
      || this.registry.findOpenFile(resolved) !== session) return false
    // A project page takes precedence over an equally named workspace file in view.observe.
    return !run.grant.documents.some(({ documentId, glxSelection }) => {
      const owner = this.registry.get(documentId)
      return owner.glx && glxObservationTarget(owner.read(), { path, pageId: glxSelection?.pageId })
    })
  }

  private async invokeViewAction(runId: string, operationId: string, name: ViewActionToolName, input: unknown,
    authorityOperationId = operationId, page?: ExportedPage): Promise<ToolResult> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (run.currentHtmlDocumentId && run.currentObservationCarrier === 'html') {
      const snapshot = await this.registry.get(run.currentHtmlDocumentId).drain()
      this.authorizeDocument(run, snapshot)
      assertExportedPage(page, snapshot)
      return this.hostTools.executeHtmlAction(runId, snapshot, { name: name === 'view.click' ? 'html.click' : 'html.input', input, operationId })
    }
    assertExportedPage(page)
    const identity = this.hostTools.viewActionIdentity(runId)
    if (!identity) throw new ToolError('observation-required', '请先观察当前页面，再操作返回的元素句柄')
    if (run.grant.frozenReview) {
      this.assertFrozenReviewAction(runId, identity)
      return this.hostTools.executeViewAction(runId, operationId, name, input)
    }
    const snapshot = await this.registry.get(identity.documentId).drain()
    this.authorizeDocument(run, snapshot)
    if (!observationSnapshotMatches(snapshot, identity, observationProjectId(snapshot)))
      throw new ToolError('observation-stale', '工程版本或页面已变化，请重新观察后操作')
    // Recheck current authority for every step, including after preview navigation.
    const permission = this.checkNativeDocumentAction(runId, authorityOperationId, { name, input })
    if (permission instanceof ToolError) throw permission
    return this.hostTools.executeViewAction(runId, operationId, name, input)
  }

  /** Host-only admitted bytes port. The model receives only the resulting run/document-bound resource handle. */
  async provideImage(runId: string, documentId: string, input: HostImageInput): Promise<string> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const snapshot = await this.registry.get(documentId).drain()
    this.authorizeDocument(run, snapshot)
    if (!snapshot.model.resources.glx) throw new Error('图片资源需要 GLX 工程')
    const prepareImage = this.options.prepareImage
    if (!prepareImage) throw new ToolError('unsupported-resource-preparation', '当前宿主未配置图片解码能力')
    const asset = structuredClone(await prepareImage({ bytes: Uint8Array.from(input.bytes), filename: input.filename, mimeType: input.mimeType }, this.createId))
    const current = this.registry.get(documentId).read()
    this.authorizeDocument(run, current)
    if (current.epoch !== snapshot.epoch) throw new ToolError('stale-epoch', '原图片文档已关闭或重开')
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const handle = `r${this.createId()}`
    if (this.images.has(handle)) throw new Error('资源句柄编号重复')
    this.images.set(handle, { runId, documentId, epoch: snapshot.epoch, asset })
    return handle
  }

  /** Host-only recovery check. A read from an old revision cannot satisfy observation of the current document. */
  async resolveObservationTarget(runId: string, handleId: string): Promise<{ documentId: string; revision: number; target: ToolTarget }> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const handle = this.handle(runId, handleId)
    const snapshot = await this.registry.get(handle.documentId).drain()
    if (handle.revision !== snapshot.revision) throw new ToolError('target-conflict', '读取句柄不是当前文档版本')
    const target = this.resolve(handle, snapshot, false, false)
    return { documentId: snapshot.documentId, revision: snapshot.revision, target }
  }


  /** Host-only observation bytes, scoped to the run that captured them. */
  readObservationResource(runId: string, resourceId: string): Promise<{ mimeType: string; bytes: Uint8Array }> {
    if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
    return this.hostTools.readObservationResource({ runId, resourceId })
  }

  /** Resource ownership and pixel preparation are shared; model and MCP only encode the result. */
  prepareResultImages(runId: string, result: ToolResult): Promise<readonly PreparedToolImage[]> {
    if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
    return this.hostTools.prepareResultImages(runId, result)
  }
  /** Snapshot bytes were captured by the existing target source owner. This
   * one-shot view never acquires production rights or switches an active page. */
  observeWorkflowSnapshot(runId: string, callId: string, snapshot: import('../../shared/workbench/viewObservation').ViewObservationSnapshot,
    locationId: string, stateId?: string | null, signal?: AbortSignal): Promise<ToolResult> {
    const run = this.run(runId)
    this.authorizeDocument(run, snapshot)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.assertNativeDocumentAuthority(run.grant)
    const grant = run.grant.delegatedDocument
    if (grant && !(grant.targets ?? [grant.target]).some(target => target.surfaceId === locationId))
      throw new ToolError('not-authorized', '候选观察目标不属于当前工作单元')
    return this.hostTools.observeWorkflowSnapshot({ runId, requestId: this.operationIdentity(runId, callId), snapshot,
      locationId, ...(stateId === undefined ? {} : { stateId }), ...(signal ? { signal } : {}) })
  }
  /** Main has verified same-task ancestry; granting read access does not revive job write authority. */
  authorizeContinuationReads(runId: string, sourceRunIds: readonly string[]): void {
    if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
    this.hostTools.authorizeContinuationReads(runId, sourceRunIds)
  }

  /** Host-only continuation bridge. Engine proves the source run is an ancestor in the same
   * conversation; Coordinator checks the durable job and issues a fresh current-run handle. */
  reissueImageForContinuation(currentRunId: string, sourceDocumentId: string, destinationDocumentId: string,
    sourceRunId: string, jobId: string, resourceId: string): Promise<string> {
    return this.hostTools.reissueImageForContinuation(currentRunId, sourceDocumentId, destinationDocumentId, sourceRunId, jobId, resourceId)
  }

  /** Host-only reference bridge for the image service; source bytes are copied and never overwritten. */
  async readImageResource(runId: string, documentId: string, resourceId: string): Promise<HostImageInput> {
    const run = this.run(runId), snapshot = await this.registry.get(documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.authorizeDocument(run, snapshot)
    const resource = this.images.get(resourceId)
    if (!resource) {
      const generated = await this.hostTools.readImageSource(runId, resourceId)
      if (generated) return generated
    }
    if (!resource && snapshot.model.resources.glx && this.handles.has(resourceId)) {
      const handle = this.handle(runId, resourceId)
      if (handle.documentId !== documentId || handle.epoch !== snapshot.epoch) throw new ToolError('invalid-resource', '参考图不属于当前任务/文档')
      const target = this.resolve(handle, snapshot, false, false)
      const path = target.kind === 'course-asset' ? target.assetId : target.kind === 'course-instance'
        ? modelToProjectData(snapshot.model).canvas.blocks.find(item => item.pageId === target.surfaceId && item.id === target.instanceId)?.path : undefined
      if (!path) throw new ToolError('invalid-resource', '需要 GLX 中的图片块或图片原件')
      const bytes = snapshot.model.resources.assets[path], mimeType = fileResourceMime(path)
      if (!bytes || !mimeType?.startsWith('image/')) throw new ToolError('invalid-resource', '原图片资源字节不可用')
      return { bytes: Uint8Array.from(bytes), mimeType, filename: path.split('/').at(-1)! }
    }
    if (!resource || resource.runId !== runId || resource.documentId !== documentId || resource.epoch !== snapshot.epoch) throw new ToolError('invalid-resource', '参考图不属于当前任务/文档')
    return { bytes: Uint8Array.from(resource.asset.bytes), mimeType: resource.asset.meta.mimeType, filename: resource.asset.meta.path.split('/').at(-1) ?? 'reference-image' }
  }

  /** Main lifecycle query from the actual grant, including dynamically opened documents. */
  runIdsForDocument(documentId: string): string[] {
    return [...this.runs].filter(([, run]) => !run.stopped
      && run.grant.documents.some(document => document.documentId === documentId)).map(([id]) => id)
  }

  hasDocumentRunReference(documentId: string): boolean {
    for (const run of this.startingRuns.values()) if (run.documents.has(documentId)) return true
    // A stopped run retains epochs until its accepted Session operations settle.
    for (const run of this.runs.values()) if (run.epochs.has(documentId)) return true
    return false
  }

  writableRunIdsForDocument(documentId: string): string[] {
    return [...this.runs].filter(([, run]) => !run.stopped
      && run.grant.documents.some(document => document.documentId === documentId && (run.authorizedTargets.get(documentId)?.length ?? 0) > 0)).map(([id]) => id)
  }

  allowCreationCoedit(runId: string, documentId: string): void {
    const run = this.run(runId), epoch = run.epochs.get(documentId)
    if (!epoch || run.grant.delegatedBy || run.grant.frozenReview || run.creationDocument?.documentId === documentId
      && run.creationDocument.epoch === epoch) return
    const session = this.registry.get(documentId)
    if (!session.glx || session.readIdentity().epoch !== epoch) return
    run.creationDocument = { documentId, epoch }
    session.notifyAccessState()
  }

  private projectHumanEditingAuthority(documentId: string): void {
    const session = this.registry.get(documentId)
    if (!session.glx) return
    // Keep the guard until cleanup has settled the existing run/Job/Session barriers.
    // No additional lock store or recoverable lifecycle is introduced.
    session.setHumanEditingGuard(() => [...this.runs.values()].some(run => {
      if (!run.grant.holdHumanEditing || run.grant.actor !== 'agent') return false
      if (run.creationDocument?.documentId === documentId && run.creationDocument.epoch === run.epochs.get(documentId)) return false
      const doc = run.grant.documents.find(item => item.documentId === documentId)
      if (!doc?.writable.length) return false
      return !run.grant.coeditProgram
    }))
    session.setAuthoringGuard((before, after) => {
      for (const run of this.runs.values()) if (!run.stopped) for (const ranges of run.creationReviews?.values() ?? [])
        for (const range of ranges) if (range.documentId === documentId && range.epoch === session.readIdentity().epoch
          && formalCreationScopeChanged(before, after, range.surfaceId))
          return { code: 'creation-review-pending', message: '该页面或其共享内容正在独立检查；请继续其他不冲突内容，检查结束后可修改。' }
      return undefined
    })
  }

  async stop(runId: string): Promise<void> {
    const ids = new Set([runId])
    let changed = true
    while (changed) {
      changed = false
      for (const [id, run] of this.runs) if (run.grant.delegatedBy && ids.has(run.grant.delegatedBy.runId) && !ids.has(id)) { ids.add(id); changed = true }
      for (const [id, { parent }] of this.startingRuns) if (parent && ids.has(parent) && !ids.has(id)) { ids.add(id); changed = true }
    }
    const liveIds = new Set(this.registry.listIdentities().map(document => document.documentId))
    // Revoke the complete tree before invoking any asynchronous cleanup. Canonical
    // commits already queued ahead of these Session markers retain their result.
    for (const id of ids) {
      this.revokedRuns.add(id)
      const run = this.runs.get(id)
      if (!run || run.stopBarrier) continue
      run.stopped = true
      run.inlineProgramFiles = undefined
      run.readWorkbookAttachment = undefined
      run.inlinePageEdit = undefined
      run.creationReviews?.clear()
      const leases = [...run.documentLeases]
      run.documentLeases.clear()
      run.stopBarrier = Promise.all(leases.filter(([documentId]) => liveIds.has(documentId))
        .map(([documentId, lease]) => this.registry.get(documentId).stopRun(lease))).then(() => undefined)
    }
    await Promise.all([...ids].map(id => {
      const run = this.runs.get(id)
      return run ? run.stopCleanup ??= this.cleanupStoppedRun(id, run) : Promise.resolve()
    }))
  }

  private async cleanupStoppedRun(runId: string, run: Run): Promise<void> {
    const guardedDocuments = run.grant.documents.map(doc => doc.documentId)
    for (const unwatch of run.watches.values()) unwatch()
    run.watches.clear()
    for (const [id, resource] of this.images) if (resource.runId === runId) this.images.delete(id)
    for (const [id, capture] of this.imageApplications) if (capture.runId === runId) this.imageApplications.delete(id)
    for (const [id, cursor] of this.cursors) if (cursor.runId === runId) this.cursors.delete(id)

    try {
      // An early host failure does not settle a queued canonical writer. Keep
      // the live grant until both existing cleanup owners have finished.
      const settled = await Promise.allSettled([this.hostTools.stop(runId), run.stopBarrier])
      const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, '任务停止时宿主与文档清理均失败')
    } finally {
      for (const [id, handle] of this.handles) if (handle.runId === runId) this.handles.delete(id)
      for (const [id, entry] of this.operationLeases) if (entry.runId === runId) this.operationLeases.delete(id)
      for (const [id, entry] of this.callDigests) if (entry.runId === runId && !entry.retain) this.callDigests.delete(id)
      // Only receipt-query identity survives; author bodies, grants and projections are runtime state.
      run.grant = { runId, actor: run.grant.actor, documents: run.grant.documents.map(doc => ({ documentId: doc.documentId, writable: [] })) }
      run.sources.clear()
      run.historySuspended?.clear(); run.authorizedTargets.clear()
      run.glxSourceReads?.clear(); run.glxOfficeVersions?.clear(); run.glxOfficeCopy = undefined
      run.creationDocument = undefined; run.currentObservationCarrier = undefined
      run.loadedNames.clear(); run.loadedSkills?.clear(); run.documentEdits?.clear()
      run.extensionProfiles?.clear(); run.initialToolProfile = undefined; run.taskCapabilities = undefined
      run.epochs.clear(); run.documentLeases.clear(); run.history.clear(); run.loadedFamilies.clear()
      run.toolScopes = []; run.advertised = undefined; run.contentTarget = undefined
      run.currentCourseDocumentId = undefined; run.currentHtmlDocumentId = undefined
      run.currentDocumentId = undefined
      for (const documentId of guardedDocuments) if (this.registry.has(documentId))
        this.registry.get(documentId).notifyAccessState()
    }
  }

  /** Actual retained structures; receipt identity is counted separately from live author state. */
  runtimeCounts(runId?: string) {
    const belongs = (entry: { runId: string }) => runId === undefined || entry.runId === runId
    const runs = [...this.runs.entries()].filter(([id]) => runId === undefined || id === runId).map(([, run]) => run)
    return { activeRuns: runs.filter(run => !run.stopped).length, receiptRuns: runs.filter(run => run.stopped).length,
      handles: [...this.handles.values()].filter(belongs).length, images: [...this.images.values()].filter(belongs).length,
      cursors: [...this.cursors.values()].filter(belongs).length, operationLeases: [...this.operationLeases.values()].filter(belongs).length,
      readDigests: [...this.callDigests.values()].filter(entry => belongs(entry) && !entry.retain).length,
      receiptDigests: [...this.callDigests.values()].filter(entry => belongs(entry) && entry.retain).length,
      sourceCharacters: runs.reduce((count, run) => count + [...run.sources.values()].reduce((sum, source) => sum + source.text.length, 0), 0),
      contentReadValues: 0,
      host: this.hostTools.runtimeCounts(runId) }
  }

  /** Explicitly revoking one document leaves the resident task's other targets active. */
  async stopRunDocument(runId: string, documentId: string): Promise<void> {
    const run = this.run(runId)
    if (!run.epochs.has(documentId)) return
    const lease = run.documentLeases.get(documentId) ?? runId
    run.documentLeases.delete(documentId)
    this.writeTaskGenerations.set(documentId, (this.writeTaskGenerations.get(documentId) ?? 0) + 1)
    run.watches.get(documentId)?.(); run.watches.delete(documentId)
    ;(run.detachedDocuments ??= new Set()).add(documentId)
    run.grant = { ...run.grant, documents: run.grant.documents.filter(document => document.documentId !== documentId) }
    run.epochs.delete(documentId)
    for (const [key, ranges] of run.creationReviews ?? []) {
      const remaining = ranges.filter(range => range.documentId !== documentId)
      if (remaining.length) run.creationReviews!.set(key, remaining)
      else run.creationReviews!.delete(key)
    }
    run.sources.delete(documentId)
    run.history.delete(documentId)
    if (run.contentTarget && this.handles.get(run.contentTarget)?.documentId === documentId) run.contentTarget = undefined
    if (run.currentHtmlDocumentId === documentId) run.currentHtmlDocumentId = undefined
    if (run.currentCourseDocumentId === documentId) run.currentCourseDocumentId = undefined
    if (run.currentDocumentId === documentId) run.currentDocumentId = undefined
    for (const [id, handle] of this.handles) if (handle.runId === runId && handle.documentId === documentId) this.handles.delete(id)
    for (const [id, cursor] of this.cursors) if (cursor.runId === runId && cursor.documentId === documentId) this.cursors.delete(id)
    for (const [id, resource] of this.images) if (resource.runId === runId && resource.documentId === documentId) this.images.delete(id)
    this.catalogChanged(runId)
    if (this.registry.has(documentId)) {
      await this.registry.get(documentId).stopRun(lease)
      this.registry.get(documentId).notifyAccessState()
    }
  }

  private run(runId: string): Run {
    const run = this.runs.get(runId)
    if (!run) throw new ToolError('unknown-run', '任务授权不存在')
    return run
  }
  private watchDocument(runId: string, documentId: string): void {
    // Tracks changing undo/redo depth only for run summary; no invalidation.
    // Per AGENTS.md, undo must not revoke this task's write permission (CAS/revision
    // and handle footprints already protect against cross-task overwrites).
    const run = this.run(runId), session = this.registry.get(documentId), current = session.read()
    run.history.set(documentId, { undoDepth: current.undoDepth, redoDepth: current.redoDepth })
    let catalogScope = documentDigest(this.runScope(current.model, run.authorizedTargets.get(documentId) ?? []))
    const refreshCatalog = (snapshot: DocumentSnapshot) => {
      const scope = documentDigest(this.runScope(snapshot.model, run.authorizedTargets.get(documentId) ?? []))
      if (scope !== catalogScope) { catalogScope = scope; this.catalogChanged(runId) }
    }
    const unwatch = session.subscribe(event => {
      if (event.type !== 'changed') return
      const next = event.snapshot
      run.history.set(documentId, { undoDepth: next.undoDepth, redoDepth: next.redoDepth })
      refreshCatalog(next)
    })
    const unwatchCommits = session.subscribeCommits(({ operation, result, before, after }) => {
      if (result.status !== 'applied') return
      if (operation.runId !== runId) {
        const historyChange = operation.mutation.type === 'undo' || operation.mutation.type === 'redo'
        if (!historyChange) run.historySuspended?.delete(documentId)
        // Consume each canonical change separately; comparing r0 directly with r2 can
        // merge disjoint edits into an apparent overlap and abort the other card.
        for (const handle of this.handles.values()) {
          if (handle.runId !== runId || handle.documentId !== documentId || handle.epoch !== operation.epoch) continue
          if (handle.conflicted) {
            if (historyChange && handle.historyConflict) try {
              const target = sourceField(handle.target) && isSourceDocumentModel(after)
                ? mapSourceTarget(handle.source!, after.source, handle.target) : handle.target
              if (targetFootprint(after, target) === handle.expectedFootprint) {
                handle.target = target; handle.revision = result.revision; handle.conflicted = false
                delete handle.historyConflict
                delete handle.recoveryTarget
                if (isSourceDocumentModel(after) && sourceField(target)) handle.source = after.source
              }
            } catch { /* Undo has not restored the exact acknowledged target yet. */ }
            else if (!historyChange) delete handle.historyConflict
            continue
          }
          try {
            const target = sourceField(handle.target) && isSourceDocumentModel(after)
              ? mapSourceTarget(handle.source!, after.source, handle.target)
              : handle.target
            if (targetFootprint(after, target) !== handle.expectedFootprint) throw new Error('目标已重叠修改')
            handle.target = target; handle.revision = result.revision
            if (isSourceDocumentModel(after) && sourceField(target)) handle.source = after.source
          } catch {
            handle.conflicted = true; handle.historyConflict = historyChange
          }
        }
        const document = run.grant.documents.find(document => document.documentId === documentId)
        if (document) {
          const suspended = run.historySuspended?.get(documentId) ?? [], newlySuspended: typeof suspended = []
          document.writable = document.writable.flatMap(target => {
            try {
              const mapped = isSourceDocumentModel(before) && isSourceDocumentModel(after) && sourceField(target)
                ? mapSourceTarget(before.source, after.source, target) : target
              return [mapped]
            } catch {
              if (historyChange) try {
                newlySuspended.push({ target: structuredClone(target), footprint: targetFootprint(before, target),
                  ...(isSourceDocumentModel(before) && sourceField(target) ? { source: before.source } : {}) })
              } catch { /* No readable prior target means no restoration proof. */ }
              return []
            }
          })
          const retained = suspended.filter(entry => {
            if (!historyChange) return false
            try {
              const target = entry.source !== undefined && isSourceDocumentModel(after)
                ? mapSourceTarget(entry.source, after.source, entry.target) : entry.target
              if (targetFootprint(after, target) !== entry.footprint) return true
              document.writable = [...document.writable, target]
              return false
            } catch { return true }
          })
          const remaining = [...retained, ...newlySuspended]
          if (remaining.length) (run.historySuspended ??= new Map()).set(documentId, remaining)
          else run.historySuspended?.delete(documentId)
        }
        if (isSourceDocumentModel(after)) run.sources.set(documentId, { text: after.source })
        refreshCatalog(session.read())
      }
    })
    run.watches.set(documentId, () => { unwatch(); unwatchCommits() })
  }
  private authorizeDocument(run: Run, snapshot: Pick<DocumentSnapshot, 'documentId' | 'epoch'>): void {
    if (!run.epochs.has(snapshot.documentId)) throw new ToolError('not-authorized', '任务没有此文档的读取权限')
    if (run.epochs.get(snapshot.documentId) !== snapshot.epoch) throw new ToolError('stale-epoch', '文档会话已改变，请重新冻结任务')
  }
  private writeScopesOverlap(left: ToolTarget, right: ToolTarget, model: DocumentModel): boolean {
    if (left.kind === 'text-selection') return left.fragments.some(fragment => this.writeScopesOverlap(fragment.target, right, model))
    if (right.kind === 'text-selection') return right.fragments.some(fragment => this.writeScopesOverlap(left, fragment.target, model))
    if (containsTarget(left, right, model) || containsTarget(right, left, model)) return true
    const rangesOverlap = (a: { from: number; to: number }, b: { from: number; to: number }) =>
      a.from === a.to ? a.from >= b.from && a.from <= b.to
        : b.from === b.to ? b.from >= a.from && b.from <= a.to : a.from < b.to && b.from < a.to
    if (left.kind === 'markdown-range' && right.kind === 'markdown-range') return rangesOverlap(left, right)
    return false
  }

  private delegatedWriteConflict(runId: string, parentRunId: string | undefined, snapshot: DocumentSnapshot, target: ToolTarget): boolean {
    const ancestors = new Set<string>()
    let parent = parentRunId
    while (parent && !ancestors.has(parent)) { ancestors.add(parent); parent = this.runs.get(parent)?.grant.delegatedBy?.runId }
    return [...this.runs.values()].some(other => {
      const scope = other.grant.delegatedDocument
      if (other.stopped || other.grant.runId === runId || ancestors.has(other.grant.runId)) return false
      if (scope) {
        if (scope.documentId !== snapshot.documentId || scope.epoch !== snapshot.epoch) return false
        try { this.assertNativeDocumentAuthority(other.grant) } catch { return false }
      } else if (!other.grant.holdHumanEditing || other.grant.actor !== 'agent'
        || other.epochs.get(snapshot.documentId) !== snapshot.epoch) return false
      const owned = scope ? scope.targets ?? [scope.target]
        : other.grant.documents.find(doc => doc.documentId === snapshot.documentId)?.writable ?? []
      return owned.some(value => this.writeScopesOverlap(value, target, snapshot.model))
    })
  }

  /** Existing live grants own generation scopes, including independent roots.
   * Check again immediately before publication so two async starts cannot both win. */
  private assertGenerationOwnership(grant: ToolRunGrant): void {
    if (!grant.holdHumanEditing || grant.actor !== 'agent') return
    for (const doc of grant.documents) {
      if (!doc.writable.length) continue
      if (![...this.runs.values()].some(other => !other.stopped && other.grant.runId !== grant.runId
        && (other.grant.delegatedDocument?.documentId === doc.documentId
          || other.grant.holdHumanEditing && other.grant.actor === 'agent'
          && other.grant.documents.some(owned => owned.documentId === doc.documentId && owned.writable.length)))) continue
      const snapshot = this.registry.get(doc.documentId).read()
      if (doc.writable.some(target => this.delegatedWriteConflict(grant.runId, grant.delegatedBy?.runId, snapshot, target)))
        throw new ToolError('write-scope-busy', '这些内容已有生成任务负责；请等待该范围交付后再修改，或选择互不重叠的范围')
    }
  }

  private canWrite(run: Run, snapshot: DocumentSnapshot, target: ToolTarget, authorityOnly = false): boolean {
    if (!authorityOnly && this.delegatedWriteConflict(run.grant.runId, run.grant.delegatedBy?.runId, snapshot, target)) return false
    return run.grant.documents.find(doc => doc.documentId === snapshot.documentId)?.writable.some(allowed => {
      try {
        const mapped = sourceField(allowed) && isSourceDocumentModel(snapshot.model)
          ? mapSourceTarget(run.sources.get(snapshot.documentId)!.text, snapshot.model.source, allowed) : allowed
        return containsTarget(mapped, target, snapshot.model)
      } catch { return false }
    }) ?? false
  }
  private capture(runId: string, snapshot: DocumentSnapshot, target: ToolTarget, writable: boolean, readOnly?: boolean): string {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止，不再分配新的读取句柄')
    return this.capturePrepared(run, snapshot, target, writable, readOnly)
  }
  /** beginRun captures its validated target before publishing any callable authority. */
  private capturePrepared(run: Run, snapshot: DocumentSnapshot, target: ToolTarget, writable: boolean, readOnly?: boolean): string {
    const prepared = this.prepareCapture(run, snapshot, target, writable, readOnly)
    prepared.publish()
    return prepared.target
  }
  /** A budget candidate is not an observed authority until its selected receipt is ready. */
  private prepareCapture(run: Run, snapshot: DocumentSnapshot, target: ToolTarget, writable: boolean, readOnly?: boolean) {
    const runId = run.grant.runId
    const value = this.createId()
    // Encode every UUID byte; opaque references need not carry its verbose display format.
    const token = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)
      ? btoa(String.fromCharCode(...value.replace(/-/g, '').match(/../g)!.map(byte => parseInt(byte, 16))))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : value
    const id = `t${token}`
    if (this.handles.has(id)) throw new Error('句柄编号重复')
    const handle = this.capturedHandle(runId, snapshot, target, writable, readOnly)
    return { target: id, publish: () => {
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止，不再分配新的读取句柄')
      if (this.handles.has(id)) throw new Error('句柄编号重复')
      this.handles.set(id, handle)
    } }
  }
  private capturedHandle(runId: string, snapshot: DocumentSnapshot, target: ToolTarget, writable: boolean, readOnly?: boolean): Handle {
    readTarget(snapshot.model, target)
    const run = this.runs.get(runId)
    // Initial context and request-time facts each need a fresh handle. Only a
    // whole document's footprint depends solely on this exact source string.
    const source = target.kind === 'document' ? run?.sources.get(snapshot.documentId) : undefined
    let footprint: string
    if (source && source.text === snapshot.model.source) {
      const { epoch, revision } = snapshot
      if (source.document?.epoch !== epoch || source.document.revision !== revision)
        source.document = { epoch, revision, footprint: targetFootprint(snapshot.model, target) }
      footprint = source.document.footprint
    } else footprint = targetFootprint(snapshot.model, target)
    return { runId, lease: run?.documentLeases.get(snapshot.documentId) ?? runId, documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      target: structuredClone(target), footprint, expectedFootprint: footprint, conflicted: false, writable, readOnly,
      ...(sourceField(target) && isSourceDocumentModel(snapshot.model) ? { source: snapshot.model.source } : {}) }
  }
  private captureMutationHandles(runId: string, mutations: BatchMutationCall[], input: unknown): Promise<Handle[]> {
    const digest = documentDigest(mutations)
    const cacheKey = input && typeof input === 'object' ? input : undefined
    const captured = cacheKey && this.mutationCaptures.get(cacheKey)
    if (captured && captured.runId === runId && captured.digest === digest) return captured.handles
    const handles = Promise.all(mutations.map(async (mutation, operationIndex) => {
      try {
        const target = mutation.input.target ?? this.run(runId).contentTarget
        if (!target) throw new ToolError('target-required', '需要明确的编辑目标')
        return this.handle(runId, target)
      } catch (error) {
        const diagnostic = this.error(error, mutation)
        if (diagnostic.kind !== 'error') throw error
        const details = diagnostic.data && typeof diagnostic.data === 'object' ? diagnostic.data : {}
        const field = ['target']
        const supplied = input && typeof input === 'object' ? input as Record<string, unknown> : undefined
        const operations = supplied?.operations
        const operation = Array.isArray(operations) ? operations[operationIndex] as { input?: Record<string, unknown> } | undefined : undefined
        const inheritedTarget = field[0] === 'target' && supplied && Object.hasOwn(supplied, 'target') && !Object.hasOwn(operation?.input ?? {}, 'target')
        const inputPath = Array.isArray(operations) && !inheritedTarget ? ['operations', operationIndex, 'input', ...field] : field
        throw new ToolError(diagnostic.code, diagnostic.message, { ...details, operationIndex, tool: mutation.name,
          ...('target' in mutation.input ? { target: mutation.input.target } : 'path' in mutation.input ? { path: mutation.input.path } : {}),
          ...(field.length ? { inputField: field.join('.'), inputPath } : {}),
          phase: 'target-resolution', commit: 'not_committed',
          hint: '本次尚未提交；请修正这一项的定位字段，保留原补丁和其余项后重试。' })
      }
    }))
    if (cacheKey) this.mutationCaptures.set(cacheKey, { runId, digest, handles })
    return handles
  }
  private handle(runId: string, id: string): Handle {
    const handle = this.handles.get(id)
    if (!handle || handle.runId !== runId) throw new ToolError('invalid-target', '目标句柄不存在或不属于此任务')
    return handle
  }
  private handleFootprint(handle: Handle, model: DocumentModel): string {
    const target = sourceField(handle.target) && isSourceDocumentModel(model)
      ? mapSourceTarget(handle.source!, model.source, handle.target) : handle.target
    return targetFootprint(model, target)
  }
  private recordAppliedFootprints(runId: string, snapshot: DocumentSnapshot, model: DocumentModel,
    revision: number, edits: readonly SourceSplice[],
    acknowledgedTargets: ReadonlyMap<string, ToolTarget> = new Map()): void {
    const run = this.run(runId)
    for (const handle of this.handles.values()) {
      if (handle.runId !== runId || handle.documentId !== snapshot.documentId || handle.epoch !== snapshot.epoch
        || handle.revision > snapshot.revision) continue
      try {
        const currentTarget = sourceField(handle.target) && isSourceDocumentModel(snapshot.model)
          ? mapSourceTarget(handle.source!, snapshot.model.source, handle.target) : handle.target
        let nextTarget = acknowledgedTargets.get(documentDigest(currentTarget)) ?? (sourceField(currentTarget) && isSourceDocumentModel(model) && isSourceDocumentModel(snapshot.model)
          ? mapAcknowledgedSourceTarget(currentTarget, edits, snapshot.model.source, model.source)
          : currentTarget)
        // A task commit explains a target change only when the target still matched
        // the result of this task's previous acknowledged commit beforehand.
        if (handle.conflicted || this.handleFootprint(handle, snapshot.model) !== handle.expectedFootprint) {
          handle.conflicted = true
          continue
        }
        handle.target = nextTarget
        if (sourceField(nextTarget) && isSourceDocumentModel(model)) handle.source = model.source
        // This exact task's durable ACK advances its observed logical target. External
        // overlaps still fail the pre-commit footprint check above; models do not re-sign handles.
        handle.footprint = handle.expectedFootprint = targetFootprint(model, nextTarget)
        handle.revision = revision
      } catch { handle.conflicted = true }
    }
    if (isSourceDocumentModel(snapshot.model) && isSourceDocumentModel(model)) {
      const source = run.sources.get(snapshot.documentId)?.text
      if (source !== undefined) {
        const doc = run.grant.documents.find(value => value.documentId === snapshot.documentId)
        const beforeSource = snapshot.model.source
        if (doc) {
          const nextWritable: ToolTarget[] = []
          for (const target of doc.writable) {
            if (!sourceField(target)) { nextWritable.push(target); continue }
            try {
              const currentTarget = mapSourceTarget(source, beforeSource, target)
              nextWritable.push(acknowledgedTargets.get(documentDigest(currentTarget)) ?? mapAcknowledgedSourceTarget(currentTarget, edits, beforeSource, model.source))
            }
            catch { /* An ambiguous external overlap does not become new write authority. */ }
          }
          doc.writable = nextWritable
        }
        run.sources.set(snapshot.documentId, { text: model.source })
      }
    }
  }
  private refreshReadHandle(handle: Handle, snapshot: DocumentSnapshot, target: ToolTarget, explicitRead = false): string {
    const run = this.run(handle.runId)
    const unchanged = !handle.conflicted && targetFootprint(snapshot.model, target) === handle.expectedFootprint
    const stableCourseTarget = !!snapshot.model.resources.glx && (target.kind === 'document' || target.kind === 'course-surface')
    const sameLease = handle.lease === run.documentLeases.get(snapshot.documentId)
    const writable = sameLease && !handle.readOnly && handle.writable && this.canWrite(run, snapshot, target)
    const rereadDocument = explicitRead && writable && handle.target.kind === 'document' && target.kind === 'document'
      && isSourceDocumentModel(snapshot.model)
    const renewable = sameLease && (unchanged || stableCourseTarget || !!handle.recoveryTarget || rereadDocument)
    return this.capture(handle.runId, snapshot, target, renewable && writable, handle.readOnly || !renewable)
  }
  private resolve(handle: Handle, snapshot: DocumentSnapshot, write: boolean, verifyFootprint = write): ToolTarget {
    const run = this.run(handle.runId)
    this.authorizeDocument(run, snapshot)
    if (handle.epoch !== snapshot.epoch) throw new ToolError('stale-epoch', '目标会话已失效')
    if (write && !handle.writable) throw new ToolError('not-authorized', '目标不在本次任务的可写范围')
    if (handle.conflicted && verifyFootprint) throw new ToolError('target-conflict', '目标内容已由其他操作改变；用 file.read 读取当前目标，核对新内容后再改。')
    let target = !write && !verifyFootprint ? handle.recoveryTarget ?? handle.target : handle.target
    try {
      if (sourceField(target) && isSourceDocumentModel(snapshot.model)) target = mapSourceTarget(handle.source!, snapshot.model.source, target)
      if (verifyFootprint
        && targetFootprint(snapshot.model, target) !== handle.footprint) {
        throw new Error(targetFootprint(snapshot.model, target) === handle.expectedFootprint && handle.expectedFootprint !== handle.footprint
          ? '本任务已修改目标内容；旧句柄不可续写。用 file.read 读取原目标，按返回的 target 继续。同版多处文字可用 file.patch 的 edits。'
          : '目标内容已由其他操作改变；用 file.read 读取当前目标，核对新内容后再改。')
      }
      readTarget(snapshot.model, target)
      if (write && !this.canWrite(run, snapshot, target)) throw new ToolError('not-authorized', '目标不在本次任务的可写范围')
    } catch (error) { throw new ToolError('target-conflict', error instanceof Error ? error.message : '目标已改变') }
    return target
  }

  /** Stable host event correlation; not exposed to model arguments. */
  operationIdentity(runId: string, callId: string): string {
    if (!callId) throw new ToolError('invalid-call-id', '工具调用缺少宿主编号')
    return `tool:${documentDigest({ runId, callId })}`
  }
  private captureOperationLeases(runId: string, operationId: string, historyGroup?: string): void {
    const run = this.run(runId)
    if (!run.stopped && !this.operationLeases.has(operationId)) this.operationLeases.set(operationId, {
      runId, leases: new Map(run.documentLeases), generations: new Map(this.writeTaskGenerations), historyGroup,
    })
  }
  /** Main-only admission, before asynchronous path preparation or approval. The identity is already normalized. */
  captureHostOperation(runId: string, operationId: string, input: ModelToolCall, expectedDocument?: DocumentSaveExpectedDocument,
    hostTaskTargets?: readonly unknown[], historyGroup?: string): void {
    if (!this.runs.has(runId)) return // Ordinary disk operations need no document run.
    this.captureOperationLeases(runId, operationId, historyGroup)
    const digest = this.operationRequestDigest(input, expectedDocument, hostTaskTargets), previous = this.callDigests.get(operationId)
    if (previous && (previous.runId !== runId || previous.digest !== digest))
      throw new ToolError('operation-payload-mismatch', '同一调用编号不能提交不同内容')
    if (!this.run(runId).stopped) this.callDigests.set(operationId, { runId, digest, retain: true })
  }
  private operationLease(runId: string, operationId: string, documentId: string): string {
    const run = this.run(runId)
    if (run.stopped || this.revokedRuns.has(runId)) throw new ToolError('run-stopped', '任务已停止，未进入后续提交')
    this.assertNativeDocumentAuthority(run.grant)
    const captured = this.operationLeases.get(operationId)
    if (captured && (captured.generations.get(documentId) ?? 0) !== (this.writeTaskGenerations.get(documentId) ?? 0))
      throw new ToolError('run-stopped', '此操作开始后文档授权已停止，请重新发起操作')
    const lease = captured?.leases.get(documentId)
      ?? (!run.detachedDocuments?.has(documentId) ? run.documentLeases.get(documentId) : undefined)
    if (!lease || lease !== this.run(runId).documentLeases.get(documentId))
      throw new ToolError('run-stopped', '此操作原来的文档授权已停止，请在重新打开后发起新操作')
    return lease
  }
  /** Main approval binds exact paths to this existing operation identity. */
  authorizeOperationPaths(runId: string, callId: string, paths: readonly string[]): void {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.hostTools.authorizeOperationPaths(runId, this.operationIdentity(runId, callId), paths)
  }
  preflightArtifactSave(runId: string, input: unknown, prepareParent = false) {
    if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
    return this.hostTools.preflightArtifactSave(runId, hostArtifactSaveSchema.parse(input), prepareParent)
  }
  /** Main prepares and approves an exact local command; these methods are not model tools. */
  get usesNativePython() { return this.hostTools.usesNativePython }
  prepareNativeCompute(runId: string, callId: string, input: unknown) {
    return this.hostTools.prepareNativeCompute(runId, this.operationIdentity(runId, callId),
      { language: 'python', ...computeRunSchema.parse(input) })
  }
  async prepareLocalRun(runId: string, callId: string, intent: LocalToolRunIntent): Promise<LocalToolRunPreview> {
    if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
    return this.hostTools.prepareLocalRun(runId, this.operationIdentity(runId, callId), intent)
  }
  async authorizeLocalRun(runId: string, callId: string, intent: LocalToolRunIntent): Promise<void> {
    if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
    await this.hostTools.authorizeLocalRun(runId, this.operationIdentity(runId, callId), intent)
  }
  /** Main-only continuation/web receipts; never exposed as model arguments or a tool. */
  async bindMaterialSources(runId: string, sourceIds: readonly string[]): Promise<void> {
    if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
    await this.hostTools.bindMaterialSources(runId, sourceIds)
  }

  /** Trusted host constraints share the original operation ticket, including cold lookup. */
  private operationRequestDigest(call: ModelToolCall, expectedDocument?: DocumentSaveExpectedDocument, hostTaskTargets?: readonly unknown[]): string {
    if (hostTaskTargets !== undefined) {
      if (expectedDocument !== undefined || call.name !== 'delegate.agent')
        throw new ToolError('invalid-host-task-targets', '宿主页面身份只可用于正式页面委派，不能与保存版本约束混用')
      const intent = nativeTaskDelivery.parse(call.input)
      if (intent.delivery !== 'document') throw new ToolError('invalid-host-task-targets', '宿主页面身份只可用于正式页面委派')
      hostTaskTargetContexts(intent.target, hostTaskTargets)
      return documentDigest({ call, hostTaskTargets })
    }
    if (expectedDocument === undefined) return documentDigest(call)
    if ((!['file.save', 'task.delivery', 'document.export', 'file.write', 'file.patch', 'project.edit', 'batch', 'text.replace'].includes(call.name)) || !expectedDocument || !expectedDocument.documentId || !expectedDocument.epoch
      || !Number.isSafeInteger(expectedDocument.revision) || expectedDocument.revision < 0)
      throw new ToolError('invalid-save-expectation', '宿主保存版本约束无效')
    return documentDigest({ call, hostExpectedDocument: expectedDocument })
  }

  private identifyCall(runId: string, callId: string, input: ModelToolCall, expectedDocument?: DocumentSaveExpectedDocument,
    hostTaskTargets?: readonly unknown[]) {
    const operationId = this.operationIdentity(runId, callId)
    const call = structuredClone(input), digest = this.operationRequestDigest(call, expectedDocument, hostTaskTargets), key = operationId
    return { call, digest, key, operationId }
  }

  /** Read-only durable receipt lookup, including after stop or a new epoch. Never plans or queues a mutation. */
  async lookup(runId: string, callId: string, input: ModelToolCall, expectedDocument?: DocumentSaveExpectedDocument,
    hostTaskTargets?: readonly unknown[]): Promise<ToolResult | null> {
    try {
      const { digest, key, operationId } = this.identifyCall(runId, callId, input, expectedDocument, hostTaskTargets)
      const previousDigest = this.callDigests.get(key)?.digest
      if (previousDigest && previousDigest !== digest) throw new ToolError('operation-payload-mismatch', '同一调用编号不能提交不同内容')
      if (input.name === 'mcp.invoke') {
        const prior = await this.hostTools.lookupMcp(runId, operationId)
        if (prior) return { kind: 'read', data: prior }
      }
      if (input.name === 'file.save' || input.name === 'document.export' || input.name === 'project.save') {
        const imported = await this.hostTools.lookup(runId, operationId, digest, input.name === 'project.save' ? 'file.save'
          : input.name === 'file.save' && ordinaryToolEffect(input.name, input.input) === 'artifact-save' ? 'artifact.save' : input.name)
        if (imported) return publicWriteToolResult(input.name, imported)
        if (ordinaryToolEffect(input.name, input.input) === 'artifact-save') return null
      }
      const found = this.findReceipt(runId, operationId, digest, input) ?? await this.hostTools.lookup(runId, operationId, digest, input.name, input.input)
      return found && publicWriteToolResult(input.name, found)
    } catch (error) { return this.error(error) }
  }

  /** Main proves task lineage; the original committed call and current exact content prove the renewed range. */
  async recoverBoundContentOutput(priorRunId: string, callId: string, call: ModelToolCall,
    binding: NonNullable<ToolRunGrant['contentOutput']>, currentDocumentId = binding.documentId,
    capturedTarget?: { documentId: string; target: ToolTarget }): Promise<ToolRunGrant['contentOutput'] | null> {
    const ordinary = call.name === 'file.patch' || call.name === 'file.write'
    if (!ordinary && call.name !== 'text.replace') return null
    const parsed = (call.name === 'file.patch' ? targetPatch : call.name === 'file.write' ? targetWrite : textReplaceInputSchema).safeParse(call.input)
    if (!parsed.success) return null
    const input = parsed.data
    if (input.target) {
      const captured = this.handles.get(input.target)
      const original = captured && captured.runId === priorRunId ? captured : capturedTarget
      if (!original || original.documentId !== binding.documentId) return null
      const fieldIdentity = (target: ToolTarget) => target.kind === 'markdown-range' ? { kind: target.kind, from: target.from }
        : target.kind === 'html-author-field' ? { kind: target.kind, authorKey: target.authorKey, field: target.field }
        : target
      if (ordinary ? !equalComponentValue(original.target, binding.target)
        : !equalComponentValue(fieldIdentity(original.target), fieldIdentity(binding.target))) return null
    }
    const receipt = await this.lookup(priorRunId, callId, call)
    if (receipt?.kind !== 'document-operation' || (receipt.result.status !== 'applied' && receipt.result.status !== 'unchanged')) return null
    try {
      const session = this.registry.get(currentDocumentId)
      const current = await session.drain()
      let content: string
      if ('content' in input) content = input.content
      else {
        // Patches are relative to the full original field. Rebuild its value without applying the edit again.
        const before = session.readRevision(receipt.result.beforeRevision)
        if (!before) return null
        const text = readEditableTargetContent(before.model, binding.target).text
        content = applyTextPatches(text, matchTextPatches(text, input, false))
      }
      const target = recoverEditableTargetAfterReplacement(current.model, binding.target, content, 'format' in input ? input.format : undefined)
      return target ? { kind: 'content', documentId: currentDocumentId, target } : null
    } catch { return null }
  }

  private findReceipt(runId: string, operationId: string, requestDigest: string, call?: ModelToolCall): ToolResult | null {
    const run = this.run(runId)
    const projectId = call?.name === 'project.edit' && (call.input as { operationId?: string } | null)?.operationId
    if (projectId && typeof projectId === 'string') operationId = this.projectOperationId(runId, projectId)
    for (const documentId of new Set([...run.grant.documents.map(document => document.documentId), ...(run.detachedDocuments ?? [])])) {
      // Closing another granted document cannot hide this operation's durable receipt.
      let session: ReturnType<DocumentRegistry['get']>
      try { session = this.registry.get(documentId) } catch { continue }
      const result = session.lookupRequest({ documentId, operationId, actor: run.grant.actor, runId, requestDigest })
      if (result && projectId) {
        if ('code' in result) throw new ToolError(result.code, result.message)
        return { kind: 'read', data: { documentId, epoch: run.epochs.get(documentId), operationId: projectId,
          status: result.status, revision: result.revision, beforeRevision: result.beforeRevision, persistence: result.persistence,
          pageCount: result.projectLayout?.pageCount, overlaps: result.projectLayout?.overlaps ?? [], outOfBounds: result.projectLayout?.outOfBounds ?? [] } }
      }
      if (result && !('code' in result) && result.projectSource) {
        const { status, revision, beforeRevision, persistence, projectSource } = result
        return { kind: 'read', data: { ...projectSource, documentId, epoch: run.epochs.get(documentId), operationId,
          status, revision, beforeRevision, persistence } }
      }
      if (result) return { kind: 'document-operation', result, affected: [] }
    }
    return null
  }

  /** Workflow cancellation uses its recorded child job and the owning run's authority. */
  cancelWorkflowJob(runId: string, callId: string, job: string): Promise<ToolResult> {
    return this.executeCall(runId, callId, { name: 'job.cancel', input: { job } },
      () => this.hostTools.jobCancel(runId, jobRef(job)))
  }

  /** The built-in caller journals and authorizes a service action before invoking it. */
  executeOrdinaryExternal(runId: string, callId: string, call: OrdinaryExternalCall,
    source?: { url: string; version?: string }, waitForResult = false, beforeDispatch?: HostImageRunOptions['beforeDispatch']): Promise<ToolResult> {
    return this.executeCall(runId, callId, call, async (operationId, digest) => {
      const run = this.run(runId)
      if (run.stopped || run.grant.frozenReview || run.grant.actor !== 'agent')
        throw new ToolError('not-authorized', '当前任务不允许请求外部服务')
      if (call.name === 'web.search') return this.hostTools.webSearch(runId, call.input)
      if (call.name === 'web.open') return this.hostTools.webOpen(runId, { ...call.input, ...source })
      return this.hostTools.invoke(runId, operationId, digest, call.name, call.input, waitForResult, beforeDispatch)
    })
  }

  executeOrdinary(runId: string, callId: string, input: ModelToolCall, expectedDocument?: DocumentSaveExpectedDocument,
    hostTaskTargets?: readonly unknown[], beforeDispatch?: HostImageRunOptions['beforeDispatch'], page?: ExportedPage): Promise<ToolResult> {
    if (!isOrdinaryTool(input.name) || input.name === 'ask_user' || hostTaskTargets !== undefined)
      return Promise.resolve({ kind: 'error', code: 'unsupported-tool', message: '该操作不属于当前连接的通用服务' })
    return this.execute(runId, callId, input, expectedDocument, undefined, beforeDispatch, page)
  }

  execute(runId: string, callId: string, input: ModelToolCall, expectedDocument?: DocumentSaveExpectedDocument,
    hostTaskTargets?: readonly unknown[], beforeDispatch?: HostImageRunOptions['beforeDispatch'], page?: ExportedPage): Promise<ToolResult> {
    return this.executeCall(runId, callId, input, undefined, expectedDocument === undefined ? undefined : structuredClone(expectedDocument),
      hostTaskTargets === undefined ? undefined : structuredClone(hostTaskTargets), beforeDispatch, page)
  }

  /** The graph gets an opaque target. Only the owning run may read and
   * replace its initial page. The source tree never enters model arguments. */
  async workflowSlideDocument(runId: string, target: string) {
    const current = await this.currentDeliveryDocument(runId, target)
    const snapshot = this.registry.get(current.documentId).read()
    this.assertExpectedMutationDocument(snapshot, current)
    return snapshot
  }

  executeWorkflowSlides(runId: string, callId: string, input: ModelToolCall, expected: DocumentSaveExpectedDocument,
    files: import('../v2/guolingProject').ProjectData['files']): Promise<ToolResult> {
    if (input.name !== 'project.edit') throw new ToolError('invalid-operation', '只可装配当前 GLX 讲演稿。')
    return this.executeCall(runId, callId, input, (operationId, digest, call) =>
      this.invoke(runId, operationId, digest, call, { originalCall: input, expectedDocument: expected, workflowFiles: files }), expected)
  }

  /** A host-compiled publication can prepare its declared directory and verify
   * its product on the same bytes it saves. The public tool has no such flag. */
  executeWorkflowArtifactSave(runId: string, callId: string, input: ModelToolCall,
    product: import('../../shared/workbench/workflow').WorkflowProductContract): Promise<ToolResult> {
    if (input.name !== 'artifact.save' && ordinaryToolEffect(input.name, input.input) !== 'artifact-save')
      throw new ToolError('invalid-operation', '成果合同只能用于正式发布')
    return this.executeCall(runId, callId, input, (operationId, requestDigest, call) =>
      this.invoke(runId, operationId, requestDigest, { name: 'file.save', input: call.input }, { originalCall: input, product }))
  }

  /** The engine preflights and approves this same file.save. The assembler is never model input. */
  executeWorkflowAssemblySave(runId: string, callId: string, input: ModelToolCall,
    assemble: WorkflowArtifactAssembler): Promise<ToolResult> {
    if (ordinaryToolEffect(input.name, input.input) !== 'artifact-save'
      || (typeof assemble !== 'function' && typeof assemble?.create !== 'function'))
      throw new ToolError('invalid-operation', '工作流装配只能用于成果保存')
    return this.executeCall(runId, callId, input, async (operationId, requestDigest, call) => {
      if (this.run(runId).grant.frozenReview) throw new ToolError('not-authorized', '此任务只可观察冻结候选')
      return this.hostTools.saveArtifact(runId, operationId, requestDigest, hostArtifactSaveSchema.parse(call.input), undefined, assemble)
    })
  }

  /** Resolve a historical web location after admitting the original model call identity. */
  executeWebOpen(runId: string, callId: string, input: ModelToolCall, source: { url: string; version?: string }): Promise<ToolResult> {
    return this.executeCall(runId, callId, input, async (operationId, requestDigest, call) =>
      this.invoke(runId, operationId, requestDigest, { ...call,
        input: { ...(await import('./WorkbenchServiceTools.js')).workbenchServiceSchemas['web.open'].parse(call.input), ...source } },
        { originalCall: call }))
  }

  /** File paths are authorized by Main; opened source uses this same admission, planner, CAS and Session writer. */
  commitOpenedSource(input: { runId: string; operationId: string; call: ModelToolCall; snapshot: DocumentSnapshot;
    edits: readonly LocatedEdit[]; base?: string; replaceFile: boolean; approvedOutside: boolean;
    assertActive?: () => void }): Promise<ToolResult> {
    return this.executeIdentifiedCall(input.runId, input.operationId, input.call, async (operationId, requestDigest) => {
      const known = this.findReceipt(input.runId, operationId, requestDigest)
      if (known) return known
      input.assertActive?.()
      const run = this.run(input.runId)
      if (run.stopped || run.grant.fileAccess?.permission === 'read-only') throw new ToolError('not-authorized', '任务已停止或为只读')
      await this.attachRunDocument(input.runId, input.snapshot.documentId, !input.approvedOutside)
      const document = run.grant.documents.find(value => value.documentId === input.snapshot.documentId)!
      // A one-operation outside-file approval cannot expand an explicit range restriction.
      const outside = input.approvedOutside && !run.authorizedTargets.get(document.documentId)?.length
      return this.applySourcePlan(input.runId, operationId, requestDigest, input.snapshot, input.edits, {
        outside, base: input.base, assertActive: input.assertActive, replaceFile: input.replaceFile,
        expected: input.call.input && typeof input.call.input === 'object' && 'expectedVersion' in input.call.input ? input.snapshot : undefined,
      })
    })
  }

  /** A path and a document handle grant different authority. Both commit the
   * same range plan with a single Session operation and exact history hints. */
  private async applySourcePlan(runId: string, operationId: string, digest: string, observed: DocumentSnapshot,
    edits: readonly LocatedEdit[], options: { target?: string; outside?: boolean; assertActive?: () => void
      replaceFile: boolean; base?: string; expected?: DocumentSaveExpectedDocument }): Promise<ToolResult> {
    const run = this.run(runId)
    const handles = edits.map(({ from, to }, i) => {
      const target = { kind: 'markdown-range' as const, from, to }
      if (!options.outside && !this.canWrite(run, observed, target))
        throw new ToolError('not-authorized', (edits.length > 1 ? `第 ${i + 1} 处` : '') + '目标不在本次任务的可写范围')
      return this.capturedHandle(runId, observed, target, !!options.target)
    })
    this.operationLease(runId, operationId, observed.documentId)
    const session = this.registry.get(observed.documentId)
    const snapshot = await session.drain()
    this.assertExpectedMutationDocument(snapshot, options.expected)
    if (session.glx || !isSourceDocumentModel(snapshot.model)) throw new ToolError('invalid-target', '请使用普通源文档')
    const current = handles.map((handle, i) => {
      const target = this.resolve(handle, snapshot, false, true)
      if (target.kind !== 'markdown-range') throw new ToolError('invalid-target', '源文范围已失效')
      return { ...edits[i]!, from: target.from, to: target.to }
    })
    const result = applySourceEdits(snapshot.model.source, { edits: current, html: isHtmlDocument(snapshot),
      base: options.base ?? observed.model.source, replaceFile: options.replaceFile })
    const affected = result.ranges.map((range, i) => ({ handle: handles[i]!, original: options.target,
      target: { kind: 'markdown-range' as const, ...range } }))
    options.assertActive?.()
    return this.commitDocumentPlan(runId, operationId, digest, snapshot, { ...snapshot.model, source: result.source },
      result.changes, affected, result.advisories)
  }

  /** Delivery addresses the current document, not the content version captured for an edit. */
  async currentDeliveryDocument(runId: string, target?: string, expected?: DocumentSaveExpectedDocument): Promise<{ documentId: string; epoch: string; revision: number }> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const handle = target !== undefined ? this.handle(runId, target) : undefined
    if (handle && handle.target.kind !== 'document') throw new ToolError('invalid-target', '保存或导出需要整份文档句柄')
    if (handle?.readOnly) throw new ToolError('not-authorized', '只读引用没有保存或导出授权')
    const writable = run.grant.documents.filter(document => (run.authorizedTargets.get(document.documentId)?.length ?? 0) > 0)
    const documentId = handle?.documentId ?? expected?.documentId ?? run.currentDocumentId ?? (writable.length === 1 ? writable[0]!.documentId : undefined)
    if (!handle && !expected && documentId && this.registry.get(documentId).glx && this.glxDocuments(run).length > 1)
      throw new ToolError('target-required', '本次任务有多个 GLX 工程，请用 target 指定保存或导出的工程句柄')
    if (!documentId) throw new ToolError('target-required', '本次任务有多个文档，请明确要保存或导出的文档目标')
    const hasDeliveryGrant = () => !run.grant.delegatedDocument && run.grant.fileAccess?.permission !== 'read-only'
      && run.grant.documents.some(document => document.documentId === documentId && (run.authorizedTargets.get(documentId)?.length ?? 0) > 0)
    if (!hasDeliveryGrant()) throw new ToolError('not-authorized', '当前任务没有此文档的保存或导出授权')
    if (handle && run.epochs.get(documentId) !== handle.epoch) throw new ToolError('stale-epoch', '目标会话已失效')
    await this.options.prepareInput?.(documentId)
    const snapshot = await this.registry.get(documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.authorizeDocument(run, snapshot)
    if (handle && handle.epoch !== snapshot.epoch) throw new ToolError('stale-epoch', '目标会话已失效')
    if (!hasDeliveryGrant()) throw new ToolError('not-authorized', '当前任务没有此文档的保存或导出授权')
    // Own or human edits change content footprints, but the save/export intent is current content.
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision }
  }

  /** Host journal child, deliberately absent from the public model catalog. */
  completeTaskDelivery(runId: string, callId: string, delivery: unknown, signal?: AbortSignal,
    expected?: DocumentSaveExpectedDocument): Promise<ToolResult> {
    const expectedDocument = expected && { ...expected }
    return this.executeCall(runId, callId, { name: 'task.delivery', input: delivery }, async (operationId, requestDigest, call) => {
      const known = await this.hostTools.lookup(runId, operationId, requestDigest, 'task.delivery')
      if (known) return known
      if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
      signal?.throwIfAborted()
      // Initial course delivery saves the generated revision. Reuse the
      // pinned save check after the editor flushes pending input.
      if (expectedDocument) return this.hostTools.deliverDocument({ runId, operationId, requestDigest, signal, expectedDocument,
        resolveHandle: target => this.currentDeliveryDocument(runId, target, expectedDocument) }, 'file.save', call.input)
      let captured: ReturnType<DocumentToolGateway['currentDeliveryDocument']> | undefined
      return this.hostTools.completeTaskDelivery({ runId, operationId, requestDigest, signal,
        current: target => captured ??= this.currentDeliveryDocument(runId, target) }, call.input)
    }, expectedDocument)
  }

  /** Final content from a host-bound request. The software chooses the matching representation. */
  async applyBoundContent(runId: string, callId: string, targetHandle: string, content: string): Promise<ToolResult> {
    return this.execute(runId, callId, await this.boundContentCall(runId, targetHandle, content))
  }
  async boundContentCall(runId: string, targetHandle: string, content: string): Promise<ModelToolCall> {
    const resolved = await this.resolveEditTarget(runId, targetHandle)
    const view = readEditableTargetContent(resolved.model, resolved.target)
    const format = editableReplacementFormat(content, view.format)
    return { name: 'text.replace', input: { target: targetHandle, content, ...(format === 'html' ? { format } : {}) } }
  }

  private async parseAllowedBatch(run: Run, input: unknown): Promise<BatchMutationCall[]> {
    const { batchInputSchema } = await import('./ToolCatalog.js')
    const { operations } = batchInputSchema.parse(input)
    for (const operation of operations) if (!run.advertised?.allowed.has(operation.name))
      throw new ToolError('not-authorized', '批量操作包含本任务未获授权的修改')
    return operations
  }

  /** Pure authorization and dependency check before showing an approval card. Final planning and CAS still run after approval. */
  async preflightBatch(runId: string, input: unknown): Promise<ToolResult | null> {
    try {
      const run = this.run(runId)
      if (!run.advertised) await this.describeRun(runId)
      const mutations = await this.parseAllowedBatch(run, input)
      const handles = await this.captureMutationHandles(runId, mutations, input)
      if (handles.some(handle => handle.documentId !== handles[0].documentId))
        throw new ToolError('cross-document-batch', '批量原子操作只能属于同一文档')
      const snapshot = await this.registry.get(handles[0].documentId).drain()
      for (const handle of handles) this.resolve(handle, snapshot, true)
      return null
    } catch (error) { return this.error(error, { name: 'batch', input }) }
  }

  private async fetchOpenImage(runId: string, input: { image: string }): Promise<ToolResult> {
      const fetched = await this.hostTools.openImageFile(runId, input.image)
      if (fetched.status !== 'ready') return { kind: 'read', data: fetched }
      const resource = await this.hostTools.registerFetchedImage(runId, fetched.file, fetched.source)
      return { kind: 'read', data: { status: 'ready', resource, htmlSource: `cw-result:${encodeURIComponent(resource)}`, mimeType: fetched.file.mimeType, width: fetched.width, height: fetched.height,
        byteLength: fetched.file.bytes.byteLength, source: fetched.source } }
  }

  /** Host-only: authorized image bytes for the run's next model request. */
  async readOpenImagePreview(runId: string, resourceId: string): Promise<{ mimeType: string; bytes: Uint8Array }> {
    if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
    return this.hostTools.readImagePreview(runId, resourceId)
  }
  readMcpResource(runId: string, resourceId: string): Promise<{ mimeType: string; bytes: Uint8Array }> {
    return this.hostTools.readMcpResource(runId, resourceId)
  }

  /** Host-verified bytes for a workspace file delivery; never serialized into a model receipt. */
  readStandaloneImage(runId: string, jobId: string, resourceId: string) {
    return this.hostTools.readStandaloneImage(runId, jobId, resourceId)
  }
  readComputeArtifact(runId: string, jobId: string, name: string) {
    return this.hostTools.readComputeArtifact(runId, jobId, name)
  }

  private async executeCall(runId: string, callId: string, input: ModelToolCall,
    perform?: (operationId: string, requestDigest: string, call: ModelToolCall) => Promise<ToolResult>,
    expectedDocument?: DocumentSaveExpectedDocument, hostTaskTargets?: readonly unknown[],
    beforeDispatch?: HostImageRunOptions['beforeDispatch'], page?: ExportedPage): Promise<ToolResult> {
    return this.executeIdentifiedCall(runId, this.operationIdentity(runId, callId), input, perform, expectedDocument, hostTaskTargets, beforeDispatch, page)
  }
  private async executeIdentifiedCall(runId: string, operationId: string, input: ModelToolCall,
    perform?: (operationId: string, requestDigest: string, call: ModelToolCall) => Promise<ToolResult>,
    expectedDocument?: DocumentSaveExpectedDocument, hostTaskTargets?: readonly unknown[],
    beforeDispatch?: HostImageRunOptions['beforeDispatch'], page?: ExportedPage): Promise<ToolResult> {
    try {
      const call = structuredClone(input), digest = this.operationRequestDigest(call, expectedDocument, hostTaskTargets), key = operationId
      this.captureOperationLeases(runId, operationId)
      const previousDigest = this.callDigests.get(key)?.digest
      if (previousDigest && previousDigest !== digest) return Promise.resolve({ kind: 'error', code: 'operation-payload-mismatch', message: '同一调用编号不能提交不同内容' })
      if (!this.run(runId).stopped) this.callDigests.set(key, { runId, digest,
        retain: !isOrdinaryTool(input.name) || ordinaryToolEffect(input.name, input.input) !== null })
      const pending = this.pending.get(key)
      if (pending) return pending.digest === digest ? pending.result : Promise.resolve({ kind: 'error', code: 'operation-payload-mismatch', message: '同一调用编号不能提交不同内容' })
      const result = (perform ? perform(operationId, digest, call)
        : this.invoke(runId, operationId, digest, call, { originalCall: input, expectedDocument, hostTaskTargets, beforeDispatch, page }))
        .catch(error => this.error(error, call)).then(value => publicWriteToolResult(input.name, value))
      this.pending.set(key, { digest, result })
      void result.finally(() => {
        this.pending.delete(key)
        if (input.input && typeof input.input === 'object') this.mutationCaptures.delete(input.input)
      })
      return result
    } catch (error) { return Promise.resolve(this.error(error, input)) }
  }
  private error(error: unknown, call?: ModelToolCall): ToolResult {
    if (error instanceof z.ZodError) return compactToolInputError(error, call)
    // Renderer / VM rejections can carry a real Error from another realm.
    // Preserve its diagnostic fields without serializing the unknown payload.
    const foreign = error && typeof error === 'object' ? error as { message?: unknown; code?: unknown; actionReceipt?: unknown;
      frozenCandidate?: import('../../shared/workbench/viewObservation').FrozenCandidateObservationBinding } : undefined
    const foreignMessage = typeof foreign?.message === 'string' && foreign.message.trim() ? foreign.message : undefined
    const message = error instanceof Error ? error.message
      : typeof error === 'string' && error.trim() ? error : foreignMessage ?? '工具操作失败'
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code
        : foreignMessage && typeof foreign?.code === 'string' ? foreign.code : 'invalid-operation'
    return { kind: 'error', code, message,
      ...(error instanceof ToolError && error.data !== undefined ? { data: error.data }
        : foreign?.actionReceipt ? { data: { actionReceipt: foreign.actionReceipt,
          ...(foreign.frozenCandidate ? { frozenCandidate: { candidateId: foreign.frozenCandidate.candidateId,
            scope: foreign.frozenCandidate.scope, scopeVersion: foreign.frozenCandidate.scopeVersion } } : {}) } } : {}) }
  }

  /** Validate the proposed formal page scopes without allocating a Job or preparing inputs. */
  async validateCreationPageTargets(runId: string, project: string, paths: readonly string[]) {
    const run = this.run(runId), handle = this.handle(runId, project)
    await this.options.prepareInput?.(handle.documentId)
    const snapshot = await this.registry.get(handle.documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const target = this.resolve(handle, snapshot, true)
    if (!snapshot.model.resources.glx || target.kind !== 'document')
      throw new ToolError('invalid-target', '创作工作流需绑定本次已授权的正式 GLX 工程')
    const pages = paths.map(path => glxWorkflowPage(snapshot, path).scope)
    if (!pages.length) throw new ToolError('invalid-target', '创作工作流至少需要一个已存在的正式页面目标')
    if (new Set(pages.map(page => page.surfaceId)).size !== pages.length)
      throw new ToolError('invalid-target', '同一个正式页面使用了多个路径。请从 file.list source=project 中为每个页面只选一个结构路径。')
    this.nativeDocumentGrant(run, snapshot, pages[0]!, pages)
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, target }
  }

  /** Main derives formal page grants again when the worker is actually launched. */
  async prepareNativeDocument(runId: string, target: import('../../shared/workbench/toolPorts').DelegationTarget,
    hostTaskTargets?: readonly unknown[]): Promise<import('../../shared/workbench/toolPorts').NativeDocumentGrant> {
    if (!target || target.region) throw new ToolError('invalid-target', '正式页面交付须指定已观察的整页，不把区域上下文扩大为整页写权')
    const targetContexts = hostTaskTargets === undefined ? undefined : hostTaskTargetContexts(target, hostTaskTargets)
    const pages: Extract<ToolTarget, { kind: 'course-surface' }>[] = []
    let basis: DocumentSnapshot | undefined
    for (const path of [...new Set([target.path, ...(target.paths ?? [])])]) {
      const context = targetContexts?.get(path) ?? await this.taskTargetContext(runId, { ...target, path })
      const original = glxPageContext.parse(context)
      const session = this.glxDocument(runId, original.documentId)
      if (!session?.glx) throw new ToolError('invalid-target', '正式页面交付只接受已存在的页面目标')
      const snapshot: DocumentSnapshot = basis ?? await session.drain()
      const page = glxWorkflowPage(snapshot, path, original).scope
      basis = snapshot
      if (!pages.some(value => documentDigest(value) === documentDigest(page))) pages.push(page)
    }
    const run = this.run(runId)
    if (target.project) {
      // Frozen page facts establish identity, never permission to bypass the requested selector.
      const selected = this.glxDocument(runId, target.project)
      if (selected?.documentId !== basis!.documentId)
        throw new ToolError('invalid-target', '正式页面不属于指定的工程')
      const handle = this.handles.has(target.project) && this.handle(runId, target.project)
      if (handle && (handle.readOnly || handle.lease !== run.documentLeases.get(handle.documentId)))
        throw new ToolError('not-authorized', '指定的工程句柄没有当前页面的委派写权')
    }
    return this.nativeDocumentGrant(run, basis!, pages[0]!, pages)
  }

  /** Resolve declared cross-page endpoints on the same canonical revision the delivery gate checked. */
  async prepareCreationLinks(runId: string, selector: string, expected: DocumentSaveExpectedDocument,
    links: readonly CreationSceneLink[], pages: ReadonlyMap<string, string>): Promise<CreationLinkOperation[]> {
    const selected = this.handle(runId, selector)
    const snapshot = await this.registry.get(selected.documentId).drain()
    this.assertExpectedMutationDocument(snapshot, expected)
    if (!snapshot.model.resources.glx || this.resolve(selected, snapshot, true, false).kind !== 'document')
      throw new ToolError('invalid-target', '跨组接线需要本次正式 GLX 工程')
    return planCreationSceneLinks(snapshot.model, links, path => pages.get(path.replace(/\\/g, '/').replace(/^\.\//u, '')))
  }

  async bindCreationLinkOperations(runId: string, expected: DocumentSaveExpectedDocument, operations: readonly CreationLinkOperation[]) {
    const run = this.run(runId), snapshot = await this.registry.get(expected.documentId).drain()
    this.assertExpectedMutationDocument(snapshot, expected)
    this.authorizeDocument(run, snapshot)
    if (!this.canWrite(run, snapshot, { kind: 'document' }))
      throw new ToolError('not-authorized', '接通跨页控件需要当前工程的写权')
    return applyCreationLinks(snapshot.model, operations)
  }

  /** A child-view continuation reissues current authority from the owner's receipt, never old handles. */
  async prepareNativeDocumentResume(runId: string, delivery: import('../../shared/workbench/toolPorts').NativeDocumentDelivery): Promise<import('../../shared/workbench/toolPorts').NativeDocumentGrant> {
    const run = this.run(runId)
    const snapshot = await this.registry.get(delivery.documentId).drain()
    this.authorizeDocument(run, snapshot)
    if (snapshot.epoch !== delivery.epoch) throw new ToolError('stale-epoch', '原工程会话已重开；请由父任务在当前页面重新委派')
    if (!snapshot.model.resources.glx) throw new ToolError('unsupported-document', '原页面工程格式已变化')
    for (const page of delivery.targets ?? [delivery.target]) readTarget(snapshot.model, page)
    return this.nativeDocumentGrant(run, snapshot, delivery.target, delivery.targets)
  }

  private nativeDocumentGrant(run: Run, snapshot: DocumentSnapshot, page: Extract<ToolTarget, { kind: 'course-surface' }>,
    pages: Extract<ToolTarget, { kind: 'course-surface' }>[] = [page]): import('../../shared/workbench/toolPorts').NativeDocumentGrant {
    this.assertNativeDocumentAuthority(run.grant)
    if (run.stopped || pages.some(target => !this.canWrite(run, snapshot, target))) throw new ToolError('not-authorized', '父任务没有这些页面的当前可委派写权；请由父任务在当前页面重新委派')
    const parentLease = run.documentLeases.get(snapshot.documentId)
    if (!parentLease) throw new ToolError('run-stopped', '父页面写权限已结束')
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      target: structuredClone(page), ...(pages.length > 1 ? { targets: structuredClone(pages) } : {}), parentLease }
  }

  private assertNativeDocumentAuthority(grant: ToolRunGrant, initial = false): void {
    if (grant.userInitiatedCandidate && (grant.delegatedDocument || initial && grant.documents.length))
      throw new ToolError('not-authorized', '用户续接隔离候选不能携带正式文档写权')
    if (!grant.userInitiatedCandidate && grant.delegatedBy && (this.revokedRuns.has(grant.delegatedBy.runId) || this.runs.get(grant.delegatedBy.runId)?.stopped))
      throw new ToolError('run-stopped', '父任务已停止，子任务不能发布迟到权限')
    const delegated = grant.delegatedDocument
    if (!delegated) return
    const parent = grant.delegatedBy && this.runs.get(grant.delegatedBy.runId)
    if (!parent || parent.stopped || parent.documentLeases.get(delegated.documentId) !== delegated.parentLease)
      throw new ToolError('run-stopped', '父页面的原写权限已结束，未恢复旧子任务写权')
    this.assertNativeDocumentAuthority(parent.grant)
    const snapshot = this.registry.get(delegated.documentId).read()
    const targets = delegated.targets ?? [delegated.target]
    if (!targets.length || !targets.some(target => documentDigest(target) === documentDigest(delegated.target))
      || new Set(targets.map(target => documentDigest(target))).size !== targets.length)
      throw new ToolError('not-authorized', '子任务页面范围为空或身份不一致')
    if (snapshot.epoch !== delegated.epoch || targets.some(target => !this.canWrite(parent, snapshot, target, true)))
      throw new ToolError('not-authorized', '子页面已超出父任务当前授权')
    const doc = grant.documents.find(document => document.documentId === delegated.documentId)
    if (initial && grant.documents.length !== 1 || !doc || doc.writable.length !== targets.length
      || !targets.every(target => doc.writable.some(allowed => containsTarget(target, allowed, snapshot.model) && containsTarget(allowed, target, snapshot.model))))
      throw new ToolError('not-authorized', '子任务必须沿派生的精确页面范围提交')
    if (initial && targets.some(target => this.delegatedWriteConflict(grant.runId, grant.delegatedBy?.runId, snapshot, target)))
      throw new ToolError('write-scope-busy', '这些页面已有并发生产者；请等待原任务交付后再修改')
  }

  /** Host-only task facts; old task handles are never reused as current authorization. */
  async taskTargetContext(runId: string, target?: import('../../shared/workbench/toolPorts').DelegationTarget, resumeContext?: unknown) {
    if (!target && resumeContext === undefined) return undefined
    return (await this.prepareTaskTargetInputs(runId, target, resumeContext)).context
  }
  /** Re-resolve original stable identity under this run's authority. No parent handle crosses the Job boundary. */
  async prepareTaskTargetInputs(runId: string, target?: import('../../shared/workbench/toolPorts').DelegationTarget,
    resumeContext?: unknown, sources: readonly import('../../shared/workbench/toolPorts').PreparedTaskSource[] = [], includeSnapshot = false) {
    const original = resumeContext === undefined ? undefined : glxPageContext.parse(resumeContext)
    const session = this.glxDocument(runId, original?.documentId ?? target?.project)
    const path = original?.path ?? target?.path
    if (!session?.glx || !path) throw new ToolError('invalid-target', '需要明确的正式 GLX 页面目标')
    const run = this.run(runId)
    await this.options.prepareInput?.(session.readIdentity().documentId)
    const snapshot = await session.drain() as GlxWorkflowSnapshot
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.authorizeDocument(run, snapshot)
    this.assertNativeDocumentAuthority(run.grant)
    const { scope, context } = glxWorkflowPage(snapshot, path, original)
    if (!run.authorizedTargets.get(snapshot.documentId)?.some(allowed => containsTarget(allowed, scope, snapshot.model)))
      throw new ToolError('not-authorized', '该页面不属于当前任务的正式范围')
    const region = target?.region ?? (original?.regionStatus === 'explicit' ? original.region : undefined)
    return { ...freezeGlxPage(snapshot, context, sources, region), glx: includeSnapshot ? { snapshot, driver: session.glx } : undefined }
  }
  /** Apply to the identified Session. Read handles never confer write authority. */
  private async editOrdinaryTarget(runId: string, operationId: string, digest: string, call: ModelToolCall,
    expectedDocument?: DocumentSaveExpectedDocument): Promise<ToolResult> {
    const input = (call.name === 'file.patch' ? targetPatch : targetWrite).parse(call.input)
    const handle = this.handle(runId, input.target)
    const patch = !('content' in input)
    const snapshot = await this.drainEditTarget(handle)
    if (snapshot.model.resources.glx) throw new ToolError('invalid-target', '请用 source="project" 和原件 path 编辑工程文件，关系修改使用 project.edit')
    // For a source patch the document identifies the version. Each matched
    // range below must be writable before the single transaction can start.
    const whole = handle.target.kind === 'document' && isSourceDocumentModel(snapshot.model)
    const ranges = patch && whole
    if (ranges && (handle.readOnly || handle.lease !== this.run(runId).documentLeases.get(handle.documentId)))
      throw new ToolError('not-authorized', '此句柄只读或本次写入授权已失效')
    // A fresh full read can participate in a three-way merge. Partial reads and
    // narrower targets retain their exact footprint check.
    const target = this.resolve(handle, snapshot, !ranges, !ranges && !(whole && handle.completeSource))
    this.assertExpectedMutationDocument(snapshot, expectedDocument)
    if (input.expectedVersion && input.expectedVersion !== sourceDocumentVersion(snapshot))
      throw new ToolError('target-conflict', '文档版本已改变，请读取当前稿')
    if (target.kind === 'document' && isSourceDocumentModel(snapshot.model)) {
      const { source } = snapshot.model
      const base = handle.revision === snapshot.revision ? source :
        authorSourceAfterEdits(this.registry.get(snapshot.documentId), runId, handle.revision, snapshot.revision).source ?? source
      const filename = snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName
      const plan = await planSourceEdit({ filename, operationId, version: sourceDocumentVersion(snapshot), source, base, edit: input,
        inline: (text, edits) => this.inlinePageEdits(runId, text, edits) })
      return this.applySourcePlan(runId, operationId, digest, snapshot, plan.edits, { target: input.target,
        base, replaceFile: plan.replaceFile, expected: input.expectedVersion ? snapshot : expectedDocument })
    }
    const view = readEditableTargetContent(snapshot.model, target)
    const content = patch ? applyTextPatches(view.text, matchTextPatches(view.text, input, false)) : input.content
    const format = editableReplacementFormat(content, view.format)
    return this.applyCanonicalMutations(runId, operationId, digest,
      [{ name: 'text.replace', input: { target: input.target, content, ...(format === 'html' && { format }) } }],
      call.input, input.expectedVersion ? snapshot : expectedDocument)
  }

  private projectOperationId(runId: string, id: string) {
    return 'glx:' + documentDigest([runId, id])
  }

  private glxDocuments(run: Run) {
    return run.grant.documents.filter(({ documentId }) => this.registry.has(documentId) && this.registry.get(documentId).glx)
  }

  // Source reads may follow the selection of this run. Never infer a write target from it.
  private selectedProjectForRead(runId: string, name: string) {
    if (name !== 'file.read' && name !== 'file.list' && name !== 'file.grep' && name !== 'compute.run') return
    const id = this.run(runId).currentDocumentId
    return id && this.registry.has(id) && this.registry.get(id).glx ? id : undefined
  }

  private glxDocument(runId: string, selector?: string, allowSelection = false) {
    const run = this.run(runId)
    const documents = this.glxDocuments(run)
    if (!documents.length) return
    const handle = selector && this.handles.has(selector) ? this.handle(runId, selector) : undefined
    if (handle && handle.target.kind !== 'document'
      && !(allowSelection && handle.writable && !run.grant.delegatedDocument
        && (handle.target.kind === 'course-instance' || handle.target.kind === 'course-surface'))
      && !(run.grant.delegatedDocument && handle.target.kind === 'course-surface'))
      throw new ToolError('invalid-target', '需要工程文档句柄')
    const matches = selector ? documents.filter(({ documentId }) => {
      if (handle) return documentId === handle.documentId
      if (selector === documentId) return true
      const { binding } = this.registry.get(documentId).readIdentity()
      return binding.kind === 'file' && sameWorkspacePath(binding.path, selector)
    }) : documents
    if (matches.length !== 1) throw new ToolError('target-required', '请用 project 指定本任务已打开的 GLX 工程句柄、documentId 或路径')
    const session = this.registry.get(matches[0]!.documentId)
    this.authorizeDocument(run, session.readIdentity())
    return session
  }

  private async glxAccess(runId: string, operationId: string, requestDigest: string, write: boolean,
    expected?: DocumentSaveExpectedDocument, selector?: string, change?: string | ProjectEditInput) {
    const session = this.glxDocument(runId, selector ?? expected?.documentId, true)
    if (!session) return
    const run = this.run(runId), { documentId } = session.readIdentity()
    const services = this.options.glx
    if (!services) throw new ToolError('service-unavailable', '工程服务不可用')
    let resolved: { revision: number; targets: ToolTarget[] } | undefined
    const assertActive = () => {
      if (run.stopped || run.grant.frozenReview || this.registry.get(documentId) !== session)
        throw new ToolError('run-stopped', '文档或任务已结束')
      this.authorizeDocument(run, session.readIdentity())
      if (!write) return
      this.assertNativeDocumentAuthority(run.grant)
      const current = session.read()
      const handle = selector && this.handles.has(selector) ? this.handle(runId, selector) : undefined
      if (run.grant.fileAccess?.permission === 'read-only' || handle?.readOnly
        || !run.grant.documents.find(document => document.documentId === documentId)?.writable.length
        || handle && (handle.epoch !== current.epoch || handle.lease !== run.documentLeases.get(documentId)))
        throw new ToolError('not-authorized', '当前工程句柄没有写入授权')
      const grants = run.authorizedTargets.get(documentId) ?? []
      const local = handle?.target.kind === 'course-instance' || handle?.target.kind === 'course-surface'
        ? handle.target : undefined
      const whole = this.canWrite(run, current, { kind: 'document' })
      if (local || !whole) {
        if (!change) throw new ToolError('not-authorized', '当前修改超出已授权范围')
        // Keep delegated page producers and their parents on the page-only route.
        // Re-resolve consumers after any queued edit, including newly shared or locked layers.
        if (resolved?.revision !== current.revision) {
          const documentGrant = grants.some(t => t.kind === 'document')
          const restrictedParent = documentGrant && !whole
          if (restrictedParent && local?.kind === 'course-instance')
            throw new ToolError('not-authorized', '当前工程只可修改独立页面原件')
          if (run.grant.delegatedDocument || restrictedParent && !local) {
            if (typeof change !== 'string') throw new ToolError('not-authorized', '当前修改超出已授权范围')
            resolved = { revision: current.revision, targets: [glxWorkflowPage(current, change).scope] }
          } else {
            // A local handle narrows a document grant. It cannot promote a page grant to a block grant.
            const scope = documentGrant && local ? [local] : grants
            resolved = { revision: current.revision, targets: glxEditTargets(current, change, scope) }
          }
        }
        if (!resolved.targets.length || !resolved.targets.every(target => this.canWrite(run, current, target)
          && (!handle || containsTarget(handle.target, target, current.model))))
          throw new ToolError('not-authorized', '当前修改超出已授权范围')
      }
      return this.operationLease(runId, operationId, documentId)
    }
    const runLeaseId = assertActive()
    await this.options.prepareInput?.(documentId)
    const snapshot = await session.drain()
    assertActive()
    this.assertExpectedMutationDocument(snapshot, expected)
    return { services, session, snapshot, access: { actor: run.grant.actor, runId, operationId, requestDigest, runLeaseId,
      assertActive, expectedRevision: expected?.revision } }
  }

  private async invokeOrdinary(runId: string, operationId: string, requestDigest: string, call: ModelToolCall,
    expectedDocument?: DocumentSaveExpectedDocument, product?: import('../../shared/workbench/workflow').WorkflowProductContract,
    page?: ExportedPage): Promise<ToolResult> {
    const run = this.run(runId)
    const args = z.record(z.string(), z.unknown()).parse(call.input)
    if (run.grant.frozenReview && call.name !== 'view.observe' && call.name !== 'view.check')
      throw new ToolError('not-authorized', '此任务只可观察冻结候选')
    if (call.name === 'file.save' && 'source' in args) {
      const prior = await this.hostTools.lookup(runId, operationId, requestDigest, 'artifact.save')
      if (prior) return prior
      return this.hostTools.saveArtifact(runId, operationId, requestDigest, hostArtifactSaveSchema.parse(args), product)
    }
    if (call.name === 'file.save' || call.name === 'document.export')
      return this.hostTools.deliverDocument({ runId, operationId, requestDigest, expectedDocument,
        resolveHandle: handle => this.currentDeliveryDocument(runId, handle, expectedDocument) }, call.name, args)
    if (call.name === 'compute.run' || call.name === 'local.run'
      || (call.name === 'file.list' || call.name === 'file.read') && (args.source === 'jobs' || args.source === 'artifact')) {
      const result = await ordinaryJobCall(this.hostTools, runId, operationId, requestDigest, call)
      const job = typeof args.job === 'string' ? args.job : undefined
      if (call.name === 'file.read' && args.after === undefined && args.detail !== 'diagnostic' && job && this.imageApplications.get(job)?.runId === runId
        && result.kind === 'read' && result.data && typeof result.data === 'object') {
        const image = publicWriteToolResult('image.status', await this.invokeImageTool(runId, operationId + ':image-status', requestDigest,
          { name: 'image.status', input: { job } }))
        if (image.kind === 'read' && image.data && typeof image.data === 'object') {
          const { generation, application, save } = image.data as Record<string, unknown>
          const data = result.data as Record<string, unknown>
          return { ...result, data: { ...data, snapshot: { ...(data.snapshot as object), generation, application, save } } }
        }
      }
      return result
    }
    if ((call.name === 'file.list' || call.name === 'file.read' || call.name === 'file.grep') && isOrdinarySource(args))
      return readOrdinarySource(this.hostTools, runId, call.name, args, this.runCapabilitySelection(runId))
    if (call.name.startsWith('file.') && (args.source === 'project' || 'project' in args)) {
      const parsed = parseOrdinaryProjectInput(call.name, args)
      const write = call.name === 'file.write' || call.name === 'file.patch'
      const project = parsed.project ?? expectedDocument?.documentId ?? this.selectedProjectForRead(runId, call.name)
      const glx = await this.glxAccess(runId, operationId, requestDigest, write, expectedDocument, project, 'path' in parsed ? parsed.path : undefined)
      if (glx) {
        const { services, session, snapshot, access } = glx
        const readOffice = this.options.readRunOfficeFile
        const reads = run.glxSourceReads ??= new Map<string, number>()
        const key = (path: string) => JSON.stringify([snapshot.documentId, snapshot.epoch, path])
        const basis = (path: string) => {
          const revision = reads.get(key(path))
          if (revision === undefined || revision === session.readIdentity().revision || expectedDocument) return
          const prior = session.readRevision(revision)
          const source = prior?.epoch === snapshot.epoch && modelToProjectData(prior.model).files[path]
          if (typeof source !== 'string') throw new ToolError('version-conflict', '原件基稿已不可用，请重新读取当前稿。')
          return { source, revision }
        }
        const result = await services.source(services.session(session, { ...access, allowPageMerge: true }),
          { name: call.name, input: parsed }, readOffice && (async from => {
            const ref = resolveJobArtifactSource(from)
            if (!ref) return readOffice(from, run.grant.fileAccess, runId)
            const file = ref.kind === 'compute'
              ? await this.hostTools.readComputeArtifact(runId, ref.job, ref.name)
              : await this.hostTools.readDelegationArtifact(runId, ref.job, ref.name)
            return file.bytes
          }), basis)
        if (result.kind === 'error' && result.code === 'version-conflict' && result.data)
          return { ...result, data: { ...result.data as object, documentId: snapshot.documentId, epoch: snapshot.epoch } }
        if (result.kind !== 'read') return result
        const data = result.data as { revision: number; path?: string; content?: unknown; matches?: { path: string }[] }
        if (typeof data.content === 'string' && data.path) reads.set(key(data.path), data.revision)
        if (call.name === 'file.grep') for (const hit of data.matches ?? []) reads.set(key(hit.path), data.revision)
        if (write) {
          // A disjoint page can commit first. Publish the actual Session
          // revision pair, including on the initial response before replay.
          const committed = this.findReceipt(runId, operationId, requestDigest, call)
          if (committed?.kind === 'read') {
            // The returned write supersedes earlier matching offsets for the next patch.
            if (data.path) reads.delete(key(data.path))
            return committed
          }
        }
        return { ...result, data: { ...result.data as object, documentId: snapshot.documentId, epoch: snapshot.epoch,
          ...(write && { operationId, persistence: 'recoverable' }) } }
      }
      throw new ToolError('target-required', '请先打开相应的 GLX 工程')
    }
    if (call.name === 'file.grep' && 'target' in args) {
      const input = targetGrep.parse(args)
      return this.read(runId, 'read', input.view === 'raw' ? { ...input, detail: 'object' } : input)
    }
    if (call.name === 'file.read' && 'target' in args) {
      const input = targetRead.parse(args)
      return this.read(runId, 'read', input.view === 'raw' ? { ...input, detail: 'object' } : input)
    }
    if (call.name === 'file.patch' || call.name === 'file.write')
      return this.editOrdinaryTarget(runId, operationId, requestDigest, call, expectedDocument)
    if (call.name === 'view.check') {
      const input = viewCheckInputSchema.parse(args)
      return this.hostTools.runViewCheck(runId, operationId, () => executeViewCheck(input,
        target => this.invoke(runId, `${operationId}:observe`, requestDigest, { name: 'view.observe', input: target }, { page })
          .catch(error => this.error(error)),
        (index, name, step) => this.invokeViewAction(runId, `${operationId}:step:${index + 1}`, name, step, operationId, page)
          .catch(error => this.error(error)),
        () => run.currentObservationCarrier === 'html' || run.stopped ? null : this.hostTools.viewActionIdentity(runId),
        handle => this.hostTools.viewActionElements(runId, handle, input.viewport),
        (before, after) => this.hostTools.sameViewControl(runId, before, after),
        async path => {
          if (path) return this.currentHtmlObservationPath(runId, path)
          const target = 'target' in input ? await this.resolveObservationTarget(runId, input.target) : undefined
          return !run.stopped && !run.grant.frozenReview && run.currentObservationCarrier === 'html'
            && !!run.currentHtmlDocumentId && (!target || target.documentId === run.currentHtmlDocumentId)
        },
        async target => run.currentObservationCarrier === 'html' && !run.stopped
          ? this.hostTools.revealHtmlTarget(runId, target).catch(error => this.error(error)) : undefined)
        .then(result => {
          if (page && result.kind === 'read' && completedViewActions((result.data as { check?: ViewCheckReceipt }).check))
            return { ...result, data: { ...result.data as object, reviewedFileVersion: page.fileVersion } }
          return result
        }))
    }
    if (call.name === 'view.observe') {
      const input = viewObserveInputSchema.parse(call.input)
      if (run.grant.frozenReview) {
        const frozen = run.grant.frozenReview
        if ('target' in input || 'project' in input && input.project !== undefined)
          throw new ToolError('invalid-frozen-review-target', '冻结检查使用给定的 scope path，不接受正式文档句柄或其他工程')
        if (input.detail === 'errors' || input.inspect || input.cursor || input.query || input.offset !== undefined || input.limit !== undefined)
          throw new ToolError('invalid-frozen-review-observation', '冻结检查请按给定 scope path 观察完整候选；可用 viewport 或 clip 定向观察')
        const scope = 'path' in input ? frozen.scopes.find(scope => scope.path === input.path)
          : frozen.scopes.length === 1 ? frozen.scopes[0] : undefined
        if (!scope) throw new ToolError('not-authorized', '该页面不属于本检查候选；请使用给定 scope path，不会请求扩大权限')
        return this.hostTools.observeWorkflowSnapshot({ runId, requestId: operationId, snapshot: scope.snapshot,
          ...(input.detail === 'state' ? { detail: input.detail } : {}),
          locationId: scope.locationId, ...(scope.stateId !== undefined ? { stateId: scope.stateId } : {}),
          ...(input.viewport ? { viewport: input.viewport } : {}), ...(input.clip ? { clip: input.clip } : {}),
          frozenCandidate: { candidateId: frozen.candidateId, scope: scope.path, scopeVersion: scope.version } })
      }
      let snapshot: DocumentSnapshot | undefined
      if ('target' in input) {
        const target = await this.resolveObservationTarget(runId, input.target)
        snapshot = await this.registry.get(target.documentId).drain()
      } else {
        const documents = await Promise.all(run.grant.documents.map(document => this.registry.get(document.documentId).drain()))
        const html = documents.filter(isHtmlDocument)
        const original = 'path' in input && !input.project
          && documents.some(doc => glxObservationTarget(doc, { path: input.path,
            pageId: run.grant.documents.find(item => item.documentId === doc.documentId)?.glxSelection?.pageId }))
        if ('path' in input && !input.project && !original) {
          const normalized = (path: string) => path.replace(/\\/g, '/').toLowerCase()
          let wanted = input.path
          const matches = () => html.filter(document => document.binding.kind === 'file' && normalized(document.binding.path) === normalized(wanted))
          let candidates = matches()
          if (!candidates.length && this.options.resolveFilePath && (html.length || /\.html?$/i.test(input.path))) {
            try {
              wanted = await this.options.resolveFilePath(input.path, run.grant.fileAccess, runId)
              candidates = matches()
              if (!candidates.length && /\.html?$/i.test(wanted) && this.options.openHtmlPreview) {
                const opened = await this.options.openHtmlPreview(wanted, run.grant.fileAccess, runId, operationId)
                await this.attachRunDocument(runId, opened.documentId, opened.writable, 'initialize')
                candidates.push(await this.registry.get(opened.documentId).drain())
              }
            }
            catch (error) {
              // An absent disk path can still be a valid virtual project entry.
              if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error
            }
          }
          if (candidates.length > 1) throw new ToolError('html-target-ambiguous', '该路径对应多个已打开的 HTML 文档，请使用明确 target')
          snapshot = candidates[0]
        } else if (!('path' in input)) snapshot = html.find(document => document.documentId === run.currentHtmlDocumentId)
          ?? (documents.length === 1 ? html[0] : undefined)
      }
      if (snapshot && isHtmlDocument(snapshot)) {
        this.authorizeDocument(run, snapshot)
        const action = htmlObservationAction(input)
        // A fresh preview follows the file. Handles and pagination still refer to a particular revision.
        const newPage = run.currentObservationCarrier !== 'html' || run.currentHtmlDocumentId !== snapshot.documentId
        if (this.options.refreshHtmlFile && snapshot.binding.kind === 'file' && !('target' in input) && !input.cursor
          && (action.name === 'html.observe' || action.input.openIfNeeded && newPage)) {
          const { documentId } = snapshot
          snapshot = await this.options.refreshHtmlFile(snapshot, () => this.operationLease(runId, operationId, documentId))
        }
        assertExportedPage(page, snapshot)
        const result = await this.hostTools.executeHtmlAction(runId, snapshot, { ...action, operationId })
        if (result.kind === 'read' && (action.name === 'html.observe' || action.input.openIfNeeded)) {
          run.currentHtmlDocumentId = snapshot.documentId
          run.currentObservationCarrier = 'html'
          if (page && action.name === 'html.observe')
            return { ...result, data: { ...result.data as object, reviewedFileVersion: page.fileVersion } }
        }
        return result
      }
      assertExportedPage(page)
      if (input.detail === 'errors') throw new ToolError('invalid-target', 'errors 只适用于网页预览')
      const delegated = run.grant.delegatedDocument
      const pages = delegated && (delegated.targets ?? [delegated.target])
      const allowedPage = (id: string) => !pages || pages.some(page => page.surfaceId === id)
      const resolvePage = async (selector?: string, path?: string) => {
        const session = this.glxDocument(runId, selector)
        if (!session) return null
        await this.options.prepareInput?.(session.documentId)
        const current = await session.drain()
        this.authorizeDocument(run, current)
        const pageId = pages?.[0]?.surfaceId ??
          run.grant.documents.find(doc => doc.documentId === current.documentId)?.glxSelection?.pageId
        const target = glxObservationTarget(current, { pageId, path })
        return target && allowedPage(target.locationId) ? target : null
      }
      const result = await this.hostTools.observePage({ runId, operationId,
        resolveCurrent: () => resolvePage(),
        resolveFileTarget: resolvePage,
        resolveTarget: async handle => {
          const observed = await this.resolveObservationTarget(runId, handle)
          const snapshot = await this.registry.get(observed.documentId).drain()
          if (snapshot.revision !== observed.revision) return null
          const target = observed.target
          if (target.kind === 'document') return resolvePage(observed.documentId)
          if (target.kind !== 'course-surface') return null
          if (!allowedPage(target.surfaceId)) return null
          return glxObservationTarget(snapshot, { pageId: target.surfaceId, stateId: target.stateId }) ?? null
        } }, input)
      if (result.kind === 'read') run.currentObservationCarrier = 'course'
      return result
    }
    throw new ToolError('unsupported-tool', '请使用已授权的文件路径、当前目标或来源')
  }

  private async invoke(runId: string, operationId: string, requestDigest: string, call: ModelToolCall, {
    originalCall = call, expectedDocument, hostTaskTargets, product, workflowFiles, beforeDispatch, page,
  }: {
    originalCall?: ModelToolCall
    expectedDocument?: DocumentSaveExpectedDocument
    hostTaskTargets?: readonly unknown[]
    product?: import('../../shared/workbench/workflow').WorkflowProductContract
    workflowFiles?: import('../v2/guolingProject').ProjectData['files']
    beforeDispatch?: HostImageRunOptions['beforeDispatch']
    page?: ExportedPage
  }): Promise<ToolResult> {
    const run = this.run(runId)
    // Durable replay precedes target validation: a successful call has already changed that target.
    const receipt = this.findReceipt(runId, operationId, requestDigest, call)
    if (receipt) return receipt
    if (call.name === 'view.check' || call.name === 'artifact.save' || call.name.startsWith('office.')) {
      const imported = await this.hostTools.lookup(runId, operationId, requestDigest, call.name)
      if (imported) return imported
    }
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (isOrdinaryTool(call.name)) return this.invokeOrdinary(runId, operationId, requestDigest, call, expectedDocument, product, page)
    const { toolCatalog, gatewayToolRegistration, mutationCallSchema, officeToolRegistration } = await import('./ToolCatalog.js')
    const { workbenchServiceRegistration } = await import('./WorkbenchServiceTools.js')
    const { projectFileRegistration } = await import('./ProjectFileTools.js')
    if (!run.advertised) await this.describeRun(runId)
    if (call.name === 'batch') return this.dispatchCanonicalMutations(runId, operationId, requestDigest,
      await this.parseAllowedBatch(run, call.input), originalCall.input, expectedDocument)
    const advertised = run.advertised!
    const definition = toolCatalog.find(tool => tool.name === call.name)
    if (!definition) throw new ToolError('unsupported-tool', `未注册工具 ${call.name}；请使用工具目录中的名称`)
    if (!advertised.allowed.has(call.name)) throw new ToolError('service-unavailable', `工具 ${call.name} 的宿主服务未接通或当前文件授权不支持此服务`)
    if (!advertised.names.has(call.name)) {
      run.loadedNames.add(call.name)
      this.catalogChanged(runId)
    }
    if (call.name === 'office.importPptx') return (await import('./OfficeImportTools.js')).pptxImportRegistration.handler({ import: async input => {
      const result = await this.hostTools.importPptx(runId, operationId, requestDigest, input)
      if (result.kind !== 'read' || !result.data || typeof result.data !== 'object') return result
      const data = result.data as Record<string, unknown>
      if (data.status !== 'saved' || typeof data.documentId !== 'string' || run.stopped) return result
      try {
        const opened = await this.completeOpenedDocument(runId, { documentId: data.documentId, writable: true })
        return { ...result, data: { ...data, ...opened } }
      } catch { return { ...result, data: { ...data, openError: '课件已保存，任务未取得新目标；可按返回路径重新打开' } } }
    } }, call.input)
    const htmlAction = (await import('./HtmlActionTools.js')).htmlActionToolRegistration(call.name)
    if (htmlAction) return htmlAction.handler({ execute: async (name, input) => {
      const snapshots = await Promise.all(run.grant.documents.map(document => this.registry.get(document.documentId).drain()))
      const candidates = snapshots.filter(isHtmlDocument)
      const snapshot = candidates.find(value => value.documentId === run.currentHtmlDocumentId)
        ?? candidates.find(value => value.documentId === run.grant.contentOutput?.documentId) ?? (candidates.length === 1 ? candidates[0] : undefined)
      if (!snapshot) throw new ToolError('html-target-required', '请先通过 view.observe 明确本任务要观察的 HTML 文件')
      this.authorizeDocument(run, snapshot)
      const result = await this.hostTools.executeHtmlAction(runId, snapshot, { name, input, operationId })
      if (result.kind === 'read') {
        run.currentHtmlDocumentId = snapshot.documentId
        run.currentObservationCarrier = 'html'
      }
      return result
    } }, call.input)
    const office = officeToolRegistration(call.name)
    const path = projectOfficePath(call)
    if (path !== undefined && (call.name === 'office.inspect' || call.name === 'office.edit' || call.name === 'office.deepEdit')) {
      const write = call.name !== 'office.inspect'
      const project = (call.input as { project?: string }).project
      const glx = await this.glxAccess(runId, operationId, requestDigest, write, undefined, project)
      if (!glx) throw new ToolError('target-required', '请先打开原件所属的工程')
      const { snapshot, services, session, access } = glx
      const { documentId, epoch } = snapshot
      const versions = run.glxOfficeVersions ??= new Map()
      const writable = run.grant.fileAccess?.permission !== 'read-only' && !!run.authorizedTargets.get(documentId)?.some(t => t.kind === 'document')
      const card = run.grant.projectOfficeCard
      const own = card && (card.path === 'project:' + path || path === run.glxOfficeCopy)
      if (card && (card.project?.documentId !== documentId || card.project.epoch !== epoch || (write && !own)))
        throw new ToolError('office-selection', '仅能修改此编辑卡所属的工程原件。')
      // A placement-only edit changes the original's path in the same commit.
      // Keep later operations of this card on that copy, including a queued call using the old name.
      const activePath = own && run.glxOfficeCopy || path
      const key = JSON.stringify([documentId, epoch, own ? card.path : path])
      const result = await services.office(services.session(session, { ...access, historyGroup: 'office:' + key }),
        call.name, { ...call.input as object, path: activePath }, {
        writable, expectedVersion: write ? versions.get(key) : undefined,
        card: own ? { ...card, fileVersion: versions.get(key) ?? card.fileVersion,
          ...(run.glxOfficeCopy && { path: 'project:' + activePath, separateBlockId: undefined }) } : undefined,
        readImage: source => this.hostTools.readImageReference(runId, source),
      })
      if (write && own && card.separateBlockId && result.data.path !== activePath) run.glxOfficeCopy = result.data.path
      // An inspection can see newer human input. Only this card's successful writes advance its binding.
      versions.set(key, own && !write ? versions.get(key) ?? card.fileVersion : result.data.binding.fileVersion)
      const target = this.capture(runId, session.read(), { kind: 'document' }, writable)
      const inspection = result.data.inspection
      return { ...result, kind: 'read', data: { ...result.data, documentId, epoch, target, path: 'project:' + result.data.path,
        ...(inspection?.format === 'docx' && { inspection: docxToolInspection(inspection) }),
        ...(write && { operationId, beforeRevision: snapshot.revision, persistence: 'recoverable' }) } }
    }
    if (office) return office.handler({ runId, operationId, host: this.hostTools }, call.input)
    if (call.name === 'project.edit') return projectFileRegistration('project.edit').handler({ projectEdit: {
      edit: async input => {
        const glx = await this.glxAccess(runId, operationId, requestDigest, true, expectedDocument, input.project,
          workflowFiles ? undefined : input)
        if (!glx) throw new ToolError('not-authorized', '当前没有可写的 GLX 工程')
        return glx.services.edit(glx.session, input, { ...glx.access, workflowFiles, operationId: this.projectOperationId(runId, input.operationId) })
      },
    } }, call.input)
    // This metadata is admitted only by Main and never added to the public tool schema.
    if (call.name === 'delegate.agent' && advertised.messageOnly)
      return this.hostTools.messageNativeDelegate(runId, operationId, nativeAgentMessage.parse(call.input))
    if (call.name === 'delegate.agent' && hostTaskTargets !== undefined)
      return this.hostTools.runNativeDelegate(runId, operationId, nativeTaskDelivery.parse(call.input), hostTaskTargets)
    const service = workbenchServiceRegistration(call.name)
    if (service) {
      const result = await service.handler({
      runId, operationId, host: this.hostTools,
      fetchImage: input => this.fetchOpenImage(runId, input),
      }, call.input)
      return result
    }
    const gateway = gatewayToolRegistration(call.name)
    if (gateway) return gateway.handler({
      // Only the legacy read tool measures its limit in hundreds of characters.
      readTarget: (name, input) => this.read(runId, name, name === 'read' && input.limit !== undefined
        ? { ...input, limit: input.limit * 100 } : input),
    }, call.input)
    if (isHostToolName(call.name)) return this.invokeImageTool(runId, operationId, requestDigest, call, beforeDispatch)
    return this.dispatchCanonicalMutations(runId, operationId, requestDigest, [mutationCallSchema.parse(call)], originalCall.input, expectedDocument)
  }

  /** Compose one existing image job with one existing canonical application. */
  private async invokeImageTool(runId: string, operationId: string, requestDigest: string, call: ModelToolCall,
    beforeDispatch?: HostImageRunOptions['beforeDispatch']): Promise<ToolResult> {
    const parsed = hostImageSchemas[call.name as keyof typeof hostImageSchemas].parse(call.input) as z.output<typeof imageInput> & { job?: string }
    const jobId = call.name === 'image.status' ? parsed.job! : `image-${operationId}`
    if (parsed.application && !this.imageApplications.has(jobId)) {
      const original = this.handle(runId, parsed.application.target)
      const snapshot = await this.registry.get(original.documentId).drain()
      const target = this.resolve(original, snapshot, true)
      if (!snapshot.model.resources.glx || (target.kind !== 'course-instance' && target.kind !== 'course-surface'))
        throw new ToolError('invalid-target', '图片自动应用需要已观察的页面或图片块')
      if (parsed.application.mode === 'replace') {
        const block = target.kind === 'course-instance'
          && modelToProjectData(snapshot.model).canvas.blocks.find(item => item.id === target.instanceId && item.pageId === target.surfaceId)
        if (!block || !fileResourceMime(block.path)?.startsWith('image/'))
          throw new ToolError('invalid-target', '图片替换需要已观察的图片块')
      } else if (!this.canWrite(this.run(runId), snapshot, { kind: 'course-surface', surfaceId: target.surfaceId }))
        throw new ToolError('not-authorized', '插入图片需要页面写权限')
      this.imageApplications.set(jobId, { runId, sourceOperationId: operationId, operationId: `${operationId}:image-application`, requestDigest,
        snapshot, target: structuredClone(target), mode: parsed.application.mode,
        handle: this.capturedHandle(runId, snapshot, target, true) })
    }
    const storedCapture = this.imageApplications.get(jobId)
    // Another run may read the immutable job, but cannot complete an application
    // captured by its original run or overwrite that run's pending result.
    const capture = storedCapture?.runId === runId || storedCapture?.result ? storedCapture : undefined
    const generated = await this.hostTools.invoke(runId, operationId, requestDigest, call.name as Parameters<HostToolCoordinator['invoke']>[3], call.input,
      false, beforeDispatch)
    if (!capture || generated.kind !== 'read' || !generated.data || typeof generated.data !== 'object') return generated
    const data = generated.data as Record<string, unknown>
    const generation = { status: data.status, job: jobId, stopped: data.stopped }
    if (data.status !== 'ready' || data.stopped === true || this.run(runId).stopped) return { ...generated, data: { ...data, generation,
      application: { status: data.stopped || this.run(runId).stopped ? 'not_applied' : 'pending', reason: data.stopped ? '任务已停止，图片候选保留' : '尚未得到可应用图片' }, save: { status: 'not_requested' } } }
    if (!capture.result) {
      try {
        const replay = this.findReceipt(runId, capture.operationId, capture.requestDigest)
        if (replay) capture.result = replay
        else {
          const current = await this.registry.get(capture.snapshot.documentId).drain()
          this.resolve(capture.handle, current, true)
          const resource = (data.resources as { resource?: string }[] | undefined)?.[0]?.resource
          if (!resource) throw new ToolError('invalid-resource', '图片生成未返回可用资源，候选回执已保留')
          const image = await this.readImageResource(runId, capture.snapshot.documentId, resource)
          if (!this.options.prepareImage) throw new ToolError('unsupported-resource-preparation', '当前宿主未配置图片解码能力')
          const { bytes, meta } = await this.options.prepareImage(image, this.createId)
          const { width, height, mimeType } = meta
          if (!width || !height || !mimeType) throw new ToolError('invalid-resource', '图片尺寸不可用')
          const session = this.registry.get(current.documentId), run = this.run(runId)
          const { prepareGlxImage } = await import('../v2/glxImage.js')
          const result = await session.executeGlx({ documentId: current.documentId, epoch: current.epoch, runId,
            actor: run.grant.actor, requestDigest: capture.requestDigest, operationId: capture.operationId,
            runLeaseId: this.operationLease(runId, capture.sourceOperationId, current.documentId) }, latest => {
            this.operationLease(runId, capture.sourceOperationId, current.documentId)
            this.resolve(capture.handle, latest, true)
            const pageId = capture.target.surfaceId
            if (capture.mode === 'insert' && !this.canWrite(run, latest, { kind: 'course-surface', surfaceId: pageId }))
              throw new ToolError('not-authorized', '插入图片需要页面写权限')
            const blockId = capture.mode === 'replace' && capture.target.kind === 'course-instance' ? capture.target.instanceId : undefined
            return prepareGlxImage(latest.model, { pageId, blockId }, { bytes, width, height, mimeType }, crypto.randomUUID())
          })
          capture.result = { kind: 'document-operation', result, affected: [] }
        }
      } catch (error) { capture.result = this.error(error) }
    }
    const result = capture.result
    return { ...generated, data: { ...data, generation, application: result.kind === 'document-operation'
      ? { status: result.result.status, receipt: result.result, affected: result.affected }
      : { status: 'not_applied', ...(result.kind === 'error' ? { code: result.code, reason: result.message } : { result }) }, save: { status: 'not_requested' } } }
  }

  /** Each registered handler admits its parsed mutation; the batch shares one Session receipt. */
  private async dispatchCanonicalMutations(runId: string, operationId: string, requestDigest: string,
    mutations: BatchMutationCall[], captureInput: unknown, expectedDocument?: DocumentSaveExpectedDocument): Promise<ToolResult> {
    const { canonicalToolRegistration, mutationCallSchema } = await import('./ToolCatalog.js')
    let resolve!: (result: ToolResult) => void
    let reject!: (error: unknown) => void
    const committed = new Promise<ToolResult>((done, failed) => { resolve = done; reject = failed })
    const admitted: BatchMutationCall[] = []
    const dispatched = Promise.all(mutations.map(mutation => canonicalToolRegistration(mutation.name)!.handler({
      mutate: next => { admitted.push(mutationCallSchema.parse(next)); return committed },
    }, mutation.input)))
    void this.applyCanonicalMutations(runId, operationId, requestDigest, admitted, captureInput, expectedDocument).then(resolve, reject)
    return (await dispatched)[0]
  }

  /** Original canonical planner and single Session writer for both direct and batch calls. */
  private assertExpectedMutationDocument(snapshot: DocumentSnapshot, expected?: DocumentSaveExpectedDocument) {
    if (expected && (snapshot.documentId !== expected.documentId || snapshot.epoch !== expected.epoch || snapshot.revision !== expected.revision))
      throw new ToolError('stale-revision', '核对后工程版本已变化，本次修改未提交。')
  }


  private async applyCanonicalMutations(runId: string, operationId: string, requestDigest: string,
    mutations: BatchMutationCall[], captureInput: unknown, expectedDocument?: DocumentSaveExpectedDocument): Promise<ToolResult> {
    const run = this.run(runId)
    const observedHandles = await this.captureMutationHandles(runId, mutations, captureInput)
    if (observedHandles.some(handle => handle.documentId !== observedHandles[0].documentId)) throw new ToolError('cross-document-batch', '批量原子操作只能属于同一文档')
    const session = this.registry.get(observedHandles[0].documentId)
    if (session.glx) throw new ToolError('invalid-target', '工程请按原件路径或 project.edit 操作')
    const snapshot = await session.drain()
    this.assertExpectedMutationDocument(snapshot, expectedDocument)
    const observedTargets = observedHandles.map(handle => this.resolve(handle, snapshot, true))
    const handles: Handle[] = [], targets: ToolTarget[] = [], expanded: BatchMutationCall[] = []
    const groups: { start: number; count: number; target: ToolTarget; handle: Handle; sourceIndexes: number[] }[] = []
    for (const [index, mutation] of mutations.entries()) {
      const target = observedTargets[index], handle = observedHandles[index], start = targets.length
      if (target.kind !== 'text-selection' || snapshot.model.kind === 'markdown' && target.fragments.every(fragment => fragment.target.kind === 'markdown-range')) {
        handles.push(handle); targets.push(target); expanded.push(mutation)
      }
      else {
        if (mutation.name === 'text.format') {
          for (const fragment of target.fragments) {
            handles.push(this.capturedHandle(runId, snapshot, fragment.target, handle.writable)); targets.push(fragment.target)
            expanded.push(mutation)
          }
          groups.push({ start, count: targets.length - start, target, handle, sourceIndexes: [] })
          continue
        }
        if (mutation.name !== 'text.replace') throw new ToolError('invalid-target', '连续文字选区支持正文替换或文字格式')
        try {
          const format = mutation.input.format ?? editableReplacementFormat(mutation.input.content, readEditableTargetContent(snapshot.model, target).format)
          for (const fragment of planTextSelectionReplacement(snapshot.model, target, mutation.input.content, format)) {
            handles.push(this.capturedHandle(runId, snapshot, fragment.target, handle.writable)); targets.push(fragment.target)
            expanded.push({ name: 'text.replace', input: { ...mutation.input, content: fragment.content, format: fragment.format } })
          }
        } catch (error) { throw new ToolError('invalid-content', error instanceof Error ? error.message : String(error),
          { rejectedContent: mutation.input.content, currentContent: readEditableTargetContent(snapshot.model, target) }) }
      }
      groups.push({ start, count: targets.length - start, target, handle, sourceIndexes: [] })
    }
    mutations = expanded
    const driver = this.drivers.find(value => value.kind === snapshot.model.kind)
    if (!driver) throw new Error('文档 Driver 未注册')
    let model = snapshot.model
    const planningBatch = driver.beginPlanningBatch?.(model)
    const applyPlanned = async (command: DocumentCommand) => {
      const next = planningBatch ? await planningBatch.apply(command) : await driver.apply(model, command)
      return next
    }
    const finalTargets: ToolTarget[] = []
    const sourceSplices: SourceSplice[] = []
    const advisories: ToolAdvisory[] = []
    for (let i = 0; i < mutations.length; i += 1) {
      const mutation = mutations[i]
      try {
      let target = targets[i]
      if (sourceField(target) && isSourceDocumentModel(model) && isSourceDocumentModel(snapshot.model)) target = mapAcknowledgedSourceTarget(target, sourceSplices, snapshot.model.source, model.source)
      if (model.kind === 'markdown' && mutation.name === 'text.format' && (target.kind === 'markdown-range' || target.kind === 'text-selection')) {
        const ranges = target.kind === 'markdown-range' ? [target] : target.fragments.map(fragment => {
          if (fragment.target.kind !== 'markdown-range') throw new ToolError('invalid-target', 'Markdown 格式需要正文范围')
          return fragment.target
        })
        const beforeSource = model.source, formatted = formatMarkdownSource(beforeSource, ranges, mutation.input.style)
        model = await applyPlanned({ type: 'markdown.replace', source: formatted.source })
        sourceSplices.push(...formatted.splices)
        for (let j = 0; j < finalTargets.length; j++) if (sourceField(finalTargets[j]))
          finalTargets[j] = mapAcknowledgedSourceTarget(finalTargets[j], formatted.splices, beforeSource, formatted.source)
        finalTargets.push(formatted.selectedRanges.length === 1 ? { kind: 'markdown-range', ...formatted.selectedRanges[0] }
          : { kind: 'text-selection', fragments: formatted.selectedRanges.map(range => ({ target: { kind: 'markdown-range', ...range } })) })
        continue
      }
      if (model.kind === 'markdown' && target.kind === 'text-selection' && mutation.name === 'text.replace') {
        const beforeSource = model.source
        const prepared = planAggregateMarkdownTextEdit({ source: beforeSource,
          fragments: target.fragments.map(fragment => {
            if (fragment.target.kind !== 'markdown-range') throw new ToolError('invalid-target', '正文选区载体已改变')
            return { from: fragment.target.from, to: fragment.target.to, separatorBefore: fragment.separatorBefore }
          }), replacement: mutation.input.content })
        const splices = [...prepared.edits].reverse().map(edit => ({ from: edit.from, to: edit.to, inserted: edit.text.length }))
        model = await applyPlanned({ type: 'markdown.replace', source: prepared.afterSource })
        groups.find(group => group.start === i)!.sourceIndexes = splices.map((_, index) => sourceSplices.length + index)
        sourceSplices.push(...splices)
        for (let j = 0; j < finalTargets.length; j++) if (sourceField(finalTargets[j]))
          finalTargets[j] = mapAcknowledgedSourceTarget(finalTargets[j], splices, beforeSource, prepared.afterSource)
        finalTargets.push({ kind: 'text-selection', fragments: prepared.selectedRanges.map((range, index, ranges) => {
          const gap = index ? prepared.afterSource.slice(ranges[index - 1].to, range.from) : ''
          const separatorBefore = /\r?\n[\s]*\r?\n/.test(gap) ? '\n\n' : /[\r\n]/.test(gap) ? '\n' : undefined
          return { target: { kind: 'markdown-range', ...range }, ...(separatorBefore ? { separatorBefore } : {}) }
        }) })
        continue
      }
      if (mutation.name === 'html.update') {
        if (!run.grant.contentOutput?.htmlElement || run.grant.contentOutput.documentId !== snapshot.documentId
          || model.kind !== 'text' || target.kind !== 'markdown-range'
          || !/\.html?$/i.test(snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName))
          throw new ToolError('invalid-target', '请使用独立 HTML 预览中拾取的元素。')
        const node = selectedHtmlElement(model.source, target)
        if (!node) throw new ToolError('invalid-target', '选区已不是完整的 HTML 元素，请重新拾取或编辑源码。')
        const before = model.source
        const edit = prepareHtmlSourceEdit(before, htmlElementCommand(node, mutation.input))
        if (!edit.ok) throw new ToolError('invalid-content', edit.message)
        if (edit.changed) {
          model = await applyPlanned({ type: 'markdown.replace', source: edit.source })
          sourceSplices.push(...edit.changes)
          for (let j = 0; j < finalTargets.length; j++) {
            const previous = finalTargets[j]
            if (sourceField(previous)) finalTargets[j] = mapAcknowledgedSourceTarget(previous, edit.changes, before, edit.source)
          }
        }
        finalTargets.push(edit.changed ? mapAcknowledgedRange(target, edit.changes) : target)
        continue
      }
      if (isSourceDocumentModel(model) && mutation.name === 'text.replace' && target.kind === 'html-author-field') {
        if (mutation.input.format === 'html') throw new ToolError('invalid-content', 'HTML 作者字段接受正文，不接受 HTML 标记')
        const beforeSource = model.source
        const { source, resources, splices, acknowledged } = prepareHtmlAuthorFieldEdit(model, target, mutation.input.content, owner => {
          if (owner.kind === 'source-asset' && snapshot.binding.kind !== 'untitled')
            throw new ToolError('invalid-target', `这处文字来自独立脚本 ${owner.path}，请在该文件的当前稿中修改。`)
          if (!this.canWrite(run, snapshot, owner)) throw new ToolError('not-authorized', '这处文字的程序数据超出当前写入范围。')
        })
        model = await applyPlanned({ type: 'markdown.replace', source, resources })
        sourceSplices.push(...splices)
        for (let j = 0; j < finalTargets.length; j++) {
          const previous = finalTargets[j]
          if (sourceField(previous)) finalTargets[j] = mapAcknowledgedSourceTarget(previous, splices, beforeSource, source)
        }
        finalTargets.push(acknowledged ?? recoverEditableTargetAfterReplacement(model, target, mutation.input.content) ?? target)
        continue
      }
      if (isSourceDocumentModel(model) && mutation.name === 'text.format' && target.kind === 'html-author-field')
        throw new ToolError('unsupported-operation', 'HTML 文字字段不提供会影响父元素的范围格式；本次未应用。请使用 HTML 元素样式编辑，或在独立原生文本框中设置范围格式。')
      if (mutation.name === 'text.replace' && target.kind === 'source-asset' && model.kind === 'text'
        && snapshot.binding.kind === 'untitled' && expectedDocument) {
        model = await applyPlanned({ type: 'markdown.replace', source: model.source,
          resources: replacePageSource(model.resources, target.path, mutation.input.content) })
        finalTargets.push(target)
        continue
      }
      if (!isSourceDocumentModel(model) || mutation.name !== 'text.replace' || target.kind !== 'markdown-range')
        throw new ToolError('unsupported-operation', '此文档工具不支持当前修改')
      const before = model.source
      const edit = applySourceEdits(before, { edits: [{ ...target, text: mutation.input.content }], html: isHtmlDocument(snapshot) })
      model = await applyPlanned({ type: 'markdown.replace', source: edit.source })
      for (const advisory of edit.advisories) advisories.push({ ...advisory, step: i + 1 })
      sourceSplices.push(...edit.changes)
      for (let j = 0; j < finalTargets.length; j++) {
        const previous = finalTargets[j]
        if (sourceField(previous)) finalTargets[j] = mapAcknowledgedSourceTarget(previous, edit.changes, before, edit.source)
      }
      finalTargets.push({ kind: 'markdown-range', ...edit.ranges[0]! })
      } catch (error) {
        const diagnostic = error instanceof z.ZodError ? compactToolInputError(error, mutation, { phase: 'planning' }) : this.error(error, mutation)
        if (diagnostic.kind !== 'error') throw error
        const details = diagnostic.data && typeof diagnostic.data === 'object' ? diagnostic.data : {}
        throw new ToolError(diagnostic.code, diagnostic.message, { ...details, operationIndex: i, tool: mutation.name,
          ...('target' in mutation.input ? { target: mutation.input.target } : 'path' in mutation.input ? { path: mutation.input.path } : {}),
          phase: 'planning', commit: 'not_committed' })
      }
    }
    const acknowledgedTargets = new Map<string, ToolTarget>()
    const aggregateMappings: NonNullable<import('../../shared/workbench/document').DocumentTextChanges['aggregateMappings']> = []
    for (const group of groups) if (group.target.kind === 'html-author-field' && !group.target.source && mutations[group.start]?.name === 'text.replace')
      acknowledgedTargets.set(documentDigest(group.target), finalTargets[group.start])
    for (const group of groups) if (group.target.kind === 'text-selection') {
      let next: Extract<ToolTarget, { kind: 'text-selection' }>
      const final = finalTargets[group.start]
      if (final?.kind === 'text-selection') next = final
      else {
        const fragments = group.target.fragments.map((fragment, index) => ({ ...fragment, target: finalTargets[group.start + index] as typeof fragment.target }))
        const nonempty = fragments.filter(fragment => fragment.target.from !== fragment.target.to)
        next = { kind: 'text-selection', fragments: (nonempty.length ? nonempty : fragments.slice(0, 1)).map((fragment, index) => index ? fragment : { target: fragment.target }) }
      }
      acknowledgedTargets.set(documentDigest(group.target), next)
      aggregateMappings.push({ before: group.target, after: next, sourceIndexes: group.sourceIndexes })
    }
    const affected = groups.map(({ start, target, handle }) => ({
      handle, original: mutations[start].input.target, target: acknowledgedTargets.get(documentDigest(target)) ?? finalTargets[start],
    }))
    return this.commitDocumentPlan(runId, operationId, requestDigest, snapshot, model, sourceSplices, affected,
      advisories, acknowledgedTargets, aggregateMappings)
  }

  private async commitDocumentPlan(runId: string, operationId: string, requestDigest: string, snapshot: DocumentSnapshot,
    model: DocumentModel, sourceSplices: SourceSplice[], targets: { handle: Handle; original?: string; target: ToolTarget }[],
    advisories: ToolAdvisory[], acknowledgedTargets = new Map<string, ToolTarget>(),
    aggregateMappings: NonNullable<import('../../shared/workbench/document').DocumentTextChanges['aggregateMappings']> = []): Promise<ToolResult> {
    const run = this.run(runId), session = this.registry.get(snapshot.documentId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止，修改未提交')
    const command: DocumentCommand = { type: 'markdown.replace', source: model.source, resources: model.resources }
    const result = await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, operationId, baseRevision: snapshot.revision,
      actor: run.grant.actor, runId, runLeaseId: this.operationLease(runId, operationId, snapshot.documentId), requestDigest,
      historyGroup: this.operationLeases.get(operationId)?.historyGroup,
      ...(sourceSplices.length || aggregateMappings.length ? { textChanges: { source: sourceSplices, flow: [], ...(aggregateMappings.length ? { aggregateMappings } : {}) } } : {}),
      mutation: { type: 'command', command } })
    const committed = result.status === 'applied' || result.status === 'unchanged' ? session.readRevision(result.revision) : undefined
    if (result.status === 'applied' && committed) {
      const before = result.beforeRevision === snapshot.revision ? snapshot : session.readRevision(result.beforeRevision)
      if (before) this.recordAppliedFootprints(runId, before, committed.model, result.revision, sourceSplices, acknowledgedTargets)
    }
    const affected: string[] = []
    if (committed) {
      for (const { target, handle, original } of targets) {
        // Deleted/moved intermediate targets are still affected. Do not turn their durable ACK into a failure.
        try {
          const refreshed = this.capture(runId, committed, target, handle.writable)
          affected.push(refreshed)
          if (run.contentTarget && handle === this.handles.get(run.contentTarget)) run.contentTarget = refreshed
        } catch {
          const fallback = original ?? run.contentTarget
          if (fallback) affected.push(fallback)
        }
      }
    }
    return { kind: 'document-operation', result, affected, ...(advisories.length ? { advisories } : {}) }
  }

  private readIdentity(runId: string, snapshot: DocumentSnapshot, target: ToolTarget) {
    return { runId, lease: this.runs.get(runId)?.documentLeases.get(snapshot.documentId) ?? runId, documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, target: documentDigest(target) }
  }

  private async read(runId: string, method: string, input: { target: string; state?: string | null; cursor?: string; offset?: number; limit?: number; detail?: 'semantic' | 'object'; query?: string | string[] }): Promise<ToolResult> {
    let handle = this.handle(runId, input.target)
    await this.options.prepareInput?.(handle.documentId)
    const snapshot = await this.registry.get(handle.documentId).drain()
    let target = this.resolve(handle, snapshot, false)
    if (input.state !== undefined) {
      if (!snapshot.model.resources.glx || target.kind !== 'course-surface' && target.kind !== 'course-instance')
        throw new ToolError('invalid-target', '展示状态需要页面或对象目标')
      const surfaceId = target.surfaceId
      const states = modelToProjectData(snapshot.model).canvas.states.filter(state => state.pageId === surfaceId)
      const exact = states.find(value => value.id === input.state)
      const matches = exact ? [exact] : states.filter(value => value.name === input.state)
      if (input.state !== null && matches.length !== 1) throw new ToolError('invalid-target', '展示状态不存在或同名，请从页面内容中选择')
      const original = this.handle(runId, this.refreshReadHandle(handle, snapshot, target))
      target = { ...target, stateId: input.state === null ? null : matches[0]!.id }
      handle = this.capturedHandle(runId, snapshot, target, original.writable && this.canWrite(this.run(runId), snapshot, target), original.readOnly)
    }
    const author = method === 'read' && input.detail !== 'object' ? documentAuthorSource(snapshot, target) : undefined
    const current = author?.source ?? (input.detail === 'object' ? readTarget(snapshot.model, target) : readSemanticTarget(snapshot.model, target))
    if (method === 'inspect') {
      const refreshed = this.refreshReadHandle(handle, snapshot, target)
      const refreshedHandle = this.handle(runId, refreshed)
      const advertised = this.run(runId).advertised
      const candidates = advertised?.definitions ?? await this.describe()
      const writable = refreshedHandle.writable
      return { kind: 'read', data: { target: refreshed, kind: target.kind, writable,
        tools: candidates.filter(tool => (tool.manual.targetKinds as readonly string[]).includes(target.kind) &&
          (tool.manual.group === 'read' || writable && !handle.readOnly)).map(tool => tool.name) } }
    }
    const content = method === 'listChildren' ? childTargets(snapshot.model, target) : typeof current === 'string' ? current : JSON.stringify(current)
    if (input.query !== undefined && typeof content === 'string') {
      const targetId = this.refreshReadHandle(handle, snapshot, target)
      return { kind: 'read', data: { target: targetId, query: input.query, version: sourceDocumentVersion(snapshot),
        ...(author ? { view: 'author' } : input.detail === 'object' ? { view: 'raw' } : {}),
        ...grepText(content, { query: input.query, limit: input.limit, offset: Math.min(input.offset ?? 0, content.length) }) } }
    }
    const digest = documentDigest(content)
    let offset = input.offset ?? 0
    if (input.cursor) {
      const cursor = this.cursors.get(input.cursor)
      const identity = this.readIdentity(runId, snapshot, target)
      if (!cursor || cursor.runId !== identity.runId || cursor.documentId !== identity.documentId || cursor.epoch !== identity.epoch
        || cursor.revision !== identity.revision || cursor.target !== identity.target || cursor.method !== method || cursor.digest !== digest) throw new ToolError('stale-cursor', 'cursor 无效或内容已改变；省略 cursor 从首页读取，续读使用该回执的 nextCursor')
      offset = cursor.offset
    }
    // Large page requests are served in chunks, not rejected after a paid model round.
    const end = typeof content === 'string'
      ? textPageEnd(content, offset, Math.min(input.limit ?? DEFAULT_READ_CHARS, 64_000))
      : Math.min(offset + Math.min(input.limit ?? 100, 1000), content.length)
    const refreshed = this.refreshReadHandle(handle, snapshot, target, method === 'read')
    const refreshedHandle = this.handle(runId, refreshed)
    if (method === 'read' && target.kind === 'document' && isSourceDocumentModel(snapshot.model) && typeof content === 'string') {
      const document = this.run(runId).sources.get(snapshot.documentId)?.document
      if (document?.epoch === snapshot.epoch && document.revision === snapshot.revision
        ? recordSourcePage(document, digest, offset, end, content.length)
        : offset === 0 && end === content.length) refreshedHandle.completeSource = true
    }
    let data: unknown
    if (typeof content === 'string') data = { target: refreshed, text: content.slice(offset, end), offset, total: content.length, truncated: end < content.length,
      ...(author && { view: 'author', version: sourceDocumentVersion(snapshot) }),
      ...(!offset && author?.authoring && { authoring: author.authoring }) }
    else data = content.slice(offset, end).map(child => {
      const writable = !refreshedHandle.readOnly && (refreshedHandle.writable && containsTarget(target, child.target, snapshot.model)
        || this.canWrite(this.run(runId), snapshot, child.target))
      return { target: this.capture(runId, snapshot, child.target, writable, refreshedHandle.readOnly), label: child.label, kind: child.target.kind }
    })
    if (method === 'read' && input.detail === 'object' && !offset && snapshot.model.resources.glx && target.kind === 'document') {
      data = { ...data as Record<string, unknown>, authoring: projectSummary(modelToProjectData(snapshot.model), snapshot.revision) }
    }
    if (end < content.length) {
      const nextCursor = `c${this.createId()}`
      this.cursors.set(nextCursor, { ...this.readIdentity(runId, snapshot, target), method, digest, offset: end })
      return { kind: 'read', data, nextCursor }
    }
    return { kind: 'read', data }
  }
}
