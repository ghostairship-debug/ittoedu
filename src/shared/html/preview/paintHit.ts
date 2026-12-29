/** Browser paint order, including decorations whose authored pointer-events are none.
 * The temporary rule is removed synchronously; it never handles or replays input.
 * Self contained because the same reader is embedded in HTML content realms.
 */
export function componentPaintStack(root: Element | ShadowRoot, x: number, y: number, ignore = '', shadowOf?: (element: Element) => ShadowRoot | null | undefined,
  scope?: { prepared: Map<Element | ShadowRoot, { inline: (HTMLElement | SVGElement)[]; styles: string[]; passiveCanvases?: Set<Element> }>; restore: Array<() => void>;
    linearTransform?: (element: Element) => number[] | undefined; readOnly?: boolean
    paint: Map<Element, (x: number, y: number) => boolean>; shown: Map<Element, boolean> }): Element[] {
  const doc = root.ownerDocument, win = doc.defaultView
  if (!win) return []
  const tree = root.getRootNode() as Document | ShadowRoot
  let prepared = scope?.prepared.get(root), restore: (() => void) | undefined
  let elements: Element[]
  try {
    if (!prepared) {
      // Batched reads keep the temporary stylesheet until the end. A single hit can
      // check the original style on just the element under the pointer after restoration.
      const passiveCanvases = scope && new Set([...root.querySelectorAll('canvas[aria-hidden="true"]')]
        .filter(canvas => win.getComputedStyle(canvas).pointerEvents === 'none'))
      const rule = new win.CSSStyleSheet(), previousSheets = [...tree.adoptedStyleSheets]
      const priority = ':is(*,#guoling-hit#guoling-hit#guoling-hit#guoling-hit)'
      rule.replaceSync(`${priority},${priority}::before,${priority}::after{pointer-events:auto!important}${ignore ? `${priority}:is(${ignore}),${priority}:is(${ignore}) *,${priority}:is(${ignore})::before,${priority}:is(${ignore})::after{pointer-events:none!important}` : ''}`)
      tree.adoptedStyleSheets = [...previousSheets, rule]
      restore = () => { tree.adoptedStyleSheets = previousSheets }
      if (scope) scope.restore.push(restore)
      const inline = scope?.readOnly ? [] : [root, ...root.querySelectorAll('[style]')].filter((element): element is HTMLElement | SVGElement =>
        (element instanceof win.HTMLElement || element instanceof win.SVGElement) && element.style.getPropertyPriority('pointer-events') === 'important'
        && element.style.pointerEvents === 'none' && !(ignore && element.closest(ignore)))
      prepared = { inline, passiveCanvases, styles: inline.map(element => element.getAttribute('style')!) }
      scope?.prepared.set(root, prepared)
    }
    for (const element of prepared.inline) element.style.setProperty('pointer-events', 'auto', 'important')
    elements = (tree as Document).elementsFromPoint(x, y).filter(element => root.contains(element))
  }
  finally {
    // Inline important declarations affect authored selectors too. Restore them
    // after each hit; only the software stylesheet and its lookup span the batch.
    prepared?.inline.forEach((element, index) => element.setAttribute('style', prepared!.styles[index]!))
    if (!scope) restore?.()
  }
  const color = (value: string) => Boolean(value && value !== 'none' && value !== 'transparent'
    && !/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(value) && !/\/\s*0(?:\.0+)?\s*\)$/.test(value))
  // Computed sRGB gradient stops with alpha below one leave the artwork
  // visible. Do not make this inference for a URL, opaque stop or unknown color.
  const translucentStop = (stop: string) => stop.startsWith('rgba(') && parseFloat(stop.slice(stop.lastIndexOf(',') + 1)) < 1
  const translucentGradient = (image: string) => {
    if (!image.includes('gradient(')) return false
    const stops = image.match(/rgba\([^)]+\)/g)
    if (!stops?.length || !stops.every(translucentStop)) return false
    return !/[a-z]/i.test(image.replace(/rgba\([^)]+\)/g, '').replace(/(?:repeating-)?linear-gradient\(|deg|px/g, ''))
  }
  // A gradient can paint only the edges of a photo or a ticket. A translucent
  // interval must reveal the picture in every layer. Keep the ordinary
  // foreground hit for unknown sizing, colour stops or image sources.
  const clearAt = (css: CSSStyleDeclaration, x: number, y: number, width: number, height: number) => {
    const all = (list: string, value: string) => list.split(/,\s*/).every(part => part === value)
    if (!all(css.backgroundSize, 'auto') || !all(css.backgroundPosition, '0% 0%')
      || !all(css.backgroundAttachment, 'scroll') || !all(css.backgroundOrigin, 'padding-box')) return false
    const length = (value: string, extent: number) => parseFloat(value) * (value.endsWith('%') ? extent / 100 : 1)
    return css.backgroundImage.split(/,\s*(?!rgba?\()(?=[a-z-]+\()/).every(layer => {
      const circle = /^radial-gradient\(circle at (-?[\d.]+(?:px|%)) (-?[\d.]+(?:px|%)),\s*/.exec(layer)
      const linear = /^linear-gradient\((?:(0deg|90deg|180deg|270deg|to top|to right|to bottom|to left),\s*)?/.exec(layer)
      const prefix = circle ?? linear
      if (!prefix) return false
      const direction = linear?.[1]
      const horizontal = direction === '90deg' || direction === '270deg' || direction === 'to left' || direction === 'to right'
      const reverse = direction === '0deg' || direction === '270deg' || direction === 'to top' || direction === 'to left'
      const extent = horizontal ? width : height, point = horizontal ? x : y
      const at = circle ? Math.hypot(x - length(circle[1]!, width), y - length(circle[2]!, height)) : reverse ? extent - point : point
      const stops = layer.slice(prefix[0].length, -1).split(/,\s*(?=rgba?\()/)
      let previous = -Infinity, clear = false
      for (const [index, stop] of stops.entries()) {
        const match = /^(rgba?\([^)]+\))(?: (-?[\d.]+(?:%|px)))?$/.exec(stop)
        if (!match || circle && match[2]?.endsWith('%')) return false
        const end = match[2] ? length(match[2], extent) : index === 0 ? 0 : !circle && index === stops.length - 1 ? extent : NaN
        if (!Number.isFinite(end)) return false
        const position = Math.max(previous, end), transparent = translucentStop(match[1]!)
        if (at < position) return transparent && (index === 0 || clear)
        previous = position
        clear = transparent
      }
      return clear
    })
  }
  const localPoint = (element: HTMLElement, x: number, y: number) => {
    const box = element.getBoundingClientRect()
    if (!element.offsetWidth || !element.offsetHeight) return false
    // Both a transformed box and its screen bounds share the same centre.
    // Invert the displacement, so a tilted border is not treated as empty.
    const linear = scope?.linearTransform?.(element)
    const delta = linear && new win.DOMMatrix(linear).inverse().transformPoint({
      x: x - box.left - box.width / 2, y: y - box.top - box.height / 2, w: 0,
    })
    const px = (delta ? delta.x + element.offsetWidth / 2 : (x - box.left) * element.offsetWidth / box.width) - element.clientLeft
    const py = (delta ? delta.y + element.offsetHeight / 2 : (y - box.top) * element.offsetHeight / box.height) - element.clientTop
    return { px, py }
  }
  // Chromium reports an ancestor twice when an absolutely positioned pseudo
  // covers its own children. Its background paints behind the children, not
  // on that first hit. Only let the clear centre of a frame pass through.
  const frameInterior = (element: Element) => {
    if (!(element instanceof win.HTMLElement)) return false
    const point = localPoint(element, x, y)
    if (!point) return false
    let frame = false
    for (const pseudo of ['::before', '::after']) {
      let { px, py } = point
      const css = win.getComputedStyle(element, pseudo)
      if (css.content === 'none' || css.content === 'normal' || css.display === 'none') continue
      // Print grain may set transparency on the layer or on each gradient
      // stop. A fixed page treatment also works on a static body.
      if (css.content === '""' && css.inset === '0px' && /^(absolute|fixed)$/.test(css.position)
        && css.mixBlendMode !== 'normal' && (Number(css.opacity) < 1
          || !color(css.backgroundColor) && translucentGradient(css.backgroundImage))) { frame = true; continue }
      if (win.getComputedStyle(element).position === 'static') return false
      if (css.content !== '""' || css.position !== 'absolute' || css.margin !== '0px'
        || css.translate !== 'none' || css.rotate !== 'none' || css.scale !== 'none'
        || css.filter !== 'none' || css.backdropFilter !== 'none') return false
      // Only an outer shadow can extend past the pseudo's own box.
      if (css.boxShadow !== 'none' && !css.boxShadow.split(/,\s*(?=[a-z])/i).every(shadow => shadow.endsWith(' inset'))) return false
      // A hollow frame may be inset from its owner's padding box. Measure the
      // pseudo's own inner edges rather than treating its owner as a solid cover.
      const left = parseFloat(css.left) + parseFloat(css.borderLeftWidth)
      const top = parseFloat(css.top) + parseFloat(css.borderTopWidth)
      const width = parseFloat(css.width) + (css.boxSizing === 'border-box'
        ? -parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth) : parseFloat(css.paddingLeft) + parseFloat(css.paddingRight))
      const height = parseFloat(css.height) + (css.boxSizing === 'border-box'
        ? -parseFloat(css.borderTopWidth) - parseFloat(css.borderBottomWidth) : parseFloat(css.paddingTop) + parseFloat(css.paddingBottom))
      // A sibling pseudo (for example a rail along the top) may paint
      // opaquely elsewhere. Only evaluate the one covering this point.
      if (css.transform !== 'none') {
        const matrix = new win.DOMMatrix(css.transform)
        if (!matrix.is2D || css.transformBox === 'content-box') return false
        const [ox, oy] = css.transformOrigin.split(' ').map(parseFloat)
        const cx = parseFloat(css.left) + ox, cy = parseFloat(css.top) + oy
        const local = matrix.inverse().transformPoint({ x: px - cx, y: py - cy })
        px = cx + local.x
        py = cy + local.y
        if (!Number.isFinite(px) || !Number.isFinite(py)) return false
      }
      if (px < parseFloat(css.left) || px >= left + width + parseFloat(css.borderRightWidth)
        || py < parseFloat(css.top) || py >= top + height + parseFloat(css.borderBottomWidth)) continue
      if (css.boxShadow !== 'none' && !/^rgba\([^)]*,\s*0?\.\d+\) [^,]+ inset$/.test(css.boxShadow)) return false
      if (color(css.backgroundColor) || css.borderImageSource !== 'none'
        || css.backgroundImage !== 'none' && !translucentGradient(css.backgroundImage)
          && !clearAt(css, px - left, py - top, width, height)) return false
      if (!(px >= left && px < left + width && py >= top && py < top + height)) return false
      frame = true
    }
    return frame
  }
  const shown = (element: Element): boolean => {
    const parents: Element[] = []
    let visible = true
    for (let parent: Element | null = element; parent; parent = parent.parentElement ?? (parent.getRootNode() as ShadowRoot).host ?? null) {
      const cached = scope?.shown.get(parent)
      if (cached !== undefined) { visible = cached; break }
      parents.push(parent)
      const css = win.getComputedStyle(parent)
      if (css.display === 'none' || css.opacity !== '' && Number(css.opacity) === 0) { visible = false; break }
    }
    for (const parent of parents) scope?.shown.set(parent, visible)
    return visible
  }
  // The same paint owner is tested at many coordinates in a marker pass. Cache
  // its paint facts only within that synchronous read; border/text membership
  // still depends on each actual point and elementsFromPoint still runs there.
  const paintTest = (element: Element): ((x: number, y: number) => boolean) => {
    const style = win.getComputedStyle(element)
    if (style.visibility === 'hidden' || style.visibility === 'collapse' || !shown(element)) return () => false
    if (color(style.backgroundColor)) return () => true
    const image = style.backgroundImage && style.backgroundImage !== 'none'
    if (image && !style.backgroundImage.includes('gradient(')) return () => true
    if (['box-shadow', 'filter', 'backdrop-filter', 'mask-image', 'border-image-source'].some(name => {
      const value = style.getPropertyValue(name); return Boolean(value && value !== 'none')
    })) return () => true
    for (const pseudo of ['::before', '::after']) {
      const css = win.getComputedStyle(element, pseudo), value = css.content
      if (!value || value === 'none' || value === 'normal' || css.display === 'none' || css.visibility === 'hidden' || Number(css.opacity || '1') === 0) continue
      if (color(css.backgroundColor) || css.backgroundImage && css.backgroundImage !== 'none'
        || css.boxShadow && css.boxShadow !== 'none'
        || value !== '""' && (color(css.getPropertyValue('-webkit-text-fill-color') || css.color) || /^url\(/.test(value))) return () => true
    }
    const rect = element.getBoundingClientRect()
    const sx = element instanceof win.HTMLElement && element.offsetWidth ? rect.width / element.offsetWidth : 1
    const sy = element instanceof win.HTMLElement && element.offsetHeight ? rect.height / element.offsetHeight : 1
    const borders = ['top', 'right', 'bottom', 'left'].flatMap(side => {
      const width = parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0
      if (!width || /^(none|hidden)$/.test(style.getPropertyValue(`border-${side}-style`)) || !color(style.getPropertyValue(`border-${side}-color`))) return []
      return [{ side, width }]
    })
    const border = (x: number, y: number) => borders.some(({ side, width }) => side === 'top' ? y < rect.top + width * sy : side === 'bottom' ? y > rect.bottom - width * sy
      : side === 'left' ? x < rect.left + width * sx : x > rect.right - width * sx)
    if (element.namespaceURI === 'http://www.w3.org/2000/svg') {
      if (['svg', 'g', 'defs', 'symbol', 'a', 'switch'].includes(element.localName)) return border
      const fill = element.localName !== 'line' && color(style.fill) && Number(style.fillOpacity || '1') > 0
      const stroke = color(style.stroke) && Number(style.strokeOpacity || '1') > 0 && parseFloat(style.strokeWidth || '1') > 0
      // SVG auto hits transparent paint too. When only one part is visible,
      // test that part at each point in the geometry's own coordinate space.
      if (win.SVGGeometryElement && element instanceof win.SVGGeometryElement && fill !== stroke && (fill ? style.stroke : style.fill) !== 'none') {
        const inverse = element.getScreenCTM()?.inverse()
        if (inverse) return (x, y) => {
          const point = new win.DOMPoint(x, y).matrixTransform(inverse)
          return (fill ? element.isPointInFill(point) : element.isPointInStroke(point)) || border(x, y)
        }
      }
      return (x, y) => fill || stroke || border(x, y)
    }
    const photo = element instanceof win.HTMLImageElement && element.complete && element.naturalWidth && element.naturalHeight
      && !image && !element.closest('a,button,label,[role=button],[role=link],[tabindex],[onclick],[usemap],[ismap]')
      && !element.onclick && !element.onpointerdown && !element.onmousedown && style.cursor !== 'pointer'
    const passive = element instanceof win.HTMLCanvasElement && element.getAttribute('aria-hidden') === 'true'
      && (prepared?.passiveCanvases?.has(element) ?? style.pointerEvents === 'none')
      && style.objectFit === 'fill'
      && !['top', 'right', 'bottom', 'left'].some(side => parseFloat(style.getPropertyValue('padding-' + side))
        || parseFloat(style.getPropertyValue('border-' + side + '-width')))
    if ((photo || passive) && rect.width && rect.height) {
      // Read one source pixel, even on a large background. Don't replace the
      // author's canvas context, or turn the clear part of a control into a hole.
      const iw = photo ? element.naturalWidth : element.width
      const ih = photo ? element.naturalHeight : element.height
      const padX = parseFloat(style.paddingLeft), padY = parseFloat(style.paddingTop)
      const cw = element.clientWidth - padX - parseFloat(style.paddingRight)
      const ch = element.clientHeight - padY - parseFloat(style.paddingBottom)
      if (!iw || !ih || cw <= 0 || ch <= 0) return () => true
      const fit = style.objectFit
      const scale = fit === 'none' ? 1 : fit === 'cover' ? Math.max(cw / iw, ch / ih)
        : Math.min(cw / iw, ch / ih, fit === 'scale-down' ? 1 : Infinity)
      const w = fit === 'fill' ? cw : iw * scale, h = fit === 'fill' ? ch : ih * scale
      const [u, v, extra] = style.objectPosition.split(' ')
      const inset = (value: string, gap: number) => value.endsWith('%') ? parseFloat(value) * gap / 100 : parseFloat(value)
      const left = inset(u, cw - w), top = inset(v, ch - h)
      if (extra || !Number.isFinite(left + top)) return () => true
      const linear = scope?.linearTransform?.(element)
      const matrix = new win.DOMMatrix(linear)
      if (!linear) for (let parent: Element | null = element; parent; parent = parent.parentElement ?? (parent.getRootNode() as ShadowRoot).host ?? null) {
        const css = win.getComputedStyle(parent), local = new win.DOMMatrix()
        if (css.rotate !== 'none') {
          if (!/^-?[\d.]+deg$/.test(css.rotate)) return () => true
          local.rotateSelf(parseFloat(css.rotate))
        }
        const [sx, sy, sz] = css.scale === 'none' ? [1] : css.scale.split(' ').map(Number)
        if (sz !== undefined || css.perspective !== 'none') return () => true
        local.scaleSelf(parseFloat(css.zoom) || 1).scaleSelf(sx, sy ?? sx)
        if (css.transform !== 'none') local.multiplySelf(new win.DOMMatrix(css.transform))
        matrix.preMultiplySelf(local)
      }
      if (!matrix.is2D) return () => true
      const inverse = matrix.inverse()
      if (!Number.isFinite(inverse.a)) return () => true
      const pixel = doc.createElement('canvas')
      pixel.width = pixel.height = 1
      const context = pixel.getContext('2d', { willReadFrequently: true })
      return (x, y) => {
        if (!context) return true
        const point = inverse.transformPoint({x: x - rect.left - rect.width / 2, y: y - rect.top - rect.height / 2, w: 0})
        const px = point.x + element.offsetWidth / 2 - element.clientLeft - padX
        const py = point.y + element.offsetHeight / 2 - element.clientTop - padY
        if (px < 0 || px >= cw || py < 0 || py >= ch) return border(x, y)
        const col = Math.floor((px - left) * iw / w), row = Math.floor((py - top) * ih / h)
        if (col < 0 || col >= iw || row < 0 || row >= ih) return false
        try {
          context.clearRect(0, 0, 1, 1)
          context.drawImage(element, col, row, 1, 1, 0, 0, 1, 1)
          return context.getImageData(0, 0, 1, 1).data[3] !== 0
        } catch { return true }
      }
    }
    // A transparent button can be a large playback hotspot over a picture.
    // Its background, borders, caption and children contribute their own ink.
    if (/^(img|video|canvas|iframe|object|embed|input|select|textarea)$/.test(element.localName)) return () => true
    const boxes: DOMRect[] = []
    for (const node of element.childNodes) {
      if (node.nodeType !== 3 || !node.textContent?.trim()) continue
      if (!color(style.getPropertyValue('-webkit-text-fill-color') || style.color) && (!style.textShadow || style.textShadow === 'none')) continue
      const range = doc.createRange(); range.selectNodeContents(node)
      boxes.push(...range.getClientRects())
    }
    return (x, y) => {
      if (image) {
        if (!(element instanceof win.HTMLElement)) return true
        const point = localPoint(element, x, y)
        if (!point || !clearAt(style, point.px, point.py, element.clientWidth, element.clientHeight)) return true
      }
      return border(x, y) || boxes.some(box => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
    }
  }
  return elements.flatMap((element, index) => {
    if (elements.indexOf(element, index + 1) !== -1 && frameInterior(element)) return []
    const shadow = shadowOf?.(element) ?? element.shadowRoot
    return shadow ? [...componentPaintStack(shadow, x, y, ignore, shadowOf, scope), element] : [element]
  }).filter((element, index, stack) => {
    // A standalone picture is still replaceable, including a clear placeholder.
    // Skip sampling large background images if only empty ancestors lie below.
    if (element instanceof win.HTMLImageElement && shown(element) && !stack.some((other, i) =>
      i > index && (!other.contains(element) || Array.from(other.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim())))) return true
    let test = scope?.paint.get(element)
    if (!test) { test = paintTest(element); scope?.paint.set(element, test) }
    return test(x, y)
  })
}

// A coordinate observation belongs to the rendered path, not the ordinal of
// a sibling. Used in the editing realm and its isolated workbook projections.
export function inlinePlot(element: Element) {
  if (!(element instanceof HTMLElement) || element.childElementCount) return
  const values: string[] = []
  for (const name of ['left', 'top', 'width', 'height', 'right', 'bottom']) {
    const value = element.style.getPropertyValue(name)
    if (value) values.push(name, value)
  }
  if (!values.length) return
  const path = []
  for (let node: HTMLElement | null = element; node && node !== document.body; node = node.parentElement) {
    path.push([node.localName, node.id, node.className])
    if (node.id) break
  }
  return { path, style: values }
}

export type PlotPaint = { selector: string; property: string; declaration: string; count: number }
export type PlotHit = { mark: string; rendered?: string; paints: PlotPaint[] }
