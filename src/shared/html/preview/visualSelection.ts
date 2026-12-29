import { liveTarget, type LiveTarget } from '../liveTarget'
import { interactionFrame } from './interactionFrame'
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

/** Pointer vectors live in viewport space. Each frame has its own parent
 * axes and may be drawn off-centre relative to its transform origin. */
export function measureFrame(element: Element, live = liveTarget(element)): VisualFrame | undefined {
  if (!live?.movable || !live.rotatable) return
  let ancestors = new DOMMatrix()
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const css = getComputedStyle(parent)
    ancestors = transform(css).matrix.scale(parseFloat(css.zoom) || 1).multiply(ancestors)
  }
  if (!ancestors.is2D) return
  const { a, b, c, d } = ancestors.inverse()
  if (![a,b,c,d].every(Number.isFinite)) return
  const css = getComputedStyle(element), { matrix, rotation, sx, sy } = transform(css)
  if (!matrix.is2D) return
  const [ox = 0, oy = 0] = css.transformOrigin.split(' ').map(parseFloat)
  const width = (element as HTMLElement).offsetWidth || parseFloat(css.width) || ox * 2
  const height = (element as HTMLElement).offsetHeight || parseFloat(css.height) || oy * 2
  const { x, y } = matrix.transformPoint({ x: width / 2 - ox, y: height / 2 - oy })
  return { target: address(live), inverse: [a,b,c,d], offset: [x,y], scale: [sx,sy], rotation }
}

function textParts(element: Element) {
  const parts: { node: Element; suffix: string }[] = []
  function visit(node: Element, suffix: string) {
    if ([...node.childNodes].some(n => n.nodeType === 3 && n.nodeValue?.trim())) parts.push({ node, suffix })
    let i = 0
    for (const child of node.children) {
      ++i
      if (child.localName !== 'svg' && child.localName !== 'br') visit(child, suffix + '>' + child.localName + ':nth-child(' + i + ')')
    }
  }
  visit(element, '')
  return parts
}

export function describeSelection(objects: VisibleObject[], handle: (node: VisibleObject['node']) => string, doc: Document) {
  const frames = new Map<Element,string>()
  const items = objects.map(item => {
    const value: HtmlSelectedObject = describeObject(item, handle(item.node))
    const element = item.owner.nodeType === 1 ? item.owner as Element : item.owner.parentElement!
    if (element.ownerDocument !== doc) return { value, box: element }
    const text = item.node.nodeType === 3
    const box = text ? element : interactionFrame(element)
    const target = liveTarget(element)
    value.kind = text ? 'text' : element.localName === 'svg' ? 'svg'
      : element.matches('img,canvas') || getComputedStyle(element).backgroundImage.includes('url(') ? 'image' : 'other'
    value.frame = measureFrame(box, box === element ? target : undefined)
    if (target) value.target = address(target)
    const parts = text && item.owner.nodeType === 1 ? textParts(element) : []
    if (parts.length) value.runs = parts.map(p => p.suffix).filter(Boolean)
    const styles = (parts.length ? parts : [{ node: element }]).map(p => getComputedStyle(p.node))
    value.style = Object.fromEntries(['opacity', ...(text ? textKeys : imageKeys)].map(key => {
      const values = new Set(key === 'opacity' ? [getComputedStyle(element).opacity] : styles.map(style => style.getPropertyValue(key)))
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
