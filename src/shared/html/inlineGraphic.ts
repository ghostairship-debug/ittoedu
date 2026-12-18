import type { ComponentAuthorField } from '../contracts/component-platform/runtime'

/** Inline drawings share the image frame gestures, but have no file to replace. */
export function authorInlineGraphic(field?: Pick<ComponentAuthorField, 'kind' | 'binding'> | null) {
  const tag = field?.kind === 'image' && field.binding?.path.at(-1)?.tag
  return tag === 'svg' || tag === 'use' ? 'SVG' : tag === 'canvas' ? 'Canvas' : undefined
}
