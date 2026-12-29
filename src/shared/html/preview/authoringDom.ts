import type { ComponentAuthorBinding, ComponentAuthorRecord, ComponentAuthorScope, ComponentAuthorGeometryObservation, ComponentAuthorGeometry, ComponentAuthorSpotInput } from './contracts'
import { captionFormat } from './workbookCaption'
import { componentPaintStack } from './paintHit'
import { imageFrame } from './imageFrame'
import { observeDragBasis } from './dragBasis'
import { htmlAuthorClasses } from '../htmlAuthorClasses'
import { htmlImageLayout, htmlImageLayoutSource, htmlInlineImageStyle, type HtmlParagraphLayout } from '../htmlInlineImageStyle'
import { svgShapeKeys } from '../inlineGraphic'

export type PreviewTranslations = WeakMap<Node, { before: string | null; after: string | null }>

/** Author-content invalidation shared by the adapter and the HTML observer.
 * A synchronous paint read can temporarily override inline pointer-events;
 * a restored attribute has no authored change for either consumer to rescan.
 * Self contained for the embedded HTML adapter. Observe attributeOldValue.
 */
export function authoringMutationRoots(records: readonly MutationRecord[], moves?: PreviewTranslations): Node[] {
  const attributes = new Map<Node, Map<string, string | null>>()
  const key = (record: MutationRecord) => `${record.attributeNamespace ?? ''}\0${record.attributeName}`
  for (const record of records) if (record.type === 'attributes') {
    let first = attributes.get(record.target)
    if (!first) { first = new Map(); attributes.set(record.target, first) }
    if (!first.has(key(record))) first.set(key(record), record.oldValue)
  }
  const hint = (node: Node): boolean => {
    for (let current: Node | null = node.nodeType === 3 ? node.parentNode : node; current;) {
      if (current.nodeType === 1 && (current as Element).closest('[data-html-preview-edit-markers],[data-html-preview-placeholder]')) return true
      const tree = current.getRootNode()
      current = tree.nodeType === 11 && 'host' in tree ? (tree as ShadowRoot).host : null
    }
    return false
  }
  return records.filter(record => {
    if (hint(record.target)) return false
    if (record.type === 'childList') return [...record.addedNodes, ...record.removedNodes].some(node => !hint(node))
    if (record.type === 'attributes') {
      const before = attributes.get(record.target)!.get(key(record))
      const after = (record.target as Element).getAttributeNS(record.attributeNamespace, record.attributeName!)
      const move = record.attributeName === 'style' && !record.attributeNamespace && moves?.get(record.target)
      return before !== after && !(move && move.before === before && move.after === after)
    }
    return true
  }).map(record => record.target)
}

export function splitCssAxes(value: string) {
  const result: string[] = []; let start = 0, depth = 0
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '(') depth++
    else if (value[index] === ')') depth--
    else if (!depth && /\s/.test(value[index]!)) {
      if (index > start) result.push(value.slice(start, index)); start = index + 1
    }
  }
  if (start < value.length) result.push(value.slice(start))
  return result
}

export interface DomAuthorObservation {
  node: Text | HTMLElement | SVGSVGElement | SVGUseElement | SVGGeometryElement
  authorKey: string
  record: ComponentAuthorRecord
  initialValue: string
  bindingStatus: 'bound' | 'unresolved'
  geometry?: ComponentAuthorGeometryObservation
  textStyle?: ComponentAuthorSpotInput['textStyle']
  layerPath?: ComponentAuthorBinding['path']
}

/** Select a script edit only for the exact text actually observed at the field. */
export function atTextRevision(record: ComponentAuthorRecord, value: string | null | undefined): ComponentAuthorRecord {
  if (!record.binding.textVersion || !record.binding.textRevision || record.binding.textRevision.baseline !== value) return record
  const { textRevision, textVersion: _, ...binding } = record.binding
  const overrides = { ...record.overrides }
  if (textRevision.text === undefined) delete overrides.text
  else overrides.text = textRevision.text
  return { ...record, binding: { ...binding, baseline: value }, overrides }
}

/** Keep the exact live spelling, including its separator, decimal and unit. */
export function webReadoutTail(binding: ComponentAuthorBinding, value: string) {
  const slot = binding.textSlot
  if (!slot) return
  const head = binding.baseline + slot.separator
  if (value.startsWith(head) && value.endsWith(slot.suffix)
    && /^[+-]?\d+(?:[.,]\d+)?$/.test(value.slice(head.length, value.length - slot.suffix.length)))
    return value.slice(binding.baseline.length)
}

// Text and non-interactive readouts can share their paragraph's frame.
// Keep the same set when walking live descendants and locating the source.
export const textRunTags = /^(?:abbr|b|bdi|bdo|cite|code|data|del|dfn|em|i|ins|kbd|mark|output|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr)$/

/** DOM scope depths are measured from each field. Compare keys from the
 * shared paragraph instead. A key on an inline child is local to that child. */
export function textBlockAddress(binding: ComponentAuthorBinding, scope: ComponentAuthorScope = {}, inlineType = textRunTags) {
  let end = binding.path.length
  while (end && inlineType.test(binding.path[end - 1]!.tag)) end--
  const path = binding.path.slice(0, end), normalized: ComponentAuthorScope = {}
  // Compare lines of the same button by its structural position. Its spoken
  // summary may already reflect the next selection when a second drag starts.
  const block = path.at(-1)
  if (block?.tag === 'button' && block.attributes?.['aria-label']) {
    const { 'aria-label': _, ...attributes } = block.attributes
    path[end - 1] = { ...block, attributes: Object.keys(attributes).length ? attributes : undefined }
  }
  for (const [key, value] of Object.entries(scope)) {
    const fact = /^dom:(\d+):(.+)$/.exec(key)
    if (!fact) { normalized[key] = value; continue }
    const depth = Number(fact[1]) - (binding.path.length - end)
    if (depth < 0) return
    normalized[`dom:${depth}:${fact[2]}`] = value
    // A keyed item can move in its list while retaining its saved anchor.
    const at = end - depth - 1
    if (at >= 0 && value && /-(id|key)$/.test(fact[2]!)) path[at] = { ...path[at]!, index: 0 }
  }
  return { path, scope: normalized }
}

type Target = DomAuthorObservation['node']
interface DomAuthorOptions {
  records(): Record<string, ComponentAuthorRecord>
  sourceHtml?(): string | undefined
  inlineGraphics?: boolean | 'frame'
  /** The HTML editor may move an illustration together with its hit areas. */
  interactionFrame?(element: Element): Element
  /** The host projects viewport geometry together with DOM client rects. */
  viewportGeometry?: boolean
  /** Parser document identity, shared by observation and record rebinding. */
  scope?: ComponentAuthorScope
  resolveResource?(reference: string): string | undefined
  matchesResource?(reference: string, liveUrl: string): boolean
  resourceReference?(url: string): string | undefined
  originalText?(node: Text): string | undefined
  claimText?(node: Text, text: string | null): void
  onChange?(): void
  observeRefresh?(refresh: () => void): void
  /** Early HTML bootstrap may retain closed roots without changing their mode. */
  shadowRoot?(host: Element): ShadowRoot | null | undefined
  report?(authorKey: string, status: 'bound' | 'unmounted' | 'unresolved'): void
}

/** One resolver and redraw loop for both saved HTML and editing. Keep runtime
 * dependencies explicit because the standalone document embeds this function. */
function mountDomRecords(root: HTMLElement, options: DomAuthorOptions,
  mutationRoots = authoringMutationRoots, cssAxes = splitCssAxes,
  readoutTail = webReadoutTail, unitFormat = captionFormat, address = textBlockAddress, authorClasses = htmlAuthorClasses, imageStyle = htmlInlineImageStyle,
  shapeKeys = svgShapeKeys, observedRecord = atTextRevision, imageLayout: typeof htmlImageLayout | null = htmlImageLayout, inlineType = textRunTags) {
  type Container = Element | ShadowRoot
  type Path = ComponentAuthorBinding['path']
  type Property = { original: string | null; applied: string | null; priority?: string; computed?: string }
  type Styles = Map<string, Property>
  type Styled = HTMLElement | SVGElement
  // A button can retain its frame while the program replaces all its labels.
  type Applied = { node?: Target; element: Styled; content?: Property; attributes: Map<Element, Map<string, Property>>; styles: Styles;
    illustration?: { image: HTMLImageElement; paragraph: HTMLParagraphElement; styles: Styles; layout?: HtmlParagraphLayout;
      free?: boolean; resize?: ResizeObserver }
    control?: { element: Styled; styles: Styles }; basis?: Element; resize?: ResizeObserver }
  type ValueIndex = Map<string, Target[]>
  type ScanLookup = { elements: Map<string, Container[]>; scopes: WeakMap<Element, ComponentAuthorScope>;
    sourceButtons?: DocumentFragment;
    imageStep?: NonNullable<ComponentAuthorGeometryObservation['imageStep']> | null;
    keyedFields?: Map<string, Element[]>;
    paths: WeakMap<Container, Path>; indices: WeakMap<Element, number>; indexedParents: WeakSet<Container>;
    values: Map<string, ValueIndex>; nodeIndexes: WeakMap<Target, Set<ValueIndex>>; contexts: WeakMap<Container, string | null> }
  let lookup: ScanLookup | undefined
  const withLookup = <Value,>(work: () => Value): Value => {
    if (lookup) return work()
    lookup = { elements: new Map(), scopes: new WeakMap(), paths: new WeakMap(), indices: new WeakMap(), indexedParents: new WeakSet(),
      values: new Map(), nodeIndexes: new WeakMap(), contexts: new WeakMap() }
    try { return work() } finally { lookup = undefined }
  }
  const doc = root.ownerDocument, win = doc.defaultView!
  const descriptions = new WeakMap<Node, { scope: string; observation: DomAuthorObservation }>()
  const observedNodes = new Map<string, Target>()
  // Keep only the last detached batch, without retaining the detached DOM.
  // A list may first paint an empty loading state, then rebuild on another tick.
  const detached = new Map<string, Omit<DomAuthorObservation, 'node'>>()
  const previews = new Map<string, { node: Target; record: ComponentAuthorRecord; geometry: ComponentAuthorGeometry; frame?: Element }>()
  const active = new Map<string, Applied>(), statuses = new Map<string, string>()
  // A floated illustration belongs to the text record. Keep the program's
  // child indices and editable text runs independent of this projection.
  const illustrations = new WeakSet<Node>()
  const displayOnly = (node: Node) => {
    if (node.nodeType === 1) return illustrations.has(node) || imageLayout?.gap(node)
    if (node.nodeType !== 3) return false
    const run = imageLayout?.textRun(node as Text)
    return !!run && run.fragments[0] !== node
  }
  const sourceChildren = (parent: Container | DocumentFragment) => parent.firstElementChild && illustrations.has(parent.firstElementChild)
    ? [...parent.children].filter(child => !displayOnly(child)) : parent.children
  // Framework anchors and our own text-origin comments do not occupy any
  // space. Keep them in the DOM for binding, out of single-field checks.
  const sourceNodes = (parent: ParentNode) => [...parent.childNodes].filter(node =>
    (node.nodeType === 1 || node.nodeType === 3) && !displayOnly(node))
  const liveButtons = new WeakMap<ComponentAuthorBinding, WeakRef<HTMLButtonElement> | null>()
  let disposed = false, queued = false, refreshing = false, observationActive = true, dirty = false
  let explicitActive = true, runtimeActive = true
  let reactScopes = new WeakMap<Element, ComponentAuthorScope>()
  const shadowOf = (host: Element) => options.shadowRoot?.(host) ?? host.shadowRoot
  const hostOf = (node: Node | null): Element | undefined => node?.nodeType === 11 && 'host' in node ? (node as ShadowRoot).host : undefined
  const parentOf = (element: Element): Element | null => element.parentElement ?? hostOf(element.parentNode) ?? null
  const within = (node: Node): boolean => {
    for (let current: Node | undefined = node; current; current = hostOf(current.getRootNode())) if (root.contains(current)) return true
    return false
  }
  const containerOf = (node: Target): Container => node.nodeType === 3 ? node.parentNode as Container : node as Element
  const elementOf = (node: Target) => node.nodeType === 3 ? node.parentElement ?? hostOf(node.parentNode)! : node as Element
  const nodesWithin = (start: Node) => {
    const result: Node[] = [], stack: Node[] = [...start.childNodes].reverse()
    if (start.nodeType === 1) { const shadow = shadowOf(start as Element); if (shadow) stack.push(shadow) }
    while (stack.length) {
      const node = stack.pop()!
      // Hint chrome can have an open shadow root; closest() inside that root
      // does not cross its host. It is never author content or an observed root.
      if (node.nodeType === 1 && (illustrations.has(node) || (node as Element).matches('[data-html-preview-edit-markers],[data-html-preview-placeholder]'))) continue
      result.push(node)
      stack.push(...[...node.childNodes].reverse())
      if (node.nodeType === 1) { const shadow = shadowOf(node as Element); if (shadow) stack.push(shadow) }
    }
    return result
  }
  const contentRoots = (): Array<HTMLElement | ShadowRoot> => [root, ...nodesWithin(root).filter(node => node.nodeType === 11 && 'host' in node) as ShadowRoot[]]
  // A CSS drawing is discovered from the paint at the pointer, never by
  // requesting computed styles for every element in the document.
  const artwork = new WeakSet<Node>()
  type Drawing = HTMLElement | SVGSVGElement | SVGUseElement | SVGGeometryElement
  const symbolInstance = (node: Node): node is SVGUseElement => node instanceof win.SVGElement && node.localName === 'use'
  const shape = (node: Node): node is SVGGeometryElement =>
    !!win.SVGGeometryElement && node instanceof win.SVGGeometryElement && node.localName !== 'line'
  // A video keeps its own geometry even when its src, sources or poster
  // change. Only the HTML editor exposes this frame, not the player.
  const videoFrame = (node: Node): node is HTMLVideoElement =>
    options.inlineGraphics === 'frame' && node instanceof win.HTMLElement && node.localName === 'video'
  const graphic = (node: Node): node is Drawing =>
    artwork.has(node) || videoFrame(node) || node instanceof win.HTMLCanvasElement || node instanceof win.SVGSVGElement && !node.ownerSVGElement || symbolInstance(node) || shape(node)
  const pathOf = (use: SVGUseElement) => {
    const ref = use.href.baseVal
    if (!ref.startsWith('#')) return
    const source = (use.getRootNode() as Document | ShadowRoot).getElementById(ref.slice(1))
    if (source instanceof win.SVGPathElement && source.ownerSVGElement === use.ownerSVGElement) return source
  }
  const movableDrawing = (node: Node): node is Drawing => {
    if (artwork.has(node)) return true
    if (videoFrame(node)) return !node.closest('[contenteditable]')
    // aria-hidden and a surrounding control affect playback, not whether
    // a visible illustration has its own authoring frame.
    if (options.inlineGraphics === 'frame' && node instanceof win.SVGSVGElement)
      return !node.ownerSVGElement && !node.closest('[contenteditable]')
    if (!options.inlineGraphics || !graphic(node) || node.closest('button,a[href],[contenteditable]')
      || node.parentElement?.closest('[role="button"],[role="link"]')) return false
    // The page editor moves a drawing by its outer frame. Its element
    // inspector still owns individual paths and drawing internals.
    if (options.inlineGraphics === 'frame' && (shape(node) || symbolInstance(node))) return false
    if (!shape(node) && !(symbolInstance(node) && pathOf(node))) return !node.closest('[aria-hidden="true"]')
    // Decorative does not mean invisible. Keep control icons, reusable definitions
    // and professional chart ink with the objects that already own their edits.
    if (node.closest('defs,symbol,clipPath,mask,pattern,marker,[data-cw-move-anchor],figure[data-trial-table]')) return false
    const style = win.getComputedStyle(node)
    return style.pointerEvents !== 'none' && (style.fill.startsWith('rgb(') && Number(style.fillOpacity) > 0
      || (node.localName === 'path' || symbolInstance(node)) && style.stroke !== 'none' && Number(style.strokeOpacity) > 0 && parseFloat(style.strokeWidth) > 0)
  }
  const valueOf = (node: Target) => node.nodeType === 3 ? imageLayout?.textRun(node as Text)?.text ?? node.nodeValue ?? ''
    : node instanceof win.HTMLImageElement ? node.getAttribute('src') ?? '' : ''
  // A marker identifies only the text it arrived with. It cannot be
  // inherited by a replacement node or by a later external text write.
  const marked = new WeakMap<Node, Node>()
  const replaced = new WeakSet<Node>()
  const ownWrites = new WeakSet<Node>()
  const originOf = (node: Node) => {
    const mark = node.nextSibling
    if (!mark || mark.nodeType !== 8 || replaced.has(node)) return
    const key = /^cw-text:(t[\w-]+)$/.exec(mark.nodeValue ?? '')?.[1]
    if (!key || marked.has(mark) && marked.get(mark) !== node) return
    marked.set(mark, node)
    return key
  }
  const setText = (node: Text, value: string | null) => {
    for (const fragment of imageLayout?.textRun(node)?.fragments.slice(1) ?? []) fragment.remove()
    if (originOf(node)) ownWrites.add(node)
    node.nodeValue = value ?? ''
  }
  const authorValueOf = (node: Target) => node.nodeType === 3 ? options.originalText?.(node as Text) ?? valueOf(node)
    : options.resourceReference?.(valueOf(node)) ?? valueOf(node)
  const contextValueOf = (element: Container) => {
    if (lookup?.contexts.has(element)) return lookup.contexts.get(element)!
    const value = readContextValue(element)
    lookup?.contexts.set(element, value)
    return value
  }
  const readContextValue = (element: Container) => {
    const walker = doc.createTreeWalker(element, 4), values: string[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // The anchor itself is editable. A renamed heading is still the
      // original scene, including in standalone adapters without page rules.
      if (displayOnly(node)) continue
      const key = descriptions.get(node)?.observation.authorKey, state = key ? active.get(key) : undefined
      values.push(state?.node === node && state.content && valueOf(node as Text) === state.content.applied
        ? state.content.original ?? '' : authorValueOf(node as Text))
    }
    return values.join('')
  }
  const eligible = (node: Node): node is Target => node.nodeType === 1 && !illustrations.has(node) && ((node as Element).localName === 'img' || movableDrawing(node))
    || node.nodeType === 3 && Boolean(node.nodeValue?.trim()) && Boolean(node.parentElement ?? hostOf(node.parentNode))
      && !elementOf(node as Text).closest('script,style,noscript,template,textarea,title,option,video,[contenteditable],[data-html-preview-edit-markers],[data-html-preview-placeholder]')
  // The unique caption can still move its control after a separate icon edit.
  const controlSelector = 'button,a[href],[role="button"],[role="link"]'
  const blockAddress = (binding: ComponentAuthorBinding, scope?: ComponentAuthorScope) => address(binding, scope, inlineType)
  // A positioned block of typography can itself be a button. Keep each run
  // addressable, but never promote a paragraph to its panel or swallow a child control.
  const textBlockOf = (field: Element) => {
    let box: Element | null = field
    while (box && inlineType.test(box.localName)) box = box.parentElement
    if (!(box instanceof win.HTMLElement) || box === root || !within(box) || !sourceChildren(box).length) return
    const button = box.localName === 'button'
    if (button ? box.closest('[contenteditable]') || box.parentElement?.closest(controlSelector)
      : !/^(?:div|p|blockquote|h[1-6])$/.test(box.localName) || box.closest(controlSelector + ',[contenteditable],[tabindex],[onclick]') || box.onclick) return
    const css = win.getComputedStyle(box)
    // Headings and paragraphs also form a movable unit in normal flow. A
    // heading can use flex to align an emphasized word and its decoration.
    const prose = /^(?:p|blockquote|h[1-6])$/.test(box.localName)
      || box.localName === 'div' && box.querySelector('br') !== null
    const layout = (prose || button) && /^(?:inline-)?(?:flex|grid)$/.test(css.display)
    if (!/^(absolute|fixed)$/.test(css.position) && !((prose || button) && /^(static|relative)$/.test(css.position))
      || css.display !== 'block' && css.display !== 'flow-root' && !layout
      || !box.offsetParent && css.position !== 'fixed' || shadowOf(box)) return
    for (const child of box.querySelectorAll('*')) {
      if (displayOnly(child)) continue
      // A decorative swatch inside a button can include its own SVG or IMG.
      // Check every descendant so a nested action still disqualifies the block.
      if (button && box.contains(child.closest('[aria-hidden="true"]'))
        && (child instanceof win.SVGElement || child instanceof win.HTMLElement && (inlineType.test(child.localName) || child.localName === 'img'))
        && !child.matches('a,text,foreignObject,[role],[contenteditable],[tabindex],[onclick]') && !child.onclick && !shadowOf(child)) continue
      // A decorative flourish travels with its heading. Do not swallow SVG
      // labels, links or interactive targets into the text frame.
      if (child instanceof win.SVGElement && child.closest('svg[aria-hidden="true"]')
        && !child.matches('text,foreignObject,a,[tabindex],[onclick]') && !child.onclick) continue
      if (!(child instanceof win.HTMLElement) || !(child.localName === 'br' || inlineType.test(child.localName))
        || child.matches('[role],[contenteditable],[tabindex],[onclick]') || child.onclick || shadowOf(child)) return
      const style = win.getComputedStyle(child)
      const run = style.display === 'inline' || (button || layout && child.parentElement === box) && style.display === 'block'
        || button && /^(?:inline-)?(?:flex|grid)$/.test(style.display)
      if (style.position !== 'static' && !(prose && style.position === 'relative')
        || style.float !== 'none' || !run
        || style.cursor === 'pointer' && (!button || css.cursor !== 'pointer')) return
    }
    return box
  }
  // A software-provided figure can use its visible title as the handle
  // for the whole frame. Its other fields retain independent hit targets.
  const figureOf = (element: Element) => {
    const owner = element.closest('[data-cw-move-anchor]')
    if (owner instanceof win.HTMLElement && owner !== root && owner !== doc.body && within(owner)) return owner
  }
  const figureLabel = (owner: HTMLElement) => {
    const id = owner.dataset.cwMoveAnchor
    if (!id) return
    const title = (owner.getRootNode() as Document | ShadowRoot).getElementById(id)
    if (!title || figureOf(title) !== owner) return
    const nodes = sourceNodes(title)
    if (nodes.length !== 1) return
    const field = nodes[0]!
    if (field.nodeType === 3 && eligible(field)) return field
  }
  const controlOf = (element: Element) => {
    const owner = element.closest(controlSelector)
    if (owner instanceof win.HTMLElement && owner !== root && within(owner)) return owner
    const figure = element.id && figureOf(element)
    if (figure && figureLabel(figure)?.parentElement === element) return figure
  }
  // SVG transforms belong to <text>. A tspan can own the style of its run,
  // but may move the whole label only when there are no neighbouring runs.
  const svgLabelOf = (field: Element) => {
    if (field.namespaceURI !== 'http://www.w3.org/2000/svg' || !/^(text|tspan)$/.test(field.localName)) return
    const label = field.closest('text')
    if (label && within(label) && nodesWithin(label).filter(eligible).length === 1) return label
  }
  const ordered = (scope: ComponentAuthorScope) => JSON.stringify(Object.entries(scope).sort(([a], [b]) => a.localeCompare(b)))

  // React keys and explicit data IDs identify repeated program items. Read the
  // current committed tree, never mutate its fibers or treat hook state as data.
  // DOM adapters still work when a framework does not expose this information.
  const readReactScopes = () => {
    reactScopes = new WeakMap()
    const roots = new Set<any>()
    for (const element of [root, ...nodesWithin(root).filter(node => node.nodeType === 1) as Element[]]) {
      const name = Object.keys(element).find(key => key.startsWith('__reactFiber$'))
      if (!name) continue
      let fiber = (element as unknown as Record<string, any>)[name]
      while (fiber?.return) fiber = fiber.return
      if (fiber?.stateNode?.current) roots.add(fiber.stateNode.current)
    }
    const visit = (fiber: any, inherited: ComponentAuthorScope, keyDepth: number) => {
      if (!fiber) return
      const scope = { ...inherited }
      if (fiber.key !== null && fiber.key !== undefined) scope[`react:key:${keyDepth++}`] = String(fiber.key)
      const props = fiber.memoizedProps
      if (props && typeof props === 'object' && typeof fiber.type !== 'string') {
        for (const [name, value] of Object.entries(props)) {
          if (/^(children|ref|active|selected|hover|focus|current|progress)/i.test(name)) continue
          if (/^(id|.*Id|.*Key)$/.test(name) && (typeof value === 'string' || typeof value === 'number')) scope[`react:${name}`] = String(value)
          else if (value && typeof value === 'object' && !Array.isArray(value)) {
            const id = (value as Record<string, unknown>).id
            if (typeof id === 'string' || typeof id === 'number') scope[`react:${name}.id`] = String(id)
          }
        }
      }
      if (fiber.stateNode?.nodeType === 1) reactScopes.set(fiber.stateNode, scope)
      for (let child = fiber.child; child; child = child.sibling) visit(child, scope, keyDepth)
    }
    for (const fiber of roots) visit(fiber, {}, 0)
  }
  const scopeOf = (element: Element): ComponentAuthorScope => {
    const cached = lookup?.scopes.get(element)
    if (cached) return cached
    const scope = { ...reactScopes.get(element), ...options.scope }
    let depth = 0
    for (let current: Element | null = element; current && within(current); current = parentOf(current)) {
      for (const attribute of [...current.attributes]) {
        if (/^data-(?:(?:item|record|entity|author|state|scene|view)-)?(?:id|key|state)$/.test(attribute.name))
          scope[`dom:${depth}:${attribute.name}`] = attribute.value
      }
      depth++
      if (current === root) break
    }
    lookup?.scopes.set(element, scope)
    return scope
  }
  // Use attribute equality selectors from the author's program as additional
  // path constraints. Sibling data values alone may merely show today's
  // availability. This does not infer a data write or execute a handler.
  let selectorNames: Set<string> | undefined
  const buttonSelector = (name: string) => {
    if (!selectorNames) {
      selectorNames = new Set<string>()
      for (const script of doc.scripts) {
        if (script.src || script.id.startsWith('cw-html-') || (script.type && !/^(module|(?:text|application)\/javascript)$/i.test(script.type))) continue
        for (const match of script.textContent.matchAll(/\[\s*(data-[\w-]+)\s*=/gi)) selectorNames.add(match[1]!.toLowerCase())
      }
    }
    return selectorNames.has(name)
  }
  const attributesOf = (element: Element): Record<string, string> => {
    const attributes: Record<string, string> = {}
    for (const name of ['id', 'role', 'aria-label', 'name', 'aria-controls', 'aria-labelledby']) {
      // Canvas descriptions often announce the current result after each
      // click. Keep a stable drawing address and report the label separately.
      if (name === 'aria-label' && graphic(element) && element.id) continue
      const value = element.getAttribute(name)
      if (value) attributes[name] = value
    }
    if (element.localName === 'button') {
      if (element.getAttribute('value')) attributes.value = element.getAttribute('value')!
      for (const { name, value } of element.attributes) if (name.startsWith('data-') && !name.startsWith('data-cw-')
        && /^[\p{L}_][\p{L}\p{N}_-]*$/u.test(value) && !/^(true|false)$/i.test(value)
        && buttonSelector(name)) attributes[name] = value
    }
    if (element.matches('text[data-chart-value-tick="true"]') && element.closest('figure[data-trial-table][data-id] #trial-chart'))
      attributes['data-chart-value-tick'] = 'true'
    if (element.localName === 'path' && element.hasAttribute('data-cw-author-key'))
      attributes['data-cw-author-key'] = element.getAttribute('data-cw-author-key')!
    if (!element.id && (shape(element) || symbolInstance(element))) for (const name of shapeKeys(element.localName) ?? []) {
      const value = element.getAttribute(name)
      if (value) attributes[name] = value
    }
    const href = element.localName === 'a' && element.getAttribute('href')
    if (href && href.startsWith('#') && href.length > 1) attributes.href = href
    // Structural classes help distinguish local regions, but UI state classes
    // must not retire an address whenever the selected line changes.
    const classes = authorClasses(element.localName, element.classList.value)
    if (classes.length) attributes.class = classes.join(' ')
    return attributes
  }
  const pathFor = (element: Container): Path => {
    const cached = lookup?.paths.get(element)
    if (cached) return cached
    if (lookup) {
      if (element === root) return []
      if (element.nodeType === 11) return [...pathFor((element as ShadowRoot).host), { tag: '#shadow-root', index: 0 }]
      const parent = element.parentNode as Container | null
      if (parent && !lookup.indexedParents.has(parent)) {
        [...sourceChildren(parent)].forEach((child, index) => lookup!.indices.set(child, index))
        lookup.indexedParents.add(parent)
      }
      const attributes = attributesOf(element as Element)
      const path = [...(parent && within(parent) ? pathFor(parent) : []), { tag: (element as Element).localName, index: lookup.indices.get(element as Element) ?? 0,
        ...(Object.keys(attributes).length ? { attributes } : {}) }]
      lookup.paths.set(element, path)
      return path
    }
    const path: Path = []
    for (let current: Container | null = element; current && current !== root; current = current.nodeType === 11 ? (current as ShadowRoot).host : current.parentNode as Container | null) {
      if (current.nodeType === 11) { path.unshift({ tag: '#shadow-root', index: 0 }); continue }
      const attributes = attributesOf(current as Element)
      path.unshift({ tag: (current as Element).localName, index: current.parentNode && 'children' in current.parentNode ? [...sourceChildren(current.parentNode as Container)].indexOf(current as Element) : 0,
        ...(Object.keys(attributes).length ? { attributes } : {}) })
    }
    return path
  }
  // Reused dialogs can display the same value in the same field in two
  // different views. Compare the retained classes as a set on both paths.
  const dialogView = (tag: string, role?: string, value = '') =>
    tag === 'dialog' || role === 'dialog' || role === 'alertdialog'
      ? [...new Set(authorClasses(tag, value))].sort().join(' ') : undefined
  const matches = (element: Element, step: Path[number]) => element.localName === step.tag
    && !(step.tag === 'path' && step.attributes?.d && !step.attributes['data-cw-author-key'] && element.hasAttribute('data-cw-author-key'))
    && Object.entries(step.attributes ?? {}).every(([name, value]) => name === 'class'
      ? authorClasses(step.tag, value).every(token => element.classList.contains(token)) : element.getAttribute(name) === value)
  const elementsFrom = (start: Container | DocumentFragment, path: Path, marker = false): Container[] => {
    let candidates: (Container | DocumentFragment)[] = [start]
    for (const step of path) {
      // Navigation markers intentionally store only a short id/href/label path.
      const view = marker ? undefined : dialogView(step.tag, step.attributes?.role, step.attributes?.class)
      if (!marker && step.tag === 'button' && step.attributes) {
        // Keep the original ancestors. Only pass through new layout wrappers
        // on the way to a control addressed by the program's own selector.
        // Resolve the action before its label: the font or caption of a copy
        // must not decide which of two identical actions gets a saved move.
        const selectors = Object.entries(step.attributes).filter(([name]) => name.startsWith('data-') && buttonSelector(name))
        if (selectors.length) {
          candidates = candidates.flatMap(parent => {
            const buttons: Element[] = [], children = [...sourceChildren(parent)]
            for (const child of children) {
              if (child.localName === 'button' && selectors.every(([name, value]) => child.getAttribute(name) === value))
                buttons.push(child)
              else if ((child.localName === 'div' || child.localName === 'span')
                && !child.matches('[id],[role],[aria-label],[aria-labelledby],[name]')) children.push(...sourceChildren(child))
            }
            return buttons.length === 1 && matches(buttons[0]!, step) ? buttons : []
          })
          continue
        }
      }
      candidates = step.tag === '#shadow-root'
        ? candidates.flatMap(parent => parent.nodeType === 1 ? shadowOf(parent as Element) ?? [] : [])
        : candidates.flatMap(parent => [...sourceChildren(parent)].filter(child => matches(child, step)
          && (view === undefined || dialogView(step.tag, step.attributes?.role, child.classList.value) === view)))
    }
    return candidates as Container[]
  }
  const elementsAt = (path: Path, marker = false): Container[] => {
    const key = JSON.stringify([marker, path.map(({ tag, attributes }) => ({ tag, attributes }))])
    const cached = lookup?.elements.get(key)
    if (cached) return cached
    const candidates = elementsFrom(root, path, marker)
    lookup?.elements.set(key, candidates)
    return candidates
  }
  const sameScope = (element: Container, scope?: ComponentAuthorScope) => ordered(scopeOf(element.nodeType === 11 ? (element as ShadowRoot).host : element as Element)) === ordered(scope ?? {})
  // A startup script can replace a counter before the first observation.
  // Match its frame against inert markup, never its new text or sibling index.
  const initialButton = (record: ComponentAuthorRecord) => {
    const path = record.binding.path
    if (path.at(-1)?.tag !== 'button' || record.binding.textSlot || record.binding.textIndex) return
    const current = elementsAt(path).filter(element => sameScope(element, record.scope))
    const button = current[0]
    if (current.length !== 1 || !(button instanceof win.HTMLButtonElement)) return
    const html = options.sourceHtml?.()
    if (!html) return
    const scan = lookup!
    if (!scan.sourceButtons) {
      const template = doc.createElement('template')
      template.innerHTML = html
      scan.sourceButtons = template.content
    }
    const original = elementsFrom(scan.sourceButtons, path[0]?.tag === 'body' ? path.slice(1) : path)
    const source = original[0]
    if (original.length !== 1 || !(source instanceof win.HTMLButtonElement) || source.children.length ||
      source.textContent !== record.binding.baseline) return
    const identity = ['id', 'name', 'value', 'onclick', 'data-guoling-compiled-event', 'data-cw-author-key']
    if (!identity.some(name => source.getAttribute(name)) ||
      !identity.every(name => source.getAttribute(name) === button.getAttribute(name))) return
    return button
  }
  // A text-block drag belongs to the button, even when its caption and
  // accessible summary have been replaced. Keep the entire surrounding scene
  // and item scope. A sibling index or the new caption cannot break a tie.
  const buttonFrame = (record: ComponentAuthorRecord) => {
    const geometry = record.overrides.geometry
    if (!(geometry?.textBlock || geometry?.control) || record.binding.context?.length) return
    const address = blockAddress(record.binding, record.scope)
    const step = address?.path.at(-1)
    if (!address || step?.tag !== 'button') return
    const live = liveButtons.get(record.binding)?.deref()
    // A counter can replace its label on every click. The same mounted node
    // can also be reused for another action, so keep its button path and scope.
    if (geometry.control) {
      if (liveButtons.has(record.binding)) return live && elementsAt(address.path).includes(live) && sameScope(live, address.scope) ? live : undefined
      const button = initialButton(record)
      // A later mutation must not claim an ambiguous or absent startup target.
      liveButtons.set(record.binding, button ? new WeakRef(button) : null)
      return button
    }
    const attributes = { ...step.attributes }
    // Selection can change the class list on a still-mounted control. Never
    // drop that constraint when transferring the placement to a new element.
    const changed = live && attributes.class && !matches(live, step)
    if (changed) {
      attributes.class = authorClasses('button', attributes.class!).filter(name => live.classList.contains(name)).join(' ')
      address.path[address.path.length - 1] = { ...step, attributes }
    }
    if (!attributes.id && !attributes.value && !attributes.class && !Object.keys(attributes).some(name => name.startsWith('data-'))
      && !Object.keys(address.scope).some(key => /^dom:0:.*-(id|key)$/.test(key))) return
    const buttons = elementsAt(address.path).filter(element => sameScope(element, address.scope))
    if (buttons.length === 1 && buttons[0] instanceof win.HTMLButtonElement && (!changed || buttons[0] === live)) return buttons[0]
  }
  // Reuse the program's own current page or step, independently of its order
  // and of badges or counters inside the navigation control.
  const currentImageStep = () => {
    if (lookup?.imageStep !== undefined) return lookup.imageStep ?? undefined
    if (lookup) lookup.imageStep = null
    const markers = root.querySelectorAll('[aria-current="step"],[aria-current="page"]')
    const marker = markers.length === 1 && markers[0]
    if (!marker || !marker.closest('nav,[role="navigation"]')) return
    const path = pathFor(marker).map(({ tag, index, attributes }): Path[number] => {
      const { id, href, 'aria-label': label } = attributes ?? {}
      return { tag, index, ...(id || href || label ? { attributes: id ? { id } : href ? { href } : { 'aria-label': label! } } : {}) }
    })
    if (!path.at(-1)?.attributes || elementsAt(path, true).length !== 1) return
    const step = { path, value: marker.getAttribute('aria-current')! }
    if (lookup) lookup.imageStep = step
    return step
  }
  // DOM scope depths refer to the original tree. Attach each fact to its own
  // path step before dropping layout wrappers, keeping the region and item in order.
  const fieldIdentity = (path: Path, scope: ComponentAuthorScope = {}, legacy = false) => {
    if (!path.length || path.some(step => step.tag === '#shadow-root' || step.attributes?.['data-cw-author-key'])) return
    const facts = new Map<number, ComponentAuthorScope>(), ambient: ComponentAuthorScope = {}
    let keyed = false
    for (const [name, value] of Object.entries(scope)) {
      const dom = /^dom:(\d+):(.+)$/.exec(name)
      if (dom) {
        const depth = Number(dom[1])
        const local = facts.get(depth) ?? {}
        local[dom[2]!] = value; facts.set(depth, local)
        if (value && /-(id|key)$/.test(dom[2]!)) keyed = true
      } else {
        ambient[name] = value
        if (value && name.startsWith('react:key:')) keyed = true
      }
    }
    // Controls already expose a submission value, destination or ARIA
    // relationship in ordinary HTML. Do not require an additional data-id.
    // A use href names reusable ink. Only an anchor href identifies an action.
    const control = !legacy && path.some(({ tag, attributes: a }) => a?.value || tag === 'a' && a?.href || a?.['aria-controls'] || a?.['aria-labelledby'])
    // ARIA relationships can be shared by many distinct actions, e.g. next
    // and previous buttons controlling one panel. Use them to narrow the
    // candidates, without requiring every reference to a panel to be unique.
    if (control && path.some(({ tag, attributes: a }) => a?.value || tag === 'a' && a?.href)) keyed = true
    if (!keyed && !control && !path.some(step => step.attributes?.id)) return
    const identity = path.flatMap(({ tag, attributes }, index) => {
      const depth = path.length - 1 - index, local = facts.get(depth)
      const { id, role, name, 'aria-label': label } = attributes ?? {}
      const values = control && attributes && [attributes.value, tag === 'a' ? attributes.href : undefined, attributes['aria-controls'], attributes['aria-labelledby']]
      const action = values && values.some(Boolean) ? values : undefined
      if (depth && !local && !id && !role && !name && !label && !action && (tag === 'div' || tag === 'span')) return []
      // Earlier projects may have captured an action while it was visited.
      const classes = dialogView(tag, role, attributes?.class)
        ?? (attributes?.class && (!depth || tag === 'button' || tag === 'a')
          ? authorClasses(tag, attributes.class).join(' ') || undefined : undefined)
      return [[tag, id, role, name, label, local && ordered(local), classes, action]]
    })
    return { address: JSON.stringify([ordered(ambient), ordered(facts.get(path.length) ?? {}), identity]), keyed, control }
  }
  const keyedFields = (scan: ScanLookup, leafId?: string) => {
    if (scan.keyedFields) return scan.keyedFields
    // A single hit often asks only about one drawing. Its own id is
    // always part of the address. Keep every duplicate and build the
    // full index only if this read also needs a different group.
    const onlyId = scan.values.size ? undefined : leafId
    const fields = new Map<string, Element[]>()
    for (const node of nodesWithin(root)) {
      if (node.nodeType !== 1) continue
      const element = node as Element
      if (onlyId && element.getAttribute('id') !== onlyId) continue
      if (element.localName !== 'img' && !graphic(element) && !textAt(element, 0)) continue
      const path = pathFor(element), scope = scopeOf(element)
      const identity = fieldIdentity(path, scope)
      if (!identity) continue
      // Existing records without control attributes keep their original
      // address and ambiguity checks, including peers with different values.
      for (const entry of [identity, identity.control && fieldIdentity(path, scope, true)]) {
        if (!entry) continue
        const bucket = fields.get(entry.address) ?? []
        bucket.push(element); fields.set(entry.address, bucket)
      }
    }
    if (!onlyId) scan.keyedFields = fields
    return fields
  }
  type Resolution = { node?: Target; status: 'bound' | 'unmounted' | 'unresolved'; geometryOnly?: true }
  // A source rewrite may add inline formatting around the entire label.
  // Include it in the same candidate set as bare text, so a new bare sibling
  // with the old wording cannot silently take ownership of the edit.
  const textAt = (element: Container, index: number) => {
    let field = element
    while (index === 0 && sourceChildren(field).length === 1) {
      const child = sourceChildren(field)[0]!
      if (!child.matches('span,b,strong,em,i,u,mark,small') || [...field.childNodes].some(node => node.nodeType === 3 && node.nodeValue?.trim())) break
      field = child
    }
    const texts = sourceNodes(field).filter(node => node.nodeType === 3) as Text[]
    if (field === element) return texts[index]
    if (!field.children.length && texts.length === 1 && eligible(texts[0]!)) return texts[0]
  }
  const resolve = (record: ComponentAuthorRecord, previous?: Applied): Resolution => withLookup<Resolution>(() => {
    if (record.kind === 'image' && record.binding.imageSource?.unresolved) return { status: 'unresolved' }
    // One active field per source version. Never search a second time for
    // a different caption if its proven source or node is absent.
    if (record.binding.textRevision && !record.binding.textVersion) return { status: 'unmounted' }
    const revision = record.binding.textRevision
    if (revision) record = observedRecord(record, revision.baseline)
    const scan = lookup!
    const path = record.binding.path.map(({ tag, attributes }) => ({ tag, attributes }))
    const buttonAnchor = record.kind === 'text' && record.overrides.geometry?.textBlock && !!path.at(-1)?.attributes?.id
    const group = JSON.stringify([path, ordered(record.scope ?? {}), record.kind, record.binding.textIndex ?? 0, buttonAnchor, record.binding.textOrigin,
      revision || record.binding.textOrigin ? record.binding.path.map(step => step.index) : undefined])
    let values = scan.values.get(group)
    if (!values) {
      // CSS artwork has no src. Resolve its own path and scope, including
      // the crop container, without searching for a text/image descendant.
      const tag = path.at(-1)?.tag
      const cssFrame = record.kind === 'image' && tag && !['img','svg','canvas'].includes(tag) && !shapeKeys(tag)
      const identity = cssFrame ? undefined : fieldIdentity(record.binding.path, record.scope)
      let fields = identity && keyedFields(scan, path.at(-1)?.attributes?.id).get(identity.address)
      const drawing = record.binding.path.at(-1)
      // Old use records only knew the surrounding scope. Narrow by drawing
      // attributes when present, never by occurrence number.
      if (fields && drawing && shapeKeys(drawing.tag) && !drawing.attributes?.id)
        fields = fields.filter(field => matches(field, drawing))
      // A scene key narrows the region, not the button. Apply the same
      // control facts before checking for repeated fields inside that region.
      const button = fields && record.binding.path.find(step => step.tag === 'button')
      if (fields && button && Object.keys(button.attributes ?? {}).some(name => name.startsWith('data-'))) {
        fields = fields.filter(field => {
          const owner = field.closest('button')
          return owner && matches(owner, button)
        })
      }
      // The original value may match just one duplicate. It cannot prove
      // which copy owns the edit when the item identity itself is repeated.
      if (identity && fields && fields.length > 1) {
        const owner = fields[0]!.closest('[id]')
        if (identity.keyed || fields.some(element => element.closest('[id]') !== owner)) return { status: 'unresolved' }
      }
      let candidates = identity && (identity.keyed || fields?.length === 1) ? fields ?? []
        : elementsAt(record.binding.path).filter(element => sameScope(element, record.scope))
      const origin = record.binding.textOrigin
      // An identified caption can anchor a moved button as its accessible
      // summary changes. Keep the containing scene and all other facts exact.
      if (!origin && !candidates.length && buttonAnchor && path.some(step => step.tag === 'button' && step.attributes?.['aria-label'])) {
        const stable = record.binding.path.map(step => {
          if (step.tag !== 'button' || !step.attributes) return step
          const { 'aria-label': _, ...attributes } = step.attributes
          return { ...step, attributes }
        })
        candidates = elementsAt(stable).filter(element => sameScope(element, record.scope))
        if (candidates.length > 1) return { status: 'unresolved' }
      }
      if (!candidates.length) return { status: 'unmounted' }
      values = new Map()
      for (const element of candidates) {
        if (cssFrame && element instanceof win.HTMLElement) artwork.add(element)
        const node = record.kind === 'image' ? graphic(element) ? element : (element as Element).localName === 'img' ? element as HTMLImageElement : undefined
          : textAt(element, record.binding.textIndex ?? 0)
        if (!node || origin && originOf(node) !== origin) continue
        if (origin || revision) {
          const current = pathFor(element)
          if (current.length !== path.length || current.some((step, i) => record.binding.path[i]?.index !== step.index)) continue
        }
        const value = node.nodeType === 3 ? authorValueOf(node) : valueOf(node)
        const bucket = values.get(value) ?? []; bucket.push(node); values.set(value, bucket)
        const indexes = scan.nodeIndexes.get(node) ?? new Set<ValueIndex>()
        indexes.add(values); scan.nodeIndexes.set(node, indexes)
      }
      scan.values.set(group, values)
    }
    const override = record.kind === 'text' ? record.overrides.text : record.overrides.src
    const resolvedOverride = record.kind === 'image' && override ? options.resolveResource?.(override) ?? override : override
    const baseline = record.kind === 'image' ? options.resolveResource?.(record.binding.baseline) ?? record.binding.baseline : record.binding.baseline
    // A fresh text node displaying the result of an edit elsewhere is still
    // owned by its own original. Retain our painted node via previous below.
    const slot = record.binding.textSlot
    const nodes = new Set([...(slot ? [] : values.get(baseline) ?? []), ...(record.kind === 'image' && resolvedOverride !== undefined ? values.get(resolvedOverride) ?? [] : [])])
    // A worksheet can feed a calculation with its own rounding or cap.
    // Follow the live label in this field, never a projected cell value.
    if (record.workbookReading && record.kind === 'text' && override !== undefined) {
      const unit = unitFormat(baseline, override)
      if (unit) {
        if (values.size === 1) for (const [raw, group] of values) {
          if (unit.display(raw) !== undefined) for (const node of group) nodes.add(node)
        }
        // When several fields share a structural address a different row
        // with the old literal is not evidence that the reading moved.
        if (values.size > 1 && nodes.size === 1) {
          const current = pathFor(containerOf([...nodes][0]!))
          if (current.some((step, i) => step.index !== record.binding.path[i]?.index)) return { status: 'unresolved' }
        }
      }
    }
    // A renamed field may now have a sibling repeating its old caption.
    // A competing field at the old address contradicts a text-only move.
    if (record.kind === 'text' && !slot && nodes.size === 1 && values.size > 1 && !record.binding.context?.length) {
      const [node] = nodes
      const owner = containerOf(node!)
      const step = record.binding.path.at(-1)
      const prior = step && owner.parentElement && sourceChildren(owner.parentElement)[step.index]
      if (prior && prior !== owner && matches(prior, step) && sameScope(prior, record.scope)
        && !fieldIdentity(record.binding.path, record.scope)?.keyed) return { status: 'unresolved' }
    }
    if (slot) {
      const owners = elementsAt(record.binding.path)
      for (const [raw, candidates] of values)
        if (readoutTail(record.binding, raw) !== undefined)
          for (const node of candidates) if (owners.includes(containerOf(node))) nodes.add(node)
      if (previous?.node && !owners.includes(containerOf(previous.node))) previous = undefined
    }
    if (record.kind === 'image' && options.matchesResource) for (const [value, candidates] of values)
      if (options.matchesResource(record.binding.baseline, value) || override !== undefined && options.matchesResource(override, value))
        for (const node of candidates) nodes.add(node)
    if (previous?.node && scan.nodeIndexes.get(previous.node)?.has(values) && valueOf(previous.node) === previous.content?.applied) nodes.add(previous.node)
    if (record.binding.context?.length) {
      // One source can remain visible in several successive scenes. Values
      // of the same anchor are alternatives, distinct anchors must all match.
      const accepted = new Map<Container, Set<string>>()
      for (const { path, value } of record.binding.context) {
        const marker = record.kind === 'image' && (value === 'step' || value === 'page')
        const anchors = elementsAt(path, marker)
        if (anchors.length !== 1) return { status: anchors.length ? 'unresolved' : 'unmounted' }
        if (marker) {
          const current = currentImageStep()
          if (!current || current.value !== value || elementsAt(current.path, true)[0] !== anchors[0]) return { status: 'unmounted' }
          continue
        }
        const anchor = anchors[0]!, values = accepted.get(anchor) ?? new Set<string>()
        accepted.set(anchor, values.add(value))
      }
      for (const [anchor, values] of accepted) if (!values.has(contextValueOf(anchor) ?? '')) return { status: 'unmounted' }
    }
    if (!nodes.size && slot && !slot.allStates) return { status: 'unmounted' }
    if (!nodes.size && (revision || record.binding.textOrigin)) return { status: 'unmounted' }
    // Vite has identified a shared static JSX literal. A source rename keeps
    // the local override only on its unique keyed item and single text leaf.
    if (!nodes.size && !slot && record.kind === 'text' && record.binding.jsxLiteral && values.size === 1
      && fieldIdentity(record.binding.path, record.scope)?.keyed) {
      const matches = [...values.values()][0]!
      const node = matches.length === 1 && matches[0]
      if (node && node.parentNode && sourceNodes(node.parentNode).length === 1) return { node, status: 'bound' }
    }
    // An SVG redraw or a professional chart edit may replace the text node.
    // Only the presentation follows that stable field, never a stale caption.
    if (!nodes.size && record.kind === 'text' && (record.overrides.geometry || record.overrides.style)
      && path.at(-1)?.attributes?.id && values.size === 1) {
      const matches = [...values.values()][0]!
      const label = matches.length === 1 && elementOf(matches[0]!)
      const trial = label && label.id.startsWith('trial-') && label.closest('figure[data-trial-table][data-id]')
      if (label && (svgLabelOf(label) || trial && trial.getAttribute('data-trial-table') === trial.getAttribute('data-id'))) {
        if (slot?.allStates) return { node: matches[0], status: 'bound', geometryOnly: true }
        return { node: matches[0], status: override === undefined ? 'bound' : 'unresolved' }
      }
    }
    // A result panel can still contain the previous answer while a new
    // input is in progress. Only defer a missing text match. An ambiguous
    // target or a mismatch once the panel is shown still needs a diagnostic.
    if (!nodes.size && record.kind === 'text') {
      const owners = elementsAt(record.binding.path)
      const owner = owners.length === 1 ? owners[0] : undefined
      if (owner?.nodeType === 1 && (owner as Element).closest('[hidden]') && sameScope(owner, record.scope))
        return { status: 'unmounted' }
    }
    return nodes.size === 1 ? { node: [...nodes][0], status: 'bound' } : { status: 'unresolved' }
  })
  const status = (key: string, value: 'bound' | 'unmounted' | 'unresolved') => {
    if (statuses.get(key) !== value) { statuses.set(key, value); options.report?.(key, value) }
  }
  const setAttribute = (element: Element, name: string, value: string | null) => {
    if (element.getAttribute(name) === value) return
    if (value === null) element.removeAttribute(name)
    else element.setAttribute(name, value)
  }
  const beforeStyles = new WeakMap<Styles, { raw: string | null; css: string }>()
  const restoreStyles = (element: Styled, styles: Styles) => {
    for (const [name, property] of styles) if (element.style.getPropertyValue(name) === property.applied) {
      if (property.original) element.style.setProperty(name, property.original, property.priority)
      else element.style.removeProperty(name)
    }
    styles.clear()
    // CSSOM normalises spacing and leaves an empty attribute after removing
    // the last declaration. Restore the exact source spelling for the next
    // native style patch only when the program has not changed the styles.
    const before = beforeStyles.get(styles)
    if (before && element.style.cssText === before.css) setAttribute(element, 'style', before.raw)
    beforeStyles.delete(styles)
  }
  const removeIllustration = (state: Applied) => {
    if (!state.illustration) return
    const { image, paragraph, styles, layout, resize } = state.illustration
    resize?.disconnect()
    layout?.destroy()
    image.remove()
    restoreStyles(paragraph, styles)
    state.illustration = undefined
  }
  const illustrate = (key: string, state: Applied, value?: ComponentAuthorRecord['overrides']['inlineImage']) => {
    const paragraph = value && state.element.closest('p')
    if (state.illustration && state.illustration.paragraph !== paragraph) removeIllustration(state)
    if (!value || !paragraph || !within(paragraph)) return
    const item: NonNullable<Applied['illustration']> = state.illustration ??= { image: doc.createElement('img'), paragraph, styles: new Map() }
    const { image, styles } = item
    illustrations.add(image)
    setAttribute(image, 'data-cw-inline-image', key)
    setAttribute(image, 'alt', value.alt)
    setAttribute(image, 'width', String(value.width))
    // The same image remains under its script-owned paragraph, even outside
    // text flow. Never project another copy into later steps of the program.
    let free = value.free
    if (free && !item.resize && win.ResizeObserver) {
      item.resize = new win.ResizeObserver(enqueue)
      item.resize.observe(paragraph)
      item.resize.observe(doc.documentElement)
    } else if (!free && item.resize) {
      item.resize.disconnect()
      item.resize = undefined
    }
    if (free && doc.documentElement.clientWidth) {
      // When a two-column page collapses, a position beside the paragraph
      // can lie entirely off-screen. Reuse its wrap until that space returns.
      const box = paragraph.getBoundingClientRect(), scale = box.width / paragraph.offsetWidth || 1
      const left = box.left + win.scrollX + (paragraph.clientLeft + free.x) * scale
      if (left < 0 || left + Math.min(value.width * scale, box.width * .42) > doc.documentElement.clientWidth) free = undefined
    }
    if (item.layout && (free || value.side !== 'both')) { item.layout.destroy(); item.layout = undefined }
    if (item.free !== !!free) { restoreStyles(paragraph, styles); item.free = !!free }
    // While centred the layout owns the live position, including its narrow
    // fallback. A refresh must not reset it or start a second observer.
    if (!item.layout) {
      const css = free
        ? { position: 'absolute', left: free.x + 'px', top: free.y + 'px', height: 'auto', 'max-width': '42%', margin: '0' }
        : { height: 'auto', ...imageStyle(value.side) }
      setAttribute(image, 'style', Object.entries(css).map(([name, style]) => name + ':' + style).join(';'))
    }
    setAttribute(image, 'src', options.resolveResource?.(value.src) ?? value.src)
    if (image.parentElement !== paragraph) paragraph.prepend(image)
    if (free) {
      if (win.getComputedStyle(paragraph).position === 'static')
        applyStyles(paragraph, styles, { position: 'relative' }, undefined, 'text')
      return
    }
    // Contain tall floats without turning a hidden paragraph back on.
    if (!state.styles.has('display') && win.getComputedStyle(paragraph).display === 'block')
      applyStyles(paragraph, styles, { display: 'flow-root' }, undefined, 'text')
    if (value.side === 'both') item.layout ??= imageLayout?.mount(image)
  }
  const restore = (state: Applied) => {
    removeIllustration(state)
    if (state.node && state.content && valueOf(state.node) === state.content.applied) {
      if (state.node.nodeType === 3) setText(state.node as Text, state.content.original)
      else setAttribute(state.node as HTMLImageElement, 'src', state.content.original)
    }
    if (state.node?.nodeType === 3) options.claimText?.(state.node as Text, null)
    for (const [element, attributes] of state.attributes) for (const [name, property] of attributes)
      if (element.getAttribute(name) === property.applied) setAttribute(element, name, property.original)
    restoreStyles(state.element, state.styles)
    if (state.control) restoreStyles(state.control.element, state.control.styles)
    state.resize?.disconnect()
  }
  const apply = (record: ComponentAuthorRecord, state: Applied, contentBound: boolean, key: string) => {
    const element = state.element
    if (!state.node) return applyPresentation({ ...record, overrides: { geometry: record.overrides.geometry } }, state, element)
    const original = state.content && valueOf(state.node) === state.content.applied ? state.content.original : authorValueOf(state.node)
    if (record.binding.textRevision) record = observedRecord(record, original)
    const value = !contentBound || graphic(state.node) ? undefined : record.kind === 'text' ? record.overrides.text : record.overrides.src
    const tail = record.binding.textSlot ? readoutTail(record.binding, original ?? '') : ''
    const unit = record.workbookReading && value !== undefined && record.kind === 'text'
      ? unitFormat(record.binding.baseline, value) : undefined
    const content = value === undefined || tail === undefined ? undefined : record.kind === 'image' ? options.resolveResource?.(value) ?? value
      : unit ? unit.display(original ?? '') : value + tail
    if (content !== undefined) {
      if (state.node.nodeType === 3) options.claimText?.(state.node as Text, content)
      const current = valueOf(state.node)
      if (!state.content || current !== state.content.applied) state.content = { original: current, applied: content }
      else state.content.applied = content
      if (current !== content) {
        if (state.node.nodeType === 3) setText(state.node as Text, content)
        else (state.node as HTMLImageElement).setAttribute('src', content)
      }
    } else if (state.content) {
      if (valueOf(state.node) === state.content.applied) {
        if (state.node.nodeType === 3) setText(state.node as Text, state.content.original)
        else setAttribute(state.node as HTMLImageElement, 'src', state.content.original)
      }
      state.content = undefined
      if (state.node.nodeType === 3) options.claimText?.(state.node as Text, null)
    }
    const attribute = (target: Element, name: string, value: string | null) => {
      const properties = state.attributes.get(target) ?? new Map<string, Property>()
      state.attributes.set(target, properties)
      const current = target.getAttribute(name), previous = properties.get(name)
      properties.set(name, { original: previous && current === previous.applied ? previous.original : current, applied: value })
      setAttribute(target, name, value)
    }
    // A replacement image must also win responsive <picture>/srcset selection.
    // Restore the exact declarations on undo; do not rewrite unrelated images.
    if (record.kind === 'image' && content !== undefined) {
      const image = state.node as HTMLImageElement
      if (image.hasAttribute('srcset') || state.attributes.get(image)?.has('srcset')) attribute(image, 'srcset', null)
      if (image.parentElement?.localName === 'picture') for (const source of image.parentElement.querySelectorAll('source'))
        attribute(source, 'srcset', null)
    } else if (state.attributes.size) {
      for (const [target, properties] of state.attributes) for (const [name, property] of properties)
        if (target.getAttribute(name) === property.applied) setAttribute(target, name, property.original)
      state.attributes.clear()
    }
    const geometry = record.overrides.geometry
    const button = (geometry?.textBlock || geometry?.control) && element.closest('button')
    if (button && within(button)) liveButtons.set(record.binding, new WeakRef(button))
    const frame = previews.get(key)?.frame
    const control = geometry?.control ? controlOf(element) : geometry?.textBlock ? button || textBlockOf(element)
      : frame instanceof win.HTMLElement && frame.contains(element) ? frame : geometry && svgLabelOf(element)
    applyPresentation(record, state, control)
    illustrate(key, state, contentBound && record.kind === 'text' ? record.overrides.inlineImage : undefined)
  }
  // In a spaced flex row the distance to the previous item, not the page
  // width, is the room a text block can move through. Layout offsets exclude
  // our transform. Reusing the same basis on read and write preserves the
  // pointer delta and returns to the original placement when widened.
  const flowSpace = (element: HTMLElement) => {
    const parent = element.parentElement, before = element.previousElementSibling
    if (!parent || !(before instanceof win.HTMLElement) || element.offsetParent !== before.offsetParent
      || !/^(static|relative)$/.test(win.getComputedStyle(element).position)) return
    const flex = win.getComputedStyle(parent)
    if (flex.display !== 'flex' || flex.flexDirection !== 'row' || flex.justifyContent !== 'space-between'
      || flex.direction !== 'ltr' || flex.flexWrap !== 'nowrap') return
    const top = element.offsetParent === parent ? 0 : parent.offsetTop + parent.clientTop
    return { width: Math.max(0, element.offsetLeft - before.offsetLeft - before.offsetWidth),
      height: Math.max(0, element.offsetTop - top - (parseFloat(flex.paddingTop) || 0)) }
  }
  const applyPresentation = (record: ComponentAuthorRecord, state: Applied, control?: Styled) => {
    const element = state.element, geometry = record.overrides.geometry
    if (state.control && control !== state.control.element) {
      restoreStyles(state.control.element, state.control.styles)
      state.control = undefined
    }
    const basis = control instanceof win.HTMLElement && (geometry?.fractionX !== undefined || geometry?.fractionY !== undefined)
      ? (geometry.textBlock && flowSpace(control) ? control.parentElement : control.offsetParent) ?? doc.documentElement : undefined
    if (state.basis !== basis) {
      state.resize?.disconnect()
      state.basis = basis
      if (basis && win.ResizeObserver) {
        state.resize ??= new win.ResizeObserver(enqueue)
        state.resize.observe(basis)
      }
    }
    if (control && control !== element) {
      state.control ??= { element: control, styles: new Map() }
      applyStyles(control, state.control.styles, {}, geometry, record.kind)
    }
    applyStyles(element, state.styles, { ...record.overrides.style }, (control || geometry?.control || geometry?.textBlock) && control !== element ? undefined : geometry, record.kind)
  }
  const applyStyles = (element: Styled, properties: Styles, styles: Record<string, string>,
    geometry: ComponentAuthorGeometry | undefined, kind: ComponentAuthorRecord['kind']) => {
    const baseStyle = (name: string) => {
      const previous = properties.get(name), current = element.style.getPropertyValue(name)
      return previous && current === previous.applied ? previous.computed ?? previous.original ?? ''
        : win.getComputedStyle(element).getPropertyValue(name) || current
    }
    const applyStyle = (name: string, value: string) => {
      const current = element.style.getPropertyValue(name), previous = properties.get(name)
      const original = previous && current === previous.applied ? previous.original : current
      const priority = previous && current === previous.applied ? previous.priority : element.style.getPropertyPriority(name)
      const computed = previous && current === previous.applied ? previous.computed : win.getComputedStyle(element).getPropertyValue(name)
      const declaration = doc.createElement('span').style
      declaration.setProperty(name, value)
      if (current !== declaration.getPropertyValue(name)) {
        if (!beforeStyles.has(properties)) beforeStyles.set(properties, { raw: element.getAttribute('style'), css: element.style.cssText })
        const moves = name === 'translate' && input.moves
        const before = moves ? element.getAttribute('style') : null
        element.style.setProperty(name, value)
        if (moves) {
          // Only this preview translation is already accounted for. A source
          // change before or after it must still invalidate the live target.
          moves.set(element, { before, after: element.getAttribute('style') })
          queueMicrotask(() => moves.delete(element))
        }
      }
      properties.set(name, { original, priority, computed, applied: element.style.getPropertyValue(name) })
    }
    if (geometry) {
      if (geometry.width !== undefined) styles.width = `${geometry.width}px`
      if (geometry.height !== undefined) styles.height = `${geometry.height}px`
      if (kind === 'text' && (geometry.width !== undefined || geometry.height !== undefined)
        && baseStyle('display') === 'inline') styles.display = 'inline-block'
      // A percentage origin belongs to the new box, including when a rotated
      // text box is resized again. Keep the same restoration bookkeeping.
      for (const name of ['display', 'width', 'height']) if (styles[name] !== undefined) applyStyle(name, styles[name]!)
      const changesLinear = geometry.scaleX !== undefined || geometry.scaleY !== undefined || geometry.rotation !== undefined
      if (geometry.translateX !== undefined || geometry.translateY !== undefined || geometry.fractionX !== undefined || geometry.fractionY !== undefined || changesLinear) {
        const base = cssAxes(baseStyle('translate') || '0px 0px')
        // Individual transforms share the source's transform-origin. Keep that
        // pivot for its existing transform and compensate only the author delta:
        // T(O) T(A + RS*O - O) RS M T(-O) = T(A) RS T(O) M T(-O).
        const origin = win.getComputedStyle(element).transformOrigin.split(/\s+/).map(value => parseFloat(value) || 0)
        const angle = (geometry.rotation ?? 0) * Math.PI / 180, cosine = Math.cos(angle), sine = Math.sin(angle)
        const x = (origin[0] ?? 0) * (geometry.scaleX ?? 1), y = (origin[1] ?? 0) * (geometry.scaleY ?? geometry.scaleX ?? 1)
        const basis = element instanceof win.HTMLElement && (geometry.control || geometry.textBlock) && (geometry.fractionX !== undefined || geometry.fractionY !== undefined)
          ? element.offsetParent ?? doc.documentElement : null
        const gap = basis && geometry.textBlock && element instanceof win.HTMLElement ? flowSpace(element) : undefined
        const dx = (geometry.translateX ?? 0) + (geometry.fractionX ?? 0) * (gap?.width ?? basis?.clientWidth ?? 0) + cosine * x - sine * y - (origin[0] ?? 0)
        const dy = (geometry.translateY ?? 0) + (geometry.fractionY ?? 0) * (gap?.height ?? basis?.clientHeight ?? 0) + sine * x + cosine * y - (origin[1] ?? 0)
        styles.translate = `calc(${base[0] === 'none' ? '0px' : base[0]} + ${dx}px) calc(${base[1] ?? '0px'} + ${dy}px)`
        // A block illustration and the prose immediately below it share a
        // normal flow. Keep the space occupied by a downward move in that
        // flow, including the larger of two collapsing margins.
        const below = element.nextElementSibling
        if (dy > 0 && options.inlineGraphics && (element.localName === 'svg' || element.localName === 'canvas') && below?.matches('p,figcaption')
          && baseStyle('display') === 'block' && /^(static|relative)$/.test(baseStyle('position')) && baseStyle('float') === 'none'
          && element.parentElement && /^(block|flow-root)$/.test(win.getComputedStyle(element.parentElement).display)) {
          const caption = win.getComputedStyle(below)
          const after = parseFloat(baseStyle('margin-bottom')), before = parseFloat(caption.marginTop)
          // A paragraph containing a dropped float establishes its own block
          // formatting context, but still follows the drawing in normal flow.
          if (/^(block|flow-root)$/.test(caption.display) && /^(static|relative)$/.test(caption.position) && caption.float === 'none'
            && before >= 0 && after >= 0) styles['margin-bottom'] = `${Math.max(before, after) + dy}px`
        }
      }
      if (geometry.scaleX !== undefined || geometry.scaleY !== undefined) {
        const source = baseStyle('scale'), base = (!source || source === 'none' ? '1 1' : source).split(/\s+/)
        styles.scale = `calc(${base[0]} * ${geometry.scaleX ?? 1}) calc(${base[1] ?? base[0]} * ${geometry.scaleY ?? geometry.scaleX ?? 1})`
      }
      if (geometry.rotation !== undefined) {
        const source = baseStyle('rotate')
        styles.rotate = `calc(${!source || source === 'none' ? '0deg' : source} + ${geometry.rotation}deg)`
      }
    }
    for (const [name, property] of properties) if (!(name in styles)) {
      if (element.style.getPropertyValue(name) === property.applied) {
        if (property.original) element.style.setProperty(name, property.original, property.priority)
        else element.style.removeProperty(name)
      }
      properties.delete(name)
    }
    for (const [name, value] of Object.entries(styles)) applyStyle(name, value)
  }
  const input: { repaint?(): void; moves?: PreviewTranslations } = {}
  const refresh = () => withLookup(() => {
    if (disposed || refreshing) return
    refreshing = true
    try {
      trackOrigins(observer.takeRecords())
      syncObservedRoots()
      readReactScopes()
      const records = { ...options.records() }
      for (const [key, preview] of previews) {
        const formal = records[key] ?? preview.record
        records[key] = { ...formal, overrides: { ...formal.overrides, geometry: { ...formal.overrides.geometry, ...preview.geometry } } }
      }
      const previousBatch = new Set(detached.keys())
      for (const [key, node] of observedNodes) if (!within(node)) {
        observedNodes.delete(key)
        // A keyed list may replace all nodes in a single refresh. Retain
        // the selected field's live handle only when the existing resolver
        // proves the same item and value. Saved edits are restored below.
        const old = descriptions.get(node)?.observation
        if (records[key] || old?.authorKey !== key || old.bindingStatus !== 'bound'
          || !fieldIdentity(old.record.binding.path, old.record.scope)?.keyed) continue
        const { node: _, ...handle } = old
        detached.set(key, handle)
        descriptions.delete(node)
      }
      let pendingBatch = false
      for (const [key, old] of detached) {
        if (records[key]) { detached.delete(key); continue }
        const rebound = resolve(old.record)
        if (rebound.status === 'unmounted') { pendingBatch ||= !previousBatch.has(key); continue }
        detached.delete(key)
        if (!rebound.node || rebound.status !== 'bound' || descriptions.has(rebound.node)) continue
        observedNodes.set(key, rebound.node)
        descriptions.set(rebound.node, { scope: ordered(scopeOf(elementOf(rebound.node))), observation: { ...old, node: rebound.node } })
      }
      if (pendingBatch) for (const key of previousBatch) detached.delete(key)
      for (const [key, state] of active) if (!records[key]) { restore(state); active.delete(key); statuses.delete(key) }
      // A program may keep one <img> mounted while changing the step. Release
      // the previous step before painting the next, regardless of record order.
      // A later shared move must not stack on an explicit local move.
      const localImages = new Map<Target, string>()
      for (const [key, record] of Object.entries(records)) if (record.kind === 'image' && record.binding.context?.length) {
        const previous = active.get(key), { node } = resolve(record, previous)
        if (node) localImages.set(node, key)
        if (previous && previous.node !== node) { restore(previous); active.delete(key) }
      }
      if (localImages.size) for (const [key, state] of active) {
        const local = state.node && localImages.get(state.node)
        if (local && local !== key) { restore(state); active.delete(key) }
      }
      for (const [key, record] of Object.entries(records)) {
        const previous = active.get(key), preview = previews.get(key)
        let result: Resolution = preview && !fieldIdentity(record.binding.path, record.scope)
          && within(preview.node) && sameScope(elementOf(preview.node), preview.record.scope)
          ? { node: preview.node, status: 'bound' as const } : resolve(record, previous)
        if (result.node && localImages.has(result.node) && localImages.get(result.node) !== key) result = { status: 'unmounted' }
        const element = result.node ? elementOf(result.node) as Styled : buttonFrame(record)
        if (previous && (result.node !== previous.node || element !== previous.element)) { restore(previous); active.delete(key) }
        if (element) {
          const state = active.get(key) ?? { node: result.node, element, attributes: new Map(), styles: new Map() }
          active.set(key, state)
          if (!result.node) {
            apply(record, state, false, key)
            status(key, result.status)
            continue
          }
          const oldValue = result.node.nodeType === 3 ? authorValueOf(result.node) : valueOf(result.node)
          if (result.geometryOnly) {
            // A shared frame follows the SVG label. The other caption keeps
            // its own editable object and never inherits the prefix or style.
            apply({ ...record, overrides: { geometry: record.overrides.geometry } }, state, false, key)
            if (descriptions.get(result.node)?.observation.authorKey === key) descriptions.delete(result.node)
            status(key, result.status)
            continue
          }
          apply(record, state, result.status === 'bound', key)
          const nextValue = result.node.nodeType === 3 ? authorValueOf(result.node) : valueOf(result.node)
          if (oldValue !== nextValue) for (const index of lookup?.nodeIndexes.get(result.node) ?? []) {
            const old = index.get(oldValue)?.filter(node => node !== result.node) ?? []
            if (old.length) index.set(oldValue, old); else index.delete(oldValue)
            index.set(nextValue, [...index.get(nextValue) ?? [], result.node])
          }
          if (oldValue !== nextValue) for (let parent: Element | null = elementOf(result.node); parent && within(parent); parent = parentOf(parent)) lookup?.contexts.delete(parent)
          observedNodes.set(key, result.node)
          descriptions.set(result.node, { scope: ordered(scopeOf(elementOf(result.node))), observation: {
            node: result.node, authorKey: key, record, initialValue: record.kind === 'image' ? record.overrides.src ?? authorValueOf(result.node)
              : record.binding.textSlot && result.status === 'bound' ? record.overrides.text ?? record.binding.baseline : valueOf(result.node),
            bindingStatus: result.status === 'bound' ? 'bound' : 'unresolved',
          } })
        }
        status(key, result.status)
      }
    } finally { refreshing = false; input.repaint?.() }
  })
  const enqueue = () => {
    dirty = true
    if (queued || disposed || !observationActive) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (disposed || !observationActive || !dirty) return
      dirty = false
      if (options.observeRefresh) options.observeRefresh(refresh)
      else refresh()
      options.onChange?.()
    })
  }
  const updateActive = () => {
    const value = explicitActive && runtimeActive
    if (observationActive === value || disposed) return
    observationActive = value
    if (value && dirty) enqueue()
  }
  const setActive = (value: boolean) => { explicitActive = value; updateActive() }
  const activity = (event: Event) => {
    const value = (event as CustomEvent<{ active: boolean; visible: boolean }>).detail
    if (value && typeof value.active === 'boolean' && typeof value.visible === 'boolean') { runtimeActive = value.active && value.visible; updateActive() }
  }
  win.addEventListener('__runtime.activity', activity)
  const initialActivity = (win as Window & { __guolingRuntimeActivity?: { active: boolean; visible: boolean } }).__guolingRuntimeActivity
  if (initialActivity) { runtimeActive = initialActivity.active && initialActivity.visible; updateActive() }
  function trackOrigins(changes: MutationRecord[]) {
    for (const change of changes) {
      if (change.type === 'characterData' && !ownWrites.delete(change.target) && originOf(change.target)) replaced.add(change.target)
      if (change.type === 'childList' && change.nextSibling?.nodeType === 8 && change.nextSibling.previousSibling)
        replaced.add(change.nextSibling.previousSibling)
    }
  }
  const observer = new win.MutationObserver(changes => {
    trackOrigins(changes)
    // Opaque-frame hints are regular DOM children. Their redraw is software
    // chrome, not an authored change that should trigger scan -> redraw again.
    if (mutationRoots(changes, input.moves).length) enqueue()
  })
  const observedRoots = new Set<HTMLElement | ShadowRoot>()
  function syncObservedRoots(): void {
    const current = new Set(contentRoots())
    if ([...observedRoots].some(value => !current.has(value))) { observer.disconnect(); observedRoots.clear() }
    for (const value of current) if (!observedRoots.has(value)) {
      observer.observe(value, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true }); observedRoots.add(value)
    }
  }
  refresh()
  const playback = {
    refresh,
    /** Pause observation only. Explicit reads/record application retain their existing semantics. */
    setActive,
    roots: contentRoots,
    /** Follow only a record that still resolves to its own live object. */
    boundTarget(key: string) {
      const node = statuses.get(key) === 'bound' && active.get(key)?.node
      return node && within(node) ? node : undefined
    },
    dispose() {
      if (disposed) return
      disposed = true
      observer.disconnect()
      win.removeEventListener('__runtime.activity', activity)
      for (const state of active.values()) restore(state)
      active.clear(); previews.clear(); observedNodes.clear()
    },
  }
  return { playback, input, get disposed() { return disposed },
    doc, win, withLookup, descriptions, observedNodes, active, previews, parentOf, shadowOf, within, elementOf,
    sourceNodes, nodesWithin, displayOnly, containerOf, ordered, scopeOf, pathFor, eligible, authorValueOf, resolve,
    artwork, graphic, shape, symbolInstance, pathOf, movableDrawing, controlOf, controlSelector, textBlockOf, figureOf, figureLabel,
    svgLabelOf, flowSpace, currentImageStep, blockAddress, cssAxes, imageLayout, observedRecord, originOf }
}

/** Only the editor needs paint reads, selection, gestures and input overlays. */
export function createDomAuthoring(root: HTMLElement, options: DomAuthorOptions,
  paintStack: typeof componentPaintStack = componentPaintStack, session = mountDomRecords(root, options), readBasis = observeDragBasis,
  frameOf = imageFrame) {
  const { playback, input,
    doc, win, withLookup, descriptions, observedNodes, active, previews, parentOf, shadowOf, within, elementOf,
    sourceNodes, nodesWithin, displayOnly, containerOf, ordered, scopeOf, pathFor, eligible, authorValueOf, resolve,
    graphic, shape, symbolInstance, pathOf, movableDrawing, controlOf, controlSelector, textBlockOf, figureOf, figureLabel,
    svgLabelOf, flowSpace, currentImageStep, blockAddress, cssAxes, imageLayout } = session
  const { refresh } = playback
  type PaintScope = NonNullable<Parameters<typeof componentPaintStack>[5]>
  let paintScope: PaintScope | undefined
  const withReadScope = <Value,>(read: () => Value): Value => {
    if (paintScope) return read()
    const current: PaintScope = { prepared: new Map(), restore: [], paint: new Map(), shown: new Map(), linearTransform }
    paintScope = current
    try { return withLookup(read) } finally {
      try { for (const restore of current.restore.reverse()) restore() } finally { paintScope = undefined }
    }
  }
  const previewOwners = new Map<string, string>()
  const contentSiblings = (element: Element) => sourceNodes(element).filter(child => child.nodeType === 1 || child.textContent?.trim())
  // CSS and animation can override d, even when today's value happens
  // to match the attribute. Computed path strings normalize relative commands.
  type PathRules = Map<Document | ShadowRoot, { styles: CSSStyleRule[]; animated: Set<Element> }>
  const pathGeometry = (path: SVGPathElement, use: SVGUseElement | undefined, cache?: PathRules) => {
    const d = path.getAttribute('d')
    if (!d || path.style.getPropertyValue('d')) return
    const style = win.getComputedStyle(path)
    if (use && [style.transform, style.translate, style.rotate, style.scale].some(value => value && value !== 'none')) return
    if (path.getAnimations().some(animation => animation.effect instanceof win.KeyframeEffect
      && animation.effect.getKeyframes().some(key => Object.hasOwn(key, 'd')))) return
    const tree = path.getRootNode() as Document | ShadowRoot
    let candidates = cache?.get(tree)
    if (!candidates) {
      const relevant: CSSStyleRule[] = []
      const collect = (list: CSSRuleList) => {
        for (const rule of list) {
          if (rule instanceof win.CSSStyleRule && (rule.style.getPropertyValue('d') || rule.selectorText.includes('#'))) relevant.push(rule)
          if ('cssRules' in rule) collect((rule as CSSGroupingRule).cssRules)
        }
      }
      for (const sheet of [...tree.styleSheets, ...tree.adoptedStyleSheets]) {
        try { collect(sheet.cssRules) } catch { /* Cross-origin rules are not inspectable. */ }
      }
      // SMIL may point to the path by href, and is absent from getAnimations().
      const animated = new Set<Element>()
      for (const node of tree.querySelectorAll('[attributeName="d"]')) {
        if (node instanceof win.SVGAnimationElement && node.targetElement) animated.add(node.targetElement)
      }
      candidates = { styles: relevant, animated }
      cache?.set(tree, candidates)
    }
    if (candidates.animated.has(path)) return
    let styled = false
    const id = use && '#' + win.CSS.escape(path.id)
    for (const rule of candidates.styles) {
      const override = !!rule.style.getPropertyValue('d')
      if (!override && (!id || !rule.selectorText.includes(id))) continue
      if (path.matches(rule.selectorText)) {
        if (override) return
        styled = true
      }
    }
    const { x, y } = path.getBBox()
    return { d, x, y, ...(use && { href: use.href.baseVal }), ...(styled ? { styled: true } : {}) }
  }
  const visibleBounds = (node: Node, measured?: DOMRect, paintHit = false) => {
    if (node.nodeType !== 1 && node.nodeType !== 3) return null
    const element = elementOf(node as Target), style = win.getComputedStyle(element)
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return null
    const paintedColor = (value: string) => Boolean(value && value !== 'none' && value !== 'transparent'
      && !/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(value) && !/\/\s*0(?:\.0+)?\s*\)$/.test(value))
    if (node.nodeType === 3) {
      if (!node.textContent?.trim()) return null
      const paint = element.namespaceURI === 'http://www.w3.org/2000/svg'
        ? paintedColor(style.fill) && Number(style.fillOpacity || '1') > 0
          || paintedColor(style.stroke) && Number(style.strokeOpacity || '1') > 0 && parseFloat(style.strokeWidth || '1') > 0
        : paintedColor(style.getPropertyValue('-webkit-text-fill-color') || style.color)
          || style.backgroundClip === 'text' && (paintedColor(style.backgroundColor) || style.backgroundImage !== 'none')
          || Boolean(style.textShadow && style.textShadow !== 'none')
      if (!paint) return null
    }
    const range = node.nodeType === 3 ? doc.createRange() : undefined
    range?.selectNodeContents(node)
    const rect = range ? range.getBoundingClientRect?.() : measured ?? element.getBoundingClientRect()
    // A confirmed paint hit can extend beyond the owner's layout rectangle
    // (e.g. the stroke of a horizontal SVG line). Test only its clipping chain.
    const area = paintHit ? { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight } : rect
    let left = area?.left ?? -Infinity, top = area?.top ?? -Infinity
    let right = area?.right ?? Infinity, bottom = area?.bottom ?? Infinity
    const tilted: Array<(x: number, y: number) => boolean> = []
    const clip = (x: number, y: number, width: number, height: number, horizontal = true, vertical = true) => {
      if (horizontal) { left = Math.max(left, x); right = Math.min(right, x + width) }
      if (vertical) { top = Math.max(top, y); bottom = Math.min(bottom, y + height) }
    }
    const establishesPositionedBlock = (css: CSSStyleDeclaration) => Boolean(
      css.transform && css.transform !== 'none' || css.perspective && css.perspective !== 'none'
      || css.filter && css.filter !== 'none' || css.backdropFilter && css.backdropFilter !== 'none'
      || css.translate && css.translate !== 'none' || css.rotate && css.rotate !== 'none' || css.scale && css.scale !== 'none'
      || /(?:^|\s)(?:layout|paint|strict|content)(?:\s|$)/.test(css.contain)
      || /(?:^|,|\s)(?:transform|perspective|filter)(?:\s|,|$)/.test(css.willChange))
    const containingBlock = (positioned: Element, fixed: boolean): Element => {
      for (let parent = parentOf(positioned); parent; parent = parentOf(parent)) {
        const css = win.getComputedStyle(parent)
        if (establishesPositionedBlock(css) || !fixed && css.position && css.position !== 'static') return parent
      }
      return doc.documentElement
    }
    // Out-of-flow descendants escape overflow boxes between themselves and
    // their actual containing block. Opacity, clip-path and display still apply.
    let overflowContainingBlock: Element | undefined
    const rootStyle = win.getComputedStyle(doc.documentElement)
    const bodyOverflowOnViewport = rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible'
      || !rootStyle.overflowX && !rootStyle.overflowY
    for (let current: Element | null = element; current; current = parentOf(current)) {
      const css = win.getComputedStyle(current)
      // Match the paint reader: zero-opacity ancestors leave layout boxes but no content.
      if (css.display === 'none' || css.opacity !== '' && Number(css.opacity) === 0 || css.contentVisibility === 'hidden') return null
      const box = current === element && !range ? rect : current.getBoundingClientRect()
      const sx = current instanceof win.HTMLElement && current.offsetWidth ? box.width / current.offsetWidth : 1
      const sy = current instanceof win.HTMLElement && current.offsetHeight ? box.height / current.offsetHeight : 1
      if (current === overflowContainingBlock) overflowContainingBlock = undefined
      const horizontal = /^(hidden|clip|auto|scroll)$/.test(css.overflowX), vertical = /^(hidden|clip|auto|scroll)$/.test(css.overflowY)
      if (horizontal || vertical) {
        const viewport = current === doc.documentElement || current === doc.body && bodyOverflowOnViewport
        if (viewport) clip(0, 0, win.innerWidth, win.innerHeight, horizontal, vertical)
        else if (!overflowContainingBlock) {
          // Chromium can hit a child through its ancestor's border even though
          // overflow clips its paint to the client area. Keep the border of
          // the target itself selectable and preserve true zero-size clips.
          if ((current !== element || range) && current instanceof win.HTMLElement
            && (horizontal && current.clientWidth !== current.offsetWidth || vertical && current.clientHeight !== current.offsetHeight)) {
            const { clientLeft: x, clientTop: y, clientWidth: w, clientHeight: h, offsetWidth, offsetHeight } = current
            if (horizontal && !w || vertical && !h) return null
            const matrix = linearTransform(current)
            if (matrix && (matrix[1] || matrix[2])) {
              // A tilted client box is not axis aligned in the viewport.
              // Test paint samples and pointer hits in the ancestor's space.
              const inverse = new win.DOMMatrix(matrix).inverse()
              if (horizontal && vertical) clip(box.left, box.top, box.width, box.height)
              tilted.push((px, py) => {
                const delta = inverse.transformPoint({ x: px - box.left - box.width / 2, y: py - box.top - box.height / 2, w: 0 })
                const u = delta.x + offsetWidth / 2 - x, v = delta.y + offsetHeight / 2 - y
                return (!horizontal || u >= 0 && u < w) && (!vertical || v >= 0 && v < h)
              })
            } else {
              const dx = matrix && matrix[0] < 0 ? offsetWidth - x - w : x
              const dy = matrix && matrix[3] < 0 ? offsetHeight - y - h : y
              clip(box.left + dx * sx, box.top + dy * sy, w * sx, h * sy, horizontal, vertical)
            }
          } else clip(box.left, box.top, box.width, box.height, horizontal, vertical)
        }
      }
      const oldClip = /^(?:absolute|fixed)$/.test(css.position) && /^rect\(([^)]+)\)$/.exec(css.clip)
      if (oldClip) {
        const edges = oldClip[1]!.split(/[\s,]+/).filter(Boolean).map((value, index) => value === 'auto'
          ? index === 1 ? box.width / sx : index === 2 ? box.height / sy : 0 : parseFloat(value))
        if (edges.length === 4 && edges.every(Number.isFinite)) clip(box.left + edges[3]! * sx, box.top + edges[0]! * sy, (edges[1]! - edges[3]!) * sx, (edges[2]! - edges[0]!) * sy)
      }
      const inset = /^inset\(([^)]+)\)$/.exec(css.clipPath)
      if (inset) {
        const values = inset[1]!.split(/\s+round\s+/)[0]!.trim().split(/\s+/)
        const edges = [values[0], values[1] ?? values[0], values[2] ?? values[0], values[3] ?? values[1] ?? values[0]]
          .map((value, index) => parseFloat(value!) * (value!.endsWith('%') ? (index % 2 ? box.width : box.height) / 100 : index % 2 ? sx : sy))
        if (edges.every(Number.isFinite)) clip(box.left + edges[3]!, box.top + edges[0]!, box.width - edges[1]! - edges[3]!, box.height - edges[0]! - edges[2]!)
      }
      if (left >= right || top >= bottom) return null
      if (!overflowContainingBlock && (css.position === 'fixed' || css.position === 'absolute')) overflowContainingBlock = containingBlock(current, css.position === 'fixed')
    }
    return { x: left, y: top, width: right - left, height: bottom - top, tilted }
  }
  const visible = (node: Node, measured?: DOMRect) => Boolean(visibleBounds(node, measured))
  // Paint inspection enables pointer events on authored decorations. Keep
  // preview captions transparent so empty media retain their own targets.
  const paintIgnore = '[data-html-preview-edit-markers],[data-html-preview-placeholder]'
  const paintedElementAt = (x: number, y: number) => paintStack(root, x, y, paintIgnore, shadowOf, paintScope).find(element => {
    const bounds = visibleBounds(element, undefined, true)
    return bounds && x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height
      && bounds.tilted.every(inside => inside(x, y))
  })
  type PaintRect = { x: number; y: number; width: number; height: number }
  const intersectRect = (a: PaintRect, b: PaintRect): PaintRect | null => {
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
    const right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height)
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
  }
  const graphicPart = ':is(path,rect,circle,ellipse,line,polyline,polygon,image,use):not(defs *,clipPath *,mask *,symbol *)'
  /** A layout box can survive below another page or modal. Read the same paint
   * stack as hit(), including pointer-events:none decorations, without letting
   * the editor's own hint layer become an occluder. */
  const painted = (node: Node, region?: PaintRect, sample?: (x: number, y: number) => void,
    exposed?: readonly { x: number; y: number }[]): boolean => {
    const bounds = visibleBounds(node)
    if (!bounds) return false
    if (typeof doc.elementsFromPoint !== 'function') return true
    const element = elementOf(node as Target), range = node.nodeType === 3 ? doc.createRange() : undefined
    range?.selectNodeContents(node)
    const boxes = range ? [...range.getClientRects()] : [element.getBoundingClientRect()]
    const viewport = { x: 0, y: 0, width: win.innerWidth, height: win.innerHeight }
    const pending = boxes.flatMap(box => {
      let clipped = intersectRect(box, bounds)
      if (clipped) clipped = intersectRect(clipped, viewport)
      if (clipped && region) clipped = intersectRect(clipped, region)
      return clipped ? [clipped] : []
    })
    let found = false
    const seen = new Set<string>()
    while (pending.length) {
      const box = pending.pop()!, key = `${box.x},${box.y},${box.width},${box.height}`
      if (seen.has(key)) continue
      seen.add(key)
      const dx = Math.min(.5, box.width / 4), dy = Math.min(.5, box.height / 4)
      const points = exposed ? exposed.filter(({ x, y }) => x >= box.x && x < box.x + box.width
        && y >= box.y && y < box.y + box.height).map(({ x, y }) => [x, y])
        : [[box.x + box.width / 2, box.y + box.height / 2], [box.x + dx, box.y + dy],
        [box.x + box.width - dx, box.y + dy], [box.x + dx, box.y + box.height - dy], [box.x + box.width - dx, box.y + box.height - dy]]
      const blockers = new Set<Element>()
      for (const [x, y] of points) {
        if (!bounds.tilted.every(inside => inside(x!, y!))) continue
        const top = paintStack(root, x!, y!, paintIgnore, shadowOf, paintScope)[0]
        if (top === element || top && graphic(node) && node.contains(top)) {
          if (!sample) return true
          sample(x!, y!)
          found = true
        } else if (top && !exposed) blockers.add(top)
      }
      // Follow the actual occluder's edges rather than dropping a partially
      // visible line just because its centre (or a fixed inset) is covered.
      for (const blocker of blockers) {
        const overlap = intersectRect(box, blocker.getBoundingClientRect())
        if (!overlap) continue
        const right = box.x + box.width, bottom = box.y + box.height, ox = overlap.x + overlap.width, oy = overlap.y + overlap.height
        if (overlap.x > box.x) pending.push({ x: box.x, y: box.y, width: overlap.x - box.x, height: box.height })
        if (ox < right) pending.push({ x: ox, y: box.y, width: right - ox, height: box.height })
        if (overlap.y > box.y) pending.push({ x: box.x, y: box.y, width: box.width, height: overlap.y - box.y })
        if (oy < bottom) pending.push({ x: box.x, y: oy, width: box.width, height: bottom - oy })
      }
    }
    // The centre and corners of a hollow icon can all be empty. Sample
    // actual ink, still using the common clipping and foreground checks.
    if (!found && !exposed && options.inlineGraphics === 'frame' && node instanceof win.SVGSVGElement) {
      const part = node.querySelector(graphicPart)
      if (part?.getClientRects().length) {
        const box = part.getBoundingClientRect()
        const points = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
        if ((box.width || box.height) && part instanceof win.SVGGeometryElement) {
          const screen = part.getScreenCTM(), length = part.getTotalLength()
          if (screen && length) for (const ratio of [.5, .25, .75])
            points.push(part.getPointAtLength(length * ratio).matrixTransform(screen))
        }
        return painted(node, region, sample, points)
      }
    }
    return found
  }
  // The page editor treats the outer drawing as one object. Plain SVG text
  // and data chart labels keep their independent text editing gestures.
  const drawingFrame = (element: Element) => {
    if (options.inlineGraphics !== 'frame' || !(element instanceof win.SVGElement)) return
    let svg = element instanceof win.SVGSVGElement ? element : element.ownerSVGElement
    while (svg?.ownerSVGElement) svg = svg.ownerSVGElement
    if (!svg || svg.closest('figure[data-trial-table],[contenteditable]')) return
    if (svg.querySelector(graphicPart)) return svg
  }
  // Effect canvases can be much larger than the button they paint. The
  // pointer owner is the useful frame, including before the first click.
  const effectControl = (node: Node) => {
    if (!options.interactionFrame || !(node instanceof win.HTMLElement) || node.childElementCount !== 1
      || !(node.firstElementChild instanceof win.HTMLCanvasElement) || !node.matches(controlSelector)
      || options.interactionFrame(node.firstElementChild) !== node) return false
    if ([...node.childNodes].some(child => child.nodeType === 3 && visible(child))) return false
    session.artwork.add(node)
    return true
  }
  const sourceTarget = (node: Node): node is Target => {
    if (effectControl(node)) return true
    if (!eligible(node) || displayOnly(node)) return false
    if (options.inlineGraphics === 'frame' && elementOf(node) instanceof win.SVGElement)
      return node instanceof win.SVGSVGElement ? !!drawingFrame(node) : !drawingFrame(elementOf(node))
    return true
  }
  const targets = () => nodesWithin(root).filter(sourceTarget)
  const labelOf = (owner: HTMLElement) => {
    if (owner.dataset.cwMoveAnchor) return figureLabel(owner)
    if (owner.querySelector(controlSelector + ',input,select,textarea,[contenteditable]')) return
    const fields = nodesWithin(owner).filter((node): node is Text => node.nodeType === 3 && eligible(node))
    const content = fields.filter(node => {
      const element = elementOf(node)
      return !element.closest('[aria-hidden="true"]')
    })
    // An icon can be the control's only painted text. aria-hidden excludes
    // it from the accessible name, but it still anchors the shared frame.
    const labels = !content.length && fields.length === 1 ? fields
      : content.length > 1 ? content.filter(node => !/^[\s\p{S}\uFE0F]+$/u.test(node.data)) : content
    if (labels.length !== 1) return
    // Do not reinterpret an old saved leaf translation as a button move.
    for (const field of fields) {
      const key = descriptions.get(field)?.observation.authorKey
      const previous = key && options.records()[key]?.overrides.geometry
      if (previous && !previous.control && Object.keys(previous).length) return
    }
    return labels[0]
  }
  const newKey = () => {
    if (typeof win.crypto.randomUUID === 'function') return `dom-${win.crypto.randomUUID()}`
    // Saved file/opaque frames can expose getRandomValues without the secure-
    // context randomUUID convenience method. Keys remain local software data.
    const bytes = win.crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6]! & 15) | 64; bytes[8] = (bytes[8]! & 63) | 128
    return `dom-${[...bytes].map(value => value.toString(16).padStart(2, '0')).join('')}`
  }
  const describe = (node: Node): DomAuthorObservation | null => {
    if (!eligible(node) || !within(node)) return null
    // The pointer can land on the right-hand fragment. Keep its caret node
    // but use the same author record as the first fragment.
    const first = node.nodeType === 3 && imageLayout?.textRun(node as Text)?.fragments[0]
    if (first && first !== node) {
      const owner = describe(first)
      return owner && { ...owner, node }
    }
    const element = elementOf(node), scope = scopeOf(element), scopeKey = ordered(scope)
    const previous = descriptions.get(node)
    if (previous?.scope === scopeKey) {
      let record = options.records()[previous.observation.authorKey]
      const state = active.get(previous.observation.authorKey)
      const resolved = resolve(record ?? previous.observation.record, state)
      if (record?.binding.textRevision && resolved.node === node)
        record = session.observedRecord(record, state?.content?.original ?? authorValueOf(node))
      const origin = record && node.nodeType === 3 && resolved.node === node && session.originOf(node)
      if (record && origin && !record.binding.textOrigin && !record.binding.textRevision)
        record = { ...record, binding: { ...record.binding, textOrigin: origin } }
      if (resolved.status !== 'unmounted' && (record || previous.observation.record.binding.baseline === authorValueOf(node))) return { ...previous.observation,
        record: record ?? { ...previous.observation.record, overrides: {} },
        bindingStatus: resolved.node === node && resolved.status === 'bound' ? 'bound' : 'unresolved',
        initialValue: record?.kind === 'image' ? record.overrides.src ?? authorValueOf(node)
          : resolved.status === 'bound' && !record?.workbookReading ? record?.overrides.text ?? (record?.binding.textSlot ? record.binding.baseline : authorValueOf(node)) : authorValueOf(node) }
    }
    const container = containerOf(node)
    let binding: ComponentAuthorBinding = { kind: 'dom', path: pathFor(container), baseline: authorValueOf(node),
      ...(node.nodeType === 3 ? { textIndex: sourceNodes(container).filter(child => child.nodeType === 3).indexOf(node) } : {}) }
    // A second step may decorate that same image with an extra class. Keep
    // the proven common address when creating the shared fallback there.
    if (node instanceof win.HTMLImageElement) for (const other of Object.values(options.records())) {
      if (other.kind !== 'image' || !other.binding.context?.length || other.binding.baseline !== binding.baseline) continue
      const { context: _, ...common } = other.binding
      if (resolve({ ...other, binding: common, overrides: {} }).node === node) { binding = common; break }
    }
    const observation: DomAuthorObservation = { node, authorKey: newKey(),
      record: { kind: node.nodeType === 3 ? 'text' : 'image', binding, ...(Object.keys(scope).length ? { scope } : {}), overrides: {} },
      initialValue: authorValueOf(node), bindingStatus: 'bound' }
    const origin = node.nodeType === 3 && session.originOf(node)
    if (origin) binding.textOrigin = origin
    if (resolve(observation.record).node !== node) observation.bindingStatus = 'unresolved'
    descriptions.set(node, { scope: scopeKey, observation })
    observedNodes.set(observation.authorKey, node)
    return observation
  }
  type Matrix = ComponentAuthorGeometryObservation['parentToInstance']
  const blockAnchor = (field: Element) => withLookup(() => {
    const element = textBlockOf(field)
    // Several paragraphs may share an element path. Each run, including the
    // one carrying the transform, still has to resolve to its own bound node.
    if (!element) return
    // A presentation-only SVG can be selected separately while still
    // travelling with its heading. It is not a run of paragraph text.
    const runs = nodesWithin(element).filter((node): node is Text => node.nodeType === 3 && eligible(node))
    if (runs.length < 2) return
    const blockScope = ordered(scopeOf(element))
    let first: DomAuthorObservation | undefined, existing: DomAuthorObservation | undefined
    for (const run of runs) {
      const observation = describe(run)
      if (!observation || observation.bindingStatus !== 'bound') return
      const address = blockAddress(observation.record.binding, observation.record.scope)
      if (!address || ordered(address.scope) !== blockScope) return
      first ??= observation
      const geometry = observation.record.overrides.geometry
      if (!geometry || !Object.keys(geometry).length) continue
      // An older run-level edit must never become a shared block transform.
      if (!geometry.textBlock || existing) return
      existing = observation
    }
    return { element, anchor: existing ?? first!, runs }
  })
  const multiply = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
  const linearTransform = (target: Element): Matrix | undefined => {
    if (!win.DOMMatrix) return undefined
    let linear: Matrix = [1, 0, 0, 1, 0, 0]
    for (let current: Element | null = target; current; current = parentOf(current)) {
      const style = win.getComputedStyle(current)
      const transform = new win.DOMMatrix(style.transform === 'none' ? undefined : style.transform)
      if (!transform.is2D) return undefined
      let rotation = 0
      if (style.rotate && style.rotate !== 'none') {
        const match = /^(?:z\s+)?(-?[\d.]+)(deg|rad|turn)$/.exec(style.rotate)
        if (!match) return undefined
        rotation = Number(match[1]) * (match[2] === 'deg' ? Math.PI / 180 : match[2] === 'turn' ? Math.PI * 2 : 1)
      }
      const scale = style.scale && style.scale !== 'none' ? style.scale.split(/\s+/).map(Number) : [1, 1]
      if (scale.some(value => !Number.isFinite(value)) || scale.length > 2) return undefined
      const zoom = parseFloat(style.zoom) || 1, x = scale[0]! * zoom, y = (scale[1] ?? scale[0])! * zoom
      const cosine = Math.cos(rotation), sine = Math.sin(rotation)
      const local = multiply([cosine * x, sine * x, -sine * y, cosine * y, 0, 0], [transform.a, transform.b, transform.c, transform.d, 0, 0])
      linear = multiply(local, linear)
    }
    return linear
  }
  const geometry = (node: Node, rules?: PathRules): ComponentAuthorGeometryObservation | undefined => {
    if (!eligible(node) || !within(node) || !win.DOMMatrix) return undefined
    const field = elementOf(node), owner = node.nodeType === 3 ? controlOf(field) : undefined
    const label = owner && labelOf(owner)
    const control = label === node ? owner : undefined
    const block = !label && node.nodeType === 3 ? blockAnchor(field) : undefined
    const element = control ?? block?.element ?? (node.nodeType === 1 ? options.interactionFrame?.(field) : undefined) ?? field
    const parentElement = parentOf(element)
    // The runtime viewport is not an independently transformable text field.
    if (element === root || element === doc.body || element === doc.documentElement) return undefined
    if (node.parentNode?.nodeType === 11) return undefined
    // A text run with siblings is part of its parent's rich content, not an
    // independently resizable element. Its content is still directly editable.
    if (!control && !block && element instanceof win.HTMLElement && node.nodeType === 3 && contentSiblings(element).length !== 1) return undefined
    const invert = (m: Matrix): Matrix | undefined => {
      const determinant = m[0] * m[3] - m[1] * m[2]
      return Math.abs(determinant) < 1e-10 ? undefined : [m[3] / determinant, -m[1] / determinant, -m[2] / determinant, m[0] / determinant,
        (m[2] * m[5] - m[3] * m[4]) / determinant, (m[1] * m[4] - m[0] * m[5]) / determinant]
    }
    const number = (value: string) => Number.parseFloat(value) || 0
    const box = (target: HTMLElement | SVGSVGElement) => {
      const computed = win.getComputedStyle(target), rect = target.getBoundingClientRect()
      const horizontal = number(computed.paddingLeft) + number(computed.paddingRight) + number(computed.borderLeftWidth) + number(computed.borderRightWidth)
      const vertical = number(computed.paddingTop) + number(computed.paddingBottom) + number(computed.borderTopWidth) + number(computed.borderBottomWidth)
      const width = target instanceof win.HTMLElement && computed.display === 'inline' || !Number.isFinite(parseFloat(computed.width))
        ? target instanceof win.HTMLElement ? target.offsetWidth : target.clientWidth
        : number(computed.width) + (computed.boxSizing === 'border-box' ? 0 : horizontal)
      const height = target instanceof win.HTMLElement && computed.display === 'inline' || !Number.isFinite(parseFloat(computed.height))
        ? target instanceof win.HTMLElement ? target.offsetHeight : target.clientHeight
        : number(computed.height) + (computed.boxSizing === 'border-box' ? 0 : vertical)
      if (!(width > 0 && height > 0 && rect.width > 0 && rect.height > 0)) return undefined
      const linear = linearTransform(target)
      if (!linear) return undefined
      const xs = [0, linear[0] * width, linear[2] * height, linear[0] * width + linear[2] * height]
      const ys = [0, linear[1] * width, linear[3] * height, linear[1] * width + linear[3] * height]
      const matrix: Matrix = [...linear.slice(0, 4), rect.x - Math.min(...xs), rect.y - Math.min(...ys)] as Matrix
      return { width, height, matrix, boxInsets: { width: computed.boxSizing === 'border-box' ? 0 : horizontal, height: computed.boxSizing === 'border-box' ? 0 : vertical } }
    }
    try {
      const documentRoot = options.viewportGeometry || root === doc.body || root === doc.documentElement
      const rootBox = documentRoot ? undefined : box(root)
      const toInstance: Matrix | undefined = documentRoot ? [1, 0, 0, 1, 0, 0] : rootBox && invert(rootBox.matrix)
      if (!toInstance) return undefined
      if (!(element instanceof win.HTMLElement) && !(element instanceof win.SVGSVGElement)) {
        const label = symbolInstance(element) || shape(element) ? element : svgLabelOf(element)
        if (!label || !(label.parentElement instanceof win.SVGGraphicsElement)) return
        const parent = label.parentElement.getScreenCTM(), screen = label.getScreenCTM()
        const { x, y, width, height } = label.getBBox()
        if (!parent || !screen || !(width > 0 && height > 0)) return
        // getBBox includes instance x/y or glyph positioning (text-anchor and tspans).
        // Keep viewBox, group transforms and any HTML zoom out of the record.
        const matrix = (m: DOMMatrix): Matrix => [m.a, m.b, m.c, m.d, m.e, m.f]
        const transform = matrix(parent.inverse().multiply(screen).translate(x, y))
        if (!transform.every(Number.isFinite) || !invert(transform)) return
        const author = describe(node)?.record.overrides.geometry ?? {}
        // Scaling/rotation acts on the drawing's origin, not its top left.
        // Remove any earlier gesture before computing the pivot compensation.
        const source = new win.DOMMatrix().translate(author.translateX, author.translateY).rotate(author.rotation)
          .scale(author.scaleX, author.scaleY).inverse().multiply(new win.DOMMatrix(transform))
        const use = symbolInstance(label) ? label : undefined
        const path = use ? pathOf(use) : label instanceof win.SVGPathElement ? label : undefined
        const svgPath = path && pathGeometry(path, use, rules)
        return { frame: { width, height, transform }, parentToInstance: multiply(toInstance, matrix(parent)), author, svgPath,
          resizeMode: 'scale', boxInsets: { width: 0, height: 0 },
          sourceOffset: { current: { x: source.e, y: source.f }, widthDelta: { x: 0, y: 0 }, heightDelta: { x: 0, y: 0 } } }
      }
      if (!(parentElement instanceof win.HTMLElement)) return
      const measured = box(element), parent = box(parentElement)
      if (!measured || !parent) return undefined
      const inverseParent = invert(parent.matrix)
      if (!inverseParent) return undefined
      const observation = block?.anchor ?? describe(node)
      // CSSOM has resolved the origin's percentages to pixels. Typed OM keeps
      // their size dependence so a text-box resize can preserve the requested
      // corner even when the source rotates about its default centre.
      const style = win.getComputedStyle(element), sourceState = observation && active.get(observation.authorKey)
      const sourceValue = (name: string) => {
        const previous = (sourceState?.control?.element === element ? sourceState.control.styles : sourceState?.styles)?.get(name)
        return previous && element.style.getPropertyValue(name) === previous.applied
          ? previous.computed ?? previous.original ?? '' : style.getPropertyValue(name)
      }
      type Numeric = { toSum(...units: string[]): { values: Iterable<{ unit: string; value: number }> } }
      const numeric = (win as unknown as { CSSNumericValue: { parse(value: string): Numeric } }).CSSNumericValue
      const length = (value: string | Numeric) => {
        const terms = (typeof value === 'string' ? numeric.parse(value) : value).toSum('px', 'percent').values
        let offset = 0, fraction = 0
        for (const term of terms) {
          if (term.unit === 'px') offset += term.value
          else if (term.unit === 'percent') fraction += term.value / 100
          else throw new Error('Unsupported source transform length')
        }
        return { offset, fraction }
      }
      const typed = element.computedStyleMap(), originValues = String(typed.get('transform-origin')).match(/calc\([^)]*\)|\S+/g) ?? []
      const originX = length(originValues[0] ?? '50%'), originY = length(originValues[1] ?? '50%')
      const sourceTransform = new win.DOMMatrix(style.transform === 'none' ? undefined : style.transform)
      let transformWidth = { x: 0, y: 0 }, transformHeight = { x: 0, y: 0 }
      let prefix: Matrix = [1, 0, 0, 1, 0, 0]
      type TransformPart = { constructor: { name: string }; x: Numeric; y: Numeric; toMatrix(): DOMMatrix }
      if (style.transform !== 'none') for (const part of typed.get('transform') as unknown as Iterable<TransformPart>) {
        if (part.constructor.name === 'CSSTranslate') {
          const x = length(part.x), y = length(part.y)
          transformWidth.x += prefix[0] * x.fraction; transformWidth.y += prefix[1] * x.fraction
          transformHeight.x += prefix[2] * y.fraction; transformHeight.y += prefix[3] * y.fraction
          // Translation does not change the prefix linear map.
        } else {
          const matrix = part.toMatrix()
          prefix = multiply(prefix, [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f])
        }
      }
      const sourceScale = sourceValue('scale'), scale = sourceScale && sourceScale !== 'none' ? sourceScale.split(/\s+/).map(Number) : [1, 1]
      const sourceRotate = sourceValue('rotate'), rotation = sourceRotate && sourceRotate !== 'none'
        ? /^(?:z\s+)?(-?[\d.]+)(deg|rad|turn)$/.exec(sourceRotate) : undefined
      if (sourceRotate && sourceRotate !== 'none' && !rotation || scale.some(value => !Number.isFinite(value)) || scale.length > 2) return undefined
      const radians = rotation ? Number(rotation[1]) * (rotation[2] === 'deg' ? Math.PI / 180 : rotation[2] === 'turn' ? Math.PI * 2 : 1) : 0
      const cosine = Math.cos(radians), sine = Math.sin(radians), sx = scale[0]!, sy = scale[1] ?? sx
      const individual: Matrix = [cosine * sx, sine * sx, -sine * sy, cosine * sy, 0, 0]
      const translate = cssAxes(sourceValue('translate') || 'none')
      const tx = length(translate[0] === 'none' ? '0px' : translate[0] ?? '0px'), ty = length(translate[1] ?? '0px')
      const source = multiply(individual, [sourceTransform.a, sourceTransform.b, sourceTransform.c, sourceTransform.d, sourceTransform.e, sourceTransform.f])
      const ox = originX.offset + originX.fraction * measured.width, oy = originY.offset + originY.fraction * measured.height
      const sourceOffset = {
        // CSS translate is outside the rotate/scale product. Its percentage
        // changes with size, but the existing offset never rotates with it.
        current: { x: source[4] + (1 - source[0]) * ox - source[2] * oy,
          y: source[5] - source[1] * ox + (1 - source[3]) * oy },
        widthDelta: { x: tx.fraction + individual[0] * transformWidth.x + individual[2] * transformWidth.y + (1 - source[0]) * originX.fraction,
          y: individual[1] * transformWidth.x + individual[3] * transformWidth.y - source[1] * originX.fraction },
        heightDelta: { x: individual[0] * transformHeight.x + individual[2] * transformHeight.y - source[2] * originY.fraction,
          y: ty.fraction + individual[1] * transformHeight.x + individual[3] * transformHeight.y + (1 - source[3]) * originY.fraction },
      }
      const zoom = parseFloat(style.zoom) || 1
      const author = observation?.record.overrides.geometry ?? {}
      const gap = block && element instanceof win.HTMLElement ? flowSpace(element) : undefined
      const basis = readBasis(element, style, author)
      const axes = {
        ...(gap?.width ? { width: gap.width } : {}),
        ...(gap?.height ? { height: gap.height } : {}),
        ...basis,
      }
      // CSS translations live before the element's own zoom. Factor that unit map
      // into the observation's parent coordinate map so gesture deltas stay CSS px.
      const imageStep = node instanceof win.HTMLImageElement && currentImageStep()
      return { frame: { width: measured.width, height: measured.height, transform: multiply([1 / zoom, 0, 0, 1 / zoom, 0, 0], multiply(inverseParent, measured.matrix)) },
        ...(imageStep ? { imageStep } : {}),
        computedTranslate: sourceValue('translate'),
        parentToInstance: multiply(multiply(toInstance, parent.matrix), [zoom, 0, 0, zoom, 0, 0]), author,
        linear: { originX: ox, originY: oy, scaleX: sx, scaleY: sy, rotation: radians * 180 / Math.PI,
          fractionX: originX.fraction, fractionY: originY.fraction },
        ...(control ? { control: axes } : block ? { textBlock: { ...axes, authorKey: block.anchor.authorKey, runIndex: block.runs.findIndex(run => run === node),
          binding: block.anchor.record.binding, scope: block.anchor.record.scope } } : basis ? { basis } : {}), boxInsets: measured.boxInsets, sourceOffset }
    } catch { return undefined }
  }
  const inputPaintName = `cw-author-input-${Math.random().toString(36).slice(2)}`
  let inputPaintStyle: CSSStyleSheet | undefined, inputPaintRoot: Document | ShadowRoot | undefined
  let inputPaintTarget: string | Node | undefined
  let inputPaintParts: Text[] | undefined
  const highlightRegistry = (win as unknown as { CSS?: { highlights?: { set(name: string, value: unknown): void; delete(name: string): void } } }).CSS?.highlights
  const HighlightType = Reflect.get(win, 'Highlight') as (new (...ranges: Range[]) => unknown) | undefined
  const refreshInputPaint = () => {
    highlightRegistry?.delete(inputPaintName)
    const node = typeof inputPaintTarget === 'string' ? observedNodes.get(inputPaintTarget) : inputPaintTarget
    if (!node || node.nodeType !== 3 || !within(node) || !HighlightType || !highlightRegistry) return
    const paintRoot = node.getRootNode() as Document | ShadowRoot
    if (!('adoptedStyleSheets' in paintRoot)) return
    if (!inputPaintStyle) { inputPaintStyle = new win.CSSStyleSheet(); inputPaintStyle.replaceSync(`::highlight(${inputPaintName}){color:transparent!important;text-shadow:none!important}`) }
    if (inputPaintRoot !== paintRoot) { if (inputPaintRoot) inputPaintRoot.adoptedStyleSheets = inputPaintRoot.adoptedStyleSheets.filter(sheet => sheet !== inputPaintStyle); paintRoot.adoptedStyleSheets = [...paintRoot.adoptedStyleSheets, inputPaintStyle]; inputPaintRoot = paintRoot }
    const ranges = (inputPaintParts ?? [node]).map(part => {
      const range = doc.createRange(); range.selectNodeContents(part)
      return range
    })
    highlightRegistry.set(inputPaintName, new HighlightType(...ranges))
  }
  const suppressText = (target?: string | Node, parts?: Text[]) => {
    inputPaintParts = parts
    inputPaintTarget = target
    input.repaint = target === undefined ? undefined : refreshInputPaint
    refreshInputPaint()
  }
  const textStyle = (node: Node) => {
    if (shape(node)) return { fill: win.getComputedStyle(node).fill }
    if (node.nodeType !== 3) return undefined
    const element = elementOf(node as Text), style = win.getComputedStyle(element)
    const result = Object.fromEntries(['font-family', 'font-size', 'color', 'font-weight', 'font-style', 'font-stretch', 'font-variant',
      'font-kerning', 'font-feature-settings', 'font-variation-settings', 'text-decoration-line', 'text-decoration-color', 'text-decoration-style',
      'text-decoration-thickness', 'text-underline-offset', 'text-shadow', 'text-align', 'text-indent', 'line-height', 'letter-spacing', 'word-spacing',
      'text-transform', 'white-space', 'direction', 'unicode-bidi', 'writing-mode', 'text-orientation', 'tab-size', 'word-break', 'overflow-wrap', 'hyphens', 'fill'].map(name => [name, style.getPropertyValue(name)]))
    const linear = element instanceof win.HTMLElement ? linearTransform(element) : undefined
    if (linear) { result.transform = `matrix(${linear.join(',')})`; result['transform-origin'] = '0 0' }
    if (element.namespaceURI === 'http://www.w3.org/2000/svg') {
      const matrix = (element as SVGGraphicsElement).getScreenCTM?.()
      if (matrix) {
        result.transform = `matrix(${matrix.a},${matrix.b},${matrix.c},${matrix.d},0,0)`
        result['transform-origin'] = '0 0'
      }
      if (style.fill && win.CSS?.supports('color', style.fill)) result.color = style.fill
    }
    const siblings = contentSiblings(element)
    if (element instanceof win.HTMLElement && siblings.length === 1 && style.display !== 'inline' && style.display !== 'contents') {
      const width = element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
      if (width > 0) result.width = `${width}px`
    } else {
      const range = doc.createRange(); range.selectNodeContents(node)
      if (range.getClientRects?.().length === 1) result.width = 'max-content'
    }
    return result
  }
  return {
    ...playback,
    /** Paint visibility only; hidden source content and its author records remain intact. */
    visible,
    withReadScope,
    painted(node: Node, region?: PaintRect, sample?: (x: number, y: number) => void) {
      return withReadScope(() => painted(node, region, sample))
    },
    paintedAt(key: string, points: { x: number; y: number }[]) {
      return withReadScope(() => {
        const node = observedNodes.get(key)
        return Boolean(node && describe(node)?.authorKey === key && painted(node, undefined, undefined, points))
      })
    },
    /** Discovery enumerates content only; callers request binding and geometry for consumed targets. */
    targets(scope: Node = root): Target[] {
      if (scope === doc) scope = root
      if (!within(scope)) return []
      return (scope === root ? nodesWithin(root) : [scope, ...nodesWithin(scope)]).filter(sourceTarget)
    },
    describe,
    /** A reloaded preview can recover a source-backed card via the same
     * binding as the original observation, without creating a saved override. */
    resumeSourceText(authorKey: string, record: ComponentAuthorRecord, isOriginal: (node: Node) => boolean) {
      if (record.kind !== 'text' || record.scope?.['html:frame'] || options.records()[authorKey] || observedNodes.has(authorKey)) return
      const { node, status } = resolve(record)
      if (status !== 'bound' || !node || node.nodeType !== 3 || descriptions.has(node)
        || authorValueOf(node) !== record.binding.baseline || !isOriginal(node)) return
      observedNodes.set(authorKey, node)
      descriptions.set(node, { scope: ordered(scopeOf(elementOf(node))), observation: {
        node, authorKey, record, initialValue: record.binding.baseline, bindingStatus: 'bound',
      } })
      return node
    },
    /** The source owner edited this exact original Text in place. Script
     * replacement and redraw still follow the normal binding resolution. */
    advanceSourceText(node: Text, before: string) {
      const previous = descriptions.get(node)
      if (!previous) return
      const { observation } = previous
      const { authorKey, record } = observation
      if (options.records()[authorKey] || record.binding.baseline !== before || observedNodes.get(authorKey) !== node) return
      descriptions.set(node, { scope: previous.scope, observation: { ...observation, initialValue: node.data,
        record: { ...record, binding: { ...record.binding, baseline: node.data } } } })
    },
    bindTextContext(node: Node, baseline: string, context: NonNullable<ComponentAuthorBinding['context']>) {
      const current = describe(node)
      if (!current || current.record.binding.baseline !== baseline || options.records()[current.authorKey]) return
      const record = { ...current.record, binding: { ...current.record.binding, context } }
      if (resolve(record).node !== node) return
      descriptions.set(node, { scope: ordered(record.scope ?? {}), observation: { ...current, record } })
    },
    geometry,
    suppressText,
    previewGeometry(authorKey: string, value: ComponentAuthorGeometry | null, moves?: PreviewTranslations) {
      if (session.disposed) return
      if (value === null) {
        previews.delete(previewOwners.get(authorKey) ?? authorKey)
        previewOwners.delete(authorKey)
      }
      else {
        const node = observedNodes.get(authorKey)
        if (!node) return
        const observation = value.textBlock ? blockAnchor(elementOf(node))?.anchor : describe(node)
        if (!observation) return
        const key = observation.authorKey
        if (value.textBlock && (previewOwners.get(authorKey) ?? key) !== key) return
        if (value.textBlock) previewOwners.set(authorKey, key)
        // Keep the same coordinate system through the full drag, even if a
        // hover animation changes the size of an interactive overlay.
        const frame = node.nodeType === 1 && options.interactionFrame
          ? previews.get(key)?.frame ?? options.interactionFrame(elementOf(node)) : undefined
        previews.set(key, { node: observation.node, record: observation.record, geometry: value, frame })
      }
      input.moves = value ? moves : undefined
      refresh()
      if (input.moves) queueMicrotask(() => { input.moves = undefined })
    },
    textStyle,
    scan(): DomAuthorObservation[] { refresh(); const rules: PathRules = new Map(); return withLookup(() => targets().filter(node => visible(node)).flatMap(node => {
      const value = describe(node)
      if (!value) return []
      const style = textStyle(node)
      // A keyed row can move without changing its original write address.
      // Only expose a second path when the live layer order actually changed.
      const path = pathFor(containerOf(node)), original = value.record.binding.path
      const changed = original.length !== path.length || path.some((step, i) => step.index !== original[i]?.index || step.tag !== original[i]?.tag)
      return [{ ...value, ...(changed ? { layerPath: path } : {}), geometry: geometry(node, rules), ...(style ? { textStyle: style } : {}) }]
    })) },
    hit(x: number, y: number, intent: 'select' | 'edit' = 'select'): DomAuthorObservation | undefined {
      return withReadScope(() => {
      const direct = doc.elementFromPoint?.(x, y)
      if (direct && effectControl(direct)) return describe(direct) ?? undefined
      let element = paintedElementAt(x, y)
      if (options.inlineGraphics === 'frame' && element?.localName === 'video' && within(element) && visible(element))
        return describe(element) ?? undefined
      const drawingOwner = element && drawingFrame(element)
      if (drawingOwner && within(drawingOwner) && visible(drawingOwner)) return describe(drawingOwner) ?? undefined
      // The paint reader temporarily makes pointer-transparent ornaments hittable.
      // Honour the native recipient beneath such an overlay, including buttons.
      if (element && shape(element) && element.closest('[aria-hidden="true"]') && direct && direct !== element
        && !direct.contains(element)) element = direct
      const control = element && controlOf(element) || direct && (!element || element.contains(direct)) && controlOf(direct)
      if (element && options.inlineGraphics && !element.closest('[contenteditable],' + paintIgnore)) {
        // The artwork inside a control is a separate target from the
        // caption. Keep all the strokes of a button icon together.
        const icon = control && element instanceof win.SVGElement && !element.closest('text')
          ? element.closest('svg') : undefined
        const frame = icon ?? frameOf(element)?.frame
        if (frame && within(frame) && !frame.matches('html,body') && visible(frame)) {
          if (frame.localName !== 'img') session.artwork.add(frame)
          const picture = describe(frame)
          if (picture) return picture
        }
      }
      // A label can represent its control for dragging, but only an actual
      // text hit should open a caret, even in a very wide button.
      if (control && intent === 'select') {
        const label = labelOf(control)
        if (label && visible(label)) {
          const observation = describe(label)
          if (observation) return observation
        }
      }
      // Native carets snap to the nearest word even in empty padding or far
      // past the end of a short line. Require a rendered line at this point.
      const textAt = (node: Node) => {
        const range = doc.createRange(); range.selectNodeContents(node)
        const lines = range.getClientRects()
        const spans = (box: DOMRect) => box.width > 0 && x >= box.left && x <= box.right
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!
          // Text inside a line paints its parent. A different foreground
          // owner, even an ancestor with an opaque pseudo-element, covers it.
          if (y >= line.top && y <= line.bottom && spans(line)) return !element || element === elementOf(node as Text)
          // Split ordinary leading at the midpoint, keeping each line's
          // own horizontal extent even when the following line is shorter.
          const previous = lines[i - 1]
          if (previous && y >= previous.bottom && y <= line.top
            && line.top - previous.bottom <= Math.max(line.height, previous.height)) {
            const mid = (previous.bottom + line.top) / 2
            if (y <= mid && spans(previous) || y >= mid && spans(line)) return true
          }
        }
        return false
      }
      const position = doc.caretPositionFromPoint?.(x, y)
      const caret = position ? undefined : (doc as Document & { caretRangeFromPoint?(x: number, y: number): Range | null }).caretRangeFromPoint?.(x, y)
      const text = position?.offsetNode ?? caret?.startContainer
      // In a multiline sentence after a bold lead-in the native caret can
      // snap to the lead-in even in the middle of the following run's gap.
      // Prefer that run only between two of its own lines, with no cover.
      if (direct && within(direct) && (!element || element.contains(direct)) && !control) {
        for (const node of direct.childNodes) {
          if (node.nodeType !== 3 || node === text || !eligible(node)) continue
          if (textAt(node) && visible(node)) return describe(node) ?? undefined
        }
      }
      if (text?.nodeType === 3 && eligible(text) && within(text) && textAt(text) && visible(text)) {
        const parent = elementOf(text), textControl = controlOf(parent)
        // A caret may snap to the nearest glyph of a button that has already
        // moved away. The empty parent at that point must not select it.
        const block = textBlockOf(parent)
        if ((!textControl || textControl === control) && (!block || block.contains(direct)) && (!element || element === parent || element.contains(parent)) && direct?.contains(text)) {
          const observation = describe(text); if (observation) return observation
        }
      }
      if (!element || !within(element)) return undefined
      // The paint owner is already known. Its own image or direct text children
      // are the only nodes whose elementOf(node) can equal that owner.
      const shadow = shadowOf(element)
      const local = [element, ...(shadow ? shadow.childNodes : []), ...element.childNodes].filter(eligible)
      for (const node of local) {
        if (elementOf(node) !== element || !visible(node)) continue
        const rect = element.getBoundingClientRect()
        if (node.nodeType === 3 ? !textAt(node) : x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue
        if (shape(node) && node.localName === 'rect' && node.ownerSVGElement && movableDrawing(node.ownerSVGElement)) {
          const svg = node.ownerSVGElement.getBoundingClientRect()
          if (rect.left <= svg.left && rect.top <= svg.top && rect.right >= svg.right && rect.bottom >= svg.bottom) break
        }
        const observation = describe(node)
        if (observation && (!shape(node) || observation.bindingStatus === 'bound')) return observation
      }
      // In a worksheet figure the reference mark and the legend swatch have
      // existing visible labels. Select those owners, not a copy of the ink.
      if (intent === 'select' && element.matches('line[data-chart-reference], [data-chart-legend] > rect')) {
        const chart = element.closest('figure[data-trial-table][data-id] #trial-chart')
        const owner = chart?.closest('figure')
        if (owner && owner.getAttribute('data-trial-table') === owner.getAttribute('data-id')) {
          const label = element.localName === 'line' ? owner.querySelector('#trial-threshold')
            : element.nextElementSibling?.matches('text[data-chart-series-id], text[data-chart-category-id]') ? element.nextElementSibling : null
          const text = label?.firstChild
          if (text?.nodeType === 3 && eligible(text) && visible(text)) return describe(text) ?? undefined
        }
      }
      // A full-size background remains a handle for moving the whole drawing.
      // Text and symbol instances keep their own direct editing gestures.
      const drawing = element.closest('svg')
      if (drawing && movableDrawing(drawing) && within(drawing) && visible(drawing)) return describe(drawing) ?? undefined
      if (intent === 'edit') return undefined
      // A control's padding belongs to the control. A paragraph's padding
      // does not belong to its first formatted word.
      const block = control && blockAnchor(element)
      if (block && visible(block.anchor.node)) return block.anchor
      const figure = !control && figureOf(element)
      const label = figure && figureLabel(figure)
      if (label && visible(label)) return describe(label) ?? undefined
      return undefined
      })
    },
    paintedElementAt(x: number, y: number): Element | undefined { return withReadScope(() => paintedElementAt(x, y)) },
    dispose() {
      if (session.disposed) return
      highlightRegistry?.delete(inputPaintName)
      if (inputPaintRoot) inputPaintRoot.adoptedStyleSheets = inputPaintRoot.adoptedStyleSheets.filter(sheet => sheet !== inputPaintStyle)
      playback.dispose()
    },
  }
}

/** Keep the embedded and in-process consumers on the same paint reader. */
export function domAuthoringFactorySource(includeImageLayout = true, mode: 'edit' | 'playback' = 'edit'): string {
  // Ordinary HTML supplies this once in the consumer, only if needed.
  const layout = includeImageLayout ? htmlImageLayoutSource() : 'options.imageLayout??null'
  const session = `(${mountDomRecords.toString()})(root,options,(${authoringMutationRoots.toString()}),(${splitCssAxes.toString()}),(${webReadoutTail.toString()}),(${captionFormat.toString()}),(${textBlockAddress.toString()}),(${htmlAuthorClasses.toString()}),(${htmlInlineImageStyle.toString()}),(${svgShapeKeys.toString()}),(${atTextRevision.toString()}),${layout},${textRunTags})`
  if (mode === 'playback') return `((root,options)=>${session}.playback)`
  return `((root,options)=>(${createDomAuthoring.toString()})(root,options,(${componentPaintStack.toString()}),${session},(${observeDragBasis.toString()}),(${imageFrame.toString()})))`
}
