/** Serialized into the editor frame. Keep the gesture out of author DOM,
 * mutation observers, saved CSS and the page's own animation timeline. */
export function glxGeometryPreview() {
  type Style = Record<string, string>
  function begin(selector: string, node: Element) {
    const inline = node instanceof HTMLElement && getComputedStyle(node).display === 'inline'
    const values = (style: Style) => inline ? { ...style, display: 'inline-block' } : style
    // Suppressing transitions on an existing paused transition would cancel
    // it permanently. Put a short-lived effect on top in that case.
    if (node.getAnimations().some(animation => animation instanceof CSSTransition)) {
      const animation = node.animate([], { fill: 'both', duration: 1 })
      animation.pause()
      animation.currentTime = 0
      return {
        node,
        paint(style: Style) {
          const keys = values(style)
          ;(animation.effect as KeyframeEffect).setKeyframes([keys, keys])
        },
        clear() { animation.cancel() },
      }
    }
    // A previous edit may itself be !important. A constructed sheet wins
    // over that rule, and has no effect on authored attributes or indices.
    const sheet = new CSSStyleSheet()
    sheet.insertRule(selector + ':is(*,#glx-gesture){transition-property:none!important}')
    const declaration = (sheet.cssRules[0] as CSSStyleRule).style
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    return {
      node,
      paint(style: Style) {
        for (const [key, value] of Object.entries(values(style))) declaration.setProperty(key, value, 'important')
      },
      clear() {
        // Reveal the original value while transitions are still suppressed.
        // Otherwise transition:all starts a return animation and the very
        // next verification observes a displaced object.
        declaration.cssText = 'transition-property:none!important'
        node.getBoundingClientRect()
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet)
      },
    }
  }
  const gestures = new Map<string, ReturnType<typeof begin>>()
  function clear(selector?: string) {
    for (const [key, entry] of gestures) {
      if (selector && selector !== key) continue
      entry.clear()
      gestures.delete(key)
    }
  }
  function paint(selector: string, style?: Style) {
    if (!style) return clear(selector)
    let entry = gestures.get(selector)
    if (entry && !entry.node.isConnected) return clear(selector)
    if (!entry) {
      const matches = document.querySelectorAll(selector)
      if (matches.length !== 1) return
      entry = begin(selector, matches[0]!)
      gestures.set(selector, entry)
    }
    entry.paint(style)
  }
  return { clear, paint, get active() { return gestures.size > 0 } }
}
