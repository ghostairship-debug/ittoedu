import type { HtmlElementProbe, HtmlPointProbeRequest } from '../../shared/workbench/htmlPreview'

const styleNames = ['color', 'background-color', 'font-size', 'font-weight', 'line-height', 'text-align',
  'border-radius', 'border', 'padding', 'margin', 'gap', 'width', 'height', 'opacity', 'display',
  'justify-content', 'align-items', 'object-fit', 'fill', 'stroke', 'stroke-width']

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
  runtime: (node: Node) => boolean, painted?: (x: number, y: number) => Element | undefined): HtmlElementProbe[] {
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
      probes.push({ path: pathOf(element, siblings), rect: { x, y, width, height },
        dynamic: element.getRootNode() !== doc || runtime(element), directText: textOf(element),
        styles: style ? styleNames.map(name => [name, style.getPropertyValue(name).slice(0, 160)]) : [] })
      if (!ancestors || probes.length >= 10) break
      element = element.parentElement ?? (element.getRootNode() as ShadowRoot).host
    }
    if (ancestors) break
  }
  return probes
}
