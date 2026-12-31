import { HTML_PREVIEW_TARGET_MAX, type HtmlAnimationCommand, type HtmlElementProbe, type HtmlPointProbeRequest, type ComponentAuthorGeometry } from './contracts'
import { createAuthoringFrameGeometry } from './authoringFrame'
import { observeDragBasis } from './dragBasis'
import { elementAnimationOrigin, elementPaintOrigin } from './elementPaintOrigin'

const styleNames = ['color', 'background-color', 'font-size', 'font-weight', 'line-height', 'text-align',
  'border-radius', 'border', 'padding', 'margin', 'gap', 'width', 'height', 'opacity', 'display',
  'justify-content', 'align-items', 'object-fit', 'fill', 'stroke', 'stroke-width', 'translate']

const { viewportLinearMatrix, multiply } = createAuthoringFrameGeometry()

/** CSS translate precedes the element's own transform. SVG's parent CTM includes
 * the viewport, viewBox, and every outer group, all in the preview's CSS pixels. */
function translationSpace(element: Element, style: CSSStyleDeclaration) {
  const parent = element.parentElement, win = element.ownerDocument.defaultView
  if (!win || !parent || style.display === 'contents' || style.display === 'none') return
  if (element instanceof win.HTMLElement && style.display === 'inline' && !element.matches('img,canvas,video,iframe,input,button,textarea,select')) return
  if (element instanceof win.SVGElement && !(element instanceof win.SVGGraphicsElement)) return
  if (parent instanceof win.SVGGraphicsElement) {
    const matrix = parent.getScreenCTM()
    if (matrix) return [matrix.a, matrix.b, matrix.c, matrix.d, 0, 0] as const
    return
  }
  const matrix = viewportLinearMatrix(parent), zoom = parseFloat(style.zoom) || 1
  return matrix && multiply(matrix, [zoom, 0, 0, zoom, 0, 0])
}

/** Only the last explicit pick is previewable. An additive animation leaves the
 * authored inline style and transform untouched, including on cancellation. */
export function createElementPreview(resume: (animation: Animation) => void) {
  // A recreated layer can have the same selector and animation name.
  // Only keep the actual objects under the last picked point.
  const motions = new Map<string, { target: Element; animation: CSSAnimation }>()
  let paused: CSSAnimation | undefined
  const release = () => {
    if (paused?.playState === 'paused') resume(paused)
    paused = undefined
  }
  const targets = new Map<string, Element>()
  let animation: Animation | undefined, effect: KeyframeEffect | undefined, serial = 0
  const clear = () => {
    release(); motions.clear()
    animation?.cancel(); effect = undefined; animation = undefined; targets.clear()
  }
  return {
    clear,
    track(target: Element, animation: CSSAnimation) {
      if (animation.playState !== 'running' || animation.timeline !== target.ownerDocument.timeline || animation.playbackRate <= 0) return
      const key = 'motion-' + ++serial
      motions.set(key, { target, animation })
      return key
    },
    control({ key, action }: HtmlAnimationCommand) {
      const item = motions.get(key)
      if (!item) return
      const { animation, target } = item
      if (!target.isConnected || !target.getAnimations().includes(animation) || animation.timeline !== target.ownerDocument.timeline) return
      const time = animation.currentTime
      if (typeof time !== 'number') return
      if (action === 'pause' && animation.playState === 'running') {
        release()
        animation.pause()
        animation.currentTime = time
        paused = animation
        return time
      }
      if (paused !== animation || animation.playState !== 'paused') return
      if (action === 'resume') { release(); return 'running' }
      if (action === 'step') {
        const end = Number(animation.effect?.getComputedTiming().endTime)
        if (time + 100 >= end) {
          animation.finish()
          paused = undefined
          return 'finished'
        }
        animation.currentTime = time + 100
        return animation.currentTime
      }
    },
    observe(element: Element, style: CSSStyleDeclaration): HtmlElementProbe['drag'] {
      const matrix = translationSpace(element, style)
      if (!matrix || Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) < 1e-10) return
      const authorKey = `inspect-${++serial}`
      targets.set(authorKey, element)
      return { authorKey, parentToViewport: [...matrix], basis: observeDragBasis(element, style) }
    },
    preview(key: string, geometry: ComponentAuthorGeometry | null) {
      const element = targets.get(key)
      if (!element) return false
      if (!element.isConnected || !geometry) { clear(); return true }
      const frames = [{ translate: `${geometry.translateX ?? 0}px ${geometry.translateY ?? 0}px` }]
      if (effect?.target === element) effect.setKeyframes(frames)
      else {
        animation?.cancel()
        effect = new KeyframeEffect(element, frames, { duration: 0, fill: 'forwards', composite: 'add' })
        animation = new Animation(effect, element.ownerDocument.timeline)
        animation.currentTime = 0
      }
      return true
    },
  }
}

function textOf(element: Element) {
  // Do not serialize forms, executable source or the full text of containers.
  if (['input', 'textarea', 'select', 'option', 'script', 'style'].includes(element.localName) ||
    element.closest('[contenteditable]')) return ''
  for (const child of element.childNodes) {
    if (child.nodeType !== 3) continue
    const text = (child.nodeValue ?? '').trim()
    if (text) return text.slice(0, 160)
  }
  return ''
}

/** Keep a visible page readout as displayed. A slider value or elapsed wall
 * time is not evidence of the playhead of an arbitrary JS animation. */
function pointReadout(doc: Document, element: Element): Pick<HtmlElementProbe, 'mediaTime' | 'output'> {
  if (doc.defaultView && element instanceof doc.defaultView.HTMLVideoElement && element.readyState >= 2 &&
      !element.seeking && Number.isFinite(element.currentTime) && element.currentTime >= 0)
    return { mediaTime: element.currentTime }
  const outputs = doc.querySelectorAll('output')
  if (outputs.length !== 1 || outputs[0].checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return {}
  const output = outputs[0], { x, y, width, height } = output.getBoundingClientRect()
  if (!width || !height || !output.contains(doc.elementFromPoint?.(x + width / 2, y + height / 2))) return {}
  const text = textOf(output)
  return text ? { output: { text, rect: { x, y, width, height } } } : {}
}

type Siblings = { indices: Map<Element, number>; counts: Map<string, number> }

/** Reuse the preview's existing innerHTML interception. No evaluation, page
 * annotations, stack walking or recording of markup or form values. */
export function inlineMarkupWrites(doc: Document) {
  const writes = new WeakMap<Element, { script: Element; classes: string; keys: [string, string][] }>()
  return {
    record(owner: Element) {
      const script = doc.currentScript
      if (!script || script.hasAttribute('src')) { writes.delete(owner); return }
      const keys: [string, string][] = []
      for (const attr of owner.attributes) if (attr.name.startsWith('data-') && attr.name.length <= 80
        && /^[\w-]{1,160}$/.test(attr.value) && keys.length < 32) keys.push([attr.name, attr.value])
      writes.set(owner, { script, classes: owner.getAttribute('class') ?? '', keys })
    },
    lookup(target: Element): HtmlElementProbe['markup'] {
      let depth = 0
      for (let element: Element | null = target; element; element = element.parentElement, depth++) {
        const write = writes.get(element)
        if (!write) continue
        if (write.classes !== (element.getAttribute('class') ?? '')
          || write.keys.some(([name, value]) => element!.getAttribute(name) !== value)) return
        // The preview inserts its own inline frame bootstrap before the
        // authored scripts. It has no position in a fresh source document.
        const script = [...doc.querySelectorAll('script:not([src]):not([id^="cw-html-"])')].indexOf(write.script)
        if (script >= 0) return { depth, script, keys: write.keys }
        return
      }
    },
  }
}

function pathOf(element: Element, cache: Map<ParentNode, Siblings>): HtmlElementProbe['path'] {
  const path: HtmlElementProbe['path'] = []
  for (let current: Element | null = element; current && path.length < 128; current = current.parentElement) {
    const parent = current.parentNode ?? current.ownerDocument
    let siblings = cache.get(parent)
    if (!siblings) {
      siblings = { indices: new Map(), counts: new Map() }
      cache.set(parent, siblings)
      for (const item of parent.children) {
        siblings.indices.set(item, siblings.indices.size)
        siblings.counts.set(item.localName, (siblings.counts.get(item.localName) ?? 0) + 1)
      }
    }
    path.unshift({ name: current.localName.slice(0, 100), index: siblings.indices.get(current) ?? 0,
      peers: siblings.counts.get(current.localName) ?? 1,
      id: current.id.slice(0, 160), classes: (current.getAttribute('class') ?? '').trim().slice(0, 300) })
  }
  return path
}

/** Both the editor pick and pointer inspection use the same source evidence.
 * This read does not switch the selection, release a drag or resume an animation. */
export function readHtmlElementProbe(doc: Document, element: Element, runtime: (node: Node) => boolean,
  style: CSSStyleDeclaration | null | undefined, siblings = new Map<ParentNode, Siblings>(),
  markupOf?: ReturnType<typeof inlineMarkupWrites>['lookup'], withPaint = true): HtmlElementProbe {
  const { x, y, width, height } = element.getBoundingClientRect()
  const markup = markupOf?.(element)
  const paint = withPaint && elementPaintOrigin(element)
  return { path: pathOf(element, siblings), rect: { x, y, width, height },
    dynamic: element.getRootNode() !== doc || runtime(element), directText: textOf(element),
    ...(markup ? { markup } : {}), ...(paint && paint.length ? { paint } : {}),
    styles: style ? styleNames.map(name => [name, style.getPropertyValue(name).slice(0, 160)]) : [] }
}

/** One layout read per distinct hit. Never walk or serialize the document for a brush stroke. */
export function probeHtmlElements(doc: Document, points: HtmlPointProbeRequest['points'], ancestors: boolean,
  runtime: (node: Node) => boolean, painted?: (x: number, y: number) => Element | undefined,
  preview?: ReturnType<typeof createElementPreview>,
  markupOf?: ReturnType<typeof inlineMarkupWrites>['lookup'],
  textTargetOf?: (element: Element) => HtmlElementProbe['textTarget'], layers = false,
  locate?: (element: Element, rect: HtmlElementProbe['rect']) => boolean): HtmlElementProbe[] {
  if (ancestors) preview?.clear()
  const seen = new Set<Element>(), probes: HtmlElementProbe[] = []
  const siblings = new Map<ParentNode, Siblings>()
  for (const point of points) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) continue
    const native = doc.elementFromPoint?.(point.x, point.y)
    const control = ancestors && native?.closest('button, a[href], [role="button"], [role="link"]')
    const paint = painted?.(point.x, point.y)
    let element = paint && !paint.contains(native) ? paint : native
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint?.(point.x, point.y)
      if (!inner || inner === element || inner.getRootNode() !== element.shadowRoot) break
      element = inner
    }
    const front = element
    // A control owns its decorative descendants, including the space between
    // their strokes. Unrelated foreground paint keeps its own location.
    const owner = control && control.contains(front) ? control : front
    // A pointer-transparent drawing may paint across a separate control.
    // Preserve both, including when they have no common selectable ancestor.
    const separate = control && !control.contains(front) && !front?.contains(control) ? control : null
    const add = (element: Element, behind = false) => {
      seen.add(element)
      const style = ancestors ? doc.defaultView?.getComputedStyle(element) : null
      const selected = ancestors && (element === control || element === front)
      const probe = readHtmlElementProbe(doc, element, runtime, style, siblings, selected ? markupOf : undefined, selected)
      const drag = !probe.dynamic && style && preview?.observe(element, style)
      const animation = layers && style && style.animationName !== 'none' && elementAnimationOrigin(element, preview?.track)
      const textTarget = ancestors && points.length === 1 && element === front && probe.directText && textTargetOf?.(element)
      const location = locate && element === owner && probe.rect.width > 0 && probe.rect.height > 0
        && (element === control || !!paint && element.contains(paint)) && locate(element, probe.rect)
      if (location) {
        const label = probe.directText || element.getAttribute('aria-label') || element.getAttribute('title') || ''
        probe.renderedLocation = { label: label.trim().slice(0, 160) }
      }
      probes.push({ ...probe, ...(!ancestors && points.length === 1 && pointReadout(doc, element)),
        ...(animation ? { animation } : {}), ...(textTarget ? { textTarget } : {}), ...(drag ? { drag } : {}),
        ...(control === element ? { receiver: true } : {}), ...(behind ? { behind: true as const } : {}) })
    }
    while (element && element !== doc.body && element !== doc.documentElement && !seen.has(element)) {
      add(element)
      if (!ancestors || probes.length >= 10) break
      // The secondary item is not an ancestor. Keep the painted item's actual
      // ancestor chain for navigation and the existing group drag.
      if (separate && element === front) element = separate
      else if (separate && element === separate) element = front?.parentElement ?? null
      else element = element.parentElement ?? (element.getRootNode() as ShadowRoot).host
    }
    // Only the inspector asks for the stack. The page keeps its pointer
    // receiver and dropping an image still uses the foreground paragraph.
    if (layers && ancestors && front && doc.elementsFromPoint) {
      const animatedGroups = new Set<Element>()
      for (const lower of doc.elementsFromPoint(point.x, point.y)) {
        if (probes.length >= 10) break
        if (seen.has(lower) || lower.contains(front) || front.contains(lower)
          || lower === doc.body || lower === doc.documentElement) continue
        add(lower, true)
        // SVG hit testing can report a <use> but omit its animated group.
        for (let parent = lower.parentElement; parent && parent !== doc.body && !seen.has(parent); parent = parent.parentElement) {
          if (parent.getAnimations?.().some(item => 'animationName' in item)) animatedGroups.add(parent)
        }
      }
      for (const group of animatedGroups) {
        if (probes.length >= HTML_PREVIEW_TARGET_MAX) break
        if (!seen.has(group)) add(group, true)
      }
    }
    if (ancestors) break
  }
  return probes
}
