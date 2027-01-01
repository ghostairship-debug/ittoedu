import { z } from 'zod'
import { ownRecordSchema } from '../../ownRecordSchema'
import { observedTextSchema } from '../observedTextSchema'
import { liveTargetSchema } from '../liveTarget'
import { svgPaintSchema } from './svgPaint'
import { videoTimelineSchema } from '../videoTimeline'

/** DOM edit records travel between the preview and its host, independent of the document container. */
const id = z.string().min(1)
const finite = z.number().finite()
const inset = z.string().min(1).optional()
export const dragBasisSchema = z.object({
  width: finite.positive().optional(), height: finite.positive().optional(),
  insets: z.object({ left: inset, right: inset, top: inset, bottom: inset }).strict().optional(),
}).strict()
const authorBindingStepSchema = z.object({ tag: z.string().min(1), index: z.number().int().nonnegative(),
  attributes: ownRecordSchema(z.string(), z.string()).optional() }).strict()
const workbookCellReference = z.strictObject({ assetId: id, sheet: id, cell: id,
  text: z.strictObject({ prefix: z.string(), suffix: z.string(), lastValue: z.string() }).optional() })
export const htmlPreviewTargetKindSchema = z.enum(['text', 'image'])
export const componentAuthorRecordSchema = z.object({ kind: htmlPreviewTargetKindSchema,
  workbookField: workbookCellReference.optional(),
  workbookReading: z.object({ sheet: id, cell: id }).strict().optional(),
  scope: ownRecordSchema(z.string(), z.string()).optional(),
  binding: z.object({ kind: z.literal('dom'), path: z.array(authorBindingStepSchema), textIndex: z.number().int().nonnegative().optional(),
    jsxLiteral: z.literal(true).optional(),
    imageSource: z.object({ version: z.string().optional(), unresolved: z.literal(true).optional() }).strict().optional(),
    textSlot: z.object({ separator: z.string(), suffix: z.string(), allStates: z.boolean().optional() }).strict().optional(),
    textOrigin: z.string().min(1).optional(),
    textVersion: z.string().min(1).optional(),
    textRevision: z.object({ baseline: z.string(), text: z.string().optional() }).strict().optional(),
    baseline: z.string(), context: z.array(z.object({ path: z.array(authorBindingStepSchema), value: z.string() }).strict()).optional() }).strict(),
  overrides: z.object({ text: z.string().optional(), src: z.string().optional(), style: ownRecordSchema(z.string(), z.string()).optional(),
    inlineImage: z.object({ src: z.string().min(1), alt: z.string(), side: z.enum(['left', 'right', 'both']),
      width: z.number().finite().positive(), free: z.object({ x: finite, y: finite }).strict().optional() }).strict().optional(),
    geometry: z.object({ translateX: z.number().finite().optional(), translateY: z.number().finite().optional(),
      control: z.literal(true).optional(), textBlock: z.literal(true).optional(), fractionX: finite.optional(), fractionY: finite.optional(),
      scaleX: z.number().finite().positive().optional(), scaleY: z.number().finite().positive().optional(),
      width: z.number().finite().positive().optional(), height: z.number().finite().positive().optional(),
      rotation: z.number().finite().optional() }).strict().optional() }).strict(),
}).strict()
export const componentAuthorRecordsSchema = ownRecordSchema(z.string().min(1), componentAuthorRecordSchema)

export const componentFrameSchema = z.object({
  width: finite.positive(), height: finite.positive(),
  transform: z.tuple([finite, finite, finite, finite, finite, finite]),
}).strict()
export const componentAuthorGeometryObservationSchema = z.object({ frame: componentFrameSchema,
  basis: dragBasisSchema.optional(),
  computedTranslate: z.string().optional(),
  imageStep: z.object({ path: z.array(authorBindingStepSchema), value: z.string() }).strict().optional(),
  resizeMode: z.literal('scale').optional(),
  svgPath: z.object({ d: z.string(), x: finite, y: finite, href: z.string().optional(), styled: z.boolean().optional() }).strict().optional(),
  control: dragBasisSchema.optional(),
  textBlock: dragBasisSchema.extend({ authorKey: id, binding: componentAuthorRecordSchema.shape.binding, scope: componentAuthorRecordSchema.shape.scope,
    runIndex: finite.int().nonnegative().optional() }).optional(),
  parentToInstance: componentFrameSchema.shape.transform,
  author: componentAuthorRecordSchema.shape.overrides.shape.geometry.unwrap(),
  boxInsets: z.object({ width: finite.nonnegative(), height: finite.nonnegative() }).strict(),
  linear: z.object({ originX: finite, originY: finite, scaleX: finite, scaleY: finite, rotation: finite,
    fractionX: finite.optional(), fractionY: finite.optional() }).strict().optional(),
  sourceOffset: z.object({ current: z.object({ x: finite, y: finite }).strict(),
    widthDelta: z.object({ x: finite, y: finite }).strict(), heightDelta: z.object({ x: finite, y: finite }).strict() }).strict().optional(),
}).strict()

export type ComponentAuthorRecord = z.infer<typeof componentAuthorRecordSchema>
export type ComponentAuthorScope = NonNullable<ComponentAuthorRecord['scope']>
export type ComponentAuthorBinding = ComponentAuthorRecord['binding']
export type ComponentAuthorGeometry = NonNullable<ComponentAuthorRecord['overrides']['geometry']>
export type HtmlFrame = z.infer<typeof componentFrameSchema>
export type ComponentAuthorGeometryObservation = z.infer<typeof componentAuthorGeometryObservationSchema>
export type DragBasis = z.infer<typeof dragBasisSchema> & Pick<ComponentAuthorGeometryObservation, 'linear' | 'computedTranslate'>

/** Only the author address travels to HTML source resolvers. */
export interface HtmlAuthorField {
  kind: ComponentAuthorRecord['kind']
  binding?: ComponentAuthorBinding
  scope?: ComponentAuthorScope
}
export interface HtmlAuthorHit extends HtmlAuthorField {
  authorKey?: string
  bindingStatus?: HtmlPreviewTargetReport['bindingStatus']
  geometry?: ComponentAuthorGeometryObservation
}

export interface ComponentAuthorSpotInput {
  layerPath?: ComponentAuthorBinding['path']
  /** Current computed CSS for the local text tools; never persisted as author data. */
  textStyle?: Partial<Record<'font-family' | 'font-size' | 'color' | 'fill' | 'font-weight' | 'font-style'
    | 'font-stretch' | 'font-variant' | 'font-kerning' | 'font-feature-settings' | 'font-variation-settings'
    | 'text-decoration-line' | 'text-decoration-color' | 'text-decoration-style' | 'text-decoration-thickness' | 'text-underline-offset'
    | 'text-shadow' | 'text-indent' | 'direction' | 'unicode-bidi' | 'writing-mode' | 'text-orientation' | 'tab-size' | 'word-break' | 'overflow-wrap' | 'hyphens'
    | 'background-color' | 'text-align' | 'line-height' | 'letter-spacing' | 'word-spacing' | 'text-transform' | 'white-space' | 'width' | 'transform' | 'transform-origin', string>>
}

/** Ephemeral author input facts; geometry and edits remain owned by the host. */
export type ComponentAuthorPointerPhase = 'start' | 'update' | 'end' | 'cancel'
export interface ComponentAuthorPointerInput {
  x: number
  y: number
  authorKey?: string
  caretOffset?: number
  phase?: ComponentAuthorPointerPhase
  pointerId?: number
  button?: number
  shiftKey?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}

/** Optional host hook for a text node already managed by the surrounding page. */
export interface PageTextOverrides {
  originalText(node: Text): string
  setLocalText(node: Text, text: string | null): void
}

/** Bounded number of targets one page report may carry. */
export const HTML_PREVIEW_TARGET_MAX = 64

const text = z.string()
const extent = finite.nonnegative()
const revision = z.number().int().nonnegative()
const rect = z.object({ x: finite, y: finite, width: extent, height: extent }).strict()

export const visualAddressSchema = liveTargetSchema.pick({ selector: true, guard: true, translate: true, display: true })
  .partial({ translate: true, display: true })
export const visualStyleEditSchema = z.object({
  target: visualAddressSchema, patch: z.record(z.string().min(1), z.string().nullable()),
}).strict()
export type VisualStyleEdit = z.infer<typeof visualStyleEditSchema>
/** Viewport vectors are reduced to the local coordinates of each selected
 * frame. Keep image bytes and document content out of the group report. */
const visualFrameSchema = z.object({
  target: visualAddressSchema,
  inverse: z.tuple([finite, finite, finite, finite]),
  reference: z.tuple([finite.positive(), finite.positive()]).optional(),
  offset: z.tuple([finite, finite]),
  scale: z.tuple([finite, finite]),
  rotation: finite,
}).strict()
export type VisualFrame = z.infer<typeof visualFrameSchema>
export const htmlSelectedObjectSchema = z.object({
  handle: id, rect, label: z.string().max(160), selector: z.string().max(240),
  kind: z.enum(['text','image','svg','other']).optional(),
  style: z.record(z.string(), z.string()).optional(),
  frame: visualFrameSchema.optional(), target: visualAddressSchema.optional(),
  runs: z.array(z.string()).optional(), svgPaint: svgPaintSchema.optional(),
  parent: id.optional(),
}).strict()
export type HtmlSelectedObject = z.infer<typeof htmlSelectedObjectSchema>

/** Read-only point probes. No HTML or user-input values cross this boundary. */
export const htmlElementProbeSchema = z.object({
  path: z.array(z.object({
    name: z.string().min(1).max(100), index: z.number().int().nonnegative(), peers: z.number().int().positive(),
    id: z.string().max(160), classes: z.string().max(300),
  }).strict()).min(1).max(128),
  rect,
  directText: z.string().max(160),
  /** Read with a single region probe. The rendered output is not necessarily a clock. */
  output: z.object({ text: z.string().max(160), rect }).strict().optional(),
  mediaTime: z.number().finite().nonnegative().optional(),

  /** One explicit element pick can also identify its sole direct text node. */
  textTarget: z.lazy(() => htmlPreviewTargetReportSchema).optional(),
  dynamic: z.boolean(),
  styles: z.array(z.tuple([z.string().max(50), z.string().max(160)])).max(32),
  /** A single explicit pick can see different paint and pointer owners. */
  receiver: z.boolean().optional(),
  /** A first click with no direct authoring target selects this rendered location. */
  renderedLocation: z.object({ label: z.string().max(160) }).strict().optional(),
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
    parentToViewport: componentFrameSchema.shape.transform,
    basis: dragBasisSchema.optional(),
  }).strict().optional(),
}).strict()
export type HtmlElementProbe = z.infer<typeof htmlElementProbeSchema>
export type HtmlAnimationCommand = {
  type: 'html-preview.animation'; loadId: string; key: string; action: 'pause' | 'step' | 'resume'
}
export type HtmlPointProbeRequest = {
  type: 'html-preview.inspect-points'; loadId: string; requestId: string
  points: Array<{ x: number; y: number }>; includeAncestors: boolean; includeLayers?: boolean
  /** Only the initial request starts a photo. Later checks must never rearm an obsolete one. */
  regionPhoto?: string
  startPhoto?: boolean
}

/** A generated call site observed inside the preview. Only Main can map it to an actual project file. */
const generatedPoint = z.object({
  url: id, line: z.number().int().positive(), column: z.number().int().positive(),
}).strict()
export const jsxCallSite = generatedPoint.extend({
  child: z.number().int().nonnegative(), count: z.number().int().positive(),
  reactKey: z.string().optional(),
  owner: generatedPoint.optional(),
  directReturn: z.literal(true).optional(),
  domWrite: z.literal(true).optional(),
  vueKey: z.union([z.string(), z.number()]).optional(),
}).strict()

export type HtmlJsxCallSite = z.infer<typeof jsxCallSite>
export interface HtmlJsxText {
  name: string
  path: string
  line: number
  source: string
  from: number
  to: number
  expression: boolean
  /** The selected invocation owns this value, without changing a shared default. */
  directCall?: boolean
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
const targetReport = z.object({
  handle: id,
  kind: htmlPreviewTargetKindSchema,
  /** Source context the page observed, used to disambiguate identical text. */
  domPath: z.array(z.object({ name: z.string(), index: z.number().int().nonnegative(), originalClass: z.string().optional() }).strict()),
  sectionOrder: z.number().int().nonnegative().nullable(),
  /** Raw (entity-encoded) source text or attribute value the page displayed. */
  rawText: text,
  displayText: z.string().optional(),
  /** The paragraph is selected as one object. rect stays local to the editable run. */
  groupRect: rect.optional(),
  readingState: z.enum(['hidden', 'selected', 'current']).optional(),
  layerPath: componentAuthorRecordSchema.shape.binding.shape.path.optional(),
  attributeName: z.string().nullable(),
  artwork: z.enum(['图片', '背景图片', 'CSS 图形']).optional(),
  rect,
  /** The rendered paragraph floats this image, including via a stylesheet. */
  paragraphFloat: z.literal(true).optional(),
  /** True when the page created this node at runtime rather than parsing it. */
  scriptCreated: z.boolean(),
  live: liveTargetSchema.optional(),
  liveBox: liveTargetSchema.optional(),
  observedText: observedTextSchema.optional(),
  jsxCall: jsxCallSite.optional(),
  authoring: z.object({ authorKey: id, record: componentAuthorRecordSchema }).strict().optional(),
  bindingStatus: z.enum(['bound', 'unmounted', 'unresolved', 'source-required']).optional(),
  geometry: componentAuthorGeometryObservationSchema.optional(),
  textStyle: z.record(z.string(), z.string()).optional(),
  imageStyle: z.record(z.string(), z.string()).optional(),
  pictureSource: z.string().optional(),
  originalPictureSource: z.string().optional(),
  hotspots: z.array(z.object({ id, label: text, x: finite, y: finite, width: extent, height: extent,
    frame: visualFrameSchema }).strict()).optional(),
  video: z.object({
    currentSrc: text.optional(), posterSrc: text.optional(), timeline: videoTimelineSchema.optional(),
    controls: z.boolean(), autoplay: z.boolean(), muted: z.boolean(), loop: z.boolean(), playsinline: z.boolean(),
    preload: z.enum(['auto', 'metadata', 'none']), poster: z.boolean(),
    duration: finite.nonnegative().optional(), width: extent.optional(), height: extent.optional(),
  }).strict().optional(),
  interactionFrame: z.boolean().optional(),
  visualFrame: visualFrameSchema.optional(),
  svgPaint: svgPaintSchema.optional(),
  selection: z.object({ anchor: z.number().int().nonnegative(), focus: z.number().int().nonnegative(), word: z.boolean().optional() }).strict().optional(),
}).strict()

// A selected paragraph has one input and one source address per actual text
// node. Never treat the combined string as a replacement for the hit node.
export const htmlPreviewTargetReportSchema = targetReport.extend({
  paragraph: z.object({
    rect, text, style: z.record(z.string(), z.string()),
    runs: z.array(targetReport.pick({
      handle: true, kind: true, domPath: true, sectionOrder: true, rawText: true, attributeName: true,
      rect: true, scriptCreated: true, live: true, authoring: true, bindingStatus: true, textStyle: true,
    }).extend({
      start: z.int().nonnegative(), end: z.int().nonnegative(), sourceTextIndex: z.int().nonnegative().optional(),
    })).min(2),
  }).strict().optional(),
})
export type HtmlPreviewTargetReport = z.infer<typeof htmlPreviewTargetReportSchema>
export type HtmlParagraph = NonNullable<HtmlPreviewTargetReport['paragraph']>
export const inputText = (report: HtmlPreviewTargetReport) => report.paragraph?.text ?? report.rawText
export type HtmlWriterPatch = NonNullable<ReturnType<typeof import('../observedText').observedTextPatch>>
export type HtmlWriterRequest = { handle: string } | { patch: HtmlWriterPatch }
export type HtmlEntryStylePatch = { expected: string; css: string; live?: boolean }
export type HtmlPreviewStylePatch = HtmlEntryStylePatch
  | { domPath: HtmlPreviewTargetReport['domPath']; framePaths?: HtmlPreviewTargetReport['domPath'][]
    attributes: Record<string, string>; style: string | null }

export type PlacedImageState = {
  path: Array<{ name: string; index: number }>
  attributes: Record<string, string>
}

export type PlacedImagePatch = {
  before?: PlacedImageState
  after?: PlacedImageState
  paragraph?: { path: PlacedImageState['path']; style: string | null }
}
