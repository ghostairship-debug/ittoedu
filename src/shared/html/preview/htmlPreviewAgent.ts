import { indexHtmlElements } from '../htmlSourceScanner'
import { liveTarget, liveReactRecord } from '../liveTarget'
import { scopeLiveStyles } from '../liveStyleScope'
import { observeHtmlSourceOrder } from '../htmlSourceOrder'
import { mountPagination, type HtmlPreviewPagination } from './htmlPreviewPagination'
import { mountPlaceholders } from './htmlPreviewPlaceholders'
import { watchHtmlPreviewDiagnostics } from './htmlPreviewDiagnostics'
import { vueCallSite } from './vueCallSite'
import {
  HTML_PREVIEW_TARGET_MAX, htmlPreviewTargetReportSchema, componentAuthorRecordSchema, componentAuthorRecordsSchema,
  type ComponentAuthorRecord, type ComponentAuthorGeometry, type PageTextOverrides, type HtmlPreviewTargetReport,
  type HtmlAnimationCommand, type HtmlElementProbe, type HtmlPreviewStylePatch, type HtmlPointProbeRequest, type PlacedImagePatch, type HtmlWriterRequest,
} from './contracts'
import { patchPlacedImage } from './patchPlacedImage'
import { imageFrame } from './imageFrame'
import { paragraphInput as describeParagraph, textGroup, type TextGroupCache } from './textGroup'
import { insideMarquee, startMarquee, visualObject, type ObjectHit, type VisibleObject } from './objectSelection'
import { interactionFrame } from './interactionFrame'
import { createVisualPreview, describeSelection, measureFrame, pictureHotspots, pictureProperties } from './visualSelection'
import { visiblePictureSource } from '../pictureSource'
import { cleanPictureFilter } from '../pictureLayers'
import { readVideoTimeline } from '../videoTimeline'
import { stopVideoTimeline, syncVideoTimeline, videoOriginalSource } from '../videoTimelineRuntime'
import { readSvgPaint } from './svgPaint'
import { paragraphTextRun } from '../htmlInlineImageStyle'
import { replaceSrcsetUrls, imageMimeFromUrl } from '../responsiveImage'
import { createElementPreview, inlineMarkupWrites, probeHtmlElements, readHtmlElementProbe } from './probeHtmlElements'
import { handlerSampleLength } from '../../workbench/toolPorts'
import { authoringMutationRoots, createDomAuthoring, type PreviewTranslations } from './authoringDom'
import { createNestedDomAuthoring } from './nestedAuthoringDom'
import { createHtmlProjection, installHtmlFrameAuthoring, type HtmlProjectionAddress } from '../htmlFrameAuthoring'
import { installAuthoringInputArbitration, authoringCaretOffset } from './ownedDocumentAuthoring'
import { createAuthoringFrameGeometry } from './authoringFrame'
import { htmlPanelNavigation, panelTurns } from '../v2/htmlPanelNavigation'
import type { previewPageRoutes } from '../v2/previewPageRoutes'
import { revealSlides } from '../v2/glxRevealSlides'
import { innerPageControls, programPageControl, type InnerAction } from './htmlInnerPages'
import { htmlPageContext } from './htmlPageContext'
import type { canvasRowObserver } from '../v2/glxCanvasRows'

/** React 19 dev builds retain the JSX call stack on host fibers. Only report
 * the caller within this frame; no local file or write instruction comes from the page. */
function jsxCallSite(element: Element, text: Text): HtmlPreviewTargetReport['jsxCall'] {
  try {
    const writer = Reflect.get(text, Symbol.for('guoling.dom.call'))
    if (writer && element.childNodes.length === 1 && element.firstChild === text)
      return { url: writer.url, line: writer.line, column: writer.column, domWrite: true, child: 0, count: 1 }
    const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'))
    if (!key) return vueCallSite(element, text)
    const fiber = Reflect.get(element, key)
    // React may retain a host node across two branches with identical text.
    // The mounted fiber keeps its first stack; use the current element for an update.
    const propsKey = key.replace('__reactFiber$', '__reactProps$')
    const props = Reflect.get(element, propsKey)
    const children = element.parentElement && Reflect.get(element.parentElement, propsKey)?.children
    const current = props && [children].flat(Infinity).find(child => child?.props === props)
    const point = (stack: unknown) => {
      if (typeof stack !== 'string') return
      const match = /([a-z][\w+.-]*:\/\/[^\s]*?\.[jt]sx(?:\?[^\s]*)?):(\d+):(\d+)\)?$/im.exec(stack)
      if (match && new URL(match[1]!).host === element.ownerDocument.location.host)
        return { url: match[1]!, line: Number(match[2]), column: Number(match[3]) }
    }
    // A reused fiber can keep the first invocation's stack even when React
    // installs another callback. Match the actual props to a live JSX child.
    const mounted = [fiber, fiber?.alternate].filter(f => f && f.memoizedProps === props)
    const host = mounted.length === 1 ? mounted[0] : undefined
    const component = current?._owner ?? host?._debugOwner
    let owner
    if (component) {
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const values = Reflect.get(ancestor, propsKey)?.children
        const invocation = [values].flat(Infinity).find(child => child?.props && child.props === component.memoizedProps
          && child.type === component.type && child.key === component.key)
        if (invocation) { owner = point(invocation._debugStack?.stack); break }
      }
      if (!owner && !component.alternate) owner = point(component._debugStack?.stack)
    }
    // A function returning the host directly has no enclosing element
    // with this JSX child. Main must verify it has a single return site.
    const directReturn = !current && !!fiber?.alternate
    if (directReturn && (!owner || !host || host.return !== component)) return
    const call = point((current ?? host)?._debugStack?.stack)
    if (call) return { ...call, owner, ...(directReturn && { directReturn: true }),
      child: Array.prototype.indexOf.call(element.childNodes, text), count: element.childNodes.length }
  } catch { /* A component without dev metadata keeps the ordinary visual editor. */ }
}

type Init = { type: 'html-preview.init'; leaseId: string; loadId: string }
type Patch = { type: 'html-preview.patch'; loadId: string; value: string; expected: string; authoringAnchor?: string; authoringRecords?: Record<string, ComponentAuthorRecord>
  video?: Record<string, string | null>
  format?: import('../generatedTextFormat').GeneratedFormat
  liveStyle?: import('../liveStyleScope').FrameStyleChange
  previewKey?: string
  live?: HtmlProjectionAddress }
  & ({ handle: string; kind: 'text' | 'image' }
    | { handle?: never; kind: 'text'; domPath: HtmlPreviewTargetReport['domPath']; attributes: Record<string, string> })
type Navigate = { type: 'html-preview.navigate'; loadId: string; index: number }
type Restore = { type: 'html-preview.restore'; loadId: string; index: number; scroll: number }
type EditMode = { type: 'html-preview.edit-mode'; loadId: string; revision: number; requestId: string; enabled: boolean; locateOnly?: boolean }
type Visibility = { type: 'html-preview.visibility'; loadId: string; active: boolean }
type ConfirmTargets = { type: 'html-preview.confirm-targets'; loadId: string; scanId: string; handles: string[] }
type RefreshTargets = { type: 'html-preview.refresh-targets'; loadId: string; revision: number }
type Selection = { type: 'html-preview.selection'; loadId: string; handle: string | null; editable: boolean; editing?: boolean; paragraph?: boolean; located?: boolean; multiple?: boolean }
type AuthoringRecords = { type: 'html-preview.authoring-records'; loadId: string; records: Record<string, ComponentAuthorRecord> }
const previewGeometrySchema = componentAuthorRecordSchema.shape.overrides.shape.geometry.unwrap()
type AuthoringPreview = { type: 'html-preview.authoring-preview'; loadId: string; authorKey: string; geometry: ComponentAuthorGeometry | null }
type CardTargets = { type: 'html-preview.card-targets'; loadId: string; authorKeys: string[]; sourceText?: { key: string; record: ComponentAuthorRecord } }
type SelectAuthor = { type: 'html-preview.select-author'; loadId: string; authorKey: string }
type SelectSource = { type: 'html-preview.select-source'; loadId: string; domPath: HtmlPreviewTargetReport['domPath']; kind: 'text' | 'image' | null; expectedText?: string }
type PlaceImage = { type: 'html-preview.place-image'; loadId: string; patch: PlacedImagePatch }
type DevelopmentStyles = { type: 'html-preview.styles'; loadId: string; styles: { id: string; css: string }[]; inline?: HtmlPreviewStylePatch[]; previewKey?: string }
type Scroll = { type: 'html-preview.scroll'; loadId: string; x: number; y: number; dx: number; dy: number }
type WriterCommand = { type: 'html-preview.writer'; loadId: string } & HtmlWriterRequest
type PickPoint = { type: 'html-preview.pick'; loadId: string; x: number; y: number; additive?: boolean } &
  ({ intent: 'select' | 'edit' } | { intent: 'marquee'; width: number; height: number })
type VisualPreview = { type: 'html-preview.visual-preview'; loadId: string; edits: import('./contracts').VisualStyleEdit[] | null }
type Command = Init | WriterCommand | Scroll | HtmlAnimationCommand | HtmlPointProbeRequest | Patch | PlaceImage | Navigate | Restore | EditMode | Visibility | ConfirmTargets | RefreshTargets | Selection | AuthoringRecords | AuthoringPreview | CardTargets | SelectAuthor | SelectSource | PickPoint | DevelopmentStyles | InnerAction | VisualPreview

interface RuntimeNodeTracking {
  markupOf: ReturnType<typeof inlineMarkupWrites>['lookup']
  registrations(element: Element): { type: string; code: string }[]
  sourceOrder: ReturnType<typeof observeHtmlSourceOrder>
  sourceClasses: WeakMap<Node, string>
  isRuntimeNode(node: Node): boolean
  readByPage(node: Node): boolean
  previewRead<T>(work: () => T): T
  receivedGesture(event: Event): boolean
  withoutTracking(work: () => void): void
  destroy(): void
}

/** Install before author scripts: parser nodes use native DOM internals, JS mutations cross these API methods. */
function trackScriptMutations(doc: Document): RuntimeNodeTracking {
  const win = doc.defaultView as (Window & typeof globalThis) | null
  const marked = new WeakSet<Node>()
  const pageReads = new WeakSet<Node>()
  const inserted = new Set<Element>()
  const sourceClasses = new WeakMap<Node, string>()
  const finishOrder = observeHtmlSourceOrder(doc, sourceClasses)
  let capturing = true
  let readingPreview = false
  const markup = inlineMarkupWrites(doc)
  const gestures = new WeakSet<Event>()
  // Only retain the latest registration per gesture, without keeping handlers
  // alive or inferring whether they survived remove, once or AbortSignal.
  const registrations = new WeakMap<Element, Map<string, WeakRef<object>>>()
  const restores: Array<() => void> = []
  let suppressed = false
  let documentWritten = false
  const mark = (node: unknown) => {
    if (suppressed || !(node instanceof Node)) return
    marked.add(node)
    if (node instanceof DocumentFragment) for (const child of node.childNodes) marked.add(child)
  }
  const method = (owner: object, name: string, before: (self: unknown, args: unknown[]) => void,
    after?: (result: unknown) => void) => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name)
    if (!descriptor || typeof descriptor.value !== 'function' || !descriptor.configurable) return
    Object.defineProperty(owner, name, { ...descriptor, value: function (this: unknown, ...args: unknown[]) {
      before(this, args)
      const result = descriptor.value.apply(this, args) as unknown
      after?.(result)
      return result
    } })
    restores.push(() => Object.defineProperty(owner, name, descriptor))
  }
  const setter = (owner: object, name: string, target: (self: unknown) => unknown, text = false) => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name)
    if (!descriptor?.set || !descriptor.configurable) return
    // A page can cache a value in any callback. Track the node it actually
    // read, excluding the workbench's own hit testing and patch comparisons.
    const get = text && descriptor.get ? function (this: Node) {
      const value = descriptor.get!.call(this)
      if (value && !suppressed && !readingPreview && this.isConnected) {
        const script = doc.currentScript
        if (script?.id !== 'cw-html-authoring-consumer' && script?.id !== 'cw-html-frame-bootstrap' &&
          script?.id !== 'gl-live-reader' && script?.id !== 'gl-live-scope') pageReads.add(this)
      }
      return value
    } : descriptor.get
    Object.defineProperty(owner, name, { ...descriptor, get, set: function (this: unknown, value: unknown) {
      mark(target(this))
      descriptor.set!.call(this, value)
    } })
    restores.push(() => Object.defineProperty(owner, name, descriptor))
  }
  if (win) {
    // A gesture belongs to the hit control, including a label inside it.
    // Page-wide delegation alone does not turn every paragraph into a control.
    // Mirror the listener identity/options so the browser handles removal,
    // once and AbortSignal without replacing the author's callback.
    const markers = new WeakMap<object, EventListener>()
    for (const name of ['addEventListener', 'removeEventListener'] as const) {
      const native = win.EventTarget.prototype[name]
      method(win.EventTarget.prototype, name, (self, [type, listener, options]) => {
        if (type !== 'click' && type !== 'dblclick' && type !== 'pointerdown' && type !== 'mousedown'
          || !(self instanceof win.Element) || self === doc.body || self === doc.documentElement
          || !listener || typeof listener !== 'function' && typeof listener !== 'object') return
        let markGesture = markers.get(listener)
        if (name === 'addEventListener') {
          const latest = registrations.get(self) ?? new Map<string, WeakRef<object>>()
          latest.set(type, new WeakRef(listener))
          registrations.set(self, latest)
        }
        if (!markGesture && name === 'addEventListener') {
          markGesture = event => { gestures.add(event) }
          markers.set(listener, markGesture)
        }
        if (markGesture) Reflect.apply(native, self, [type, markGesture, options])
      })
    }
    const created = (node: unknown) => {
      if (capturing && !suppressed && node instanceof win.Element) inserted.add(node)
      mark(node)
    }
    method(win.Document.prototype, 'createElement', () => {}, created)
    method(win.Document.prototype, 'createElementNS', () => {}, created)
    method(win.Document.prototype, 'createTextNode', () => {}, mark)
    // Moving an existing sibling during parsing preserves its source. A new
    // element or a redrawn value still carries its original runtime mark.
    const insert = (parent: unknown, child: unknown) => {
      if (capturing && child instanceof win.Element && child.isConnected && child.parentElement === parent) return
      if (capturing && !suppressed) {
        if (child instanceof win.Element) inserted.add(child)
        if (child instanceof win.DocumentFragment) for (const element of child.children) inserted.add(element)
      }
      mark(child)
    }
    method(win.Node.prototype, 'appendChild', (self, args) => insert(self, args[0]))
    method(win.Node.prototype, 'insertBefore', (self, args) => insert(self, args[0]))
    method(win.Element.prototype, 'insertAdjacentElement', (self, args) => {
      const outside = args[0] === 'beforebegin' || args[0] === 'afterend'
      insert(outside ? (self as Element).parentElement : self, args[1])
    })
    method(win.Node.prototype, 'replaceChild', (_self, args) => mark(args[0]))
    for (const name of ['append', 'prepend', 'before', 'after', 'replaceWith']) {
      method(win.Element.prototype, name, (self, args) => {
        const parent = name === 'append' || name === 'prepend' ? self : (self as Element).parentElement
        for (const item of args) insert(parent, item)
      })
    }
    method(win.Element.prototype, 'replaceChildren', self => mark(self))
    // Replacing an icon or inserting a badge leaves the original caption
    // beside it intact. Only the nodes in the inserted interval are new.
    for (const name of ['outerHTML', 'insertAdjacentHTML'] as const) {
      const owner = win.Element.prototype, slot = name === 'outerHTML' ? 'set' : 'value'
      const descriptor = Object.getOwnPropertyDescriptor(owner, name), native = descriptor?.[slot]
      if (!descriptor?.configurable || typeof native !== 'function') continue
      Object.defineProperty(owner, name, { ...descriptor, [slot]: function (this: Element, ...args: unknown[]) {
        if (suppressed) return Reflect.apply(native, this, args)
        const position = name === 'outerHTML' ? 'replace' : String(args[0]).toLowerCase()
        const inside = position === 'afterbegin' || position === 'beforeend'
        const parent = inside ? this : this.parentNode
        const before = inside ? (position === 'afterbegin' ? null : this.lastChild)
          : position === 'afterend' ? this : this.previousSibling
        const after = inside ? (position === 'beforeend' ? null : this.firstChild)
          : position === 'beforebegin' ? this : this.nextSibling
        const result = Reflect.apply(native, this, args)
        for (let child = before ? before.nextSibling : parent?.firstChild; child && child !== after; child = child.nextSibling) {
          mark(child)
          if (capturing && child instanceof win.Element) inserted.add(child)
        }
        return result
      } })
      restores.push(() => Object.defineProperty(owner, name, descriptor))
    }
    method(win.Element.prototype, 'setAttribute', (self, args) => {
      if (self instanceof win.HTMLImageElement && ['src', 'srcset', 'sizes'].includes(String(args[0]).toLowerCase())) mark(self)
    })
    for (const name of ['appendData', 'deleteData', 'insertData', 'replaceData']) {
      method(win.CharacterData.prototype, name, self => mark(self))
    }
    setter(win.Node.prototype, 'textContent', self => self, true)
    setter(win.Node.prototype, 'nodeValue', self => self, true)
    setter(win.CharacterData.prototype, 'data', self => self, true)
    setter(win.Element.prototype, 'innerHTML', self => {
      if (!suppressed && self instanceof win.Element) markup.record(self)
      return self
    }, true)
    if (win.ShadowRoot) setter(win.ShadowRoot.prototype, 'innerHTML', self => self, true)
    setter(win.HTMLElement.prototype, 'innerText', self => self, true)
    setter(win.HTMLImageElement.prototype, 'src', self => self)
    method(win.Document.prototype, 'write', () => { documentWritten = true })
    method(win.Document.prototype, 'writeln', () => { documentWritten = true })
  }
  return {
    markupOf: markup.lookup, sourceClasses,
    registrations(element) {
      return Array.from(registrations.get(element) ?? [], ([type, ref]) => {
        const listener = ref.deref()
        return { type, code: typeof listener === 'function' ? Function.prototype.toString.call(listener).slice(0, handlerSampleLength) : '' }
      })
    },
    sourceOrder() {
      capturing = false
      const order = finishOrder()
      // Parser and JS appends interleave. Remove the JS additions only after
      // parsing finishes so later source siblings keep their actual addresses.
      const parents = new Set([...inserted].filter(element => element.isConnected).map(element => element.parentNode))
      for (const parent of parents) if (parent) order.set(parent, (order.get(parent) ?? [...parent.childNodes])
        .filter(node => !(node instanceof Element && inserted.has(node))))
      inserted.clear()
      return order
    },
    previewRead(work) {
      if (readingPreview) return work()
      readingPreview = true
      try { return work() } finally { readingPreview = false }
    },
    readByPage(node) {
      for (let current: Node | null = node; current; current = current.parentNode) if (pageReads.has(current)) return true
      return false
    },
    receivedGesture: event => gestures.has(event),
    isRuntimeNode(node) {
      if (documentWritten) return true
      for (let current: Node | null = node; current; current = current.parentNode) if (marked.has(current)) return true
      return false
    },
    withoutTracking(work) { suppressed = true; try { work() } finally { suppressed = false } },
    destroy() { for (const restore of restores.reverse()) restore() },
  }
}

type SourceChildren = (parent: Element | Document) => Element[] | HTMLCollection

function pathFor(element: Element, children: SourceChildren, classes: WeakMap<Node, string>): HtmlPreviewTargetReport['domPath'] {
  const path: HtmlPreviewTargetReport['domPath'] = []
  for (let current: Element | null = element; current;) {
    const root = current.parentNode
    if (root?.nodeType === 11 && 'host' in root) {
      const shadow = root as ShadowRoot
      path.unshift({ name: '#shadow-root', index: 0 },
        { name: current.localName, index: Array.prototype.indexOf.call(shadow.children, current) })
      current = shadow.host
      continue
    }
    const parent: Element | Document = current.parentElement ?? current.ownerDocument
    const original = Array.prototype.indexOf.call(children(parent), current) as number
    const index = original >= 0 ? original : Array.prototype.indexOf.call(parent.children, current) as number
    const originalClass = classes.get(current)
    path.unshift({ name: current.localName, index, ...(originalClass !== undefined && { originalClass }) })
    current = current.parentElement
  }
  return path
}

function sectionOrder(element: Element, children: SourceChildren): number | null {
  for (let section: Element | null = element; section; section = section.parentElement) {
    if (section.localName !== 'section') continue
    const parent = section.parentElement
    if (!parent || (parent !== element.ownerDocument.body && !(parent.localName === 'main' && parent.parentElement === element.ownerDocument.body))) continue
    const index = Array.from(children(parent)).filter(child => child.localName === 'section').indexOf(section)
    return index < 0 ? null : index
  }
  return null
}

const isImage = (node: unknown): node is HTMLImageElement => Boolean(node && typeof node === 'object'
  && (node as Node).nodeType === 1 && (node as Element).localName === 'img')
const isText = (node: unknown): node is Text => Boolean(node && typeof node === 'object' && (node as Node).nodeType === 3)
const isNode = (node: unknown): node is Node => Boolean(node && typeof node === 'object' && 'nodeType' in node)

type PreviewNode = import('./authoringDom').DomAuthorObservation['node']
// The DOM adapter decides which painted nodes are editable. A CSS crop or
// vector shape reaching this point has geometry but no image URL.
const isDrawing = (node: unknown): node is Exclude<PreviewNode, Text> =>
  isNode(node) && node.nodeType === 1 && !isImage(node)
const isPreviewNode = (node: unknown): node is PreviewNode => isText(node) || isImage(node) || isDrawing(node)

function editableText(node: Text): boolean {
  const parent = node.parentElement
  return Boolean(parent && node.data.trim() && !parent.closest('script,style,noscript,template,textarea,title,option,[contenteditable]'))
}

// In a running preview the page gets the gesture first. A label inside a
// control still belongs to that control, even when its text is editable.
function previewTextGesture(event: MouseEvent): boolean {
  if (!event.isTrusted || event.defaultPrevented || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return false
  for (const item of event.composedPath()) {
    if (!isNode(item) || item.nodeType !== 1) continue
    const element = item as HTMLElement
    if (element === element.ownerDocument.body || element === element.ownerDocument.documentElement) break
    if (element.tabIndex >= 0 || element.onclick || element.ondblclick || element.onpointerdown || element.onmousedown
      || element.matches('a[href],button,label,summary,input,select,textarea,audio,video,[contenteditable],[draggable="true"],[role="button"],[role="link"],[role="textbox"]')) return false
  }
  const element = event.target as Element
  return element?.nodeType === 1 && element.ownerDocument.defaultView?.getComputedStyle(element).cursor !== 'pointer'
}

/** Runs inside the sandboxed HTML document. It reports observations only and never writes project files. */
type PreviewInputOwner = { options: Parameters<typeof installAuthoringInputArbitration>[1]; release(): void }

export function mountHtmlPreviewAgent(doc: Document, inheritedTracking?: RuntimeNodeTracking, inheritedInput?: PreviewInputOwner,
  earlyDiagnostics?: ReturnType<typeof watchHtmlPreviewDiagnostics>): () => void {
  const win = doc.defaultView
  if (!win || !doc.body) return () => {}
  const diagnostics = earlyDiagnostics ?? watchHtmlPreviewDiagnostics(doc)
  const tracking = inheritedTracking ?? trackScriptMutations(doc)
  const order = tracking.sourceOrder()
  const sourceChildren: SourceChildren = parent => order.get(parent)?.filter((node): node is Element =>
    node.nodeType === Node.ELEMENT_NODE) ?? parent.children
  const changedSiblings = new WeakSet<Node>()
  function sourceElement(domPath: HtmlPreviewTargetReport['domPath'], patching = false, owner = doc) {
    const path = htmlPreviewTargetReportSchema.shape.domPath.safeParse(domPath)
    if (!path.success) return
    let element: Element | undefined
    for (const step of path.data) {
      const parent: Element | Document = element ?? owner
      if (patching && changedSiblings.has(parent) && !order.has(parent)) return
      element = sourceChildren(parent)[step.index]
      if (element?.localName !== step.name) return
    }
    return element?.isConnected ? element : undefined
  }
  const projection = createHtmlProjection(doc)
  // A saved display override can remount between edits. Its own comparison
  // must not be mistaken for a read by the author's program.
  const reader = doc.getElementById('gl-live-text') as (Element & { glRead?: RuntimeNodeTracking['previewRead'] }) | null
  if (reader) reader.glRead = tracking.previewRead
  const styleReader = () => doc.getElementById('gl-live-style') as (Element & { glRead?: RuntimeNodeTracking['previewRead'] }) | null
  const savedStyles = styleReader()
  if (savedStyles) savedStyles.glRead = tracking.previewRead
  function patchNode(message: Patch) {
    if (message.live) return projection.find(message.live)
    if (message.handle !== undefined) return nodes.get(message.handle)
    const element = sourceElement(message.domPath, true)
    const node = element?.firstChild
    if (!element || !isText(node) || node.nextSibling || !editableText(node) || tracking.isRuntimeNode(node)) return
    if (!message.attributes || Object.entries(message.attributes).some(([name, value]) => element.getAttribute(name) !== value)) return
    return node
  }
  const inputOptions: PreviewInputOwner['options'] = inheritedInput?.options ?? { editing: () => false, select: () => {} }
  const releaseInput = inheritedInput?.release ?? installAuthoringInputArbitration(doc, inputOptions)
  const inputWindow = win as Window & { __cwHtmlPreviewInputOwner?: PreviewInputOwner['options'] }
  Object.defineProperty(inputWindow, '__cwHtmlPreviewInputOwner', { configurable: true, value: inputOptions })
  const frameWindow = win as Window & { __cwHtmlFrameAuthoring?: ReturnType<typeof installHtmlFrameAuthoring> }
  const ownsFrameBridge = !frameWindow.__cwHtmlFrameAuthoring
  const frameBridge = installHtmlFrameAuthoring(createDomAuthoring, doc)
  const plan = Reflect.get(win, Symbol.for('guoling.preview.pages')) as
    (Omit<ReturnType<typeof previewPageRoutes>, 'cursor'> & { native?: boolean; readCursor?: () => number }) | undefined
  let turning: HTMLElement | undefined
  const panels = htmlPanelNavigation(doc, panelTurns(doc), plan?.menu, node => {
    // Let this one requested click reach the authored handler. All pointer
    // gestures on the canvas still belong to the editor.
    turning = node
    try { node.click() } finally { turning = undefined }
  })
  const pages = innerPageControls(plan?.program, panels, programPageControl(plan?.program, panels, plan?.readCursor), revealSlides)
  function nativePage() {
    if (!plan?.native) return
    const shown = Array.from(doc.querySelectorAll('iframe')).filter(frame => frame.getBoundingClientRect().width &&
      frame.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false)
    if (shown.length === 1) return shown[0].contentWindow
  }
  function restorePage() {
    pages.restore()
    nativePage()?.postMessage({ type: 'html-preview.native-pages', restore: true }, '*')
  }
  const authorWindow = win as Window & { __cwHtmlAuthoringRecords?: Record<string, ComponentAuthorRecord>;
    __cwHtmlAuthoringConsumer?: ReturnType<typeof createNestedDomAuthoring> | ReturnType<typeof createDomAuthoring>;
    __cwPageTextOverrides?: PageTextOverrides }
  if (!authorWindow.__cwHtmlAuthoringRecords) {
    try {
      const value = JSON.parse(doc.getElementById('cw-html-authoring-records')?.textContent ?? '{}')
      const parsed = componentAuthorRecordsSchema.safeParse(value.records ?? value)
      authorWindow.__cwHtmlAuthoringRecords = parsed.success ? parsed.data : {}
    } catch { authorWindow.__cwHtmlAuthoringRecords = {} }
  }
  // Saved HTML may carry the older single-document software consumer. Upgrade
  // that projection while retaining its records and the original program DOM.
  const previousConsumer = authorWindow.__cwHtmlAuthoringConsumer
  const inheritedConsumer = previousConsumer && 'documents' in previousConsumer && typeof previousConsumer.setActive === 'function' && typeof previousConsumer.targets === 'function'
    ? previousConsumer : undefined
  if (previousConsumer && previousConsumer !== inheritedConsumer) previousConsumer.dispose()
  let syncDocuments = () => {}
  const listening = (element: Element) => tracking.registrations(element).length > 0
  const authoring = inheritedConsumer ?? tracking.previewRead(() => createNestedDomAuthoring(doc.documentElement, createDomAuthoring, {
    records: () => authorWindow.__cwHtmlAuthoringRecords ?? {}, inlineGraphics: 'frame',
    interactionFrame: element => interactionFrame(element, listening),
    shadowRoot: host => frameBridge.shadowRoot(host),
    resourceReference: value => frameBridge.resourceReference(value),
    resolveResource: value => frameBridge.resolveResource(value),
    matchesResource: (value, live) => frameBridge.matchesResource(value, live),
    originalText: node => authorWindow.__cwPageTextOverrides?.originalText(node),
    claimText: (node, text) => authorWindow.__cwPageTextOverrides?.setLocalText(node, text),
    onDocumentsChanged: () => queueMicrotask(() => { if (!disposed) { syncDocuments(); scheduleDiscovery() } }),
  }))
  // Mutation delivery can run between the canonical records and the patch
  // receipt. Its own reads do not mean the page cached an old value.
  authoring.setObservationScope?.(tracking.withoutTracking)
  authorWindow.__cwHtmlAuthoringConsumer = authoring
  const handles = new WeakMap<Node, string>()
  const nodes = new Map<string, Node>()
  const imageOriginals = new WeakMap<HTMLImageElement, {
    src: string | null; srcset: string | null; sizes: string | null;
    sources: Array<{ node: Element; srcset: string | null; sizes: string | null; type: string | null }>
  }>()
  const imageObservations = new WeakMap<HTMLImageElement, NonNullable<ReturnType<typeof imageOriginals.get>>>()
  let nextHandle = 0
  // Which document the frame was measuring when it sent a passive report.
  let measuredRevision: number | undefined
  let leaseId: string | null = null
  let loadId: string | null = null
  let seq = 0
  let disposed = false
  let editMode = false
  // Pagination consumes only the direct body/main section skeleton. Serializing
  // the live document needlessly copies embedded programs and large data URLs.
  const tag = (element: Element) => `<${element.localName}${element.id ? ` id="${element.id.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"` : ''}>`
  const skeleton = `<body>${[...doc.body.children].map(element => element.localName === 'main'
    ? `${tag(element)}${[...element.children].map(child => `${tag(child)}</${child.localName}>`).join('')}</main>`
    : `${tag(element)}</${element.localName}>`).join('')}</body>`
  const indexed = indexHtmlElements(skeleton)
  const placeholders = mountPlaceholders(doc.body)
  const send = (message: Record<string, unknown>) => {
    if (!leaseId || !loadId || disposed) return
    if (message.event === 'edit-targets' || message.event === 'targets' && message.intent === 'observe')
      message.revision = measuredRevision
    win.parent.postMessage({ ...message, protocol: 1, leaseId, loadId, ...(message.event === 'ready' ? {} : { seq: ++seq }) }, '*')
  }
  const pagination: HtmlPreviewPagination = mountPagination(doc, indexed.sections, view => {
    send({ event: 'page', pageIndex: view.pageIndex, perPageScroll: view.perPageScroll })
  })
  const readAuthoring = <T>(work: () => T): T => {
    const current = authoring as typeof authoring & { withReadScope?<T>(work: () => T): T }
    return tracking.previewRead(() => current.withReadScope ? current.withReadScope(work) : work())
  }
  const handleOf = (node: Node): string => {
    let handle = handles.get(node)
    if (!handle) { handle = `html-target-${++nextHandle}`; handles.set(node, handle) }
    if (!nodes.has(handle)) nodes.set(handle, node)
    return handle
  }
  const paragraphFloat = (image: HTMLImageElement) => image.ownerDocument === doc && image.parentElement?.localName === 'p'
    && ['left', 'right'].includes(win.getComputedStyle(image).cssFloat)
  const view = win as Window & { __guolingText?: {
    lookup(node: Text, roots: () => Node[]): HtmlPreviewTargetReport['observedText']
    patch(writer: number, record: number, field: number, before: string, after: string): (() => boolean) | undefined
  } }
  const observed = (node: PreviewNode) => {
    if (!isText(node) || node.ownerDocument !== doc) return
    const observedText = view.__guolingText?.lookup?.(node, () => authoring.roots())
    if (observedText) return { observedText }
  }
  const report = (node: PreviewNode, selectedText = false, part = false): HtmlPreviewTargetReport | null => tracking.previewRead(() => {
    const element = isText(node) ? node.parentElement : node
    if (!element || !element.isConnected) return null
    const run = isText(node) && node.ownerDocument === doc && paragraphTextRun(node)
    if (run) {
      const rect = run.range.getBoundingClientRect()
      if (!rect.width || !rect.height) return null
      const { x, y, width, height } = rect
      const first = run.fragments[0]!
      // Display gaps split one source run. Its owner may carry only a move
      // or style when the image itself lives in the HTML.
      const observation = authoring.describe(first)
      return { handle: handleOf(first), kind: 'text', rawText: run.text, attributeName: null,
        ...(selectedText && observation?.record.overrides.text === undefined && observed(first)),
        ...(observation && { bindingStatus: observation.bindingStatus,
          authoring: { authorKey: observation.authorKey, record: observation.record } }),
        domPath: pathFor(element, sourceChildren, tracking.sourceClasses), sectionOrder: sectionOrder(element, sourceChildren),
        scriptCreated: run.fragments.some(fragment => tracking.isRuntimeNode(fragment)),
        rect: { x, y, width, height }, textStyle: authoring.textStyle(node) }
    }
    const rect = authoring.rect(node)
    if (!rect.width || !rect.height) return null
    if (isImage(node)) imageObservations.set(node, {
      src: node.getAttribute('src'), srcset: node.getAttribute('srcset'), sizes: node.getAttribute('sizes'),
      sources: Array.from(node.parentElement?.localName === 'picture' ? node.parentElement.querySelectorAll('source') : [])
        .map(source => ({ node: source, srcset: source.getAttribute('srcset'), sizes: source.getAttribute('sizes'), type: source.getAttribute('type') })),
    })
    const observation = authoring.describe(node)
    const group = !part && isText(node) && node.ownerDocument === doc && textGroup(node)
    const measured = part ? undefined : authoring.geometry(node)
    const geometry = group && !measured?.textBlock && !measured?.control ? undefined : measured
    // Only a real hit needs a durable address. For a control or heading the
    // text and the frame may be different elements in the same document.
    const live = selectedText && (node.ownerDocument === doc || observation?.record.scope?.['html:frame'])
      ? liveTarget(element, node) : undefined
    const owner = geometry?.control ? element.closest('button,a[href],[role="button"],[role="link"],[data-cw-move-anchor]')
      : geometry?.textBlock ? element.closest('button,div,p,blockquote,h1,h2,h3,h4,h5,h6')
        : element.localName === 'tspan' ? element.closest('text') : isText(node) || !selectedText ? element : interactionFrame(element, listening)
    const liveBox = live && geometry && owner ? owner === element ? live : liveTarget(owner) : undefined
    const textStyle = authoring.textStyle(node)
    const imageStyle = selectedText && !isText(node) && element.ownerDocument.defaultView?.getComputedStyle(element)
    const video = element.localName === 'video' ? element as HTMLVideoElement : undefined
    const source = video && videoOriginalSource(video)
    const jsxCall = selectedText && node.ownerDocument === doc && isText(node)
      && observation?.record.overrides.text === undefined && jsxCallSite(element, node)
    if (jsxCall && observation?.record.scope) {
      const scope = observation.record.scope
      for (let depth = 0; scope['react:key:' + depth] !== undefined; depth++)
        jsxCall.reactKey = scope['react:key:' + depth]
    }
    return { handle: handleOf(node), kind: isText(node) ? 'text' : 'image',
      ...(live && { live }), ...(liveBox && { liveBox }),
      ...(selectedText && observation?.record.overrides.text === undefined && observed(node)),
      ...(jsxCall && { jsxCall }),
      domPath: pathFor(element, sourceChildren, tracking.sourceClasses), sectionOrder: sectionOrder(element, sourceChildren),
      rawText: isText(node) ? node.data : isImage(node) ? element.getAttribute('src') ?? '' : source?.src ?? '',
      ...(video && { video: {
        ...(selectedText && { currentSrc: source?.currentSrc, posterSrc: video.poster,
          timeline: readVideoTimeline(video.getAttribute('data-gl-video-timeline')) }),
        controls: video.controls, loop: video.loop, autoplay: video.autoplay, muted: video.defaultMuted,
        playsinline: video.playsInline, poster: !!video.getAttribute('poster'),
        preload: video.preload === 'none' || video.preload === 'auto' ? video.preload : 'metadata',
        width: video.videoWidth, height: video.videoHeight,
        ...(Number.isFinite(video.duration) && { duration: video.duration }),
      } }),
      ...(group && { displayText: group.text.trim().replace(/\s+/g, ' '), groupRect: group.rect,
        ...(selectedText && { paragraph: describeParagraph(group, child => report(child, true, true)) }) }),
      ...(isImage(node) && node.alt && { displayText: node.alt.slice(0, 160) }),
      ...(isDrawing(node) && element.hasAttribute('aria-label') && { displayText: element.getAttribute('aria-label')!.slice(0, 160) }),
      ...(imageStyle && { imageStyle: {
        ...Object.fromEntries(pictureProperties.map(key => [key,
          owner && owner !== element && (key === 'rotate' || key === 'scale') ? getComputedStyle(owner).getPropertyValue(key)
            : key === 'filter' ? cleanPictureFilter(imageStyle.filter) : imageStyle.getPropertyValue(key)])),
        ...((isImage(node) || video) && String(element.computedStyleMap?.().get('width')) === 'auto' && { 'auto-width': '1' }),
        ...((isImage(node) || video) && String(element.computedStyleMap?.().get('height')) === 'auto' && { 'auto-height': '1' }),
      },
        ...(!video && {
          pictureSource: visiblePictureSource(element),
          ...(element.localName === 'svg' && imageStyle.getPropertyValue('--gl-replaced-svg').trim() &&
            { originalPictureSource: visiblePictureSource(element, true) }),
          ...(node.ownerDocument === doc && { hotspots: pictureHotspots(element, tracking.sourceClasses, listening) }),
        }),
        svgPaint: readSvgPaint(element),
        ...(owner && owner !== element && { interactionFrame: true, visualFrame: measureFrame(owner, liveBox) }) }),
      attributeName: isImage(node) || video ? 'src' : null,
      ...(selectedText && isDrawing(node) && { artwork: imageFrame(node)?.kind }),
      ...(isImage(node) && paragraphFloat(node) && { paragraphFloat: true as const }),
      // A child DOM path must never resolve against an accidentally similar
      // element in the outer source. Nested edits use the bound author record.
      rect, scriptCreated: node.ownerDocument !== doc || tracking.isRuntimeNode(node), ...(geometry ? { geometry } : {}),
      ...(textStyle ? { textStyle } : {}),
      ...(observation ? { bindingStatus: observation.bindingStatus, authoring: { authorKey: observation.authorKey, record: observation.record } } : {}) }
  })
  let visible = true
  let scanSerial = 0
  let locateOnly = false
  let scanId = ''
  let discoveryFrame = 0
  let discoveryDirty = true, discoveryFull = true
  const dirtyRoots = new Set<Node>()
  const discoveredNodes = new Set<PreviewNode>()
  const intersecting = new Set<Element>()
  const nodesByElement = new Map<Element, Set<PreviewNode>>()
  const visibilityElement = new WeakMap<Node, Element>()
  const Intersection = (win as Window & typeof globalThis).IntersectionObserver
  const intersection = typeof Intersection === 'function' ? new Intersection(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) intersecting.add(entry.target)
      else intersecting.delete(entry.target)
    }
    scheduleDiscovery(false)
  }) : null
  const forgetDiscovered = (node: PreviewNode) => {
    discoveredNodes.delete(node)
    const element = visibilityElement.get(node), targets = element && nodesByElement.get(element)
    targets?.delete(node)
    if (element && !targets?.size) {
      intersection?.unobserve(element); intersecting.delete(element); nodesByElement.delete(element)
    }
    visibilityElement.delete(node)
  }
  const rememberDiscovered = (node: PreviewNode) => {
    if (!node.isConnected || isText(node) && !editableText(node)) return
    // Dense SVGs get one persistent outline. A hovered part is measured
    // on demand, without observing or outlining every path on every scroll.
    if (isDrawing(node) && 'ownerSVGElement' in node && node.ownerSVGElement) return
    // display:contents has no own intersection box; observe its layout ancestor.
    let element: Element | null = isText(node) ? node.parentElement : node
    while (element?.parentElement && element.ownerDocument.defaultView?.getComputedStyle(element).display === 'contents') element = element.parentElement
    if (!element) return
    const oldElement = visibilityElement.get(node)
    if (oldElement === element) return
    if (oldElement) forgetDiscovered(node)
    discoveredNodes.add(node); visibilityElement.set(node, element)
    let targets = nodesByElement.get(element)
    if (!targets) { targets = new Set(); nodesByElement.set(element, targets); intersection?.observe(element) }
    targets.add(node)
  }
  let cardAuthorKeys: string[] = []
  const cardReports = () => {
    if (!cardAuthorKeys.length) return
    const reports: HtmlPreviewTargetReport[] = []
    for (const node of nodes.values()) {
      if (!isPreviewNode(node)) continue
      const observation = authoring.describe(node)
      if (observation && cardAuthorKeys.includes(observation.authorKey)) {
        const value = report(node); if (value && !reports.some(previous => previous.authoring?.authorKey === value.authoring?.authorKey)) reports.push(value)
      }
    }
    if (cardAuthorKeys.length) send({ event: 'card-targets', targets: reports.slice(0, HTML_PREVIEW_TARGET_MAX) })
  }
  let hovered: string | null = null
  let selected: string | null = null
  let wholeDrawing: SVGSVGElement | undefined
  let editingHandle: string | null = null
  const cursorSheets = new Map<Document, { sheet: CSSStyleSheet; cursor: string }>()
  const setCursor = (document: Document, cursor: string) => {
    const view = document.defaultView as (Window & typeof globalThis) | null
    if (!view?.CSSStyleSheet || !('adoptedStyleSheets' in document)) return
    let current = cursorSheets.get(document)
    if (!current) {
      const sheet = new view.CSSStyleSheet()
      if (!sheet.replaceSync) return
      current = { sheet, cursor: '' }; cursorSheets.set(document, current)
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    }
    if (current.cursor === cursor) return
    current.cursor = cursor
    current.sheet.replaceSync(cursor ? `html,body,body *{cursor:${cursor}!important}` : '')
  }
  const resetCursors = () => { for (const document of cursorSheets.keys()) setCursor(document, '') }
  const candidates = new Set<string>()
  const confirmed = new Set<string>()
  let markers: HTMLDivElement | null = null
  let markerContent: ShadowRoot | null = null
  const markerByHandle = new Map<string, HTMLDivElement>()
  const measureObject = (hit: ObjectHit, cache?: TextGroupCache) =>
    tracking.previewRead(() => visualObject(hit, doc, node => authoring.rect(node), cache))
  let visibleObjects: VisibleObject[] = []
  let multiple = new Map<Node, ObjectHit>()
  const visualPreview = createVisualPreview(doc)
  const clearVisualPreview = () => { if (visualPreview.active) tracking.withoutTracking(() => visualPreview.show(null)) }
  let marquee: ReturnType<typeof startMarquee> | undefined
  const drawMarkers = (resizing?: MessagePort) => {
    if (!visible) { tracking.withoutTracking(() => markers?.remove()); return }
    const measurements = readAuthoring(() => {
      cardReports()
      if (!editMode || !visible) return []
      if (resizing && selected) {
        const node = nodes.get(selected)
        const measured = isPreviewNode(node) && authoring.geometry(node)
        if (measured) resizing.postMessage({ frame: measured.frame, parentToInstance: measured.parentToInstance })
      }
      const documents = authoring.documents()
      const visibleHandles = hovered && !candidates.has(hovered) ? [...candidates, hovered] : [...candidates]
      const groups: TextGroupCache = new Map(), seen = new Set<Node>()
      const selectedNode = selected && nodes.get(selected)
      const activeOwner = isPreviewNode(selectedNode) && measureObject({ node: selectedNode }, groups).owner
      visibleObjects = []
      return visibleHandles.flatMap(handle => {
        const node = nodes.get(handle)
        if (!isPreviewNode(node) || !node.isConnected || !documents.includes(node.ownerDocument!)) return []
        const element = visibilityElement.get(node)
        if (handle !== hovered && intersection && (!element || !intersecting.has(element))) return []
        const item = measureObject({ node }, groups), { rect, owner } = item
        if (seen.has(owner)) return []
        if (!rect.width || !rect.height || rect.x + rect.width <= 0 || rect.y + rect.height <= 0
          || rect.x >= win.innerWidth || rect.y >= win.innerHeight) return []
        if (!authoring.painted(node)) return []
        seen.add(owner)
        visibleObjects.push(item)
        if (owner === activeOwner || multiple.has(owner)) return [] // The host draws active outlines.
        return [{ handle, rect, active: handle === hovered,
          state: handle === hovered ? 'hovered' : 'editable' }]
      })
    })
    tracking.withoutTracking(() => {
      if (!editMode || !visible) { markers?.remove(); return }
      if (!markers) {
        markers = doc.createElement('div')
        markers.dataset.htmlPreviewEditMarkers = ''
        markers.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;'
        markerContent = markers.attachShadow({ mode: 'open' })
      }
      // Marker writes follow all author geometry reads in this batch.
      if (!markers.isConnected) doc.documentElement.appendChild(markers)
      const shown = new Set<string>()
      for (const { handle, rect, active, state } of measurements) {
        shown.add(handle)
        let mark = markerByHandle.get(handle)
        if (!mark) { mark = doc.createElement('div'); markerByHandle.set(handle, mark); markerContent!.appendChild(mark) }
        mark.dataset.htmlPreviewEditTarget = handle
        mark.dataset.state = state
        const node = nodes.get(handle)
        const label = state === 'hovered' ? isText(node) ? '文字 · 点此选中'
          : node?.nodeName === 'VIDEO' ? '视频 · 双击编辑' : '图形 · 点此选中' : ''
        if (mark.textContent !== label) mark.textContent = label
        const style = `position:fixed;box-sizing:border-box;pointer-events:none;left:${rect.x - 2}px;top:${rect.y - 2}px;width:${rect.width + 4}px;height:${rect.height + 4}px;border:1px dashed ${active ? '#2563eb' : 'rgba(37,99,235,.22)'};background:transparent;color:#174b8b;font:11px/1.3 sans-serif;text-shadow:0 0 3px white,0 0 3px white;`
        if (mark.getAttribute('style') !== style) mark.setAttribute('style', style)
      }
      for (const [handle, mark] of markerByHandle) if (!shown.has(handle)) { mark.remove(); markerByHandle.delete(handle) }
    })
  }
  const observeSelection = () => {
    const node = selected ? nodes.get(selected) : undefined
    const value = isPreviewNode(node) ? report(node, true) : undefined
    if (value) send({ event: 'targets', targets: [value], intent: 'observe' })
  }
  let viewportChanged = false
  const discoverTargets = () => tracking.previewRead(() => {
    discoveryFrame = 0
    if (!editMode || !visible || disposed) return
    if (discoveryDirty) {
      syncDocuments()
      authoring.refresh()
      const owner = authoring
      if (discoveryFull || !owner.targets) {
        const latest = new Set(owner.targets ? owner.targets() : authoring.scan().map(({ node }) => node))
        for (const node of discoveredNodes) if (!latest.has(node)) forgetDiscovered(node)
        for (const node of latest) if (isPreviewNode(node)) rememberDiscovered(node)
      } else for (const root of dirtyRoots) {
        const latest = new Set(owner.targets(root))
        for (const node of discoveredNodes) if ((node === root || root.contains(node)) && !latest.has(node)) forgetDiscovered(node)
        for (const node of latest) if (isPreviewNode(node)) rememberDiscovered(node)
      }
      for (const node of discoveredNodes) if (!node.isConnected) forgetDiscovered(node)
      dirtyRoots.clear(); discoveryFull = false; discoveryDirty = false
    }
    // The workbench selection frame also follows responsive reflow (e.g.
    // opening the structure panel). A confirmed hit is skipped by discovery.
    if (viewportChanged) { viewportChanged = false; observeSelection() }
    if (inspected?.rect) refreshLocation(inspected.element, inspected.rect)
    scanId = `edit-scan-${++scanSerial}`
    frameBridge.confirm([], scanId)
    frameBridge.refresh()
    candidates.clear()
    const reports = readAuthoring(() => {
      const reports: HtmlPreviewTargetReport[] = []
      const visibleNodes: Iterable<PreviewNode> = intersection
        ? new Set([...intersecting].flatMap(element => [...(nodesByElement.get(element) ?? [])])) : discoveredNodes
      for (const node of visibleNodes) {
        if (!node.isConnected) continue
        if (node === markers || markers?.contains(node)) continue
        if (isText(node) && !editableText(node)) continue
        // A dashed outline only promises that the user can select the node.
        // Avoid resolving and measuring every program field on every scroll.
        if (locateOnly) {
          candidates.add(handleOf(isText(node) ? paragraphTextRun(node)?.fragments[0] ?? node : node))
          continue
        }
        const observation = report(node)
        if (!observation || observation.rect.x + observation.rect.width <= 0 || observation.rect.y + observation.rect.height <= 0
          || observation.rect.x >= win.innerWidth || observation.rect.y >= win.innerHeight) continue
        if (candidates.has(observation.handle)) continue
        candidates.add(observation.handle)
        if (!confirmed.has(observation.handle)) reports.push(observation)
      }
      return reports
    })
    drawMarkers()
    if (multiple.size && !visualPreview.active) refreshMultiple()
    for (let start = 0; start < reports.length; start += HTML_PREVIEW_TARGET_MAX) {
      send({ event: 'edit-targets', scanId, targets: reports.slice(start, start + HTML_PREVIEW_TARGET_MAX) })
    }
  })
  const scheduleDiscovery = (invalidate = true, roots?: readonly Node[]) => {
    if (invalidate) {
      discoveryDirty = true
      if (!roots) { discoveryFull = true; dirtyRoots.clear() }
      else if (!discoveryFull) for (const root of roots) {
        if ([...dirtyRoots].some(previous => previous === root || previous.contains(root))) continue
        for (const previous of dirtyRoots) if (root.contains(previous)) dirtyRoots.delete(previous)
        dirtyRoots.add(root)
      }
    }
    if (!editMode || !visible) return
    if (invalidate) { confirmed.clear(); scanId = ''; drawMarkers() }
    if (discoveryFrame) return
    discoveryFrame = win.requestAnimationFrame(discoverTargets)
  }
  const stopFrameTargets = frameBridge.onTargets(message => {
    if (message.event === 'patch-mismatch') {
      win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId,
        handle: message.handle, ok: false }, '*')
      return
    }
    if (!editMode || !visible || !loadId) return
    if (message.event === 'selection' || message.event === 'gesture') { send(message); return }
    if (message.event === 'targets') send({ event: 'targets', targets: message.targets, ...(message.intent ? { intent: message.intent } : {}) })
    else {
      for (const target of message.targets) candidates.add(target.handle)
      send({ event: 'edit-targets', scanId, targets: message.targets })
    }
  })
  const previewMoves: PreviewTranslations = new WeakMap()
  const mutationRoots = (records: MutationRecord[]) => authoringMutationRoots(records, previewMoves)
  const pruneDisconnected = () => {
    // A node stays isConnected inside an old Document after frame navigation.
    // Retire only registered realms whose live parent chain no longer reaches
    // this preview; discovering new documents remains the active scan's job.
    const liveDocuments = new Set<Document>([doc]), pending = new Set(childDocuments.keys())
    let advanced = true
    while (advanced && pending.size) {
      advanced = false
      for (const document of pending) {
        const entry = childDocuments.get(document)!
        try {
          const frame = entry.view?.frameElement
          if (entry.view?.document === document && frame?.isConnected && liveDocuments.has(frame.ownerDocument)) {
            liveDocuments.add(document); pending.delete(document); advanced = true
          }
        } catch { /* Navigation outside the accessible realm retires this owner. */ }
      }
    }
    for (const document of pending) { const entry = childDocuments.get(document)!; detachChild(document, entry); childDocuments.delete(document) }
    for (const [handle, node] of nodes) if (!node.isConnected || !liveDocuments.has(node.ownerDocument!)) {
      nodes.delete(handle); candidates.delete(handle); confirmed.delete(handle)
      if (selected === handle) selected = null
    }
    for (const node of discoveredNodes) if (!node.isConnected || !liveDocuments.has(node.ownerDocument!)) forgetDiscovered(node)
  }
  let inspected: { element: Element; rect?: HtmlElementProbe['rect']; probes?: HtmlElementProbe[] } | undefined
  const retireInspection = () => {
    if (!inspected) return
    inspected = undefined
    send({ event: 'inspection-lost' })
  }
  // Follow the same live node through reflow and script-driven style changes.
  // Never pick a replacement by its old screen coordinates.
  const refreshLocation = (element: Element, previous: HtmlElementProbe['rect']) => {
    if (!element.isConnected || !authoring.visible(element)) return retireInspection()
    const { x, y, width, height } = element.getBoundingClientRect()
    if (x === previous.x && y === previous.y && width === previous.width && height === previous.height) return
    const rect = { x, y, width, height }
    inspected = { ...inspected, element, rect }
    send({ event: 'inspection-moved', rect })
  }
  // Refresh the passive chat reference when the original page navigates in
  // playback. Ignore animation style ticks and collapse related DOM writes.
  const pageHeading = 'h1,h2,h3,[role=heading]'
  const pageBoundary = 'main,section,article,nav,[role=tabpanel],[role=tab],[aria-current],' + pageHeading
  const pageChanged = (r: MutationRecord) => {
    if (r.type === 'characterData') return !!r.target.parentElement?.closest(pageHeading)
    const node = r.target as Element
    if (r.type === 'childList') return !!node.closest?.(pageHeading)
      || [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === Node.ELEMENT_NODE
        && ((n as Element).matches(pageBoundary) || (n as Element).querySelector(pageBoundary)))
    if (r.attributeName === 'style') return node.matches('section,article,[role=tabpanel]')
      && /display|visibility/i.test((r.oldValue ?? '') + node.getAttribute('style'))
    if (r.attributeName === 'class') return node.matches('section,article,[role=tabpanel],[role=tab],nav button')
    return ['aria-current', 'aria-selected', 'aria-hidden', 'hidden'].includes(r.attributeName!)
  }
  let pageFrame = 0
  const refreshPage = (records: MutationRecord[]) => {
    if (pageFrame || !visible || !loadId || !records.some(pageChanged)) return
    pageFrame = win.requestAnimationFrame(() => {
      pageFrame = 0
      if (visible && !disposed) win.parent.postMessage({ type: 'html-preview.inner-ready', loadId }, '*')
    })
  }
  // A region brush operates on a still photograph, even while the page runs.
  // Keep ordinary inspection live and drop only a photograph's obsolete hit.
  // Scripted selections and form autofill can switch CSS panels without
  // mutating attributes or firing events. Compare states, not field values.
  const formState = () => [':checked', ':invalid'].map(selector => [...doc.querySelectorAll(selector)])
  let regionPhoto: { id: string; states: Element[][] } | undefined
  const observer = new MutationObserver(records => {
    regionPhoto = undefined
    // Root classes and head styles (including a stylesheet's media switch)
    // can change the slide without a body edit. Only discover body changes.
    records = records.filter(record => doc.body?.contains(record.target))
    if (!records.length) return
    refreshPage(records)
    if (projection.active()) tracking.withoutTracking(() => projection.remount(records))
    // Keep the first value, even after several page switches. A script can
    // add a class to an existing section without creating a different page.
    for (const record of records) if (record.attributeName === 'class' && !tracking.sourceClasses.has(record.target))
      tracking.sourceClasses.set(record.target, record.oldValue ?? '')
    // A removed sibling can leave another identical label at its old index.
    for (const record of records) if (record.type === 'childList' && (record.removedNodes.length || record.nextSibling)
      && [...record.removedNodes, ...record.addedNodes].some(node => node.nodeType === Node.ELEMENT_NODE)) changedSiblings.add(record.target)
    const roots = mutationRoots(records)
    const target = inspected?.element
    if (target && (!target.isConnected || roots.some(root => root.contains(target) || target.contains(root)))) {
      const relayout = inspected?.rect && target.isConnected && records.every(record =>
        record.type === 'attributes' && ['style', 'width', 'height'].includes(record.attributeName!))
      if (!relayout) retireInspection()
    }
    if (roots.length) { pruneDisconnected(); scheduleDiscovery(true, roots); diagnostics.layoutChanged() }
  })
  observer.observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true })
  const onViewportChange = () => {
    regionPhoto = undefined
    viewportChanged = true
    if (!inspected?.rect) retireInspection()
    scheduleDiscovery(false)
  }
  win.addEventListener('scroll', onViewportChange, true)
  win.addEventListener('resize', onViewportChange)
  const onMetadata = (event: Event) => {
    if (selected && nodes.get(selected) === event.target) observeSelection()
  }
  doc.addEventListener('loadedmetadata', onMetadata, true)
  const pausedMedia = new Set<HTMLMediaElement>(), pausedAnimations = new Set<Animation>()
  const pauseControlledActivity = () => {
    for (const document of authoring.documents()) {
      for (const media of document.querySelectorAll<HTMLMediaElement>('video,audio')) if (!media.paused) { pausedMedia.add(media); media.pause() }
      for (const animation of document.getAnimations?.() ?? []) if (animation.playState === 'running') { pausedAnimations.add(animation); animation.pause() }
    }
  }
  let paragraphInput: { node: Text; resume(): void } | undefined
  let editingParagraph = false
  const suppressInputText = (node?: Text) => {
    if (paragraphInput?.node !== node) {
      paragraphInput?.resume()
      const run = node && paragraphTextRun(node)
      paragraphInput = node && run ? { node, resume: run.layout.pauseForInput() } : undefined
    }
    const parts = node && editingParagraph && textGroup(node)?.parts
    authoring.suppressText(node, parts ? parts.map(part => part.node) : undefined)
  }
  const setVisible = (value: boolean) => {
    if (visible === value) return
    regionPhoto = undefined
    visible = value
    diagnostics.setActive(value)
    authoring.setActive?.(value)
    frameBridge.setVisibility(value)
    if (!visible) { hovered = null; suppressInputText(); resetCursors(); drawMarkers() }
    else {
      const node = editingHandle && nodes.get(editingHandle)
      suppressInputText(isText(node) ? node : undefined)
      scheduleDiscovery()
    }
    if (!visible) pauseControlledActivity()
    else {
      for (const media of pausedMedia) if (media.isConnected) void media.play().catch(() => undefined)
      for (const animation of pausedAnimations) if (animation.playState === 'paused') animation.play()
      pausedMedia.clear(); pausedAnimations.clear()
    }
  }
  let pointerTarget: { handle: string; pointerId: number; document: Document; screenX: number; screenY: number; moved?: boolean } | undefined
  // A control may still be returning from its pressed state when the edit
  // receipt arrives. Measure the selected object again at its resting position.
  const onTransformEnd = (event: TransitionEvent) => {
    if (!visible || !editMode || !selected || pointerTarget || event.pseudoElement
      || !['transform', 'translate', 'rotate', 'scale'].includes(event.propertyName)) return
    const node = nodes.get(selected)
    if (node && isNode(event.target) && event.target.contains(node)) observeSelection()
  }
  const onActivity = (event: Event) => {
    if (event.type !== 'play') regionPhoto = undefined
    if (!visible) pauseControlledActivity()
  }
  doc.addEventListener('play', onActivity, true)
  doc.addEventListener('animationstart', onActivity, true)
  doc.addEventListener('transitionrun', onActivity, true)
  doc.addEventListener('transitionend', onTransformEnd, true)
  type PointerLocation = Pick<MouseEvent, 'target' | 'clientX' | 'clientY'>
  const pickTarget = (event: PointerLocation, intent: 'select' | 'edit' = 'select'): PreviewNode | null => {
    const document = isNode(event.target) ? event.target.ownerDocument ?? doc : doc
    const rootPoint = pointInRoot(document, { x: event.clientX, y: event.clientY })
    const observed = rootPoint && tracking.previewRead(() => authoring.hit(rootPoint.x, rootPoint.y, intent)?.node)
    // Hover, first press and capture-retargeted double clicks all consume the
    // same painted target, including decorations with pointer-events:none.
    if (wholeDrawing && selected && nodes.get(selected) === wholeDrawing && observed && wholeDrawing.contains(observed))
      return wholeDrawing
    return isPreviewNode(observed) ? observed : null
  }
  type PickLocation = PointerLocation & { type: string }
  const targetReportAt = (event: PickLocation) => tracking.previewRead(() => {
    const target = pickTarget(event, event.type === 'dblclick' ? 'edit' : 'select')
    if (isImage(target) || isDrawing(target)) return report(target, true)
    const text = target
    const value = text && report(text, true)
    const source = isNode(event.target) ? event.target.ownerDocument ?? doc : doc
    const point = text && frameFacts.pointInDocument(source, text.ownerDocument, event.clientX, event.clientY)
    const local = point && authoringCaretOffset(text!.ownerDocument, text, point.x, point.y)
    const run = text && paragraphTextRun(text)
    // The editor resolves a word boundary to the preceding word. At the
    // beginning of a right-hand fragment the pointer is already in the next.
    const part = value?.paragraph?.runs.find(part => part.handle === value.handle)
    const start = part?.start ?? run?.offset ?? 0
    const next = event.type === 'dblclick' && local === 0 && start ? 1 : 0
    const offset = local != null ? local + start + next : local
    if (value && offset !== null && offset !== undefined) value.selection = { anchor: offset, focus: offset, ...(event.type === 'dblclick' ? { word: true } : {}) }
    if (value && text) selectingText = { node: text, handle: value.handle, anchor: offset ?? 0 }
    return value
  })
  let selectingText: { node: Text; handle: string; anchor: number } | undefined
  let previewClick: MouseEvent | undefined
  const paragraphText = (element: Element) => {
    // Keep the original node and its full value, including text beside an image.
    let text: Text | undefined
    for (const child of element.childNodes) {
      if (!isText(child) || !child.data.trim()) continue
      const run = paragraphTextRun(child)
      if (run && run.fragments[0] !== child) continue
      if (text) return
      text = child
    }
    return text
  }
  const paragraphTarget = (element: Element) => {
    const text = paragraphText(element)
    if (text && authoring.visible(text)) return report(text, true) ?? undefined
  }
  // A model inspection never creates a persistent editor handle or changes the
  // user's active inspector. Return only the source evidence for this element.
  const probeKey = Symbol.for('guoling.preview.element-probe')
  const readProbe = (element: Element) => readAuthoring(() => {
    const probe = readHtmlElementProbe(doc, element, tracking.isRuntimeNode, win.getComputedStyle(element), undefined, tracking.markupOf)
    const text = probe.directText && paragraphText(element)
    const binding = text && authoring.describe(text)?.record.overrides.text === undefined && observed(text)
    const properties = ['click', 'dblclick', 'pointerdown', 'mousedown', 'input', 'change', 'keydown'].flatMap(type => {
      const handler = Reflect.get(element, 'on' + type)
      return typeof handler === 'function' ? [{ type, code: Function.prototype.toString.call(handler).slice(0, handlerSampleLength) }] : []
    })
    return { probe: text && binding ? { ...probe, ...binding, rawText: text.data } : probe,
      registrations: tracking.registrations(element), properties }
  })
  Object.defineProperty(win, probeKey, { configurable: true, value: readProbe })
  const inspect = (points: HtmlPointProbeRequest['points'], ancestors: boolean, layers = false, locate = false) => {
    if (ancestors) inspected = undefined
    return readAuthoring(() => probeHtmlElements(doc, points, ancestors, tracking.isRuntimeNode,
      typeof doc.elementsFromPoint === 'function' && doc.adoptedStyleSheets ? (x, y) => authoring.paintedElementAt(x, y) : undefined,
      elementPreview, element => {
        const markup = tracking.markupOf(element)
        if (markup && !inspected?.rect) inspected = { element }
        return markup
      }, paragraphTarget, layers, locate ? (element, rect) => {
        if (!authoring.visible(element)) return false
        inspected = { element, rect }
        return true
      } : undefined))
  }
  const currentHits = () => {
    if (multiple.size) return new Map(multiple)
    const result = new Map<Node, ObjectHit>()
    const node = selected ? nodes.get(selected) : inspected?.rect && inspected.element
    if (isPreviewNode(node) && node.isConnected)
      result.set(measureObject({ node }).owner, { node, probes: !selected ? inspected?.probes : undefined })
    return result
  }
  let lastObjects = ''
  const commitHits = (hits: Map<Node, ObjectHit>, refresh = false) => {
    const objects = readAuthoring(() => [...hits.values()].filter(hit => hit.node.isConnected && authoring.visible(hit.node))
      .map(hit => measureObject(hit)))
    if (objects.length > 1) {
      const values = tracking.previewRead(() => describeSelection(objects, handleOf, doc, listening))
      const stamp = JSON.stringify(values)
      if (refresh && stamp === lastObjects) return
      lastObjects = stamp
      multiple = new Map(objects.map(item => [item.owner, item]))
      selected = null; inspected = undefined
      send({ event: 'targets', targets: [], intent: 'select', objects: values })
    } else {
      multiple.clear()
      const one = objects[0]
      const value = one && !one.probes && report(one.node, true)
      selected = value ? value.handle : null
      inspected = one?.probes && one.node.nodeType === 1 ? { element: one.node as Element, rect: one.rect, probes: one.probes } : undefined
      send({ event: 'targets', targets: value ? [value] : [], intent: 'select', probes: one?.probes })
    }
    drawMarkers()
  }
  const refreshMultiple = () => commitHits(multiple, true)
  // On the first paint Chromium can deliver the press to the iframe element and
  // the release to the embedded page. Ask its authoring adapter what was hit.
  const pickAt = (event: PickLocation, native?: MouseEvent, additive = !!(native?.ctrlKey || native?.metaKey)) => {
    const { clientX, clientY } = event, edit = event.type === 'dblclick'
    if (edit && additive) return
    const base = additive ? currentHits() : new Map<Node, ObjectHit>()
    if (!edit) tracking.previewRead(() => authoring.refresh())
    const targetReport = targetReportAt(event)
    const hit = !targetReport && (!native || native.isTrusted) && (event.type === 'pointerdown' || edit)
      && isNode(event.target) && event.target.ownerDocument === doc && doc.elementFromPoint(clientX, clientY)
    if (frameBridge.pickFrameAt?.(hit instanceof win.HTMLIFrameElement ? hit : null, clientX, clientY, edit ? 'edit' : 'select')) return
    if (targetReport) { native?.preventDefault(); native?.stopImmediatePropagation() }
    const element = isNode(event.target) && event.target.nodeType === 1 ? event.target as Element : undefined
    const drawing = targetReport?.kind === 'image' && !targetReport.attributeName
    if (edit) {
      if (!targetReport) return
      multiple.clear()
      selected = targetReport.handle; drawMarkers()
      send({ event: 'targets', targets: [targetReport], intent: 'edit' })
      return
    }
    const probes = element?.ownerDocument === doc && (drawing || !targetReport || element.closest('button,a[href],[role="button"]'))
      ? inspect([{ x: clientX, y: clientY }], true, false, !targetReport) : []
    const generated = probes.some(probe => probe.markup && (probe.receiver || !targetReport))
    // A rendered location is enough for selection, never an inferred binding.
    const location = probes.some(probe => probe.renderedLocation)
    const node = targetReport ? nodes.get(targetReport.handle) : location && inspected?.element
    if (location && inspected) inspected.probes = probes
    // Start a marquee only away from a field or a control. A page backdrop
    // may itself be inspectable, so it must still allow a drag from blank space.
    if (!targetReport && !probes.some(probe => probe.receiver) && markerContent && native && event.type !== 'click')
      marquee = startMarquee(markerContent, { x: clientX, y: clientY }, visibleObjects, new Map(base))
    if (additive) {
      if (!isPreviewNode(node)) return
      const item = measureObject({ node, probes: location ? probes : undefined })
      if (!base.delete(item.owner)) base.set(item.owner, item)
      commitHits(base)
      return
    }
    multiple.clear()
    selected = targetReport?.handle ?? null
    drawMarkers()
    send({ event: 'targets', targets: targetReport ? [targetReport] : [], intent: 'select', ...(generated || location || drawing && probes.length ? { probes } : {}) })
    if (targetReport?.geometry && targetReport.authoring) return targetReport.handle
  }
  const onClick = (event: MouseEvent) => {
    if (turning && event.target === turning && !event.isTrusted) return
    if (!visible || !loadId || event.button !== 0) return
    if (!editMode) { previewClick = event.detail === 2 ? event : undefined; return }
    return pickAt(event, event)
  }
  const onDoubleClick = (event: MouseEvent) => {
    if (!visible || !loadId || !editMode || event.button !== 0) return
    pickAt(event, event)
  }
  const onPreviewDoubleClick = (event: MouseEvent) => {
    if (!visible || !loadId || editMode || event.button !== 0 || !previewTextGesture(event)
      || tracking.receivedGesture(event) || previewClick && previewClick.target === event.target && tracking.receivedGesture(previewClick)) return
    const target = targetReportAt(event)
    if (target?.kind === 'text') send({ event: 'targets', targets: [target], intent: 'edit' })
  }
  inputOptions.editing = event => !(turning && (!event || event.target === turning && !event.isTrusted)) &&
    inputWindow.__cwHtmlPreviewInputOwner === inputOptions && !disposed && visible && Boolean(loadId) && editMode
  inputOptions.select = (_point, event) => onClick(event as MouseEvent)
  inputOptions.edit = (_point, event) => onDoubleClick(event as MouseEvent)
  const contentEditing: NonNullable<PreviewInputOwner['options']['contentEditing']> = (point, event) => {
    const node = editingHandle ? nodes.get(editingHandle) : undefined
    return Boolean(node && pickTarget({ target: event.target, clientX: point.x, clientY: point.y }, 'edit') === node)
  }
  inputOptions.contentEditing = contentEditing
  const extendSelection = (point: { x: number; y: number }) => tracking.previewRead(() => {
    if (!selectingText || !editMode || !visible) return
    const origin = selectingText.node
    const hit = origin.ownerDocument.caretRangeFromPoint?.(point.x, point.y)?.startContainer
    const group = textGroup(origin)
    const node = hit && isText(hit) && (group?.parts.some(part => part.node === hit) || paragraphTextRun(origin)?.fragments.includes(hit)) ? hit : origin
    const local = authoringCaretOffset(node.ownerDocument, node, point.x, point.y)
    const focus = local === undefined ? undefined : local + (group?.parts.find(part => part.node === node)?.start ?? paragraphTextRun(node)?.offset ?? 0)
    if (focus !== undefined) send({ event: 'selection', handle: selectingText.handle, anchor: selectingText.anchor, focus })
  })
  inputOptions.extend = extendSelection
  const frameFacts = createAuthoringFrameGeometry()
  const pointInRoot = (document: Document, point: { x: number; y: number }) => {
    let current = point, owner = document
    while (owner !== doc) {
      const frame = owner.defaultView?.frameElement as HTMLIFrameElement | null, matrix = frame && frameFacts.frameMatrix(frame)
      if (!matrix || !frame) return
      current = { x: matrix[0] * current.x + matrix[2] * current.y + matrix[4], y: matrix[1] * current.x + matrix[3] * current.y + matrix[5] }
      owner = frame.ownerDocument
    }
    return current
  }
  const gesture: NonNullable<PreviewInputOwner['options']['gesture']> = (point, event, phase, dragHandle) => {
    if (marquee && phase !== 'start') {
      const hits = marquee(point, phase)
      if (phase !== 'update') marquee = undefined
      if (hits && phase === 'end') commitHits(hits)
      return
    }
    if (phase === 'start') {
      pointerTarget = dragHandle && dragHandle === selected && nodes.get(dragHandle)?.isConnected && isNode(event.target)
        ? { handle: dragHandle, pointerId: (event as PointerEvent).pointerId ?? 0, document: event.target.ownerDocument ?? doc,
          screenX: (event as MouseEvent).screenX, screenY: (event as MouseEvent).screenY } : undefined
    }
    const current = pointerTarget
    if (!current) return
    // Opening the page strip or a tool can move the iframe under a stationary
    // pointer between down and up. This remains a click, including on double-click.
    if (!current.moved && (phase === 'update' || phase === 'end')) {
      const mouse = event as MouseEvent
      if (Math.hypot(mouse.screenX - current.screenX, mouse.screenY - current.screenY) < 3) {
        if (phase === 'update') return
        phase = 'cancel'
      } else current.moved = true
    }
    const rootPoint = pointInRoot(current.document, point)
    const canvas = phase === 'start' && current.document === doc && nodes.get(current.handle)
    const rows = canvas instanceof win.HTMLCanvasElement
      ? (win as Window & { __glxCanvas?: ReturnType<typeof canvasRowObserver> }).__glxCanvas : undefined
    const canvasRow = rows && canvas instanceof win.HTMLCanvasElement && rows.lookup(canvas, point.x, point.y)
    if (rootPoint) send({ event: 'gesture', phase, handle: current.handle, pointerId: current.pointerId,
      ...(canvasRow && { canvasRow }),
      x: rootPoint.x, y: rootPoint.y, shift: (event as MouseEvent).shiftKey === true, alt: (event as MouseEvent).altKey === true })
    if (phase === 'end' || phase === 'cancel') pointerTarget = undefined
  }
  inputOptions.gesture = gesture
  // In playback the program receives the press first. Only take a real drag
  // of ordinary text, leaving clicks, double clicks and live controls alone.
  let previewPress: { down: PointerEvent; mouse?: MouseEvent; node: Text; started: boolean } | undefined
  const finishPreviewDrag = (up?: PointerEvent) => {
    const press = previewPress
    previewPress = undefined
    if (!press?.started) return
    const event = up ?? press.down
    gesture({ x: event.clientX, y: event.clientY }, event, up ? 'end' : 'cancel')
    if (doc.documentElement.hasPointerCapture(event.pointerId)) doc.documentElement.releasePointerCapture(event.pointerId)
  }
  const previewInput = new AbortController()
  const previewOptions = { signal: previewInput.signal }
  win.addEventListener('pointerdown', event => {
    if (!event.isTrusted || !event.isPrimary) return
    finishPreviewDrag()
    if (!visible || !loadId || editMode || editingHandle || event.button !== 0 || event.pointerType !== 'mouse'
      || !previewTextGesture(event) || tracking.receivedGesture(event)) return
    const node = pickTarget(event)
    if (!isText(node) || !tracking.previewRead(() => editableText(node)) || tracking.isRuntimeNode(node)) return
    const range = win.getSelection()
    if (range && !range.isCollapsed && range.containsNode(node, true)) return
    previewPress = { down: event, node, started: false }
  }, previewOptions)
  win.addEventListener('mousedown', event => {
    if (previewPress && event.isTrusted && event.button === 0 && event.detail === 1) previewPress.mouse = event
  }, previewOptions)
  win.addEventListener('pointermove', event => {
    const press = previewPress
    if (!press || !event.isTrusted || event.pointerId !== press.down.pointerId) return
    if (!(event.buttons & 1)) { finishPreviewDrag(); return }
    if (!press.started) {
      const { down, mouse, node } = press
      if (!mouse || down.defaultPrevented || mouse.defaultPrevented || tracking.receivedGesture(mouse)
        || event.defaultPrevented || editingHandle || tracking.isRuntimeNode(node)) { finishPreviewDrag(); return }
      if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 3) return
      const target = report(node, true)
      if (!target?.authoring || !target.geometry || target.geometry.control) { finishPreviewDrag(); return }
      press.started = true
      doc.documentElement.setPointerCapture(event.pointerId)
      win.getSelection()?.removeAllRanges()
      selected = target.handle
      send({ event: 'targets', targets: [target], intent: 'select' })
      gesture({ x: down.clientX, y: down.clientY }, down, 'start', target.handle)
    }
    gesture({ x: event.clientX, y: event.clientY }, event, 'update')
  }, previewOptions)
  const endPreviewPress = (event: PointerEvent) => {
    if (!event.isTrusted || previewPress?.down.pointerId !== event.pointerId) return
    if (event.type === 'gotpointercapture' && previewPress.started) return
    finishPreviewDrag(event.type === 'pointerup' ? event : undefined)
  }
  for (const name of ['pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture'] as const)
    win.addEventListener(name, endPreviewPress, { ...previewOptions, capture: true })
  win.addEventListener('keydown', event => { if (event.key === 'Escape') finishPreviewDrag() }, previewOptions)
  const onPointerMove = (event: PointerLocation) => {
    if (!editMode || !visible) return
    const document = isNode(event.target) ? event.target.ownerDocument : null
    // Hit testing and the cursor describe the same instant. Release the
    // shared lookup before touching the page or handling another move.
    const { handle, movable } = readAuthoring(() => {
      const target = pickTarget(event, editingHandle ? 'edit' : 'select')
      const handle = target ? isDrawing(target) ? handleOf(target)
        : handles.get(isText(target) ? paragraphTextRun(target)?.fragments[0] ?? target : target) ?? null : null
      return { handle, movable: document && target && handle !== editingHandle && !!authoring.geometry(target) }
    })
    if (document) setCursor(document, movable ? 'move' : handle && handle === editingHandle ? 'text' : 'default')
    const next = handle && (candidates.has(handle) || isDrawing(nodes.get(handle))) ? handle : null
    if (hovered !== next) { hovered = next; drawMarkers() }
  }
  inputOptions.hover = point => {
    const target = doc.elementFromPoint?.(point.x, point.y)
    if (target) onPointerMove({ target, clientX: point.x, clientY: point.y })
  }
  const onPointerLeave = () => { resetCursors(); if (hovered) { hovered = null; drawMarkers() } }
  type ChildDocument = { root: Element; observer: MutationObserver; view: Window | null; inputOwner: PreviewInputOwner['options'] }
  const childDocuments = new Map<Document, ChildDocument>()
  const childLoaded = (event: Event) => {
    regionPhoto = undefined
    if (isNode(event.target) && (event.target as Element).localName === 'iframe') {
      syncDocuments(); scheduleDiscovery()
      if (plan?.native) win.parent.postMessage({ type: 'html-preview.inner-ready', loadId }, '*')
    }
  }
  const detachChild = (document: Document, entry: ChildDocument) => {
    entry.observer.disconnect()
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('dblclick', onDoubleClick, true)
    document.removeEventListener('mousemove', onPointerMove, true)
    document.removeEventListener('scroll', onViewportChange, true)
    document.removeEventListener('load', childLoaded, true)
    document.removeEventListener('play', onActivity, true)
    document.removeEventListener('animationstart', onActivity, true)
    document.removeEventListener('transitionrun', onActivity, true)
    document.removeEventListener('transitionend', onTransformEnd, true)
    try {
      entry.view?.removeEventListener('resize', onViewportChange)
      const child = entry.view as (Window & { __cwHtmlPreviewInputOwner?: PreviewInputOwner['options'] }) | null
      if (child?.__cwHtmlPreviewInputOwner === entry.inputOwner) Reflect.deleteProperty(child, '__cwHtmlPreviewInputOwner')
    } catch { /* A navigated WindowProxy no longer grants access to the retired realm. */ }
  }
  syncDocuments = () => {
    const current = new Set(authoring.documents())
    for (const node of discoveredNodes) if (!node.isConnected || !current.has(node.ownerDocument!)) forgetDiscovered(node)
    for (const [document, entry] of childDocuments) if (!current.has(document) || entry.root !== document.documentElement) { detachChild(document, entry); childDocuments.delete(document) }
    for (const document of current) {
      if (document === doc || childDocuments.has(document) || !document.documentElement) continue
      const view = document.defaultView
      const Observer = (view as Window & typeof globalThis | null)?.MutationObserver
      if (!Observer) continue
      const observer = new Observer(records => {
        if (plan?.native) refreshPage(records)
        const roots = mutationRoots(records)
        if (roots.length) { pruneDisconnected(); scheduleDiscovery(true, roots) }
      })
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true })
      const inputOwner: PreviewInputOwner['options'] = { editing: () => !disposed && visible && editMode,
        select: (_point, event) => onClick(event as MouseEvent), edit: (_point, event) => onDoubleClick(event as MouseEvent),
        contentEditing, extend: extendSelection, gesture }
      inputOwner.hover = point => {
        const target = document.elementFromPoint?.(point.x, point.y)
        if (target) onPointerMove({ target, clientX: point.x, clientY: point.y })
      }
      if (view) Object.defineProperty(view, '__cwHtmlPreviewInputOwner', { configurable: true, value: inputOwner })
      childDocuments.set(document, { root: document.documentElement, observer, view, inputOwner })
      document.addEventListener('click', onClick, true)
      document.addEventListener('dblclick', onDoubleClick, true)
      document.addEventListener('mousemove', onPointerMove, true)
      document.addEventListener('scroll', onViewportChange, true)
      document.addEventListener('load', childLoaded, true)
      document.addEventListener('play', onActivity, true)
      document.addEventListener('animationstart', onActivity, true)
      document.addEventListener('transitionrun', onActivity, true)
      document.addEventListener('transitionend', onTransformEnd, true)
      view?.addEventListener('resize', onViewportChange)
    }
    for (const [handle, node] of nodes) if (!node.isConnected || !current.has(node.ownerDocument!)) {
      nodes.delete(handle); candidates.delete(handle); confirmed.delete(handle)
      if (selected === handle) selected = null
    }
  }
  syncDocuments()
  doc.addEventListener('load', childLoaded, true)
  const elementPreview = createElementPreview(animation => {
    if (visible) animation.play()
    else pausedAnimations.add(animation)
  })
  // Chromium keeps a native drag that entered this frame here through drop.
  // Let the page's own drop controls handle their input first.
  const imageFileDrag = (event: DragEvent) => {
    const transfer = event.dataTransfer
    if (!visible || !event.isTrusted || !transfer?.types.includes('Files')) return
    if (event.type === 'dragleave') { send({ event: 'image-file-drag', point: null }); return }
    if (event.defaultPrevented || event.target instanceof Element && event.target.closest('input,textarea,[contenteditable]')
      || ![...transfer.items].some(item => item.kind === 'file' && item.type.startsWith('image/'))) return
    event.preventDefault()
    transfer.dropEffect = 'copy'
    const point = { x: event.clientX, y: event.clientY }
    if (event.type === 'drop') {
      send({ event: 'image-file-drag', point, file: transfer.files.length === 1 ? transfer.files[0] : null })
    } else send({ event: 'image-file-drag', point })
  }
  win.addEventListener('dragover', imageFileDrag)
  win.addEventListener('dragleave', imageFileDrag)
  win.addEventListener('drop', imageFileDrag)
  // Do not start an OS drag from a sandboxed frame. Chromium can leave
  // input captured in that frame after the drop moves the original node.
  let imagePress: number | undefined
  const dragImage = (event: PointerEvent) => {
    const target = event.target
    if (!event.isTrusted || !visible || editMode || !isImage(target) || event.button !== 0 || !event.isPrimary
      || !target.getAttribute('src')?.startsWith('data:image/')
      || target.closest('a,button,[role="button"],[draggable],[contenteditable]') || event.defaultPrevented) return
    const floating = paragraphFloat(target)
    if (!floating && target.style.position !== 'absolute' && !target.style.cssFloat) return
    const { clientX: x, clientY: y } = event
    const image = inspect([{ x, y }], false)[0]
    const inlineKey = target.getAttribute('data-cw-inline-image')
    if (!image || image.dynamic && !inlineKey || image.path.at(-1)?.name !== 'img') return
    const parent = target.parentElement
    if (inlineKey && parent?.localName === 'p') {
      // An empty drop point has no text of its own. Capture the actual owner
      // and the projected top-left of an image at its local (0, 0).
      const matrix = frameFacts.viewportLinearMatrix(parent)
      if (matrix) {
        const rect = parent.getBoundingClientRect()
        const bounds = frameFacts.transformRect({ x: 0, y: 0, width: parent.offsetWidth, height: parent.offsetHeight }, matrix)
        const origin = frameFacts.transformRect({ x: parent.clientLeft, y: parent.clientTop, width: target.offsetWidth, height: target.offsetHeight }, matrix)
        matrix[4] = rect.x - bounds.x + origin.x
        matrix[5] = rect.y - bounds.y + origin.y
        image.drag = { authorKey: inlineKey, parentToViewport: matrix }
        image.textTarget = paragraphTarget(parent)
      }
    }
    event.preventDefault()
    imagePress = event.pointerId
    send({ event: 'image-drag', origin: { x, y, image, pointerId: event.pointerId,
      ...(inlineKey && { inlineKey }), ...(floating && { paragraphFloat: true }) } })
  }
  const endImageDrag = (event: PointerEvent) => {
    if (imagePress !== event.pointerId || !event.isTrusted) return
    imagePress = undefined
    send({ event: 'image-drag', origin: null, cancelled: event.type === 'pointercancel' })
  }
  win.addEventListener('pointerdown', dragImage)
  win.addEventListener('pointerup', endImageDrag)
  win.addEventListener('pointercancel', endImageDrag)
  const previewGeometry = (key: string, geometry: ComponentAuthorGeometry | null) => {
    if (elementPreview.preview(key, geometry)) return false
    tracking.withoutTracking(() => authoring.previewGeometry(key, geometry, previewMoves))
    frameBridge.previewGeometry(key, geometry)
    return true
  }
  const onMessage = (event: MessageEvent<Command>) => tracking.previewRead(() => {
    if (event.source !== win.parent || !event.data || typeof event.data !== 'object') return
    const message = event.data
    if (message.type === 'html-preview.init') {
      if (!message.leaseId || !message.loadId || leaseId) return
      leaseId = message.leaseId
      loadId = message.loadId
      send({ event: 'ready', sectionCount: pagination.pageCount, sectionsAmbiguous: indexed.sectionsAmbiguous })
      diagnostics.connect(messages => send({ event: 'diagnostics', messages }))
      return
    }
    if (!loadId || message.loadId !== loadId) return
    if (message.type === 'html-preview.visual-preview') {
      if (editMode && visible || !message.edits) tracking.withoutTracking(() => visualPreview.show(message.edits))
      return
    }
    if (message.type === 'html-preview.edit-mode' || message.type === 'html-preview.visibility' && !message.active)
      clearVisualPreview()
    if (message.type === 'html-preview.inner') {
      const port = event.ports[0]
      if (!port) return
      if (!visible || !editMode && (!message.context || message.target)) return port.postMessage(false)
      try {
        if (plan?.native) {
          const child = nativePage()
          if (!child) return port.postMessage(false)
          child.postMessage({ type: 'html-preview.native-pages', target: message.target, context: message.context, editMode }, '*', [port])
        } else if (!message.target) port.postMessage(readAuthoring(() => {
          const items = pages.read()
          return message.context ? { items: editMode ? items : [], page: htmlPageContext(doc, items) } : items
        }))
        else Promise.resolve(pages.locate(message.target)).then(ok => {
          if (ok) scheduleDiscovery()
          port.postMessage(ok)
        }, () => port.postMessage(false))
      } catch { port.postMessage(false) }
      return
    }
    if (message.type === 'html-preview.writer') {
      if ('patch' in message) {
        const { writer, record, field, before, after } = message.patch
        const verify = view.__guolingText?.patch?.(writer, record, field, before, after)
        if (verify) win.requestAnimationFrame(() => event.ports[0]?.postMessage(verify()))
        else event.ports[0]?.postMessage(false)
        return
      }
      const node = nodes.get(message.handle)
      const hit = isText(node) && node.isConnected && report(node, true)
      event.ports[0]?.postMessage(hit && hit.observedText ? { value: hit.rawText, writer: hit.observedText } : null)
      return
    }
    if (message.type === 'html-preview.animation') {
      const value = visible || message.action === 'resume' ? elementPreview.control(message) : undefined
      event.ports[0]?.postMessage(value)
      return
    }
    if (message.type === 'html-preview.scroll' && visible) {
      const { x, y, dx, dy } = message
      if (![x, y, dx, dy].every(Number.isFinite)) return
      // The picker owns pointer hits. Scroll the paper under it without
      // synthesizing a click or dispatching untrusted input to the page.
      for (let el = doc.elementFromPoint(x, y); el && el !== doc.scrollingElement; el = el.parentElement) {
        const style = win.getComputedStyle(el)
        const horizontal = dx && el.scrollWidth > el.clientWidth && /auto|scroll/.test(style.overflowX)
        const vertical = dy && el.scrollHeight > el.clientHeight && /auto|scroll/.test(style.overflowY)
        if (!horizontal && !vertical) continue
        const { scrollTop, scrollLeft } = el
        el.scrollBy({ left: horizontal ? dx : 0, top: vertical ? dy : 0, behavior: 'instant' })
        if (el.scrollTop !== scrollTop || el.scrollLeft !== scrollLeft
          || vertical && style.overscrollBehaviorY !== 'auto' || horizontal && style.overscrollBehaviorX !== 'auto') return
      }
      win.scrollBy({ left: dx, top: dy, behavior: 'instant' })
      return
    }
    if (message.type === 'html-preview.styles') {
      clearVisualPreview()
      // Restore the exact pre-gesture style for comparison and apply the
      // committed style in this same task, with no intermediate paint.
      if (typeof message.previewKey === 'string') previewGeometry(message.previewKey, null)
      const updates = new Map<HTMLStyleElement, string>()
      const sheets = Array.from(doc.querySelectorAll<HTMLStyleElement>('style'))
      const reject = () => event.ports[0]?.postMessage(false)
      for (const style of message.styles) {
        const matches = sheets.filter(node => node.getAttribute('data-vite-dev-id') === style.id)
        if (matches.length !== 1) return reject()
        updates.set(matches[0]!, style.css)
      }
      const elements = new Map<Element, string | null>()
      let liveSheet: { node: HTMLStyleElement; css: string } | undefined
      for (const patch of message.inline ?? []) {
        if ('domPath' in patch) {
          let owner = doc
          for (const path of patch.framePaths ?? []) {
            const frame = sourceElement(path, true, owner)
            if (frame?.localName !== 'iframe' || !frame.hasAttribute('srcdoc')) return reject()
            const child = (frame as HTMLIFrameElement).contentDocument
            if (!child) return reject()
            owner = child
          }
          const node = sourceElement(patch.domPath, true, owner)
          if (!node || tracking.isRuntimeNode(node) || node.getAttribute('style') !== (patch.attributes.style ?? null)
            || Object.entries(patch.attributes).some(([name, value]) => node.getAttribute(name) !== value)) return reject()
          elements.set(node, patch.style)
          continue
        }
        const { expected, css } = patch
        if (patch.live) {
          const node = sheets.find(item => item.id === 'gl-live-style')
          if ((node?.textContent ?? '') !== expected) return reject()
          liveSheet = { node: node ?? doc.createElement('style'), css }
          continue
        }
        const matches = sheets.filter(node => !node.hasAttribute('data-vite-dev-id') && node.textContent === expected)
        const node = matches[0]
        if (matches.length !== 1 || !node?.sheet || node.sheet.disabled || tracking.isRuntimeNode(node)
          || Array.from(node.childNodes).some(child => tracking.isRuntimeNode(child))) return reject()
        // CSSOM edits can change live rules without changing a single source character.
        const original = new CSSStyleSheet()
        original.replaceSync(expected)
        const rules = node.sheet.cssRules
        if (rules.length !== original.cssRules.length
          || Array.from(rules).some((rule, i) => rule.cssText !== original.cssRules[i]?.cssText)) return reject()
        updates.set(node, css)
      }
      tracking.withoutTracking(() => {
        if (liveSheet) {
          const { node, css } = liveSheet
          if (!css) node.remove()
          else {
            node.id = 'gl-live-style'
            node.textContent = css
            if (!node.isConnected) (doc.head ?? doc.documentElement).prepend(node)
            scopeLiveStyles(Object.assign(node, { glRead: tracking.previewRead }), liveReactRecord)
          }
        }
        for (const [node, css] of updates) node.textContent = css
        for (const [node, style] of elements) {
          const running = new Set(node.getAnimations?.())
          if (style === null) node.removeAttribute('style')
          else node.setAttribute('style', style)
          // A committed move must replace the drag preview immediately.
          // Keep existing motion, including hover and author-paused animations.
          for (const item of node.getAnimations?.() ?? []) {
            if (!running.has(item) && 'transitionProperty' in item
              && /^(left|top|right|bottom|translate|scale|rotate|width|height)$/.test(String(item.transitionProperty))) item.cancel()
          }
        }
      })
      if (liveSheet && editMode) {
        if (multiple.size) refreshMultiple()
        else observeSelection()
      }
      event.ports[0]?.postMessage(true)
      return
    }
    if (message.type === 'html-preview.pick' && editMode && visible) {
      const { x, y, intent } = message
      if (intent === 'marquee') {
        if ([x, y, message.width, message.height].every(Number.isFinite))
          commitHits(insideMarquee(visibleObjects, message, message.additive ? currentHits() : new Map()))
        return
      }
      if ((intent !== 'select' && intent !== 'edit') || !Number.isFinite(x) || !Number.isFinite(y)) return
      const target = doc.elementFromPoint(x, y)
      if (target) pickAt({ target, clientX: x, clientY: y, type: intent === 'edit' ? 'dblclick' : 'pointerdown' }, undefined, message.additive)
      return
    }
    if (message.type === 'html-preview.inspect-points' && visible) {
      if (typeof message.requestId !== 'string' || !Array.isArray(message.points) || message.points.length > HTML_PREVIEW_TARGET_MAX) return
      if (message.regionPhoto) {
        if (message.startPhoto && !message.points.length) regionPhoto = { id: message.regionPhoto, states: formState() }
        else if (regionPhoto?.id === message.regionPhoto) {
          const current = formState()
          if (regionPhoto.states.some((nodes, i) => nodes.length !== current[i].length || nodes.some((node, j) => node !== current[i][j])))
            regionPhoto = undefined
        }
        // CSS and Web Animations can move another layer under the brush without a DOM write.
        if (regionPhoto && doc.getAnimations?.().some(animation => animation.playState === 'running')) regionPhoto = undefined
      }
      const probes = !message.points.length || message.regionPhoto && message.regionPhoto !== regionPhoto?.id
        ? [] : inspect(message.points, message.includeAncestors === true, message.includeLayers === true)
      send({ event: 'element-probes', requestId: message.requestId, probes })
      return
    }
    if (message.type === 'html-preview.place-image') {
      tracking.withoutTracking(() => {
        if (!patchPlacedImage(doc, message.patch)) {
          win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId, ok: false }, '*')
          return
        }
        authoring.refresh()
        placeholders.refresh()
        scheduleDiscovery()
      })
      return
    }
    if (message.type === 'html-preview.select-source' && visible) {
      const element = sourceElement(message.domPath)
      if (!element) return
      element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      if (!editMode) return
      let node: PreviewNode | undefined
      if (message.kind === 'image' && (isImage(element) || isDrawing(element) && authoring.describe(element))) node = element
      else if (message.kind === null && element.localName === 'button') {
        // Use the caption that already owns the button frame. Do not fire its action.
        const walker = doc.createTreeWalker(element, 4 /* SHOW_TEXT */)
        for (let child = walker.nextNode(); child; child = walker.nextNode()) {
          if (!isText(child) || !editableText(child)) continue
          const geometry = authoring.geometry(child)
          if (geometry?.control || geometry?.textBlock?.runIndex === 0) { node = child; break }
        }
      }
      else if (message.kind === 'text' && typeof message.expectedText === 'string') {
        const matching = [...element.childNodes].filter((node): node is Text => {
          if (!isText(node) || !editableText(node)) return false
          const run = paragraphTextRun(node)
          return run ? run.fragments[0] === node && run.text === message.expectedText : node.data === message.expectedText
        })
        if (matching.length === 1) node = matching[0]
      }
      const value = node && report(node, true)
      wholeDrawing = value && element.localName === 'svg' ? element as SVGSVGElement : undefined
      if (value) { selected = value.handle; drawMarkers(); send({ event: 'targets', targets: [value] }) }
      return
    }
    if (message.type === 'html-preview.card-targets') {
      if (!Array.isArray(message.authorKeys) || message.authorKeys.length > HTML_PREVIEW_TARGET_MAX || message.authorKeys.some(key => typeof key !== 'string' || !key)) return
      cardAuthorKeys = message.authorKeys
      readAuthoring(() => {
        const resume = message.sourceText
        if (resume && cardAuthorKeys.includes(resume.key)) {
          const record = componentAuthorRecordSchema.safeParse(resume.record)
          const node = record.success && authoring.resumeSourceText?.(resume.key, record.data,
            text => text.parentNode?.childNodes.length === 1 && !tracking.isRuntimeNode(text))
          if (node) handleOf(node)
        }
        cardReports()
      })
      return
    }
    if (message.type === 'html-preview.select-author' && typeof message.authorKey === 'string' && editMode && visible) {
      const node = [...nodes.values()].find(node => authoring.describe(node)?.authorKey === message.authorKey)
      const value = isPreviewNode(node) ? report(node, true) : null
      if (value) { selected = value.handle; drawMarkers(); send({ event: 'targets', targets: [value] }) }
      return
    }
    if (message.type === 'html-preview.authoring-preview') {
      if (typeof message.authorKey !== 'string' || message.geometry !== null && !previewGeometrySchema.safeParse(message.geometry).success) return
      if (previewGeometry(message.authorKey, message.geometry)) drawMarkers(event.ports[0])
      return
    }
    if (message.type === 'html-preview.authoring-records') {
      const parsed = componentAuthorRecordsSchema.safeParse(message.records)
      if (!parsed.success) return
      authorWindow.__cwHtmlAuthoringRecords = parsed.data
      frameBridge.setRecords(parsed.data)
      tracking.withoutTracking(() => authoring.refresh())
      scheduleDiscovery()
      return
    }
    if (message.type === 'html-preview.visibility' && typeof message.active === 'boolean') {
      if (!message.active) finishPreviewDrag()
      setVisible(message.active)
      return
    }
    if (message.type === 'html-preview.edit-mode' && typeof message.enabled === 'boolean'
      && typeof message.requestId === 'string' && message.requestId.length > 0 && message.requestId.length <= 256) {
      const previousMode = editMode
      const previousLocateOnly = locateOnly
      try {
        finishPreviewDrag()
        editMode = message.enabled
        locateOnly = message.locateOnly === true
        measuredRevision = message.revision
        if (!editMode) { resetCursors(); restorePage() }
        suppressInputText()
        multiple.clear(); marquee?.({ x: 0, y: 0 }, 'cancel'); marquee = undefined
        selected = null; editingHandle = null; hovered = null; confirmed.clear()
        if (editMode) discoverTargets()
        else { scanId = ''; if (discoveryFrame) win.cancelAnimationFrame(discoveryFrame); discoveryFrame = 0; drawMarkers() }
        frameBridge.setEditMode(editMode, locateOnly)
        send({ event: 'edit-mode-ready', requestId: message.requestId, enabled: editMode })
      } catch (error) {
        editMode = previousMode
        locateOnly = previousLocateOnly
        try { frameBridge.setEditMode(previousMode, previousLocateOnly) } catch { /* Report the original preparation failure, not a second rollback error. */ }
        send({ event: 'edit-mode-error', requestId: message.requestId, enabled: message.enabled,
          message: error instanceof Error ? error.message : '预览编辑未能准备完成，可重试或在源码中继续。' })
      }
    }
    if (message.type === 'html-preview.refresh-targets') {
      measuredRevision = message.revision
      observeSelection()
      scheduleDiscovery()
    }
    if (message.type === 'html-preview.confirm-targets' && editMode && message.scanId === scanId && Array.isArray(message.handles)) {
      for (const handle of message.handles) if (candidates.has(handle)) confirmed.add(handle)
      frameBridge.confirm(message.handles, scanId)
      drawMarkers()
    }
    if (message.type === 'html-preview.selection' && (editMode || editingHandle || message.editing)) {
      if (!message.multiple) multiple.clear()
      if (!message.located && inspected?.rect) inspected = undefined
      frameBridge.select(message.handle, message.editable, message.editing === true)
      selected = typeof message.handle === 'string' && nodes.has(message.handle) ? message.handle : null
      if (!selected || nodes.get(selected) !== wholeDrawing) wholeDrawing = undefined
      if (!selected) hovered = null
      editingHandle = message.editing === true ? message.handle : null
      editingParagraph = message.paragraph === true
      if (selected && !message.editable) confirmed.delete(selected)
      else if (selected) confirmed.add(selected)
      const selectedNode = selected && message.editable && message.editing === true ? nodes.get(selected) : undefined
      if (!editMode && isText(selectedNode)) selectedNode.ownerDocument.getSelection()?.removeAllRanges()
      tracking.withoutTracking(() => suppressInputText(isText(selectedNode) ? selectedNode : undefined))
      drawMarkers()
    }
    if (message.type === 'html-preview.navigate' && Number.isSafeInteger(message.index)) pagination.navigate(message.index)
    if (message.type === 'html-preview.restore' && Number.isSafeInteger(message.index) && Number.isFinite(message.scroll)) {
      pagination.restore({ pageIndex: message.index, perPageScroll: Math.max(0, message.scroll) })
    }
    if (message.type === 'html-preview.patch' && typeof message.value === 'string') {
      if (message.liveStyle) {
        const remote = message.handle && frameBridge.isRemoteHandle(message.handle)
        if (message.previewKey && !remote) previewGeometry(message.previewKey, null)
        frameBridge.projectStyle?.(message.liveStyle, message.handle, remote ? message.previewKey : undefined)
        if (!message.live) return
      }
      if (message.format) {
        const format = message.format
        if (format.frame) { frameBridge.projectFormat?.(format); return }
        let styled: Text | null | undefined
        tracking.withoutTracking(() => { styled = projection.applyFormat(format) })
        if (styled === null) return
        const value = styled && report(styled, true)
        if (!value) {
          win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId,
            handle: message.handle, ok: false }, '*')
          return
        }
        if (selected === message.handle || !selected) {
          selected = value.handle
          send({ event: 'targets', targets: [value], intent: 'select' })
        }
        scheduleDiscovery()
        return
      }
      if (message.live?.restore && !message.live.frame && projection.legacyReader()) {
        win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId,
          handle: message.handle, ok: false }, '*')
        return
      }
      if (message.live?.frame) {
        // The parent owns handles for same-origin children. Check a still
        // connected hit before its change enters the child replay history.
        const hit = message.handle && nodes.get(message.handle)
        if (hit && hit.isConnected && hit.ownerDocument) {
          const local = createHtmlProjection(hit.ownerDocument)
          const value = isImage(hit) ? hit.getAttribute('src') : hit.nodeValue
          if (hit.ownerDocument === doc || local.find(message.live) !== hit
            || value !== message.expected && value !== message.value || message.live.restore && local.legacyReader()) {
            win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId,
              handle: message.handle, ok: false }, '*')
            return
          }
        }
        frameBridge.project?.(message.live, message.expected, message.value, message.handle)
        return
      }
      if (message.handle && frameBridge.isRemoteHandle(message.handle) && message.authoringRecords) {
        const parsed = componentAuthorRecordsSchema.safeParse(message.authoringRecords)
        if (!parsed.success) return
        authorWindow.__cwHtmlAuthoringRecords = parsed.data
        frameBridge.setRecords(parsed.data)
        return
      }
      const node = patchNode(message)
      if (message.video) {
        if (!node?.isConnected || node.nodeName !== 'VIDEO' ||
          videoOriginalSource(node as HTMLVideoElement).src !== message.expected) {
          win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId,
            handle: message.handle, ok: false }, '*')
          return
        }
        const video = node as HTMLVideoElement
        const attrs = message.video
        tracking.withoutTracking(() => {
          stopVideoTimeline(video)
          for (const [name, value] of Object.entries(attrs)) {
            if (!/^(src|poster|muted|autoplay|loop|playsinline|preload|controls|data-gl-video-timeline)$/.test(name)) continue
            if (value === null) video.removeAttribute(name)
            else video.setAttribute(name, value)
          }
          if ('muted' in attrs) video.muted = attrs.muted !== null
          // Removing a src does not by itself restart child <source> selection.
          if (attrs.src === null) video.load()
          syncVideoTimeline(video)
        })
        placeholders.refresh()
        observeSelection()
        return
      }
      const live = message.live
      // Undo and redo may target a field on another page of this program.
      if (!node && live) return projection.remember(live, message.expected, message.value)
      if (node?.isConnected && node.ownerDocument !== doc && message.authoringRecords && Object.keys(message.authoringRecords).length) {
        // Nested records own the projection, including the entry-relative image
        // base. A raw patch here would resolve replacement URLs in the child.
        const parsed = componentAuthorRecordsSchema.safeParse(message.authoringRecords)
        if (!parsed.success) return
        authorWindow.__cwHtmlAuthoringRecords = parsed.data
        authoring.refresh(); scheduleDiscovery()
        return
      }
      const textRun = isText(node) ? paragraphTextRun(node) : undefined
      const current = node?.nodeType === Node.TEXT_NODE ? textRun?.text ?? (node as Text).data
        : isImage(node) ? node.getAttribute('src') ?? '' : isDrawing(node) && message.authoringRecords ? '' : null
      // Canonical author records can arrive before the edit receipt and have
      // already projected this exact text. Accept that idempotent completion;
      // a different live value still rejects the stale patch. Images retain
      // their responsive-attribute checks below.
      const textAlreadyApplied = message.kind === 'text' && node?.nodeType === Node.TEXT_NODE && current === message.value
      if (!node?.isConnected || current === null || !textAlreadyApplied && current !== message.expected
        || isText(node) && message.expected !== message.value && tracking.readByPage(node)
          && !(live && projection.restoring(live, message.expected, message.value))) {
        win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId,
          handle: message.handle, ok: false }, '*')
        return
      }
      if (message.kind === 'image' && isImage(node)) {
        const original = imageOriginals.get(node)
        const observed = imageObservations.get(node)
        if (!original && (!observed || node.getAttribute('srcset') !== observed.srcset || node.getAttribute('sizes') !== observed.sizes
          || observed.sources.some(source => !source.node.isConnected
            || source.node.getAttribute('srcset') !== source.srcset || source.node.getAttribute('sizes') !== source.sizes || source.node.getAttribute('type') !== source.type))) {
          win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId,
            handle: message.handle, ok: false }, '*')
          return
        }
        if (original) {
          const expectOriginal = message.expected === (original.src ?? '')
          const expectedSrcset = (baseline: string | null) => baseline === null || expectOriginal ? baseline : replaceSrcsetUrls(baseline, message.expected)
          const expectedType = (baseline: string | null) => expectOriginal || baseline?.toLowerCase() === imageMimeFromUrl(message.expected) ? baseline : null
          if (node.getAttribute('srcset') !== expectedSrcset(original.srcset) || node.getAttribute('sizes') !== original.sizes
            || original.sources.some(source => !source.node.isConnected
              || source.node.getAttribute('srcset') !== expectedSrcset(source.srcset)
              || source.node.getAttribute('sizes') !== source.sizes || source.node.getAttribute('type') !== expectedType(source.type))) {
            win.parent.postMessage({ event: 'html-preview.patch-result', protocol: 1, leaseId, loadId,
              handle: message.handle, ok: false }, '*')
            return
          }
        }
      }
      tracking.withoutTracking(() => {
      if (live) projection.remember(live, message.expected, message.value)
      if (typeof message.authoringAnchor === 'string' && message.authoringAnchor) {
        const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node as Element
        if (element && element.getAttribute('data-cw-author-key') !== message.authoringAnchor) element.setAttribute('data-cw-author-key', message.authoringAnchor)
      }
      if (message.kind === 'text' && isText(node) && !textAlreadyApplied) {
        // One source edit. The layout observer recomputes the display gaps.
        for (const part of textRun?.fragments.slice(1) ?? []) part.remove()
        projection.replaceText(node, message.value)
        // Keep the observed field identity on a confirmed source replacement.
        authoring.advanceSourceText?.(node, message.expected)
      }
      if (message.kind === 'image' && isImage(node)) {
        let original = imageOriginals.get(node)
        if (!original) {
          original = imageObservations.get(node)!
          imageOriginals.set(node, original)
        }
        const restore = message.value === original.src || (original.src === null && message.value === '')
        const setAttribute = (target: Element, name: string, value: string | null) => {
          if (value === null) target.removeAttribute(name)
          else target.setAttribute(name, value)
        }
        {
          setAttribute(node, 'srcset', original.srcset === null || restore ? original.srcset : replaceSrcsetUrls(original.srcset, message.value))
          setAttribute(node, 'sizes', original.sizes)
          for (const source of original.sources) {
            if (!source.node.isConnected) continue
            setAttribute(source.node, 'srcset', source.srcset === null || restore ? source.srcset : replaceSrcsetUrls(source.srcset, message.value))
            setAttribute(source.node, 'sizes', source.sizes)
            setAttribute(source.node, 'type', restore || source.type?.toLowerCase() === imageMimeFromUrl(message.value) ? source.type : null)
          }
        }
        if (restore && original.src === null) node.removeAttribute('src')
        else node.setAttribute('src', message.value)
      }
      })
      authoring.refresh()
      placeholders.refresh()
    }
  })
  win.addEventListener('click', onClick, true)
  win.addEventListener('dblclick', onDoubleClick, true)
  win.addEventListener('dblclick', onPreviewDoubleClick)
  win.addEventListener('mousemove', onPointerMove, true)
  doc.documentElement.addEventListener('mouseleave', onPointerLeave)
  win.addEventListener('message', onMessage)
  win.parent.postMessage({ event: 'html-preview.hello', protocol: 1 }, '*')
  return () => {
    previewInput.abort()
    finishPreviewDrag()
    releaseInput()
    if (inputWindow.__cwHtmlPreviewInputOwner === inputOptions) Reflect.deleteProperty(inputWindow, '__cwHtmlPreviewInputOwner')
    if (Reflect.get(win, probeKey) === readProbe) Reflect.deleteProperty(win, probeKey)
    stopFrameTargets()
    elementPreview.clear()
    win.removeEventListener('dragover', imageFileDrag)
    win.removeEventListener('dragleave', imageFileDrag)
    win.removeEventListener('drop', imageFileDrag)
    win.removeEventListener('pointerdown', dragImage)
    doc.removeEventListener('loadedmetadata', onMetadata, true)
    win.removeEventListener('pointerup', endImageDrag)
    win.removeEventListener('pointercancel', endImageDrag)
    restorePage()
    if (frameWindow.__cwHtmlFrameAuthoring === frameBridge) {
      if (ownsFrameBridge) frameBridge.dispose(); else frameBridge.setEditMode(false)
    }
    disposed = true
    doc.removeEventListener('play', onActivity, true)
    doc.removeEventListener('animationstart', onActivity, true)
    doc.removeEventListener('transitionrun', onActivity, true)
    doc.removeEventListener('transitionend', onTransformEnd, true)
    pausedMedia.clear(); pausedAnimations.clear()
    for (const [document, value] of cursorSheets) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== value.sheet)
    cursorSheets.clear()
    win.removeEventListener('click', onClick, true)
    win.removeEventListener('dblclick', onDoubleClick, true)
    win.removeEventListener('dblclick', onPreviewDoubleClick)
    win.removeEventListener('mousemove', onPointerMove, true)
    doc.documentElement.removeEventListener('mouseleave', onPointerLeave)
    win.removeEventListener('scroll', onViewportChange, true)
    win.removeEventListener('resize', onViewportChange)
    observer.disconnect()
    doc.removeEventListener('load', childLoaded, true)
    for (const [document, entry] of childDocuments) detachChild(document, entry)
    childDocuments.clear()
    if (discoveryFrame) win.cancelAnimationFrame(discoveryFrame)
    if (pageFrame) win.cancelAnimationFrame(pageFrame)
    tracking.withoutTracking(() => markers?.remove())
    win.removeEventListener('message', onMessage)
    pagination.destroy()
    placeholders.destroy()
    diagnostics.dispose()
    nodes.clear()
    intersection?.disconnect(); intersecting.clear(); nodesByElement.clear(); discoveredNodes.clear(); dirtyRoots.clear(); markerByHandle.clear()
    if (!inheritedConsumer) {
      authoring.dispose()
      if (authorWindow.__cwHtmlAuthoringConsumer === authoring) delete authorWindow.__cwHtmlAuthoringConsumer
    }
    paragraphInput?.resume()
    if (reader) delete reader.glRead
    const styles = styleReader()
    if (styles) delete styles.glRead
    tracking.destroy()
  }
}

if (typeof document !== 'undefined' && document.currentScript) {
  const diagnostics = watchHtmlPreviewDiagnostics(document)
  const tracking = trackScriptMutations(document)
  const inputOptions: PreviewInputOwner['options'] = { editing: () => false, select: () => {} }
  const release = installAuthoringInputArbitration(document, inputOptions)
  const mount = () => { mountHtmlPreviewAgent(document, tracking, { options: inputOptions, release }, diagnostics) }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true })
  else mount()
}
