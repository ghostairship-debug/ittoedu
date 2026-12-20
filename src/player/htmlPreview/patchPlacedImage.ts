import type { PlacedImagePatch, PlacedImageState } from '../../shared/workbench/htmlPreview'
import { htmlImageLayout } from '../../shared/html/htmlInlineImageStyle'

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
    if (image.getAttribute('style')?.includes('--flow-bilateral')) htmlImageLayout.of(image.parentElement)?.destroy()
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
    htmlImageLayout.mount(image as HTMLImageElement)
  return true
}
