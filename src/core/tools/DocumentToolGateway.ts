import {prepareExistingObjectLayout,existingLayoutChanges,compileExistingObjectLayout,type ExistingLayoutRequest,type ExistingLayoutMeasurement} from '../course/existingObjectLayout'
import { componentSurfaces, componentContainers } from '../../shared/contracts/component-platform/project'
import { isNativeProjectFilename, nativeProjectStem } from '../../shared/nativeProjectFile'
import { isProgramTextField } from '../../shared/workbench/execution'
import { createProjectDefinitionDiscoveryEntries, type ComponentDiscoveryEntry } from '../../shared/componentDiscovery'
import { mapAcknowledgedComponentRange, mapAcknowledgedRange, type ComponentTextSplice, type SourceSplice } from './ToolReadCoverage'
import { HostToolCoordinator, hostTaskTargetContexts, hostImageSchemas, type imageInput, isHostToolName, type HostToolServices } from './HostToolServices'
import { nativeTaskDelivery, nativeAgentMessage } from './NativeTaskDelivery'
import { hostArtifactSaveSchema } from './HostArtifactTools'
import { executeViewCheck, viewCheckInputSchema, type ViewActionToolName } from './ViewActionTools'
import { htmlObservationAction } from './ViewObserveTools'
import { connectedOrdinaryTools, isOrdinaryTool, ordinaryToolEffect } from './ordinaryTools'
import { targetPatch, targetWrite, targetRead, type OrdinaryExternalCall } from './ordinaryInput'
import { textReplaceInputSchema } from './TextReplaceInput'
import { computeRunSchema, jobRef, ordinaryJobCall } from './ordinaryJobs'
import { isOrdinarySource, readOrdinarySource } from './ordinarySources'
import { executeOrdinaryProject, parseOrdinaryProjectInput } from './ordinaryProject'
import { applyTextPatches, matchTextPatches } from './textPatchMatch'
import type { ToolTargetResolver } from './ToolRegistration'
import type { HostImageInput, PrepareImageResourcePort } from './imageResource'
import type { EmbeddedOfficeSnapshot } from '../../shared/workbench/embeddedOffice'
import type { OfficeAgentEditContent, OfficeEditContent } from '../../shared/workbench/officeFiles'
import type { PrepareMediaResourcePort } from './mediaResource'
import type { AssetSource } from '../../shared/contracts/media-v1/types'
import type { ImageAssetResource } from './imageAssetMetadata'
import { z } from 'zod'
import { publicWriteToolResult } from './publicWriteReceipt'
import { compactToolInputError } from './ToolInputDiagnostic'
import { ToolError } from './ToolError'
import { componentContainerSchema, componentFrameSchema } from '../../shared/contracts/component-platform/schema'
import { isSourceDocumentModel, sourceDocumentVersion, type DocumentCommand, type DocumentDriver, type DocumentSnapshot, type DocumentModel } from '../../shared/workbench/document'
import type { ModelToolCall, PreparedToolImage, ToolDefinition, ToolGateway, ToolResult, ToolRunGrant, ToolTarget, ToolAdvisory } from '../../shared/workbench/tools'
import type { LocalToolRunIntent, LocalToolRunPreview } from '../../shared/workbench/toolPorts'
import type { DocumentSaveExpectedDocument } from '../../shared/workbench/documentSave'
import { DocumentRegistry } from '../documents/DocumentRegistry'
import { documentDigest } from '../documents/documentDigest'
import type { BatchMutationCall, InitialToolProfile, RunToolScope, ToolFamily } from './ToolCatalog'
import { viewObserveInputSchema, observationEntryState, observationSnapshotMatches } from '../../shared/workbench/viewObservation'
import { childTargets, containsTarget, courseAuthorFieldReadPaths, replaceCourseAuthorField, courseInstanceContext, courseInstanceScopeId, instanceWithinScope, courseInstanceTextTarget, mapMarkdownRange, readTarget, readSemanticTarget, targetFootprint, replaceCourseInstanceText, readCourseInstanceText, sliceCourseInstanceText, isCourseInstanceRange, readEditableTargetContent, editableReplacementFormat, recoverEditableTargetAfterReplacement, prepareHtmlAuthorFieldEdit, mapHtmlAuthorFieldTarget, planTextSelectionReplacement, mapExternalCourseTextTarget } from './ToolTargets'
import { courseInstancePropertyEdits, courseInstanceConversionEdits, courseInstanceDataAppearancePlan, courseFrameAdvisory, readCourseInstanceAppearance } from './courseInstanceEdits'
import { courseAuthorImageBinding, formatCourseInstanceText } from './ToolTargets'
import { formatMarkdownSource } from './textFormatting'
import { courseSettingsEdits, surfaceSettingsEdits } from '../course/courseSemanticEdits'
import type { courseConfigureInputSchema, objectUpdatePropertiesInputSchema } from './toolSchemas'
import { duplicateSurfaceEdits } from '../course/courseSurfaceStructure'
import { RECIPE_CATALOG, planCourseRecipeEdits } from '../course/courseRecipeEdits'
import { inspectCourseRemixSlots, inspectCourseTemplateFields, planCourseTemplateFieldEdits, planCourseStyleRemixEdits, planCourseProductivityEdits, type CourseTemplateField } from '../course/courseProductivityEdits'
import { planCourseTemplateTableEdits } from '../course/courseTemplateTable'
import { prepareCourseTeacherControllerEdits } from '../course/courseElementInsertion'
import { planCourseElementInsertion, CourseInsertionError } from '../course/courseElementInsertPlan'
import { prepareCourseFlowColumns } from '../course/courseFlowLayoutEdits'
import { courseGeometryEdits } from '../course/courseGeometryEdits'
import { prepareCourseGroup } from '../course/courseGroupEdits'
import { courseObjectRemovalEdits, courseObjectOrder, courseObjectOrderEdits, courseObjectMoveEdits, courseGlobalPlacementEdits, createCourseObjectPastePlanningBatch } from '../course/courseObjectEdits'
import { flowPlacementEdits, flowBodyLayoutEdits, flowReadingOrderEdits } from '../course/courseFlowEdits'
import { componentDataEdits, componentDataPropertyPaths, componentTableDataEdits, componentChartDataEdits } from '../course/componentDataEdits'
import { componentInputRuleEdits } from '../../components/input/authoring'
import { componentTextInteractionEdits } from '../course/componentTextInteractionEdits'
import { executeCourseLogicAuthoringCommand, replaceCourseNetworkDeclaration } from '../course/courseLogicAuthoringCommands'
import { courseAudioSettingsEdits, courseSoundEdits, courseSoundImportEdits } from '../course/courseMediaEdits'
import { interactionRules, remapComponentInteractionData, componentClickInteractionEdits, planComponentRuleChange } from '../../shared/componentInteractionData'
import { coursePresentationEdits } from './coursePresentationEdits'
import { isSpatialGraphScopedEdit, spatialGraphItem, spatialGraphDependencyPaths } from '../course/courseSpatialEdits'
import { courseTextAdvisories } from './courseTextAdvisories'
import { applyComponentOperation, captureComponentOperation, changedPresentationFrameFollowers, componentValueAt, presentationComponentEdits, componentFieldIdentityPaths } from '../drivers/courseV10Operations'
import { equalComponentValue } from '../../shared/componentValue'
import { imageDataSchema } from '../../components/image/data'
import type { ComponentEdit, ComponentExpectation, ComponentOperationBatch } from '../../shared/contracts/component-platform/operations'
import { componentDefinitionBuiltinKey, componentIsLocked, resolveComponentPresentation, containerChildIds, owningContainer, type ComponentContainer, type ComponentTarget } from '../../shared/contracts/component-platform/project'
import { prepareComponentImageApplication, prepareComponentMediaApplication } from './componentImageApplication'
import { authorSpotImageEdits } from '../components/authoring/componentAuthorEdits'
import { extractComponentLibraryApplication, prepareComponentLibraryApplication } from './componentLibraryApplication'
import { planCourseComponentPackageReplacement } from '../components/library/replacement'
import { assertComponentCommandWritable } from './componentCommandAuthority'
import { componentLibraryLocalContainer, type InsertLibraryOptions } from '../components/library'
import { isInteractionKind, normalizeInteractionInput, createInteractionComponentPackage, prepareInteractionComponentInsertion } from '../course/interactionComponentFactory'
import { courseInsertionFrame, placeCourseInsertionFrames } from '../course/courseInsertionGeometry'
import { professionalAuthoringExample } from '../course/professionalElementDefaults'
import { documentTextContentSchema, documentTextLength, plainDocumentText } from '../../shared/document/content'
import { flowInsertionSelection } from './ToolTargets'
import { documentReplacementEdits } from '../../shared/document/textInteraction'
import { skillReadInputSchema } from './SkillTools'
import { coursewarePlanningStage, profileSkillNames, selectedTaskSkill, skillCapabilityProfile, taskCapabilitySelectionSchema, type TaskCapabilitySelection } from '../../shared/workbench/taskCapabilities'
import { ComponentProjectFileCoordinator, componentProjectSettings, componentProjectFileSchemas, componentProjectFiles, prepareComponentProjectFileSource, componentProjectSurfaceId, componentFileContentSource, canonicalComponentFileEdits, type ComponentProjectSnapshot, type ComponentProjectFileInput, type ComponentProjectFile, type ComponentProjectFileScope } from '../projectFiles/componentPlatform'
import type { ContentApplyRequest, ContentApplyResult, ContentApplySource, ContentApplyIntent, ContentApplyDiagnostic, ContentApplyPlan, ContentApplyPlanOptions } from '../contentApply/planning/types'
import { readHtmlAuthoringRecords } from '../../shared/html/htmlAuthoringRecords'
import { htmlAuthorRead, htmlAuthorReadHint } from './htmlAuthorRead'
import { reconcileHtmlRewrite } from '../../shared/html/htmlRewrite'
import { replacePageSource } from '../../shared/html/pageSources'
import { htmlElementCommand, selectedHtmlElement } from '../../shared/html/htmlElementProperties'
import { isHtmlDocument } from '../../shared/workbench/htmlDocumentExport'
import { prepareHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { applyPageDraftStyle } from '../../shared/html/pageDraftStyle'
import { planAggregateMarkdownTextEdit } from '../../shared/document/aggregateTextEdit'
import type { SpatialViewportCapture } from '../../shared/workbench/spatialViewport'
import { courseInteractionRuleReference, type CourseAuthoringReference } from '../course/courseAuthoringReferences'
import type { ComponentProjectFileBatchItem } from '../projectFiles/componentPlatform/coordinator'
import { singleProgramInstance } from '../course/embeddedProgram'
import type { SavedWorkspaceRead, SavedWorkspaceReader } from '../projectFiles/componentPlatform/workspaceOriginal'
import { UnfulfilledNativeDeclarationError } from '../contentApply/planning/UnfulfilledNativeDeclarationError'
import { planCreationSceneLinks, type CreationLinkOperation } from './creationSceneLinks'
import type { CreationSceneLink } from '../../shared/workbench/creationWorkflow'
import { formalCreationScopeChanged } from './creationReviewScope'

interface Run {
  grant: ToolRunGrant
  inlineProgramFiles?: (html: string) => Promise<ReadonlyMap<string, Uint8Array>>
  readWorkbookAttachment?: (id: string) => Promise<{ snapshot: { name: string }; bytes: Uint8Array }>
  stopBarrier?: Promise<void>
  stopCleanup?: Promise<void>
  /** Temporary ranges of the existing Workflow check; no persisted lock owner. */
  creationReviews?: Map<string, Array<{ path: string; documentId: string; epoch: string; surfaceId: string; snapshot?: ComponentProjectSnapshot }>>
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
  courseAuthoring?: boolean
  currentCourseDocumentId?: string
  coeditBasis?: { documentId: string; revision: number; instanceId: string }
  currentHtmlDocumentId?: string
  currentObservationCarrier?: 'html' | 'course'
  currentDocumentId?: string
  contentTarget?: string
  contentReads: Map<string, { epoch: string; expected: Map<string, ComponentExpectation>; pending?: ComponentExpectation[];
    ranges?:Map<string,{target:Extract<ToolTarget,{kind:'course-instance'}>;footprint:string;conflicted?:boolean;historyConflict?:boolean}>;pendingRanges?:string[] }>
  documentEdits?: Set<string>
  advertised?: { messageOnly?: boolean; definitions: ToolDefinition[]; names: Set<string>; allowed: Set<string>; discoverable: string[];
    availableFamilies: { family: ToolFamily; description: string; count: number }[] }
  epochs: Map<string, string>
  documentLeases: Map<string, string>
  sources: Map<string, string>
  rangeFootprints: Map<string, string>
  componentSubtrees: Map<string, ReadonlySet<string>>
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
  /** Only an uninterrupted canonical undo/redo sequence can restore this acknowledged target. */
  historyConflict?: boolean
  /** A conflict may still have an exact current range for an explicit reread. */
  recoveryTarget?: ToolTarget
  templateFields?: ReadonlyMap<string, CourseTemplateField>
  remixSlots?: ReturnType<typeof inspectCourseRemixSlots>['slots']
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
    return htmlAuthorRead(snapshot.model.source, true)
}
interface ImageApplicationCapture { runId: string; operationId: string; requestDigest: string; snapshot: ComponentProjectSnapshot;
  target: Extract<ToolTarget, { kind: 'course-surface' | 'course-instance' }>; mode: 'insert' | 'replace'; handle: Handle; result?: ToolResult }
/** Current Session facts are distinct from a historical save/export receipt. */
export function documentSnapshotFacts(snapshot: DocumentSnapshot) {
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, dirty: snapshot.dirty,
    kind: snapshot.model.kind, ...(snapshot.binding.kind === 'file' ? { path: snapshot.binding.path } : { suggestedName: snapshot.binding.suggestedName }) }
}
function sourceField(target: ToolTarget): boolean { return target.kind === 'text-selection' ? target.fragments.every(fragment => sourceField(fragment.target)) : target.kind === 'markdown-range' || target.kind === 'html-author-field' && Boolean(target.source) }
function componentRange(target: ToolTarget): boolean { return target.kind === 'course-instance' && Boolean(target.authorField) || isCourseInstanceRange(target) || target.kind === 'text-selection' && target.fragments.some(fragment => isCourseInstanceRange(fragment.target)) }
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
function mapAcknowledgedComponentTarget(target: ToolTarget, edits: readonly ComponentTextSplice[], model: DocumentModel): ToolTarget {
  if (target.kind === 'text-selection') return { ...target, fragments: target.fragments.map(fragment => ({ ...fragment,
    target: mapAcknowledgedComponentTarget(fragment.target, edits, model) as typeof fragment.target })) }
  // An observed whole object stays a whole object. Only an already-scoped text
  // field can follow the table owner's text/content representation change.
  if (target.kind !== 'course-instance' || !target.dataPath) return target
  const field = courseInstanceTextTarget(model, target)
  if (!isCourseInstanceRange(field)) return field
  const semanticEdits = edits.map(edit => ({ ...edit, dataPath: courseInstanceTextTarget(model,
    { kind: 'course-instance', ...edit }).dataPath! }))
  return mapAcknowledgedComponentRange(field, semanticEdits)
}

/** A conservative upper bound on kinds reachable under the frozen grant. Gateway still checks every concrete target. */
function writableKinds(model: DocumentModel, writable: readonly ToolTarget[]): ToolTarget['kind'][] {
  const kinds = new Set<ToolTarget['kind']>()
  for (const target of writable) {
    kinds.add(target.kind)
    if (target.kind === 'text-selection') for (const fragment of target.fragments) kinds.add(fragment.target.kind)
    if (target.kind === 'document') {
      if (isSourceDocumentModel(model)) { kinds.add('markdown-range'); kinds.add('html-author-field') }
      else if (model.kind === 'course-v10') kinds.add('course-instance')
    }
    if (model.kind === 'course-v10' && target.kind === 'course-surface') kinds.add('course-instance')
  }
  return [...kinds]
}

export interface DocumentToolGatewayOptions { prepareImage?: PrepareImageResourcePort; prepareMedia?: PrepareMediaResourcePort; services?: HostToolServices;
  embeddedWorkbook?: import('../course/embeddedWorkbook').WorkbookRunner
  embeddedProgram?: import('../../shared/workbench/embeddedProgramFiles').EmbeddedProgramRunner
  embeddedOffice?: import('../course/embeddedOffice').OfficeRunner
  resolveEmbeddedOfficeEdit?(input: OfficeAgentEditContent, snapshot: EmbeddedOfficeSnapshot,
    readImage: (source: string) => Promise<HostImageInput | null>): Promise<OfficeEditContent>
  renderOffice?: import('../course/embeddedOffice').OfficeRenderer
  renderDesign?: import('../course/embeddedDesignFields').DesignRenderer
  /** Main's existing read path owner canonicalizes a physical path; virtual project paths stay in their owner. */
  resolveFilePath?(from: string, fileAccess: ToolRunGrant['fileAccess'], runId: string): Promise<string>
  openHtmlPreview?(filename: string, fileAccess: ToolRunGrant['fileAccess'], runId: string, operationId: string): Promise<{ documentId: string; writable: boolean }>
  readRunTextFile?(from: string, fileAccess: ToolRunGrant['fileAccess'], runId: string): Promise<string>
  prepareSpatialViewport?(documentId: string, surfaceId: string): Promise<SpatialViewportCapture>
  measureExistingLayout?(request:ExistingLayoutRequest):Promise<readonly ExistingLayoutMeasurement[]>
  prepareInput?(documentId: string): Promise<void>
  componentContent?: {
    plan?(input: { baseline: ComponentProjectSnapshot; request: ContentApplyRequest }, options?: ContentApplyPlanOptions): Promise<ContentApplyPlan>
    verifyDiagnostic?(snapshot: ComponentProjectSnapshot, diagnostic: Pick<ContentApplyDiagnostic, 'code' | 'instanceId' | 'reference'>): Promise<{
      state: 'resolved' | 'unresolved' | 'unknown'; code: string; instanceId?: string; reference?: string; assetId?: string; reason: string }>
    apply(input: { baseline: ComponentProjectSnapshot; request: ContentApplyRequest; operationId: string; requestDigest: string; runId: string; runLeaseId: string; actor: ToolRunGrant['actor']; readExpectations?: ComponentExpectation[]; assertActive(): void }): Promise<ContentApplyResult>
    source(from: string, fileAccess: ToolRunGrant['fileAccess'], sourceHtml?: string, sharedCss?: string): Promise<ComponentProjectFileInput>
    savedWorkspaceSource?(input: SavedWorkspaceRead, access: NonNullable<ToolRunGrant['fileAccess']>,
      binding: DocumentSnapshot['binding']): ReturnType<SavedWorkspaceReader>
    presentationScript?(from: string, fileAccess: ToolRunGrant['fileAccess']): Promise<{ markdown: string; directory: string }>
    inlinePage?(assetBase: string, content: string, fileAccess: ToolRunGrant['fileAccess']): Promise<ComponentProjectFileInput>
    prepareSource?(input: ComponentProjectFileInput, file: ComponentProjectFile, intent: ContentApplyIntent,
      resources?: { readImage(source: string): Promise<HostImageInput | null> }): Promise<ContentApplySource>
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
  private readonly mutationCaptures = new WeakMap<object, { runId: string; digest: string; handles: Promise<Handle[]>; references: Map<string, CourseAuthoringReference> }>()

  private readonly hostTools: HostToolCoordinator
  private readonly componentProjectFiles: ComponentProjectFileCoordinator

  async currentDocumentFacts(runId: string) {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    return Promise.all(run.grant.documents.map(async document => {
      const snapshot = await this.registry.get(document.documentId).drain()
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      this.authorizeDocument(run, snapshot)
      return { ...documentSnapshotFacts(snapshot), target: this.capture(runId, snapshot, { kind: 'document' }, this.canWrite(run, snapshot, { kind: 'document' })) }
    }))
  }

  constructor(private readonly registry: DocumentRegistry, private readonly drivers: readonly DocumentDriver[], private readonly createId: () => string, private readonly options: DocumentToolGatewayOptions = {}) {
    this.hostServicesConfigured = options.services !== undefined
    this.hostTools = new HostToolCoordinator(options.services ?? {}, registry, {
      currentComputeProject: async runId => {
        const current = await this.componentProjectDocument(runId, undefined, 'read')
        return this.issueTarget(runId, current.documentId, { kind: 'document' }, { observed: current })
      },
      resolveComputeProject: async (runId, project) => {
        const { snapshot, target } = await this.resolveEditSnapshot(runId, project)
        return { target, model: snapshot.model, member: path =>
          target.kind === 'document' && snapshot.model.kind === 'course-v10'
            ? this.componentProjectFiles.computeMember(runId, snapshot as ComponentProjectSnapshot, path) : undefined }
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
      projectDiscovery: runId => this.projectDiscovery(runId),
      taskTargetContext: (runId, target, resumeContext) => this.taskTargetContext(runId, target, resumeContext),
      prepareNativeDocument: (runId, target, hostTaskTargets) => this.prepareNativeDocument(runId, target, hostTaskTargets),
      prepareTaskTargetInputs: (runId, target, resumeContext, sources) => this.componentProjectFiles.prepareTaskTargetInputs(runId, target, resumeContext, sources),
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
    this.componentProjectFiles = new ComponentProjectFileCoordinator({
      computeBasis: (runId, jobId, member) => this.hostTools.computeBasis(runId, jobId, member),
      embeddedWorkbook: options.embeddedWorkbook,
      embeddedProgram: options.embeddedProgram,
      embeddedOffice: options.embeddedOffice,
      resolveEmbeddedOfficeEdit: options.resolveEmbeddedOfficeEdit ? (runId, input, snapshot) =>
        options.resolveEmbeddedOfficeEdit!(input, snapshot, source => this.hostTools.readImageReference(runId, source)) : undefined,
      renderOffice: options.renderOffice,
      renderDesign: options.renderDesign,
      savedWorkspaceReader: (runId, current) => {
        const run = this.run(runId), access = run.grant.fileAccess
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        if (access?.permission === 'read-only' || !this.canWrite(run, current, { kind: 'document' }))
          throw new ToolError('not-authorized', '工作空间关联需要当前工程的整件写权限。')
        // Pause and unlink are metadata edits. Only adopting a source needs disk authority.
        return async request => {
          if (!access?.workspaceRoot) throw new ToolError('not-authorized', '请在工程所在工作空间中关联已保存的文件。')
          const read = options.componentContent?.savedWorkspaceSource
          if (!read) throw new ToolError('service-unavailable', '当前宿主无法读取工作空间原件。')
          const result = await read(request, access, current.binding)
          if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
          const identity = this.registry.get(current.documentId).readIdentity()
          if (identity.epoch !== current.epoch || identity.binding.kind !== current.binding.kind ||
            (identity.binding.kind === 'file' && current.binding.kind === 'file' && identity.binding.path !== current.binding.path))
            throw new ToolError('project-changed', '工程位置已改变，请重新读取后再关联。')
          return result
        }
      },
      document: (runId, selector, access) => this.componentProjectDocument(runId, selector, access, true),
      coeditRevision: (runId, documentId) => {
        const basis = this.run(runId).coeditBasis
        return basis?.documentId === documentId ? basis.revision : undefined
      },
      committedRevision: (basis, revision) => {
        const snapshot = this.registry.get(basis.documentId).readRevision(revision)
        return snapshot?.epoch === basis.epoch && snapshot.model.kind === 'course-v10' ? snapshot as ComponentProjectSnapshot : undefined
      },
      currentTarget: runId => this.run(runId).contentTarget,
      rebaseTarget: (runId, context) => this.rebaseTaskTargetContext(runId, context),
      scope: (runId, selector, snapshot) => this.componentProjectScope(runId, selector, snapshot),
      target: (runId, snapshot, file, selector) => {
        const owner = file.target
        if (!owner || owner.kind === 'container' && owner.container.kind !== 'surface' && owner.container.kind !== 'instance') return undefined
        const readOnly = selector && this.handles.has(selector) ? this.handle(runId, selector).readOnly : undefined
        return this.prepareObservedTarget(runId, snapshot, this.componentAssetPlacement(snapshot, file).target, readOnly)
      },
      didRead: (runId, snapshot, file) => {
        const run = this.run(runId)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        const current = this.registry.get(snapshot.documentId).readIdentity()
        this.authorizeDocument(run, current)
        if (current.epoch !== snapshot.epoch) throw new ToolError('stale-epoch', '文件观察所属文档会话已改变')
        // The program's exact source is already captured by the file owner.
        // A second whole-instance data footprint would block disjoint edits.
        if (run.coeditBasis?.documentId === snapshot.documentId && file.kind === 'html' && file.target?.kind === 'instance'
          && file.target.instanceId === run.coeditBasis.instanceId) return
        if (file.target?.kind === 'instance' && (file.kind === 'data' || file.kind === 'html'))
          this.recordContentRead(runId, snapshot, this.componentAssetPlacement(snapshot, file).target)
      },
      apply: (runId, operationId, requestDigest, baseline, request) => this.applyComponentContentOperation(runId, operationId, requestDigest, baseline, request),
      applyBatch: (runId, operationId, requestDigest, operations) => this.applyComponentContentBatch(runId, operationId, requestDigest, operations),
      settings: async (runId, snapshot, settings) => {
        const prepared = await this.prepareSettingsBackground(runId, settings.background)
        return [...prepared.resources, ...courseSettingsEdits(snapshot.model.project, { ...settings, background: prepared.background })]
      },
      source: async (runId, from, snapshot, sourceHtml, sharedCss) => {
        const run = this.run(runId), port = this.options.componentContent
        if (run.stopped || !port) throw new ToolError('service-unavailable', '内容源服务不可用')
        if (this.images.has(from) || this.hostTools.isImageSource(from)) {
          const file = await this.readImageResource(runId, snapshot.documentId, from)
          return { filename: file.filename, bytes: file.bytes }
        }
        const result = await this.readComponentSource(runId, from, sourceHtml, sharedCss)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        return result
      },
      presentationScript: async (runId, from) => {
        const run = this.run(runId), read = this.options.componentContent?.presentationScript
        if (!read) throw new ToolError('service-unavailable', '当前宿主无法读取呈现脚本。')
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        const result = await read(from, run.grant.fileAccess)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        return result
      },
      inlinePage: async (runId, assetBase, content) => {
        const run = this.run(runId), port = this.options.componentContent
        if (!port?.inlinePage) throw new ToolError('service-unavailable', '当前宿主无法读取内联页面的素材目录。')
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        const result = await port.inlinePage(assetBase, content, run.grant.fileAccess)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        return result
      },
      inlineProgramFiles: async (runId, html) => {
        const run = this.run(runId)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        const files = await run.inlineProgramFiles?.(html)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        return files
      },
      workbookAttachment: async (runId, id) => {
        const run = this.run(runId)
        if (run.stopped || !run.grant.materialIds?.includes(id) || !run.readWorkbookAttachment)
          throw new ToolError('not-authorized', '请选择本次委托已提供的 Excel 附件。')
        const { snapshot, bytes } = await run.readWorkbookAttachment(id)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        if (!/\.xlsx$/i.test(snapshot.name)) throw new Error('请选择 XLSX 工作簿原件。')
        return { name: snapshot.name, bytes }
      },
      prepareSource: this.options.componentContent?.prepareSource ? (input, file, intent, runId) => this.options.componentContent!.prepareSource!(input, file, intent,
        { readImage: source => this.hostTools.readImageReference(runId, source) }) : undefined,
      spatialViewport: async (runId, snapshot, surfaceId) => {
        const run = this.run(runId)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        if (!this.options.prepareSpatialViewport) throw new ToolError('service-unavailable', '当前宿主没有空间视口')
        const captured = await this.options.prepareSpatialViewport(snapshot.documentId, surfaceId)
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        if (captured.documentId !== snapshot.documentId || captured.epoch !== snapshot.epoch || captured.surfaceId !== surfaceId)
          throw new ToolError('stale-epoch', '空间视口不属于当前文档页面')
        return captured.pose
      },
    })
  }

  private async readComponentSource(runId: string, from: string, sourceHtml?: string, sharedCss?: string): Promise<ComponentProjectFileInput> {
    const run = this.run(runId), port = this.options.componentContent
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (!port) throw new ToolError('service-unavailable', '内容源服务不可用')
    const group = await this.hostTools.readArtifactGroup(runId, from)
    const input = group ?? await port.source(from, run.grant.fileAccess, sourceHtml, sharedCss)
    if (group && sharedCss && group.text !== undefined && /\.html?$/i.test(group.filename))
      input.text = applyPageDraftStyle(group.text, sharedCss)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    return input
  }

  /** Desktop imports share the content service and Session writer with project.apply. */
  applyComponentContent(runId: string, callId: string, baseline: ComponentProjectSnapshot, request: ContentApplyRequest): Promise<ContentApplyResult> {
    const input = 'source' in request && request.source.kind === 'html' && request.source.siblingFiles
      ? { ...request, source: { ...request.source, siblingFiles: [...request.source.siblingFiles] } } : request
    return this.applyComponentContentOperation(runId, this.operationIdentity(runId, callId),
      documentDigest({ documentId: baseline.documentId, epoch: baseline.epoch, revision: baseline.revision, request: input }), baseline, request)
  }

  private async applyComponentContentOperation(runId: string, operationId: string, requestDigest: string,
    baseline: ComponentProjectSnapshot, request: ContentApplyRequest): Promise<ContentApplyResult> {
    const run = this.run(runId), port = this.options.componentContent
    this.captureOperationLeases(runId, operationId)
    const runLeaseId = this.operationLease(runId, operationId, baseline.documentId)
    if (!port) throw new ToolError('service-unavailable', '组件内容应用服务尚未接入')
    const graphScopes = request.intent === 'canonical' && request.edits.length === 1
      ? run.grant.documents.find(document => document.documentId === baseline.documentId)?.writable.filter(
        (target): target is Extract<ToolTarget, { kind: 'spatial-graph' }> => target.kind === 'spatial-graph'
          && isSpatialGraphScopedEdit(baseline.model.project, target, request.edits[0])) ?? [] : []
    const assertActive = () => {
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      this.assertNativeDocumentAuthority(run.grant)
      const session = this.registry.get(baseline.documentId), identity = session.readIdentity()
      this.authorizeDocument(run, identity)
      if (identity.epoch !== baseline.epoch) throw new ToolError('not-authorized', '工程身份已变化')
      if (run.grant.documents.find(document => document.documentId === baseline.documentId)?.writable.some(target => target.kind === 'document')) return
      // Scoped grants still need current professional facts to prove their containment.
      const current = session.read()
      if (!this.canWrite(run, current, { kind: 'document' })) {
        const project = current.model.kind === 'course-v10' ? current.model.project : null
        const contentTarget = project ? this.componentContentTarget(current as ComponentProjectSnapshot, request) : undefined
        const contentWritable = contentTarget && this.canWrite(run, current, contentTarget)
        if (!project || !contentWritable && !graphScopes.some(scope => {
          try { spatialGraphItem(project, scope); return this.canWrite(run, current, scope) }
          catch { return false }
        })) throw new ToolError('not-authorized', '工程修改不属于当前冻结的写入范围')
      }
    }
    assertActive()
    const latest = this.registry.get(baseline.documentId).read()
    const target = this.componentContentTarget(baseline, request)
    const dependencyPaths = request.intent === 'canonical'
      ? captureComponentOperation(baseline.model.project, request.edits, request.readPaths).expected.map(value => value.path)
      : target ? this.contentTargetPaths(target) ?? [] : []
    const readExpectations = this.contentReadExpectations(runId, latest, dependencyPaths)
    if (request.intent === 'canonical' && request.edits[0]?.type === 'spatial.set') {
      const edit = request.edits[0]
      const project = baseline.model.project, instance = project.instances[edit.surfaceId]
      const proposed = { ...project, instances: { ...project.instances,
        [instance.id]: { ...instance, container: { ...instance.container!, spatial: edit.spatial } } } }
      for (const scope of graphScopes) for (const path of spatialGraphDependencyPaths(proposed, scope))
        readExpectations.push({ path, ...componentValueAt(baseline.model.project, path) })
    }
    const unwatch = this.registry.get(baseline.documentId).subscribeCommits(({ operation, result, before, after }) => {
      if (operation.runId !== runId || operation.operationId !== operationId || operation.epoch !== baseline.epoch
        || result.status !== 'applied' || operation.mutation.type !== 'command'
        || operation.mutation.command.type !== 'component-platform.apply') return
      this.recordAppliedFootprints(runId, { ...baseline, revision: result.beforeRevision, model: before }, after, result.revision, [], [])
    })
    try {
      return await port.apply({ runId, runLeaseId, operationId, requestDigest, baseline, request, actor: run.grant.actor, readExpectations, assertActive })
    } finally { unwatch() }
  }

  /** File preparation stays with its owner; all usable plans share one Session command. */
  private async applyComponentContentBatch(runId: string, operationId: string, requestDigest: string,
    operations: ComponentProjectFileBatchItem[]): Promise<ContentApplyResult[]> {
    const run = this.run(runId), port = this.options.componentContent
    if (!port?.plan) throw new ToolError('service-unavailable', '当前宿主没有组件内容规划服务')
    const documentId = operations[0]!.baseline.documentId, session = this.registry.get(documentId)
    const strict = operations.find(item => item.requireBaselineRevision)?.baseline
    const current = await session.drain()
    if (current.model.kind !== 'course-v10') throw new ToolError('unsupported-document', '工程格式已变化')
    const assertActive = () => {
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止，修改未提交')
      const snapshot = session.read()
      this.authorizeDocument(run, snapshot)
      if (strict) this.assertExpectedMutationDocument(snapshot, strict)
      if (operations.some(item => item.baseline.documentId !== documentId || item.baseline.epoch !== snapshot.epoch))
        throw new ToolError('cross-document-batch', '同批工程内容需要属于同一正式工程和会话')
      if (snapshot.model.kind !== 'course-v10') throw new ToolError('unsupported-document', '工程格式已变化')
      if (this.canWrite(run, snapshot, { kind: 'document' })) return
      for (const item of operations) {
        if (item.candidateTarget) continue // The real candidate command is checked after preparation.
        const target = this.componentContentTarget(snapshot as ComponentProjectSnapshot, item.request)
        if (!target || !this.canWrite(run, snapshot, target)) throw new ToolError('not-authorized', '同批工程修改超出当前授权目标')
      }
    }
    assertActive()
    this.captureOperationLeases(runId, operationId)
    const driver = this.drivers.find(value => value.kind === 'course-v10')!
    let model: DocumentModel = current.model
    const edits: ComponentEdit[] = [], expected = new Map<string, ComponentExpectation>()
    const results: ContentApplyResult[] = [], usable: number[] = []
    for (const [index, operation] of operations.entries()) {
      assertActive()
      try {
        const prepared = (edits.length || operation.candidateTarget) && operation.reprepare ? await operation.reprepare({ ...current, model: model as ComponentProjectSnapshot['model'] }) : operation
        const plan = await port.plan(prepared, { deferTextRelationships: true })
        assertActive()
        if (model.kind !== 'course-v10') throw new Error('工程格式已变化')
        // Candidate application may follow earlier edits; the original observed expectations remain below.
        const command = captureComponentOperation(model.project, plan.command.edits, [], { deferTextRelationships: true })
        assertComponentCommandWritable(current.model.project, { ...command, edits: [...edits, ...command.edits] }, target => this.canWrite(run, current, target))
        // File batches retain usable siblings when a local professional-data candidate is invalid.
        model = await driver.apply(model, command)
        for (const item of operation.candidateTarget ? [] : plan.command.expected) if (!expected.has(JSON.stringify(item.path))) expected.set(JSON.stringify(item.path), item)
        edits.push(...command.edits); usable.push(index)
        operation.acknowledge?.(plan.command)
        results.push({ commit: 'not_committed', usability: plan.usability, delivery: 'not_requested', input: operation.request,
          insertedIds: plan.insertedIds, diagnostics: plan.diagnostics })
      } catch (error) {
        assertActive()
        results.push({ commit: 'not_committed', usability: 'unusable', delivery: 'not_requested', input: operation.request, insertedIds: [],
          diagnostics: [error instanceof UnfulfilledNativeDeclarationError ? error.diagnostic
            : { level: 'error', code: 'content-apply-unresolved', message: error instanceof Error ? error.message : String(error), repairable: true }] })
        // A complete program root and its admitted source form one authoring change.
        // An explicit native request is also required, not an opaque placeholder.
        // Ordinary file batches still preserve independently usable siblings.
        if (operation.required || error instanceof UnfulfilledNativeDeclarationError) {
          const failure = { level: 'error' as const, code: 'required-operation-failed', message: '必要项失败，本候选链全部未提交；只修复失败项后再提交。', repairable: true }
          return operations.map((item, position) => ({ ...(results[position] ?? { input: item.request, delivery: 'not_requested' as const, diagnostics: [] }),
            commit: 'not_committed' as const, usability: 'unusable' as const, insertedIds: [], diagnostics: [...(results[position]?.diagnostics ?? []), failure] }))
        }
      }
    }
    if (!usable.length) return results
    const combined: ComponentEdit[] = [], fileOwners = new Map<string, number>()
    for (const edit of edits) {
      if (edit.type !== 'component.files.set') { combined.push(edit); continue }
      const ownerKey = (ownerId: string) => `${JSON.stringify(edit.sourceScope ?? null)}\u0000${ownerId}`
      const earlier = fileOwners.get(ownerKey(edit.ownerId))
      if (earlier !== undefined) {
        const original = combined[earlier] as Extract<ComponentEdit, { type: 'component.files.set' }>
        // The candidate already checked the sequential bytes. Commit the final owner file set against its first observed bytes.
        combined[earlier] = { ...original, files: edit.files }
        if (edit.forkOwnerId) fileOwners.set(ownerKey(edit.forkOwnerId), earlier)
      } else {
        fileOwners.set(ownerKey(edit.ownerId), combined.length)
        if (edit.forkOwnerId) fileOwners.set(ownerKey(edit.forkOwnerId), combined.length)
        combined.push(edit)
      }
    }
    const command = captureComponentOperation(current.model.project, combined)
    assertComponentCommandWritable(current.model.project, command, target => this.canWrite(run, current, target))
    // As in single-file dispatch, both the actual plan and its additional
    // read dependencies must hold, even when they mention the same path.
    command.expected = [...new Map([...command.expected, ...expected.values()].map(item => [JSON.stringify(item.path), item])).values()]
    command.expected.push(...this.contentReadExpectations(runId, current, command.expected.map(item => item.path)))
    model = await driver.apply(current.model, command)
    assertActive()
    const committing = session.read()
    if (committing.model.kind !== 'course-v10') throw new ToolError('unsupported-document', '工程格式已变化')
    assertComponentCommandWritable(committing.model.project, command, target => this.canWrite(run, committing, target))
    let receipt: Awaited<ReturnType<typeof session.execute>>
    try {
      receipt = await session.execute({ documentId, epoch: current.epoch, baseRevision: current.revision, operationId, requestDigest,
        actor: run.grant.actor, runId, runLeaseId: this.operationLease(runId, operationId, documentId), mutation: { type: 'command', command } },
      { rebaseComponentExpectations: !strict })
    } catch (error) {
      // A failed transport cannot disprove a commit, so leave the original operation for settlement.
      for (const index of usable) results[index] = { ...results[index]!, commit: 'unknown',
        usability: ['partial', 'unusable'].includes(results[index]!.usability) ? results[index]!.usability : 'unverified', insertedIds: [],
        diagnostics: [...results[index]!.diagnostics, { level: 'error', code: 'content-dispatch-failed',
          message: error instanceof Error ? error.message : String(error), repairable: true }] }
      return results
    }
    const committed = receipt.status === 'applied' || receipt.status === 'unchanged'
    if (receipt.status === 'applied') {
      const before = session.readRevision(receipt.beforeRevision)
      const after = session.readRevision(receipt.revision)
      if (before && after) this.recordAppliedFootprints(runId, before, after.model, receipt.revision, [], [])
    }
    for (const index of usable) results[index] = { ...results[index]!, receipt,
      commit: receipt.status === 'applied' ? 'committed' : receipt.status === 'unchanged' ? 'unchanged' : 'not_committed',
      usability: committed ? results[index]!.usability : 'unusable', insertedIds: committed ? results[index]!.insertedIds : [],
      diagnostics: 'code' in receipt ? [...results[index]!.diagnostics, { level: 'error', code: receipt.code, message: receipt.message, repairable: true }]
        : results[index]!.diagnostics }
    return results
  }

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
    const run = this.run(runId), snapshots = new Map<string, ComponentProjectSnapshot>()
    this.assertNativeDocumentAuthority(run.grant)
    const prepared: Array<{ context: Record<string, any>; sources: []; snapshot: ComponentProjectSnapshot }> = []
    for (const [path, raw] of contexts) {
      const context = z.object({ documentId: z.string().min(1), epoch: z.string().min(1),
        target: z.object({ kind: z.literal('container'), container: z.object({ kind: z.literal('surface'), surfaceId: z.string().min(1) }) }),
      }).passthrough().parse(raw)
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      let snapshot = snapshots.get(context.documentId)
      if (!snapshot) {
        const current = await this.registry.get(context.documentId).drain()
        if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
        this.authorizeDocument(run, current)
        if (current.model.kind !== 'course-v10' || current.epoch !== context.epoch) throw new ToolError('stale-epoch', '原生产工程身份已变化')
        snapshot = current as ComponentProjectSnapshot; snapshots.set(context.documentId, snapshot)
      }
      if (snapshot.epoch !== context.epoch) throw new ToolError('stale-epoch', '原生产工程身份已变化')
      this.assertNativeDocumentAuthority(run.grant)
      const state = context.editingContext as { surfaceId?: string; stateId?: string } | undefined
      const target: ToolTarget = { kind: 'course-surface', surfaceId: context.target.container.surfaceId,
        ...(state?.surfaceId === context.target.container.surfaceId && state.stateId ? { stateId: state.stateId } : {}) }
      readTarget(snapshot.model, target)
      if (!run.authorizedTargets.get(snapshot.documentId)?.some(allowed => containsTarget(allowed, target, snapshot.model)))
        throw new ToolError('not-authorized', '原生产页面已离开当前任务范围')
      prepared.push({ context: { ...context, storage: 'document', path, revision: snapshot.revision }, sources: [], snapshot })
    }
    return prepared
  }

  async holdCreationReview(runId: string, key: string, contexts: ReadonlyMap<string, unknown>) {
    const run = this.run(runId)
    const ranges = [...contexts].map(([path, raw]) => {
      const value = raw as { documentId: string; epoch: string; target: { container: { surfaceId: string } } }
      return { path, documentId: value.documentId, epoch: value.epoch, surfaceId: value.target.container.surfaceId }
    })
    ;(run.creationReviews ??= new Map()).set(key, ranges)
    for (const range of ranges) this.projectHumanEditingAuthority(range.documentId)
    try {
      const prepared = await this.readCreationTargets(runId, contexts)
      if (run.stopped || run.creationReviews.get(key) !== ranges
        || ranges.some(range => run.epochs.get(range.documentId) !== range.epoch))
        throw new ToolError('run-stopped', '检查准备期间原任务范围已结束')
      run.creationReviews.set(key, ranges.map((range, index) => ({ ...range, snapshot: prepared[index]!.snapshot })))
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
      && observation.source === 'isolated-published' && observationSnapshotMatches(scope.snapshot, observation.identity, scope.snapshot.model.project.id)
  }

  /** Main settlement query: old receipts stay immutable; only current author bytes can resolve their diagnostics. */
  async verifyContentDiagnostics(runId: string, documentId: string,
    diagnostics: readonly Pick<ContentApplyDiagnostic, 'code' | 'instanceId' | 'reference'>[]) {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const snapshot = await this.registry.get(documentId).drain()
    this.authorizeDocument(run, snapshot)
    if (snapshot.model.kind !== 'course-v10') throw new ToolError('unsupported-document', '当前文档不是可复核的课件')
    const verify = this.options.componentContent?.verifyDiagnostic
    const results = await Promise.all(diagnostics.map(diagnostic => verify
      ? verify(snapshot as ComponentProjectSnapshot, diagnostic)
      : Promise.resolve({ ...diagnostic, state: 'unknown' as const, reason: '当前宿主尚未配置此诊断的实际结果复核' })))
    const current = this.registry.get(documentId).read()
    this.authorizeDocument(run, current)
    return { documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      current: !run.stopped && current.epoch === snapshot.epoch && current.revision === snapshot.revision, results }
  }

  ordinaryTools(options?: { external?: boolean }) {
    const support = this.hostTools.supportContext()
    return connectedOrdinaryTools(options?.external ? support : {}).filter(({ name }) => {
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
    const support = { ...this.hostTools.supportContext(), componentContent: !!this.options.componentContent }
    return describeTools(names).filter(tool => toolRegistration(tool.name)?.supports(support))
  }

  setInitialToolProfile(runId: string, profile: InitialToolProfile, selection?: TaskCapabilitySelection): void {
    const run = this.run(runId)
    const taskCapabilities = selection ? taskCapabilitySelectionSchema.parse(selection) : undefined
    if (taskCapabilities && coursewarePlanningStage(taskCapabilities)) {
      profile = 'general'
      taskCapabilities.capabilityProfile = 'general'
    }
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
    const production = parsed.success && parsed.data.skill === 'orchestrate-courseware' && parsed.data.path === 'references/production.md'
    if (result.kind === 'read' && parsed.success && (parsed.data.path === 'SKILL.md' || production)) {
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止；未继续披露 Skill 能力')
      run.loadedSkills ??= new Set()
      run.loadedSkills.add(parsed.data.skill)
      if (skillCapabilityProfile(parsed.data.skill) === 'office') run.loadedFamilies.add('office')
      // The root routes planning stages; only its production reference discloses authoring.
      // Reading a page method must still preserve the compact native/content schema.
      if (run.initialToolProfile !== 'glx-page') {
        if (production) {
          // The production entry uses these project operations. Other content
          // schemas stay with their registered tools until an author needs them.
          run.loadedNames.add('project.apply')
        } else if (parsed.data.skill !== 'orchestrate-courseware' && skillCapabilityProfile(parsed.data.skill) === 'glx'
          && !(parsed.data.skill === 'edit-content' && (run.initialToolProfile === 'text' || run.initialToolProfile === 'content-edit')))
          run.loadedFamilies.add('content')
      }
      if (production || parsed.data.skill === 'edit-content') {
        run.courseAuthoring = production
      } else if (parsed.data.skill === 'build-courseware-project') {
        run.courseAuthoring = false
      }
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
        : run.toolScopes.some(scope => scope.kind === 'course-v10') ? 'glx' : 'general')
    const profiles = new Set([initialProfile, ...run.extensionProfiles ?? []])
    if (run.loadedFamilies.has('office')) profiles.add('office')
    if (run.loadedFamilies.has('content') || run.loadedNames.has('project.apply')) profiles.add('glx')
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
    const standaloneImage = run.grant.actor === 'agent' && !!run.grant.fileAccess?.workspaceRoot
      && run.grant.fileAccess.permission !== 'read-only'
    const projectFiles = run.grant.fileAccess?.workspaceRoot && this.hostTools.projectFileServices()
      ? run.grant.fileAccess.permission === 'read-only' ? 'read' as const : 'write' as const : undefined
    const support = {
      ...this.hostTools.supportContext(), componentContent: !!this.options.componentContent,
      imageRoles: this.hostTools.describeImages(runId),
      htmlElement: run.grant.contentOutput?.htmlElement === true,
      courseAuthoring: run.courseAuthoring, workbenchServices: !!run.grant.fileAccess,
      fileAccess: run.grant.fileAccess?.permission === 'read-only' ? 'read' as const : 'write' as const,
    }
    // Readiness and the current document shape select the initial disclosure only.
    // Explicit discovery and execution use the registered, connected catalog; the
    // target/service owners still enforce the frozen grants at actual dispatch.
    const allowed = toolCatalog.filter(tool => tool.supports(support)).map(tool => tool.name)
    const messageOnly = run.grant.actor === 'agent' && !!run.grant.delegatedBy && this.hostTools.canMessageDelegate() && !allowed.includes('delegate.agent')
    if (messageOnly) allowed.push('delegate.agent')
    run.toolScopes = scopes
    const profile = run.initialToolProfile ?? (scopes.some(scope => scope.kind === 'course-v10') ? 'glx' : 'general')
    const planning = !!run.taskCapabilities && !!coursewarePlanningStage(run.taskCapabilities)
    const discoverable = selectRunToolNames(scopes, { standaloneImage, projectFiles }, support)
    const initial = new Set(visibleRunToolNames(discoverable, new Set(), profile).filter(name =>
      !planning || !['jobs', 'external'].includes(familyOfTool(name) ?? '') || name === 'web.search' || name === 'web.open'))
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
    return { kind: model.kind, writableTargetKinds: writableKinds(model, writable),
      wholeDocumentWritable: writable.some(target => target.kind === 'document') }
  }

  /** Opening workspace prompts omit the family catalog. Disclose only frozen, permitted image roles. */
  runImageRoles(runId: string) {
    const run = this.run(runId)
    if (run.grant.fileAccess?.permission === 'read-only' || !run.advertised?.names.has('image.generate')
      && !run.advertised?.names.has('image.edit')) return
    return this.hostTools.describeImages(runId)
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

  usesProjectFileAuthoring(runId: string): boolean { return !!this.run(runId).courseAuthoring }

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

  async beginRun(input: ToolRunGrant, inlineProgramFiles?: Run['inlineProgramFiles'], readWorkbookAttachment?: Run['readWorkbookAttachment']): Promise<void> {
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
      const sources = new Map<string, string>()
      const rangeFootprints = new Map<string, string>()
      const componentSubtrees = new Map<string, ReadonlySet<string>>()
      const toolScopes: RunToolScope[] = []
      const courses: string[] = [], writableCourses: string[] = []
      let coeditBasis: Run['coeditBasis']
      for (const doc of grant.documents) {
        if (epochs.has(doc.documentId)) throw new Error('授权文档不能重复')
        const snapshot = await this.registry.get(doc.documentId).drain()
        if (snapshot.model.kind === 'course-v10') {
          courses.push(doc.documentId)
          if (doc.writable.some(target => target.kind === 'document')) writableCourses.push(doc.documentId)
          if (grant.coeditProgram && grant.documents.length === 1 && !grant.delegatedBy) {
            const project = snapshot.model.project, id = singleProgramInstance(project, doc.selection)?.id
            if (id && doc.writable.some(target => target.kind === 'document')
              && doc.selection?.some(target => target.kind === 'course-instance' && target.instanceId === id
                && target.surfaceId === project.entry?.rootInstanceId && !!target.authorField))
              coeditBasis = { documentId: doc.documentId, revision: snapshot.revision, instanceId: id }
          }
        }
        for (const target of doc.writable) {
          readTarget(snapshot.model, target)
          const key = documentDigest({ documentId: doc.documentId, target })
          if (componentRange(target)) rangeFootprints.set(key, targetFootprint(snapshot.model, target))
          if (target.kind === 'course-instance' && !target.authorField && !target.dataPath && snapshot.model.kind === 'course-v10') {
            const project = snapshot.model.project, ids = new Set<string>()
            const collect = (id: string) => { if (ids.has(id)) return; ids.add(id); project.instances[id]?.childIds?.forEach(collect) }
            collect(target.instanceId); componentSubtrees.set(key, ids)
          }
        }
        epochs.set(doc.documentId, snapshot.epoch)
        toolScopes.push(this.runScope(snapshot.model, doc.writable))
        if (isSourceDocumentModel(snapshot.model)) sources.set(doc.documentId, snapshot.model.source)
      }
      if (this.runs.has(grant.runId)) throw new Error('任务编号已存在')
      hostAttempted = true
      await this.hostTools.beginRun(grant)
      const run: Run = { grant, inlineProgramFiles, toolScopes, authorizedTargets: new Map(grant.documents.map(doc => [doc.documentId, structuredClone(doc.writable)])), loadedFamilies: new Set(), loadedNames: new Set(), epochs, sources, rangeFootprints, componentSubtrees,
        coeditBasis, readWorkbookAttachment, currentDocumentId: grant.documents.length === 1 ? grant.documents[0]!.documentId : undefined,
        currentCourseDocumentId: courses.length === 1 ? courses[0] : writableCourses.length === 1 ? writableCourses[0] : undefined,
        documentLeases: new Map(grant.documents.map(doc => [doc.documentId, grant.runId])),
        stopped: false, history: new Map(), watches: new Map(), contentReads: new Map() }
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
      if (snapshot.model.kind === 'course-v10' && (currentCourse === 'select' || currentCourse === 'initialize' && !run.currentCourseDocumentId))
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
    if (snapshot.model.kind === 'course-v10' && (currentCourse === 'select' || currentCourse === 'initialize' && !run.currentCourseDocumentId))
      run.currentCourseDocumentId = documentId
    run.toolScopes.push(this.runScope(snapshot.model, targets))
    if (isSourceDocumentModel(snapshot.model)) run.sources.set(documentId, snapshot.model.source)
    this.watchDocument(runId, documentId)
    this.projectHumanEditingAuthority(documentId)
    run.advertised = undefined
    return writable
  }

  /** A successful file/open producer supplies facts; all consumers continue the same captured target here. */
  async completeOpenedDocument(runId: string, opened: { documentId: string; writable: boolean },
    options: { selection?: 'select' | 'initialize' | 'preserve'; sourcePreviewChars?: number; includeCourseSurfaces?: boolean; authoredDiskVersion?: string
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
    const preview = isSourceDocumentModel(snapshot.model)
      ? this.previewSnapshot(runId, snapshot, { kind: 'document' }, authored ? 0 : options.sourcePreviewChars ?? 4000,
        authored ? undefined : options.htmlPreview) : null
    const source = preview ? { content: preview.text, truncated: preview.truncated,
      ...(authored && { unchangedSinceWrite: true }),
      ...(preview.authoring ? { authoring: preview.authoring } : isHtmlDocument(snapshot) && htmlAuthorReadHint(preview.text)),
      ...(preview.nextCursor ? { nextCursor: preview.nextCursor } : {}),
      ...(writable ? { writableTarget: this.capture(runId, snapshot,
        { kind: 'markdown-range', from: 0, to: preview.authoring?.rawLength ?? preview.total }, true) } : {}) } : undefined
    const surfaces = options.includeCourseSurfaces && snapshot.model.kind === 'course-v10'
      ? this.componentProjectFiles.createdSurfaceReceipts(runId, snapshot as ComponentProjectSnapshot) : undefined
    return { documentId: snapshot.documentId, kind: snapshot.model.kind, revision: snapshot.revision, target, writable,
      ...(preview?.authorIndex && { authorIndex: preview.authorIndex }),
      ...(source ? { source, version: sourceDocumentVersion(snapshot) } : {}), ...(surfaces ? { course: { surfaceCount: surfaces.length, surfaces,
        note: '已有页面的 path 可供 project.apply，target 可供原生页面和状态工具直接接续。' } } : {}) }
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
      rangeFootprints: new Map(), componentSubtrees: new Map(), documentLeases: new Map(), stopped: true, history: new Map(), watches: new Map(), contentReads: new Map() })
  }

  /** The selection brief and an explicit project file read share the same observation owner. */
  observeProgramFiles(runId: string, snapshot: DocumentSnapshot, paths: readonly string[]): void {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    this.authorizeDocument(run, snapshot)
    if (snapshot.model.kind === 'course-v10' && this.canWrite(run, snapshot, { kind: 'document' }))
      this.componentProjectFiles.observeProgramFiles(runId, snapshot as ComponentProjectSnapshot, paths)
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
      if (componentRange(target) && snapshot.revision !== observed.revision) {
        for (const change of session.committedChangesSince(observed.revision)) {
          if (!change.before || !change.after) throw new ToolError('target-conflict', '确认稿的文字范围无法定位，请重新选择')
          target = mapExternalCourseTextTarget(change.before, change.after, target, true)
        }
      }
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
        if (componentRange(target)) run.rangeFootprints.set(documentDigest({ documentId: snapshot.documentId, target }), targetFootprint(snapshot.model, target))
      }
      if (isSourceDocumentModel(snapshot.model)) run.sources.set(snapshot.documentId, snapshot.model.source)
      refreshed = this.capture(runId, snapshot, target, writable, handle.readOnly)
      // A confirmed field is a fresh observation, just like a targeted read.
      // The original digest can predate unrelated edits that moved its source span.
      if (writable && target.kind === 'course-instance' && target.authorField) {
        const ranges = run.contentReads.get(snapshot.documentId)?.ranges
        if (ranges) for (const [key, entry] of ranges) {
          if (equalComponentValue(entry.target, handle.target)) ranges.delete(key)
        }
        this.recordContentRead(runId, snapshot, target)
      }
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
    this.recordContentRead(runId, snapshot, target)
    const content = typeof current === 'string' ? current : JSON.stringify(current)
    const nextCursor = content.length > maxChars ? `c${this.createId()}` : undefined
    if (nextCursor) this.cursors.set(nextCursor, { ...this.readIdentity(runId, snapshot, target), method: 'read', digest: documentDigest(content), offset: maxChars })
    return { kind: target.kind, ...(index && { authorIndex: index.authorIndex }), text: content.slice(0, maxChars), total: content.length, truncated: !!nextCursor,
      ...(nextCursor && { nextCursor }), ...(author?.authoring && { authoring: author.authoring }) }
  }

  /** Diagnostic/settlement identity only. Does not validate or widen the writable grant. */
  async effectTargets(runId: string, call: ModelToolCall): Promise<Array<{ documentId: string; target: ToolTarget; epoch?: string }> | undefined> {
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
        const target = await this.currentDeliveryDocument(runId, input.target)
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
        const current = await this.componentProjectDocument(runId, selector, 'read')
        if (!path) return { documentId: current.documentId, epoch: current.epoch, target: { kind: 'document' } }
        const { snapshot, file } = this.componentProjectFiles.captureFile(runId, current, path, false, selector)
        return { documentId: snapshot.documentId, epoch: snapshot.epoch, target: file.binding?.kind === 'project-settings'
          ? { kind: 'document' } : this.componentAssetPlacement(snapshot, file).target }
      },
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
        return [...handles, ...this.additionalMutationHandles(runId, mutations)].map(handle => ({ documentId: handle.documentId, epoch: handle.epoch, target: structuredClone(handle.target) }))
      } catch { return undefined }
    }
    return toolEffectTargets(call, resolver)
  }

  /** Host-only: documents named by any of these strings when they are handles issued to this run. */
  async effectWriteScopes(runId: string, call: ModelToolCall,
    capturedTargets?: readonly { documentId: string; target: ToolTarget }[]): Promise<Array<{ documentId: string; epoch: string; paths: string[][] }> | undefined> {
    // These are intended authored fields, not CAS dependencies or all fields read by a planner.
    const instanceRoot = (target: Extract<ToolTarget, { kind: 'course-instance' }>) => target.stateId
      ? ['@surface', target.surfaceId, '@state', target.stateId, 'overrides', target.instanceId]
      : ['instances', target.instanceId]
    try {
      if (call.name === 'project.apply') {
        if (capturedTargets) return undefined // A historical target alone does not preserve the observed virtual-file binding.
        const input = call.input as { project?: string; path: string; intent?: string; content?: string; from?: string; edits?: { old: string; new: string }[]; operations?: unknown[] }
        if (input.operations) return undefined
        if (input.from || input.edits || input.intent && !['content', 'style'].includes(input.intent)) return undefined
        const current = await this.componentProjectDocument(runId, input.project, 'read')
        const { snapshot, file } = this.componentProjectFiles.captureFile(runId, current, input.path, true, input.project)
        let paths: string[][] | undefined
        const binding = file.binding
        if (binding?.kind === 'project-settings') {
          const value = componentProjectSettings(snapshot, input.content!)
          paths = Object.keys(value).map(field => [field])
        } else if (binding?.kind === 'theme') paths = [['theme']]
        else if (binding?.kind === 'asset') paths = [['assets', binding.assetId]]
        else if (file.webModule && file.target?.kind === 'instance') paths = [['instances', file.target.instanceId, 'data', 'modules', file.webModule.path]]
        else if (binding?.kind === 'instance-source') paths = [['instances', binding.instanceId, 'implementationOverride', file.sourceFile?.path ?? '@entry']]
        else if (binding?.kind === 'definition-source') paths = [['definitions', binding.definitionId, 'implementation', file.sourceFile?.path ?? '@entry']]
        else if (binding?.kind === 'definition') paths = ['role', 'title', 'dataSchema', 'professionalBuiltinKey', 'version'].map(field => ['definitions', binding.definitionId, field])
        else if (file.target?.kind === 'instance' && (file.kind === 'data' || file.kind === 'style')) {
          const instance = snapshot.model.project.instances[file.target.instanceId], value = JSON.parse(input.content!)
          const fields = file.kind === 'data' ? componentDataPropertyPaths(instance.data, value,
            componentDefinitionBuiltinKey(snapshot.model.project.definitions[instance.definitionId])) : Object.keys(value).map(key => [key])
          const root = file.editingContext ? ['@surface', file.editingContext.surfaceId, '@state', file.editingContext.stateId, 'overrides', instance.id] : ['instances', instance.id]
          paths = fields.map(path => [...root, file.kind, ...path])
        }
        return paths?.length ? [{ documentId: snapshot.documentId, epoch: snapshot.epoch, paths }] : undefined
      }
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
        if (run.stopped || snapshot.model.kind !== 'course-v10' || captured.target.kind !== 'course-instance'
          || captured.target.from !== undefined || captured.target.to !== undefined
          || !this.canWrite(run, snapshot, captured.target)) throw new Error('旧字段身份不能绑定到当前授权')
        readTarget(snapshot.model, captured.target)
        return { documentId: snapshot.documentId, epoch: snapshot.epoch, target: captured.target }
      })) : await this.captureMutationHandles(runId, mutations, call.input)
      if (handles.length !== mutations.length) return undefined
      const scopes: Array<{ documentId: string; epoch: string; paths: string[][] }> = []
      for (let index = 0; index < mutations.length; index++) {
        const mutation = mutations[index], handle = handles[index], target = handle.target
        let paths: string[][] | undefined
        if (mutation.name === 'object.update' && target.kind === 'course-instance') {
          const root = instanceRoot(target)
          const snapshot = await this.registry.get(handle.documentId).drain()
          const { project, instance } = courseInstanceContext(snapshot.model, target)
          const properties = await this.resolvedObjectProperties(runId, snapshot.model, handle.documentId, mutation.input.properties)
          const dataAppearance = properties.appearance === undefined ? undefined : courseInstanceDataAppearancePlan(snapshot.model, target, properties)
          paths = Object.entries(properties).flatMap(([key, value]) => {
            if (key === 'data') return componentDataPropertyPaths(instance.data, value as import('../../shared/contracts/component-platform').JsonValue,
              componentDefinitionBuiltinKey(project.definitions[instance.definitionId])).map(path => [...root, 'data', ...path])
            if (key === 'appearance') return dataAppearance!.appearanceEdits
              .flatMap(edit => edit.type === 'data.set' ? [[...root, 'data', ...edit.path]] : edit.type === 'style.set' ? [[...root, 'style', ...edit.path]] : [])
            if (key === 'style') return Object.keys(value as object).map(field => [...root, 'style', field])
            if (key === 'frame') return Object.keys(value as object).map(field => [...root, 'frame',
              ...(field === 'x' ? ['transform', '4'] : field === 'y' ? ['transform', '5'] : [field])])
            if (key === 'rotation') return ['0', '1', '2', '3'].map(index => [...root, 'frame', 'transform', index])
            if (key === 'opacity') return [[...root, 'style', 'opacity']]
            const field = key === 'label' ? 'name' : key === 'implementation' ? 'implementationOverride' : key
            const owner = ['data', 'style', 'visible', 'playbackInitialVisibility'].includes(field) ? root : ['instances', target.instanceId]
            return [[...owner, field]]
          })
        } else if (mutation.name === 'course.configure' && target.kind === 'document') {
          paths = Object.keys(mutation.input.settings).map(field => [field])
        } else if (mutation.name === 'text.replace' || mutation.name === 'text.format' || mutation.name === 'html.update'
          || mutation.name === 'media.apply' && target.kind === 'course-instance' && target.authorField?.kind === 'image') {
          const snapshot = await this.registry.get(handle.documentId).drain()
          const fields = target.kind === 'text-selection' ? target.fragments.map(fragment => fragment.target) : [target]
          paths = fields.flatMap(field => {
            if (field.kind === 'course-instance') {
              if (field.authorField) {
                const author = field.authorField, region = author.sourceRegion, root = instanceRoot(field)
                if (region) return [[...root, region.kind === 'data' ? 'data' : 'implementationOverride', ...region.path ?? [], '@range', String(region.start), String(region.end)]]
                return [[...root, author.authorKey ? 'authoring' : author.fieldScope ?? 'data', ...(author.authorKey ? ['records', author.authorKey, 'overrides', author.kind === 'text' ? 'text' : 'src'] : author.dataPath ?? [])]]
              }
              field = courseInstanceTextTarget(snapshot.model, field)
              return [[...instanceRoot(field), field.fieldScope ?? 'data', ...field.dataPath ?? [],
                ...(field.from !== undefined && field.to !== undefined ? ['@range', String(field.from), String(field.to)] : [])]]
            }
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
          || snapshot.model.kind !== 'course-v10') return false
        targets = [{ documentId: identity.documentId, epoch: identity.epoch,
          target: snapshot.model.project.rootIds.includes(identity.locationId)
            ? { kind: 'course-surface', surfaceId: identity.locationId }
            : { kind: 'course-instance', surfaceId: courseInstanceScopeId(snapshot.model.project, identity.locationId) ?? delegated.target.surfaceId, instanceId: identity.locationId } }]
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

  private async invokeViewAction(runId: string, operationId: string, name: ViewActionToolName, input: unknown,
    authorityOperationId = operationId): Promise<ToolResult> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (run.currentHtmlDocumentId && run.currentObservationCarrier === 'html') {
      const snapshot = await this.registry.get(run.currentHtmlDocumentId).drain()
      this.authorizeDocument(run, snapshot)
      return this.hostTools.executeHtmlAction(runId, snapshot, { name: name === 'view.click' ? 'html.click' : 'html.input', input, operationId })
    }
    const identity = this.hostTools.viewActionIdentity(runId)
    if (!identity) throw new ToolError('observation-required', '请先观察当前课件页面，再操作返回的元素句柄')
    if (run.grant.frozenReview) {
      this.assertFrozenReviewAction(runId, identity)
      return this.hostTools.executeViewAction(runId, operationId, name, input)
    }
    const snapshot = await this.registry.get(identity.documentId).drain()
    this.authorizeDocument(run, snapshot)
    if (snapshot.epoch !== identity.epoch || snapshot.revision !== identity.revision || snapshot.model.kind !== 'course-v10'
      || !snapshot.model.project.rootIds.includes(identity.locationId) && !snapshot.model.project.instances[identity.locationId]?.container)
      throw new ToolError('observation-stale', '课件版本或页面已变化，请重新观察后操作')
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
    if (snapshot.model.kind !== 'course-v10') throw new Error('图片资源需要课件文档')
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
    if (!resource && snapshot.model.kind === 'course-v10' && this.handles.has(resourceId)) {
      const handle = this.handle(runId, resourceId)
      if (handle.documentId !== documentId || handle.epoch !== snapshot.epoch) throw new ToolError('invalid-resource', '参考图不属于当前任务/文档')
      const target = this.resolve(handle, snapshot, false, false)
      let assetId: string
      if (target.kind === 'course-asset') assetId = target.assetId
      else if (target.kind === 'course-instance' && target.authorField?.kind === 'image') {
        const binding = courseAuthorImageBinding(courseInstanceContext(snapshot.model, target))
        if (!binding) throw new ToolError('invalid-resource', '所选图片字段没有可读取的图片地址')
        assetId = binding.assetId
      }
      else if (target.kind === 'course-instance' && !target.authorField && target.dataPath === undefined && target.from === undefined && target.to === undefined && target.fieldScope !== 'flowLayout') {
        const { project, instance } = courseInstanceContext(snapshot.model, target)
        const definition = project.definitions[instance.definitionId]
        if (componentDefinitionBuiltinKey(definition) !== 'guoling.image') throw new ToolError('invalid-resource', '参考对象不是专业图片')
        assetId = imageDataSchema.parse(instance.data).assetId
      } else throw new ToolError('invalid-resource', '参考图需要整张专业图片或图片素材句柄')
      const asset = snapshot.model.project.assets[assetId], bytes = snapshot.model.resources.assets[assetId]
      const mimeType = asset?.mimeType
      if (!mimeType?.startsWith('image/') || !bytes) throw new ToolError('invalid-resource', '原图片资源字节不可用')
      return { bytes: Uint8Array.from(bytes), mimeType, filename: asset.filename ?? asset.path.split('/').at(-1)! }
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

  private projectHumanEditingAuthority(documentId: string): void {
    const session = this.registry.get(documentId)
    if (session.readIdentity().kind !== 'course-v10') return
    // Keep the guard until cleanup has settled the existing run/Job/Session barriers.
    // No additional lock store or recoverable lifecycle is introduced.
    session.setHumanEditingGuard(() => [...this.runs.values()].some(run => {
      if (!run.grant.holdHumanEditing || run.grant.actor !== 'agent') return false
      const doc = run.grant.documents.find(item => item.documentId === documentId)
      if (!doc?.writable.length) return false
      // A field card or ordinary selection can coexist with human edits. The
      // original agent grant still excludes competing runs and protects saves.
      if (run.coeditBasis?.documentId === documentId) return false
      const scoped = !run.grant.delegatedBy && doc.writable.length === 1 && isProgramTextField(doc.writable[0])
        && doc.selection?.length === 1 && isProgramTextField(doc.selection[0])
      return !scoped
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
    this.componentProjectFiles.stopRun(runId)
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
      run.sources.clear(); run.contentReads.clear(); run.rangeFootprints.clear(); run.componentSubtrees.clear()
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
      sourceCharacters: runs.reduce((count, run) => count + [...run.sources.values()].reduce((sum, source) => sum + source.length, 0), 0),
      contentReadValues: runs.reduce((count, run) => count + [...run.contentReads.values()].reduce((sum, basis) => sum + basis.expected.size, 0), 0),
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
    if (run.coeditBasis?.documentId === documentId) delete run.coeditBasis
    for (const [key, ranges] of run.creationReviews ?? []) {
      const remaining = ranges.filter(range => range.documentId !== documentId)
      if (remaining.length) run.creationReviews!.set(key, remaining)
      else run.creationReviews!.delete(key)
    }
    run.sources.delete(documentId)
    run.history.delete(documentId)
    run.contentReads.delete(documentId)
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
        const basis=run.contentReads.get(documentId)
        if(basis?.ranges)for(const entry of basis.ranges.values()) {
          if (entry.conflicted) {
            if (historyChange && entry.historyConflict) try {
              if (targetFootprint(after, entry.target) === entry.footprint) { entry.conflicted = false; delete entry.historyConflict }
            } catch { /* The historical target is still absent. */ }
            else if (!historyChange) delete entry.historyConflict
            continue
          }
          try {const mapped=mapExternalCourseTextTarget(before,after,entry.target);if(mapped.kind!=='course-instance' || targetFootprint(after,mapped)!==entry.footprint)throw new Error('读取范围已改变');entry.target=mapped}
          catch {entry.conflicted=true; entry.historyConflict=historyChange}
        }
        // Consume each canonical change separately; comparing r0 directly with r2 can
        // merge disjoint edits into an apparent overlap and abort the other card.
        for (const handle of this.handles.values()) {
          if (handle.runId !== runId || handle.documentId !== documentId || handle.epoch !== operation.epoch) continue
          if (handle.conflicted) {
            if (handle.recoveryTarget) try {
              handle.recoveryTarget = mapExternalCourseTextTarget(before, after, handle.recoveryTarget, true)
            } catch { delete handle.recoveryTarget }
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
              : mapExternalCourseTextTarget(before, after, handle.target)
            if (targetFootprint(after, target) !== handle.expectedFootprint) throw new Error('目标已重叠修改')
            handle.target = target; handle.revision = result.revision
            if (isSourceDocumentModel(after) && sourceField(target)) handle.source = after.source
          } catch {
            handle.conflicted = true; handle.historyConflict = historyChange
            if (before.kind === 'course-v10' && after.kind === 'course-v10' && componentRange(handle.target)) try {
              const mapped = mapExternalCourseTextTarget(before, after, handle.target, true)
              readTarget(after, mapped)
              handle.recoveryTarget = mapped
            } catch { /* An ambiguous range needs a newly observed field. */ }
          }
        }
        const document = run.grant.documents.find(document => document.documentId === documentId)
        if (document) {
          const suspended = run.historySuspended?.get(documentId) ?? [], newlySuspended: typeof suspended = []
          document.writable = document.writable.flatMap(target => {
            try {
              const mapped = isSourceDocumentModel(before) && isSourceDocumentModel(after) && sourceField(target)
                ? mapSourceTarget(before.source, after.source, target) : mapExternalCourseTextTarget(before, after, target)
              if (componentRange(target)) {
                const key = documentDigest({ documentId, target }), expected = run.rangeFootprints.get(key)
                if (expected && expected !== targetFootprint(after, mapped)) throw new Error('范围内容已改变')
                run.rangeFootprints.delete(key)
                if (expected) run.rangeFootprints.set(documentDigest({ documentId, target: mapped }), expected)
              }
              return [mapped]
            } catch {
              if (!historyChange && before.kind === 'course-v10' && after.kind === 'course-v10' && componentRange(target)) try {
                const mapped = mapExternalCourseTextTarget(before, after, target, true)
                const footprint = targetFootprint(after, mapped)
                run.rangeFootprints.delete(documentDigest({ documentId, target }))
                run.rangeFootprints.set(documentDigest({ documentId, target: mapped }), footprint)
                return [mapped]
              } catch { /* Never expand an ambiguous selected range. */ }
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
              if (componentRange(target)) run.rangeFootprints.set(documentDigest({ documentId, target }), entry.footprint)
              return false
            } catch { return true }
          })
          const remaining = [...retained, ...newlySuspended]
          if (remaining.length) (run.historySuspended ??= new Map()).set(documentId, remaining)
          else run.historySuspended?.delete(documentId)
        }
        if (isSourceDocumentModel(after)) run.sources.set(documentId, after.source)
        refreshCatalog(session.read())
      }
      if (operation.runId === runId && operation.mutation.type === 'command' && operation.mutation.command.type === 'component-platform.apply')
        this.componentProjectFiles.acknowledge(runId, documentId, operation.epoch, result.revision, operation.mutation.command)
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
    if (isCourseInstanceRange(left) && isCourseInstanceRange(right)
      && containsTarget({ ...left, from: right.from, to: right.to }, right, model)
      && containsTarget({ ...right, from: left.from, to: left.to }, left, model)) return rangesOverlap(left, right)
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
        const key = documentDigest({ documentId: snapshot.documentId, target: allowed })
        const frozen = run.rangeFootprints.get(key)
        if (frozen && frozen !== targetFootprint(snapshot.model, allowed)) return false
        if (allowed.kind === 'course-instance' && target.kind === 'course-instance' && allowed.instanceId !== target.instanceId
          && !run.componentSubtrees.get(key)?.has(target.instanceId)) return false
        const mapped = sourceField(allowed) && isSourceDocumentModel(snapshot.model)
          ? mapSourceTarget(run.sources.get(snapshot.documentId)!, snapshot.model.source, allowed) : allowed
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
    const footprint = targetFootprint(snapshot.model, target)
    return { runId, lease: this.runs.get(runId)?.documentLeases.get(snapshot.documentId) ?? runId, documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      target: structuredClone(target), footprint, expectedFootprint: footprint, conflicted: false, writable, readOnly,
      ...(sourceField(target) && isSourceDocumentModel(snapshot.model) ? { source: snapshot.model.source } : {}) }
  }
  /** A declared reference field consumes already observed host identities, never a model-authored map. */
  private authoringReferences(runId: string, snapshot: DocumentSnapshot): Map<string, CourseAuthoringReference> {
    const references = new Map<string, CourseAuthoringReference>()
    for (const [id, handle] of this.handles) {
      if (handle.runId !== runId || handle.documentId !== snapshot.documentId || handle.epoch !== snapshot.epoch) {
        references.set(id, { kind: 'unavailable' })
        continue
      }
      try {
        const target = this.resolve(handle, snapshot, false)
        if (target.kind === 'course-instance') references.set(id, { kind: 'instance', instanceId: target.instanceId })
        else if (target.kind === 'course-surface') references.set(id, target.stateId
          ? { kind: 'presentation-state', surfaceId: target.surfaceId, stateId: target.stateId } : { kind: 'surface', surfaceId: target.surfaceId })
        else references.set(id, { kind: 'unavailable' })
      } catch { references.set(id, { kind: 'unavailable' }) }
    }
    return references
  }
  private captureMutationHandles(runId: string, mutations: BatchMutationCall[], input: unknown): Promise<Handle[]> {
    const digest = documentDigest(mutations)
    const cacheKey = input && typeof input === 'object' ? input : undefined
    const captured = cacheKey && this.mutationCaptures.get(cacheKey)
    if (captured && captured.runId === runId && captured.digest === digest) return captured.handles
    const references = new Map<string, CourseAuthoringReference>()
    const handles = Promise.all(mutations.map(async (mutation, operationIndex) => {
      try {
      if (mutation.name === 'object.layout') return this.handle(runId, mutation.input.targets[0])
      if (mutation.name === 'text.replace' || mutation.name === 'html.update') {
        const target = mutation.input.target ?? this.run(runId).contentTarget
        if (!target) throw new ToolError('invalid-target', '当前任务没有默认文字目标；请使用已观察的可写目标')
        return this.handle(runId, target)
      }
      if ('target' in mutation.input) {
        try { return this.handle(runId, mutation.input.target) }
        catch (error) { if (mutation.name !== 'media.insert' && mutation.name !== 'object.insert') throw error }
      }
      const project = 'project' in mutation.input ? mutation.input.project : undefined
      const path = 'target' in mutation.input ? mutation.input.target : mutation.input.path
      const current = await this.componentProjectDocument(runId, project, 'read')
      let captured: ReturnType<ComponentProjectFileCoordinator['captureFile']>
      try { captured = this.componentProjectFiles.captureFile(runId, current, path, true, project) }
      catch (error) { throw new ToolError('invalid-target', error instanceof Error ? error.message : String(error)) }
      const { snapshot, file } = captured
      if (mutation.name !== 'media.insert' && mutation.name !== 'object.insert' && file.target?.kind !== 'instance') throw new ToolError('invalid-target', '属性修改需要已观察的对象文件路径')
      const fileContainer = file.target?.kind === 'container' && (file.target.container.kind === 'surface' || file.target.container.kind === 'instance')
      const programRoot = mutation.name === 'media.insert' && file.target?.kind === 'instance' && this.isProgramRoot(snapshot.model.project, file.target.instanceId)
      if ((mutation.name === 'media.insert' || mutation.name === 'object.insert') && !fileContainer && !programRoot)
        throw new ToolError('invalid-target', '插入内容需要已观察的容器或程序根文件路径')
      const target = this.componentAssetPlacement(snapshot, file).target
      const readOnly = project && this.handles.has(project) ? this.handle(runId, project).readOnly : false
      return this.capturedHandle(runId, snapshot, target, !readOnly && this.canWrite(this.run(runId), current, target), readOnly || undefined)
      } catch (error) {
        const diagnostic = this.error(error, mutation)
        if (diagnostic.kind !== 'error') throw error
        const details = diagnostic.data && typeof diagnostic.data === 'object' ? diagnostic.data : {}
        const field = mutation.name === 'object.layout' ? ['targets', 0] : 'target' in mutation.input ? ['target'] : 'path' in mutation.input ? ['path'] : []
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
    })).then(async handles => {
      for (const [index, mutation] of mutations.entries()) {
        const click = mutation.name === 'object.insert' ? mutation.input.click
          : mutation.name === 'interaction.update' && mutation.input.change.kind === 'click' ? mutation.input.change : undefined
        if (click?.action !== 'location-go' || !click.value || this.handles.has(click.value)) continue
        const current = await this.registry.get(handles[index]!.documentId).drain()
        if (current.model.kind !== 'course-v10') throw new ToolError('invalid-target', '跳转需要课件页面')
        if (componentContainers(current.model.project).some(surface => surface.id === click.value)) continue
        const project = 'project' in mutation.input ? mutation.input.project : undefined
        const captured = this.componentProjectFiles.captureFile(runId, current as ComponentProjectSnapshot, click.value, true, project)
        const destination = captured.file.target
        if (destination?.kind !== 'container' || destination.container.kind !== 'surface')
          throw new ToolError('invalid-target', '跳转需要已观察的页面路径或句柄')
        references.set(click.value, { kind: 'surface', surfaceId: destination.container.surfaceId })
      }
      return handles
    })
    if (cacheKey) this.mutationCaptures.set(cacheKey, { runId, digest, handles, references })
    return handles
  }
  private additionalMutationHandles(runId: string, mutations: readonly BatchMutationCall[]): Handle[] {
    return mutations.flatMap(mutation => mutation.name === 'object.layout' ? mutation.input.targets.slice(1).map(target => this.handle(runId, target)) : [])
  }
  private handle(runId: string, id: string): Handle {
    const handle = this.handles.get(id)
    if (!handle || handle.runId !== runId) throw new ToolError('invalid-target', '目标句柄不存在或不属于此任务')
    return handle
  }
  private async resolvedObjectProperties(runId: string, model: DocumentModel, documentId: string,
    properties: z.infer<typeof objectUpdatePropertiesInputSchema>): Promise<z.infer<typeof objectUpdatePropertiesInputSchema>> {
    const { appearanceFrom, ...supplied } = properties
    if (!appearanceFrom) return supplied
    const run = this.run(runId), source = this.handle(runId, appearanceFrom.target)
    const snapshot = await this.registry.get(source.documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (source.lease !== run.documentLeases.get(source.documentId)) throw new ToolError('stale-epoch', '外观来源的读取授权已失效')
    const target = this.resolve(source, snapshot, false, true)
    if (target.kind !== 'course-instance' || target.authorField || target.dataPath || target.from !== undefined || target.to !== undefined)
      throw new ToolError('invalid-target', '外观来源需要已观察的整对象只读句柄，不会扩大文字范围')
    const copied = readCourseInstanceAppearance(source.documentId === documentId ? model : snapshot.model, target, appearanceFrom.fields)
    // Explicitly authored values take precedence; omitted fields never become writes.
    const appearance = { ...copied.appearance, ...supplied.appearance }, copiedStyle = { ...copied.style }
    if (Object.hasOwn(supplied.appearance ?? {}, 'shadows')) delete copiedStyle.textShadow
    const style = { ...copiedStyle, ...supplied.style }
    return { ...supplied, ...(Object.keys(appearance).length ? { appearance } : {}), ...(Object.keys(style).length ? { style } : {}) }
  }
  private handleFootprint(handle: Handle, model: DocumentModel): string {
    const target = sourceField(handle.target) && isSourceDocumentModel(model)
      ? mapSourceTarget(handle.source!, model.source, handle.target) : handle.target
    return targetFootprint(model, target)
  }
  private recordAppliedFootprints(runId: string, snapshot: DocumentSnapshot, model: DocumentModel,
    revision: number, edits: readonly SourceSplice[], componentSplices: readonly ComponentTextSplice[] = [],
    acknowledgedTargets: ReadonlyMap<string, ToolTarget> = new Map()): void {
    const run = this.run(runId)
    const committed = { ...snapshot, model, revision }
    const basis = run.contentReads.get(snapshot.documentId)
    if (basis?.epoch === snapshot.epoch && snapshot.model.kind === 'course-v10' && model.kind === 'course-v10') {
      for (const [key, expected] of basis.expected) {
        const before = componentValueAt(snapshot.model.project, expected.path)
        if (before.exists === expected.exists && equalComponentValue(before.value, expected.value))
          basis.expected.set(key, { path: expected.path, ...structuredClone(componentValueAt(model.project, expected.path)) })
      }
    }
    for (const handle of this.handles.values()) {
      if (handle.runId !== runId || handle.documentId !== snapshot.documentId || handle.epoch !== snapshot.epoch
        || handle.revision > snapshot.revision) continue
      try {
        const currentTarget = sourceField(handle.target) && isSourceDocumentModel(snapshot.model)
          ? mapSourceTarget(handle.source!, snapshot.model.source, handle.target) : handle.target
        let nextTarget = acknowledgedTargets.get(documentDigest(currentTarget)) ?? (sourceField(currentTarget) && isSourceDocumentModel(model) && isSourceDocumentModel(snapshot.model)
          ? mapAcknowledgedSourceTarget(currentTarget, edits, snapshot.model.source, model.source)
          : currentTarget.kind === 'course-instance' && currentTarget.authorField ? mapExternalCourseTextTarget(snapshot.model, model, currentTarget)
          : mapAcknowledgedComponentTarget(currentTarget, componentSplices, model))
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
      const source = run.sources.get(snapshot.documentId)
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
        run.sources.set(snapshot.documentId, model.source)
      }
    }
    if (snapshot.model.kind === 'course-v10' && model.kind === 'course-v10') {
      const doc = run.grant.documents.find(value => value.documentId === snapshot.documentId)
      if(basis?.ranges)for(const entry of basis.ranges.values()) {
        if(entry.conflicted)continue
        try {
          if(targetFootprint(snapshot.model,entry.target)!==entry.footprint)throw new Error('读取范围已改变')
          const mapped=acknowledgedTargets.get(documentDigest(entry.target)) ?? mapExternalCourseTextTarget(snapshot.model,model,entry.target,true)
          if(mapped.kind!=='course-instance')throw new Error('读取范围已改变')
          entry.target=mapped;entry.footprint=targetFootprint(model,mapped)
        } catch {entry.conflicted=true}
      }
      if(doc)for(const target of doc.writable) {
        if(target.kind!=='course-instance' || target.authorField || target.dataPath || target.from!==undefined)continue
        const key=documentDigest({documentId:snapshot.documentId,target}),existing=run.componentSubtrees.get(key)
        if(!existing)continue
        const expanded=new Set(existing)
        for(const id of Object.keys(model.project.instances))if(!snapshot.model.project.instances[id] && containsTarget(target,{...target,instanceId:id},model))expanded.add(id)
        run.componentSubtrees.set(key,expanded)
      }
      if (doc) doc.writable = doc.writable.flatMap(target => {
        if (!componentRange(target) && !(target.kind === 'course-instance' && target.dataPath)) return [target]
        const key = documentDigest({ documentId: snapshot.documentId, target }), expected = run.rangeFootprints.get(key)
        try {
          if (expected && targetFootprint(snapshot.model, target) !== expected) return []
          const next = acknowledgedTargets.get(documentDigest(target)) ?? (target.kind === 'course-instance' && target.authorField ? mapExternalCourseTextTarget(snapshot.model, model, target) : mapAcknowledgedComponentTarget(target, componentSplices, model))
          run.rangeFootprints.delete(key)
          if (expected || componentRange(target)) run.rangeFootprints.set(documentDigest({ documentId: snapshot.documentId, target: next }), targetFootprint(model, next))
          return [next]
        } catch { return [] }
      })
    }
  }
  private refreshReadHandle(handle: Handle, snapshot: DocumentSnapshot, target: ToolTarget): string {
    const run = this.run(handle.runId)
    const unchanged = !handle.conflicted && targetFootprint(snapshot.model, target) === handle.expectedFootprint
    // A fresh read can renew an originally writable GLX identity within its
    // existing grant. An externally edited range may no longer address the
    // same text, so it must be located again from its owning field/object.
    const stableCourseTarget = snapshot.model.kind === 'course-v10'
      && target.kind !== 'text-selection' && !(target.kind === 'course-instance' && (isCourseInstanceRange(target) || target.authorField))
    const renewable = unchanged || stableCourseTarget || !!handle.recoveryTarget
    return this.capture(handle.runId, snapshot, target,
      renewable && handle.writable && this.canWrite(run, snapshot, target), handle.readOnly || !renewable)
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

  /** Whole-object handles also serve field-local tools. Use the observed
   * revision only to check the fields this operation actually depends on. */
  private resolveMutationTarget(handle: Handle, snapshot: DocumentSnapshot, mutation: BatchMutationCall): {
    target: ToolTarget; basis?: ComponentProjectSnapshot
  } {
    const target = handle.target
    // The template reader captures each selected field's identity and text. Unrelated
    // edits in the meantime can coexist with the field-local comparison during planning.
    if (mutation.name === 'course.productivity' && mutation.input.request.kind === 'fields')
      return { target: this.resolve(handle, snapshot, true, false) }
    if (snapshot.model.kind !== 'course-v10' || target.kind !== 'course-instance' || target.authorField || target.dataPath
      || target.from !== undefined || (mutation.name !== 'text.replace' && mutation.name !== 'text.format' && mutation.name !== 'object.update')
      || !handle.conflicted && handle.revision === snapshot.revision)
      return { target: this.resolve(handle, snapshot, true) }
    const current = this.resolve(handle, snapshot, true, false)
    const basis = this.registry.get(handle.documentId).readRevision(handle.revision)
    if (basis?.epoch !== snapshot.epoch || basis.model.kind !== 'course-v10' || current.kind !== 'course-instance')
      throw new ToolError('target-conflict', '原对象的读取基线已不可用，请 read 或 inspect 当前对象后继续。')
    if (mutation.name === 'object.update') return { target: current, basis: basis as ComponentProjectSnapshot }
    const observedText = courseInstanceTextTarget(basis.model, target), currentText = courseInstanceTextTarget(snapshot.model, current)
    if (targetFootprint(basis.model, observedText) !== targetFootprint(snapshot.model, currentText))
      throw new ToolError('target-conflict', '目标文字或其定位已改变，请 read 或 inspect 当前对象后继续。')
    return { target: currentText }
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
    const input = call.input as { intent?: unknown; pages?: unknown; operations?: unknown } | null
    const assembly = call.name === 'project.apply' && (input?.intent === 'program.set' || Array.isArray(input?.operations)
      || input?.intent === 'surface.add' && Array.isArray(input.pages)
        && input.pages.every(page => page?.kind === 'slide' && typeof page.content === 'string' && page.from === undefined))
    if ((!assembly && !['file.save', 'document.export', 'file.write', 'file.patch', 'batch', 'text.replace'].includes(call.name)) || !expectedDocument || !expectedDocument.documentId || !expectedDocument.epoch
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
      const found = this.findReceipt(runId, operationId, digest) ?? await this.hostTools.lookup(runId, operationId, digest, input.name, input.input)
      return found && publicWriteToolResult(input.name, found)
    } catch (error) { return this.error(error) }
  }

  /** Main proves task lineage; the original committed call and current exact content prove the renewed range. */
  async recoverBoundContentOutput(priorRunId: string, callId: string, call: ModelToolCall,
    binding: NonNullable<ToolRunGrant['contentOutput']>, currentDocumentId = binding.documentId,
    capturedTarget?: { documentId: string; target: ToolTarget }): Promise<ToolRunGrant['contentOutput'] | null> {
    if (call.name !== 'text.replace') return null
    const parsed = textReplaceInputSchema.safeParse(call.input)
    if (!parsed.success || !('content' in parsed.data)) return null
    const input = parsed.data as { target?: string; content: string; format?: 'text' | 'html' }
    if (input.target) {
      const captured = this.handles.get(input.target)
      const original = captured && captured.runId === priorRunId ? captured : capturedTarget
      if (!original || original.documentId !== binding.documentId) return null
      const fieldIdentity = (target: ToolTarget) => target.kind === 'markdown-range' ? { kind: target.kind, from: target.from }
        : target.kind === 'html-author-field' ? { kind: target.kind, authorKey: target.authorKey, field: target.field }
        : target.kind === 'course-instance' ? { ...target, to: undefined } : target
      if (!equalComponentValue(fieldIdentity(original.target), fieldIdentity(binding.target))) return null
    }
    const receipt = await this.lookup(priorRunId, callId, call)
    if (receipt?.kind !== 'document-operation' || !['applied', 'unchanged'].includes(receipt.result.status)) return null
    try {
      const current = await this.registry.get(currentDocumentId).drain()
      const target = recoverEditableTargetAfterReplacement(current.model, binding.target, input.content, input.format)
      return target ? { kind: 'content', documentId: currentDocumentId, target } : null
    } catch { return null }
  }

  private findReceipt(runId: string, operationId: string, requestDigest: string): ToolResult | null {
    const run = this.run(runId)
    for (const documentId of new Set([...run.grant.documents.map(document => document.documentId), ...(run.detachedDocuments ?? [])])) {
      // Closing another granted document cannot hide this operation's durable receipt.
      let session: ReturnType<DocumentRegistry['get']>
      try { session = this.registry.get(documentId) } catch { continue }
      const result = session.lookupRequest({ documentId, operationId, actor: run.grant.actor, runId, requestDigest })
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
    source?: { url: string; version?: string }): Promise<ToolResult> {
    return this.executeCall(runId, callId, call, async (operationId, digest) => {
      const run = this.run(runId)
      if (run.stopped || run.grant.frozenReview || run.grant.actor !== 'agent')
        throw new ToolError('not-authorized', '当前任务不允许请求外部服务')
      if (call.name === 'web.search') return this.hostTools.webSearch(runId, call.input)
      if (call.name === 'web.open') return this.hostTools.webOpen(runId, { ...call.input, ...source })
      return this.hostTools.invoke(runId, operationId, digest, call.name, call.input)
    })
  }

  executeOrdinary(runId: string, callId: string, input: ModelToolCall, expectedDocument?: DocumentSaveExpectedDocument,
    hostTaskTargets?: readonly unknown[]): Promise<ToolResult> {
    if (!isOrdinaryTool(input.name) || input.name === 'ask_user' || hostTaskTargets !== undefined)
      return Promise.resolve({ kind: 'error', code: 'unsupported-tool', message: '该操作不属于当前连接的通用服务' })
    return this.execute(runId, callId, input, expectedDocument)
  }

  execute(runId: string, callId: string, input: ModelToolCall, expectedDocument?: DocumentSaveExpectedDocument,
    hostTaskTargets?: readonly unknown[]): Promise<ToolResult> {
    return this.executeCall(runId, callId, input, undefined, expectedDocument === undefined ? undefined : structuredClone(expectedDocument),
      hostTaskTargets === undefined ? undefined : structuredClone(hostTaskTargets))
  }

  /** A host-compiled publication can prepare its declared directory and verify
   * its product on the same bytes it saves. The public tool has no such flag. */
  executeWorkflowArtifactSave(runId: string, callId: string, input: ModelToolCall,
    product: import('../../shared/workbench/workflow').WorkflowProductContract): Promise<ToolResult> {
    if (input.name !== 'artifact.save' && ordinaryToolEffect(input.name, input.input) !== 'artifact-save')
      throw new ToolError('invalid-operation', '成果合同只能用于正式发布')
    return this.executeCall(runId, callId, input, (operationId, requestDigest, call) =>
      this.invoke(runId, operationId, requestDigest, { name: 'file.save', input: call.input }, input, undefined, undefined, product))
  }

  /** Resolve a historical web location after admitting the original model call identity. */
  executeWebOpen(runId: string, callId: string, input: ModelToolCall, source: { url: string; version?: string }): Promise<ToolResult> {
    return this.executeCall(runId, callId, input, async (operationId, requestDigest, call) =>
      this.invoke(runId, operationId, requestDigest, { ...call,
        input: { ...(await import('./WorkbenchServiceTools.js')).workbenchServiceSchemas['web.open'].parse(call.input), ...source } }, call))
  }

  /** File paths are authorized by Main; opened source uses this same admission, planner, CAS and Session writer. */
  commitOpenedSource(input: { runId: string; operationId: string; call: ModelToolCall; snapshot: DocumentSnapshot;
    edits: readonly { from: number; to: number; text: string }[]; rebased?: boolean; approvedOutside: boolean;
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
      const handles = input.edits.map(({ from, to }, index) => {
        const target = { kind: 'markdown-range' as const, from, to }
        if (!outside && !this.canWrite(run, input.snapshot, target))
          throw new ToolError('not-authorized', (input.edits.length > 1 ? `第 ${index + 1} 处` : '') + '目标不在本次任务的可写范围')
        return this.capturedHandle(input.runId, input.snapshot, target, false)
      })
      this.operationLease(input.runId, operationId, input.snapshot.documentId)
      input.assertActive?.()
      return this.applyCanonicalMutations(input.runId, operationId, requestDigest,
        input.edits.map(({ text }) => ({ name: 'text.replace', input: { target: 'host-source-operation', content: text } })), input.call.input,
        { handles, assertActive: input.assertActive, replaceFile: !input.rebased && input.call.name === 'file.write' },
        input.call.input && typeof input.call.input === 'object' && 'expectedVersion' in input.call.input ? input.snapshot : undefined)
    })
  }

  /** Delivery addresses the current document, not the content version captured for an edit. */
  async currentDeliveryDocument(runId: string, target?: string): Promise<{ documentId: string; epoch: string; revision: number }> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const handle = target !== undefined ? this.handle(runId, target) : undefined
    if (handle && handle.target.kind !== 'document') throw new ToolError('invalid-target', '保存或导出需要整份文档句柄')
    if (handle?.readOnly) throw new ToolError('not-authorized', '只读引用没有保存或导出授权')
    const writable = run.grant.documents.filter(document => (run.authorizedTargets.get(document.documentId)?.length ?? 0) > 0)
    const documentId = handle?.documentId ?? run.currentDocumentId ?? (writable.length === 1 ? writable[0]!.documentId : undefined)
    if (!documentId) throw new ToolError('target-required', '本次任务有多个文档，请明确要保存或导出的文档目标')
    const hasDeliveryGrant = () => run.grant.fileAccess?.permission !== 'read-only'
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
  completeTaskDelivery(runId: string, callId: string, delivery: unknown, signal?: AbortSignal): Promise<ToolResult> {
    return this.executeCall(runId, callId, { name: 'task.delivery', input: delivery }, async (operationId, requestDigest, call) => {
      const known = await this.hostTools.lookup(runId, operationId, requestDigest, 'task.delivery')
      if (known) return known
      if (this.run(runId).stopped) throw new ToolError('run-stopped', '任务已停止')
      signal?.throwIfAborted()
      let captured: ReturnType<DocumentToolGateway['currentDeliveryDocument']> | undefined
      return this.hostTools.completeTaskDelivery({ runId, operationId, requestDigest, signal,
        current: target => captured ??= this.currentDeliveryDocument(runId, target) }, call.input)
    })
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
      const observed = await this.captureMutationHandles(runId, mutations, input)
      const additional = this.additionalMutationHandles(runId, mutations)
      const handles = [...observed, ...additional]
      if (handles.some(handle => handle.documentId !== handles[0].documentId))
        throw new ToolError('cross-document-batch', '批量原子操作只能属于同一文档')
      const snapshot = await this.registry.get(handles[0].documentId).drain()
      for (const [index, handle] of observed.entries()) this.resolveMutationTarget(handle, snapshot, mutations[index]!)
      for (const handle of additional) this.resolve(handle, snapshot, true)
      return null
    } catch (error) { return this.error(error, { name: 'batch', input }) }
  }

  /** Asset tools plan from the same observed paths as project.apply. */
  private isProgramRoot(project: ComponentProjectSnapshot['model']['project'], instanceId: string): boolean {
    const instance = project.instances[instanceId]
    return project.rootIds.includes(instanceId) && Boolean(instance && !instance.container
      && componentDefinitionBuiltinKey(project.definitions[instance.definitionId]) === 'guoling.html-program')
  }

  private async prepareSettingsBackground(runId: string, input: z.output<typeof courseConfigureInputSchema>['settings']['background']) {
    const resources: ComponentEdit[] = []
    if (!input?.source) return { background: input, resources }
    const { source, ...background } = input
    const image = await this.hostTools.readMediaSource(runId, source)
    if (!image.mimeType.startsWith('image/')) throw new ToolError('invalid-content', '背景需要图片来源')
    const prepare = this.options.prepareMedia ?? this.options.prepareImage
    if (!prepare) throw new ToolError('unsupported-resource-preparation', '当前宿主未配置图片解码能力')
    const admitted = await prepare(image, this.createId), provenance = image.source ?? this.images.get(source)?.source
    resources.push({ type: 'asset.add', asset: { ...admitted.meta, ...(provenance ? { source: provenance } : {}) }, bytes: Uint8Array.from(admitted.bytes) })
    return { background: { ...background, mode: background.mode ?? 'own' as const, assetId: admitted.meta.id }, resources }
  }

  /** Asset tools plan from the same observed paths as project.apply. */
  private componentContentTarget(snapshot: ComponentProjectSnapshot, request: ContentApplyRequest): ToolTarget | undefined {
    if (!('target' in request) || !request.target) return undefined
    const target = request.target, context = 'editingContext' in request ? request.editingContext : undefined
    const state = context ? { stateId: context.stateId } : {}
    const instanceTarget = (instanceId: string): ToolTarget => ({ kind: 'course-instance', instanceId,
      surfaceId: context?.surfaceId ?? courseInstanceScopeId(snapshot.model.project, instanceId)!, ...state })
    const required: ToolTarget = target.kind === 'instance' ? instanceTarget(target.instanceId)
      : target.container.kind === 'global' || target.container.kind === 'project' ? { kind: 'document' }
        : target.container.kind === 'surface' ? { kind: 'course-surface', surfaceId: target.container.surfaceId, ...state }
          : instanceTarget(target.container.instanceId)
    readTarget(snapshot.model, required)
    return required
  }

  private componentAssetPlacement(snapshot: ComponentProjectSnapshot, file: ComponentProjectFile): { container: ComponentContainer; index: number; target: ToolTarget } {
    const project = file.observedState ? resolveComponentPresentation(snapshot.model.project, file.observedState.surfaceId, file.observedState.stateId) : snapshot.model.project, target = file.target
    if (!target) throw new ToolError('invalid-target', '请选择工程中的页面或对象路径')
    if (target.kind === 'container') {
      const container = target.container
      const context: ToolTarget = container.kind === 'global' || container.kind === 'project' ? { kind: 'document' }
        : container.kind === 'surface' ? { kind: 'course-surface', surfaceId: container.surfaceId, ...(file.observedState ? { stateId: file.observedState.stateId } : {}) }
          : { kind: 'course-instance', surfaceId: file.observedState?.surfaceId ?? courseInstanceScopeId(project, container.instanceId)!,
            instanceId: container.instanceId, ...(file.observedState ? { stateId: file.observedState.stateId } : {}) }
      return { container: target.container, index: containerChildIds(project, target.container).length,
        target: context }
    }
    const instance = project.instances[target.instanceId], container = owningContainer(project, target.instanceId)
    if (!instance || !container) throw new ToolError('invalid-target', '捕获的对象已不存在')
    const surfaceId = file.observedState?.surfaceId ?? courseInstanceScopeId(project, instance.id)
    if (!surfaceId) throw new ToolError('invalid-target', '对象没有可用的所属容器或程序根')
    return { container, index: containerChildIds(project, container).indexOf(instance.id) + 1,
      target: { kind: 'course-instance', surfaceId, instanceId: instance.id, ...(file.observedState ? { stateId: file.observedState.stateId } : {}) } }
  }

  private async commitComponentAsset(runId: string, operationId: string, requestDigest: string, baseline: ComponentProjectSnapshot,
    command: ComponentOperationBatch, affected: string[], requiredTarget: ToolTarget = { kind: 'document' }): Promise<ToolResult> {
    const run = this.run(runId), session = this.registry.get(baseline.documentId)
    const current = await session.drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止，修改未提交')
    this.authorizeDocument(run, current)
    if (current.epoch !== baseline.epoch || current.model.kind !== 'course-v10' || !this.canWrite(run, current, requiredTarget))
      throw new ToolError('not-authorized', '原工程身份或写权限已变化')
    assertComponentCommandWritable(current.model.project, command, target => this.canWrite(run, current, target))
    const driver = this.drivers.find(value => value.kind === 'course-v10')
    if (!driver) throw new Error('V10 Driver 未注册')
    await driver.apply(current.model, command)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止，修改未提交')
    const result = await session.execute({ documentId: baseline.documentId, epoch: baseline.epoch, operationId,
      baseRevision: baseline.revision, actor: run.grant.actor, runId, runLeaseId: this.operationLease(runId, operationId, baseline.documentId), requestDigest,
      mutation: { type: 'command', command } }, { rebaseComponentExpectations: true })
    if (result.status === 'applied') {
      const before = session.readRevision(result.beforeRevision)
      const after = session.readRevision(result.revision)
      if (before && after) this.recordAppliedFootprints(runId, before, after.model, result.revision, [], [])
    }
    return { kind: 'document-operation', result, affected }
  }

  /** Downloads retain source metadata; a destination path identifies author content, never a caller-made asset identity. */
  private async fetchOpenImage(runId: string, operationId: string, requestDigest: string, input: { image: string; project?: string; path?: string }): Promise<ToolResult> {
    if (!input.path) {
      const fetched = await this.hostTools.openImageFile(runId, input.image)
      if (fetched.status !== 'ready') return { kind: 'read', data: fetched }
      const resource = await this.hostTools.registerFetchedImage(runId, fetched.file, fetched.source)
      return { kind: 'read', data: { status: 'ready', resource, htmlSource: `cw-result:${encodeURIComponent(resource)}`, mimeType: fetched.file.mimeType, width: fetched.width, height: fetched.height,
        byteLength: fetched.file.bytes.byteLength, source: fetched.source } }
    }
    const current = await this.componentProjectDocument(runId, input.project, 'write')
    const { snapshot, file } = this.componentProjectFiles.captureFile(runId, current, input.path, false, input.project)
    const placement = this.componentAssetPlacement(snapshot, file)
    if (file.observedState && placement.target.kind === 'course-surface') throw new ToolError('state-placement-unsupported', '展示状态页面不支持此文件资产插入；请使用具体对象的状态目标。')
    const instance = placement.target.kind === 'course-instance' ? snapshot.model.project.instances[placement.target.instanceId] : undefined
    const definition = instance && snapshot.model.project.definitions[instance.definitionId]
    const mode = componentDefinitionBuiltinKey(definition) === 'guoling.image' ? 'replace' : 'insert'
    const fetched = await this.hostTools.openImageFile(runId, input.image)
    if (fetched.status !== 'ready') return { kind: 'read', data: fetched }
    if (!this.options.prepareImage) throw new ToolError('unsupported-resource-preparation', '当前宿主未配置图片解码能力')
    const prepared = await prepareComponentImageApplication({ snapshot, target: placement.target, image: fetched.file, mode,
      source: fetched.source, container: placement.container, index: placement.index }, { prepareImage: this.options.prepareImage, createId: this.createId })
    const required = placement.target.kind === 'course-instance' && this.isProgramRoot(snapshot.model.project, placement.target.instanceId)
      ? placement.target : undefined
    return this.commitComponentAsset(runId, operationId, requestDigest, snapshot, prepared.command, [input.path], required)
  }

  /** Insert the same complete API 5 graph offered by the component panel as one undoable command. */
  private async applyImageResourceFile(runId: string, operationId: string, requestDigest: string,
    input: { project?: string; path: string; from: string; intent?: ContentApplyIntent }): Promise<ToolResult> {
    if (input.intent === 'style') throw new ToolError('invalid-input', '图片资源不能用于样式修改')
    const current = await this.componentProjectDocument(runId, input.project, 'write')
    const { snapshot, file } = this.componentProjectFiles.captureFile(runId, current, input.path, false, input.project)
    const placement = this.componentAssetPlacement(snapshot, file)
    if (file.observedState && placement.target.kind === 'course-surface') throw new ToolError('state-placement-unsupported', '展示状态页面不支持此文件资产插入；请使用具体对象的状态目标。')
    const image = await this.readImageResource(runId, snapshot.documentId, input.from)
    const source = image.source ?? this.images.get(input.from)?.source
    if (!this.options.prepareImage) throw new ToolError('unsupported-resource-preparation', '当前宿主未配置图片解码能力')
    const intent = input.intent ?? 'content'
    const instance = file.target?.kind === 'instance' ? snapshot.model.project.instances[file.target.instanceId] : undefined
    const definition = instance && snapshot.model.project.definitions[instance.definitionId]
    const isImage = componentDefinitionBuiltinKey(definition) === 'guoling.image'
    if (intent === 'redo' && instance && componentDefinitionBuiltinKey(definition) === 'guoling.shape') {
      if (input.project && this.handles.has(input.project)) this.resolve(this.handle(runId, input.project), snapshot, true)
      return this.replaceShapeWithReadyImage(runId, operationId, requestDigest, snapshot, file, placement, image, source, input.path)
    }
    if (file.observedState && intent === 'redo' && !isImage) throw new ToolError('state-placement-unsupported', '展示状态图片操作不能删除基础对象；请使用状态内的具体图片对象进行替换。')
    if (intent === 'content' && !isImage) throw new ToolError('invalid-target', '图片内容替换需要专业图片对象；向页面添加图片请使用 insert')
    const removeIds = intent !== 'redo' || isImage ? [] : file.target?.kind === 'instance' ? [file.target.instanceId]
      : file.target?.kind === 'container' ? [...containerChildIds(snapshot.model.project, file.target.container)] : []
    const prepared = await prepareComponentImageApplication({ snapshot, target: placement.target, image,
      mode: isImage && intent !== 'insert' ? 'replace' : 'insert', source, container: placement.container,
      index: removeIds.length ? file.target?.kind === 'instance' ? placement.index - 1 : 0 : placement.index },
      { prepareImage: this.options.prepareImage, createId: this.createId })
    const command = removeIds.length ? captureComponentOperation(snapshot.model.project, [
      ...removeIds.map(instanceId => ({ type: 'instance.remove' as const, instanceId })), ...prepared.command.edits,
    ]) : prepared.command
    const required = placement.target.kind === 'course-instance' && this.isProgramRoot(snapshot.model.project, placement.target.instanceId)
      ? placement.target : undefined
    return this.commitComponentAsset(runId, operationId, requestDigest, snapshot, command, [input.path], required)
  }

  /** Ready-image redo retains a plain carrier's geometry and declared interaction identity. */
  private async replaceShapeWithReadyImage(runId: string, operationId: string, requestDigest: string,
    snapshot: ComponentProjectSnapshot, file: ComponentProjectFile,
    placement: ReturnType<DocumentToolGateway['componentAssetPlacement']>, image: HostImageInput, source: AssetSource | undefined,
    path: string): Promise<ToolResult> {
    const project = snapshot.model.project
    if (file.target?.kind !== 'instance' || placement.target.kind !== 'course-instance') throw new ToolError('invalid-target', '图片重做需要整对象路径')
    const original = project.instances[file.target.instanceId], stateId = file.observedState?.stateId
    if (!original || original.childIds?.length || original.implementationOverride || original.attachments?.length)
      throw new ToolError('invalid-target', '图片重做仅支持没有子图或自定义实现的形状')
    if (stateId && !(placement.container.kind === 'surface' && placement.container.surfaceId === placement.target.surfaceId
      || placement.container.kind === 'instance' && placement.container.instanceId === placement.target.surfaceId))
      throw new ToolError('state-placement-unsupported', '状态内图片重做需要当前页面的直接形状对象')
    if (!stateId && componentContainers(project).some(surface => surface.presentation?.states.some(state => {
      const override = state.overrides[original.id]
      return override && (override.data !== undefined || override.style !== undefined)
    }))) throw new ToolError('state-placement-unsupported', '形状有专用状态内容或样式，不能将基础实现改为图片')
    const effective = stateId ? resolveComponentPresentation(project, placement.target.surfaceId, stateId) : project
    const selected = effective.instances[original.id]
    if (stateId && !selected.frame) throw new ToolError('state-placement-unsupported', '状态图片重做需要有明确几何的形状')
    const prepared = await prepareComponentImageApplication({ snapshot, target: placement.target, image, mode: 'insert', source,
      container: placement.container, index: placement.index - 1, frame: selected.frame },
      { prepareImage: this.options.prepareImage!, createId: this.createId })
    const inserted = prepared.command.edits.find(edit => edit.type === 'instance.insert')
    if (!inserted || inserted.type !== 'instance.insert' || inserted.instances.length !== 1) throw new ToolError('invalid-operation', '图片准备没有产生单一对象')
    const replacement = { ...inserted.instances[0]!, ...(selected.name !== undefined ? { name: selected.name } : {}),
      ...(selected.style !== undefined ? { style: structuredClone(selected.style) } : {}),
      ...(selected.playbackInitialVisibility !== undefined ? { playbackInitialVisibility: selected.playbackInitialVisibility } : {}),
      ...(selected.visibility !== undefined ? { visibility: structuredClone(selected.visibility) } : {}),
      ...(selected.flowPlacement !== undefined ? { flowPlacement: structuredClone(selected.flowPlacement) } : {}),
      ...(selected.flowLayout !== undefined ? { flowLayout: structuredClone(selected.flowLayout) } : {}), visible: selected.visible !== false }
    const readPaths: string[][] = [['instances', original.id], ['@owner', original.id], ['definitions', original.definitionId]]
    if (!stateId) componentContainers(project).forEach(surface => readPaths.push(['@surface', surface.id, 'presentation']))
    const edits: ComponentEdit[] = prepared.command.edits.filter(edit => edit.type !== 'instance.insert' && edit.type !== 'surface.presentation.set')
    if (!stateId) {
      edits.push({ type: 'instance.definition.set', instanceId: original.id, definitionId: replacement.definitionId },
        { type: 'data.set', instanceId: original.id, path: [], value: replacement.data })
    } else {
      edits.push({ ...inserted, instances: [replacement] }, { type: 'instance.patch', instanceId: original.id, patch: { visible: false } })
      for (const behavior of Object.values(effective.instances)) {
        if (componentDefinitionBuiltinKey(effective.definitions[behavior.definitionId]) !== 'guoling.interactions') continue
        const rules = interactionRules(behavior)
        const value = remapComponentInteractionData(behavior.data, { instances: new Map([[original.id, replacement.id]]), surfaces: new Map(),
          rules: new Map(rules.map(rule => [rule.id, rule.id])), actions: new Map(rules.flatMap(rule => rule.actions.map(step => [step.id, step.id]))) })
        if (equalComponentValue(value, behavior.data)) continue
        if (!instanceWithinScope(effective, behavior.id, placement.target.surfaceId))
          throw new ToolError('state-placement-unsupported', '形状有跨页面或全局互动引用，不能仅替换一个展示状态')
        readPaths.push(['instances', behavior.id, 'data'], ['instances', behavior.id, 'definitionId'], ['@owner', behavior.id])
        edits.push({ type: 'data.set', instanceId: behavior.id, path: [], value })
      }
    }
    const command = captureComponentOperation(project, stateId ? presentationComponentEdits(project, placement.target.surfaceId, stateId, edits) : edits)
    command.expected = [...new Map([...command.expected, ...readPaths.map(dependency => ({ path: dependency, ...componentValueAt(project, dependency) })),
      ...this.contentReadExpectations(runId, snapshot, [...command.expected.map(item => item.path), ...readPaths])]
      .map(expected => [JSON.stringify(expected.path), expected])).values()]
    return this.commitComponentAsset(runId, operationId, requestDigest, snapshot, command, [path])
  }

  private async useLibraryComponent(runId: string, operationId: string, requestDigest: string,
    input: { packageId: string; version?: string; sourceId?: string; project?: string; path: string; rootIds?: string[];
      inputs?: InsertLibraryOptions['inputs']; placement?: InsertLibraryOptions['placement']; stateBindings?: Record<string, string> }): Promise<ToolResult> {
    const current = await this.componentProjectDocument(runId, input.project, 'read')
    const { snapshot, file } = this.componentProjectFiles.captureFile(runId, current, input.path, false, input.project)
    if (file.observedState) throw new ToolError('state-placement-unsupported', '组件库图结构插入属于基础内容；请明确选择基础页面或对象目标。')
    const placement = this.componentAssetPlacement(snapshot, file)
    const component = await this.hostTools.libraryComponent(runId, input.packageId, input.version, input.sourceId)
    if (component.status !== 'ready') return { kind: 'read', data: component }
    const local = input.placement === 'local' && file.target?.kind === 'instance'
      ? componentLibraryLocalContainer(snapshot.model.project, file.target.instanceId) : undefined
    const container = local ?? placement.container
    const references = this.authoringReferences(runId, snapshot)
    const planned = prepareComponentLibraryApplication(snapshot.model.project, component.entry, {
      container, index: local ? containerChildIds(snapshot.model.project, local).length : placement.index,
      rootIds: input.rootIds, inputs: input.inputs, placement: input.placement, stateBindings: input.stateBindings,
      resolveInputReference: reference => {
        if (reference.kind === 'asset') return reference.id // Current authorized project resource owner checks existence.
        const matches = (value: CourseAuthoringReference): string | undefined => reference.kind === 'instance' && value.kind === 'instance'
          ? value.instanceId : reference.kind === 'surface' && value.kind === 'surface' ? value.surfaceId : undefined
        const observed = references.get(reference.id)
        const resolved = observed && matches(observed)
        if (resolved) return resolved
        if (!observed && [...references.values()].some(value => matches(value) === reference.id)) return reference.id
        throw new ToolError('unobserved-reference', `资产输入“${reference.role}”需要本任务已观察的${reference.kind === 'instance' ? '对象' : '基础页面'}引用`,
          { inputField: `inputs.${reference.role}`, phase: 'planning', reference: reference.id, commit: 'not_committed' })
      },
      ...(file.target?.kind === 'instance' ? { targetBindings: { navigation: file.target.instanceId } } : {}),
      createId: kind => `${kind}_${this.createId()}` })
    const required = container.kind === 'instance'
      ? { kind: 'course-instance' as const, surfaceId: courseInstanceScopeId(snapshot.model.project, container.instanceId)!, instanceId: container.instanceId }
      : container.kind === 'surface' ? { kind: 'course-surface' as const, surfaceId: container.surfaceId } : { kind: 'document' as const }
    const result=await this.commitComponentAsset(runId, operationId, requestDigest, snapshot, planned.command, [input.path], required)
    if (result.kind === 'document-operation' && ['applied', 'unchanged'].includes(result.result.status)) {
      const committed = 'revision' in result.result ? this.registry.get(snapshot.documentId).readRevision(result.result.revision) : undefined
      if (committed && committed.model.kind === 'course-v10') {
        const project = committed.model.project
        const products = planned.rootIds.flatMap(instanceId => {
          const target = this.captureCreatedInstance(runId, committed, instanceId), instance = project.instances[instanceId]
          return target && instance ? [{ operationIndex: 0, tool: 'asset.use', target, instanceId, name: instance.name ?? '',
            role: project.definitions[instance.definitionId]?.role ?? 'mixed', container: owningContainer(project, instanceId), commit: 'committed' as const }] : []
        })
        if (products.length) { result.products = products; result.affected = products.map(product => product.target) }
      }
    }
    return result.kind==='document-operation' && planned.diagnostics.length ? {...result,advisories:planned.diagnostics.map(value=>({step:1,code:'authoring-preserved' as const,message:value.message}))}:result
  }

  /** Save the actual selected author graph and its resource closure into the existing managed catalog. */
  private librarySelection(runId: string, current: ComponentProjectSnapshot, path?: string, selector?: string): string[] {
    if (path) {
      const { file } = this.componentProjectFiles.captureFile(runId, current, path, false, selector)
      if (file.observedState) throw new ToolError('state-placement-unsupported', '组件库图结构操作属于基础内容；请明确选择基础对象目标。')
      if (file.target?.kind !== 'instance') throw new ToolError('invalid-target', '请指定工程对象文件路径')
      return [file.target.instanceId]
    }
    const selected = this.run(runId).grant.documents.find(doc => doc.documentId === current.documentId)?.selection ?? []
    const ids = [...new Set(selected.flatMap(target => target.kind === 'course-instance' ? [target.instanceId] : []))]
    if (!ids.length) throw new ToolError('selection-required', '本次任务没有绑定对象选区，请先选择对象或指定对象路径')
    if (ids.some(id => !current.model.project.instances[id])) throw new ToolError('target-conflict', '任务绑定的部分对象已不存在')
    return ids
  }

  private async updateLibraryComponent(runId: string, operationId: string, requestDigest: string,
    input: { packageId: string; version?: string; project?: string; path?: string }): Promise<ToolResult> {
    const current = await this.componentProjectDocument(runId, input.project, 'write')
    const roots = this.librarySelection(runId, current, input.path, input.project)
    const definitions = [...new Set(roots.map(id => current.model.project.instances[id]!.definitionId))]
    if (definitions.length !== 1) throw new ToolError('target-ambiguous', '选中对象使用不同组件定义，请指定要更新的对象路径')
    const component = await this.hostTools.libraryComponent(runId, input.packageId, input.version)
    if (component.status !== 'ready') return { kind: 'read', data: component }
    const command = captureComponentOperation(current.model.project,
      planCourseComponentPackageReplacement(current.model.project, definitions[0]!, component.entry))
    return this.commitComponentAsset(runId, operationId, requestDigest, current, command, input.path ? [input.path] : [])
  }

  private async saveLibraryComponent(runId: string, operationId: string, input: { project?: string; path?: string; title?: string; description?: string;
    scope?: 'objects' | 'page' | 'structure'; pages?: string[]; subject?: string[]; schoolStage?: string[]; tags?: string[] }): Promise<ToolResult> {
    const current = await this.componentProjectDocument(runId, input.project, 'read')
    const { project, resources } = current.model, scope = input.scope ?? 'objects'
    const roots = scope === 'objects' ? this.librarySelection(runId, current, input.path, input.project) : undefined
    const pagePaths = scope === 'page' ? input.path ? [input.path] : input.pages : input.pages
    if (scope === 'page' && pagePaths?.length !== 1) throw new ToolError('selection-required', '页面模板需要指定一个已观察页面路径')
    const surfaceIds = scope === 'objects' ? undefined : pagePaths?.map(path => {
      const { file } = this.componentProjectFiles.captureFile(runId, current, path, false, input.project)
      if (file.observedState || file.target?.kind !== 'container' || file.target.container.kind !== 'surface')
        throw new ToolError('invalid-target', '页面模板或结构需要基础页面路径')
      return file.target.container.surfaceId
    }) ?? componentSurfaces(project).map(surface => surface.id)
    const instance = roots?.length ? project.instances[roots[0]] : undefined
    const title = input.title || (scope === 'page' ? componentContainers(project).find(surface => surface.id === surfaceIds![0])!.title
      : scope === 'structure' ? '课程结构' : roots!.length > 1 ? '组合组件' : instance?.name || (instance && project.definitions[instance.definitionId]?.title) || '组件')
    const extracted = extractComponentLibraryApplication(project, resources, { rootIds: roots, surfaceIds,
      kind: scope === 'objects' ? 'objects' : scope, title })
    const course = current.binding.kind === 'file' ? current.binding.path.replace(/\\/g, '/').split('/').at(-1)! : current.binding.suggestedName
    const result = await this.hostTools.saveLibraryComponent(runId, operationId, { entry: extracted.entry, sourceCourse: course,
      ...(input.description ? { description: input.description } : {}), ...(input.subject ? { subject: [...new Set(input.subject)] } : {}),
      ...(input.schoolStage ? { schoolStage: [...new Set(input.schoolStage)] } : {}), ...(input.tags ? { tags: [...new Set(input.tags)] } : {}) })
    return result.kind === 'read' && extracted.diagnostics.length ? { ...result, data: { result: result.data, diagnostics: extracted.diagnostics } } : result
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
    expectedDocument?: DocumentSaveExpectedDocument, hostTaskTargets?: readonly unknown[]): Promise<ToolResult> {
    return this.executeIdentifiedCall(runId, this.operationIdentity(runId, callId), input, perform, expectedDocument, hostTaskTargets)
  }
  private async executeIdentifiedCall(runId: string, operationId: string, input: ModelToolCall,
    perform?: (operationId: string, requestDigest: string, call: ModelToolCall) => Promise<ToolResult>,
    expectedDocument?: DocumentSaveExpectedDocument, hostTaskTargets?: readonly unknown[]): Promise<ToolResult> {
    try {
      const call = structuredClone(input), digest = this.operationRequestDigest(call, expectedDocument, hostTaskTargets), key = operationId
      this.captureOperationLeases(runId, operationId)
      const previousDigest = this.callDigests.get(key)?.digest
      if (previousDigest && previousDigest !== digest) return Promise.resolve({ kind: 'error', code: 'operation-payload-mismatch', message: '同一调用编号不能提交不同内容' })
      if (!this.run(runId).stopped) this.callDigests.set(key, { runId, digest,
        retain: !isOrdinaryTool(input.name) || ordinaryToolEffect(input.name, input.input) !== null })
      const pending = this.pending.get(key)
      if (pending) return pending.digest === digest ? pending.result : Promise.resolve({ kind: 'error', code: 'operation-payload-mismatch', message: '同一调用编号不能提交不同内容' })
      const result = (perform ? perform(operationId, digest, call) : this.invoke(runId, operationId, digest, call, input, expectedDocument, hostTaskTargets))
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
    if (snapshot.model.kind !== 'course-v10' || target.kind !== 'document')
      throw new ToolError('invalid-target', '创作工作流需绑定本次已授权的正式 GLX 工程')
    const files = this.componentProjectFiles.creationPageFiles(runId, snapshot as ComponentProjectSnapshot, project, paths)
    const pages = files.map(file => this.componentAssetPlacement(snapshot as ComponentProjectSnapshot, file).target)
    if (!pages.length || !pages.every((page): page is Extract<ToolTarget, { kind: 'course-surface' }> => page.kind === 'course-surface'))
      throw new ToolError('invalid-target', '创作工作流至少需要一个已存在的正式页面目标')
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
      const current = await this.rebaseTaskTargetContext(runId, context)
      const page = this.resolve(this.handle(runId, current.project), current.snapshot, true)
      if (page.kind !== 'course-surface') throw new ToolError('invalid-target', '正式页面交付只接受已存在的页面目标')
      if (basis && (basis.documentId !== current.snapshot.documentId || basis.epoch !== current.snapshot.epoch))
        throw new ToolError('invalid-target', '一个页面工作单元必须属于同一正式工程会话')
      basis = current.snapshot
      if (!pages.some(value => documentDigest(value) === documentDigest(page))) pages.push(page)
    }
    return this.nativeDocumentGrant(this.run(runId), basis!, pages[0]!, pages)
  }

  /** Resolve declared cross-page endpoints on the same canonical revision the delivery gate checked. */
  async prepareCreationLinks(runId: string, selector: string, expected: DocumentSaveExpectedDocument,
    links: readonly CreationSceneLink[], pages: ReadonlyMap<string, string>): Promise<CreationLinkOperation[]> {
    const selected = this.handle(runId, selector)
    const snapshot = await this.registry.get(selected.documentId).drain()
    this.assertExpectedMutationDocument(snapshot, expected)
    if (snapshot.model.kind !== 'course-v10' || this.resolve(selected, snapshot, true, false).kind !== 'document')
      throw new ToolError('invalid-target', '跨组接线需要本次正式 GLX 工程')
    return planCreationSceneLinks(snapshot.model.project, links, path => pages.get(path.replace(/\\/g, '/').replace(/^\.\//u, '')))
  }

  /** A prior run may own the plan. Only its stable surface identities survive transfer. */
  async bindCreationLinkOperations(runId: string, expected: DocumentSaveExpectedDocument, operations: readonly CreationLinkOperation[]): Promise<BatchMutationCall[]> {
    const run = this.run(runId), snapshot = await this.registry.get(expected.documentId).drain()
    this.assertExpectedMutationDocument(snapshot, expected)
    this.authorizeDocument(run, snapshot)
    const handles = new Map<string, Promise<string>>()
    return Promise.all(operations.map(async ({ surfaceId, stateId, rule }) => {
      const target = { kind: 'course-surface', surfaceId, ...(stateId ? { stateId } : {}) } as const
      if (!this.canWrite(run, snapshot, target)) throw new ToolError('not-authorized', '源页面不在本次任务的可写范围内')
      const key = documentDigest(target)
      const handle = handles.get(key) ?? this.issueTarget(runId, snapshot.documentId, target, { observed: snapshot })
      handles.set(key, handle)
      return { name: 'interaction.update', input: { target: await handle, change: { kind: 'add', rule } } }
    }))
  }

  /** A child-view continuation reissues current authority from the owner's receipt, never old handles. */
  async prepareNativeDocumentResume(runId: string, delivery: import('../../shared/workbench/toolPorts').NativeDocumentDelivery): Promise<import('../../shared/workbench/toolPorts').NativeDocumentGrant> {
    const run = this.run(runId)
    const snapshot = await this.registry.get(delivery.documentId).drain()
    this.authorizeDocument(run, snapshot)
    if (snapshot.epoch !== delivery.epoch) throw new ToolError('stale-epoch', '原工程会话已重开；请由父任务在当前页面重新委派')
    if (snapshot.model.kind !== 'course-v10') throw new ToolError('unsupported-document', '原页面工程格式已变化')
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
  taskTargetContext(runId: string, target?: { project?: string; path: string; region?: import('../../shared/contracts/component-platform').ComponentFrame }, resumeContext?: unknown) {
    return this.componentProjectFiles.taskTargetContext(runId, target, resumeContext)
  }
  /** Existing source owner supplies exact local bytes to Workflow candidate sealing. */
  prepareTaskTargetInputs(runId: string, target?: import('../../shared/workbench/toolPorts').DelegationTarget,
    resumeContext?: unknown, sources: readonly import('../../shared/workbench/toolPorts').PreparedTaskSource[] = [], includeSnapshot = false) {
    return this.componentProjectFiles.prepareTaskTargetInputs(runId, target, resumeContext, sources, includeSnapshot)
  }
  private async rebaseTaskTargetContext(runId: string, context: unknown) {
    const frozen = z.object({ documentId: z.string().min(1), epoch: z.string().min(1),
      target: z.union([z.object({ kind: z.literal('instance'), instanceId: z.string().min(1) }),
        z.object({ kind: z.literal('container'), container: componentContainerSchema, index: z.number().int().nonnegative().optional() })]),
      editingContext: z.object({ surfaceId: z.string().min(1), stateId: z.string().nullable() }).optional(),
      fileKind: z.string().optional(), regionStatus: z.string().optional(), region: z.unknown().optional(),
    }).parse(context)
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const snapshot = await this.registry.get(frozen.documentId).drain()
    this.authorizeDocument(run, snapshot)
    if (snapshot.epoch !== frozen.epoch) throw new ToolError('stale-epoch', '原子任务的工程会话已重开；旧目标不能续接当前工程。')
    if (snapshot.model.kind !== 'course-v10') throw new ToolError('unsupported-document', '原子任务的工程格式已变化')
    const state = frozen.editingContext?.stateId ? { surfaceId: frozen.editingContext.surfaceId, stateId: frozen.editingContext.stateId } : undefined
    const target = this.componentAssetPlacement(snapshot as ComponentProjectSnapshot,
      { path: '', kind: 'structure', target: frozen.target, ...(state ? { observedState: state } : {}) }).target
    const project = this.capture(runId, snapshot, target, this.canWrite(run, snapshot, target))
    const region = frozen.regionStatus === 'explicit' || frozen.regionStatus === undefined ? componentFrameSchema.safeParse(frozen.region) : undefined
    return { snapshot: snapshot as ComponentProjectSnapshot, project, target: frozen.target, fileKind: frozen.fileKind,
      ...(region?.success ? { region: region.data } : {}) }
  }

  private async componentProjectDocument(runId: string, selector: string | undefined, access: 'read' | 'write', allowGraph = false): Promise<ComponentProjectSnapshot> {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    const authorized = new Set(run.grant.documents.map(document => document.documentId))
    const courses = this.registry.listIdentities().filter(snapshot => authorized.has(snapshot.documentId) && snapshot.kind === 'course-v10')
    const normalize = (value: string) => value.replace(/\\/g, '/').toLowerCase()
    const wanted = selector === undefined ? undefined : normalize(selector)
    let found = wanted === undefined ? run.currentCourseDocumentId
      ? courses.filter(snapshot => snapshot.documentId === run.currentCourseDocumentId) : courses : this.handles.has(selector!)
      ? courses.filter(snapshot => snapshot.documentId === this.handle(runId, selector!).documentId)
      : courses.filter(snapshot => {
        const filename = normalize(snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName)
        const base = filename.split('/').at(-1)!
        return filename === wanted || filename.endsWith(`/${wanted}`) || base === wanted || nativeProjectStem(base) === wanted
      })
    const openProject = this.hostTools.projectFileServices()?.openProject
    if (!found.length && selector !== undefined && isNativeProjectFilename(selector) && openProject) {
      const opened = await openProject({ runId, path: selector, fileAccess: run.grant.fileAccess })
      await this.completeOpenedDocument(runId, opened, { selection: 'preserve' })
      const identity = this.registry.get(opened.documentId).readIdentity()
      if (identity.kind === 'course-v10') found = [identity]
    }
    if (found.length !== 1) throw new ToolError(found.length ? 'project-ambiguous' : 'project-not-found', found.length ? '本任务有多个课件，请指定project文件名' : '本任务没有可用的Project V10工程')
    await this.options.prepareInput?.(found[0]!.documentId)
    const prepared = await this.registry.get(found[0]!.documentId).drain()
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (prepared.model.kind !== 'course-v10') throw new ToolError('invalid-target', '课件文档已改变')
    const snapshot = prepared as ComponentProjectSnapshot
    this.authorizeDocument(run, snapshot)
    let writableSelection = false
    if (access === 'write' && selector && this.handles.has(selector)) {
      const target = this.resolve(this.handle(runId, selector), snapshot, true)
      writableSelection = target.kind === 'course-instance' || target.kind === 'course-surface'
        || allowGraph && target.kind === 'spatial-graph'
    }
    if (access === 'write' && !this.canWrite(run, snapshot, { kind: 'document' }) && !writableSelection
      && !run.grant.documents.find(document => document.documentId === snapshot.documentId)?.writable.some(target =>
        (target.kind === 'course-surface' || target.kind === 'course-instance' || allowGraph && target.kind === 'spatial-graph') && this.canWrite(run, snapshot, target)))
      throw new ToolError('not-authorized', '本次任务没有整份作品或所选内容的写权限')
    return snapshot
  }

  private async projectDiscovery(runId: string): Promise<readonly ComponentDiscoveryEntry[]> {
    const run = this.run(runId), entries: ComponentDiscoveryEntry[] = []
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    // A document grant is the existing read boundary; writable selections do not narrow it.
    for (const document of run.grant.documents) {
      const snapshot = await this.registry.get(document.documentId).drain()
      if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
      this.authorizeDocument(run, snapshot)
      if (snapshot.model.kind !== 'course-v10') continue
      const project = snapshot.model.project
      const reference = snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName
      entries.push(...createProjectDefinitionDiscoveryEntries(project, {
        definitionIds: Object.keys(project.definitions), instanceIds: Object.keys(project.instances),
      }).map(entry => ({ ...entry, project: reference })))
    }
    return entries
  }

  private componentProjectScope(runId: string, selector: string | undefined, snapshot: ComponentProjectSnapshot): ComponentProjectFileScope {
    const run = this.run(runId)
    if (!selector && run.grant.delegatedDocument?.documentId === snapshot.documentId && run.grant.delegatedDocument.targets?.length)
      return { kind: 'surfaces', surfaces: run.grant.delegatedDocument.targets.map(target => ({ surfaceId: target.surfaceId,
        ...(target.stateId ? { state: { surfaceId: target.surfaceId, stateId: target.stateId } } : {}) })) }
    if (!selector && run.grant.delegatedDocument?.documentId === snapshot.documentId) selector = run.contentTarget
    if (!selector || !this.handles.has(selector)) return { kind: 'document' }
    const target = this.resolve(this.handle(runId, selector), snapshot, false)
    const state = (target.kind === 'course-instance' || target.kind === 'course-surface') && target.stateId
      ? { state: { surfaceId: target.surfaceId, stateId: target.stateId } } : {}
    if (target.kind === 'spatial-graph') return { kind: 'graph', surfaceId: target.surfaceId, graph: target.graph, graphId: target.graphId }
    return target.kind === 'course-instance' ? { kind: 'instance', instanceId: target.instanceId, ...state }
      : target.kind === 'course-surface' ? { kind: 'surface', surfaceId: target.surfaceId, ...state } : { kind: 'document' }
  }

  /** Apply to the identified Session. Read handles never confer write authority. */
  private async editOrdinaryTarget(runId: string, operationId: string, digest: string, call: ModelToolCall,
    expectedDocument?: DocumentSaveExpectedDocument): Promise<ToolResult> {
    const input = (call.name === 'file.patch' ? targetPatch : targetWrite).parse(call.input)
    const handle = this.handle(runId, input.target)
    const patch = !('content' in input)
    const snapshot = await this.drainEditTarget(handle)
    // For a source patch the document identifies the version. Each matched
    // range below must be writable before the single transaction can start.
    const ranges = patch && handle.target.kind === 'document' && isSourceDocumentModel(snapshot.model)
    if (ranges && (handle.readOnly || handle.lease !== this.run(runId).documentLeases.get(handle.documentId)))
      throw new ToolError('not-authorized', '此句柄只读或本次写入授权已失效')
    const target = this.resolve(handle, snapshot, !ranges)
    this.assertExpectedMutationDocument(snapshot, expectedDocument)
    if (input.expectedVersion && input.expectedVersion !== sourceDocumentVersion(snapshot))
      throw new ToolError('target-conflict', '文档版本已改变，请读取当前稿')
    if (target.kind === 'document' && isSourceDocumentModel(snapshot.model)) {
      const source = snapshot.model.source
      let basis = source
      if (patch && handle.revision !== snapshot.revision) {
        const prior = this.registry.get(snapshot.documentId).readRevision(handle.revision)
        if (!prior || prior.epoch !== snapshot.epoch || !isSourceDocumentModel(prior.model))
          throw new ToolError('target-conflict', '原稿已不可用，请重新读取')
        basis = prior.model.source
      }
      const edits = patch ? matchTextPatches(source, input, isHtmlDocument(snapshot), basis)
        : [{ from: 0, to: source.length, text: input.content }]
      const handles = edits.map(({ from, to }) => {
        const range = { kind: 'markdown-range' as const, from, to }
        if (!this.canWrite(this.run(runId), snapshot, range)) throw new ToolError('not-authorized', '修改超出本次授权范围')
        return this.capturedHandle(runId, snapshot, range, true)
      })
      return this.applyCanonicalMutations(runId, operationId, digest,
        edits.map(({ text }) => ({ name: 'text.replace', input: { target: input.target, content: text } })), call.input,
        { handles, replaceFile: !patch }, input.expectedVersion ? snapshot : expectedDocument)
    }
    const view = readEditableTargetContent(snapshot.model, target)
    const content = patch ? applyTextPatches(view.text, matchTextPatches(view.text, input, false)) : input.content
    const format = editableReplacementFormat(content, view.format)
    return this.applyCanonicalMutations(runId, operationId, digest,
      [{ name: 'text.replace', input: { target: input.target, content, ...(format === 'html' && { format }) } }],
      call.input, undefined, input.expectedVersion ? snapshot : expectedDocument)
  }

  private async invokeOrdinary(runId: string, operationId: string, requestDigest: string, call: ModelToolCall,
    expectedDocument?: DocumentSaveExpectedDocument, product?: import('../../shared/workbench/workflow').WorkflowProductContract): Promise<ToolResult> {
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
        resolveHandle: handle => this.currentDeliveryDocument(runId, handle) }, call.name, args)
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
      const current = call.name === 'file.write' || call.name === 'file.patch'
        ? await this.componentProjectDocument(runId, parsed.project, 'write', true) : undefined
      if (current && expectedDocument) this.assertExpectedMutationDocument(current, expectedDocument)
      return executeOrdinaryProject(this.componentProjectFiles, runId, operationId, requestDigest, call, current)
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
        target => this.invoke(runId, `${operationId}:observe`, requestDigest, { name: 'view.observe', input: target })
          .catch(error => this.error(error)),
        (index, name, step) => this.invokeViewAction(runId, `${operationId}:step:${index + 1}`, name, step, operationId)
          .catch(error => this.error(error)),
        () => run.currentObservationCarrier === 'html' || run.stopped ? null : this.hostTools.viewActionIdentity(runId)))
    }
    if (call.name === 'view.observe') {
      const input = viewObserveInputSchema.parse(call.input)
      if (run.grant.frozenReview) {
        const frozen = run.grant.frozenReview
        if ('target' in input || 'project' in input && input.project !== undefined)
          throw new ToolError('invalid-frozen-review-target', '冻结检查使用给定的 scope path，不接受正式文档句柄或其他工程')
        if (input.detail === 'errors' || input.cursor || input.query || input.offset !== undefined || input.limit !== undefined)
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
        if ('path' in input && !input.project) {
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
                await this.options.prepareInput?.(opened.documentId)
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
        if (input.clip) throw new ToolError('unsupported-clip', 'HTML 观察当前不接受 clip，请省略 clip 获取实际 viewport 画面')
        const action = htmlObservationAction(input)
        const result = await this.hostTools.executeHtmlAction(runId, snapshot, { ...action, operationId })
        if (result.kind === 'read' && action.name !== 'html.errors') {
          run.currentHtmlDocumentId = snapshot.documentId
          run.currentObservationCarrier = 'html'
        }
        return result
      }
      if (!('target' in input) && !('path' in input))
        throw new ToolError('observation-target-required', '请提供要观察的页面 target 或 path')
      if (input.detail === 'errors') throw new ToolError('invalid-target', 'errors 只适用于网页预览')
      const result = await this.hostTools.observePage({ runId, operationId,
        resolveFileTarget: async (selector, path) => {
          const snapshot = await this.componentProjectDocument(runId, selector, 'read')
          const project = snapshot.model.project
          let locationId = componentProjectSurfaceId(project, path)
          if (!locationId) {
            const target = componentProjectFiles(project, snapshot.model.resources).find(file => file.path === path)?.target
            if (!target) return null
            locationId = target.kind === 'instance' ? courseInstanceScopeId(project, target.instanceId)
              : target.container.kind === 'surface' ? target.container.surfaceId
                : target.container.kind === 'instance' ? courseInstanceScopeId(project, target.container.instanceId)
                  : project.entry?.rootInstanceId ?? project.rootIds[0]
          }
          if (!locationId) return null
          const selected = selector && this.handles.has(selector) ? this.resolve(this.handle(runId, selector), snapshot, false) : undefined
          const selectedState = (selected?.kind === 'course-surface' || selected?.kind === 'course-instance') && selected.surfaceId === locationId
            ? selected.stateId : undefined
          const stateId = observationEntryState(project, locationId, selectedState)
          return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
            projectId: project.id, locationId, stateId }
        },
        resolveTarget: async handle => {
          const observed = await this.resolveObservationTarget(runId, handle)
          const snapshot = await this.registry.get(observed.documentId).drain()
          if (snapshot.revision !== observed.revision) return null
          if (snapshot.model.kind === 'course-v10') {
            const project = snapshot.model.project, target = observed.target
            const locationId = target.kind === 'document' ? project.entry?.rootInstanceId ?? project.rootIds[0]
              : target.kind === 'course-surface' || target.kind === 'course-instance' ? target.surfaceId : undefined
            const surface = componentContainers(project).find(value => value.id === locationId)
            if (!locationId || !project.instances[locationId]) return null
            const selectedState = target.kind === 'course-instance' || target.kind === 'course-surface' ? target.stateId : undefined
            const stateId = observationEntryState(project, locationId, selectedState)
            if (stateId && !surface?.presentation?.states.some(state => state.id === stateId)) return null
            return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
              projectId: project.id, locationId, stateId }
          }
          return null
        } }, input)
      if (result.kind === 'read') run.currentObservationCarrier = 'course'
      return result
    }
    throw new ToolError('unsupported-tool', '请使用已授权的文件路径、当前目标或来源')
  }

  private async invoke(runId: string, operationId: string, requestDigest: string, call: ModelToolCall, originalCall = call,
    expectedDocument?: DocumentSaveExpectedDocument, hostTaskTargets?: readonly unknown[],
    product?: import('../../shared/workbench/workflow').WorkflowProductContract): Promise<ToolResult> {
    const run = this.run(runId)
    // Durable replay precedes target validation: a successful call has already changed that target.
    const receipt = this.findReceipt(runId, operationId, requestDigest)
    if (receipt) return receipt
    if (call.name === 'view.check' || call.name === 'course.importPptx' || call.name === 'asset.save' || call.name === 'asset.import' || call.name === 'asset.delete' || call.name === 'artifact.save' || call.name.startsWith('office.')) {
      const imported = await this.hostTools.lookup(runId, operationId, requestDigest, call.name)
      if (imported) return imported
    }
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    if (isOrdinaryTool(call.name)) return this.invokeOrdinary(runId, operationId, requestDigest, call, expectedDocument, product)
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
    if (call.name === 'course.importPptx') return (await import('./CourseImportTools.js')).pptxImportRegistration.handler({ import: async input => {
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
    if (office) return office.handler({ runId, operationId, host: this.hostTools }, call.input)
    const projectTool = projectFileRegistration(call.name)
    if (projectTool) return projectTool.handler({ projectFiles: async (name, input) => {
      if (name === 'project.apply') {
        const parsed = componentProjectFileSchemas[name].parse(input)
        const current = await this.componentProjectDocument(runId, parsed.project, 'write', true)
        if (expectedDocument) {
          this.assertExpectedMutationDocument(current, expectedDocument)
          return this.componentProjectFiles.execute(runId, operationId, requestDigest, name, input, undefined, current)
        }
        if ('from' in parsed && parsed.from && parsed.intent !== 'surface.add' && parsed.intent !== 'enhance' && parsed.intent !== 'program.set' && (this.images.has(parsed.from) || this.hostTools.isImageSource(parsed.from))) {
          const { file } = this.componentProjectFiles.captureFile(runId, current, parsed.path, false, parsed.project)
          // File-bound assets retain their identity through the existing file owner.
          // Only object/page targets use professional-image insertion or replacement.
          if (file.kind !== 'asset' && !file.programMember) return this.applyImageResourceFile(runId, operationId, requestDigest, { ...parsed, intent: parsed.intent })
        }
      }
      return this.componentProjectFiles.execute(runId, operationId, requestDigest, name, input)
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
      fetchImage: input => this.fetchOpenImage(runId, operationId, requestDigest, input),
      useAsset: input => this.useLibraryComponent(runId, operationId, requestDigest, input),
      saveAsset: input => this.saveLibraryComponent(runId, operationId, input),
      importAsset: input => this.hostTools.changeLibrary(runId, operationId, { kind: 'import', ...input }),
      deleteAsset: input => this.hostTools.changeLibrary(runId, operationId, { kind: 'delete', ...input }),
      updateAsset: input => this.updateLibraryComponent(runId, operationId, requestDigest, input),
      }, call.input)
      return result
    }
    const gateway = gatewayToolRegistration(call.name)
    if (gateway) return gateway.handler({
      readTarget: (name, input) => this.read(runId, name, input),
      readRecipes: async () => ({ kind: 'read', data: { recipes: RECIPE_CATALOG,
        note: 'fields.value 是 UI 模板例文，不是当前任务事实；请提供真实业务内容。通用反馈、可推导模式/初值/步长、空绑定等配置可省略。' } }),
      inspectRemix: async input => {
        const handle = this.handle(runId, input.target)
        await this.options.prepareInput?.(handle.documentId)
        const snapshot = await this.registry.get(handle.documentId).drain(), target = this.resolve(handle, snapshot, false)
        if (snapshot.model.kind !== 'course-v10') throw new ToolError('invalid-target', '参考改写需要果铃工程')
        if (input.scope === 'course') {
          if (target.kind !== 'document' && target.kind !== 'course-surface') throw new ToolError('invalid-target', '整课模板字段需要已观察文档或页面')
          const document = { kind: 'document' } as const
          const writable = handle.writable && this.canWrite(this.run(runId), snapshot, document)
          const inspected = this.capture(runId, snapshot, document, writable, handle.readOnly)
          const issues: string[] = []
          const fields = new Map(inspectCourseTemplateFields(snapshot.model.project, issues).map((field, index) => [`f${index + 1}`, field]))
          this.handle(runId, inspected).templateFields = fields
          return { kind: 'read', data: { target: inspected, ...(issues.length ? { issues } : {}), fields: Array.from(fields, ([id, field]) => ({
            id, owner: field.owner, original: field.original,
            ...(field.label !== field.original ? { label: field.label } : {}),
            ...(field.property !== '正文' ? { property: field.property } : {}),
          })) } }
        }
        if (target.kind !== 'course-surface') throw new ToolError('invalid-target', '参考页改写需要已观察页面')
        const preview = inspectCourseRemixSlots(snapshot.model.project, target.surfaceId)
        const inspected = this.refreshReadHandle(handle, snapshot, target)
        this.handle(runId, inspected).remixSlots = preview.slots
        return { kind: 'read', data: { target: inspected, label: preview.sourceLabel,
          slots: preview.slots.map(slot => ({ id: slot.id, label: slot.label, original: slot.original, capacity: slot.capacity,
            ...(slot.property !== '正文' ? { property: slot.property } : {}) })), issues: preview.issues } }
      },
    }, call.input)
    if (isHostToolName(call.name)) return this.invokeImageTool(runId, operationId, requestDigest, call)
    return this.dispatchCanonicalMutations(runId, operationId, requestDigest, [mutationCallSchema.parse(call)], originalCall.input, expectedDocument)
  }

  /** Compose one existing image job with one existing canonical application. */
  private async invokeImageTool(runId: string, operationId: string, requestDigest: string, call: ModelToolCall): Promise<ToolResult> {
    const parsed = hostImageSchemas[call.name as keyof typeof hostImageSchemas].parse(call.input) as z.output<typeof imageInput> & { job?: string }
    const jobId = call.name === 'image.status' ? parsed.job! : `image-${operationId}`
    if (parsed.application && !this.imageApplications.has(jobId)) {
      const original = this.handle(runId, parsed.application.target)
      const snapshot = await this.registry.get(original.documentId).drain()
      const target = this.resolve(original, snapshot, true)
      if (snapshot.model.kind !== 'course-v10' || target.kind !== 'course-surface' && target.kind !== 'course-instance'
        || target.kind === 'course-instance' && (target.authorField || target.dataPath || target.from !== undefined || target.to !== undefined || target.fieldScope))
        throw new ToolError('invalid-target', '图片自动应用需要已观察的页面或完整图片对象')
      if (parsed.application.mode === 'replace' && (target.kind !== 'course-instance'
        || componentDefinitionBuiltinKey(snapshot.model.project.definitions[snapshot.model.project.instances[target.instanceId]?.definitionId]) !== 'guoling.image'))
        throw new ToolError('invalid-target', '图片替换需要专业图片对象')
      if (parsed.application.mode === 'insert' && target.kind === 'course-instance' && !this.isProgramRoot(snapshot.model.project, target.instanceId)) {
        const owner = owningContainer(snapshot.model.project, target.instanceId)
        const parentTarget: ToolTarget = owner?.kind === 'surface' ? { kind: 'course-surface', surfaceId: owner.surfaceId }
          : owner?.kind === 'instance' ? { kind: 'course-instance', surfaceId: target.surfaceId, instanceId: owner.instanceId } : { kind: 'document' }
        if (!owner || !this.canWrite(this.run(runId), snapshot, parentTarget)) throw new ToolError('not-authorized', '在对象旁插入图片需要所属容器的写权限')
      }
      this.imageApplications.set(jobId, { runId, operationId: `${operationId}:image-application`, requestDigest,
        snapshot: structuredClone(snapshot) as ComponentProjectSnapshot, target: structuredClone(target), mode: parsed.application.mode,
        handle: this.capturedHandle(runId, snapshot, target, true) })
    }
    const storedCapture = this.imageApplications.get(jobId)
    // Another run may read the immutable job, but cannot complete an application
    // captured by its original run or overwrite that run's pending result.
    const capture = storedCapture?.runId === runId || storedCapture?.result ? storedCapture : undefined
    const generated = await this.hostTools.invoke(runId, operationId, requestDigest, call.name as Parameters<HostToolCoordinator['invoke']>[3], call.input)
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
          const prepared = await prepareComponentImageApplication({ snapshot: capture.snapshot, target: capture.target, image,
            mode: capture.mode, source: image.source }, { prepareImage: this.options.prepareImage, createId: this.createId })
          // Check the entire captured object, including manual frame/style changes,
          // and leave unrelated document edits free to merge through Session CAS.
          const paths = capture.target.kind === 'course-instance' ? [['instances', capture.target.instanceId], ['@owner', capture.target.instanceId]]
            : [['@surface', capture.target.surfaceId]]
          prepared.command.expected = [...prepared.command.expected, ...paths.map(path => ({ path, ...componentValueAt(capture.snapshot.model.project, path) }))]
          const latest = await this.registry.get(capture.snapshot.documentId).drain()
          this.resolve(capture.handle, latest, true)
          const owner = capture.mode === 'insert' && capture.target.kind === 'course-instance' && !this.isProgramRoot(capture.snapshot.model.project, capture.target.instanceId)
            ? owningContainer(capture.snapshot.model.project, capture.target.instanceId) : undefined
          const requiredTarget: ToolTarget = owner?.kind === 'surface' ? { kind: 'course-surface', surfaceId: owner.surfaceId }
            : owner?.kind === 'instance' ? { kind: 'course-instance', surfaceId: capture.target.surfaceId, instanceId: owner.instanceId }
              : owner?.kind === 'global' || owner?.kind === 'project' ? { kind: 'document' } : capture.target
          capture.result = await this.commitComponentAsset(runId, capture.operationId, capture.requestDigest, capture.snapshot,
            prepared.command, [prepared.instanceId], requiredTarget)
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
    void this.applyCanonicalMutations(runId, operationId, requestDigest, admitted, captureInput, undefined, expectedDocument).then(resolve, reject)
    return (await dispatched)[0]
  }

  /** A current-object plan can be remeasured without re-running the model. Geometry conflicts never overwrite the human edit. */
  private async applyExistingLayout(runId:string,operationId:string,requestDigest:string,references:readonly string[],intent:{html:string;viewport?:{width:number;height:number}}):Promise<ToolResult>{
    if(!this.options.measureExistingLayout)throw new ToolError('unsupported-layout-measurement','当前宿主没有接入正式布局测量服务')
    const handles=references.map(reference=>this.handle(runId,reference))
    if(handles.some(h=>h.documentId!==handles[0]!.documentId))throw new ToolError('cross-document-batch','重排对象必须属于同一文档')
    const documentId=handles[0]!.documentId,session=this.registry.get(documentId)
    await this.options.prepareInput?.(documentId)
    const original=await session.drain();if(original.model.kind!=='course-v10')throw new ToolError('invalid-target','重排需要果铃对象')
    const targets=handles.map(handle=>this.resolve(handle,original,true))
    const ids=targets.map(target=>{if(target.kind!=='course-instance'||target.authorField||target.dataPath||target.from!==undefined||target.stateId)throw new ToolError('invalid-target','重排使用母版整对象句柄，不改变局部字段或展示状态');return target.instanceId})
    let measuredFrom=original as ComponentProjectSnapshot
    for(let attempt=0;attempt<3;attempt++){
      const run=this.run(runId);if(run.stopped)throw new ToolError('run-stopped','任务已停止，未应用布局')
      const request=prepareExistingObjectLayout(measuredFrom.model.project,measuredFrom.model.resources,ids,intent.html,intent.viewport)
      const measured=await this.options.measureExistingLayout(request)
      const latest=await session.drain()
      if(latest.model.kind!=='course-v10'||latest.epoch!==original.epoch)throw new ToolError('stale-epoch','文档会话已经改变，未应用布局')
      if(this.run(runId).stopped)throw new ToolError('run-stopped','任务已停止，布局候选未写入')
      for(const target of targets)if(!this.canWrite(this.run(runId),latest,target))throw new ToolError('not-authorized','当前对象写入授权已经变化')
      const change=existingLayoutChanges(measuredFrom.model.project,latest.model.project,request)
      if(change==='conflict')throw new ToolError('layout-conflict','重排期间人工改变了对象几何、父级或布局关系；当前稿保留，请根据新布局重新规划')
      if(change==='remeasure'){measuredFrom=latest as ComponentProjectSnapshot;continue}
      const command=compileExistingObjectLayout(latest.model.project,request,measured)
      // The normalized group frame is part of this exact geometry operation. Structural/baseline paint materialization requires parent authority.
      for(const edit of command.edits){
        const id='instanceId'in edit?edit.instanceId:edit.type==='instance.insert'&&edit.container.kind==='instance'?edit.container.instanceId:undefined
        if(id&&latest.model.project.instances[id]&&!this.canWrite(this.run(runId),latest,{kind:'course-instance',surfaceId:request.surfaceId,instanceId:id}))
          throw new ToolError('not-authorized','此重排需要共同父级的等价坐标调整权限；当前对象未改变')
      }
      const driver=this.drivers.find(driver=>driver.kind===latest.model.kind);if(!driver)throw new ToolError('unsupported-document','当前文档缺少正式驱动')
      const model=await driver.apply(latest.model,command)
      const result=await session.execute({documentId,epoch:latest.epoch,baseRevision:latest.revision,operationId,requestDigest,actor:run.grant.actor,runId,runLeaseId:this.operationLease(runId,operationId,documentId),mutation:{type:'command',command}},{rebaseComponentExpectations:true})
      if(result.status==='applied'){
        const before=session.readRevision(result.beforeRevision),after=session.readRevision(result.revision)
        if(before&&after)this.recordAppliedFootprints(runId,before,after.model,result.revision,[],[])
      }
      const affected:string[]=[]
      if(result.status==='applied'||result.status==='unchanged'){
        const committed=session.readRevision(result.revision)??{...latest,model,revision:result.revision}
        for(const target of targets)affected.push(this.capture(runId,committed,target,true))
      }
      return {kind:'document-operation',result,affected}
    }
    throw new ToolError('layout-input-changing','当前正文或字体仍在变化，已保留人工内容；结束输入后重试布局')
  }

  /** Original canonical planner and single Session writer for both direct and batch calls. */
  private assertExpectedMutationDocument(snapshot: DocumentSnapshot, expected?: DocumentSaveExpectedDocument) {
    if (expected && (snapshot.documentId !== expected.documentId || snapshot.epoch !== expected.epoch || snapshot.revision !== expected.revision))
      throw new ToolError('stale-revision', '核对后工程版本已变化，本次修改未提交。')
  }

  private async replacementMedia(runId: string, documentId: string, input: Extract<BatchMutationCall, { name: 'media.apply' }>['input']) {
    const prepareMedia = this.options.prepareMedia ?? this.options.prepareImage
    if (!prepareMedia) throw new ToolError('unsupported-resource-preparation', '当前宿主未配置媒体读取能力')
    const reference = 'source' in input ? input.source : 'resource' in input ? input.resource : input.asset
    const media = 'asset' in input ? await this.readImageResource(runId, documentId, reference)
      : await this.hostTools.readMediaSource(runId, reference)
    return { prepareMedia, media, source: media.source ?? this.images.get(reference)?.source }
  }

  private async applyCanonicalMutations(runId: string, operationId: string, requestDigest: string,
    mutations: BatchMutationCall[], captureInput: unknown, sourceOperation?: { handles: Handle[]; assertActive?: () => void; replaceFile: boolean },
    expectedDocument?: DocumentSaveExpectedDocument): Promise<ToolResult> {
    const reflow=mutations.find(mutation=>mutation.name==='object.layout'&&mutation.input.intent.kind==='reflow')
    if(reflow?.name==='object.layout'&&reflow.input.intent.kind==='reflow'){
      if(mutations.length!==1||sourceOperation)throw new ToolError('invalid-input','保身份重排是独立的一次原子布局操作，请与正文修改分开提交')
      return this.applyExistingLayout(runId,operationId,requestDigest,reflow.input.targets,reflow.input.intent)
    }
    const run = this.run(runId)
    const observedHandles = sourceOperation?.handles ?? await this.captureMutationHandles(runId, mutations, captureInput)
    if (observedHandles.some(handle => handle.documentId !== observedHandles[0].documentId)) throw new ToolError('cross-document-batch', '批量原子操作只能属于同一文档')
    const session = this.registry.get(observedHandles[0].documentId)
    const snapshot = await session.drain()
    this.assertExpectedMutationDocument(snapshot, expectedDocument)
    const references = mutations.some(mutation => ['interaction.update', 'course.logic', 'object.author', 'object.place'].includes(mutation.name)
      || mutation.name === 'object.insert' && mutation.input.click)
      ? this.authoringReferences(runId, snapshot) : undefined
    const capturedReferences = captureInput && typeof captureInput === 'object' ? this.mutationCaptures.get(captureInput)?.references : undefined
    for (const [value, reference] of capturedReferences ?? []) references?.set(value, reference)
    const observed = observedHandles.map((handle, index) => sourceOperation
      ? { target: this.resolve(handle, snapshot, false, true), basis: undefined }
      : this.resolveMutationTarget(handle, snapshot, mutations[index]!))
    const observedTargets = observed.map(value => value.target)
    const objectBaselines = new Map<number, ComponentProjectSnapshot>()
    const handles: Handle[] = [], targets: ToolTarget[] = [], expanded: BatchMutationCall[] = []
    const groups: { start: number; count: number; target: ToolTarget; handle: Handle; sourceIndexes: number[] }[] = []
    for (const [index, mutation] of mutations.entries()) {
      const target = observedTargets[index], handle = observedHandles[index], start = targets.length
      if (observed[index]!.basis) objectBaselines.set(start, observed[index]!.basis!)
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
    const pastePlanning = createCourseObjectPastePlanningBatch()
    const applyPlanned = async (command: DocumentCommand) => {
      const next = planningBatch ? await planningBatch.apply(command) : await driver.apply(model, command)
      if (command.type === 'component-platform.apply') pastePlanning.applied(command.edits)
      return next
    }
    // Intermediate commands validate the working model; relationships settle on the final batch.
    const captureWorkingOperation: typeof captureComponentOperation = (project, edits, readPaths) =>
      captureComponentOperation(project, edits, readPaths, { deferTextRelationships: true })
    const mapWorkingPresentation: typeof presentationComponentEdits = (project, surfaceId, stateId, edits) =>
      presentationComponentEdits(project, surfaceId, stateId, edits, { deferTextRelationships: true })
    const finalTargets: ToolTarget[] = []
    const createdProducts = new Map<number, string[]>()
    const createdStates = new Map<number, { surfaceId: string; stateId: string }>()
    const sourceSplices: SourceSplice[] = []
    const componentEdits: ComponentEdit[] = []
    const componentReadPaths = new Map<string, string[]>()
    const componentSplices: ComponentTextSplice[] = []
    const advisories: ToolAdvisory[] = []
    const noteExample = (index: number, item: { kind: string } & Parameters<typeof professionalAuthoringExample>[1]) => {
      const example = professionalAuthoringExample(item.kind, item)
      if (example) advisories.push({ step: index + 1, code: 'authoring-preserved', inputField: example === 'chart' ? 'chart' : 'text',
        message: `当前插入的是作者${example === 'chart' ? '示例图表（示例数值）' : '示例公式'}，未提供本任务业务内容；这不是已完成的业务结果。可沿本次 ACK 更新真实${example === 'chart' ? '图表数据' : '公式正文'}，无需重新插入。` })
    }
    const frameFeedback = new Map<number, string[]>()
    let templateRows: Extract<ToolResult, { kind: 'document-operation' }>['templateRows']
    for (let i = 0; i < mutations.length; i += 1) {
      const mutation = mutations[i]
      try {
      let target = targets[i]
      if (target.kind === 'course-instance' && mutation.name === 'object.compose') {
        // Selection supplies the anchor, never a broader grant. Use the ordinary document operation below.
        const whole: ToolTarget = {kind:'course-instance', surfaceId:target.surfaceId, instanceId:target.instanceId, stateId:target.stateId}
        if (!this.canWrite(run, snapshot, whole)) throw new ToolError('not-authorized','此操作需要已授权的完整参考对象')
        target = whole
      }
      if (target.kind === 'course-instance' && target.authorField && mutation.name !== 'text.replace'
        && !(target.authorField.kind === 'image' && mutation.name === 'media.apply' && mutation.input.fit === undefined))
        throw new ToolError('invalid-target', '内部作者字段只授权该字段内容；整对象修改请重新选择整个对象')
      if (sourceOperation && target.kind === 'markdown-range') target = mapAcknowledgedRange(target, sourceSplices, 'literal')
      else if (sourceField(target) && isSourceDocumentModel(model) && isSourceDocumentModel(snapshot.model)) target = mapAcknowledgedSourceTarget(target, sourceSplices, snapshot.model.source, model.source)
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
      if (model.kind === 'course-v10') {
        if (mutation.name === 'object.layout') {
          const selected = mutation.input.targets.map(id => {
            const handle = this.handle(runId, id)
            if (handle.documentId !== snapshot.documentId) throw new ToolError('cross-document-batch', '对齐对象需要属于同一文档')
            return this.resolve(handle, snapshot, true)
          })
          if (target.kind !== 'course-instance') throw new ToolError('invalid-target', '对齐需要整对象')
          const { surfaceId, stateId } = target
          if (selected.some(value => value.kind !== 'course-instance' || value.authorField || value.dataPath || value.from !== undefined || value.fieldScope
            || value.surfaceId !== surfaceId || (value.stateId ?? null) !== (stateId ?? null)))
            throw new ToolError('invalid-target', '对齐需要同页同展示状态的整对象')
          const project = resolveComponentPresentation(model.project, target.surfaceId, target.stateId ?? null)
          const instanceIds = selected.map(value => (value as Extract<ToolTarget, { kind: 'course-instance' }>).instanceId)
          let nextTarget: ToolTarget = target
          let planned: ComponentEdit[]
          if(mutation.input.intent.kind==='reflow')throw new ToolError('invalid-input','保身份重排必须从独立测量入口提交')
          if (mutation.input.intent.kind === 'group' || mutation.input.intent.kind === 'ungroup') {
            if (stateId) throw new ToolError('invalid-target', '组合改变正式对象层级，请切回母版后操作')
            for (const id of instanceIds) {
              const owner = owningContainer(project, id)
              const ownerTarget: ToolTarget = owner?.kind === 'instance' ? {kind:'course-instance',surfaceId,instanceId:owner.instanceId,stateId}
                : owner?.kind === 'surface' ? {kind:'course-surface',surfaceId:owner.surfaceId,stateId} : {kind:'document'}
              if (!owner || !this.canWrite(run,snapshot,ownerTarget)) throw new ToolError('not-authorized','组合与解组需要共同父级的结构修改权限')
            }
            const prepared = prepareCourseGroup(project,instanceIds,mutation.input.intent.kind,this.createId)
            planned = prepared.edits
            nextTarget = {kind:'course-instance',surfaceId,instanceId:prepared.selectedIds[0]!,stateId}
            for (const id of prepared.selectedIds.slice(1)) finalTargets.push({kind:'course-instance',surfaceId,instanceId:id,stateId})
          } else if (mutation.input.intent.kind === 'columns') {
            const owner = owningContainer(project, instanceIds[0])
            const ownerTarget: ToolTarget = owner?.kind === 'instance' ? { kind: 'course-instance', surfaceId, instanceId: owner.instanceId, stateId }
              : owner?.kind === 'surface' ? { kind: 'course-surface', surfaceId: owner.surfaceId, stateId } : { kind: 'document' }
            if (!owner || !this.canWrite(run, snapshot, ownerTarget)) throw new ToolError('not-authorized', '分栏需要所选正文容器的结构修改权限')
            const observed = new Map(mutation.input.targets.map((id, index) => [id, instanceIds[index]]))
            const columns = mutation.input.intent.columns?.map(column => column.map(id => {
              const instanceId = observed.get(id)
              if (!instanceId) throw new ToolError('invalid-target', '各列只能引用targets中已观察的对象句柄')
              return instanceId
            }))
            const prepared = prepareCourseFlowColumns(project, { surfaceId, instanceIds, columns,
              ratios: mutation.input.intent.ratios, gap: mutation.input.intent.gap }, this.createId)
            planned = prepared.edits
            nextTarget = { kind: 'course-instance', surfaceId, instanceId: prepared.groupId, stateId }
          } else planned = courseGeometryEdits(project, instanceIds, mutation.input.intent)
          const edits = mapWorkingPresentation(model.project, target.surfaceId, target.stateId ?? null, planned)
          const command = captureWorkingOperation(model.project, edits)
          model = await applyPlanned(command); componentEdits.push(...command.edits)
          for (const expected of command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          finalTargets.push(nextTarget)
          continue
        }
        if (mutation.name === 'object.insert' || mutation.name === 'teacher.ensure') {
          if (target.kind !== 'course-surface' && (target.kind !== 'course-instance' || target.authorField || target.dataPath || target.from !== undefined))
            throw new ToolError('invalid-target', '专业插入需要已观察页面或容器，当前目标不是插入容器。可对文档使用 listChildren 取得页面 target，再把返回的页面 target 用于 object.insert；未修改原文档。')
          if (mutation.name === 'teacher.ensure' && target.kind !== 'course-surface') throw new ToolError('invalid-target', '导航组件需要已观察页面')
          const project = resolveComponentPresentation(model.project, target.surfaceId, target.stateId ?? null)
          // An observed whole-instance handle retains the Gateway's original container acceptance.
          // GUI insertion also supports a legitimate empty program root without childIds.
          if (target.kind === 'course-instance' && !project.instances[target.instanceId]?.childIds)
            throw new ToolError('invalid-target', '所选对象不是容器')
          const container: ComponentContainer = target.kind === 'course-instance' ? { kind: 'instance', instanceId: target.instanceId } : { kind: 'surface', surfaceId: target.surfaceId }
          let afterInstanceId: string | undefined, flowSelection: import('../../shared/document/ports').DocumentSelection | undefined
          if (mutation.name === 'object.insert' && mutation.input.after) {
            const position = this.handle(runId, mutation.input.after)
            if (position.documentId !== snapshot.documentId) throw new ToolError('cross-document-batch', '插入位置必须属于同一文档')
            const after = this.resolve(position, snapshot, false, true)
            if (after.kind !== 'course-instance' || after.authorField || after.dataPath || after.from !== undefined
              || after.surfaceId !== target.surfaceId || (after.stateId ?? null) !== (target.stateId ?? null))
              throw new ToolError('invalid-target', 'after需要同一展示状态中的整对象句柄')
            afterInstanceId = after.instanceId
          }
          if (mutation.name === 'object.insert' && mutation.input.at) {
            const position = this.handle(runId, mutation.input.at)
            if (position.documentId !== snapshot.documentId) throw new ToolError('cross-document-batch', '插入光标必须属于同一文档')
            const observed = this.resolve(position, snapshot, false, true)
            flowSelection = flowInsertionSelection(model, target.surfaceId, mapExternalCourseTextTarget(snapshot.model, model, observed), target.stateId)
          }
          let prepared: { edits: ComponentEdit[]; stages?: ComponentEdit[][]; instanceIds: string[]; bodyContainer?: ComponentContainer;
            diagnostics?: { code?: string; message: string }[] }
          try {
            if (mutation.name === 'object.insert' && isInteractionKind(mutation.input.kind)) {
              if (target.stateId) throw new ToolError('state-placement-unsupported', '独立互动插入基础内容；请选择基础页面或容器')
              if (flowSelection !== undefined) throw new ToolError('invalid-target', '独立互动请插入已观察的正文容器，不使用文字光标')
              const kind = mutation.input.kind, entry = createInteractionComponentPackage(normalizeInteractionInput(kind, mutation.input[kind], { createId: this.createId }))
              const root = entry.example.instances[entry.example.rootIds[0]!]
              const frame = courseInsertionFrame({ project, surfaceId: target.surfaceId }, 640, 360, { ...mutation.input, container })
              const placement = placeCourseInsertionFrames(project, container, [{ frame, automatic: mutation.input.x === undefined && mutation.input.y === undefined }])
              root.frame = placement.frames[0]
              const insertion = prepareInteractionComponentInsertion(project, entry, { container, index: mutation.input.index ?? (afterInstanceId ? containerChildIds(project, container).indexOf(afterInstanceId) + 1 : containerChildIds(project, container).length), createId: value => `${value}_${this.createId()}` })
              if (insertion.command.edits.some(edit => edit.type === 'project.logic.set') && !this.canWrite(run, snapshot, { kind: 'document' }))
                throw new ToolError('not-authorized', '新共享状态声明需要整课授权')
              prepared = { edits: insertion.command.edits, instanceIds: insertion.rootIds }
              if (mutation.input.destination === 'paper') for (const instanceId of insertion.rootIds)
                prepared.edits.push({ type: 'instance.flowPlacement.set', instanceId, flowPlacement: { space: 'paper', plane: 'overlay' } })
              if (mutation.input.click) {
                const next = applyComponentOperation(project, captureWorkingOperation(project, prepared.edits))
                prepared.edits.push(...componentClickInteractionEdits({ project: next, surfaceId: target.surfaceId,
                  activeStateId: null, instanceId: insertion.rootIds[0]! }, mutation.input.click.action, mutation.input.click.value, references))
              }
              advisories.push(...placement.diagnostics.map(value => ({ step: i + 1, code: value.code, message: value.message })))
              for (const path of insertion.readPaths) componentReadPaths.set(JSON.stringify(path), path)
            } else prepared = mutation.name === 'teacher.ensure' ? prepareCourseTeacherControllerEdits(project, target.surfaceId,undefined,null,mutation.input)
              : planCourseElementInsertion(project, { surfaceId: target.surfaceId, stateId: target.stateId, kind: mutation.input.kind as import('../course/courseElementInsertion').CourseElementKind,
                options: { ...mutation.input, container }, afterInstanceId, flowSelection,
                appearance: mutation.input.appearance, click: mutation.input.click, references })
          } catch (error) {
            if (error instanceof CourseInsertionError) throw new ToolError(error.code, error.message)
            throw error
          }
          if (prepared.bodyContainer) {
            const body = prepared.bodyContainer
            const owner: ToolTarget = body.kind === 'instance'
              ? { kind: 'course-instance', surfaceId: target.surfaceId, instanceId: body.instanceId, stateId: target.stateId }
              : body.kind === 'surface' ? { kind: 'course-surface', surfaceId: body.surfaceId, stateId: target.stateId } : { kind: 'document' }
            if (!containsTarget(target, owner, model) || !this.canWrite(run, snapshot, owner))
              throw new ToolError('not-authorized', '正文插入位置不属于本次授权的目标容器')
          }
          for (const edit of prepared.edits) if (edit.type === 'instance.insert') {
            const owner: ToolTarget = edit.container.kind === 'global' || edit.container.kind === 'project' ? { kind: 'document' } : edit.container.kind === 'surface'
              ? { kind: 'course-surface', surfaceId: edit.container.surfaceId, stateId: target.stateId }
              : { kind: 'course-instance', surfaceId: target.surfaceId, instanceId: edit.container.instanceId, stateId: target.stateId }
            if (!this.canWrite(run, snapshot, owner)) throw new ToolError('not-authorized', '插入容器不属于本次授权范围')
            const label = mutation.name === 'object.insert' ? mutation.input.label : undefined
            if (label) edit.instances = edit.instances.map(instance => instance.id === prepared.instanceIds[0]
              ? { ...instance, name: label } : instance)
          }
          advisories.push(...(prepared.diagnostics ?? []).map(value => ({ step: i + 1,
            code: value.code === 'insertion-overlap' ? 'insertion-overlap' as const : 'authoring-preserved' as const, message: value.message })))
          if (mutation.name === 'object.insert') noteExample(i, mutation.input)
          // A presentation adapter resolves each stage against the preceding
          // working model; the final Session command is still one atomic batch.
          for (const stage of prepared.stages ?? [prepared.edits]) {
            if (model.kind !== 'course-v10') throw new Error('插入改变了文档格式')
            const edits = mapWorkingPresentation(model.project, target.surfaceId, target.stateId ?? null, stage)
            const command = captureWorkingOperation(model.project, edits)
            model = await applyPlanned(command); componentEdits.push(...command.edits)
            for (const expected of command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          }
          const insertedTarget: Extract<ToolTarget, { kind: 'course-instance' }> = {
            kind: 'course-instance', surfaceId: target.surfaceId, instanceId: prepared.instanceIds[0]!, stateId: target.stateId,
          }
          finalTargets.push(insertedTarget)
          createdProducts.set(i, prepared.instanceIds.filter(id => snapshot.model.kind === 'course-v10' && !snapshot.model.project.instances[id]))
          continue
        }
        if (mutation.name === 'surface.recipe' || mutation.name === 'surface.remix' || mutation.name === 'course.productivity') {
          const localRecipe = mutation.name === 'surface.recipe' && mutation.input.placement === 'current-page'
          if (!localRecipe && (mutation.name !== 'course.productivity' || mutation.input.request.scope !== 'page') && !this.canWrite(run, snapshot, { kind: 'document' }))
            throw new ToolError('not-authorized', '此操作涉及整课或全局内容，需要整课授权')
          let edits: ComponentEdit[], nextTarget: ToolTarget = target, readPaths: string[][] = []
          if (mutation.name === 'course.productivity') {
            const request = mutation.input.request
            if (request.kind === 'fields') {
              if (target.kind !== 'document') throw new ToolError('invalid-target', '整课模板填写需要副本文档的 target')
              if (request.table) {
                if (!this.options.readRunTextFile) throw new ToolError('service-unavailable', '当前宿主没有业务表文件读取服务')
                const source = await this.options.readRunTextFile(request.table.from, run.grant.fileAccess, runId)
                const plan = planCourseTemplateTableEdits(model.project, source, request.table)
                edits = plan.edits
                templateRows ??= { total: 0, matched: 0, issues: [] }
                templateRows.total += plan.receipt.total
                templateRows.matched += plan.receipt.matched
                templateRows.issues.push(...plan.receipt.issues.map(issue => ({ ...issue, from: request.table!.from })))
              } else {
                const fields = handles[i].templateFields
                if (!fields || !request.replacements) throw new ToolError('invalid-target', '请使用 surface.remix.inspect(scope=course) 返回的 target 与字段引用')
                edits = planCourseTemplateFieldEdits(model.project, fields, request.replacements)
              }
            } else {
              if (target.kind !== 'course-surface' && !(target.kind === 'document' && request.scope === 'course'))
                throw new ToolError('invalid-target', '整课操作需要已观察文档或页面；局部操作需要已观察页面')
              const surfaceId = target.kind === 'course-surface' ? target.surfaceId : null
              const stateId = target.kind === 'course-surface' ? target.stateId ?? null : null
              const project = request.scope === 'course' ? model.project : resolveComponentPresentation(model.project, surfaceId, stateId)
              const result = planCourseProductivityEdits(project, surfaceId, request)
              edits = request.scope === 'course' ? result.edits : mapWorkingPresentation(model.project, surfaceId, stateId, result.edits)
              advisories.push(...result.unsupported.map(message => ({ step: i + 1, code: 'authoring-preserved' as const, message })))
            }
          } else if (target.kind !== 'course-surface') throw new ToolError('invalid-target', '此操作需要已观察页面')
          else if (mutation.name === 'surface.recipe') {
            if (localRecipe && target.stateId) throw new ToolError('state-placement-unsupported', '局部互动属于基础内容，请选择基础页面，不在命名展示状态中插入。')
            const result = planCourseRecipeEdits(model.project, { ...mutation.input, surfaceId: target.surfaceId, stateId: target.stateId }, { createId: this.createId })
            if (!result.ok) throw new ToolError('invalid-content', result.reason)
            if (localRecipe && result.edits.some(edit => edit.type === 'project.logic.set') && !this.canWrite(run, snapshot, { kind: 'document' }))
              throw new ToolError('not-authorized', '新增共享状态会修改整课逻辑，需要整课授权；可使用已声明的数值状态或保留组件独立值。')
            edits = result.edits; readPaths = result.readPaths; nextTarget = { kind: 'course-surface', surfaceId: result.createdLocationId }
            createdProducts.set(i, edits.flatMap(edit => edit.type === 'instance.insert' ? edit.rootIds : []))
          } else {
            const result = planCourseStyleRemixEdits(model.project, target.surfaceId, mutation.input.replacements, this.createId,
              { title: mutation.input.title, placement: mutation.input.placement, observed: handles[i].remixSlots ?? [] })
            edits = result.edits; readPaths = result.readPaths; nextTarget = { kind: 'course-surface', surfaceId: result.createdSurfaceId }
          }
          const command = captureWorkingOperation(model.project, edits, readPaths)
          model = await applyPlanned(command); componentEdits.push(...command.edits)
          for (const expected of command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          finalTargets.push(nextTarget)
          continue
        }
        if (mutation.name === 'course.logic' || mutation.name === 'course.media' || mutation.name === 'interaction.update') {
          let edits: ComponentEdit[]
          if (mutation.name === 'interaction.update') {
            if (target.kind !== 'document' && target.kind !== 'course-surface' && target.kind !== 'course-instance') throw new ToolError('invalid-target', '互动需要页面、全局或整对象目标')
            if (target.kind === 'course-instance' && (target.authorField || target.dataPath || target.from !== undefined)) throw new ToolError('invalid-target', '互动需要整对象目标')
            const surfaceId = target.kind === 'document' ? null : target.surfaceId, stateId = target.kind === 'document' ? null : target.stateId ?? null
            const project = resolveComponentPresentation(model.project, surfaceId, stateId), change = mutation.input.change
            if (change.kind === 'click') {
              if (target.kind !== 'course-instance') throw new ToolError('invalid-target', '点击快捷规则需要对象目标')
              edits = componentClickInteractionEdits({ project, surfaceId, activeStateId: stateId, instanceId: target.instanceId }, change.action, change.value, references)
            } else {
              if (target.kind === 'course-instance') throw new ToolError('invalid-target', '规则编辑需要页面或整课目标；对象目标只支持点击快捷规则')
              const owner: ComponentTarget = surfaceId ? { kind: 'surface', surfaceId } : { kind: 'project' }
              if ('rule' in change) {
                const rule = { ...change.rule, id: change.kind === 'update' ? courseInteractionRuleReference(change.ruleId, owner, references) : this.createId(),
                  actions: change.rule.actions.map(step => ({ ...step, id: step.id ?? this.createId() })) }
                edits = planComponentRuleChange(project, owner, { kind: change.kind === 'update' ? 'replace' : change.kind, rule }, references)
              } else {
                edits = planComponentRuleChange(project, owner, { kind: change.kind,
                  ruleId: courseInteractionRuleReference(change.ruleId, owner, references) }, references)
              }
            }
            edits = mapWorkingPresentation(model.project, surfaceId, stateId, edits)
          } else {
            if (target.kind !== 'document') throw new ToolError('invalid-target', '课程逻辑与声音设置需要整课目标')
            if (mutation.name === 'course.logic') {
              const change = mutation.input.change, context = { projectId: model.project.id, baseRevision: model.project.revision }
              const result = change.kind === 'network' ? replaceCourseNetworkDeclaration(model.project, context, change.network)
                : change.kind === 'navigation-guard.add' || change.kind === 'navigation-guard.update'
                  ? executeCourseLogicAuthoringCommand(model.project, { ...change, ...context,
                    guard: { ...change.guard, id: change.kind === 'navigation-guard.add' ? this.createId() : change.guardId } }, references)
                  : executeCourseLogicAuthoringCommand(model.project, { ...change, ...context }, references)
              if (!result.ok && result.code !== 'no-change') throw new ToolError(result.code, result.reason)
              edits = result.ok ? result.edits : []
            } else {
              const change = mutation.input.change
              edits = change.kind === 'audio' ? courseAudioSettingsEdits(model.project, change.settings)
                : change.kind === 'sound' ? courseSoundEdits(model.project, change.soundId, change.settings)
                : courseSoundImportEdits(model.project, change.assets.map(id => {
                  const asset = model.kind === 'course-v10' ? model.project.assets[id] : undefined
                  if (!asset) throw new ToolError('invalid-target', '音频素材已不存在')
                  return { id, kind: asset.mimeType?.startsWith('audio/') ? 'audio' : undefined, filename: asset.path }
                }))
            }
          }
          const command = captureWorkingOperation(model.project, edits)
          model = await applyPlanned(command); componentEdits.push(...command.edits)
          for (const expected of command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          finalTargets.push(target)
          continue
        }
        if (mutation.name === 'course.configure' || mutation.name === 'surface.configure') {
          if (mutation.name === 'course.configure' ? target.kind !== 'document' : target.kind !== 'course-surface')
            throw new ToolError('invalid-target', '请使用相应的整课或页面目标')
          if (target.kind === 'course-surface' && target.stateId)
            throw new ToolError('invalid-target', '页面设置需要母版页面目标；当前句柄固定在命名状态')
          if (mutation.name === 'surface.configure' && target.kind === 'course-surface' && mutation.input.settings.resize) {
            const resize = mutation.input.settings.resize
            for (const surfaceId of resize.surfaceIds ?? [target.surfaceId]) if (!this.canWrite(run, snapshot, { kind: 'course-surface', surfaceId }))
              throw new ToolError('not-authorized', '尺寸修改包含未授权页面')
            if (resize.includeGlobal && !this.canWrite(run, snapshot, { kind: 'document' }))
              throw new ToolError('not-authorized', '共享层尺寸适配需要整课授权')
          }
          const prepared = await this.prepareSettingsBackground(runId, mutation.input.settings.background)
          const settings = { ...mutation.input.settings, background: prepared.background }, resources = prepared.resources
          const edits = [...resources, ...(mutation.name === 'course.configure' ? courseSettingsEdits(model.project, settings)
            : surfaceSettingsEdits(model.project, (target as Extract<ToolTarget, { kind: 'course-surface' }>).surfaceId, settings))]
          const command = captureWorkingOperation(model.project, edits)
          model = await applyPlanned(command)
          componentEdits.push(...command.edits)
          for (const expected of command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          finalTargets.push(target)
          continue
        }
        if (mutation.name === 'surface.duplicate') {
          if (target.kind !== 'course-surface') throw new ToolError('invalid-target', '复制页面需要已观察页面目标')
          if (!this.canWrite(run, snapshot, { kind: 'document' })) throw new ToolError('not-authorized', '复制页面需要整课授权')
          const copy = duplicateSurfaceEdits(model.project, target.surfaceId, this.createId, mutation.input), command = captureWorkingOperation(model.project, copy.edits, copy.readPaths)
          model = await applyPlanned(command); componentEdits.push(...command.edits)
          for (const expected of command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          finalTargets.push({ kind: 'course-surface', surfaceId: copy.surfaceId })
          continue
        }
        if (mutation.name === 'presentation.update') {
          if (target.kind !== 'course-surface') throw new ToolError('invalid-target', '命名状态需要已授权演示页面目标')
          if (target.stateId !== undefined) throw new ToolError('invalid-target', '管理命名状态需要整页句柄；使用建页回执的 target 或建状态回执的 pageTarget')
          const { surfaceId } = target
          const edits = coursePresentationEdits(model.project, target, mutation.input, this.createId)
          if (mutation.input.action === 'add' || mutation.input.action === 'duplicate') {
            const existing = componentContainers(model.project).find(page => page.id === surfaceId)?.presentation?.states ?? []
            const presentation = edits.find(edit => edit.type === 'surface.presentation.set')?.presentation
            const created = presentation?.states.find(state => !existing.some(previous => previous.id === state.id))
            if (created) createdStates.set(i, { surfaceId, stateId: created.id })
          }
          const command = captureWorkingOperation(model.project, edits)
          model = await applyPlanned(command)
          componentEdits.push(...command.edits)
          for (const expected of command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          finalTargets.push(target)
          continue
        }
        if (mutation.name === 'media.insert') {
          const instanceContainer = target.kind === 'course-instance' && !target.authorField && !target.dataPath
            && target.from === undefined && target.to === undefined && Boolean(model.project.instances[target.instanceId]?.container)
          const programRoot = target.kind === 'course-instance' && !target.authorField && !target.dataPath
            && target.from === undefined && target.to === undefined && this.isProgramRoot(model.project, target.instanceId)
          if (target.kind !== 'course-surface' && !instanceContainer && !programRoot) throw new ToolError('invalid-target', '插入媒体需要已授权容器或程序根目标')
          const prepareMedia = this.options.prepareMedia ?? this.options.prepareImage
          if (!prepareMedia) throw new ToolError('unsupported-resource-preparation', '当前宿主未配置媒体读取能力')
          const reference = 'source' in mutation.input ? mutation.input.source : mutation.input.resource
          const media = await this.hostTools.readMediaSource(runId, reference)
          const source = media.source ?? this.images.get(reference)?.source
          const prepared = await prepareComponentMediaApplication({ snapshot: { ...snapshot, model }, target, media,
            mode: 'insert', fit: mutation.input.fit, frame: mutation.input.frame, source, deferTextRelationships: true,
            ...(instanceContainer && target.kind === 'course-instance' ? { container: { kind: 'instance' as const, instanceId: target.instanceId } } : {}) },
          { prepareMedia, createId: this.createId })
          model = await applyPlanned(prepared.command)
          componentEdits.push(...prepared.command.edits)
          for (const expected of prepared.command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          finalTargets.push(prepared.target)
          createdProducts.set(i, [prepared.instanceId])
          continue
        }
        if (target.kind !== 'course-instance') throw new ToolError('invalid-target', '此修改需要已授权的组件对象或文字字段')
        if (mutation.name === 'media.apply' && !target.authorField) {
          const { prepareMedia, media, source } = await this.replacementMedia(runId, snapshot.documentId, mutation.input)
          const prepared = await prepareComponentMediaApplication({ snapshot: { ...snapshot, model }, target, media,
            mode: 'replace', fit: mutation.input.fit, source, deferTextRelationships: true }, { prepareMedia, createId: this.createId })
          model = await applyPlanned(prepared.command)
          componentEdits.push(...prepared.command.edits)
          for (const expected of prepared.command.expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
          finalTargets.push(target)
          continue
        }
        if (target.authorField && (mutation.name === 'text.replace' || mutation.name === 'media.apply')) {
          target = mapExternalCourseTextTarget(snapshot.model, model, target) as typeof target
          for (const path of courseAuthorFieldReadPaths(model, target)) componentReadPaths.set(JSON.stringify(path), path)
          const before = model
          let edits: ComponentEdit[]
          if (mutation.name === 'media.apply') {
            const { project, instance, value } = courseInstanceContext(model, target)
            if (componentIsLocked(project, instance.id)) throw new ToolError('locked-target', '对象已锁定，请先解锁')
            if (target.authorField?.kind !== 'image' || typeof value !== 'string') throw new ToolError('invalid-target', '需要精确的图片字段')
            const { prepareMedia, media, source } = await this.replacementMedia(runId, snapshot.documentId, mutation.input)
            if (!media.mimeType.startsWith('image/')) throw new ToolError('invalid-content', '所选图片字段只接受图片来源')
            const admitted = await prepareMedia(media, this.createId)
            if (admitted.meta.kind !== 'image') throw new ToolError('invalid-content', '所选来源未识别为图片')
            // Use the same resource bindings and exact field writer as a manual replacement.
            edits = authorSpotImageEdits(project, { ...target.authorField, instanceId: instance.id, initialValue: value },
              { meta: { ...admitted.meta, ...(source ? { source } : {}) }, bytes: Uint8Array.from(admitted.bytes) }, model.resources)
          } else {
            if (mutation.input.format === 'html') throw new ToolError('invalid-content', '作者字段接受正文，不接受 HTML 标记')
            edits = replaceCourseAuthorField(model, target, mutation.input.content)
          }
          const mapped = mapWorkingPresentation(model.project, target.surfaceId, target.stateId ?? null, edits)
          const command = captureWorkingOperation(model.project, mapped)
          model = await applyPlanned(command)
          componentEdits.push(...command.edits)
          // Earlier batch results still address their own fields after this
          // source edit shifts them. An ambiguous mapping aborts before commit.
          for (let previous = 0; previous < finalTargets.length; previous++)
            finalTargets[previous] = mapExternalCourseTextTarget(before, model, finalTargets[previous])
          const next = mapExternalCourseTextTarget(before, model, target, true)
          if (next.kind !== 'course-instance' || !next.authorField) throw new ToolError('invalid-target', '作者字段已失去精确地址')
          finalTargets.push({ ...next, authorField: { ...next.authorField, initialValue: readTarget(model, next) as string } })
          continue
        }
        if (mutation.name === 'text.replace' || mutation.name === 'text.format') target = mapAcknowledgedComponentTarget(target, componentSplices, model) as typeof target
        if (mutation.name === 'text.replace') target = courseInstanceTextTarget(model, target)
        const textBefore = mutation.name === 'text.replace' ? readCourseInstanceText(model, target) : null
        const splice = mutation.name === 'text.replace' && textBefore !== null && target.dataPath ? {
          surfaceId: target.surfaceId, instanceId: target.instanceId, stateId: target.stateId, fieldScope: target.fieldScope, dataPath: target.dataPath,
          from: target.from ?? 0, to: target.to ?? (typeof textBefore === 'string' ? Array.from(textBefore).length : documentTextLength(textBefore)),
          inserted: Array.from(mutation.input.content).length } : null
        const textFormat = mutation.name === 'text.replace'
          ? mutation.input.format ?? editableReplacementFormat(mutation.input.content, readEditableTargetContent(model, target).format) : undefined
        let edits: ComponentEdit[] | null
        let mapPresentation = true
        let readPaths: string[][] = []
        if (mutation.name === 'text.replace') {
          try {
            const edit = replaceCourseInstanceText(model, target, mutation.input.content, textFormat)
            const previousText = documentTextContentSchema.safeParse(textBefore)
            const nextText = edit.type === 'data.set' ? documentTextContentSchema.safeParse(edit.value) : null
            edits = edit.type === 'data.set' ? componentDataEdits(model.project, target,
              { kind: 'fields', fields: [{ path: edit.path, value: edit.value }],
                ...(previousText.success && nextText?.success ? { textEdits: [{ path: edit.path,
                  edits: documentReplacementEdits(previousText.data, nextText.data, target.from ?? 0,
                    target.to ?? documentTextLength(previousText.data)) }] } : {}) }) : [edit]
          }
          catch (error) { throw new ToolError('invalid-content', error instanceof Error ? error.message : String(error),
            { documentId: snapshot.documentId, revision: snapshot.revision, currentContent: readEditableTargetContent(model, target),
              rejectedContent: mutation.input.content, supportedRepresentation: 'component-html-source' }) }
        } else if (mutation.name === 'text.format') {
          const edit = formatCourseInstanceText(model, target, mutation.input.style)
          edits = edit.type === 'data.set' ? componentDataEdits(model.project, target,
            { kind: 'fields', fields: [{ path: edit.path, value: edit.value }] }) : [edit]
        } else if (mutation.name === 'object.author') {
          const { project } = courseInstanceContext(model, target), change = mutation.input.change
          if (componentIsLocked(project, target.instanceId)) throw new ToolError('locked-target', '对象已锁定，请先解锁')
          if (change.kind === 'text-interaction') {
            if (!target.dataPath || target.from === undefined || target.to === undefined || target.fieldScope === 'flowLayout')
              throw new ToolError('invalid-target', '正文范围互动需要已观察的正文选区或光标')
            edits = componentTextInteractionEdits(project, { surfaceId: target.surfaceId, instanceId: target.instanceId,
              dataPath: target.dataPath, from: target.from, to: target.to, stateId: target.stateId }, change.intent).edits
          } else {
            if (target.authorField || target.dataPath || target.from !== undefined) throw new ToolError('invalid-target', '此专业内容编辑需要整对象目标')
            edits = change.kind === 'table' ? componentTableDataEdits(project, target, change.edit)
            : change.kind === 'chart' ? componentChartDataEdits(project, target, change.edit.type === 'data' ? { ...change.edit, type: 'table-data' } : change.edit)
              : componentInputRuleEdits({ project, surfaceId: target.surfaceId, instanceId: target.instanceId }, change.request, references)
          }
        } else if (mutation.name === 'object.structure' || mutation.name === 'object.place') {
          if (target.authorField || target.dataPath || target.from !== undefined) throw new ToolError('invalid-target', '结构与载体修改需要整对象目标')
          const { project } = courseInstanceContext(model, target), instanceId = target.instanceId, surfaceId = target.surfaceId, stateId = target.stateId
          const requireContainer = (container: ComponentContainer, containerStateId: string | null | undefined = stateId) => {
            const required: ToolTarget = container.kind === 'global' || container.kind === 'project' ? { kind: 'document' }
              : container.kind === 'surface' ? { kind: 'course-surface', surfaceId: container.surfaceId, stateId: containerStateId }
                : { kind: 'course-instance', surfaceId: courseInstanceScopeId(project, container.instanceId) ?? surfaceId,
                    instanceId: container.instanceId, stateId: containerStateId }
            if (!this.canWrite(run, snapshot, required)) throw new ToolError('not-authorized', '目标容器不属于当前写入范围')
            return container
          }
          const resolveContainer = (id: string): ComponentContainer => {
            const destination = this.handle(runId, id)
            if (destination.documentId !== snapshot.documentId) throw new ToolError('cross-document-batch', '结构操作需要同一课件内的目标')
            const value = this.resolve(destination, snapshot, true)
            if ((value.kind === 'course-surface' || value.kind === 'course-instance')
              && ((value.stateId ?? null) !== (stateId ?? null) || (stateId || value.stateId) && value.surfaceId !== surfaceId))
              throw new ToolError('invalid-target', '展示状态结构操作需要同一页面与展示状态的目标容器')
            if (value.kind === 'course-surface') return requireContainer({ kind: 'surface', surfaceId: value.surfaceId }, value.stateId ?? null)
            if (value.kind === 'course-instance' && !value.authorField && !value.dataPath && value.from === undefined && value.to === undefined
              && (project.instances[value.instanceId]?.childIds || this.isProgramRoot(project, value.instanceId)))
              return requireContainer({ kind: 'instance', instanceId: value.instanceId }, value.stateId ?? null)
            throw new ToolError('invalid-target', '目标不是已观察的页面或容器')
          }
          const containerIdentity = (container: ComponentContainer): ComponentContainer => container.kind === 'surface'
            ? { kind: 'instance', instanceId: container.surfaceId } : container
          const topOwner = (container: ComponentContainer): ComponentContainer => {
            container = containerIdentity(container)
            if (container.kind !== 'instance') return container
            const parent = owningContainer(project, container.instanceId)!
            return project.instances[container.instanceId]?.container || parent.kind === 'project' ? container : topOwner(parent)
          }
          if (mutation.name === 'object.structure') {
            const input = mutation.input, owner = owningContainer(project, instanceId)
            if (!owner) throw new ToolError('invalid-target', '对象归属已不存在')
            if (input.action === 'remove') edits = courseObjectRemovalEdits(project, [instanceId])
            else if (input.action === 'reorder') {
              const scopeId = courseInstanceScopeId(project, instanceId)
              if (scopeId && componentContainers(project).find(surface => surface.id === scopeId)?.kind === 'flow')
                edits = flowReadingOrderEdits(project, instanceId, input.direction === 'front' ? 'last' : input.direction === 'back' ? 'first' : input.direction === 'forward' ? 'down' : 'up')
              else {
                const order = courseObjectOrder(project, instanceId, input.direction!)
                edits = order ? courseObjectOrderEdits(project, order) : []
              }
            } else {
              const container = input.destination ? resolveContainer(input.destination) : requireContainer(owner)
              if (input.action === 'move' && JSON.stringify(topOwner(container)) !== JSON.stringify(topOwner(owner)))
                throw new ToolError('invalid-target', '移动仅调整当前页面或全局平面内的父子归属；跨页面请使用复制')
              const index = input.index ?? containerChildIds(project, container).filter(id => input.action !== 'move' || id !== instanceId).length
              const reparent = !equalComponentValue(containerIdentity(owner), containerIdentity(container))
              mapPresentation = input.action === 'move' && !reparent || input.action === 'duplicate' && !!stateId
              // A state-scoped duplicate copies only the observed effective graph, never other author states.
              const copyProject = stateId ? { ...project, instances: Object.fromEntries(Object.entries(project.instances).map(([id, instance]) => {
                if (!instance.container?.presentation) return [id, instance]
                const { presentation: _presentation, ...container } = instance.container
                return [id, { ...instance, container }]
              })) } : model.project
              if (input.action === 'move') edits = courseObjectMoveEdits(reparent ? model.project : project, instanceId, container, index)
              else {
                const copy = pastePlanning.prepare({ documentId: snapshot.documentId, project: copyProject, resources: model.resources, roots: [instanceId] }, {
                  capturedTarget: { documentId: snapshot.documentId, project: stateId ? project : model.project, resources: model.resources, surfaceId: target.surfaceId },
                  container, index, identity: 'copy', keepOwner: !input.destination, offset: { x: 20, y: 20 } })
                edits = copy.edits; readPaths = [...copy.readPaths, ...(stateId ? [['@surface', target.surfaceId, 'presentation']] : [])]
              }
            }
          } else {
            const input = mutation.input.placement
            if (input.kind === 'global') {
              if (input.plane) requireContainer({ kind: 'global', plane: input.plane })
              edits = courseGlobalPlacementEdits(project, instanceId, input, references)
            } else {
              if (componentContainers(project).find(surface => surface.id === surfaceId)?.kind !== 'flow') throw new ToolError('invalid-target', '此排版操作需要讲义对象')
              let parentId: string | null | undefined
              if (input.kind === 'flow-body' && input.parent !== undefined) {
                const container = input.parent ? resolveContainer(input.parent) : requireContainer({ kind: 'surface', surfaceId: target.surfaceId })
                if (container.kind === 'global') throw new ToolError('invalid-target', '正文不能移入全局层')
                const parentOwner = topOwner(container)
                if (parentOwner.kind !== 'instance' || parentOwner.instanceId !== surfaceId) throw new ToolError('invalid-target', '正文容器需要位于当前讲义页面')
                parentId = container.kind === 'instance' && container.instanceId !== surfaceId ? container.instanceId : null
              }
              edits = input.kind === 'flow-overlay'
                ? flowPlacementEdits(project, instanceId, { kind: 'overlay', surfaceId: target.surfaceId, placement: input.placement, frame: input.frame, index: input.index }, references)
                : [...flowPlacementEdits(project, instanceId, { kind: 'document', surfaceId: target.surfaceId,
                  ...(parentId !== undefined ? { parentId } : {}), index: input.index }), ...(input.layout ? flowBodyLayoutEdits(project, instanceId, input.layout) : [])]
            }
          }
        } else if (mutation.name === 'object.compose') {
          const { appearance, style, add } = mutation.input
          const properties = courseInstancePropertyEdits(model, target, { appearance, style })
          edits = properties.edits
          if (properties.ignoredGeometry.length) frameFeedback.set(i, properties.ignoredGeometry)
          if (add?.length) {
            const project = courseInstanceContext(model, target).project
            const { composeAdditions } = await import('./ComponentComposeTool.js')
            const plan = composeAdditions(project, target, add)
            // Reuse the inspector's CSS / frame policy for new siblings, in the same transaction.
            for (const [index, item] of add.entries()) {
              if (!item.style) continue
              const patch = courseInstancePropertyEdits({ ...model, project: plan.working },
                { kind: 'course-instance', surfaceId: target.surfaceId, instanceId: plan.ids[index] }, { style: item.style })
              plan.edits.push(...patch.edits)
              if (patch.ignoredGeometry.length) advisories.push({ step: i + 1, code: 'frame-geometry', inputField: `add[${index}].style`,
                message: `第 ${index + 1} 项的 ${patch.ignoredGeometry.join('、')} 由相对位置和外框决定，已保留其余样式。` })
            }
            const additions = captureWorkingOperation(project, plan.edits)
            // The ordinary presentation mapper confines each inserted root to this state.
            // A click program, however, belongs to the surface.
            const { surfaceId, stateId } = target
            const local = stateId && !add.some(item => item.reveal)
            assertComponentCommandWritable(project, additions, t => this.canWrite(run, snapshot,
              local && (t.kind === 'course-surface' || t.kind === 'course-instance') && t.surfaceId === surfaceId
                ? { ...t, stateId } : t))
            for (const item of add) noteExample(i, item)
            edits.push(...plan.edits)
            createdProducts.set(i, plan.ids)
            for (const message of plan.warnings) advisories.push({step:i+1, code:'insertion-overlap', message})
            readPaths.push(['instances', target.instanceId, 'frame'])
          }
        } else if (mutation.name === 'object.update') {
          const properties = await this.resolvedObjectProperties(runId, model, snapshot.documentId, mutation.input.properties)
          const update = courseInstancePropertyEdits(model, target, properties)
          edits = update.edits
          if (update.ignoredGeometry.length || properties.frame?.width !== undefined || properties.frame?.height !== undefined)
            frameFeedback.set(i, update.ignoredGeometry)
          const implementation = mutation.input.properties.implementation
          if (implementation === null || implementation?.kind === 'builtin')
            edits.push({ type: 'implementation.set', instanceId: target.instanceId, implementation })
          else if (implementation?.kind === 'source') {
            const sourceInstanceId = target.instanceId
            const observed = componentProjectFiles(model.project, model.resources).find(file => file.kind === 'source'
              && file.target?.kind === 'instance' && file.target.instanceId === sourceInstanceId
              && (file.builtinSource ? file.builtinSource.part === 'entry'
                : (!file.implementation?.workspace || file.sourceFile?.path === file.implementation.workspace.entry)))
            await prepareComponentProjectFileSource(observed)
            const file: ComponentProjectFile = { ...observed, path: observed?.path ?? `source.${implementation.language === 'typescript' ? 'ts' : 'js'}`,
              kind: 'source', target: { kind: 'instance', instanceId: target.instanceId }, binding: { kind: 'instance-source', instanceId: target.instanceId },
              implementation: { ...(observed?.implementation ?? { kind: 'source', source: '', language: 'javascript' }),
                ...(implementation.language ? { language: implementation.language } : {}) } }
            let source: ContentApplySource, input: ComponentProjectFileInput | undefined
            if ('from' in implementation) {
              const port = this.options.componentContent
              if (!port?.prepareSource) throw new ToolError('service-unavailable', '当前宿主未配置组件源文件读取')
              input = await this.readComponentSource(runId, implementation.from)
              source = await port.prepareSource(input, file, 'content')
              for (const diagnostic of input.diagnostics ?? []) advisories.push({ step: i + 1,
                code: 'html-import-warning', message: `${diagnostic.code}: ${diagnostic.message}${diagnostic.reference ? ` (${diagnostic.reference})` : ''}` })
            } else source = componentFileContentSource(file, implementation.source)
            edits.push(...input?.resourceEdits ?? [], ...canonicalComponentFileEdits({ ...snapshot, model }, file, undefined, source, input))
          }
        } else edits = mutation.name === 'object.convert' ? courseInstanceConversionEdits(model, target, mutation.input) : null
        if (!edits) throw new ToolError('unsupported-operation', '此 V10 对象工具尚不支持当前修改')
        if (mutation.name === 'text.replace' && textFormat !== 'html' && textBefore !== null) {
          const selected = target.from !== undefined && target.to !== undefined
            ? sliceCourseInstanceText(textBefore, target.from, target.to) : textBefore
          if ((typeof selected === 'string' ? selected : plainDocumentText(selected)) === mutation.input.content) {
            finalTargets.push(target)
            continue
          }
        }
        const mapped = mapPresentation ? mapWorkingPresentation(model.project, target.surfaceId, target.stateId ?? null, edits) : edits
        for (const expected of captureWorkingOperation(model.project, edits, readPaths).expected) componentReadPaths.set(JSON.stringify(expected.path), expected.path)
        const command = captureWorkingOperation(model.project, mapped, readPaths)
        if (target.stateId) for (const edit of command.edits) {
          for (const instanceId of changedPresentationFrameFollowers(model.project, edit)) {
            if (!this.canWrite(run, snapshot, { kind: 'course-instance', surfaceId: target.surfaceId, stateId: target.stateId, instanceId }))
              throw new ToolError('not-authorized', '展示状态中的跟随对象超出本次授权范围')
          }
        }
        const basis = objectBaselines.get(i)
        if (basis && snapshot.model.kind === 'course-v10') {
          for (const { path } of command.expected) {
            if (!equalComponentValue(componentValueAt(basis.model.project, path), componentValueAt(snapshot.model.project, path)))
              throw new ToolError('target-conflict', `目标字段或依赖已改变：${path.join('.')}。请 read 或 inspect 当前对象后继续。`,
                { documentId: snapshot.documentId, revision: snapshot.revision, path })
          }
        }
        model = await applyPlanned(command)
        componentEdits.push(...command.edits)
        if (mutation.name === 'text.replace') target = courseInstanceTextTarget(model, target)
        if (splice) {
          const textAfter = readCourseInstanceText(model, target)!
          splice.inserted = (typeof textAfter === 'string' ? Array.from(textAfter).length : documentTextLength(textAfter))
            - (typeof textBefore === 'string' ? Array.from(textBefore).length : documentTextLength(textBefore!)) + splice.to - splice.from
          for (let previous = 0; previous < finalTargets.length; previous++) {
            const previousTarget = finalTargets[previous]
            if (isCourseInstanceRange(previousTarget)) finalTargets[previous] = mapAcknowledgedComponentRange(previousTarget, [splice])
          }
          componentSplices.push(splice)
        }
        if (mutation.name === 'text.replace' && target.from !== undefined && target.to !== undefined)
          target = { ...target, to: target.from + splice!.inserted }
        // Composing around a captured field must not promote its next authoring handle to the enclosing object.
        finalTargets.push(mutation.name === 'object.compose' ? mapAcknowledgedComponentTarget(targets[i], componentSplices, model) : target)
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
      const html = /\.html?$/i.test(snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName)
      const rewritten = html ? reconcileHtmlRewrite(before, before.slice(0, target.from) + mutation.input.content + before.slice(target.to),
        sourceOperation?.replaceFile ? 'replace-file' : target) : undefined
      model = await applyPlanned(rewritten?.changes.length ? { type: 'markdown.replace', source: rewritten.source }
        : { type: 'markdown.splice', from: target.from, to: target.to, text: mutation.input.content })
      const splice = { from: target.from, to: target.to, inserted: mutation.input.content.length }
      const changes = [splice, ...(rewritten?.changes ?? [])]
      if (rewritten?.notice) advisories.push({ step: i + 1, code: 'authoring-preserved', message: rewritten.notice })
      sourceSplices.push(...changes)
      for (let j = 0; j < finalTargets.length; j += 1) {
        const previous = finalTargets[j]
        if (sourceField(previous)) finalTargets[j] = mapAcknowledgedSourceTarget(previous, changes, before, rewritten?.source)
      }
      const updated = { ...target, to: target.from + mutation.input.content.length }
      finalTargets.push(rewritten && target.from === 0 && target.to === before.length
        ? { ...updated, to: rewritten.source.length } : mapAcknowledgedRange(updated, rewritten?.changes ?? []))
      } catch (error) {
        const diagnostic = error instanceof z.ZodError ? compactToolInputError(error, mutation, { phase: 'planning',
          ...(mutation.name === 'object.update' && mutation.input.properties.appearance !== undefined
            ? { inputFieldPrefix: 'properties.appearance', inputFieldMap: { appearance: 'properties.appearance', style: 'properties.appearance' } }
            : (mutation.name === 'object.insert' || mutation.name === 'object.compose') && mutation.input.appearance !== undefined
              ? { inputFieldPrefix: 'appearance', inputFieldMap: { style: 'appearance' } } : {}) }) : this.error(error, mutation)
        if (diagnostic.kind !== 'error') throw error
        const details = diagnostic.data && typeof diagnostic.data === 'object' ? diagnostic.data : {}
        throw new ToolError(diagnostic.code, diagnostic.message, { ...details, operationIndex: i, tool: mutation.name,
          ...('target' in mutation.input ? { target: mutation.input.target } : 'path' in mutation.input ? { path: mutation.input.path } : {}),
          phase: 'planning', commit: 'not_committed' })
      }
    }
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止，修改未提交')
    let command: DocumentCommand
    if (model.kind === 'course-v10') {
      if (snapshot.model.kind !== 'course-v10') throw new Error('文档格式在操作中改变')
      const project = snapshot.model.project
      command = captureComponentOperation(project, componentEdits)
      // A linked sibling can be outside an otherwise valid single-object grant.
      const linkedChanges = command.edits.filter(edit =>
        (edit.type === 'frame.set' || edit.type === 'instance.patch' && edit.patch.frameLink !== undefined)
        && project.instances[edit.instanceId]?.frameLink)
      if (linkedChanges.length) assertComponentCommandWritable(project, { ...command, edits:linkedChanges },
        t => this.canWrite(run,snapshot,t))
      const dependencies = mutations.flatMap(mutation => {
        if (!('dependsOn' in mutation.input) || !mutation.input.dependsOn) return []
        const selector = 'project' in mutation.input ? mutation.input.project : undefined
        return mutation.input.dependsOn.flatMap(reference => {
          const handle = this.handles.get(reference)
          if (handle) {
            const dependency = this.handle(runId, reference)
            if (dependency.documentId !== snapshot.documentId) throw new ToolError('invalid-target', '引用依据须属于当前 GLX 文档')
            return this.contentTargetPaths(this.resolve(dependency, snapshot, false)) ?? []
          }
          const captured = this.componentProjectFiles.captureFile(runId, snapshot as ComponentProjectSnapshot, reference, true, selector)
          return this.contentTargetPaths(this.componentAssetPlacement(captured.snapshot, captured.file).target) ?? []
        })
      })
      const paths = [...command.expected.map(item => item.path), ...componentReadPaths.values(), ...dependencies]
      const readExpectations = this.contentReadExpectations(runId, snapshot, paths)
      command.expected = [...new Map([...command.expected, ...[...componentReadPaths.values()].map(path => ({ path, ...componentValueAt(project, path) })), ...readExpectations]
        .map(expected => [JSON.stringify(expected.path), expected])).values()]
      model = await driver.apply(snapshot.model, command)
      // A table edit can also write a separate chart or readout. Check the
      // actual materialized changes, including overrides in named states.
      if (model.kind === 'course-v10') for (const target of Object.values(project.instances)) {
        const link = target.tableLink, next = model.project.instances[target.id]
        if (!link || !next?.tableLink) continue
        const surfaceId = courseInstanceScopeId(project, target.id)
        const requireTarget = (stateId: string | null) => {
          if (!surfaceId || !this.canWrite(run, snapshot, { kind: 'course-instance', surfaceId, stateId, instanceId: target.id }))
            throw new ToolError('not-authorized', '表格关联的图表或读数超出本次授权范围，请同时选中关联对象。')
        }
        const tableChanged = !equalComponentValue(project.instances[link.tableId]?.data, model.project.instances[link.tableId]?.data)
        const targetChanged = !equalComponentValue(target.data, next.data)
        if (tableChanged && targetChanged) requireTarget(null)
        if (!surfaceId) continue
        const before = project.instances[surfaceId]?.container?.presentation
        for (const state of model.project.instances[surfaceId]?.container?.presentation?.states ?? []) {
          const old = before?.states.find(item => item.id === state.id)?.overrides
          if (!equalComponentValue(old?.[target.id]?.data, state.overrides[target.id]?.data)
            && (tableChanged || targetChanged || !equalComponentValue(old?.[link.tableId]?.data, state.overrides[link.tableId]?.data)))
            requireTarget(state.id)
        }
      }
    } else if (isSourceDocumentModel(model)) command = { type: 'markdown.replace', source: model.source, resources: model.resources }
    else throw new ToolError('unsupported-document', '当前文档格式不受支持')
    const acknowledgedTargets = new Map<string, ToolTarget>()
    const aggregateMappings: NonNullable<import('../../shared/workbench/document').DocumentTextChanges['aggregateMappings']> = []
    for (const group of groups) if ((group.target.kind === 'course-instance' && group.target.authorField
      || group.target.kind === 'html-author-field' && !group.target.source)
      && (mutations[group.start]?.name === 'text.replace' || mutations[group.start]?.name === 'media.apply'))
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
    sourceOperation?.assertActive?.()
    const result = await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, operationId, baseRevision: snapshot.revision,
      actor: run.grant.actor, runId, runLeaseId: this.operationLease(runId, operationId, snapshot.documentId), requestDigest,
      historyGroup: this.operationLeases.get(operationId)?.historyGroup,
      ...(sourceSplices.length || aggregateMappings.length ? { textChanges: { source: sourceSplices, flow: [], ...(aggregateMappings.length ? { aggregateMappings } : {}) } } : {}),
      mutation: { type: 'command', command } }, { rebaseComponentExpectations: expectedDocument === undefined && command.type === 'component-platform.apply' })
    const committed = result.status === 'applied' || result.status === 'unchanged' ? session.readRevision(result.revision) : undefined
    if (result.status === 'applied' && committed) {
      const before = result.beforeRevision === snapshot.revision ? snapshot : session.readRevision(result.beforeRevision)
      if (before) this.recordAppliedFootprints(runId, before, committed.model, result.revision, sourceSplices, componentSplices, acknowledgedTargets)
    }
    const affected: string[] = []
    let currentText: Extract<ToolResult, { kind: 'document-operation' }>['currentText']
    const products: NonNullable<Extract<ToolResult, { kind: 'document-operation' }>['products']> = []
    const states: NonNullable<Extract<ToolResult, { kind: 'document-operation' }>['states']> = []
    if (committed) {
      const refreshedByStep = new Map<number, { operationIndex: number; target: string }>()
      for (const [operationIndex, group] of groups.entries()) {
        const i = group.start
        // Deleted/moved intermediate targets are still affected. Do not turn their durable ACK into a failure.
        try {
          const target = acknowledgedTargets.get(documentDigest(group.target)) ?? finalTargets[i]
          // Program text generated at runtime may have no static source span.
          // Pair the committed reading with this write's refreshed handle.
          const text = groups.length === 1 && mutations[i]?.name === 'text.replace' && group.handle.writable
            && target.kind === 'course-instance' && target.authorField?.kind === 'text' && !target.authorField.sourceRegion
            ? readTarget(committed.model, target) : undefined
          const refreshed = this.capture(runId, committed, target, group.handle.writable)
          if (typeof text === 'string') currentText = { writableTarget: refreshed,
            ...(text.length <= 140 ? { text } : { total: text.length }) }
          affected.push(refreshed)
          if (createdStates.has(i)) refreshedByStep.set(i, { operationIndex, target: refreshed })
          if (run.contentTarget && group.handle === this.handles.get(run.contentTarget)) run.contentTarget = refreshed
        }
        catch {
          const input = mutations[i].input
          const original = 'path' in input ? input.path : 'targets' in input ? input.targets[0] : input.target ?? run.contentTarget
          if (original) affected.push(original)
        }
      }
      for (const handle of this.additionalMutationHandles(runId, mutations)) {
        try { affected.push(this.capture(runId, committed, handle.target, handle.writable)) } catch { /* Earlier operations may have removed an acknowledged target. */ }
      }
      if (committed.model.kind === 'course-v10') for (const [operationIndex, ids] of createdProducts) for (const instanceId of ids) {
        const instance = committed.model.project.instances[instanceId]
        if (!instance) continue
        const destination = finalTargets[operationIndex]
        const target = this.captureCreatedInstance(runId, committed, instanceId, 'stateId' in destination ? destination.stateId ?? undefined : undefined)
        if (target) {
          if (!affected.includes(target)) affected.push(target)
          const mutation = mutations[operationIndex]
          const insertion = mutation?.name === 'object.insert' ? mutation.input
            : mutation?.name === 'object.compose' ? mutation.input.add?.[ids.indexOf(instanceId)] : undefined
          const contentOrigin = !insertion ? undefined : professionalAuthoringExample(insertion.kind, insertion) ? 'authoring-example' as const
            : insertion.text === '' || insertion.kind === 'table' && insertion.table === undefined ? 'blank' as const
              : insertion.text !== undefined || insertion.kind === 'art' || Object.hasOwn(insertion, insertion.kind) ? 'provided' as const : 'default' as const
          products.push({ operationIndex, tool: mutations[operationIndex]?.name, target, instanceId, name: instance.name ?? committed.model.project.definitions[instance.definitionId]?.title ?? '',
            role: committed.model.project.definitions[instance.definitionId]?.role ?? 'mixed', container: owningContainer(committed.model.project, instanceId), commit: 'committed',
            ...(contentOrigin ? { contentOrigin } : {}) })
        }
      }
      if (committed.model.kind === 'course-v10') for (const [step, { surfaceId, stateId }] of createdStates) {
        const page = refreshedByStep.get(step)
        const state = componentContainers(committed.model.project).find(page => page.id === surfaceId)?.presentation?.states.find(state => state.id === stateId)
        if (!page || !state) continue
        const stateTarget: ToolTarget = { kind: 'course-surface', surfaceId, stateId }
        const target = this.capture(runId, committed, stateTarget, this.canWrite(run, committed, stateTarget))
        states.push({ operationIndex: page.operationIndex, surfaceId, pageTarget: page.target, stateId, title: state.title, target })
      }
      if (committed.model.kind === 'course-v10') for (const [step, mutation] of mutations.entries()) {
        const target = finalTargets[step]
        if (target?.kind !== 'course-instance' || !['object.insert', 'object.update', 'object.compose', 'text.replace'].includes(mutation.name)) continue
        const data = mutation.name === 'object.update' ? mutation.input.properties.data : undefined
        const appearances = [
          mutation.name === 'object.insert' || mutation.name === 'object.compose' ? mutation.input.appearance : undefined,
          mutation.name === 'object.update' ? mutation.input.properties.appearance : undefined,
          data && typeof data === 'object' && !Array.isArray(data) && 'appearance' in data ? data.appearance : undefined,
        ]
        const suppliedBackgroundColor = appearances.some(appearance => !!appearance && typeof appearance === 'object' && !Array.isArray(appearance) && Object.hasOwn(appearance, 'backgroundColor'))
        try {
          const ignored = frameFeedback.get(step)
          const frame = ignored && courseFrameAdvisory(committed.model, target, step + 1, ignored)
          if (frame) advisories.push(mutation.name === 'object.compose' ? { ...frame, inputField:'style' } : frame)
          advisories.push(...courseTextAdvisories(committed.model.project, target, step, suppliedBackgroundColor))
        }
        catch { /* Later batch operations may remove an acknowledged target; preserve the durable ACK. */ }
      }
    }
    return { kind: 'document-operation', result, affected, ...(currentText && { currentText }), ...(products.length ? { products } : {}),
      ...(templateRows && committed ? { templateRows } : {}),
      ...(states.length ? { states } : {}), ...(advisories.length ? { advisories } : {}) }
  }

  /** Only the committed new object becomes observed; existing sibling facts are never advanced by an ACK. */
  private captureCreatedInstance(runId: string, snapshot: DocumentSnapshot, instanceId: string, stateId?: string): string | undefined {
    if (snapshot.model.kind !== 'course-v10') return undefined
    const surfaceId = courseInstanceScopeId(snapshot.model.project, instanceId)
    if (!surfaceId || !snapshot.model.project.instances[instanceId]) return undefined
    if (stateId && !componentContainers(snapshot.model.project).find(page => page.id === surfaceId)
      ?.presentation?.states.some(state => state.id === stateId)) return undefined
    const target: ToolTarget = { kind: 'course-instance', surfaceId, instanceId, ...(stateId ? { stateId } : {}) }
    this.recordContentRead(runId, snapshot, target)
    return this.capture(runId, snapshot, target, this.canWrite(this.run(runId), snapshot, target))
  }

  private readIdentity(runId: string, snapshot: DocumentSnapshot, target: ToolTarget) {
    return { runId, lease: this.runs.get(runId)?.documentLeases.get(snapshot.documentId) ?? runId, documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, target: documentDigest(target) }
  }

  /** Content observations bind only the semantic fields actually supplied, never sibling frames. */
  private recordContentRead(runId: string, snapshot: DocumentSnapshot, target: ToolTarget): void {
    if (target.kind === 'text-selection') { for (const fragment of target.fragments) this.recordContentRead(runId, snapshot, fragment.target); return }
    if (snapshot.model.kind !== 'course-v10') return
    if (target.kind === 'spatial-graph') {
      const run = this.run(runId)
      let basis = run.contentReads.get(snapshot.documentId)
      if (!basis || basis.epoch !== snapshot.epoch) {
        basis = { epoch: snapshot.epoch, expected: new Map() }; run.contentReads.set(snapshot.documentId, basis)
      }
      for (const path of spatialGraphDependencyPaths(snapshot.model.project, target))
        basis.expected.set(JSON.stringify(path), { path, ...structuredClone(componentValueAt(snapshot.model.project, path)) })
      return
    }
    if (target.kind !== 'course-instance') return
    if(isCourseInstanceRange(target) || target.authorField) {
      const run=this.run(runId);let basis=run.contentReads.get(snapshot.documentId)
      if(!basis || basis.epoch!==snapshot.epoch){basis={epoch:snapshot.epoch,expected:new Map()};run.contentReads.set(snapshot.documentId,basis)}
      basis.ranges ??= new Map();basis.ranges.set(documentDigest(target),{target:structuredClone(target),footprint:targetFootprint(snapshot.model,target)})
      return
    }
    const project = snapshot.model.project, instance = project.instances[target.instanceId]
    if (!instance) return
    const paths: string[][] = [['instances', instance.id, 'definitionId']]
    const fieldScope=target.fieldScope ?? 'data'
    let dataPath = ['instances', instance.id, fieldScope]
    if (target.stateId) {
      const surface = componentContainers(project).find(value => value.id === target.surfaceId)
      const index = surface?.presentation?.states.findIndex(value => value.id === target.stateId) ?? -1
      if (index < 0) return
      const statePath = ['@surface', target.surfaceId, 'presentation', 'states', String(index)]
      paths.push([...statePath, 'id'])
      const overridePath = [...statePath, 'overrides', instance.id, fieldScope]
      if (componentValueAt(project, overridePath).exists) dataPath = overridePath
      else paths.push(overridePath)
    }
    dataPath = [...dataPath, ...(target.dataPath ?? [])]
    paths.push(dataPath, ...componentFieldIdentityPaths(project, dataPath))
    const run = this.run(runId)
    let basis = run.contentReads.get(snapshot.documentId)
    if (!basis || basis.epoch !== snapshot.epoch) {
      basis = { epoch: snapshot.epoch, expected: new Map() }
      run.contentReads.set(snapshot.documentId, basis)
    }
    for (const path of paths) {
      for (const [key, previous] of basis.expected) if (path.length < previous.path.length
        && path.every((part, index) => part === previous.path[index])) basis.expected.delete(key)
      basis.expected.set(JSON.stringify(path), { path, ...structuredClone(componentValueAt(project, path)) })
    }
  }

  private contentTargetPaths(target: ToolTarget): string[][] | undefined {
    if (target.kind === 'document') return [[]]
    if (target.kind === 'text-selection') return target.fragments.flatMap(fragment => this.contentTargetPaths(fragment.target) ?? [])
    if (target.kind === 'course-surface' || target.kind === 'spatial-graph') return [['@surface', target.surfaceId], ['instances', target.surfaceId]]
    if (target.kind === 'course-instance') return [['instances', target.instanceId, ...(target.dataPath ? [target.fieldScope ?? 'data', ...target.dataPath] : [])]]
  }

  private contentReadExpectations(runId: string, snapshot: DocumentSnapshot, paths: readonly string[][]): ComponentExpectation[] {
    const basis = this.run(runId).contentReads.get(snapshot.documentId)
    if (!basis || snapshot.model.kind !== 'course-v10') return []
    if (basis.epoch !== snapshot.epoch) throw new ToolError('stale-epoch', '读取依据所属文档已关闭或重开')
    const project = snapshot.model.project
    const prefix = (left: readonly string[], right: readonly string[]) => left.length <= right.length && left.every((part, index) => part === right[index])
    const observed = new Map<string, ComponentExpectation>()
    for (const expected of [...basis.expected.values()].sort((a, b) => a.path.length - b.path.length)) {
      if (paths.some(path => prefix(path, expected.path))) {
        observed.set(JSON.stringify(expected.path), expected)
        continue
      }
      for (const path of paths.filter(path => prefix(expected.path, path))) {
        let value: unknown = expected.value, exists = expected.exists
        for (const part of path.slice(expected.path.length)) {
          if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) { exists = false; break }
          value = (value as Record<string, unknown>)[part]
        }
        observed.set(JSON.stringify(path), { path, exists, ...(exists ? { value: value as ComponentExpectation['value'] } : {}) })
      }
    }
    const changed: ComponentExpectation[] = []
    const rangeChanges:string[]=[]
    // A marquee selection may refer to the same source through many fields.
    // Retain that source only once without renewing a previous expectation.
    for(const [key,entry] of basis.ranges ?? []) {
      const path=['instances',entry.target.instanceId,entry.target.fieldScope ?? 'data',...(entry.target.dataPath ?? [])]
      let relevant = [path]
      if (entry.target.authorField) try { relevant = courseAuthorFieldReadPaths(snapshot.model, entry.target) }
      catch { /* A deleted author field still has an original object identity. */ }
      if (!paths.some(item => relevant.some(read => prefix(item, read) || prefix(read, item)))) continue
      let matches=false;try {matches=!entry.conflicted && targetFootprint(snapshot.model,entry.target)===entry.footprint}catch{}
      if(matches) {
        if (entry.target.authorField) for (const read of relevant) {
          const id = JSON.stringify(read)
          if (!observed.has(id)) observed.set(id, { path: read, ...componentValueAt(project, read) })
        }
      } else {
        changed.push({path,...structuredClone(componentValueAt(project,path))});rangeChanges.push(key)
      }
    }
    for (const expected of observed.values()) {
      const current = componentValueAt(project, expected.path)
      if (current.exists !== expected.exists || !equalComponentValue(current.value, expected.value))
        changed.push({ path: expected.path, ...structuredClone(current) })
    }
    if (changed.length) {
      basis.pending = changed
      basis.pendingRanges=rangeChanges
      throw new ToolError('read-basis-changed', '本次生成直接读取的内容已改变，旧结果未提交。请根据当前事实重新判断并继续本任务。',
        { documentId: snapshot.documentId, revision: snapshot.revision, current: changed })
    }
    return structuredClone([...observed.values()])
  }

  /** Main calls only when the changed-facts reply enters a new model request, never to replay a command. */
  acknowledgeContentFacts(runId: string, facts: readonly { documentId: string; current: readonly ComponentExpectation[] }[]): void {
    const run = this.run(runId)
    if (run.stopped) throw new ToolError('run-stopped', '任务已停止')
    for (const fact of facts) {
      const basis = run.contentReads.get(fact.documentId)
      if (!basis?.pending || !equalComponentValue(basis.pending, fact.current)) continue
      for (const expected of basis.pending ?? []) basis.expected.set(JSON.stringify(expected.path), expected)
      for(const key of basis.pendingRanges ?? [])basis.ranges?.delete(key)
      delete basis.pendingRanges
      delete basis.pending
    }
  }

  private async read(runId: string, method: string, input: { target: string; state?: string | null; cursor?: string; limit?: number; detail?: 'semantic' | 'object' }): Promise<ToolResult> {
    let handle = this.handle(runId, input.target)
    await this.options.prepareInput?.(handle.documentId)
    const snapshot = await this.registry.get(handle.documentId).drain()
    if (snapshot.model.kind === 'course-v10' && handle.conflicted && componentRange(handle.target) && !handle.recoveryTarget)
      throw new ToolError('target-conflict', '旧文字范围无法唯一定位。请读取其所属对象并重新选择当前范围。')
    let target = this.resolve(handle, snapshot, false)
    if (input.state !== undefined) {
      if (snapshot.model.kind !== 'course-v10' || target.kind !== 'course-surface' && target.kind !== 'course-instance')
        throw new ToolError('invalid-target', '展示状态需要页面或对象目标')
      const surfaceId = target.surfaceId
      const surface = componentContainers(snapshot.model.project).find(value => value.id === surfaceId)
      const exact = surface?.presentation?.states.find(value => value.id === input.state)
      const matches = exact ? [exact] : surface?.presentation?.states.filter(value => value.title === input.state) ?? []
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
    const digest = documentDigest(content)
    let offset = 0
    if (input.cursor) {
      const cursor = this.cursors.get(input.cursor)
      const identity = this.readIdentity(runId, snapshot, target)
      if (!cursor || cursor.runId !== identity.runId || cursor.documentId !== identity.documentId || cursor.epoch !== identity.epoch
        || cursor.revision !== identity.revision || cursor.target !== identity.target || cursor.method !== method || cursor.digest !== digest) throw new ToolError('stale-cursor', 'cursor 无效或内容已改变；省略 cursor 从首页读取，续读使用该回执的 nextCursor')
      offset = cursor.offset
    }
    const refreshed = this.refreshReadHandle(handle, snapshot, target)
    const refreshedHandle = this.handle(runId, refreshed)
    // Large page requests are served in chunks, not rejected after a paid model round.
    const limit = method === 'listChildren' ? Math.min(input.limit ?? 100, 1000)
      : input.limit === undefined ? DEFAULT_READ_CHARS : Math.min(input.limit * 100, 64_000)
    const end = Math.min(offset + limit, content.length)
    let data: unknown
    if (typeof content === 'string') data = { target: refreshed, text: content.slice(offset, end), offset, total: content.length, truncated: end < content.length,
      ...(author && { view: 'author', version: sourceDocumentVersion(snapshot) }),
      ...(!offset && author?.authoring && { authoring: author.authoring }) }
    else data = content.slice(offset, end).map(child => {
      const writable = !refreshedHandle.readOnly && (refreshedHandle.writable && containsTarget(target, child.target, snapshot.model)
        || this.canWrite(this.run(runId), snapshot, child.target))
      return { target: this.capture(runId, snapshot, child.target, writable, refreshedHandle.readOnly), label: child.label, kind: child.target.kind }
    })
    // Semantic reads expose the selected content first. Source discovery is
    // explicit, so a short edit does not pull an unrelated project directory.
    if (method === 'read' && input.detail === 'object' && !offset && snapshot.model.kind === 'course-v10'
      && (target.kind === 'document' || target.kind === 'course-surface' || target.kind === 'spatial-graph'
        || target.kind === 'course-instance' && !target.authorField && !target.dataPath && target.from === undefined)) {
      // File reads capture the current owner independently of a stale mutation
      // handle. Its existing grant and explicit read-only choice still apply.
      const project = this.capture(runId, snapshot, target, !handle.readOnly && this.canWrite(this.run(runId), snapshot, target), handle.readOnly)
      const scope = this.componentProjectScope(runId, project, snapshot as ComponentProjectSnapshot)
      const listing = this.componentProjectFiles.listScope(runId, snapshot as ComponentProjectSnapshot, scope, undefined, undefined, project)
      data = { ...data as Record<string, unknown>, authoring: { project, revision: listing.revision,
        files: target.kind === 'spatial-graph' ? listing.files.filter(file => file.type !== 'reference') : listing.files,
        ...(listing.nextOffset !== undefined ? { next: { tool: 'file.list', input: { source: 'project', project, offset: listing.nextOffset } } } : {}) } }
    }
    if(method==='read'){
      if(handle.recoveryTarget)this.run(runId).contentReads.get(snapshot.documentId)?.ranges?.delete(documentDigest(handle.target))
      this.recordContentRead(runId,snapshot,target)
    }
    if (end < content.length) {
      const nextCursor = `c${this.createId()}`
      this.cursors.set(nextCursor, { ...this.readIdentity(runId, snapshot, target), method, digest, offset: end })
      return { kind: 'read', data, nextCursor }
    }
    return { kind: 'read', data }
  }
}
