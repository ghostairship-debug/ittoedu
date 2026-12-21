/**
 * HTML preview request / page-message contracts (M23).
 *
 * Main recognises this request family through the existing strict
 * `workspaceFiles` union and routes it to `HtmlPreviewService`. Two rules hold
 * throughout:
 *
 * 1. Requests describe *which* document and *which* tab, never a path. Main
 *    resolves the file path and the text model from the open document session,
 *    so a renderer cannot name a root directory or an arbitrary file.
 * 2. Page messages are a separate strict envelope from Main requests. They
 *    report observations, diagnostics, pagination intent and key intent only — never a
 *    document write command, never replacement body text, never a save request.
 *    The value written always originates from the workbench's own edit input
 *    and its real commit action.
 */
import { z } from 'zod'
import { htmlSourceEditCommandSchema, type HtmlSourceEditOutcome } from '../html/sourceEditCommands'
import { componentAuthorGeometryObservationSchema, componentAuthorRecordSchema, componentAuthorRecordsSchema } from '../contracts/component-platform/schema'
import type { ComponentAuthorRecord } from '../contracts/component-platform/runtime'
import type { DocumentBinding } from './document'

const id = z.string().min(1)
const revision = z.number().int().nonnegative()
const bindingVersion = z.number().int().nonnegative()
const coordinate = z.number().finite()
const extent = z.number().finite().nonnegative()

/** Preview-only identity. The first save replaces 0 with the host's file binding version. */
export function htmlPreviewBindingVersion(binding: DocumentBinding): number {
  return binding.kind === 'file' ? binding.bindingVersion : 0
}

/** Bounded number of targets one page report may carry. */
export const HTML_PREVIEW_TARGET_MAX = 64

const text = z.string()

export const htmlPreviewTargetKindSchema = z.enum(['text', 'image'])

const span = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
}).strict()

const rect = z.object({ x: coordinate, y: coordinate, width: extent, height: extent }).strict()

/** Read-only point probes. No HTML or user-input values cross this boundary. */
export const htmlElementProbeSchema = z.object({
  path: z.array(z.object({
    name: z.string().min(1).max(100), index: z.number().int().nonnegative(), peers: z.number().int().positive(),
    id: z.string().max(160), classes: z.string().max(300),
  }).strict()).min(1).max(128),
  rect,
  directText: z.string().max(160),
  /** One explicit element pick can also identify its sole direct text node. */
  textTarget: z.lazy(() => htmlPreviewTargetReportSchema).optional(),
  dynamic: z.boolean(),
  styles: z.array(z.tuple([z.string().max(50), z.string().max(160)])).max(32),
  /** A single explicit pick can see different paint and pointer owners. */
  receiver: z.boolean().optional(),
  /** A separate layer at an explicit inspector pick, never an ancestor. */
  behind: z.literal(true).optional(),
  /** The nearest inline script write, only while its owner still has the same identity. */
  markup: z.object({
    depth: revision, script: revision,
    keys: z.array(z.tuple([z.string().max(80), z.string().max(160)])).max(32),
  }).strict().optional(),
  animation: z.object({
    name: text, duration: z.number().finite().nonnegative(), selector: text.optional(),
    offsets: z.array(z.number().min(0).max(1)), playbackKey: id.optional(),
  }).strict().optional(),
  paint: z.array(z.object({
    property: id, value: text, declaration: text, selector: text,
    variables: z.array(z.object({ property: text, selector: text }).strict()).optional(),
  }).strict()).max(8).optional(),
  drag: z.object({
    authorKey: id,
    parentToViewport: z.tuple([coordinate, coordinate, coordinate, coordinate, coordinate, coordinate]),
  }).strict().optional(),
}).strict()
export type HtmlElementProbe = z.infer<typeof htmlElementProbeSchema>
export type HtmlAnimationCommand = {
  type: 'html-preview.animation'; loadId: string; key: string; action: 'pause' | 'step' | 'resume'
}
export type HtmlPointProbeRequest = {
  type: 'html-preview.inspect-points'; loadId: string; requestId: string
  points: Array<{ x: number; y: number }>; includeAncestors: boolean; includeLayers?: boolean
}

/** A transient UI handle chosen by the workbench; never a persistent identity. */
const targetHandle = id

/** A generated call site observed inside the preview. Only Main can map it to an actual project file. */
const generatedPoint = z.object({
  url: id, line: z.number().int().positive(), column: z.number().int().positive(),
}).strict()
const jsxCallSite = generatedPoint.extend({
  child: z.number().int().nonnegative(), count: z.number().int().positive(),
  reactKey: z.string().optional(),
  owner: generatedPoint.optional(),
  directReturn: z.literal(true).optional(),
  vueKey: z.union([z.string(), z.number()]).optional(),
}).strict()
export interface HtmlJsxText {
  name: string
  path: string
  line: number
  source: string
  from: number
  to: number
  expression: boolean
  callEdit?: {
    line: number
    property: string
    from: number
    to: number
    fallback?: string
    prepare: { from: number; to: number; text: string }[]
  }
  jsxAttribute?: boolean
  vueTemplate?: boolean
  declaration?: string
}

/**
 * The page's description of what it believes it is pointing at. Main never
 * trusts this: it re-resolves against the current canonical source and rejects
 * a mismatch rather than writing to a guessed position.
 */
export const htmlPreviewTargetReportSchema = z.object({
  handle: targetHandle,
  kind: htmlPreviewTargetKindSchema,
  /** Source context the page observed, used to disambiguate identical text. */
  domPath: z.array(z.object({ name: z.string(), index: z.number().int().nonnegative(), originalClass: z.string().optional() }).strict()),
  sectionOrder: z.number().int().nonnegative().nullable(),
  /** Raw (entity-encoded) source text or attribute value the page displayed. */
  rawText: text,
  displayText: z.string().optional(),
  readingState: z.enum(['hidden', 'selected', 'current']).optional(),
  layerPath: componentAuthorRecordSchema.shape.binding.shape.path.optional(),
  attributeName: z.string().nullable(),
  rect,
  /** The rendered paragraph floats this image, including via a stylesheet. */
  paragraphFloat: z.literal(true).optional(),
  /** True when the page created this node at runtime rather than parsing it. */
  scriptCreated: z.boolean(),
  jsxCall: jsxCallSite.optional(),
  authoring: z.object({ authorKey: id, record: componentAuthorRecordSchema }).strict().optional(),
  bindingStatus: z.enum(['bound', 'unmounted', 'unresolved', 'source-required']).optional(),
  geometry: componentAuthorGeometryObservationSchema.optional(),
  textStyle: z.record(z.string(), z.string()).optional(),
  selection: z.object({ anchor: z.number().int().nonnegative(), focus: z.number().int().nonnegative(), word: z.boolean().optional() }).strict().optional(),
}).strict()

export const htmlPreviewRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('html-preview.jsx-text'), leaseId: id, loadId: id,
    call: jsxCallSite, tag: id, value: text }).strict(),
  z.object({
    type: z.literal('html-preview.development'), leaseId: id, tabId: id,
    action: z.enum(['start', 'current', 'styles', 'stop', 'status']),
    entryRevision: revision.optional(),
  }).strict(),
  z.object({ type: z.literal('html-preview.edit-source'), operationId: id, documentId: id, epoch: id, baseRevision: revision, bindingVersion, leaseId: id, loadId: id, command: htmlSourceEditCommandSchema }).strict(),
  /** Open a preview lease for an already-open HTML document in a given tab. */
  z.object({
    type: z.literal('html-preview.open'),
    documentId: id,
    epoch: id,
    expectedBindingVersion: bindingVersion,
    tabId: id,
    liveDraft: z.object({ loadId: id, revision }).strict().optional(),
  }).strict(),
  /** Idempotent release; releasing an unknown or already-released lease succeeds. */
  z.object({ type: z.literal('html-preview.release'), leaseId: id, tabId: id }).strict(),
  /** Resolve a page-reported target against the current canonical source. */
  z.object({
    type: z.literal('html-preview.resolve-target'),
    leaseId: id,
    loadId: id,
    revision,
    targets: z.array(htmlPreviewTargetReportSchema).max(HTML_PREVIEW_TARGET_MAX),
  }).strict(),
  /**
   * Apply one human edit. An image replacement carries picker bytes, while
   * an inline image uses the dropped file's data URL. Neither names a path.
   */
  z.object({
    type: z.literal('html-preview.edit'),
    operationId: id,
    documentId: id,
    epoch: id,
    baseRevision: revision,
    bindingVersion,
    leaseId: id,
    loadId: id,
    target: targetHandle,
    change: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('text'), value: text }).strict(),
      z.object({ kind: z.literal('style'), patch: z.record(z.string().min(1), z.string().nullable()) }).strict(),
      z.object({ kind: z.literal('geometry'), geometry: componentAuthorRecordSchema.shape.overrides.shape.geometry.unwrap() }).strict(),
      componentAuthorRecordSchema.shape.overrides.shape.inlineImage.unwrap().extend({ kind: z.literal('inline-image') }),
      z.object({
        kind: z.literal('image'),
        name: z.string().min(1),
        mimeType: z.string().min(1),
        bytes: z.instanceof(Uint8Array)
          .refine(bytes => bytes.byteLength > 0, '图片字节不能为空'),
      }).strict(),
    ]),
  }).strict(),
])

export type HtmlPreviewRequest = z.infer<typeof htmlPreviewRequestSchema>

/** Source locator Main derived for one resolved target. */
export interface HtmlPreviewSourceLocator {
  documentId: string
  epoch: string
  revision: number
  bindingVersion: number
  targetKind: z.infer<typeof htmlPreviewTargetKindSchema>
  elementSpan: { start: number; end: number }
  valueSpan: { start: number; end: number } | null
  attributeName: string | null
  expectedRaw: string
  authoring?: { authorKey: string; record: ComponentAuthorRecord }
}

export type HtmlPreviewResolvedTarget =
  | { handle: string; status: 'editable'; locator: HtmlPreviewSourceLocator }
  | { handle: string; status: 'not-editable'; reason: 'script-created' | 'not-unique' | 'source-changed' | 'unsupported-target' }

export type HtmlEntryStylePatch = { expected: string; css: string }
export type HtmlPreviewStylePatch = HtmlEntryStylePatch
  | { domPath: z.infer<typeof htmlPreviewTargetReportSchema>['domPath']; attributes: Record<string, string>; style: string | null }

export interface HtmlDevelopmentStatus {
  /** A status check can discover a project after its entry was opened. It never starts the script. */
  recognized?: boolean
  running: boolean
  styles?: { id: string; css: string }[]
  /** Open stylesheets contributing to the current Vite copy, including imports. */
  styleInputs?: Array<{ documentId: string; epoch: string; revision: number }>
  currentDraft?: boolean
  origin?: string
  issue?: string
  localModels?: Array<{ name: string; path: string }>
}

export interface HtmlPreviewLease {
  localModels?: HtmlDevelopmentStatus['localModels']
  /** Versions selected from the local resource closure for this load, including open drafts. */
  localScripts?: Array<{ name: string; path: string; version: string }>
  /** Text data fetched by this page. Only the session identity travels with the lease. */
  localData?: Array<{ name: string; path: string; opened?: { documentId: string; epoch: string; revision: number; dirty: boolean } }>
  /** Existing source sessions actually used by this load, keyed by the local script name. */
  openScripts?: Array<{ name: string; documentId: string; epoch: string; revision: number; source: string;
    dirty: boolean; undoDepth: number; redoDepth: number }>
  development?: HtmlDevelopmentStatus
  leaseId: string
  documentId: string
  epoch: string
  revision: number
  bindingVersion: number
  loadId: string
  url: string
}

export type HtmlPreviewEditOutcome =
  | { status: 'applied'; revision: number; savedRevision: number | null; dirty: true; patch: { handle: string; kind: 'text' | 'image'; value: string; rewroteResponsive?: boolean; authoringRecords?: z.infer<typeof componentAuthorRecordsSchema>; authoringAnchor?: string } }
  | { status: 'unchanged'; revision: number }
  | { status: 'rejected'; reason: 'stale-epoch' | 'stale-revision' | 'stale-binding' | 'lease-released' | 'source-changed' | 'not-editable' | 'conflict' }

export type HtmlPreviewResponse<T extends HtmlPreviewRequest> =
  T extends { type: 'html-preview.open' } ? HtmlPreviewLease
  : T extends { type: 'html-preview.jsx-text' } ? HtmlJsxText | null
  : T extends { type: 'html-preview.development' } ? HtmlDevelopmentStatus
  : T extends { type: 'html-preview.release' } ? { released: boolean }
  : T extends { type: 'html-preview.resolve-target' } ? { revision: number; targets: HtmlPreviewResolvedTarget[] }
  : T extends { type: 'html-preview.edit-source' } ? HtmlSourceEditOutcome
  : HtmlPreviewEditOutcome

/**
 * Page -> workbench envelope. Separate from Main requests on purpose: this is
 * untrusted page output that only ever produces editor-side UI state.
 */
export const htmlPreviewPageMessageSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('image-file-drag'), protocol: z.literal(1), leaseId: id, loadId: id, seq: revision,
    point: z.object({ x: coordinate, y: coordinate }).strict().nullable(),
    file: z.custom<File>(value => typeof File !== 'undefined' && value instanceof File).nullable().optional() }).strict(),
  z.object({ event: z.literal('image-drag'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: revision, origin: z.object({ x: coordinate, y: coordinate, pointerId: revision, image: htmlElementProbeSchema,
      inlineKey: id.optional(), paragraphFloat: z.literal(true).optional() }).strict().nullable(),
    cancelled: z.boolean().optional() }).strict(),
  z.object({ event: z.literal('diagnostics'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: z.number().int().nonnegative(), messages: z.array(z.string().min(1).max(180)).max(3) }).strict(),
  z.object({ event: z.literal('element-probes'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: z.number().int().nonnegative(), requestId: id, probes: z.array(htmlElementProbeSchema).max(HTML_PREVIEW_TARGET_MAX) }).strict(),
  z.object({ event: z.literal('inspection-lost'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: z.number().int().nonnegative() }).strict(),
  z.object({ event: z.literal('selection'), protocol: z.literal(1), leaseId: id, loadId: id, seq: z.number().int().nonnegative(),
    handle: id, anchor: z.number().int().nonnegative(), focus: z.number().int().nonnegative(), word: z.boolean().optional() }).strict(),
  z.object({ event: z.literal('card-targets'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: z.number().int().nonnegative(), targets: z.array(htmlPreviewTargetReportSchema).max(HTML_PREVIEW_TARGET_MAX) }).strict(),
  z.object({
    event: z.literal('ready'),
    protocol: z.literal(1),
    leaseId: id,
    loadId: id,
    sectionCount: z.number().int().min(0),
    sectionsAmbiguous: z.boolean(),
  }).strict(),
  z.object({
    event: z.literal('targets'),
    protocol: z.literal(1),
    leaseId: id,
    loadId: id,
    seq: z.number().int().nonnegative(),
    targets: z.array(htmlPreviewTargetReportSchema).max(HTML_PREVIEW_TARGET_MAX),
    intent: z.enum(['select', 'edit', 'observe']).optional(),
    probes: z.array(htmlElementProbeSchema).max(HTML_PREVIEW_TARGET_MAX).optional(),
  }).strict(),
  z.object({
    event: z.literal('gesture'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: z.number().int().nonnegative(), handle: id,
    phase: z.enum(['start', 'update', 'end', 'cancel']),
    pointerId: z.number().int().nonnegative(), x: coordinate, y: coordinate,
    shift: z.boolean(), alt: z.boolean(),
  }).strict(),
  z.object({
    event: z.literal('edit-targets'),
    protocol: z.literal(1),
    leaseId: id,
    loadId: id,
    seq: z.number().int().nonnegative(),
    scanId: id,
    targets: z.array(htmlPreviewTargetReportSchema).max(HTML_PREVIEW_TARGET_MAX),
  }).strict(),
  z.object({
    event: z.literal('edit-mode-ready'),
    protocol: z.literal(1),
    leaseId: id,
    loadId: id,
    seq: z.number().int().nonnegative(),
    requestId: id,
    enabled: z.boolean(),
  }).strict(),
  z.object({
    event: z.literal('edit-mode-error'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: z.number().int().nonnegative(), requestId: id, enabled: z.boolean(), message: z.string(),
  }).strict(),
  z.object({
    event: z.literal('page'),
    protocol: z.literal(1),
    leaseId: id,
    loadId: id,
    seq: z.number().int().nonnegative(),
    pageIndex: z.number().int().nonnegative(),
    perPageScroll: extent,
  }).strict(),
  z.object({
    event: z.literal('key'),
    protocol: z.literal(1),
    leaseId: id,
    loadId: id,
    seq: z.number().int().nonnegative(),
    intent: z.enum(['next-page', 'previous-page', 'save', 'undo', 'redo']),
  }).strict(),
  z.object({
    event: z.literal('viewport'),
    protocol: z.literal(1),
    leaseId: id,
    loadId: id,
    seq: z.number().int().nonnegative(),
    width: extent,
    height: extent,
  }).strict(),
])

export type HtmlPreviewPageMessage = z.infer<typeof htmlPreviewPageMessageSchema>

/** Verify a page message belongs to the live lease/load and is in order. */
export function acceptHtmlPreviewPageMessage(
  message: HtmlPreviewPageMessage,
  current: { leaseId: string; loadId: string; lastSeq: number },
): { accept: boolean; reason?: string } {
  if (message.leaseId !== current.leaseId) return { accept: false, reason: 'stale-lease' }
  if (message.loadId !== current.loadId) return { accept: false, reason: 'stale-load' }
  if (message.event === 'ready') return { accept: true }
  if (message.seq <= current.lastSeq) return { accept: false, reason: 'out-of-order' }
  return { accept: true }
}

type HtmlPreviewOpenRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.open' }>
type HtmlPreviewReleaseRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.release' }>
type HtmlPreviewResolveRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.resolve-target' }>
type HtmlPreviewEditRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.edit' }>

/**
 * Main-side preview port, implemented by the preview service (B2). The
 * `workspaceFiles` channel routes preview requests here after the
 * strict union parse; the port owns leases, token validation, the readable file
 * closure and the edit transaction. Until a host is injected, preview requests
 * fail closed rather than falling back to any workspace mutation path.
 */
export interface HtmlPreviewHost {
  jsxText(request: Extract<HtmlPreviewRequest, { type: 'html-preview.jsx-text' }>): Promise<HtmlJsxText | null>
  development(request: Extract<HtmlPreviewRequest, { type: 'html-preview.development' }>): Promise<HtmlDevelopmentStatus>
  open(request: HtmlPreviewOpenRequest): Promise<HtmlPreviewLease>
  release(request: HtmlPreviewReleaseRequest): Promise<{ released: boolean }>
  resolveTarget(request: HtmlPreviewResolveRequest): Promise<{ revision: number; targets: HtmlPreviewResolvedTarget[] }>
  edit(request: HtmlPreviewEditRequest): Promise<HtmlPreviewEditOutcome>
  editSource(request: Extract<HtmlPreviewRequest, { type: 'html-preview.edit-source' }>): Promise<HtmlSourceEditOutcome>
}

/**
 * Classify an already-parsed request. The enclosing union has been validated by
 * the caller, so parsing again here only decides routing — it cannot admit a
 * request shape the workspace schema rejected.
 */
export function isHtmlPreviewRequest(value: unknown): value is HtmlPreviewRequest {
  return htmlPreviewRequestSchema.safeParse(value).success
}

export { span as htmlPreviewSpanSchema, rect as htmlPreviewRectSchema }
export type PlacedImageState = {
  path: Array<{ name: string; index: number }>
  attributes: Record<string, string>
}

export type PlacedImagePatch = {
  before?: PlacedImageState
  after?: PlacedImageState
  paragraph?: { path: PlacedImageState['path']; style: string | null }
}
