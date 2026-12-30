/** Code in this file executes only in the sandboxed HTML preview frame. Its
 * return values are observations, never authority to read or write host files. */
import type { ObservedControlState, PreviewHitBlocker, PreviewHitElement, PreviewInspection, PreviewObservationIssue } from '../../../shared/workbench/toolPorts'
import type { ViewGesture } from '../../../shared/workbench/viewObservation'
import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'

export interface HtmlPageElement {
  /** Host-captured child realm inside the current preview; never a caller-supplied frame selector. */
  frameToken?: string
  frameProcessId?: number
  path: number[]
  /** Frame-private DOM identity for comparing observations across handle rotation. */
  nodeId?: string
  fingerprint: string
  tag: string
  role: string
  label: string
  description?: string
  disabled?: boolean
  controlState?: ObservedControlState
  /** Exact name of the enclosing group, for otherwise identical controls. */
  within?: string
  text: string
  /** Complete rendered runs, including independent readings in status regions. */
  textRuns?: string[]
  editable: boolean
  interactive?: boolean
  value?: string
  rect: { x: number; y: number; width: number; height: number }
}

export type HtmlPageInspect = { x: number; y: number } | { nodeId: string; fingerprint: string }
type Handler = { type: string; code: string }
type Probe = HtmlElementProbe & { observedText?: NonNullable<HtmlElementProbe['textTarget']>['observedText']; rawText?: string }
type PageHit = Omit<PreviewHitElement, 'source' | 'handle'> & { nodeId: string; probe?: Probe; handlers?: Handler[] }
export interface HtmlPageInspection extends Omit<PreviewInspection, 'hits' | 'selectedOutsideHits'> {
  hits: PageHit[]
  selectedOutsideHits?: PageHit
}
export interface HtmlPageState {
  url: string
  title: string
  readyState: string
  pageIndex: number
  pageCount: number
  structure: string[]
  diagnostics: string[]
  elements: HtmlPageElement[]
  /** Possible scroll destinations, never part of visible text or hit evidence. */
  scrollTargets?: Pick<HtmlPageElement, 'label' | 'role' | 'within'>[]
  inspection?: HtmlPageInspection
  observationIssues?: PreviewObservationIssue[]
  observationScope?: { kind: 'visible-preview-frames'; frames: HtmlFrameObservationScope[];
    coordinateSpace?: 'preview-viewport-css-pixels'; viewport?: { width: number; height: number };
    limitations?: string[]; truncatedStructureSegments?: number; truncatedDiagnostics?: number }
  matchedElements?: number
  viewport?: { width: number; height: number }
}

export interface HtmlFrameObservationScope {
  frameId: number
  url: string
  status: 'observed' | 'not-visible' | 'unavailable'
  returnedElements: number
  matchedElements: number
  truncatedElements: number
  reason?: string
}

/** Host-only location hints, never a visible observation or a clickable handle. */
export type HtmlScrollCandidate = Pick<HtmlPageElement, 'path' | 'fingerprint' | 'nodeId' | 'tag' | 'role' | 'label' | 'within' | 'editable'>
export type HtmlPageOperation =
  | { type: 'observe'; clip?: HtmlPageElement['rect']; textOnly?: true; inspect?: HtmlPageInspect; scrollTargets?: boolean }
  | { type: 'locate'; label: string; action: 'click' | 'input' | 'holdKey' }
  | { type: 'reveal'; path: number[]; fingerprint: string }
  | { type: 'click'; path: number[]; fingerprint: string; frameToken?: string; frameProcessId?: number; point?: { x: number; y: number }; gesture?: ViewGesture; focusForKey?: true }
  | { type: 'input'; path: number[]; fingerprint: string; value: string; frameToken?: string; frameProcessId?: number; point?: { x: number; y: number }; requireFocus?: boolean; expectedIdentity?: string }

export type HtmlPageActionResult = { applied: boolean; reason?: string; point?: { x: number; y: number }; rect?: HtmlPageElement['rect']; selectIndex?: number;
  resolvedOptionValue?: string;
  blockedBy?: string;
  blocker?: PreviewHitBlocker;
  trustedInputDispatched?: boolean;
  identityFingerprint?: string; value?: string; inputType?: string; range?: { min: number; max: number; step: number };
  /** Trusted input completed, but the control did not retain the requested value. */
  inputOutcome?: { status: 'value-mismatch'; requestedValue: string; actualValue: string };
  dateParts?: string[] }

/** The exported player already owns scene order, guards, and navigation lifecycle. */
interface HtmlCoursePlayer {
  navigation: { read(): { locationId: string | null; scenes: { id: string }[] } }
  go(id: string): Promise<boolean>
}

/** Returns false only when this is an ordinary HTML preview, whose pagination stays in charge. */
export async function htmlCourseNavigateOperation(index: number): Promise<boolean> {
  const reader = (window as Window & { reader?: { go(id: string): void; ready?(): Promise<boolean> } }).reader
  const pages = document.querySelectorAll<HTMLElement>('body > section[data-page]')
  if (typeof reader?.go === 'function' && pages.length) {
    const page = pages[Math.max(0, Math.min(pages.length - 1, index))]!
    reader.go(page.dataset.page!)
    if (typeof reader.ready === 'function' && (!await reader.ready() || page.hidden))
      throw new Error('目标页未能完成加载或已切换到另一页。')
    return true
  }
  // Older exported HTML can still be opened as an ordinary web document.
  const courseWindow = window as Window & { coursePlayerReady?: Promise<HtmlCoursePlayer>; coursePlayer?: HtmlCoursePlayer }
  const player = courseWindow.coursePlayerReady ? await courseWindow.coursePlayerReady : courseWindow.coursePlayer
  if (typeof player?.navigation?.read !== 'function' || typeof player.go !== 'function') return false
  const state = player.navigation.read()
  if (!Array.isArray(state.scenes) || state.scenes.length === 0) return false
  const destination = state.scenes[Math.max(0, Math.min(state.scenes.length - 1, index))]!
  if (!await player.go(destination.id)) throw new Error('HTML 课件未接受页面导航')
  return true
}

export function htmlCourseNavigateScript(index: number): string {
  return `(${htmlCourseNavigateOperation.toString()})(${JSON.stringify(index)})`
}

/** Hash/query navigation retains the same loaded HTML document and sandbox origin. */
export function sameHtmlPreviewDocumentUrl(actual: string, expected: string): boolean {
  try {
    const a = new URL(actual), b = new URL(expected)
    return a.origin === b.origin && a.pathname === b.pathname
  } catch { return false }
}

/** Kept self-contained so its compiled source can be evaluated by WebFrameMain. */
export function htmlActionPageOperation(input: HtmlPageOperation, entering?: (animation: Animation) => void):
  HtmlPageState | Pick<HtmlPageState, 'structure'> | HtmlPageActionResult | HtmlScrollCandidate[] {
  const parentOf = (element: Element): Element | null => element.assignedSlot ?? element.parentElement
    ?? (element.parentNode instanceof ShadowRoot ? element.parentNode.host : null)
  function focusedElement() {
    let focused = document.activeElement
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement
    return focused
  }
  // showModal() moves the dialog to the top layer and makes the rest of the
  // document inert. An ordinary open dialog does neither.
  const modal = focusedElement()?.closest('dialog:modal') ?? document.querySelector('dialog:modal')
  const layoutParent = (element: Element) => element === modal ? null : parentOf(element)
  const within = (element: Element | null, ancestor: Element) => {
    for (let node = element; node; node = parentOf(node)) if (node === ancestor) return true
    return false
  }
  const hitBelongsTo = (hit: Element | null, target: Element) => {
    if (within(hit, target)) return true
    if (!(target instanceof HTMLInputElement) || !['checkbox', 'radio'].includes(target.type)) return false
    // Native labels proxy activation from their caption, except from another
    // interactive descendant. The browser resolves both for= and wrapping labels.
    for (let node = hit; node; node = parentOf(node)) {
      if (node instanceof HTMLLabelElement) return node.control === target
      if (node.matches('a[href],button,input,select,textarea,summary,audio[controls],video[controls],iframe,img[usemap]')) return false
    }
    return false
  }
  const hitAt = (x: number, y: number) => {
    let hit = document.elementFromPoint(x, y)
    for (let depth = 0; hit?.shadowRoot && depth < 64; depth += 1) {
      const inner = hit.shadowRoot.elementFromPoint(x, y)
      if (!inner || inner === hit) break
      hit = inner
    }
    return hit
  }
  const obstruction = (hit: Element) => {
    // The painted path may be anonymous while its enclosing SVG owns the overlay rule.
    const ancestors: string[] = []
    for (let node = parentOf(hit); node && node !== document.body && ancestors.length < 6; node = parentOf(node)) {
      if (node.id) ancestors.push('#' + node.id.slice(0, 120))
      for (const name of node.classList) {
        if (ancestors.length >= 6) break
        ancestors.push('.' + name.slice(0, 120))
      }
    }
    const { x, y, width, height } = hit.getBoundingClientRect()
    const blocker: PreviewHitBlocker = { tag: hit.localName, id: hit.id.slice(0, 120),
      className: (hit.getAttribute('class') ?? '').slice(0, 180), rect: { x, y, width, height },
      ...(ancestors.length ? { ancestors } : {}) }
    return { blockedBy: `${hit.localName}${hit.id ? `#${hit.id}` : ''}`.slice(0, 120), blocker }
  }
  const textParent = (node: Text): Element | null => node.parentElement
    ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null)
  const pathOf = (element: Element): number[] => {
    const result: number[] = []
    for (let node: Element | null = element; node && node !== document.documentElement;) {
      const parent: ParentNode | null = node.parentNode
      if (parent instanceof ShadowRoot) {
        // Private host-captured paths cross an open shadow boundary with -1.
        result.unshift(-1, Array.prototype.indexOf.call(parent.children, node) as number)
        node = parent.host
      } else if (parent instanceof Element) {
        result.unshift(Array.prototype.indexOf.call(parent.children, node) as number)
        node = parent
      } else return []
    }
    return result
  }
  const resolve = (path: number[]): Element | null => {
    if (!Array.isArray(path) || path.length > 64 || path.some(index => !Number.isSafeInteger(index) || index < -1)) return null
    let node: Element | ShadowRoot | null = document.documentElement
    for (const index of path) node = index === -1
      ? node instanceof Element ? node.shadowRoot : null : node?.children.item(index) ?? null
    return node instanceof Element ? node : null
  }
  const normalizedText = (text: string) => text.replace(/\s+/g, ' ').trim()
  const referencedName = (element: Element) => {
    const label = element.getAttribute('aria-label')?.trim()
    if (label) return label
    // An explicit reference can name hidden content. Skip decorations inside
    // that reference without filtering the referenced element itself.
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: node => {
        if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT
        const { display, visibility } = getComputedStyle(node)
        return node.matches('script,style,template,noscript,[hidden],[aria-hidden="true" i]')
          || display === 'none' || visibility === 'hidden' || visibility === 'collapse'
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
      },
    })
    let text = '', previous: Text | undefined
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text) {
        // Use the same word boundaries as the visible control after scrolling.
        text += textSeparator(previous, node, element, true) + node.data
        previous = node
      }
      else if (node instanceof HTMLBRElement) text += ' '
    }
    return normalizedText(text)
  }
  const explicitName = (element: Element): string => {
    const label = element.getAttribute('aria-label')?.trim()
    if (label) return label
    const ids = element.getAttribute('aria-labelledby')?.trim()
    if (ids) {
      const root = element.getRootNode()
      const scope = root instanceof ShadowRoot ? root : document
      const name = ids.split(/\s+/).map(id => {
        const reference = scope.getElementById(id)
        return reference ? referencedName(reference) : ''
      }).filter(Boolean).join(' ')
      if (name) return name
    }
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
      const name = Array.from(element.labels ?? []).map(referencedName).filter(Boolean).join(' ')
      if (name) return name
    }
    return element.getAttribute('title')?.trim() || element.getAttribute('placeholder')?.trim() || ''
  }
  const controlRole = (element: Element) => {
    const role = element.getAttribute('role')?.trim()
    if (role) return role
    if (element instanceof HTMLInputElement) {
      if (element.type === 'number') return 'spinbutton'
      if (element.type === 'radio' || element.type === 'checkbox') return element.type
      if (element.type === 'range') return 'slider'
      if (['text', 'tel', 'url', 'email'].includes(element.type)) return 'textbox'
    }
    if (element instanceof HTMLTextAreaElement) return 'textbox'
    return element.localName === 'button' ? 'button' : element.matches('a[href]') ? 'link' : ''
  }
  // Styled choices can paint only the label. Keep a single target when
  // the native radio or checkbox is itself visible and clickable.
  function choiceForLabel(element: Element) {
    if (!(element instanceof HTMLLabelElement)) return
    const input = element.control
    if (!(input instanceof HTMLInputElement) || !['radio', 'checkbox'].includes(input.type)) return
    const style = getComputedStyle(input)
    if (style.opacity === '0' || style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none')
      return input
    for (let node: Element | null = input; node && node !== element; node = layoutParent(node)) {
      if (emptyClip(node === input ? style : getComputedStyle(node))) return input
    }
  }
  function readControlState(element: Element): ObservedControlState | undefined {
    element = choiceForLabel(element) ?? element
    const aria = (name: string): ObservedControlState['checked'] => {
      const value = element.getAttribute(name)?.trim().toLowerCase()
      return value === 'mixed' ? 'mixed' : value === 'true' ? true : value === 'false' ? false : undefined
    }
    const pressed = aria('aria-pressed')
    // HTML checked attributes are defaults. Use the control's current state,
    // including a checkbox made indeterminate by the running application.
    const checked = element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')
      ? element.type === 'checkbox' && element.indeterminate ? 'mixed' : element.checked
      : aria('aria-checked')
    if (pressed === undefined && checked === undefined) return
    return { ...(pressed !== undefined && { pressed }), ...(checked !== undefined && { checked }) }
  }
  const editable = (element: Element): boolean => {
    if (element instanceof HTMLInputElement) return !['file', 'password', 'hidden', 'submit', 'button', 'reset', 'checkbox', 'radio'].includes(element.type)
    return element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
      || (element instanceof HTMLElement && (element.isContentEditable || element.getAttribute('role') === 'textbox'))
  }
  // Two successive rows may render the very same button at the same path.
  // Keep node identity in this frame only, without marking up the artwork.
  const key = Symbol.for('guoling.preview.nodes')
  const doc = document as Document & { [key]?: WeakMap<Element, string> }
  const nodes = doc[key] ??= new WeakMap<Element, string>()
  const nodeId = (element: Element): string => {
    let node = nodes.get(element)
    if (!node) { node = crypto.getRandomValues(new Uint32Array(2)).join('-'); nodes.set(element, node) }
    return node
  }
  const fingerprint = (element: Element, name = explicitName(element)): string => {
    const label = name || ((element as HTMLElement).innerText ?? element.textContent ?? '').trim()
    const value = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
      ? element.value : ''
    return JSON.stringify([nodeId(element), element.localName, element.getAttribute('id'), element.getAttribute('name'),
      element.getAttribute('role'), element.getAttribute('type'), label.slice(0, 180), value, groupName(element)])
  }
  const stableIdentity = (element: Element): string => JSON.stringify([element.localName, element.id, element.getAttribute('name'),
    element.getAttribute('role'), element.getAttribute('type'), element.getAttribute('aria-label'), element.getAttribute('title'), element.getAttribute('placeholder'),
    groupName(element), element instanceof HTMLSelectElement ? explicitName(element) : undefined])
  // Root overflow clips the viewport. In HTML, a visible root propagates the
  // body's overflow to that same viewport, even when absolute children leave
  // the body's own box empty. Ordinary overflow containers still clip normally.
  const rootStyle = getComputedStyle(document.documentElement)
  const bodyOverflowAtViewport = (!rootStyle.overflowX || rootStyle.overflowX === 'visible')
    && (!rootStyle.overflowY || rootStyle.overflowY === 'visible')
    && !/(?:paint|layout|strict|content)/.test(rootStyle.contain)
    && (!document.body || !/(?:paint|layout|strict|content)/.test(getComputedStyle(document.body).contain))
  const bodyOverflowClips = (element: Element) => {
    // Absolutely positioned descendants whose containing block is outside body
    // escape its box clip, even when root overflow itself is hidden.
    for (let node: Element | null = element; node && node !== document.body; node = parentOf(node)) {
      const position = getComputedStyle(node).position
      if (position !== 'absolute' && position !== 'fixed') continue
      let contained = false
      for (let parent = parentOf(node); parent && parent !== document.documentElement; parent = parentOf(parent)) {
        const style = getComputedStyle(parent)
        if (position === 'absolute' && style.position && style.position !== 'static'
          || style.transform && style.transform !== 'none' || style.perspective && style.perspective !== 'none'
          || style.filter && style.filter !== 'none' || /(?:paint|layout|strict|content)/.test(style.contain)) { contained = true; break }
      }
      if (!contained) return false
    }
    return true
  }
  const overflowRect = (element: Element, descendant: Element) => {
    if (element === document.documentElement || element === document.body && (bodyOverflowAtViewport || !bodyOverflowClips(descendant)))
      return { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
    const box = element.getBoundingClientRect()
    // A control's own border is visible. Its ancestor's border and scrollbar
    // are outside the area in which that ancestor paints its descendants.
    if (element === descendant || !(element instanceof HTMLElement)) return box
    const { offsetWidth, offsetHeight, clientWidth, clientHeight, clientLeft, clientTop } = element
    if (offsetWidth === clientWidth && offsetHeight === clientHeight) return box
    const sx = offsetWidth ? box.width / offsetWidth : 1, sy = offsetHeight ? box.height / offsetHeight : 1
    const left = box.left + clientLeft * sx, top = box.top + clientTop * sy
    return { left, top, right: left + clientWidth * sx, bottom: top + clientHeight * sy }
  }
  // Legacy CSS clip leaves layout boxes intact. A zero-area rect paints
  // neither the positioned box nor its descendants, even after scrolling.
  const emptyClip = (style: CSSStyleDeclaration) => {
    if ((style.position !== 'absolute' && style.position !== 'fixed') || style.display === 'contents') return false
    if (!style.clip.startsWith('rect(')) return false
    const [top, right, bottom, left] = style.clip.slice(5, -1).split(',').map(edge => parseFloat(edge))
    return right <= left || bottom <= top
  }
  const visibleRectOf = (element: Element) => {
    const rect = element.getBoundingClientRect()
    let left = Math.max(0, rect.left), top = Math.max(0, rect.top)
    let right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom)
    if (input.type === 'observe' && input.clip) {
      left = Math.max(left, input.clip.x); top = Math.max(top, input.clip.y)
      right = Math.min(right, input.clip.x + input.clip.width); bottom = Math.min(bottom, input.clip.y + input.clip.height)
    }
    for (let parent: Element | null = element; parent; parent = layoutParent(parent)) {
      const style = getComputedStyle(parent)
      if (style.visibility === 'hidden' || style.display === 'none' || emptyClip(style)) return null
      // A contents ancestor has no box, so its zero rect cannot clip children.
      if (parent === element || style.display === 'contents') continue
      const clip = overflowRect(parent, element)
      if (/(hidden|clip|scroll|auto)/.test(style.overflowX)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
      if (/(hidden|clip|scroll|auto)/.test(style.overflowY)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
    }
    return right > left && bottom > top ? { left, top, right, bottom } : null
  }
  const isEditingHost = (element: Element) => element instanceof HTMLElement && element.isContentEditable
    && !(element.parentElement instanceof HTMLElement && element.parentElement.isContentEditable)
  // Native rules delegate clicks through the document; their live target marker
  // owns its visible text even inside a focusable playback viewport.
  const isNativeClickTarget = (element: Element) => element.hasAttribute('data-guoling-node-click')
  const isControl = (element: Element) => ['button', 'a', 'input', 'textarea', 'select', 'summary', 'label', 'canvas'].includes(element.localName)
    || element.hasAttribute('onclick') || element.hasAttribute('tabindex') || element.hasAttribute('role') || isEditingHost(element) || isNativeClickTarget(element)
  // Use the markup's group, not a coincidentally close label or card index.
  // Recompute at dispatch so a reused DOM button under a new heading is stale.
  const groupSelector = 'article,section,fieldset,li,tr,dialog,[role="group"],[role="region"],[role="listitem"],[role="row"],[aria-labelledby],[aria-label]'
  const groupNames = new Map<Element, string | undefined>()
  function groupName(control: Element) {
    if (!isControl(control)) return
    const group = control.parentElement?.closest(groupSelector)
    if (!group) return
    if (groupNames.has(group)) return groupNames.get(group)
    let name = explicitName(group)
    if (!name) {
      // A unique heading identifies its group before and after scrolling.
      // This supplies "within" only, never a visible reading of the heading.
      const headings = Array.from(group.querySelectorAll('h1,h2,h3,h4,h5,h6,legend,th,[role="heading"]'))
        .filter(h => h.parentElement?.closest(groupSelector) === group && !h.closest('[hidden],[aria-hidden="true" i]')
          && scrollDestination(h))
      if (headings.length === 1) name = referencedName(headings[0]!)
    }
    const result = name && name.length <= 300 ? normalizedText(name) : undefined
    groupNames.set(group, result)
    return result
  }
  if (input.type === 'click' || input.type === 'input') {
    const element = resolve(input.path)
    if (!element?.isConnected || (input.type === 'input' && input.expectedIdentity
      ? stableIdentity(element) !== input.expectedIdentity : fingerprint(element) !== input.fingerprint))
      return { applied: false, reason: 'stale-element' }
    if ((input.type === 'input' && !(element instanceof HTMLElement))
      || element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true')
      return { applied: false, reason: 'not-clickable' }
    if (input.type === 'input' && (input.value.length > 8192 || !editable(element)
      || element instanceof HTMLInputElement && element.readOnly || element instanceof HTMLTextAreaElement && element.readOnly))
      return { applied: false, reason: 'not-editable' }
    let selectIndex: number | undefined
    let resolvedOptionValue: string | undefined
    let range: { min: number; max: number; step: number } | undefined
    let dateParts: string[] | undefined
    if (input.type === 'input' && element instanceof HTMLSelectElement) {
      const available = Array.from(element.options).filter(option => !option.disabled && !option.closest('optgroup:disabled'))
      selectIndex = available.findIndex(option => option.value === input.value)
      // Preserve native value lookup. An exact display label is usable only
      // when both the name and its value identify the same single option.
      if (selectIndex < 0) {
        const matches = available.filter(option => option.label === input.value)
        if (matches.length !== 1 || available.some(option => option !== matches[0] && option.value === matches[0]!.value))
          return { applied: false, reason: 'invalid-option' }
        resolvedOptionValue = matches[0]!.value
        selectIndex = available.indexOf(matches[0]!)
      }
    }
    if (input.type === 'input' && element instanceof HTMLInputElement && element.type === 'range') {
      range = { min: Number(element.min || 0), max: Number(element.max || 100), step: element.step === 'any' ? 1 : Number(element.step || 1) }
      const requested = Number(input.value)
      if (!input.value.trim() || !Number.isFinite(requested) || requested < range.min || requested > range.max)
        return { applied: false, reason: 'invalid-range-value' }
    }
    if (input.type === 'input' && element instanceof HTMLInputElement && element.type === 'date') {
      if (input.value && !/^\d{4,}-\d{2}-\d{2}$/.test(input.value)) return { applied: false, reason: 'invalid-date-value' }
      const [year = '', month = '', day = ''] = input.value.split('-')
      const values: Record<string, string> = { year, month, day }
      dateParts = Intl.DateTimeFormat(navigator.language, { calendar: 'gregory', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date(2001, 10, 23)).filter(part => ['year', 'month', 'day'].includes(part.type)).map(part => values[part.type]!)
    }
    // Only Main's final keyboard dispatch may move focus. Earlier hit tests
    // are read-only. A plain canvas may listen on window without a tab stop.
    const focusKey = input.type === 'click' && input.focusForKey && input.gesture?.action === 'holdKey'
      && (element instanceof HTMLElement || element instanceof SVGElement)
      && (element.tabIndex >= 0 || element.hasAttribute('tabindex') || isEditingHost(element))
    if (focusKey) {
      element.focus({ preventScroll: true })
      if (!element.isConnected || resolve(input.path) !== element) return { applied: false, reason: 'stale-element' }
    }
    const focused = focusedElement()
    if (focusKey && focused !== element) return { applied: false, reason: 'input-focus-changed' }
    if (input.type === 'input' && input.requireFocus && focused !== element && !element.contains(focused))
      return { applied: false, reason: 'input-focus-changed' }
    const visibleRect = visibleRectOf(element)
    if (!visibleRect) return { applied: false, reason: 'not-visible' }
    const { left, top, right, bottom } = visibleRect
    const point = input.point ?? { x: (left + right) / 2, y: (top + bottom) / 2 }
    if (point.x < left || point.x >= right || point.y < top || point.y >= bottom) return { applied: false, reason: 'not-visible' }
    const hit = hitAt(point.x, point.y)
    const ownsHit = hitBelongsTo(hit, element)
    if (!ownsHit && entering && hit === document.documentElement && getComputedStyle(element).pointerEvents === 'none') {
      for (const animation of element.getAnimations()) {
        if (animation.playState === 'running' && animation.playbackRate > 0
          && Number.isFinite(animation.effect?.getComputedTiming().endTime)) entering(animation)
      }
    }
    if (!ownsHit) return { applied: false, reason: 'covered-element', point,
      rect: { x: left, y: top, width: right - left, height: bottom - top },
      ...(hit ? obstruction(hit) : {}) }
    // Preparation only. The Main port delivers trusted browser mouse/keyboard input.
    return { applied: true, point, rect: { x: left, y: top, width: right - left, height: bottom - top },
      identityFingerprint: stableIdentity(element),
      value: element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement ? element.value : element.textContent ?? '',
      ...(element instanceof HTMLInputElement ? { inputType: element.type } : {}), ...(range ? { range } : {}),
      ...(dateParts ? { dateParts } : {}),
      ...(resolvedOptionValue !== undefined && { resolvedOptionValue }),
      ...(selectIndex !== undefined ? { selectIndex } : {}) }
  }
  const pageRoot = document.body?.querySelector(':scope > main') ?? document.body
  const pages = pageRoot ? Array.from(pageRoot.children).filter(child => child.localName === 'section') : []
  const visibleIndex = pages.findIndex(element => getComputedStyle(element).display !== 'none')
  const player = (window as Window & { coursePlayer?: HtmlCoursePlayer }).coursePlayer
  const courseState = typeof player?.navigation?.read === 'function' && typeof player.go === 'function'
    ? player.navigation.read() : undefined
  const courseScenes = Array.isArray(courseState?.scenes) ? courseState.scenes : []
  const courseIndex = courseScenes.findIndex(scene => scene.id === courseState?.locationId)
  const elements: HtmlPageElement[] = []
  const scope = modal ?? document.body
  const roots: ParentNode[] = scope ? [scope] : []
  const candidates: Element[] = modal ? [modal] : []
  for (let index = 0; index < roots.length; index += 1) for (const element of roots[index]!.querySelectorAll('*')) {
    candidates.push(element)
    if (element.shadowRoot) roots.push(element.shadowRoot)
  }
  const actionRole = /^(button|checkbox|combobox|gridcell|link|listbox|menuitem|menuitemcheckbox|menuitemradio|option|radio|scrollbar|searchbox|slider|spinbutton|switch|tab|textbox|treeitem)$/
  // Focusability alone does not make a wrapper an action.
  const interactiveControl = (element: Element, role: string) =>
    (actionRole.test(role) || element.matches('button, a[href], input, select, textarea, summary, [onclick]')
      || choiceForLabel(element)?.matches(':enabled') === true
      || isEditingHost(element) || isNativeClickTarget(element))
    && !element.matches(':disabled') && !element.closest('[inert], [aria-disabled="true" i], [aria-hidden="true" i]')
    && getComputedStyle(element).pointerEvents !== 'none'
  // Observe rendered text once, at its text/control owner. Container innerText and
  // textContent repeat descendants and can expose hidden source or offscreen results.
  // This is intentionally separate from action preparation and its fingerprint.
  // Chromium can return nonempty boxes for a collapsed details body. Its
  // ::details-content hides direct text and all children except the first summary.
  function hiddenDetailsContent(node: Node) {
    const owner = node.parentElement
    return owner?.localName === 'details' && !owner.hasAttribute('open')
      && owner.querySelector(':scope > summary') !== node
      && getComputedStyle(owner, '::details-content').contentVisibility === 'hidden'
  }
  // Scrolling may expose a control in an ordinary scroll port. Never open
  // folded content, scroll a hidden overflow box, or alter the artwork.
  const reachable = (element: Element, reveal = false) =>
    !element.matches('input[type="password"],input[type="file"],[readonly],[aria-readonly="true" i]')
    && interactiveControl(element, controlRole(element)) && scrollDestination(element, reveal)
  function scrollDestination(element: Element, reveal = false) {
    if (modal && !within(element, modal)) return false
    const box = element.getBoundingClientRect()
    if (!box.width || !box.height) return false
    let { left, top, right, bottom } = box
    let clipped = false
    const ports: { node: Element; x: boolean; y: boolean }[] = []
    for (let node: Element | null = element; node; node = layoutParent(node)) {
      const style = getComputedStyle(node)
      if (node.matches('[hidden],[inert],[aria-hidden="true" i]') || hiddenDetailsContent(node)
        || style.opacity === '0' || style.display === 'none' || style.contentVisibility === 'hidden'
        || style.visibility === 'hidden' || style.visibility === 'collapse' || emptyClip(style)) return false
      if (node === element || style.display === 'contents' || node === document.body && bodyOverflowAtViewport && node !== document.scrollingElement) continue
      const viewport = node === document.scrollingElement
      const { overflowX, overflowY } = viewport && bodyOverflowAtViewport && document.body ? getComputedStyle(document.body) : style
      const scrolls = (overflow: string) => /^(auto|scroll)$/.test(overflow) || viewport && overflow === 'visible'
      const x = scrolls(overflowX) && node.scrollWidth > node.clientWidth
      const y = scrolls(overflowY) && node.scrollHeight > node.clientHeight
      if (x || y) ports.push({ node, x, y })
      // An outer mask clips the inner scroll port, not the initial offscreen
      // position of a control inside it. This is only a candidate region.
      const clip = overflowRect(node, element)
      if (x) { left = clip.left; right = clip.right }
      if (y) { top = clip.top; bottom = clip.bottom }
      if (/hidden|clip/.test(overflowX)) {
        clipped = true
        left = Math.max(left, clip.left); right = Math.min(right, clip.right)
      }
      if (/hidden|clip/.test(overflowY)) {
        clipped = true
        top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom)
      }
      if (left >= right || top >= bottom) return false
    }
    if (!reveal) return true
    // scrollIntoView can also scroll overflow:hidden. When such a boundary
    // exists move only the allowed axes, inside out, before the real hit test.
    if (!clipped) element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' })
    else for (const { node, x, y } of ports) {
      const target = element.getBoundingClientRect(), clip = overflowRect(node, element)
      const offset = (a: number, b: number, start: number, end: number, size: number, nearest: boolean) => {
        if (a >= start && b <= end || end <= start) return 0
        const delta = nearest ? (a < start ? a - start : b - end) : (a + b - start - end) / 2
        return delta * size / (end - start)
      }
      // Match block:center for the page so the result next to a button is
      // also in view. Around a nested scroll port move the page only as needed.
      const root = node === document.scrollingElement
      const dx = x ? offset(target.left, target.right, clip.left, clip.right, node.clientWidth, root) : 0
      const dy = y ? offset(target.top, target.bottom, clip.top, clip.bottom, node.clientHeight,
        root && ports.some(port => port.y && port.node !== node)) : 0
      if (dx || dy) node.scrollBy({ behavior: 'instant', left: dx, top: dy })
    }
    return true
  }
  if (input.type === 'locate' || input.type === 'reveal') {
    if (input.type === 'reveal') {
      const element = resolve(input.path)
      if (!element || fingerprint(element) !== input.fingerprint || !reachable(element, true))
        return { applied: false, reason: 'stale-element' }
      return { applied: true }
    }
    const found: HtmlScrollCandidate[] = []
    for (const element of candidates) {
      if (!isControl(element) || input.action === 'input' && !editable(element)) continue
      const label = explicitName(element) || referencedName(element)
      if (normalizedText(label) !== normalizedText(input.label) || !reachable(element)) continue
      found.push({ label, tag: element.localName, role: controlRole(element), editable: editable(element),
        within: groupName(element), path: pathOf(element), fingerprint: fingerprint(element), nodeId: nodeId(element) })
    }
    return found
  }
  function observationRect(rect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>, element: Element) {
    let left = Math.max(0, rect.left), top = Math.max(0, rect.top)
    let right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom)
    if (input.type === 'observe' && input.clip) {
      left = Math.max(left, input.clip.x); top = Math.max(top, input.clip.y)
      right = Math.min(right, input.clip.x + input.clip.width); bottom = Math.min(bottom, input.clip.y + input.clip.height)
    }
    const visibility = getComputedStyle(element).visibility
    if (visibility === 'hidden' || visibility === 'collapse') return null
    for (let parent: Element | null = element; parent; parent = layoutParent(parent)) {
      const style = getComputedStyle(parent)
      if (style.display === 'none' || style.opacity === '0' || style.contentVisibility === 'hidden' || hiddenDetailsContent(parent) || emptyClip(style)) return null
      if (style.display === 'contents') continue
      const clip = overflowRect(parent, element)
      if (/(hidden|clip|scroll|auto)/.test(style.overflowX)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
      if (/(hidden|clip|scroll|auto)/.test(style.overflowY)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
    }
    return right > left && bottom > top ? { left, top, right, bottom } : null
  }
  // Only a scroll port at the clipped edge can reveal that part of the control.
  const scrollableClip = (element: Element, box: DOMRect, rect: NonNullable<ReturnType<typeof observationRect>>) => {
    for (let parent = layoutParent(element); parent; parent = layoutParent(parent)) {
      const viewport = parent === document.scrollingElement
      const style = getComputedStyle(viewport && bodyOverflowAtViewport && document.body ? document.body : parent)
      const scrolls = (overflow: string) => /^(auto|scroll)$/.test(overflow) || viewport && overflow === 'visible'
      const clip = overflowRect(parent, element)
      if (scrolls(style.overflowY) && parent.scrollHeight > parent.clientHeight
        && (box.top < rect.top && rect.top === clip.top && parent.scrollTop > 0
          || box.bottom > rect.bottom && rect.bottom === clip.bottom && parent.scrollTop + parent.clientHeight < parent.scrollHeight)) return true
      if (scrolls(style.overflowX) && parent.scrollWidth > parent.clientWidth
        && (box.left < rect.left && rect.left === clip.left || box.right > rect.right && rect.right === clip.right)) return true
    }
    return false
  }
  const clippedTextNodes = new Set<Text>()
  const statusSelector = '[role="status"],[role="alert"],[role="log"],output'
  // Scrolled line boxes can extend a fraction of a CSS pixel past the clip
  // while both edges snap to the very same boundary in the captured bitmap.
  const paintEdge = (coordinate: number) => Math.round(coordinate * window.devicePixelRatio)
  const containsTextRect = (visible: ReturnType<typeof observationRect>, rect: DOMRect) =>
    visible && paintEdge(visible.left) === paintEdge(rect.left) && paintEdge(visible.top) === paintEdge(rect.top)
      && paintEdge(visible.right) === paintEdge(rect.right) && paintEdge(visible.bottom) === paintEdge(rect.bottom)
  const renderedText = (node: Text): string => {
    const parent = textParent(node)
    if (!parent || parent.closest('script,style,noscript,template') || hiddenDetailsContent(node)) return ''
    const text = node.data
    const range = document.createRange()
    range.selectNodeContents(node)
    // Chromium supplies text ranges; the fallback supports DOM-only consumers.
    if (typeof range.getClientRects !== 'function') return observationRect(parent.getBoundingClientRect(), parent) ? text : ''
    const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0)
    if (!rects.some(rect => observationRect(rect, parent))) return ''
    if (rects.every(rect => containsTextRect(observationRect(rect, parent), rect))) return text
    // A wrapping text node can straddle the viewport or a scroll container.
    // Only that partial node needs glyph ranges, so its hidden tail stays hidden.
    // A sliver of the last line in a scrollable status must not certify the whole feedback.
    const status = !!parent.closest(statusSelector)
    let result = '', previous = -1
    for (let index = 0; index < text.length; index += 1) {
      range.setStart(node, index); range.setEnd(node, index + 1)
      if (!Array.from(range.getClientRects()).some(rect => {
        const visible = observationRect(rect, parent)
        return status ? containsTextRect(visible, rect) : !!visible
      })) continue
      if (previous >= 0 && previous !== index - 1) result += ' '
      result += text[index]; previous = index
    }
    if (result.trim() && normalizedText(result) !== normalizedText(text)) clippedTextNodes.add(node)
    return result
  }
  // A focus target (e.g. <main tabindex="-1">) can contain a whole page.
  // Its paragraphs and headings keep their own readings, just as without tabindex.
  const ownsDescendantText = (element: Element) => ['button', 'a', 'input', 'textarea', 'select', 'summary', 'label', 'output'].includes(element.localName)
    || element.hasAttribute('onclick') || isEditingHost(element) || isNativeClickTarget(element)
    || actionRole.test(element.getAttribute('role') ?? '') || /^(alert|status|log|progressbar|meter|timer)$/.test(element.getAttribute('role') ?? '')
  function blockBoundary(element: Element) {
    const display = getComputedStyle(element).display
    return display && display !== 'none' && display !== 'contents' && !display.startsWith('inline') && !display.startsWith('ruby')
  }
  function textSeparator(previous: Text | undefined, current: Text, owner: Element, forName = false): string {
    if (!previous) return ''
    if (previous.getRootNode() !== current.getRootNode()) return ' '
    const ancestors = new Set<Element>()
    for (let parent = previous.parentElement; parent; parent = parent.parentElement) {
      ancestors.add(parent)
      if (parent === owner) break
    }
    let common = textParent(current)!
    while (!ancestors.has(common) && common.parentElement) common = common.parentElement
    for (let parent = previous.parentElement; parent && parent !== common; parent = parent.parentElement) if (blockBoundary(parent)) return ' '
    for (let parent = current.parentElement; parent && parent !== common; parent = parent.parentElement) if (blockBoundary(parent)) return ' '
    const between = document.createRange()
    between.setStartAfter(previous); between.setEndBefore(current)
    return Array.from(common.querySelectorAll('br')).some(element => between.intersectsNode(element)
      && (!forName || !element.closest('[aria-hidden="true" i]')) && element.getClientRects().length > 0) ? ' ' : ''
  }
  const textByOwner = new Map<Element, { text: string; name: string; readings?: string[] }[]>()
  const clippedTextOwners = new Set<Element>()
  // A run of inline prose belongs to its nearest common container. Keep
  // controls and status regions independent, even when they have no text.
  type Segment = { owner: Element; block?: Element; parts: { node: Text; text: string }[]; text: string }
  const segments: Segment[] = []
  for (const root of roots) {
    let segment: Segment | undefined
    const walker = document.createTreeWalker(root as Node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text)) {
        if (segment && node instanceof Element && (ownsDescendantText(node) || segment.block && blockBoundary(node))
          && observationRect(node.getBoundingClientRect(), node)) segment = undefined
        continue
      }
      const text = renderedText(node)
      if (!text) continue
      let owner: Element = textParent(node)!, block: Element | undefined
      for (let parent: Element | null = owner; parent; parent = parent.parentElement) {
        if (parent === scope) { block ??= parent; break }
        if (ownsDescendantText(parent)) { owner = parent; block = undefined; break }
        if (!block && (blockBoundary(parent) || !parent.parentElement)) block = parent
      }
      // A separately marked-up value after a label delimiter is independently
      // readable. Ordinary inline emphasis within a sentence is not.
      if (block && segment?.block === block && segment.owner !== owner && /[:：]\s*$/u.test(segment.parts.at(-1)!.text))
        segment = undefined
      if (block && segment?.block === block) {
        while (!segment.owner.contains(owner)) segment.owner = segment.owner.parentElement!
      } else if (!segment || segment.owner !== owner || segment.block !== block) {
        if (block && !text.trim()) continue
        segment = { owner, block, parts: [], text: '' }
        segments.push(segment)
      }
      segment.parts.push({ node, text })
    }
  }
  for (const segment of segments) {
    const { owner } = segment
    // Keep the status as a whole for its name and for whole-message checks.
    // Its separate paragraphs and explicitly identified, space-separated
    // sibling fields are also complete readings. Inline emphasis is not.
    const status = owner.matches(statusSelector)
    const lines: { text: string; fields?: string[]; last?: Element }[] = []
    let previousText: Text | undefined, previousName: Text | undefined, name = ''
    for (const { node, text } of segment.parts) {
      if (clippedTextNodes.has(node)) clippedTextOwners.add(owner)
      const separator = textSeparator(previousText, node, owner)
      if (status) {
        if (separator || !lines.length) lines.push({ text: '', fields: [] })
        const line = lines.at(-1)!, field = textParent(node)!
        if (line.fields && text.trim()) {
          // Chromium can give the space between fields zero width at a line wrap.
          const gap = field.previousSibling
          const wrappedSpace = gap?.nodeType === 3 && gap.previousSibling === line.last && /^\s+$/u.test(gap.textContent ?? '')
          if (!field.id || field === owner || field === line.last || line.last &&
            (field.parentElement !== line.last.parentElement || !wrappedSpace && !/\s$/u.test(line.text))) line.fields = undefined
          else { line.fields.push(normalizedText(text)); line.last = field }
        }
        line.text += text
      }
      segment.text += separator + text
      // An aria-hidden decoration still paints. Exclude it only from the name.
      if (!textParent(node)?.closest('[aria-hidden="true" i]')) {
        if (separator || previousName !== previousText) name += textSeparator(previousName, node, owner, true)
        name += text
        previousName = node
      }
      previousText = node
    }
    const runs = textByOwner.get(owner) ?? []
    const text = normalizedText(segment.text)
    const readings = lines.flatMap(line => [normalizedText(line.text), ...(line.fields && line.fields.length > 1 ? line.fields : [])])
      .filter(value => value && value !== text)
    runs.push({ text, name: normalizedText(name), readings })
    textByOwner.set(owner, runs)
  }
  const structure = segments.map(segment => normalizedText(segment.text)).filter(Boolean)
  // In-flight samples share visibility and text ownership with the final frame.
  // No control geometry, hit testing or diagnostic scan during a gesture.
  if (input.type === 'observe' && input.textOnly) return { structure }
  if (textByOwner.has(document.body)) candidates.push(document.body)
  candidates.sort((a, b) => Number(isControl(b)) - Number(isControl(a)))
  const observationIssues: PreviewObservationIssue[] = []
  const controls = new Map<Element, { label: string; role: string; x: number; y: number; hit?: Element | null }>()
  const visibleModals: Element[] = []
  const scrollTargets: NonNullable<HtmlPageState['scrollTargets']> = []
  function suggestScroll(element: Element, pinned = false) {
    if (input.type !== 'observe' || !input.scrollTargets || (!pinned && scrollTargets.length >= 12)
      || !isControl(element) || !reachable(element)) return
    const label = explicitName(element) || referencedName(element)
    const within = groupName(element)
    if (!label || label.length > 300 || within && within.length > 300) return
    const target = { label, role: controlRole(element) || element.localName, ...(within && { within }) }
    if (pinned) scrollTargets.unshift(target)
    else scrollTargets.push(target)
    if (scrollTargets.length > 12) scrollTargets.pop()
    return true
  }
  function pinnedOver(hit: Element, element: Element, rect: NonNullable<ReturnType<typeof observationRect>>) {
    for (let node: Element | null = hit; node && !within(element, node); node = layoutParent(node)) {
      const position = getComputedStyle(node).position
      if (position !== 'sticky' && position !== 'fixed') continue
      const box = node.getBoundingClientRect()
      if (box.left <= rect.left && box.right >= rect.right && box.top <= rect.top && box.bottom >= rect.bottom) return true
    }
    return false
  }
  let matchedElements = 0
  for (const element of candidates) {
    if (element.closest('script,style,noscript,template')) continue
    const box = element.getBoundingClientRect()
    const rect = observationRect(box, element)
    if (!rect) {
      if (box.width && box.height) suggestScroll(element)
      continue
    }
    if (element.matches('[aria-modal="true" i],dialog[open]:not([aria-modal="false" i])')) visibleModals.push(element)
    const tag = element.localName
    const role = controlRole(element)
    const runs = textByOwner.get(element)
    const owned = runs?.length === 1 ? runs[0] : undefined
    const text = owned?.text ?? ''
    const textRuns = runs && (runs.length > 1 || owned?.readings?.length)
      ? runs.flatMap(run => [run.text, ...(run.readings ?? [])]) : undefined
    const name = explicitName(element)
    // A painted surface may have neither DOM text nor an accessible name.
    // Provide a way to target it without claiming its pixels are a reading.
    const label = name || owned?.name || (tag === 'canvas' ? 'canvas' : '')
    const description = element.getAttribute('aria-description')?.trim()
    const controlState = isControl(element) ? readControlState(element) : undefined
    const meaningful = label || description || controlState || text || textRuns || isEditingHost(element) || element.hasAttribute('onclick') || element.hasAttribute('tabindex')
      || isNativeClickTarget(element) || ['button', 'a', 'input', 'textarea', 'select', 'summary', 'img', 'video', 'audio'].includes(tag)
    if (!meaningful) continue
    // These sampled geometry facts may include intentional scrolling.
    if (observationIssues.length < 8 && text && clippedTextOwners.has(element))
      observationIssues.push({ kind: 'clipped-text', target: (label || text).slice(0, 120) })
    const width = rect.right - rect.left, height = rect.bottom - rect.top
    const interactive = interactiveControl(element, role)
    if (interactive && box.width > 0 && box.height > 0) {
      const visibleFraction = width * height / (box.width * box.height)
      const scrollable = visibleFraction < 1 && scrollableClip(element, box, rect)
      const x = rect.left + width / 2, y = rect.top + height / 2
      const hit = input.scrollTargets && scrollable && typeof document.elementFromPoint === 'function' ? hitAt(x, y) : undefined
      controls.set(element, { label: label.slice(0, 120) || tag, role: role || tag, x, y, hit })
      // The control can still be visible after its whole caption is clipped.
      // Identify that geometry by tag without reading hidden text.
      if (observationIssues.length < 8 && visibleFraction < 0.8) observationIssues.push({ kind: 'clipped-control', target: label.slice(0, 120) || tag,
        visibleFraction: Math.round(100 * visibleFraction) / 100, ...(scrollable && { scrollable: true }) })
      // The visible slice is entirely under a pinned bar and the centre
      // actually hit it. Resolve by name after scrolling, before any input.
      if (hit && !hitBelongsTo(hit, element) && pinnedOver(hit, element, rect) && suggestScroll(element, true)) continue
      if (!label) suggestScroll(element)
    }
    matchedElements += 1
    const within = interactive ? groupName(element) : undefined
    elements.push({ path: pathOf(element), nodeId: nodeId(element), fingerprint: fingerprint(element, name), tag, role, label,
      ...(within && { within }),
      ...(description && { description }),
      ...(controlState && { controlState }),
      ...(element.matches(':disabled,[aria-disabled="true" i]') && { disabled: true }),
      text, ...(textRuns && { textRuns }), interactive, editable: editable(element),
      ...(editable(element) ? { value: element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement ? element.value : text } : {}),
      rect: { x: rect.left, y: rect.top, width, height } })
  }
  // Report only the observed hit, not a guess about intent or whether
  // another part of a control is clickable. Never actuate it to check.
  // A list of clipped captions must not hide a real hit on a different control.
  const hitIssues: PreviewObservationIssue[] = []
  for (const [element, { label, role, x, y, hit: sampled }] of controls) {
    if (hitIssues.length >= 8 || !document.elementFromPoint) break
    const hit = sampled === undefined ? hitAt(x, y) : sampled
    if (!hit || hitBelongsTo(hit, element)) continue
    let other: Element | null = hit
    while (other && !controls.has(other)) other = parentOf(other)
    // A modal's scrim may be a sibling, outside the hit's ancestor chain.
    const context = {
      ...(visibleModals.some(modal => !within(element, modal)) && { modalBackground: true as const }),
      ...(elements.some(e => e.label === label && (e.role || e.tag) !== role) && { targetRole: role }),
    }
    const evidence = obstruction(hit)
    if (other) hitIssues.push({ kind: 'control-center-hit-other', target: label, hitTarget: controls.get(other)!.label,
      blocker: evidence.blocker, ...context })
    else hitIssues.push({ kind: 'control-center-covered', target: label, ...evidence, ...context })
  }
  observationIssues.unshift(...hitIssues)
  const diagnostics: string[] = []
  if (document.readyState !== 'complete') diagnostics.push(`页面仍在加载：${document.readyState}`)
  for (const image of Array.from(document.images).slice(0, 24)) {
    if (image.complete && image.naturalWidth === 0 && image.getAttribute('src')) {
      const src = image.getAttribute('src')!
      const source = /^data:image\//i.test(src) ? '内嵌图片' : src.slice(0, 180)
      diagnostics.push(`图片加载失败：${source}`)
      if (observationRect(image.getBoundingClientRect(), image)) observationIssues.push({ kind: 'image-load-failed', target: image.alt.slice(0, 120) || source })
    }
  }
  // Geometry is evidence about this instant, never a failure verdict. A running
  // effect may be entirely below the screen even when its panel is active.
  const root = document.scrollingElement
  if (root && root.clientWidth > 0 && root.scrollWidth > root.clientWidth + 1)
    diagnostics.push(`页面内容宽 ${root.scrollWidth}px，视口宽 ${root.clientWidth}px，横向偏移 ${Math.round(root.scrollLeft)}px`)
  let sampled = 0, outside = 0
  for (const animation of document.getAnimations?.().slice(0, 48) ?? []) {
    const effect = animation.effect
    if (animation.playState !== 'running' || !(effect instanceof KeyframeEffect) || !(effect.target instanceof Element)
      || !Number.isFinite(effect.getComputedTiming().endTime) || effect.getComputedTiming().progress === null) continue
    const box = effect.target.getBoundingClientRect()
    if (!box.width || !box.height) continue
    sampled++
    if (box.top >= innerHeight || box.bottom <= 0 || box.left >= innerWidth || box.right <= 0) outside++
  }
  if (outside) diagnostics.push(`本帧采样的 ${sampled} 个限时动画中，${outside} 个目标边界完全在视口外`)
  const fallbackFonts = new Set<string>()
  document.fonts?.forEach(font => { if (font.status === 'error') fallbackFonts.add(font.family.slice(0, 120)) })
  for (const target of [...fallbackFonts].slice(0, 4)) observationIssues.push({ kind: 'font-fallback', target })
  const layoutRoots: ParentNode[] = [document]
  for (let index = 0; index < layoutRoots.length; index++) for (const element of layoutRoots[index]!.querySelectorAll('*'))
    if (element.shadowRoot) layoutRoots.push(element.shadowRoot)
  const observedStages = layoutRoots.flatMap(root => Array.from(root.querySelectorAll('[data-gl-runtime-layout]')))
  for (const stage of observedStages.slice(0, 12)) {
    try {
      const fact = JSON.parse(stage.getAttribute('data-gl-runtime-layout') ?? '{}')
      if (!fact.viewport || !Array.isArray(fact.issues)) continue
      diagnostics.push(`局部布局 ${String(fact.target).slice(0, 120)}：${JSON.stringify({ viewport: fact.viewport,
        contentBox: fact.contentBox, status: fact.status, variant: fact.variant, tried: fact.tried, issues: fact.issues.slice(0, 8),
        needsContentDecision: fact.needsContentDecision }).slice(0, 1800)}`)
    } catch { /* Derived observations do not affect authored content or action facts. */ }
  }
  function inspect(request: HtmlPageInspect): HtmlPageInspection {
    const target = 'nodeId' in request
      ? elements.find(item => item.nodeId === request.nodeId && item.fingerprint === request.fingerprint) : undefined
    const selected = target && resolve(target.path)
    if ('nodeId' in request && !selected) throw new Error('检查位置的句柄已失效，请先重新观察当前 HTML 版本')
    const point = 'x' in request ? request : { x: target!.rect.x + target!.rect.width / 2, y: target!.rect.y + target!.rect.height / 2 }
    const { x, y } = point
    const limitations = new Set<string>()
    const read = Reflect.get(window, Symbol.for('guoling.preview.element-probe')) as
      ((element: Element) => { probe: Probe; registrations: Handler[]; properties: Handler[] }) | undefined
    const relation = (other: Element | null) => {
      if (!other) return
      const name = other.localName + (other.id ? '#' + other.id : [...other.classList].map(token => '.' + token).join(''))
      const index = other.parentNode ? Array.prototype.indexOf.call(other.parentNode.children, other) : -1
      return name.slice(0, 160) + (!other.id && index >= 0 ? ':nth-child(' + (index + 1) + ')' : '')
    }
    const describe = (element: Element): PageHit => {
      const { tag, id, className, rect } = obstruction(element).blocker
      const style = getComputedStyle(element)
      const computed = Object.fromEntries(['pointer-events', 'position', 'z-index', 'display', 'visibility', 'opacity',
        'transform', 'overflow', 'color', 'background-color', 'font-size'].map(name => [name, style.getPropertyValue(name).slice(0, 160)]))
      let evidence: ReturnType<NonNullable<typeof read>> | undefined
      if (element !== document.body && element !== document.documentElement) {
        try { evidence = read?.(element) } catch { /* The live hit remains valid without a source probe. */ }
        if (!evidence) limitations.add('部分命中对象未取得编辑器来源线索。')
      }
      if (tag === 'canvas') limitations.add('Canvas 仅能定位画布元素，未映射内部绘制对象。')
      if (tag === 'iframe') limitations.add('命中顺序只到 iframe 元素，未解析子页面内部命中。')
      const registrations = evidence?.registrations ?? []
      const properties = evidence?.properties ?? []
      if (registrations.length) limitations.add('registeredEvents 仅记录曾注册的手势事件，不保证监听仍有效或已执行。')
      return { tag, ...(id && { id }), ...(className && { className }), rect, computed, nodeId: nodeId(element),
        parent: relation(parentOf(element)), previousSibling: relation(element.previousElementSibling), nextSibling: relation(element.nextElementSibling),
        ...(element === selected && { selected: true }),
        ...(properties.length && { eventProperties: properties.map(item => item.type) }),
        ...(registrations.length && { registeredEvents: registrations.map(item => item.type) }),
        ...(evidence && { probe: evidence.probe, dynamic: evidence.probe.dynamic, handlers: [...registrations, ...properties] }) }
    }
    // The deepest open root's native stack keeps non-interactive overlays and
    // the underlying controls in hit order, independent of the editor pick.
    const owner = hitAt(x, y)?.getRootNode()
    const stack = (owner instanceof ShadowRoot ? owner : document).elementsFromPoint(x, y)
    const hits = stack.slice(0, 10).map(describe)
    if (!stack.length) limitations.add('该位置没有命中对象。')
    if (stack.length > hits.length) limitations.add('只列出最前面的 10 层命中对象。')
    const index = selected ? stack.indexOf(selected) : -1
    if (index >= hits.length) limitations.add('选定对象在原生命中顺序的第 ' + (index + 1) + ' 层。')
    const selectedOutsideHits = selected && (index < 0 || index >= hits.length) ? describe(selected) : undefined
    return { point, hits, ...(selectedOutsideHits && { selectedOutsideHits }), ...(limitations.size && { limitations: [...limitations] }) }
  }
  return { url: location.href, title: document.title.slice(0, 240), readyState: document.readyState,
    ...(scrollTargets.length && visibleModals.every(item => item === modal) && { scrollTargets }),
    ...(input.inspect && { inspection: inspect(input.inspect) }),
    pageIndex: courseScenes.length ? Math.max(0, courseIndex) : visibleIndex < 0 ? 0 : visibleIndex,
    pageCount: courseScenes.length || pages.length || 1,
    structure,
    diagnostics: diagnostics.slice(0, 32), elements, observationIssues, matchedElements, viewport: { width: innerWidth, height: innerHeight } }
}

export function htmlActionScript(input: HtmlPageOperation, waitForEntry = false): string {
  // Only the first hit test can wait. It sends no event. A real overlay,
  // an indefinite animation or a still-disabled control remains blocked.
  if (waitForEntry) return `(async () => {
    const prepare = ${htmlActionPageOperation.toString()}, input = ${JSON.stringify(input)}, pending = [];
    const result = prepare(input, animation => pending.push(animation.finished));
    if (!pending.length) return result;
    await Promise.allSettled(pending);
    return { ...prepare(input), waitedForEntry: true };
  })()`
  return `(${htmlActionPageOperation.toString()})(${JSON.stringify(input)})`
}
