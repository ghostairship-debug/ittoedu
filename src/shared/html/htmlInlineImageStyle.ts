import type { createFlowBilateralDom } from '../flowBilateralLayout'

export type HtmlParagraphLayout = { destroy(): void; pauseForInput(): () => void }

/** Same paragraph wrap in source edits and in the embedded DOM consumer. */
export function htmlInlineImageStyle(side: 'left' | 'right' | 'both'): Record<string, string> {
  if (side === 'both') return { position: 'static', display: 'block', float: 'none', 'max-width': '42%',
    margin: '0 auto .3em', '--flow-bilateral': '1' }
  return { position: 'static', float: side, 'max-width': '42%',
    margin: side === 'left' ? '0 .8em .3em 0' : '0 0 .3em .8em' }
}

/** Also embedded in the saved HTML. The paragraph stays the only text owner.
 * Without the space or the script the original image occupies its own line. */
export function layoutHtmlParagraphImage(image: HTMLImageElement, dom: ReturnType<typeof createFlowBilateralDom>, lane: number) {
  const parent = image.parentElement
  if (!parent || parent.localName !== 'p' || image.style.getPropertyValue('--flow-bilateral').trim() !== '1') return
  const key = Symbol.for('flow-bilateral-layout')
  const paragraph = parent as HTMLElement & { [key]?: HtmlParagraphLayout }
  paragraph[key]?.destroy()
  const initial = { position: paragraph.style.position, minHeight: paragraph.style.minHeight }
  const win = paragraph.ownerDocument.defaultView!
  const relative = win.getComputedStyle(paragraph).position === 'static'
  let wide = false
  const position = (on: boolean) => {
    wide = on
    const style = (node: HTMLElement, values: Partial<Pick<CSSStyleDeclaration, 'position' | 'minHeight' | 'left' | 'top'>>) => {
      for (const prop of Object.keys(values) as (keyof typeof values)[])
        if (node.style[prop] !== values[prop]) node.style[prop] = values[prop]!
    }
    style(paragraph, on ? { position: relative ? 'relative' : initial.position,
      minHeight: Math.max(parseFloat(initial.minHeight) || 0, image.offsetHeight) + 'px' } : initial)
    style(image, on ? { position: 'absolute', left: 'calc(50% - ' + image.offsetWidth / 2 + 'px)', top: '0px' }
      : { position: 'static', left: '', top: '' })
  }
  const apply = (gaps: Parameters<typeof dom.applyFlowBilateralDomGaps>[1]) => {
    dom.applyFlowBilateralDomGaps(paragraph, gaps)
    paragraph.normalize()
  }
  const observe = () => dom.observeFlowBilateralLayout(paragraph, {
    beforeMeasure() {
      if (image.parentElement !== paragraph) { paragraph[key]?.destroy(); return }
      position(image.offsetWidth > 0 && paragraph.clientWidth - image.offsetWidth >= lane * 2)
    },
    textRoots: () => wide ? [paragraph] : [],
    apply,
    error() { position(false) },
  })
  let layout = observe()
  paragraph[key] = {
    destroy() {
      layout.destroy()
      position(false)
      apply([])
      delete paragraph[key]
    },
    // The transparent plain-text editor paints a single continuous string.
    // Rejoin the leaf for its existing highlight and keep the image's space.
    pauseForInput() {
      layout.destroy()
      apply([])
      const visibility = image.style.visibility
      image.style.visibility = 'hidden'
      return () => {
        image.style.visibility = visibility
        if (paragraph[key] === this) layout = observe()
      }
    },
  }
}
