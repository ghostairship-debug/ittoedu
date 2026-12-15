import type { HtmlElementProbe, HtmlPointProbeRequest } from '../../shared/workbench/htmlPreview'
import { createAuthoringFrameGeometry } from '../../components/web/authoringFrame'
import type { ComponentAuthorGeometry } from '../../shared/contracts/component-platform/runtime'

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
export function createElementDragPreview() {
  const targets = new Map<string, Element>()
  let animation: Animation | undefined, effect: KeyframeEffect | undefined, serial = 0
  const clear = () => { animation?.cancel(); effect = undefined; animation = undefined; targets.clear() }
  return {
    clear,
    observe(element: Element, style: CSSStyleDeclaration): HtmlElementProbe['drag'] {
      const matrix = translationSpace(element, style)
      if (!matrix || Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) < 1e-10) return
      const authorKey = `inspect-${++serial}`
      targets.set(authorKey, element)
      return { authorKey, parentToViewport: [...matrix] }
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

type Siblings = { indices: Map<Element, number>; counts: Map<string, number> }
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

/** One layout read per distinct hit. Never walk or serialize the document for a brush stroke. */
export function probeHtmlElements(doc: Document, points: HtmlPointProbeRequest['points'], ancestors: boolean,
  runtime: (node: Node) => boolean, painted?: (x: number, y: number) => Element | undefined,
  dragPreview?: ReturnType<typeof createElementDragPreview>): HtmlElementProbe[] {
  if (ancestors) dragPreview?.clear()
  const seen = new Set<Element>(), probes: HtmlElementProbe[] = []
  const siblings = new Map<ParentNode, Siblings>()
  for (const point of points) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) continue
    const native = doc.elementFromPoint?.(point.x, point.y)
    const paint = painted?.(point.x, point.y)
    let element = paint && !paint.contains(native) ? paint : native
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint?.(point.x, point.y)
      if (!inner || inner === element || inner.getRootNode() !== element.shadowRoot) break
      element = inner
    }
    while (element && element !== doc.body && element !== doc.documentElement && !seen.has(element)) {
      seen.add(element)
      const { x, y, width, height } = element.getBoundingClientRect()
      const style = ancestors ? doc.defaultView?.getComputedStyle(element) : null
      const dynamic = element.getRootNode() !== doc || runtime(element)
      const drag = !dynamic && style && dragPreview?.observe(element, style)
      probes.push({ path: pathOf(element, siblings), rect: { x, y, width, height },
        dynamic, directText: textOf(element), ...(drag ? { drag } : {}),
        styles: style ? styleNames.map(name => [name, style.getPropertyValue(name).slice(0, 160)]) : [] })
      if (!ancestors || probes.length >= 10) break
      element = element.parentElement ?? (element.getRootNode() as ShadowRoot).host
    }
    if (ancestors) break
  }
  return probes
}
