import type { GeometryPoint } from '../../core/components/geometry'
import type { ComponentCanvasRow } from '../../shared/contracts/component-platform/runtime'
import { invertMatrix, transformPoint } from '../../core/components/geometry'
import { componentClientMatrix } from '../../player/components/runtime/componentClientMatrix'
import { componentPaintStack, type PlotHit } from '../../components/web/paintHit'
import { componentInlineChildAt, type ComponentInlineChildHit } from '../authoring/nativeInlineAuthoring'

export const COMPONENT_AUTHOR_HIT = 'component-author-hit-test'
export interface ComponentAuthorHitResult {
  plot?: PlotHit
  canvasRow?: ComponentCanvasRow
  authorKey: string | null
  paintedKeys?: string[]
  /** A realm can paint a foreground object without exposing an author field. */
  painted: boolean
  mountGeneration?: number
}
export interface ComponentAuthorHitRequest {
  point: GeometryPoint
  candidates?: readonly string[]
  resolve(result: ComponentAuthorHitResult): void
}

/** Source realms own CSS paint order. A builtin with no realm keeps its geometric hit. */
export function requestComponentAuthorHit(root: HTMLElement | null, point: GeometryPoint, candidates?: readonly string[]): Promise<ComponentAuthorHitResult | undefined> {
  if (!root) return Promise.resolve(undefined)
  return new Promise(resolve => {
    const event = new CustomEvent<ComponentAuthorHitRequest>(COMPONENT_AUTHOR_HIT, { cancelable: true, detail: { point, candidates, resolve } })
    root.dispatchEvent(event)
    if (!event.defaultPrevented && root.dataset.componentRender) {
      // World owns the stable slot; Host owns its current private mount root.
      // Follow only these direct software nodes, never authored descendants.
      const worldRoot = [...root.children].find((element): element is HTMLElement => element instanceof HTMLElement
        && element.dataset.componentRuntimeRoot === root.dataset.componentRender)
      const realmRoot = worldRoot && [...worldRoot.children].find((element): element is HTMLElement => element instanceof HTMLElement
        && element.dataset.componentInstanceId === root.dataset.componentRender)
      realmRoot?.dispatchEvent(event)
    }
    if (!event.defaultPrevented) resolve(undefined)
  })
}

const authorChrome = '[data-slide-authoring-hit-plane],.canvas-authoring-targets,.canvas-editable-outlines,.author-field-affordances,.canvas-line-overlay,[data-handle],[data-line-handle],.teacher-controller-overlay,.selection-quick-bar,.text-edit-toolbar,[data-component-professional-editor],.text-edit-overlay,.image-safe-area-guides'
export interface VisibleComponentAuthorHit { instanceId: string; plot?: PlotHit; authorKey?: string | null; mountGeneration?: number; inlineChild?: ComponentInlineChildHit; canvasRow?: ComponentCanvasRow; canvasRoot?: HTMLElement }

export function componentAuthorPaintStack(root: HTMLElement | null, point: GeometryPoint): Element[] {
  return root ? componentPaintStack(root, point.x, point.y, authorChrome) : []
}

/** A native image is already cropped and flipped in the DOM. Read only the
 * pressed pixel in this placement. An unreadable image keeps its normal hit. */
function clearImagePixel(image: HTMLImageElement, point: GeometryPoint) {
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) return false
  const matrix = componentClientMatrix(image)
  if (!matrix) return false
  const local = transformPoint(invertMatrix(matrix), point)
  const x = Math.floor(local.x * image.naturalWidth / image.offsetWidth)
  const y = Math.floor(local.y * image.naturalHeight / image.offsetHeight)
  if (!(x >= 0 && x < image.naturalWidth && y >= 0 && y < image.naturalHeight)) return false
  const pixel = image.ownerDocument.createElement('canvas')
  pixel.width = pixel.height = 1
  try {
    const context = pixel.getContext('2d', { willReadFrequently: true })
    if (!context) return false
    context.drawImage(image, x, y, 1, 1, 0, 0, 1, 1)
    return context.getImageData(0, 0, 1, 1).data[3] === 0
  } catch { return false }
}

/** Resolve outer paint first, then ask that same Source realm about its content.
 * A Surface background can stop the search without becoming a selectable object.
 */
export async function visibleComponentAuthorHit(root: HTMLElement | null, point: GeometryPoint,
  contentElement: (id: string) => HTMLElement | null | undefined,
  options?: { elements?: readonly Element[]; blocks?(element: Element): boolean | undefined }): Promise<VisibleComponentAuthorHit | null> {
  if (!root) return null
  const elements = options?.elements ?? componentAuthorPaintStack(root, point)
  const realmHits = new Map<string, ComponentAuthorHitResult | undefined>()
  for (const element of elements) {
    const blocks = options?.blocks?.(element)
    if (blocks === true) return null
    if (blocks === false) continue
    const owner = element.closest<HTMLElement>('[data-component-instance]'), id = owner?.dataset.componentInstance
    const inlineChild = componentInlineChildAt(element)
    if (inlineChild) return { instanceId: id ?? inlineChild.ownerId, authorKey: null, inlineChild }
    if (!id) return null
    const content = contentElement(id), matrix = content && componentClientMatrix(content)
    if (!content?.contains(element)) return { instanceId: id, authorKey: null }
    if (!realmHits.has(id)) realmHits.set(id, matrix ? await requestComponentAuthorHit(content, transformPoint(invertMatrix(matrix), point)) : undefined)
    if (!realmHits.get(id) && element instanceof HTMLImageElement && clearImagePixel(element, point)) {
      // The native filter wrapper below the img belongs to that same paint.
      // Keep the outer frame and any independently painted layers in the stack.
      realmHits.set(id, { painted: false, authorKey: null })
    }
    const hit = realmHits.get(id)
    if (hit && !hit.painted && !hit.authorKey) continue
    return { instanceId: id, ...(hit ? { authorKey: hit.authorKey, mountGeneration: hit.mountGeneration, canvasRow: hit.canvasRow, plot: hit.plot,
      ...(hit.canvasRow?.box && { canvasRoot: content }) } : {}) }
  }
  return null
}
