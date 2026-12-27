import type { HtmlPanel, htmlPanelNavigation } from '../v2/htmlPanelNavigation'
import type { previewPageRoutes } from '../v2/previewPageRoutes'
import type { revealSlides } from '../v2/glxRevealSlides'

export type InnerItem = HtmlPanel | { kind: 'program' | 'reveal'; title: string; active?: boolean; disabled?: boolean }
export type InnerAction = { type: 'html-preview.inner'; loadId: string; context?: boolean; target?: { index: number; item: InnerItem } }

/** Runs inside the author preview, including the native document of a compiled
 * HTML file. Listing never dispatches an event, calls a setter or plays a row. */
export function innerPageControls(program: ReturnType<typeof previewPageRoutes>['program'],
  panels: ReturnType<typeof htmlPanelNavigation>, control: ReturnType<typeof programPageControl>,
  slides: typeof revealSlides) {
  type Deck = {
    isReady(): boolean; getCurrentSlide(): Element; getSlidesElement(): Element
    getIndices(page: Element): { h: number; v?: number }
    getSlide(h: number, v?: number): Element; slide(h: number, v?: number): void
  }
  function deck() {
    const value = Reflect.get(window, 'Reveal') as Deck | undefined
    if (value?.isReady?.()) return value
  }
  function read(): InnerItem[] {
    if (program) {
      const current = control.current()
      return program.titles.map((title, i) => ({ kind: 'program', title, active: i === current }))
    }
    const presentation = deck()
    if (presentation) {
      const pages = slides(document)
      const current = presentation.getCurrentSlide()
      if (pages.length) return pages.map(({ page, title }) => ({ kind: 'reveal', title, active: page === current }))
    }
    return panels.read()
  }
  function locate({ index, item }: NonNullable<InnerAction['target']>) {
    if (!Number.isSafeInteger(index) || index < 0) return false
    if (item.kind === 'program') return program?.titles[index] === item.title && control.navigate(index)
    if (item.kind === 'reveal') {
      const presentation = deck(), target = slides(document)[index]
      if (!presentation || !target || target.title !== item.title ||
        presentation.getSlidesElement() !== target.page.closest('.slides')) return false
      const { h, v } = presentation.getIndices(target.page)
      if (!Number.isInteger(h) || v !== undefined && !Number.isInteger(v) || presentation.getSlide(h, v) !== target.page) return false
      if (presentation.getCurrentSlide() !== target.page) presentation.slide(h, v)
      return presentation.getCurrentSlide() === target.page
    }
    return panels.locate(index, item as HtmlPanel)
  }
  return { read, locate, restore: panels.restore }
}

/** Serialized into both editors. A closure-bound setter must confirm its
 * cursor after the turn. A selector-based deck must display the requested page. */
export function programPageControl(program: ReturnType<typeof previewPageRoutes>['program'],
  panels: ReturnType<typeof htmlPanelNavigation>, readCursor?: () => number) {
  const bound = () => Reflect.get(globalThis, Symbol.for('guoling.glx.innerPage')) as
    [(index: number) => unknown, () => number] | undefined
  function current() {
    if (program?.bound) return bound()?.[1]()
    if (program?.selector) {
      const pages = Array.from(document.querySelectorAll(program.selector))
      const shown = pages.filter(page => !page.closest('[hidden],[inert],[aria-hidden=true]') &&
        page.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false)
      if (shown.length === 1) return pages.indexOf(shown[0])
    } else if (readCursor) return readCursor()
  }
  function navigate(index: number) {
    if (!program || !Number.isInteger(index) || index < 0 || index >= program.titles.length) return false
    if (program.bound) {
      const link = bound()
      if (!link) return false
      const [show, read] = link
      return show(index) !== false && read() === index
    }
    const show = Reflect.get(window, program.name)
    if (typeof show !== 'function') return false
    if (program.selector) return panels.turn(program.selector, index, program.titles.length, show)
    const result = show(index)
    const accepted = (value: unknown) => value !== false && (!readCursor || readCursor() === index)
    return result instanceof Promise ? result.then(accepted) : accepted(result)
  }
  return { current, navigate }
}
