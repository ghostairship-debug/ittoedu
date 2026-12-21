import type { AffineTransform, ComponentFrame } from './frame'
import type { ComponentInstance, ComponentTarget, JsonValue, OfficeCellReference } from './project'
import type { TeacherControllerPort } from './teacherController'
import type { ComponentMotionPort } from './motion'
import type { InteractionAction, InteractionTrigger } from '../../interactionTypes'

export type ComponentMediaChannel = 'music' | 'narration' | 'sfx' | 'ui' | 'video'
export interface ComponentMediaState { paused: boolean; currentTime: number; loop: boolean }
export type ComponentMediaCommand =
  | { type: 'play' } | { type: 'pause' } | { type: 'seek'; seconds: number }
  | { type: 'loop'; value: boolean } | { type: 'mix'; volume: number; muted: boolean }
export interface ComponentMediaRegistrationOptions {
  kind: 'audio' | 'video'
  channel: ComponentMediaChannel
  volume: number
  muted: boolean
  initial: ComponentMediaState
}
export interface ComponentMediaRegistration {
  update(options: Partial<Pick<ComponentMediaRegistrationOptions, 'channel' | 'volume' | 'muted'>>): void
  report(state: ComponentMediaState, event?: 'play' | 'pause' | 'ended'): void
  dispose(): void
}
/** The callback executes in its caller's realm; transport carries commands and acknowledgements only. */
export interface ComponentMediaPort {
  register(options: ComponentMediaRegistrationOptions, command: (command: ComponentMediaCommand) => boolean | Promise<boolean>): ComponentMediaRegistration
  interruptBackground(mode: 'none' | 'duck' | 'pause' | 'stop'): { release(): void }
}
export interface ComponentInteractionPort {
  currentSurfaceId(): string | null
  currentStateId(): string | null
  courseState: { get(key: string): unknown; set(key: string, value: unknown): void }
  subscribeTrigger(trigger: InteractionTrigger, listener: (payload?: unknown) => boolean | void | PromiseLike<boolean | void>): () => void
  executeAction(action: InteractionAction, context: { signal: AbortSignal; ruleId: string; stepId: string; restartFromBeginning: boolean; onNavigationCommit?: () => void }): boolean | void | PromiseLike<boolean | void>
  report(message: string): void
}
export interface ComponentPresentationPort {
  feedback(text?: string): { setText(text: string): Promise<boolean>; dispose(): void }
  visibility(visible?: boolean): { setVisible(visible: boolean): Promise<boolean>; dispose(): void }
}

/** One synchronous host observation. Frames map target border-box CSS pixels into the caller's viewport. */
export interface ComponentGeometrySnapshot {
  /** Host performance.timeOrigin + performance.now(), in milliseconds; all entries share this sample. */
  sampleTime: number
  targets: {
    reference: ComponentTarget
    /** Null means no connected, measurable visual projection. Offscreen alone does not make it null. */
    viewportFrame: ComponentFrame | null
    flow?: {
      containerId: string
      /** Frame in the real Flow scroll owner's unscaled content CSS pixels. */
      contentFrame: ComponentFrame
      /** Maps those content pixels into the same caller viewport as viewportFrame. */
      contentToViewport: AffineTransform
      /** Visible scroll window in content pixels, including the current scrollLeft/scrollTop. */
      viewport: { x: number; y: number; width: number; height: number }
      scrollSize: { width: number; height: number }
    }
  }[]
}

export type ComponentProgressSnapshot =
  | { status: 'empty'; revision: string | null }
  | { status: 'ready'; revision: string; schemaVersion: number; value: JsonValue }
  | { status: 'incompatible'; revision: string; schemaVersion: number }
/** Optional host persistence. Restore before writing; clear explicitly restarts this namespace. */
export interface ComponentProgressPort {
  read(namespace: string, schemaVersion: number): Promise<ComponentProgressSnapshot>
  write(namespace: string, schemaVersion: number, value: JsonValue, expectedRevision: string | null): Promise<{ revision: string }>
  clear(namespace: string, schemaVersion: number, expectedRevision: string | null): Promise<{ revision: string }>
}

/** Every mounted implementation receives a fresh scope; state never writes author data. */
export interface ComponentRuntimeScope {
  readonly runScopeId: string
  readonly instanceId: string
  readonly generation: number
  readonly signal: AbortSignal
  /** Whether this mount survives; temporary offscreen pause does not revoke it. */
  isActive(): boolean
  cleanup(dispose: () => void): void
  /** Available only in an actual player; author previews/capture never mutate learner progress. */
  progress?: ComponentProgressPort
  target(reference: ComponentTarget): ComponentRuntimeTarget | null
  /** Batch fresh layout facts; no author transaction, retained layout cache, or independent animation clock. */
  measure?(references: readonly ComponentTarget[]): Promise<ComponentGeometrySnapshot | null>
  events: {
    emit(name: string, value: JsonValue): void
    /** __runtime.activity replays the current {active, visible, playing} for this instance. */
    subscribe(name: string, listener: (value: JsonValue) => void): () => void
  }
  state: {
    get(name: string): JsonValue | undefined
    set(name: string, value: JsonValue): void
    subscribe(name: string, listener: (value: JsonValue | undefined) => void): () => void
  }
}

export interface ComponentRuntimeTarget {
  readonly instanceId: string
  /** Headless targets and behavior instances need no DOM root. */
  readonly element?: HTMLElement
  /** A semantic range can span several formatted runs. */
  readonly elements?: readonly HTMLElement[]
  readonly motion?: ComponentMotionPort
  readonly presentation?: ComponentPresentationPort
  read(): JsonValue
  emit(name: string, value: JsonValue): void
}

/** Identity is local to one component/HTML document; scopes contain real state or data-item keys. */
export type ComponentAuthorScope = Record<string, string>
export interface ComponentAuthorBindingStep { tag: string; index: number; attributes?: Record<string, string> }
export interface ComponentAuthorBinding {
  kind: 'dom'
  path: ComponentAuthorBindingStep[]
  textIndex?: number
  baseline: string
  /** Origin attached to the actual rendered text, not its parent. */
  textOrigin?: string
  /** Only a revision verified against the current authored source can be projected. */
  textVersion?: string
  textRevision?: { baseline: string; text?: string }
  /** A portable program can still name the same file after its contents changed.
   * Keep the edit even when a captured revision cannot prove its origin. */
  imageSource?: { version?: string; unresolved?: true }
  /** Vite resolved the sole label of a keyed React field to static JSX. */
  jsxLiteral?: true
  /** Only the fixed prefix belongs to the author. The program still supplies the number and unit. */
  textSlot?: { separator: string; suffix: string; allStates?: boolean }
  context?: { path: ComponentAuthorBindingStep[]; value: string }[]
}
/** Author increments compose with the program's own transform; width/height resize its content box. */
export interface ComponentAuthorGeometry {
  /** Only new gestures on a unique control label move its owning control.
   * Fractional deltas follow the containing block of a percentage anchor. */
  control?: true
  /** Shared frame of a text block made up of individually editable inline runs. */
  textBlock?: true
  fractionX?: number; fractionY?: number
  translateX?: number; translateY?: number; scaleX?: number; scaleY?: number
  width?: number; height?: number; rotation?: number
}
export interface ComponentAuthorRecord {
  /** Explicitly selected text in this record, updated with the embedded workbook. */
  workbookField?: OfficeCellReference
  /** Published program address, observed by varying one reading. Never a write target. */
  workbookReading?: { sheet: string; cell: string }
  kind: 'text' | 'image'
  scope?: ComponentAuthorScope
  binding: ComponentAuthorBinding
  overrides: {
    text?: string; src?: string; style?: Record<string, string>; geometry?: ComponentAuthorGeometry
    /** Free coordinates are in the bound paragraph's padding box. Keep its
     * reading order and wrap side for layouts too narrow for the free position. */
    inlineImage?: { src: string; alt: string; side: 'left' | 'right' | 'both'; width: number; free?: { x: number; y: number } }
  }
}
/** Observed border box in its actual DOM parent; the parent map excludes the object itself. */
export interface ComponentAuthorGeometryObservation {
  /** A named step explicitly marked current by the program. Only saved when the author opts in. */
  imageStep?: { path: ComponentAuthorBindingStep[]; value: string }
  /** SVG lettering scales as artwork, without an HTML content box to reflow. */
  resizeMode?: 'scale'
  /** Path coordinates relative to the measured frame, before its transform. */
  svgPath?: { d: string; x: number; y: number; href?: string; styled?: boolean }
  control?: { width?: number; height?: number }
  /** Geometry binds once per block. The selected run keeps its own content address. */
  textBlock?: { authorKey: string; binding: ComponentAuthorBinding; scope?: ComponentAuthorScope; runIndex?: number; width?: number; height?: number }
  frame: ComponentFrame
  parentToInstance: AffineTransform
  author: ComponentAuthorGeometry
  /** Insets to subtract when a border-box gesture writes CSS content-box width/height. */
  boxInsets: { width: number; height: number }
  /** Original CSS transform-origin offset and its response to one CSS px of box resizing. */
  sourceOffset?: { current: { x: number; y: number }; widthDelta: { x: number; y: number }; heightDelta: { x: number; y: number } }
}

/** Ephemeral observations carry the persistent record needed to commit a first local edit. */
export interface ComponentAuthorSpotInput {
  kind: 'text' | 'image'
  /** Painted text or image alt for discovery. The author address and initialValue retain their source semantics. */
  displayText?: string
  /** Transient context only. Never part of a persistent selector or the author's default state. */
  readingState?: 'hidden' | 'selected' | 'current'
  /** Current DOM order after a reflow or list reorder, independent of the saved binding. */
  layerPath?: ComponentAuthorBindingStep[]
  /** Current computed CSS for the local text tools; never persisted as author data. */
  textStyle?: Partial<Record<'font-family' | 'font-size' | 'color' | 'fill' | 'font-weight' | 'font-style'
    | 'font-stretch' | 'font-variant' | 'font-kerning' | 'font-feature-settings' | 'font-variation-settings'
    | 'text-decoration-line' | 'text-decoration-color' | 'text-decoration-style' | 'text-decoration-thickness' | 'text-underline-offset'
    | 'text-shadow' | 'text-indent' | 'direction' | 'unicode-bidi' | 'writing-mode' | 'text-orientation' | 'tab-size' | 'word-break' | 'overflow-wrap' | 'hyphens'
    | 'background-color' | 'text-align' | 'line-height' | 'letter-spacing' | 'word-spacing' | 'text-transform' | 'white-space' | 'width' | 'transform' | 'transform-origin', string>>
  authorKey?: string
  scope?: ComponentAuthorScope
  binding?: ComponentAuthorBinding
  bindingStatus?: 'bound' | 'unmounted' | 'unresolved' | 'source-required'
  geometry?: ComponentAuthorGeometryObservation
  fieldScope?: 'data' | 'authoring'
  dataPath?: string[]
  sourceRegion?: { kind: 'implementation' | 'data'; path?: string[]; start: number; end: number;
    encoding?: 'html-text' | 'html-attribute' }
  initialValue: JsonValue
  localBounds: ComponentFrame
}
export interface ComponentAuthorSpot extends ComponentAuthorSpotInput {
  id: string
  instanceId: string
  mountGeneration: number
}
/** Ephemeral, source-specific author navigation. Paths count childNodes from body. */
export interface ComponentAuthorRouteStep { path: number[]; label: string; labelPath?: number[] }
export interface ComponentAuthorRoute {
  reset: ComponentAuthorRouteStep
  steps: ComponentAuthorRouteStep[]
  expected: { path: number[]; text: string }
}
export interface ComponentAuthorLocation {
  /** An existing shot in this program, for an explicit trial from the directory. */
  cameraId?: string
  elementId?: string
  authorKey?: string
  tag?: string
  /** Zero-based among elements of this tag. */
  index?: number
  text?: string
  route?: ComponentAuthorRoute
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
export interface ComponentCanvasRow {
  path: string; group: string; id: string; moduleText: string
  /** Rectangle-local coordinates to component space at the time of the hit. */
  box?: { x: number; y: number; w: number; h: number; matrix: AffineTransform }
}
export interface ComponentAuthorPointerEventDetail extends Omit<ComponentAuthorPointerInput, 'x' | 'y'> {
  instanceId: string
  mountGeneration?: number
  localPoint: { x: number; y: number }
}
/** A frozen semantic author address, without display geometry or a live mount identity. */
export type ComponentAuthorField = Pick<ComponentAuthorSpotInput, 'kind' | 'authorKey' | 'scope' | 'binding' | 'bindingStatus'
  | 'fieldScope' | 'dataPath' | 'sourceRegion' | 'initialValue'>
/** A live registration may preview one gesture; callbacks never enter author data or cloned observations. */
export interface ComponentAuthorPreviewCallbacks {
  previewGeometry(geometry: ComponentAuthorGeometry | null): void
}

/** Host-derived layout, not author metadata. Only Flow owns the natural height of a reading block. */
export type ComponentLayoutInput =
  | { mode: 'free-frame' | 'flow-viewport' | 'program-viewport'; inlineSize: number; blockSize: number }
  | { mode: 'flow-content'; inlineSize: number }

export interface ComponentLayoutSizeReport {
  /** The host input width used for this measurement, never the content's scrollWidth. */
  inlineSize: number
  blockSize: number
}

/** Bound to one instance/mount generation; retired ports cannot report into a replacement generation. */
export interface ComponentLayoutPort {
  read(): ComponentLayoutInput
  subscribe(listener: (layout: ComponentLayoutInput) => void): () => void
  /** A display observation only. The Surface accepts it for the current width and never writes History. */
  reportSize(report: ComponentLayoutSizeReport): void
}

export type ProgramTalkTarget = (id: string | null, report?: (visible: boolean) => void) => void
export interface ComponentRuntimeContext<Data = JsonValue> {
  /** The host resolves a saved stop in this world. No user events are dispatched. */
  readonly programTalk?: {
    connect(show: ProgramTalkTarget): void
    camera?(id: string | null): void
    move(index: number | null, report: (visible: boolean) => void): void
  }
  /** Host mounts a referenced owned child in its authored inline position. */
  inline?: { mount(instanceId: string, root: HTMLElement): () => void }
  readonly instance: ComponentInstance<Data>
  readonly scope: ComponentRuntimeScope
  readonly root?: HTMLElement
  readonly teacherController?: TeacherControllerPort
  /** Read-only URLs for assets already owned by this document; no file-system access. */
  readonly resources?: { url(assetId: string): string | undefined }
  readonly media?: ComponentMediaPort
  readonly interactions?: ComponentInteractionPort
  readonly authoring?: { register(spot: ComponentAuthorSpotInput, callbacks?: ComponentAuthorPreviewCallbacks): () => void }
  readonly layout?: ComponentLayoutPort
}

/** Latest per-instance __runtime.activity event; survival is still scope.isActive(). */
export interface ComponentRuntimeActivity {
  active: boolean
  visible: boolean
  playing: boolean
}

export interface MountedComponent<Data = JsonValue> {
  update(instance: ComponentInstance<Data>): void | Promise<void>
  revealAuthorLocation?(location: ComponentAuthorLocation): Promise<boolean>
  updatePlacement?(frame: ComponentFrame | undefined): void
  /** Cooperative offscreen pause; retains this mount and its local state. */
  suspend?(): void | Promise<void>
  /** Continue this same mount after it becomes active and visible again. */
  resume?(): void | Promise<void>
  dispose(): void | Promise<void>
}

export interface ComponentRuntimeImplementation<Data = JsonValue> {
  /** Explicit Source opt-in: prepare its Web data in this realm before mount, without re-importing the module.
   * DOM and listeners belong to mount; parser preparation replaces the initial document. */
  document?: 'web'
  mount(context: ComponentRuntimeContext<Data>): MountedComponent<Data> | Promise<MountedComponent<Data>>
}
