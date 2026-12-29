import type { HtmlElementProbe, HtmlSelectedObject } from './contracts'
import type { DomAuthorObservation } from './authoringDom'
import { textGroup, type TextGroupCache } from './textGroup'
import { paragraphTextRun } from '../htmlInlineImageStyle'

type Point = { x: number; y: number }
type Rect = HtmlSelectedObject['rect']
type PreviewNode = DomAuthorObservation['node']
export type ObjectHit = { node: PreviewNode; probes?: HtmlElementProbe[] }
export type VisibleObject = ObjectHit & { owner: Node; rect: Rect; text?: string; textNodes?: Text[] }

/** The marker, Ctrl-click and marquee share the same visual boundaries.
 * Keep the actual hit node for returning to single-field editing. */
export function visualObject(hit: ObjectHit, doc: Document, measure: (node: PreviewNode) => Rect,
  groups?: TextGroupCache): VisibleObject {
  const { node } = hit
  if (node.nodeType === 3 && node.ownerDocument === doc) {
    const group = textGroup(node as Text, groups)
    if (group) return { ...hit, owner: group.owner, rect: group.rect, text: group.text, textNodes: group.parts.map(part => part.node) }
    const run = paragraphTextRun(node as Text)
    if (run) return { ...hit, owner: run.fragments[0]!, rect: run.range.getBoundingClientRect(), text: run.text }
  }
  return { ...hit, owner: node, rect: measure(node) }
}

export function describeObject(item: VisibleObject, handle: string): HtmlSelectedObject {
  const { owner, node, text, rect: { x, y, width, height } } = item
  const element = owner.nodeType === 1 ? owner as Element : owner.parentElement!
  const name = text || node.nodeValue || element.getAttribute('alt') || element.getAttribute('aria-label')
    || element.getAttribute('title') || (element.localName === 'video' ? '视频' : item.probes ? '画面对象' : element.localName === 'svg' ? 'SVG 图形' : '图片')
  const path: string[] = []
  for (let el: Element | null = element; el && path.length < 8; el = el.parentElement) {
    if (el.id) { path.unshift('#' + CSS.escape(el.id)); break }
    const index = el.parentElement ? Array.prototype.indexOf.call(el.parentElement.children, el) + 1 : 1
    path.unshift(el.localName + ':nth-child(' + index + ')')
  }
  return { handle, rect: { x, y, width, height }, label: name.trim().replace(/\s+/g, ' ').slice(0, 160), selector: path.join('>').slice(-240) }
}

export function insideMarquee(visible: VisibleObject[], rect: Rect, base: Map<Node, ObjectHit>) {
  const hits = new Map(base)
  for (const item of visible) {
    const r = item.rect
    if (r.x >= rect.x && r.y >= rect.y && r.x + r.width <= rect.x + rect.width && r.y + r.height <= rect.y + rect.height)
      hits.set(item.owner, item)
  }
  return hits
}

/** A drag previews only the visible objects completely inside the rectangle.
 * The preview lives in the existing editor shadow layer, outside the authored DOM. */
export function startMarquee(layer: ShadowRoot, start: Point, visible: VisibleObject[], base: Map<Node, ObjectHit>) {
  const box = layer.ownerDocument.createElement('div')
  box.dataset.htmlMarquee = ''
  box.style.cssText = 'position:fixed;pointer-events:none;box-sizing:border-box;border:1px dashed #187569;background:#209a891a'
  const preview = new Map<Node, HTMLDivElement>()
  return (point: Point, phase: 'update' | 'end' | 'cancel') => {
    const left = Math.min(point.x, start.x), top = Math.min(point.y, start.y)
    const width = Math.abs(point.x - start.x), height = Math.abs(point.y - start.y)
    if (phase === 'cancel' || Math.max(width, height) < 4) { box.remove(); return }
    const hits = insideMarquee(visible, { x: left, y: top, width, height }, base)
    if (phase === 'end') { box.remove(); return hits }
    if (!box.isConnected) layer.appendChild(box)
    Object.assign(box.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' })
    for (const { owner, rect: r } of visible) {
      if (!hits.has(owner) || preview.has(owner)) continue
      const mark = layer.ownerDocument.createElement('div')
      mark.style.cssText = `position:fixed;pointer-events:none;box-sizing:border-box;border:1px solid #187569;left:${r.x}px;top:${r.y}px;width:${r.width}px;height:${r.height}px`
      box.appendChild(mark)
      preview.set(owner, mark)
    }
    for (const [owner, mark] of preview) if (!hits.has(owner)) { mark.remove(); preview.delete(owner) }
  }
}
