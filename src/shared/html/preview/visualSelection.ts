import { liveTarget, type LiveTarget } from '../liveTarget'
import { cleanPictureFilter } from '../pictureLayers'
import { interactionFrame, pictureControls } from './interactionFrame'
import { describeObject, type VisibleObject } from './objectSelection'
import { readSvgPaint } from './svgPaint'
import type { HtmlSelectedObject, VisualFrame, VisualStyleEdit } from './contracts'

const textKeys = ['font-family','font-size','color','font-weight','font-style','text-decoration-line','text-align','line-height','letter-spacing']
const imageKeys = ['filter','outline-width','outline-color','outline-style','border-top-left-radius','box-shadow']
export const pictureProperties = [...imageKeys, 'object-fit','object-position','opacity','rotate','scale','width','height',
  'clip-path','mask-image','mask-composite','outline-offset','background-size','background-position','background-image']

function address({ selector, guard, translate, display }: LiveTarget) {
  return { selector, guard, translate, display }
}

function transform(css: CSSStyleDeclaration) {
  const [sx = 1, sy = sx] = css.scale === 'none' ? [] : css.scale.split(' ').map(Number)
  const rotation = parseFloat(css.rotate) || 0
  const axes = new DOMMatrix().rotate(rotation).scale(sx, sy)
  const matrix = css.transform === 'none' ? axes : axes.multiply(new DOMMatrix(css.transform))
  return { matrix, rotation, sx, sy }
}

/** The unscaled reference box used by CSS percentage translation. */
function referenceSize(css: CSSStyleDeclaration): [number, number] {
  const content = css.transformBox === 'content-box' || css.transformBox === 'fill-box'
  const extra = Number(!content) - Number(css.boxSizing === 'border-box')
  const amount = (key: string) => parseFloat(css.getPropertyValue(key)) || 0
  const edge = (side: string) => amount('padding-' + side) + amount('border-' + side + '-width')
  return [amount('width') + extra * (edge('left') + edge('right')),
    amount('height') + extra * (edge('top') + edge('bottom'))]
}

/** Pointer vectors live in viewport space. Each frame has its own parent
 * axes and may be drawn off-centre relative to its transform origin. */
export function measureFrame(element: Element, live = liveTarget(element), hotspot = false): VisualFrame | undefined {
  if (!live?.movable || !live.rotatable) return
  const svg = hotspot && element instanceof SVGGraphicsElement && element.ownerSVGElement ? element : undefined
  let ancestors = new DOMMatrix()
  if (svg && svg.parentElement instanceof SVGGraphicsElement) {
    // Includes viewBox mapping and nested group transforms.
    const matrix = svg.parentElement.getScreenCTM()
    if (!matrix) return
    ancestors = DOMMatrix.fromMatrix(matrix)
  } else for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const css = getComputedStyle(parent)
    ancestors = transform(css).matrix.scale(parseFloat(css.zoom) || 1).multiply(ancestors)
  }
  if (!ancestors.is2D) return
  const { a, b, c, d } = ancestors.inverse()
  if (![a,b,c,d].every(Number.isFinite)) return
  const css = getComputedStyle(element), { matrix, rotation, sx, sy } = transform(css)
  if (!matrix.is2D) return
  const [ox = 0, oy = 0] = css.transformOrigin.split(' ').map(parseFloat)
  const bounds = svg?.getBBox()
  const local = css.transformBox === 'fill-box' || css.transformBox === 'content-box'
  const reference = hotspot && !svg ? referenceSize(css) : undefined
  const width = bounds?.width || reference?.[0] || (element as HTMLElement).offsetWidth || parseFloat(css.width) || ox * 2
  const height = bounds?.height || reference?.[1] || (element as HTMLElement).offsetHeight || parseFloat(css.height) || oy * 2
  const { x, y } = matrix.transformPoint({ x: width / 2 - ox + (bounds && !local ? bounds.x : 0),
    y: height / 2 - oy + (bounds && !local ? bounds.y : 0) })
  // SVG graphics transform directly without changing their display mode.
  const target = { ...address(live), display: svg ? undefined : live.display }
  return { target, inverse: [a,b,c,d], offset: [x,y], scale: [sx,sy], rotation,
    ...(reference && reference[0] > 0 && reference[1] > 0 && { reference }) }
}

/** The model receives short IDs and image-relative rectangles. Keep the
 * live addresses on the editor side, bound to this exact observation. */
export function pictureHotspots(image: Element, originalClasses?: WeakMap<Node, string>, listening?: (node: Element) => boolean) {
  const picture = image.getBoundingClientRect()
  const regions = pictureControls(image, listening).flatMap((control, i) => {
    const live = liveTarget(control, undefined, undefined, originalClasses)
    const frame = live && measureFrame(control, live, true)
    if (!frame) return []
    const rect = control.getBoundingClientRect()
    const label = (control.getAttribute('aria-label') || control.getAttribute('title') ||
      control.textContent?.trim() || '热区 ' + (i + 1)).replace(/\s+/g, ' ').slice(0, 160)
    return [{ id: 'h' + (i + 1), label, frame,
      x: (rect.left - picture.left) / picture.width, y: (rect.top - picture.top) / picture.height,
      width: rect.width / picture.width, height: rect.height / picture.height }]
  })
  return regions.length ? regions : undefined
}

function textParts(element: Element, textNodes: Text[]) {
  const parents = new Set<Element | null>(textNodes.map(node => node.parentElement))
  const parts: { node: Element; suffix: string }[] = []
  function visit(node: Element, suffix: string) {
    if (parents.has(node)) parts.push({ node, suffix })
    let i = 0
    for (const child of node.children) {
      ++i
      if (child.localName !== 'svg' && child.localName !== 'br') visit(child, suffix + '>' + child.localName + ':nth-child(' + i + ')')
    }
  }
  visit(element, '')
  return parts
}

export function describeSelection(objects: VisibleObject[], handle: (node: VisibleObject['node']) => string, doc: Document,
  listening?: (node: Element) => boolean) {
  const frames = new Map<Element,string>()
  const items = objects.map(item => {
    const value: HtmlSelectedObject = describeObject(item, handle(item.node))
    const element = item.owner.nodeType === 1 ? item.owner as Element : item.owner.parentElement!
    if (element.ownerDocument !== doc) return { value, box: element }
    const text = item.node.nodeType === 3
    const box = text ? element : interactionFrame(element, listening)
    const target = liveTarget(element)
    value.kind = text ? 'text' : element.localName === 'svg' ? 'svg'
      : element.matches('img,canvas,video') || getComputedStyle(element).backgroundImage.includes('url(') ? 'image' : 'other'
    value.frame = measureFrame(box, box === element ? target : undefined)
    if (target) value.target = address(target)
    const parts = item.textNodes ? textParts(element, item.textNodes) : []
    if (parts.length) value.runs = parts.map(p => p.suffix).filter(Boolean)
    const styles = (parts.length ? parts : [{ node: element }]).map(p => getComputedStyle(p.node))
    value.style = Object.fromEntries(['opacity', ...(text ? textKeys : imageKeys)].map(key => {
      const values = new Set(key === 'opacity' ? [getComputedStyle(element).opacity] : styles.map(style =>
        key === 'filter' ? cleanPictureFilter(style.filter) : style.getPropertyValue(key)))
      return [key, values.size === 1 ? [...values][0]! : '']
    }))
    if (value.kind === 'svg') {
      value.svgPaint = readSvgPaint(element)
      for (const key of ['fill','stroke','width'] as const) {
        const colors = new Set(value.svgPaint?.map(p => p[key]).filter(v => v !== undefined))
        value.style[key === 'width' ? 'stroke-width' : key] = colors.size === 1 ? String([...colors][0]) : ''
      }
    }
    if (!frames.has(box)) frames.set(box, value.handle)
    return { value, box }
  })
  return items.map(({ value, box }) => {
    for (let p: Element | null = box; p; p = p.parentElement) {
      const outer = frames.get(p)
      if (outer && outer !== value.handle) { value.parent = outer; break }
    }
    return value
  })
}

/** A preview lasts for one gesture. Restore only the changed properties,
 * leaving changes made by the running page alone. */
export function createVisualPreview(doc: Document) {
  const saved = new Map<CSSStyleDeclaration, Map<string, [string,string]>>()
  return {
    get active() { return saved.size > 0 },
    show(edits: VisualStyleEdit[] | null) {
      for (const [style, values] of saved) for (const [key, [value, priority]] of values)
        style.setProperty(key, value, priority)
      saved.clear()
      for (const { target, patch } of edits ?? []) {
        const el = doc.querySelector<HTMLElement | SVGElement>(target.selector)
        if (!el?.style) continue
        const style = el.style, values = saved.get(style) ?? new Map<string, [string,string]>()
        saved.set(style, values)
        for (const [key, value] of Object.entries(patch)) {
          if (!values.has(key)) values.set(key, [style.getPropertyValue(key), style.getPropertyPriority(key)])
          style.setProperty(key, value, 'important')
        }
      }
    },
  }
}
