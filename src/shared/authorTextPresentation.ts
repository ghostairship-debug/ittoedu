import type { ComponentAuthorSpotInput } from './contracts/component-platform/runtime'

export const AUTHOR_TEXT_STYLE_PROPERTIES = ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
  'font-variant', 'font-kerning', 'font-feature-settings', 'font-variation-settings', 'color', 'fill',
  'text-decoration-line', 'text-decoration-color', 'text-decoration-style', 'text-decoration-thickness', 'text-underline-offset',
  'text-shadow', 'text-align', 'text-indent', 'line-height', 'letter-spacing', 'word-spacing', 'text-transform', 'white-space',
  'direction', 'unicode-bidi', 'writing-mode', 'text-orientation', 'tab-size', 'word-break', 'overflow-wrap', 'hyphens'] as const

/** Current display only. These CSS values never become author content or formatting defaults. */
export function readAuthorTextStyle(element: Element): ComponentAuthorSpotInput['textStyle'] {
  const computed = element.ownerDocument.defaultView?.getComputedStyle(element)
  return computed ? Object.fromEntries(AUTHOR_TEXT_STYLE_PROPERTIES.map(name => [name, computed.getPropertyValue(name)])) : undefined
}
