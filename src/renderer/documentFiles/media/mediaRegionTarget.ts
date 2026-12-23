import type { MediaFileOperation, MediaRectangle } from '../../../shared/workbench/mediaFiles'

export type MediaRegionOperation = Extract<MediaFileOperation, { type: 'image.mosaic-region' | 'image.adjust' | 'pdf.highlight-region' }>
export interface MediaRegionTarget {
  kind: 'image' | 'pdf'
  page: number
  autoSave: boolean
  embedded?: boolean
  unproject?(rectangles: MediaRectangle[]): MediaRectangle[]
  current(): boolean
  apply(operation: MediaRegionOperation): void
}

// Only a live editor can supply a target. Neither the PNG nor the attachment's
// location metadata can reconstruct one after the draft, binding or page changes.
const editors = new WeakMap<Element, MediaRegionTarget>()
export function bindMediaRegion(node: HTMLElement, target: MediaRegionTarget) {
  editors.set(node, target)
  return () => { editors.delete(node) }
}
export function mediaRegionTarget(node: Element) { return editors.get(node) }
