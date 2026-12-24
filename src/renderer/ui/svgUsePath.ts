import { svgVertices, type Vertex } from './svgVertices'

const ns = 'http://www.w3.org/2000/svg'
const href = (node:Element) => node.getAttribute('href') ?? node.getAttribute('xlink:href')

/** An instance may reference a path directly or a single-path symbol. Never guess within a compound icon. */
export function usePath(node: Element) {
  if (node.localName !== 'use') return
  const ref = href(node)
  if (!ref?.startsWith('#')) return
  const owner = node.ownerDocument.getElementById(ref.slice(1)) as unknown as SVGElement | null
  if (!owner || owner.namespaceURI !== ns) return
  const path = owner.localName === 'path' ? owner
    : owner.localName === 'symbol' && owner.children.length === 1 && owner.firstElementChild?.localName === 'path'
      ? owner.firstElementChild as SVGElement : undefined
  if (!path || path.style.getPropertyValue('d')) return
  return { path, owner, ref }
}

export function pathVertices(node: SVGGraphicsElement, shared: boolean): Vertex[] {
  const instance = usePath(node)
  if (!instance) return svgVertices(node)
  const { path, owner, ref } = instance
  const split = !shared && (!owner.closest('defs,symbol') ||
    Array.from(node.ownerDocument.querySelectorAll('use,textPath,mpath')).some(other => other !== node && href(other) === ref))
  return svgVertices(path).map(p => ({ ...p, apply(use, x, y) {
    const target = usePath(use)!
    if (split && target.ref === ref) {
      const copy = target.owner.cloneNode(true) as SVGElement
      copy.id = 'path-' + crypto.randomUUID()
      if (target.path !== target.owner) copy.firstElementChild!.removeAttribute('id')
      for (const item of [copy, ...copy.querySelectorAll('[data-cw-author-key]')]) item.removeAttribute('data-cw-author-key')
      let defs = use.ownerDocument.documentElement.querySelector(':scope > defs')
      if (!defs) { defs = use.ownerDocument.createElementNS(ns,'defs'); use.ownerDocument.documentElement.prepend(defs) }
      defs.append(copy)
      if (use.hasAttribute('href')) use.setAttribute('href','#'+copy.id)
      else use.setAttributeNS('http://www.w3.org/1999/xlink','xlink:href','#'+copy.id)
      p.apply(target.path === target.owner ? copy : copy.firstElementChild!,x,y)
    } else p.apply(target.path,x,y)
  }}))
}

/** Let SVG resolve the symbol's viewBox, preserveAspectRatio, lengths and path transform.
 * The measurement node never enters the saved document. */
export function vertexMatrix(node: SVGGraphicsElement) {
  const matrix = node.getScreenCTM?.()
  const instance = usePath(node)
  if (!matrix || !instance || !node.ownerSVGElement) return matrix
  const { path, owner } = instance
  const use = node as SVGUseElement
  const probe = node.ownerDocument.createElementNS(ns,'svg')
  probe.setAttribute('visibility','hidden')
  probe.setAttribute('pointer-events','none')
  if (owner.localName === 'symbol') {
    for (const key of ['viewBox','preserveAspectRatio','width','height']) {
      const value = (key === 'width' || key === 'height' ? node.getAttribute(key) : null) ?? owner.getAttribute(key)
      if (value) probe.setAttribute(key,value)
    }
  }
  const child = node.ownerDocument.createElementNS(ns,'g')
  if (path.hasAttribute('transform')) child.setAttribute('transform',path.getAttribute('transform')!)
  probe.append(child)
  const root = node.ownerSVGElement
  root.append(probe)
  const basis = root.getScreenCTM(), screen = child.getScreenCTM()
  probe.remove()
  if (!basis || !screen) return null
  return matrix.translate(use.x.baseVal.value,use.y.baseVal.value).multiply(basis.inverse().multiply(screen))
}
