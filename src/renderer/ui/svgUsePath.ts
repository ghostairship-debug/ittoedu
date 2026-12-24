import { svgVertices, type Vertex } from './svgVertices'

const ns = 'http://www.w3.org/2000/svg'
const href = (node:Element) => node.getAttribute('href') ?? node.getAttribute('xlink:href')

/** A visible instance may be a path, a group of paths or a symbol. Keep
 * path order local to the definition; clip paths and markers are not ink. */
export function usePath(node: Element, part = 0) {
  if (node.localName !== 'use') return
  const ref = href(node)
  if (!ref?.startsWith('#')) return
  const owner = node.ownerDocument.getElementById(ref.slice(1)) as unknown as SVGElement | null
  if (!owner || owner.namespaceURI !== ns) return
  const paths = owner.localName === 'path' ? [owner] : ['symbol','g'].includes(owner.localName)
    ? Array.from(owner.querySelectorAll('path')).filter(p => {
      for (let parent: Element | null = p.parentElement; parent && parent !== owner; parent = parent.parentElement) {
        if (['defs','symbol','clipPath','mask','pattern','marker','foreignObject'].includes(parent.localName)) return false
      }
      return true
    }) : []
  const path = paths[part]
  if (!path) return
  return { path, paths, owner, ref }
}

function localDefinition(owner: SVGElement) {
  const copy = owner.cloneNode(true) as SVGElement
  const ids = new Map<string,string>()
  const nodes = [copy, ...copy.querySelectorAll('*')]
  for (const el of nodes) {
    el.removeAttribute('data-cw-author-key')
    if (el.id) {
      const newId = 'path-' + crypto.randomUUID()
      ids.set(el.id,newId)
      el.id = newId
    }
  }
  // Gradients, masks, internal <use> and clipped details must stay local.
  for (const el of nodes) for (const attr of Array.from(el.attributes)) {
    if (attr.localName === 'href' && attr.value.startsWith('#') && ids.has(attr.value.slice(1)))
      attr.value = '#' + ids.get(attr.value.slice(1))
    else if (attr.value.includes('url(')) attr.value = attr.value.replace(/url\(\s*(['"]?)#([^\s'")]+)\1\s*\)/g,
      (match, _, id) => ids.has(id) ? 'url(#' + ids.get(id) + ')' : match)
  }
  return copy
}

export function pathVertices(node: SVGGraphicsElement, shared: boolean, part = 0): Vertex[] {
  const instance = usePath(node,part)
  if (!instance) return svgVertices(node)
  const { path, owner, ref } = instance
  if (path.style.getPropertyValue('d')) return []
  const ids = new Set([ref, ...Array.from(owner.querySelectorAll('[id]'), el => '#' + el.id)])
  const split = !shared && (!owner.closest('defs,symbol') ||
    Array.from(node.ownerDocument.querySelectorAll('use,textPath,mpath')).some(other =>
      other !== node && !owner.contains(other) && ids.has(href(other) ?? '')))
  return svgVertices(path).map(p => ({ ...p, apply(use, x, y) {
    const target = usePath(use,part)!
    if (split && target.ref === ref) {
      const copy = localDefinition(target.owner)
      let defs = use.ownerDocument.documentElement.querySelector(':scope > defs')
      if (!defs) { defs = use.ownerDocument.createElementNS(ns,'defs'); use.ownerDocument.documentElement.prepend(defs) }
      defs.append(copy)
      if (use.hasAttribute('href')) use.setAttribute('href','#'+copy.id)
      else use.setAttributeNS('http://www.w3.org/1999/xlink','xlink:href','#'+copy.id)
      p.apply(usePath(use,part)!.path,x,y)
    } else p.apply(target.path,x,y)
  }}))
}

/** Let SVG resolve the symbol's viewBox, preserveAspectRatio, lengths and path transform.
 * The measurement node never enters the saved document. */
export function vertexMatrix(node: SVGGraphicsElement, part = 0) {
  const matrix = node.getScreenCTM?.()
  const instance = usePath(node,part)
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
  const chain: Element[] = []
  for (let item: Element | null = path; item; item = item.parentElement) {
    chain.unshift(item)
    if (item === owner) break
  }
  let child: SVGGraphicsElement = probe
  for (const item of chain) {
    const group = node.ownerDocument.createElementNS(ns,'g')
    if (item.hasAttribute('transform')) group.setAttribute('transform',item.getAttribute('transform')!)
    if ((item as SVGElement).style.transform) group.style.transform = (item as SVGElement).style.transform
    child.append(group)
    child = group
  }
  const root = node.ownerSVGElement
  root.append(probe)
  const basis = root.getScreenCTM(), screen = child.getScreenCTM()
  probe.remove()
  if (!basis || !screen) return null
  return matrix.translate(use.x.baseVal.value,use.y.baseVal.value).multiply(basis.inverse().multiply(screen))
}
