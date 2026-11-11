/** Facts from actual mounted DOM. Only explicitly required text consumes these
 * facts; decoration, scrollable content and unrelated warnings are not blockers. */
export interface RenderedContentObservation {
  source: 'rendered-dom'
  complete: boolean
  texts: Array<{ text: string; clipped: boolean; uncertain?: true;
    /** Contiguous inline runs preserve clipping for the particular required text,
     * rather than condemning visible words because another word is clipped. */
    segments?: Array<{ text: string; clipped: boolean; uncertain?: true }> }>
}

/** Self-contained so the existing isolated Electron host can run it in each
 * original frame, including sandboxed Runtime frames. It never writes content. */
export function observeRenderedContent(clip?: { x: number; y: number; width: number; height: number }): RenderedContentObservation {
  const texts: RenderedContentObservation['texts'] = []
  let complete = true
  const ancestor = (element: Element): Element | null => element.parentElement ?? (element.getRootNode() as ShadowRoot).host ?? null
  const styles = new Map<Element, CSSStyleDeclaration>()
  const styleOf = (element: Element) => {
    let style = styles.get(element)
    if (!style) { style = getComputedStyle(element); styles.set(element, style) }
    return style
  }
  const displayed = (element: Element) => {
    if (['hidden', 'collapse'].includes(styleOf(element).visibility)) return false
    for (let current: Element | null = element; current; current = ancestor(current)) {
      const style = styleOf(current)
      if (style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') return false
    }
    return true
  }
  const boundsFor = (element: Element) => {
    let left = clip?.x ?? 0, top = clip?.y ?? 0, right = clip ? clip.x + clip.width : innerWidth, bottom = clip ? clip.y + clip.height : innerHeight
    let uncertain = false, scrollable = false
    for (let parent: Element | null = element; parent; parent = ancestor(parent)) {
      const style = styleOf(parent), bounds = parent.getBoundingClientRect()
      if (style.clipPath !== 'none' || style.maskImage !== 'none') uncertain = true
      if (style.display === 'contents') continue
      if (['auto', 'scroll'].includes(style.overflowX) && parent.scrollWidth > parent.clientWidth + 1
        || ['auto', 'scroll'].includes(style.overflowY) && parent.scrollHeight > parent.clientHeight + 1) scrollable = true
      if (['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX)) { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right) }
      if (['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY)) { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom) }
    }
    return { left, top, right, bottom, uncertain, scrollable }
  }
  const inside = (rect: DOMRect, bounds: ReturnType<typeof boundsFor>) => rect.left >= bounds.left - 1 && rect.top >= bounds.top - 1
    && rect.right <= bounds.right + 1 && rect.bottom <= bounds.bottom + 1
  const presentedText = (text: string, element: Element): { text: string; uncertain: boolean } => {
    const transform = styleOf(element).textTransform
    if (transform === 'none') return { text, uncertain: false }
    let language = ''
    for (let current: Element | null = element; current && !language; current = ancestor(current)) language = current.getAttribute('lang') ?? ''
    const nonAscii = text.replace(/[\u0000-\u007f]/gu, '')
    // Simple Latin case changes and uncased scripts are deterministic. Context-
    // sensitive language transforms, capitalization and glyph substitutions are
    // not proved by a DOM string and must not become an absence verdict.
    if (!['uppercase', 'lowercase'].includes(transform) || /^(?:tr|az|lt)(?:-|$)/iu.test(language)
      || nonAscii.toUpperCase() !== nonAscii.toLowerCase()) return { text, uncertain: true }
    return { text: transform === 'uppercase' ? text.toUpperCase() : text.toLowerCase(), uncertain: false }
  }
  const owner = (element: Element): Element => {
    // Rich headings and paragraphs may use inline-block/flex runs or wrappers.
    // Their semantic text remains one phrase, independently of those boxes.
    for (let current: Element | null = element; current; current = ancestor(current))
      if (/^(P|H[1-6]|LI|TD|TH|BUTTON|LABEL|LEGEND|FIGCAPTION|SUMMARY|TEXT)$/u.test(current.tagName.toUpperCase())) return current
    let current = element
    while (true) {
      const parent = ancestor(current), display = styleOf(current).display
      if (!parent || !['inline', 'inline-block', 'inline-flex', 'inline-grid', 'contents'].includes(display)) return current
      current = parent
    }
  }
  let measure: OffscreenCanvasRenderingContext2D | null | undefined
  const controlText = (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => {
    const style = styleOf(element), bounds = boundsFor(element), rect = element.getBoundingClientRect()
    if (!displayed(element) || rect.width <= 0 || rect.height <= 0 || rect.right <= bounds.left || rect.left >= bounds.right
      || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return
    if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) return
    // Never expose password contents, or claim the text of native date/color/
    // other browser widgets from a value that is not their actual display.
    if (element instanceof HTMLInputElement && !['text', 'search', 'email', 'url', 'tel', 'number'].includes(element.type)) {
      complete = false; return
    }
    const value = element instanceof HTMLSelectElement ? element.selectedOptions[0]?.label ?? '' : element.value
    if (!value) {
      if (!(element instanceof HTMLSelectElement) && element.placeholder) complete = false
      return
    }
    const presented = presentedText(value, element)
    let uncertain = bounds.uncertain || presented.uncertain || !inside(rect, bounds)
      || Math.abs(element.scrollLeft) > 1 || Math.abs(element.scrollTop) > 1
      || element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1
      || element instanceof HTMLSelectElement && (element.multiple || element.size > 1)
      || element instanceof HTMLInputElement && element.type === 'number' && !/^[+-]?\d+$/u.test(value)
      || style.writingMode !== 'horizontal-tb' || style.textIndent !== '0px'
      || style.fontVariantCaps !== 'normal' || style.fontFeatureSettings !== 'normal' || style.fontVariationSettings !== 'normal'
    // Read-only font metrics plus the mounted control's content/scroll geometry
    // prove a short ordinary value fits. No DOM mirror, resize, scroll or focus.
    if (measure === undefined) measure = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d')
    if (!measure || document.fonts.status !== 'loaded') uncertain = true
    else {
      measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      const fontSize = parseFloat(style.fontSize), spacing = parseFloat(style.letterSpacing) || 0, words = parseFloat(style.wordSpacing) || 0
      const lines = presented.text.split(/\r?\n/u), width = Math.max(...lines.map(line => measure!.measureText(line).width
        + Math.max(0, [...line].length - 1) * spacing + (line.match(/\s/gu)?.length ?? 0) * words))
      const reserve = element instanceof HTMLSelectElement ? fontSize * 2
        : element instanceof HTMLInputElement && ['number', 'search'].includes(element.type) ? fontSize * 1.5
          : element instanceof HTMLTextAreaElement && style.resize !== 'none' ? fontSize : 0
      const availableWidth = element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0) - reserve
      const availableHeight = element.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0)
      const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.2
      if (!Number.isFinite(width) || width > availableWidth || lines.length * lineHeight > availableHeight) uncertain = true
    }
    if (uncertain) complete = false
    // Unknown internal clipping is not proof that the particular required word
    // is clipped; it must stay unverified rather than trigger mechanical repair.
    texts.push({ text: presented.text, clipped: false, ...(uncertain ? { uncertain: true as const } : {}) })
  }
  const roots: Array<HTMLElement | ShadowRoot> = [document.body]
  // Reuse the existing DOM traversal. Raster/canvas/generated text cannot be
  // exhaustively indexed here. Child documents stay with the existing frame
  // owner, which collects their observations and geometry separately.
  for (let index = 0; index < roots.length; index++) {
    const root = roots[index]!
    for (const element of [...(root instanceof HTMLElement ? [root] : []), ...root.querySelectorAll('*')]) {
      if (element.shadowRoot) roots.push(element.shadowRoot)
      if (!displayed(element)) continue
      const rect = element.getBoundingClientRect(), bounds = boundsFor(element), style = styleOf(element)
      if (rect.width <= 0 || rect.height <= 0 || rect.right <= bounds.left || rect.left >= bounds.right
        || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue
      if (['IMG', 'CANVAS', 'VIDEO', 'OBJECT', 'EMBED', 'IMAGE'].includes(element.tagName.toUpperCase())
        || /(?:url|image-set)\(/iu.test(style.backgroundImage)) complete = false
      for (const pseudo of ['::before', '::after']) {
        const generated = getComputedStyle(element, pseudo)
        if (!['none', 'normal', '""', "''"].includes(generated.content) && generated.display !== 'none'
          && generated.visibility !== 'hidden' && Number(generated.opacity) !== 0) complete = false
      }
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) controlText(element)
    }
  }
  for (const root of roots) {
  let previousOwner: Element | undefined, group: RenderedContentObservation['texts'][number] | undefined
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node: Node | null
  while ((node = walker.nextNode())) {
    const element = node.parentElement, text = node.textContent ?? ''
    if (!element || !text.trim() || element.closest('script,style,noscript,template,input,textarea,select,option,optgroup') || !displayed(element)) continue
    const range = document.createRange(); range.selectNodeContents(node)
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
    if (!rects.length) continue
    const bounds = boundsFor(element), presented = presentedText(text, element)
    const clippedRect = (rect: DOMRect) => !inside(rect, bounds)
    const clipped = rects.some(clippedRect)
    const uncertain = bounds.uncertain || presented.uncertain || clipped && bounds.scrollable
    if (uncertain) complete = false
    const currentOwner = owner(element)
    if (!group || currentOwner !== previousOwner) {
      group = { text: '', clipped: false, segments: [] }; texts.push(group); previousOwner = currentOwner
    }
    const add = (value: string, isClipped: boolean) => {
      value = presentedText(value, element).text
      isClipped &&= !uncertain
      const previous = group!.segments!.at(-1)
      if (previous && previous.clipped === isClipped && !!previous.uncertain === uncertain) previous.text += value
      else group!.segments!.push({ text: value, clipped: isClipped, ...(uncertain ? { uncertain: true as const } : {}) })
      group!.text += value; group!.clipped ||= isClipped
      if (uncertain) group!.uncertain = true
    }
    if (!clipped) add(text, false)
    else {
      // Only partially clipped nodes need finer geometry. Normal visible text
      // stays one range; clipped unrelated suffixes cannot block its prefix.
      let offset = 0
      for (const character of text) {
        range.setStart(node, offset); offset += character.length; range.setEnd(node, offset)
        const parts = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
        add(character, !!parts.length && parts.some(clippedRect))
      }
    }
  }
  }
  for (const item of texts) if (!item.clipped && !item.uncertain) delete item.segments
  return { source: 'rendered-dom', complete, texts }
}
