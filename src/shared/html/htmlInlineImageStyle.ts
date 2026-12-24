import { createFlowBilateralDom, FLOW_TEXT_LANE_WITH_GAP_PX } from './paragraphImageLayout'

export type HtmlParagraphLayout = { destroy(): void; pauseForInput(): () => void }

export function htmlImageLayoutSource() {
  return `(${createHtmlImageLayout.toString()})((${layoutHtmlParagraphImage.toString()}),(${createFlowBilateralDom.toString()})(),${FLOW_TEXT_LANE_WITH_GAP_PX})`
}

/** Same paragraph wrap in source edits and in the embedded DOM consumer. */
export function htmlInlineImageStyle(side: 'left' | 'right' | 'both'): Record<string, string> {
  if (side === 'both') return { position: 'static', display: 'block', float: 'none', 'max-width': '42%',
    margin: '0 auto .3em', '--flow-bilateral': '1' }
  return { position: 'static', float: side, 'max-width': '42%',
    margin: side === 'left' ? '0 .8em .3em 0' : '0 0 .3em .8em' }
}

/** Also embedded in the saved HTML. The paragraph stays the only text owner.
 * Without the space or the script the original image occupies its own line. */
export function layoutHtmlParagraphImage(image: HTMLElement, dom: ReturnType<typeof createFlowBilateralDom>, lane: number) {
  const parent = image.parentElement
  const figure = image.localName === 'figure' && parent?.matches('div.reading-anchor')
  if (!parent || (!figure && parent.localName !== 'p') || image.style.getPropertyValue('--flow-bilateral').trim() !== '1') return
  const key = Symbol.for('flow-bilateral-layout')
  const paragraph = parent as HTMLElement & { [key]?: HtmlParagraphLayout }
  paragraph[key]?.destroy()
  const initial = { position: paragraph.style.position, minHeight: paragraph.style.minHeight }
  const win = paragraph.ownerDocument.defaultView!
  const relative = win.getComputedStyle(paragraph).position === 'static'
  let wide = false
  let fallback = ''
  const layoutKey = () => [paragraph.clientWidth, image.offsetWidth, image.offsetHeight,
    win.getComputedStyle(paragraph).font, paragraph.textContent].join('|')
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
    const split = () => {
      dom.applyFlowBilateralDomGaps(paragraph, gaps)
      paragraph.normalize()
    }
    const preserve = Reflect.get(win, Symbol.for('flow-bilateral-split'))
    if (preserve) preserve(paragraph, split)
    else split()
  }
  const observe = () => dom.observeFlowBilateralLayout(paragraph, {
    beforeMeasure() {
      if (image.parentElement !== paragraph) { paragraph[key]?.destroy(); return }
      // Keep the in-flow fallback on the observer tick caused by our own
      // style changes. Retry only when the available space or content changes.
      if (fallback && fallback === layoutKey()) return
      fallback = ''
      // Article cards can be narrower than the whole reading area. Leave at
      // least eight full-width glyphs and the solver's gutter in each lane.
      const minimum = figure ? Math.min(lane, 8 * parseFloat(win.getComputedStyle(paragraph).fontSize) + 20) : lane
      position(image.offsetWidth > 0 && paragraph.clientWidth - image.offsetWidth >= minimum * 2)
    },
    // A caption is part of the exclusion, never a paragraph that avoids itself.
    textRoots: () => !wide ? [] : figure
      ? [...paragraph.querySelectorAll<HTMLElement>(':scope > :is(p,h1,h2,h3,h4,h5,h6,blockquote)')]
      : [paragraph],
    apply,
    error() { position(false); apply([]); fallback = layoutKey() },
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
  return paragraph[key]
}

function createHtmlImageLayout(mount: typeof layoutHtmlParagraphImage, dom: ReturnType<typeof createFlowBilateralDom>, lane: number) {
  const gap = (n: Node | null) => n?.nodeType === 1 && (n as Element).hasAttribute('data-flow-bilateral-gap')
  const key = Symbol.for('flow-bilateral-layout')
  const of = (element: Element | null) => (element as (Element & { [key]?: HtmlParagraphLayout }) | null)?.[key]
  /** The empty display spacers can split one source text run. An inline mark or
   * another image is still a real source boundary. */
  function textRun(node: Text) {
    if (!gap(node.previousSibling) && !gap(node.nextSibling)) return
    const root = node.parentElement?.closest('p')
    const layout = of(root ?? null) ?? of(node.parentElement?.closest('.reading-anchor') ?? null)
    if (!layout) return
    let first: Node = node, last: Node = node
    while (gap(first.previousSibling) || first.previousSibling?.nodeType === 3) first = first.previousSibling!
    while (gap(last.nextSibling) || last.nextSibling?.nodeType === 3) last = last.nextSibling!
    const fragments: Text[] = []
    let offset = 0, text = ''
    for (let item: Node | null = first; item; item = item.nextSibling) {
      if (item === node) offset = text.length
      if (item.nodeType === 3) { fragments.push(item as Text); text += (item as Text).data }
      if (item === last) break
    }
    const range = node.ownerDocument.createRange()
    range.setStart(fragments[0]!, 0)
    range.setEnd(fragments.at(-1)!, fragments.at(-1)!.length)
    return { fragments, offset, text, range, layout }
  }
  return { gap, of, textRun, mount(image: HTMLElement) {
    const layout = mount(image, dom, lane)
    // Both author surfaces resolve the same live fragments back to a source run.
    if (layout) return Object.assign(layout, { textRun, gap })
  } }
}

export const htmlImageLayout = createHtmlImageLayout(layoutHtmlParagraphImage, createFlowBilateralDom(), FLOW_TEXT_LANE_WITH_GAP_PX)
export const paragraphTextRun = htmlImageLayout.textRun
