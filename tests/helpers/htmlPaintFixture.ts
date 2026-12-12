import { vi } from 'vitest'

/** Supply missing CSSOM and paint geometry in jsdom. The real HTML hit test still decides the target. */
export function htmlPaintFixture(element: Element) {
  const previous: Array<() => void> = []
  const install = (owner: object, key: string, value: unknown) => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key)
    Object.defineProperty(owner, key, { configurable: true, writable: true, value })
    previous.push(() => { if (descriptor) Object.defineProperty(owner, key, descriptor); else Reflect.deleteProperty(owner, key) })
  }
  install(document, 'adoptedStyleSheets', [])
  install(CSSStyleSheet.prototype, 'replaceSync', () => {})
  install(document, 'elementFromPoint', () => element)
  install(document, 'elementsFromPoint', () => [element])
  install(Range.prototype, 'getClientRects', function (this: Range) { return [this.getBoundingClientRect()] })
  const computed = window.getComputedStyle.bind(window)
  const css = vi.spyOn(window, 'getComputedStyle').mockImplementation(el => computed(el))
  return () => { css.mockRestore(); for (const restore of previous) restore() }
}
