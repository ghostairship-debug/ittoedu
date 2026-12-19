import type { PlacedImagePatch, PlacedImageState } from '../../shared/workbench/htmlPreview'
import { createFlowBilateralDom } from '../../shared/flowBilateralLayout'
import { FLOW_TEXT_LANE_WITH_GAP_PX } from '../../shared/flowMediaLayout'
import { layoutHtmlParagraphImage, type HtmlParagraphLayout } from '../../shared/html/htmlInlineImageStyle'

const layoutKey = Symbol.for('flow-bilateral-layout')
const paragraphLayout = (element: Element | null) =>
  (element as (Element & { [layoutKey]?: HtmlParagraphLayout }) | null)?.[layoutKey]

/** The empty display spacers can split one source text run. An inline mark or
 * another image is still a real source boundary. */
export function paragraphTextRun(node: Text) {
  const gap = (n: Node | null) => n?.nodeType === 1 && (n as Element).hasAttribute('data-flow-bilateral-gap')
  if (!gap(node.previousSibling) && !gap(node.nextSibling)) return
  const root = node.parentElement?.closest('p')
  const layout = paragraphLayout(root ?? null)
  if (!layout) return
  let first: Node = node, last: Node = node
  while (gap(first.previousSibling) || first.previousSibling?.nodeType === 3) first = first.previousSibling!
  while (gap(last.nextSibling) || last.nextSibling?.nodeType === 3) last = last.nextSibling!
  const fragments: Text[] = []
  let offset = 0, text = ''
  for (let item: Node | null = first; item; item = item.nextSibling) {
    if (item === node) offset = text.length
    if (item.nodeType === 3) { fragments.push(item as Text); text += (item as Text).data }
    if (item === last) break
  }
  const range = node.ownerDocument.createRange()
  range.setStart(fragments[0]!, 0)
  range.setEnd(fragments.at(-1)!, fragments.at(-1)!.length)
  return { fragments, offset, text, range, layout }
}

export function findHtmlElement(doc: Document, path: PlacedImageState['path']): Element | null {
  let element: Element | null = null
  for (const step of path) {
    element = (element ?? doc).children.item(step.index)
    if (!element || element.localName !== step.name) return null
  }
  return element
}

function setStyle(element: Element, style: string | null) {
  if (style === null) element.removeAttribute('style')
  else element.setAttribute('style', style)
}

/** Resolve both ends before changing the live page. Only the inserted image changes parents. */
export function patchPlacedImage(doc: Document, { before, after, paragraph }: PlacedImagePatch): boolean {
  const image = before ? findHtmlElement(doc, before.path) : doc.createElement('img')
  if (!image || image.localName !== 'img') return false
  if (before && image.getAttribute('src') !== before.attributes.src) return false
  const parent = after && findHtmlElement(doc, after.path.slice(0, -1))
  const p = paragraph && findHtmlElement(doc, paragraph.path)
  if (paragraph && (p?.localName !== 'p' || p !== parent && p !== image.parentElement)) return false
  const release = () => {
    if (image.getAttribute('style')?.includes('--flow-bilateral')) paragraphLayout(image.parentElement)?.destroy()
  }

  if (after && parent) {
    const last = after.path.at(-1)
    const src = after.attributes.src
    if (last?.name !== 'img' || !src) return false
    if (before ? src !== before.attributes.src : !src.startsWith('data:image/')) return false
    if (parent !== doc.body && parent.localName !== 'p') return false
    // The destination index excludes this image. Restoring an older float
    // must still put it before the first text run, after any earlier images.
    const siblings = [...parent.children].filter(item => item !== image && !item.hasAttribute('data-flow-bilateral-gap'))
    if (last.index > siblings.length) return false
    release()
    const next = parent === doc.body ? siblings[last.index] ?? null
      : last.index ? siblings[last.index - 1]!.nextSibling : parent.firstChild
    if (!before) {
      for (const key of ['src', 'alt', 'width', 'height']) {
        const value = after.attributes[key]
        if (value !== undefined) image.setAttribute(key, value)
      }
    }
    setStyle(image, after.attributes.style ?? null)
    parent.insertBefore(image, next)
  } else if (before && !after) { release(); image.remove() }
  else return false
  if (p && paragraph) setStyle(p, paragraph.style)
  if (after?.attributes.style?.includes('--flow-bilateral'))
    layoutHtmlParagraphImage(image as HTMLImageElement, createFlowBilateralDom(), FLOW_TEXT_LANE_WITH_GAP_PX)
  return true
}
