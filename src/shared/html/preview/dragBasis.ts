/** CSS inset percentages use the containing block. A percentage in translate
 * uses the moved element itself. Only report axes the page actually anchors.
 * Also serialized into the GLX frame, so keep this function self-contained. */
export function observeDragBasis(element: Element, style: CSSStyleDeclaration, author?: { fractionX?: number; fractionY?: number }) {
  if (!/^(absolute|fixed)$/.test(style.position) || !('offsetParent' in element)) return
  const values = element.computedStyleMap?.()
  if (!values) return
  const doc = element.ownerDocument, parent = (element as HTMLElement).offsetParent
  const basis = !parent || parent === doc.body && doc.defaultView?.getComputedStyle(parent).position === 'static'
    ? doc.documentElement : parent
  const relative = (a: string, b: string) => [a, b].some(name => String(values.get(name)).includes('%'))
  const width = (author?.fractionX !== undefined || relative('left', 'right')) && basis.clientWidth
  const height = (author?.fractionY !== undefined || relative('top', 'bottom')) && basis.clientHeight
  if (!width && !height) return
  // Source order cannot identify the winning breakpoint. Typed OM preserves
  // both percentage units and auto (an unpinned edge) after the cascade.
  const insets: Partial<Record<'left' | 'right' | 'top' | 'bottom', string>> = {}
  for (const name of ['left', 'right', 'top', 'bottom'] as const) {
    const value = values.get(name)?.toString()
    if (value && value !== 'auto') insets[name] = value
  }
  return { ...(width && { width }), ...(height && { height }), insets }
}
