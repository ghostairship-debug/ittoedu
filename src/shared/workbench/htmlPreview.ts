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
import { videoTimelineSchema } from '../html/videoTimeline'
import { pictureLayersSchema, type PictureLayers } from '../html/pictureLayers'
import { canvasBoxSchema } from '../html/v2/canvasBox'
import { htmlSourceEditCommandSchema, type HtmlSourceEditOutcome } from '../html/sourceEditCommands'
import { HTML_PREVIEW_TARGET_MAX, htmlElementProbeSchema, htmlPreviewTargetKindSchema, htmlPreviewTargetReportSchema, htmlSelectedObjectSchema, visualStyleEditSchema,
  componentAuthorRecordSchema, componentAuthorRecordsSchema, jsxCallSite, type ComponentAuthorRecord, type HtmlJsxText, type HtmlPreviewStylePatch,
} from '../html/preview/contracts'
export { HTML_PREVIEW_TARGET_MAX, htmlElementProbeSchema, htmlPreviewTargetKindSchema, htmlPreviewTargetReportSchema,
  type HtmlAnimationCommand, type HtmlElementProbe, type HtmlEntryStylePatch, type HtmlJsxText, type HtmlPointProbeRequest,
  type HtmlPreviewStylePatch, type PlacedImagePatch, type PlacedImageState,
} from '../html/preview/contracts'
import type { DocumentBinding } from './document'
import { scheduleKeySchema } from './embeddedWorkbook'
import type { HtmlTablePlan } from '../../core/v2/tableDrivenUpdate'

const id = z.string().min(1)
const revision = z.number().int().nonnegative()
const bindingVersion = z.number().int().nonnegative()
const coordinate = z.number().finite()
const extent = z.number().finite().nonnegative()

/** Preview-only identity. The first save replaces 0 with the host's file binding version. */
export function htmlPreviewBindingVersion(binding: DocumentBinding): number {
  return binding.kind === 'file' ? binding.bindingVersion : 0
}

const text = z.string()
const targetHandle = id
const span = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
}).strict()

const rect = z.object({ x: coordinate, y: coordinate, width: extent, height: extent }).strict()

/** UTF-16 offsets within one resolved DOM text node. */
const textStyleRange = z.object({ from: z.number().int().nonnegative(), to: z.number().int().positive() }).strict()
export type HtmlTextStyleRange = z.infer<typeof textStyleRange>

export const htmlPreviewRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('html-preview.table-plan'), documentId: id, epoch: id, baseRevision: revision,
    bindingVersion: bindingVersion.optional(),
    workbook: z.custom<Uint8Array>(value => value instanceof Uint8Array), source: scheduleKeySchema.optional(), original: text.optional(),
    targets: z.array(z.strictObject({ field: id, valueColumn: id, baseline: z.union([text, z.number()]).optional(),
      freeform: z.boolean().optional() })) }),
  z.object({ type: z.literal('html-preview.jsx-text'), leaseId: id, loadId: id,
    call: jsxCallSite, tag: id, value: text }).strict(),
  z.object({
    type: z.literal('html-preview.development'), leaseId: id, tabId: id,
    action: z.enum(['start', 'current', 'styles', 'stop', 'status']),
    entryRevision: revision.optional(),
  }).strict(),
  z.object({ type: z.literal('html-preview.edit-source'), operationId: id, documentId: id, epoch: id, baseRevision: revision, bindingVersion, leaseId: id, loadId: id,
    command: z.union([htmlSourceEditCommandSchema, z.object({ type: z.literal('visual'), edits: z.array(visualStyleEditSchema).min(1) }).strict()]) }).strict(),
  z.object({ type: z.literal('html-preview.touch'), documentId: id, epoch: id, revision, bindingVersion }).strict(),
  z.object({ type: z.literal('html-preview.touch-capture'), documentId: id }).strict(),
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
    media: z.boolean().optional(),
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
      z.object({ kind: z.literal('text'), value: text, paragraph: z.literal(true).optional() }).strict(),
      z.object({ kind: z.literal('style'), patch: z.record(z.string().min(1), z.string().nullable()),
        range: textStyleRange.optional() }).strict(),
      z.object({ kind: z.literal('geometry'), geometry: componentAuthorRecordSchema.shape.overrides.shape.geometry.unwrap() }).strict(),
      componentAuthorRecordSchema.shape.overrides.shape.inlineImage.unwrap().extend({ kind: z.literal('inline-image') }),
      z.object({ kind: z.literal('picture-layers'), layers: pictureLayersSchema }).strict(),
      z.object({
        kind: z.literal('video'), name: z.string().optional(), mimeType: z.string().optional(), bytes: z.instanceof(Uint8Array).optional(),
        restore: z.boolean().optional(),
        timeline: videoTimelineSchema.nullable().optional(),
        poster: z.object({ name: id, mimeType: id, bytes: z.instanceof(Uint8Array) }).strict().nullable().optional(),
        controls: z.boolean().optional(), autoplay: z.boolean().optional(), muted: z.boolean().optional(),
        loop: z.boolean().optional(), playsinline: z.boolean().optional(), preload: z.enum(['auto', 'metadata', 'none']).optional(),
      }).strict(),
      z.object({
        kind: z.literal('image'),
        name: z.string(), mimeType: z.string(), bytes: z.instanceof(Uint8Array),
        all: z.boolean().optional(), restore: z.boolean().optional(),
        layers: pictureLayersSchema.optional(),
      }).strict().refine(v => v.restore || (v.name && v.mimeType && v.bytes.byteLength > 0), '请选择一张图片'),
    ]),
  }).strict(),
])

export type HtmlPreviewRequest = z.infer<typeof htmlPreviewRequestSchema>
export type HtmlVideoChange = Extract<Extract<HtmlPreviewRequest, { type: 'html-preview.edit' }>['change'], { kind: 'video' }>
export interface PreviewPointerTrace {
  down: { on: string; at: [number, number] }
  moves: number
  up?: { on: string; at: [number, number] }
  clickOnOtherTarget?: string
  cancelled?: true
}

export type TouchPreviewRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.touch' }>
export type TouchCaptureRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.touch-capture' }>
export type TouchCapture = {
  dataUrl: string; capturedAt: number; revision: number; width: number; height: number
  contact?: PreviewPointerTrace
}
export type HtmlTableRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.table-plan' }>

/** Source locator Main derived for one resolved target. */
export interface HtmlPreviewSourceLocator {
  documentId: string
  epoch: string
  revision: number
  bindingVersion: number
  targetKind: z.infer<typeof htmlPreviewTargetKindSchema>
  elementSpan: { start: number; end: number }
  valueSpan: { start: number; end: number } | null
  hasTextSiblings?: boolean
  attributeName: string | null
  expectedRaw: string
  /** Whether a program-rendered text run has a writer, independent of its box. */
  liveText?: 'source' | 'display' | 'none' | 'program'
  liveRange?: boolean
  liveImage?: boolean
  /** This replacement changes only the document's existing visual layer. */
  styleImage?: boolean
  imageCopies?: number
  originalImage?: boolean
  videoEditable?: boolean
  originalVideo?: boolean
  videoSource?: string
  videoPoster?: string
  pictureSource?: string
  originalPictureSource?: string
  pictureLayers?: PictureLayers
  authoring?: { authorKey: string; record: ComponentAuthorRecord }
}

export type HtmlPreviewResolvedTarget =
  | { handle: string; status: 'editable'; locator: HtmlPreviewSourceLocator }
  | { handle: string; status: 'not-editable'; reason: 'script-created' | 'not-unique' | 'source-changed' | 'unsupported-target' }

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
  linkedSourceVersion?: string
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
  | { status: 'applied'; revision: number; savedRevision: number | null; dirty: true; patch: { handle: string; kind: 'text' | 'image'; value: string; rewroteResponsive?: boolean; authoringRecords?: z.infer<typeof componentAuthorRecordsSchema>; authoringAnchor?: string
      lineBreaks?: { forward: HtmlPreviewStylePatch; reverse: HtmlPreviewStylePatch }
      video?: Record<string, string | null>
      videoBefore?: Record<string, string | null>
      runs?: { handle: string; expected: string; value: string; live?: import('../html/liveTarget').LiveTarget }[]
      liveStyle?: import('../html/liveStyleScope').FrameStyleChange
      recompute?: boolean
      format?: import('../html/generatedTextFormat').GeneratedFormat
      live?: { selector: string; index?: number; frame?: string; restore?: boolean; guard?: import('../html/liveTarget').LiveTarget['guard'] } } }
  | { status: 'unchanged'; revision: number }
  | { status: 'rejected'; reason: 'stale-epoch' | 'stale-revision' | 'stale-binding' | 'lease-released' | 'source-changed' | 'not-editable' | 'conflict'; detail?: string }

export type HtmlPreviewResponse<T extends HtmlPreviewRequest> =
  T extends { type: 'html-preview.open' } ? HtmlPreviewLease
  : T extends TouchPreviewRequest ? void
  : T extends TouchCaptureRequest ? TouchCapture
  : T extends HtmlTableRequest ? HtmlTablePlan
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
export const filmStageSchema = z.object({
  duration: z.number().positive(), fps: z.number().positive(), width: z.int().positive().max(16384),
  height: z.int().positive().max(16384), fixedSize: z.boolean().optional(), renderMode: z.string(), parallelAudio: z.boolean().optional(), assetsReady: z.boolean(),
})
export type FilmStage = z.infer<typeof filmStageSchema>
export type FilmState = FilmStage & { position: number; playing: boolean }
export type FilmCommand = { action: 'play' | 'pause' } | { action: 'seek'; seconds: number } | { action: 'step'; deltaFrames: number }
export const htmlPreviewPageMessageSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('film'), protocol: z.literal(1), leaseId: id, loadId: id, seq: revision,
    state: filmStageSchema.extend({ position: z.number().nonnegative(), playing: z.boolean() }).strict() }).strict(),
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
  z.object({ event: z.literal('inspection-moved'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: z.number().int().nonnegative(), rect }).strict(),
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
    revision: z.number().int().nonnegative().optional(),
    protocol: z.literal(1),
    leaseId: id,
    loadId: id,
    seq: z.number().int().nonnegative(),
    targets: z.array(htmlPreviewTargetReportSchema).max(HTML_PREVIEW_TARGET_MAX),
    intent: z.enum(['select', 'edit', 'observe']).optional(),
    objects: z.array(htmlSelectedObjectSchema).optional(),
    probes: z.array(htmlElementProbeSchema).max(HTML_PREVIEW_TARGET_MAX).optional(),
  }).strict(),
  z.object({
    event: z.literal('gesture'), protocol: z.literal(1), leaseId: id, loadId: id,
    seq: z.number().int().nonnegative(), handle: id,
    phase: z.enum(['start', 'update', 'end', 'cancel']),
    pointerId: z.number().int().nonnegative(), x: coordinate, y: coordinate,
    canvasRow: canvasBoxSchema.optional(),
    shift: z.boolean(), alt: z.boolean(),
  }).strict(),
  z.object({
    event: z.literal('edit-targets'),
    revision: z.number().int().nonnegative().optional(),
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
  planTable(request: HtmlTableRequest): Promise<HtmlTablePlan>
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
