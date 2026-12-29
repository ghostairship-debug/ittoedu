import type { HtmlAuthorField } from './preview/contracts'

/** Anonymous siblings in an icon often differ only by their native geometry.
 * Keep paint out of the address so changing a fill never changes its owner. */
export function svgShapeKeys(tag: string): string[] | undefined {
  switch (tag) {
    case 'path': return ['d']
    case 'use': return ['href', 'xlink:href', 'x', 'y', 'transform', 'stroke-width']
    case 'polygon': case 'polyline': return ['points']
    case 'rect': return ['x', 'y', 'width', 'height', 'rx', 'ry']
    case 'circle': return ['cx', 'cy', 'r']
    case 'ellipse': return ['cx', 'cy', 'rx', 'ry']
  }
}

/** These objects share image frame gestures but cannot accept an image src. */
export function authorInlineGraphic(field?: Pick<HtmlAuthorField, 'kind' | 'binding'> | null) {
  const tag = field?.kind === 'image' && field.binding?.path.at(-1)?.tag
  if (!tag || tag === 'img') return
  if (tag === 'video') return '视频'
  if (tag === 'svg' || svgShapeKeys(tag)) return 'SVG'
  return tag === 'canvas' ? 'Canvas' : 'CSS 图形'
}

export function authorSpotIsSvgText(spot: Pick<HtmlAuthorField, 'binding'>): boolean {
  const boundary = [...spot.binding?.path ?? []].reverse().find(step => /^(?:svg|foreignobject)$/i.test(step.tag))
  return boundary?.tag.toLowerCase() === 'svg'
}
