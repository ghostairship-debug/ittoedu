/** Presentation-only glyph handoff. Backgrounds, layout and the source document remain mounted. */
export function hideNativeInputGlyphs(host: HTMLElement, resolve: () => Element[]): () => void {
  const hidden = new Map<HTMLElement | SVGElement, { value: string; priority: string }>()
  const restore = (element: HTMLElement | SVGElement) => {
    const previous = hidden.get(element)
    if (previous && element.style.getPropertyValue('visibility') === 'hidden') {
      if (previous.value) element.style.setProperty('visibility', previous.value, previous.priority)
      else element.style.removeProperty('visibility')
    }
    hidden.delete(element)
  }
  const update = () => {
    const next = new Set(resolve().filter((element): element is HTMLElement | SVGElement => 'style' in element
      && !element.closest('[data-component-professional-editor]')))
    for (const element of hidden.keys()) if (!next.has(element)) restore(element)
    for (const element of next) {
      if (!hidden.has(element)) hidden.set(element, { value: element.style.getPropertyValue('visibility'), priority: element.style.getPropertyPriority('visibility') })
      if (element.style.getPropertyValue('visibility') !== 'hidden') element.style.setProperty('visibility', 'hidden', 'important')
    }
  }
  const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(update)
  observer?.observe(host, { subtree: true, childList: true })
  update()
  return () => { observer?.disconnect(); for (const element of hidden.keys()) restore(element) }
}

export function nativeTextGlyphs(host: HTMLElement, instanceId: string): Element[] {
  return [...host.querySelectorAll('[data-text-component-content]')].filter(element => {
    const owner = element.closest<HTMLElement>('[data-component-instance]')
    return !element.closest('[data-component-professional-editor]') && (!owner || owner.dataset.componentInstance === instanceId)
  })
}
