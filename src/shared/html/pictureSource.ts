/** Observe just the selected artwork. Return local resource addresses to the
 * owning preview lease. Inline SVG is copied as vectors, never screen pixels. */
export function visiblePictureSource(element: Element, original = false): string | undefined {
  const view = element.ownerDocument.defaultView
  if (!view) return
  const style = view.getComputedStyle(element)
  const image = (value: string) => value.match(/url\("([^"]+)"\)/)?.[1]
  if (element instanceof view.HTMLImageElement)
    return (!original && image(style.content)) || element.currentSrc || element.src || undefined
  if (element instanceof view.HTMLCanvasElement) {
    try { return element.toDataURL() } catch { return }
  }
  if (element instanceof view.HTMLVideoElement) return
  if (!(element instanceof view.SVGSVGElement) || !original && style.getPropertyValue('--gl-replaced-svg').trim())
    return image(style.backgroundImage)
  const copy = element.cloneNode(true) as SVGSVGElement
  const paint = ['fill','fill-opacity','fill-rule','stroke','stroke-width','stroke-opacity','stroke-dasharray','stroke-linecap',
    'stroke-linejoin','color','font-family','font-size','font-weight','text-anchor','stop-color','stop-opacity','visibility']
  const descendants = [copy,...copy.querySelectorAll('*')]
  const originals = [element,...element.querySelectorAll('*')]
  copy.removeAttribute('style')
  // Keep external symbol references self-contained, including icon sprites.
  const included = new Set<string>()
  for (let i = 0; i < descendants.length; i++) {
    const item = descendants[i]!
    if (!(item instanceof view.SVGElement)) continue
    const node = originals[i]!
    const css = view.getComputedStyle(node)
    const parent = i && node.parentElement ? view.getComputedStyle(node.parentElement) : undefined
    for (const key of paint) {
      const value = css.getPropertyValue(key)
      if (value && (item.hasAttribute(key) || value !== parent?.getPropertyValue(key))) item.style.setProperty(key, value)
    }
    if (i && css.display === 'none') item.style.display = 'none'
    if (i && !original && css.opacity !== '1') item.style.opacity = css.opacity
    if (item.localName !== 'use') continue
    const href = item.getAttribute('href') ?? item.getAttribute('xlink:href')
    if (!href?.startsWith('#') || included.has(href)) continue
    const ref: Element | null = element.ownerDocument.getElementById(href.slice(1))
    if (ref && !element.contains(ref) && !ref.contains(element)) {
      const defs = view.document.createElementNS('http://www.w3.org/2000/svg','defs')
      defs.appendChild(ref.cloneNode(true))
      copy.prepend(defs)
      included.add(href)
    }
  }
  const box = element.viewBox.baseVal
  const width = box.width || parseFloat(style.width), height = box.height || parseFloat(style.height)
  if (width && height) {
    copy.setAttribute('width', String(width))
    copy.setAttribute('height', String(height))
  }
  copy.querySelectorAll('script').forEach(s => s.remove())
  for (const el of [copy,...copy.querySelectorAll('*')])
    for (const name of el.getAttributeNames()) if (name.startsWith('on')) el.removeAttribute(name)
  const xml = new view.XMLSerializer().serializeToString(copy)
  return 'data:image/svg+xml,' + encodeURIComponent(xml)
}
