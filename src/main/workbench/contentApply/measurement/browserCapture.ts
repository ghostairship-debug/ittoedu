import type { HtmlDesignCapture, HtmlAssemblyDiagnostic, MeasuredHtmlChild, MeasuredHtmlElement } from '../../../../core/contentApply/assembly/htmlAssembly'
import { measuredHtmlKind } from '../../../../core/contentApply/assembly/htmlAssembly'
import { cssUsesViewport } from '../../../../components/web/measuredFragmentBox'
import type { measuredSlideTextDiagnostics } from './measuredSlideTextDiagnostics'

/** Host-owned browser function; author scripts are disabled by the measurement document's CSP. */
export async function captureHtmlDesignViewport(resourceWaitMs: number, viewportCss = cssUsesViewport, classify = measuredHtmlKind,
  slideText?: typeof measuredSlideTextDiagnostics, slideChoices?: () => HtmlAssemblyDiagnostic[]): Promise<HtmlDesignCapture> {
  const diagnostics: HtmlAssemblyDiagnostic[] = []
  const styleOf = (style: CSSStyleDeclaration): Record<string, string> => Object.fromEntries(Array.from(style, name => [name, style.getPropertyValue(name)]))
  const inheritedNames=new Set(['color','cursor','direction','visibility','text-align','text-indent','text-transform','white-space','word-break','overflow-wrap','letter-spacing','word-spacing','line-height','list-style-type','list-style-position','quotes','tab-size','writing-mode','text-orientation','text-decoration-color'])
  const inheritedOf=(style:CSSStyleDeclaration)=>Object.fromEntries(Array.from(style).filter(name=>inheritedNames.has(name)||name.startsWith('font-')||name.startsWith('--')).map(name=>[name,style.getPropertyValue(name)]))
  const referenceOf = (image: HTMLImageElement) => image.getAttribute('src') ?? image.currentSrc
  let timedOut = false
  let timeout!: ReturnType<typeof setTimeout>
  const deadline = new Promise<void>(resolve => { timeout = setTimeout(() => { timedOut = true; resolve() }, resourceWaitMs) })
  const waits: Promise<unknown>[] = []
  if (document.fonts) waits.push(document.fonts.ready.then(() => {
    document.fonts.forEach(font => {
      if (font.status === 'error') diagnostics.push({ level: 'info', code: 'html-font-load', message: `字体 ${font.family} 未加载，测量采用浏览器实际替代字体。是否影响阅读或明确字体要求以实际画面为准。`, reference: font.family })
    })
  }))
  for (const image of Array.from(document.images)) {
    image.loading = 'eager'
    waits.push(image.decode().catch(() => { diagnostics.push({ level: 'warning', code: 'html-image-decode', message: '局部图片未能解码；其余内容继续测量。', reference: referenceOf(image) }) }))
  }
  // CSS images affect paint and, in a few cases, intrinsic sizing. Decode them before the single read.
  const cssImages = new Set<string>()
  for (const element of Array.from(document.querySelectorAll('*'))) {
    const style = getComputedStyle(element)
    for (const name of ['background-image', 'mask-image', 'border-image-source', 'list-style-image']) {
      for (const match of style.getPropertyValue(name).matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/g)) {
        const reference = (match[1] ?? match[2] ?? match[3] ?? '').trim()
        if (reference && !cssImages.has(reference)) {
          cssImages.add(reference)
          const image = new Image(); image.src = reference
          waits.push(image.decode().catch(() => { diagnostics.push({ level: 'warning', code: 'html-css-image-decode', message: '局部 CSS 图片未能解码；保留样式及资源引用。', reference }) }))
        }
      }
    }
  }
  await Promise.race([Promise.all(waits), deadline])
  clearTimeout(timeout)
  if (timedOut) diagnostics.push({ level: 'warning', code: 'html-resource-wait', message: '部分字体或图片仍未返回；按当前可用内容测量并保留引用。' })
  // This disposable copy reserves standard finite disclosure content before free
  // placement. Only the copy is opened; the returned author attributes stay unchanged.
  const disclosures = [...document.querySelectorAll('details')].map(element => ({ element, open: element.open }))
  for (const { element } of disclosures) element.open = true
  const body = document.body
  const painted = (style: CSSStyleDeclaration) => style.backgroundImage !== 'none'
    || !['transparent', 'rgba(0, 0, 0, 0)'].includes(style.backgroundColor)
    || style.boxShadow !== 'none' || parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== 'none'
    || ['top', 'right', 'bottom', 'left'].some(side => parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0 && style.getPropertyValue(`border-${side}-style`) !== 'none')
  const untransformed = (node: Element) => {
    const style = getComputedStyle(node)
    return ['transform', 'translate', 'rotate', 'scale'].every(name => !style.getPropertyValue(name) || style.getPropertyValue(name) === 'none')
      && (!style.zoom || style.zoom === '1')
  }
  // Fit a single, explicitly flexible slide before measuring answers and freezing
  // independent frames. Keep the browser's line breaking and native box sizes.
  const fitPage = (page: HTMLElement) => {
    const blocks = [...page.children].filter((node): node is HTMLElement => node instanceof HTMLElement && node.offsetHeight > 0)
    const bottom = () => Math.max(page.getBoundingClientRect().bottom, ...blocks.map(node => node.getBoundingClientRect().bottom))
    if (bottom() <= innerHeight) return
    const style = getComputedStyle(page)
    if (!(style.display === 'block' || style.display === 'flex' && style.flexDirection === 'column')
      || [body, page, ...page.querySelectorAll('*')].some(node => getComputedStyle(node).position !== 'static' || !untransformed(node))) return
    const limit = innerHeight - parseFloat(getComputedStyle(body).paddingBottom)
    const fits = () => bottom() <= limit
    const originals = new Map<HTMLElement, string | null>()
    const set = (node: HTMLElement, name: string, px: number) => {
      if (!originals.has(node)) originals.set(node, node.getAttribute('style'))
      node.style.setProperty(name, px + 'px', 'important')
    }
    const restore = (node: HTMLElement) => {
      const original = originals.get(node)
      if (original === null) node.removeAttribute('style')
      else if (original !== undefined) node.setAttribute('style', original)
    }
    // Use measured fits, not a ratio of total heights. One reflow can recover
    // a whole line. Retain the largest passing setting within five probes.
    const maximize = (apply: (fraction: number) => void, passes: () => boolean) => {
      apply(0)
      if (!passes()) return false
      let low = 0, high = 1
      for (let i = 0; i < 5; i++) {
        const mid = (low + high) / 2
        apply(mid)
        if (passes()) low = mid
        else high = mid
      }
      apply(low)
      return true
    }
    const spaces: ((fraction: number) => void)[] = [], text: ((fraction: number) => void)[] = []
    const label = (node: Element): node is HTMLElement => node instanceof HTMLElement
      && !node.childElementCount && !!node.textContent?.trim()
      && !node.matches('button,textarea,a,label,[tabindex],[contenteditable],[data-guoling-nav],guoling-native,guoling-chart')
    for (const block of blocks) {
      const css = getComputedStyle(block)
      const blank = block.matches('p:empty,div:empty') && !painted(css) && !block.matches('[tabindex],[role],[contenteditable]')
        && ['::before', '::after'].every(pseudo => getComputedStyle(block, pseudo).content === 'none')
      if (blank && parseFloat(css.minHeight) > 0) set(block, 'min-height', 0)
      for (const name of ['margin-top', 'margin-bottom']) {
        const px = parseFloat(css.getPropertyValue(name))
        if (px > 0 && blank) set(block, name, 0)
        else if (px > 6) spaces.push(f => set(block, name, 6 + (px - 6) * f))
      }
      if (label(block)) {
        const size = parseFloat(css.fontSize), floor = Math.max(20, size * .6)
        if (size > floor) text.push(f => set(block, 'font-size', floor + (size - floor) * f))
      }
      if (css.display !== 'flex' || css.flexWrap !== 'wrap' || css.flexDirection !== 'row') continue
      const cells = [...block.children], first = cells[0], last = cells.at(-1)
      if (!first || !last || cells.length < 2) continue
      const oneLine = () => first.getBoundingClientRect().top === last.getBoundingClientRect().top && block.scrollWidth <= block.clientWidth
      const size = parseFloat(getComputedStyle(first).fontSize), width = first.getBoundingClientRect().width
      if (size <= 20 || oneLine() || !cells.every((cell): cell is HTMLElement => label(cell) && cell.getBoundingClientRect().width === width
        && parseFloat(getComputedStyle(cell).fontSize) === size)) continue
      const align = (f: number) => cells.forEach(cell => set(cell, 'font-size', 20 + (size - 20) * f))
      if (!maximize(align, oneLine)) cells.forEach(restore)
    }
    const gap = parseFloat(style.rowGap)
    if (gap > 6) spaces.push(f => set(page, 'row-gap', 6 + (gap - 6) * f))
    if (fits() || spaces.length && maximize(f => spaces.forEach(change => change(f)), fits)
      || text.length && maximize(f => text.forEach(change => change(f)), fits)) return
    // An unsolved page keeps the author layout and its normal diagnostics.
    originals.forEach((_, node) => restore(node))
  }
  if (slideText) {
    const page = body.querySelector<HTMLElement>(':scope > [data-guoling-fit="page"]')
    if (page && [...body.children].every(node => node === page || getComputedStyle(node).display === 'none')) fitPage(page)
  }
  if (slideChoices) diagnostics.push(...slideChoices())
  const all = Array.from(body.querySelectorAll('*'))
  const nodes = [body, ...all]
  // CSSOM serializes used width/height with fewer digits than the layout box.
  // ResizeObserver supplies the actual local border box, before transforms, so
  // tight text frames do not lose a layout subpixel and wrap on projection.
  const borderBoxes = new Map<Element, { width: number; height: number }>()
  const borderObserver = new ResizeObserver(entries => {
    for (const entry of entries) {
      if (entry.borderBoxSize.length !== 1) continue
      const box = entry.borderBoxSize[0]!
      if (!(box.inlineSize > 0 && box.blockSize > 0)) continue
      const vertical = getComputedStyle(entry.target).writingMode !== 'horizontal-tb'
      borderBoxes.set(entry.target, vertical ? { width: box.blockSize, height: box.inlineSize } : { width: box.inlineSize, height: box.blockSize })
    }
  })
  // Non-replaced inline and SVG geometry retain their existing fragment/affine
  // handling below; their observer sizes are not HTML border boxes.
  for (const element of nodes) if (element instanceof HTMLElement) borderObserver.observe(element, { box: 'border-box' })
  // Give font/image completion and observer delivery one layout/paint turn.
  // No foreground window or editor state is read.
  try { await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))) }
  finally { borderObserver.disconnect() }

  const elements: MeasuredHtmlElement[] = []
  const indices = new Map<Element, number>(nodes.map((element, index) => [element, index]))
  const styles = new Map<Element, CSSStyleDeclaration>(nodes.map(element => [element, getComputedStyle(element)]))
  let contentBounds: HtmlDesignCapture['contentBounds'], viewportDependent = false
  const includeBox = (rect: DOMRect): void => {
    if (!(rect.width > 0 && rect.height > 0)) return
    if (!contentBounds) { contentBounds = { x: rect.left, y: rect.top, width: rect.width, height: rect.height }; return }
    const right = Math.max(contentBounds.x + contentBounds.width, rect.right)
    const bottom = Math.max(contentBounds.y + contentBounds.height, rect.bottom)
    const x = Math.min(contentBounds.x, rect.left), y = Math.min(contentBounds.y, rect.top)
    contentBounds = { x, y, width: right - x, height: bottom - y }
  }
  const inspectSpecifiedStyle = (style: CSSStyleDeclaration): void => {
    viewportDependent ||= viewportCss(style)
  }
  for (const child of Array.from(body.childNodes)) if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
    const range = document.createRange(); range.selectNodeContents(child); includeBox(range.getBoundingClientRect())
  }
  const linears = new Map<Element, DOMMatrix | null>()
  const angularDegrees = (value: string): number | undefined => {
    const match = /^([+-]?(?:\d*\.)?\d+)(deg|rad|turn|grad)$/.exec(value)
    if (!match) return undefined
    const number = Number(match[1])
    const units: Record<string, number> = { deg: 1, rad: 180 / Math.PI, turn: 360, grad: 0.9 }
    return number * units[match[2]!]!
  }
  const linearOf = (element: Element): DOMMatrix | null => {
    if (linears.has(element)) return linears.get(element)!
    const style = styles.get(element) ?? getComputedStyle(element)
    const parent = element.parentElement ? linearOf(element.parentElement) : new DOMMatrix()
    let result: DOMMatrix | null = parent
    if (result && style.perspective !== 'none') result = null
    if (result) {
      const own = new DOMMatrix(style.transform === 'none' ? undefined : style.transform)
      if (!own.is2D) result = null
      else {
        const rotate = style.rotate ?? 'none'
        if (rotate !== 'none') {
          const parts = rotate.split(/\s+/)
          const angle = angularDegrees(parts.at(-1)!)
          const aroundZ = parts.length === 1 || parts.length === 2 && parts[0] === 'z'
            || parts.length === 4 && Number(parts[0]) === 0 && Number(parts[1]) === 0 && Number(parts[2]) === 1
          if (angle === undefined || !aroundZ) result = null
          else result = result.rotate(angle)
        }
        const scale = style.scale ?? 'none'
        if (result && scale !== 'none') {
          const factors = scale.split(/\s+/).map(value => value.endsWith('%') ? parseFloat(value) / 100 : Number(value))
          if (factors.length > 2 && factors[2] !== 1) result = null
          else result = result.scale(factors[0], factors[1] ?? factors[0])
        }
        if (result) result = result.multiply(own)
        const zoom = (style.zoom ?? '').endsWith('%') ? parseFloat(style.zoom) / 100 : parseFloat(style.zoom ?? '1')
        if (result && Number.isFinite(zoom) && zoom !== 1) result = result.scale(zoom)
      }
    }
    linears.set(element, result)
    return result
  }
  const borderSize = (element: Element, style: CSSStyleDeclaration, axis: 'width' | 'height'): number => {
    const measured = borderBoxes.get(element)
    if (measured) return measured[axis]
    const value = parseFloat(style.getPropertyValue(axis))
    if (Number.isFinite(value)) {
      if (style.boxSizing === 'border-box') return value
      const sides = axis === 'width' ? ['left', 'right'] : ['top', 'bottom']
      return value + sides.reduce((sum, side) => sum + (parseFloat(style.getPropertyValue(`padding-${side}`)) || 0) + (parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0), 0)
    }
    return element instanceof HTMLElement ? axis === 'width' ? element.offsetWidth : element.offsetHeight : 0
  }
  const pathOf = (element: Element): number[] => {
    if (element === body) return []
    const parent = element.parentElement!
    return [...pathOf(parent), Array.from(parent.childNodes).indexOf(element)]
  }
  const layoutBoxes = new Map<Element, DOMRect>()
  // All style/geometry reads finish before the result is converted into parent-local frames.
  for (const element of nodes) {
    const style = styles.get(element)!
    const rect = element.getBoundingClientRect()
    layoutBoxes.set(element, rect)
    if (element !== body && style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility)) {
      includeBox(rect)
      if (style.position === 'fixed') viewportDependent = true
    }
    if ('style' in element) inspectSpecifiedStyle((element as HTMLElement).style)
    const linear = linearOf(element)
    let width = borderSize(element, style, 'width'), height = borderSize(element, style, 'height')
    // Inline auto sizes use integer offsetWidth/Height. A single browser
    // fragment supplies its fractional size, including inherited axis scale.
    // Multiple line fragments still have no single affine rectangle.
    const inlineRects = style.display === 'inline' ? element.getClientRects() : undefined
    if (inlineRects?.length === 1 && linear && linear.b === 0 && linear.c === 0) {
      if (!Number.isFinite(parseFloat(style.width)) && linear.a !== 0) width = rect.width / Math.abs(linear.a)
      if (!Number.isFinite(parseFloat(style.height)) && linear.d !== 0) height = rect.height / Math.abs(linear.d)
    }
    let frame: MeasuredHtmlElement['frame']
    let geometryIssue: string | undefined
    if (!linear) geometryIssue = 'non-affine-3d-transform'
    else if (width > 0 && height > 0 && style.display !== 'none') {
      const { a, b, c, d } = linear
      // AABB supplies translation only. Local size and the complete accumulated linear transform
      // recover the upper-left even with reflection, skew, non-central origins and nested rotation.
      const e = rect.left - Math.min(0, a * width, c * height, a * width + c * height)
      const f = rect.top - Math.min(0, b * width, d * height, b * width + d * height)
      const corners = { width: Math.abs(a * width) + Math.abs(c * height), height: Math.abs(b * width) + Math.abs(d * height) }
      // Fragmented inline boxes or perspective must not be mislabeled as one free affine rectangle.
      if (inlineRects && inlineRects.length > 1 || Math.abs(corners.width - rect.width) > 0.1 || Math.abs(corners.height - rect.height) > 0.1) geometryIssue = 'non-rectangular-layout-box'
      else frame = { width, height, transform: [a, b, c, d, e, f] }
    }
    const pseudoElements: MeasuredHtmlElement['pseudoElements'] = {}
    let collapsedImage: MeasuredHtmlElement['collapsedImage']
    if (slideText && element instanceof HTMLImageElement && !frame && !geometryIssue
      && element.naturalWidth > 0 && element.naturalHeight > 0 && (width > 0 || height > 0)
      && !element.closest('[hidden],[aria-hidden="true"],[data-guoling-reveal]')
      && element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
      const axis = width === 0 ? 'width' : height === 0 ? 'height' : undefined
      const typed = (element as Element & { computedStyleMap?(): { get(name: string): unknown } }).computedStyleMap?.()
      const dimension = axis && String(typed?.get(axis))
      if (dimension?.endsWith('%') && parseFloat(dimension) > 0)
        collapsedImage = { width, height, naturalWidth: element.naturalWidth, naturalHeight: element.naturalHeight }
    }
    for (const pseudo of ['::before', '::after']) {
      const computed = getComputedStyle(element, pseudo)
      if (!['none', 'normal', ''].includes(computed.content)) pseudoElements[pseudo] = styleOf(computed)
    }
    elements.push({ sourcePath: pathOf(element), tagName: element.localName, namespace: element.namespaceURI ?? undefined,
      attributes: Object.fromEntries(Array.from(element.attributes, attribute => [attribute.name, attribute.value])), sourceHtml: element.outerHTML,
      sourceStyle:'style' in element ? Object.fromEntries(Array.from((element as HTMLElement).style,name=>[name,(element as HTMLElement).style.getPropertyValue(name)+((element as HTMLElement).style.getPropertyPriority(name)?' !important':'')])) : {}, inheritedStyle:inheritedOf(style),
      style: styleOf(style), parentDisplay: element.parentElement ? (styles.get(element.parentElement) ?? getComputedStyle(element.parentElement)).display : undefined,
      pseudoElements, frame, geometryIssue, ...(collapsedImage ? { collapsedImage } : {}),
      children: Array.from(element.childNodes).flatMap<MeasuredHtmlChild>(child => {
        if (child instanceof Element) return [{ kind: 'element' as const, index: indices.get(child)! }]
        if (child.nodeType === Node.TEXT_NODE) return [{ kind: 'text' as const, text: child.textContent ?? '' }]
        if (child.nodeType === Node.COMMENT_NODE) return [{ kind: 'comment' as const, text: child.textContent ?? '' }]
        return []
      }) })
  }
  const pageStyle = styleOf(getComputedStyle(document.documentElement))
  const bodyStyle = styles.get(body)!
  // CSS propagates the body's background to the document canvas if html has no own background.
  const htmlBackground = pageStyle['background-image'] !== 'none' || !['transparent', 'rgba(0, 0, 0, 0)'].includes(pageStyle['background-color'] ?? 'transparent')
  if (!htmlBackground) {
    for (const name of Array.from(bodyStyle).filter(name => name.startsWith('background-'))) pageStyle[name] = bodyStyle.getPropertyValue(name)
  }
  const sourceRules:string[]=[]
  const supportRules: string[] = []
  const selectors: string[] = []
  const authorRules: CSSStyleRule[] = []
  const mediaQueries = new Set<string>()
  let unreadableStylesheet = false
  const collectRules = (rules: CSSRuleList, sourceOwned = true): void => {
    for (const rule of Array.from(rules)) {
      if (rule.type === CSSRule.MEDIA_RULE) mediaQueries.add((rule as CSSMediaRule).conditionText)
      if (rule.type === CSSRule.IMPORT_RULE) {
        const imported = rule as CSSImportRule
        if (imported.media.mediaText) mediaQueries.add(imported.media.mediaText)
        if (imported.styleSheet) collectRules(imported.styleSheet.cssRules, sourceOwned)
        else unreadableStylesheet = true
      }
      if (rule.type === CSSRule.FONT_FACE_RULE || rule.type === CSSRule.KEYFRAMES_RULE || rule.cssText.startsWith('@property')) {
        if (sourceOwned) supportRules.push(rule.cssText)
      } else if ('cssRules' in rule) collectRules((rule as CSSGroupingRule).cssRules, sourceOwned)
      if (rule.type === CSSRule.STYLE_RULE) {
        const styled = rule as CSSStyleRule
        authorRules.push(styled)
        // Cursor feedback cannot couple content or geometry. Keep its CSS in
        // the cascade/source, while real author and theme state rules still
        // participate in the shared document ownership check below.
        if (Array.from(styled.style).some(property => property !== 'cursor')) selectors.push(styled.selectorText)
        try {
          if (body.matches(styled.selectorText) || body.querySelector(styled.selectorText)) inspectSpecifiedStyle(styled.style)
        } catch { /* A selector unsupported by querySelector does not invalidate its browser layout. */ }
      }
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet.ownerNode instanceof Element && sheet.ownerNode.hasAttribute('data-guoling-measurement-fonts')) continue
    if (sheet.media.mediaText) mediaQueries.add(sheet.media.mediaText)
    const sourceOwned = !(sheet.ownerNode instanceof Element && sheet.ownerNode.hasAttribute('data-guoling-measurement-course-theme'))
    try {
      if (sourceOwned) sourceRules.push(...Array.from(sheet.cssRules,rule=>rule.cssText))
      collectRules(sheet.cssRules, sourceOwned)
    }
    catch { unreadableStylesheet = true; diagnostics.push({ level: 'info', code: 'html-stylesheet-read', message: '样式表可用于当前排版，浏览器未开放规则读取，组装保留该样式表上下文。', reference: sheet.href ?? undefined }) }
  }
  // The complete computed snapshot is needed for geometry and professional conversion,
  // but hundreds of UA defaults are not author declarations for a new outer carrier.
  // Resolve matched declarations while the same reserved layout is still active.
  const declarationNames = new Map<Element, Set<string> | undefined>()
  const namesFor = (node: Element): Set<string> | undefined => {
    if (declarationNames.has(node)) return declarationNames.get(node)
    const parent = node.parentElement && namesFor(node.parentElement)
    if (node.parentElement && !parent) { declarationNames.set(node, undefined); return undefined }
    // Resolve ancestor declarations against this element too: this retains inherited
    // effects such as pointer-events/text-shadow without a second inherited-property list.
    const names = new Set(parent ?? [])
    try {
      for (const rule of authorRules) if (node.matches(rule.selectorText)) for (const name of Array.from(rule.style)) names.add(name)
      if ('style' in node) for (const name of Array.from((node as HTMLElement).style)) names.add(name)
    } catch { declarationNames.set(node, undefined); return undefined }
    declarationNames.set(node, names)
    return names
  }
  if (!unreadableStylesheet) for (const [index, node] of nodes.entries()) {
    const computed = styles.get(node) ?? getComputedStyle(node)
    if (computed.animationName !== 'none' || computed.transitionDuration.split(',').some(value => parseFloat(value) > 0)) continue
    const names = namesFor(node)
    if (!names) continue
    let complete = true
    const paint = inheritedOf(computed)
    for (const name of names) {
      const value = computed.getPropertyValue(name)
      if (name === 'all' || !value) { complete = false; break }
      paint[name] = value
    }
    if (complete) elements[index]!.paintStyle = paint
  }
  for (const { element, open } of disclosures) element.open = open
  // Slide navigation can fall below the fold precisely because the page grew
  // taller than the slide. A retained document may still scroll to it. Report
  // the measured position, without treating that as proof of inaccessibility.
  if (slideText) {
    const outside = (box: DOMRect) => box.width > 0 && box.height > 0
      && (box.top < -1 || box.left < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1)
    for (const control of body.querySelectorAll<HTMLElement>('[data-guoling-nav]')) {
      if (!control.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
      const initial = control.getBoundingClientRect()
      const box = outside(initial) ? initial : layoutBoxes.get(control)!
      if (!outside(box)) continue
      let scrollParent = control.parentElement
      while (scrollParent && scrollParent !== body) {
        const style = styles.get(scrollParent)!
        if (/auto|scroll/.test(style.overflowY) && scrollParent.scrollHeight > scrollParent.clientHeight + 1
          || /auto|scroll/.test(style.overflowX) && scrollParent.scrollWidth > scrollParent.clientWidth + 1) break
        scrollParent = scrollParent.parentElement
      }
      if (scrollParent !== body) continue
      const label = (control.getAttribute('aria-label') || control.innerText || control.dataset.guolingNav || '').trim().replace(/\s+/g, ' ').slice(0, 64)
      diagnostics.push({ level: 'warning', code: 'html-navigation-outside-viewport', sourcePath: pathOf(control),
        message: `${box === initial ? '' : '折叠内容展开后，'}导航「${label}」超出 ${innerWidth}×${innerHeight} 首屏，实测 x=${Math.round(box.left)}–${Math.round(box.right)}、y=${Math.round(box.top)}–${Math.round(box.bottom)} px。请核对播放时是否可达。` })
    }
  }
  // Geometry/styles came from the reserved copy. HTML/state always comes from
  // the original disclosure state, including ancestors containing a details node.
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!
    elements[index]!.attributes = Object.fromEntries([...node.attributes].map(attribute => [attribute.name, attribute.value]))
    elements[index]!.sourceHtml = node.outerHTML
  }
  const scopes = new Map<Element, Set<string>>()
  const commonRoot = (related: Element[]): Element => {
    let root = related[0] ?? body
    while (root !== body && !related.every(value => root.contains(value))) root = root.parentElement ?? body
    return body.contains(root) ? root : body
  }
  const retain = (related: Element[], reason: string) => {
    if (!related.length) return
    const root = commonRoot(related)
    const reasons = scopes.get(root) ?? new Set<string>(); reasons.add(reason); scopes.set(root, reasons)
  }
  const createsContext = (node: Element): boolean => {
    const style = styles.get(node) ?? getComputedStyle(node)
    const parent = node.parentElement && (styles.get(node.parentElement) ?? getComputedStyle(node.parentElement))
    return style.zIndex !== 'auto' && (style.position !== 'static' || /^(?:inline-)?(?:flex|grid)$/.test(parent?.display ?? ''))
      || ['fixed', 'sticky'].includes(style.position)
      || ['transform', 'translate', 'rotate', 'scale', 'filter', 'backdrop-filter', 'perspective', 'clip-path', 'mask-image', '-webkit-mask-image']
        .some(name => Boolean(style.getPropertyValue(name) && style.getPropertyValue(name) !== 'none'))
      || Number(style.opacity || '1') < 1 || style.isolation === 'isolate' || Boolean(style.mixBlendMode && style.mixBlendMode !== 'normal')
      || /(?:^|\s)(?:layout|paint|strict|content)(?:\s|$)/.test(style.contain)
      || /(?:^|,\s*)(?:transform|opacity|filter|perspective)(?:\s*,|$)/.test(style.willChange)
  }
  // A browser-painted viewport owns its descendants' normal paint order even
  // without a CSS stacking context. Backdrop blending is a different relation:
  // an inline viewport can still blend with HTML outside it until CSS isolates it.
  const ownsDescendantPaint = (node: Element): boolean => node instanceof SVGSVGElement && !node.ownerSVGElement
  const paintRoot = (node: Element): boolean => ownsDescendantPaint(node) || createsContext(node)
  const paintContext = (node: Element, relation: 'paint-order' | 'backdrop' = 'paint-order'): Element => {
    let parent = node.parentElement ?? body
    while (parent !== body && !createsContext(parent) && (relation === 'backdrop' || !ownsDescendantPaint(parent))) parent = parent.parentElement ?? body
    return body.contains(parent) ? parent : body
  }
  // These are observed CSS ownership relationships, not admission rules. A
  // shared browser scope keeps counters and whole-group compositing live.
  const semanticGroups = new Set(['article', 'aside', 'figure', 'fieldset', 'footer', 'header', 'main', 'nav', 'section', 'ul', 'ol', 'li'])
  const visiblePaint = (node: Element): boolean => {
    const style = styles.get(node)!, box = layoutBoxes.get(node)!
    return style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility)
      && style.opacity !== '0' && box.width > 0 && box.height > 0
      && (painted(style) || Object.keys(elements[indices.get(node)!]!.pseudoElements).length > 0
        || ['img', 'svg', 'canvas', 'video', 'iframe', 'object', 'embed', 'input', 'button', 'select', 'textarea'].includes(node.localName)
        || [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && Boolean(child.textContent?.trim())))
  }
  const crossesPositionedPaint = (node: Element, context: Element, clippedDecoration = false): boolean => {
    const outside = nodes.filter(other => context.contains(other) && !node.contains(other) && !other.contains(node)
      && (visiblePaint(other) || clippedDecoration && other.matches('guoling-native,guoling-chart')))
    // A sole positioned page shell has no outside paint to interleave with it.
    // Its existing group/frame projection owns the local layout.
    if (!outside.length) return false
    const inside = [node, ...node.querySelectorAll('*')].filter(visiblePaint)
    const paintBox = (member: Element) => {
      const style = styles.get(member)!, box = layoutBoxes.get(member)!
      if (style.textShadow !== 'none' || parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== 'none') return
      if (clippedDecoration && (style.filter !== 'none' || style.animationName !== 'none'
        || Object.keys(elements[indices.get(member)!]!.pseudoElements).length)) return
      if (style.boxShadow === 'none') return box
      // A single hard shadow is just the translated border box. Blurs, spread
      // and multiple shadows still require the shared browser paint scope.
      const offset = clippedDecoration && /^rgba?\([^)]+\) (-?[\d.]+)px (-?[\d.]+)px 0px 0px$/.exec(style.boxShadow)
      if (!offset || !linearOf(member)?.isIdentity) return
      const dx = Number(offset[1]), dy = Number(offset[2])
      return { left: box.left + Math.min(0, dx), right: box.right + Math.max(0, dx),
        top: box.top + Math.min(0, dy), bottom: box.bottom + Math.max(0, dy) }
    }
    const boxes = outside.map(paintBox).filter(box => box !== undefined)
    if (boxes.length !== outside.length) return true
    return inside.some(member => {
      const a = paintBox(member)
      return !a || boxes.some(b => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)
    })
  }
  // An absolute navigation bar directly on the slide paints above ordinary
  // flow, including a card border it overlaps. Its own retained frame keeps
  // that same positioned phase. A second layer could interleave with it.
  const separateNavigation = (node: Element, context: Element) => {
    if (!slideText || styles.get(node)!.position !== 'absolute' || node.parentElement?.parentElement !== body
      || !node.querySelector('[data-guoling-nav]') || node.querySelector('guoling-native,guoling-chart')) return false
    return nodes.every(other => {
      if (!context.contains(other) || other.contains(node)) return true
      const style = styles.get(other)!
      return style.display === 'none' || style.position === 'static' && !createsContext(other)
        && !Object.keys(elements[indices.get(other)!]!.pseudoElements).length
    })
  }
  // The measured group already paints its own generated border. It can stay
  // behind the detached children if its unpainted interior encloses them all.
  // A native placeholder counts even when its JSON has no browser paint.
  const outsideBorder = (node: Element, pseudo: Record<string, string>): boolean => {
    const style = styles.get(node)!
    if (!node.querySelector('guoling-native,guoling-chart') || style.position === 'static' || !linearOf(node)?.isIdentity
      || pseudo.content !== '""' || pseudo.position !== 'absolute' || pseudo['pointer-events'] !== 'none'
      || pseudo['background-color'] !== 'rgba(0, 0, 0, 0)' || pseudo['outline-style'] !== 'none'
      || ['background-image', 'border-image-source', 'box-shadow', 'filter', 'backdrop-filter', 'transform',
        'translate', 'rotate', 'scale', 'animation-name'].some(name => pseudo[name] && pseudo[name] !== 'none')
      || ['top-left', 'top-right', 'bottom-left', 'bottom-right'].some(corner => pseudo['border-' + corner + '-radius'] !== '0px')) return false
    const rect = layoutBoxes.get(node)!
    const px = (name: string) => parseFloat(pseudo[name]!)
    const left = rect.left + parseFloat(style.borderLeftWidth) + px('left') + px('margin-left') + px('border-left-width')
    const top = rect.top + parseFloat(style.borderTopWidth) + px('top') + px('margin-top') + px('border-top-width')
    const inset = (side: string) => pseudo['box-sizing'] === 'border-box' ? -px('border-' + side + '-width') : px('padding-' + side)
    const right = left + px('width') + inset('left') + inset('right')
    const bottom = top + px('height') + inset('top') + inset('bottom')
    return [...node.querySelectorAll('*')].every(child => {
      const box = layoutBoxes.get(child)!
      return !box.width || !box.height || box.left >= left && box.top >= top && box.right <= right && box.bottom <= bottom
    })
  }
  for (const node of nodes) {
    const style = styles.get(node)!, measured = elements[indices.get(node)!]!
    if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) continue
    // Real local-adaptation slots/variants need one live Web subtree. A plain
    // CSS layout containing explicit native declarations instead transfers its
    // measured placement to the native objects; the marker alone cannot hide them.
    if (node.getAttribute('data-gl-layout') === 'stage') {
      const nativeLayout = node.querySelector('guoling-native,guoling-chart')
        && !node.hasAttribute('data-gl-variants') && !node.querySelector('[data-gl-slot],[data-gl-scroll],[data-gl-variants]')
        && !['--gl-gap-min', '--gl-gap-max', '--gl-padding-min', '--gl-font-min'].some(name => style.getPropertyValue(name).trim())
      if (!nativeLayout) retain([node], 'declared-stage-layout')
    }
    if (style.position === 'fixed') retain([body], 'viewport-layout')
    if (style.display === 'list-item' && (style.listStyleType !== 'none' || style.listStyleImage !== 'none')) {
      retain([node.closest('ol,ul') ?? node.parentElement ?? body], 'list-marker')
    }
    if (Object.values(measured.pseudoElements).some(pseudo => /\b(?:counter|counters|attr)\(/.test(pseudo.content ?? ''))) {
      retain([body], 'generated-content-context')
    } else if (node.children.length && Object.values(measured.pseudoElements).some(pseudo => !outsideBorder(node, pseudo))) retain([node], 'generated-paint')
    if (node.children.length && (Number(style.opacity || '1') < 1
      || ['filter', 'clip-path', 'mask-image', '-webkit-mask-image'].some(name => Boolean(style.getPropertyValue(name) && style.getPropertyValue(name) !== 'none')))) retain([node], 'group-compositing')
    if (style.backdropFilter && style.backdropFilter !== 'none' || style.mixBlendMode && style.mixBlendMode !== 'normal') retain([paintContext(node, 'backdrop')], 'shared-compositing')
    const blockChildren = [...node.children].some(child => !/^(?:inline(?:-block|-flex|-grid|-table)?|contents)$/.test(styles.get(child)?.display ?? ''))
    // Only descendants without an existing paint root can interleave with
    // outside HTML paint. Ordinary atomic Web may still have such descendants.
    if (!paintRoot(node) && node !== body && blockChildren && ['relative', 'absolute', 'sticky'].includes(style.position)) {
      const context = paintContext(node)
      if (crossesPositionedPaint(node, context)) {
        if (separateNavigation(node, context)) retain([node], 'positioned-navigation')
        else retain([context], 'positioned-paint-order')
      }
    }
    if (createsContext(node)) {
      // A detached group cannot give a descendant its original ancestor's
      // stacking phase. Keep the common context when a real intermediate
      // painted/semantic shell would otherwise become a separate frame.
      let parent = node.parentElement
      while (parent && parent !== body && !paintRoot(parent)) {
        const parentStyle = styles.get(parent)!
        if (semanticGroups.has(parent.localName) || painted(parentStyle) || parent.hasAttribute('aria-label') || parent.hasAttribute('title')) {
          const context = paintContext(parent)
          // A static, clipped decoration can keep its own CSS in its measured
          // box. A crossing paint still needs the original stacking context.
          const clippedDecoration = style.clipPath.startsWith('polygon(') && style.position === 'static'
            && style.zIndex === 'auto' && !node.childNodes.length && linearOf(node)?.isIdentity === true
            && classify(elements, indices.get(node)!).kind === 'decoration' && visiblePaint(node)
          if (!(ownsDescendantPaint(node) || clippedDecoration) || crossesPositionedPaint(node, context, clippedDecoration))
            retain([context], 'ancestor-paint-order')
          else if (clippedDecoration) retain([node], 'clipped-decoration')
          break
        }
        parent = parent.parentElement
      }
    }
  }
  // A paint boundary does not sever real DOM references. A filter/use/paint
  // server outside its viewport still needs the smallest common source owner;
  // self-contained definitions stay with their existing local SVG carrier.
  const documentUrl = new URL(document.URL)
  documentUrl.hash = ''
  const fragmentTarget = (reference: string): Element | null => {
    try {
      const url = new URL(reference, document.baseURI), fragment = url.hash
      url.hash = ''
      return fragment && url.href === documentUrl.href ? document.getElementById(decodeURIComponent(fragment.slice(1))) : null
    } catch { return null }
  }
  for (const node of nodes) {
    let viewport = node.closest('svg')
    while (viewport?.parentElement?.closest('svg')) viewport = viewport.parentElement.closest('svg')
    if (!viewport || !ownsDescendantPaint(viewport)) continue
    const references = [node.getAttribute('href'), node.getAttribute('xlink:href')].filter((value): value is string => Boolean(value))
    for (const property of styles.get(node)!) {
      for (const match of styles.get(node)!.getPropertyValue(property).matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/g)) references.push((match[1] ?? match[2] ?? match[3] ?? '').trim())
    }
    for (const reference of references) {
      const target = fragmentTarget(reference)
      if (target && !viewport.contains(target)) retain([viewport, target], 'fragment-reference')
    }
  }
  // Browser ownership, including form= controls and labels outside the form subtree.
  for (const form of Array.from(document.forms)) {
    const controls = Array.from(form.elements)
    if (controls.length) retain([form, ...controls], 'form')
  }
  for (const label of Array.from(body.querySelectorAll('label'))) if (label.control) retain([label, label.control], 'label-control')
  const radios = Array.from(body.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
  for (const radio of radios) if (radio.name) retain(radios.filter(value => value.name === radio.name && value.form === radio.form), 'radio-group')
  for (const details of Array.from(body.querySelectorAll('details'))) retain([details], 'disclosure')

  const state = /:(?:checked|indeterminate|disabled|enabled|required|optional|valid|invalid|user-valid|user-invalid|read-only|read-write|placeholder-shown|focus-within|focus-visible|focus|hover|active|open)\b|\[open\]/g
  const checkedAnchors = new Set<HTMLInputElement>()
  const potentialSelector = (selector: string) => selector.replace(state, '').replace(/::[\w-]+(?:\([^)]*\))?/g, '')
  const matches = (selector: string): Element[] => Array.from(document.querySelectorAll(selector))
  for (const rule of authorRules) {
    const selectorText = rule.selectorText
    if (!selectorText.match(state)) continue
    const properties = Array.from(rule.style)
    if (properties.every(name => name === 'cursor')) continue
    const localPaint = properties.every(name => /^(?:cursor|color|background(?:-.+)?|outline(?:-.+)?|border-(?:(?:top|right|bottom|left)-)?color|text-shadow|box-shadow)$/.test(name))
    // The browser resolves ordinary selectors. Nested functional state selectors
    // need their complete input context; no arbitrary CSS dependency parser is introduced.
    if (/:[\w-]+\([^)]*(?::(?:checked|indeterminate|disabled|enabled|required|optional|valid|invalid|user-valid|user-invalid|read-only|read-write|placeholder-shown|focus|hover|active|open)\b|\[open\])/.test(selectorText)) {
      retain([body], 'state-css-context'); continue
    }
    for (const selector of selectorText.split(',')) {
      const found = [...selector.matchAll(state)]
      if (!found.length) continue
      try {
        const targets = matches(potentialSelector(selector).trim() || '*')
        const anchors = found.flatMap(match => matches(potentialSelector(selector.slice(0, match.index)).trim() || '*'))
        if (selector.includes(':checked')) for (const anchor of anchors) if (anchor instanceof HTMLInputElement && ['radio', 'checkbox'].includes(anchor.type)) checkedAnchors.add(anchor)
        // A self-state paint rule such as .nav:focus-visible gives each button its
        // own outline. Matching the same rule doesn't link the buttons' DOMs.
        if (localPaint && found.length === 1 && found[0]!.index! + found[0]![0].length === selector.trimEnd().length) {
          for (const target of targets) retain([target], 'state-css')
        } else retain([...anchors, ...targets], 'state-css')
      } catch { retain([body], 'state-css-context') }
    }
  }
  // Computed declarations cannot recover inaccessible font faces, keyframes or
  // live selectors. The usable stylesheet stays with its authored Web source.
  if (unreadableStylesheet) retain([body], 'stylesheet-context')

  // A live state can resize normal-flow ancestors or move later siblings outside
  // the selector's subject. Keep that measured layout relationship in the same
  // source scope, rather than leaving fixed fragments over its newly shown controls.
  const checkedInputs = Array.from(body.querySelectorAll<HTMLInputElement>('input[type="radio"],input[type="checkbox"]'))
  const checkedState = checkedInputs.map(input => input.checked)
  const boxes = nodes.map(node => node.getBoundingClientRect())
  for (const anchor of checkedAnchors) {
    anchor.checked = !anchor.checked
    const changed = nodes.filter((node, index) => {
      if (node === body) return false
      const before = boxes[index]!, after = node.getBoundingClientRect()
      return ['x', 'y', 'width', 'height'].some(axis => Math.abs(before[axis as keyof DOMRect] as number - (after[axis as keyof DOMRect] as number)) > 0.1)
    })
    if (changed.length) retain([anchor, ...changed], 'state-layout')
    checkedInputs.forEach((input, index) => { input.checked = checkedState[index]! })
  }

  // Only nodes the assembler would detach need an independent affine box.
  // Fragmented formatting inside a text object already has its original owner.
  const inspectIndependent = (index: number): void => {
    const node = nodes[index]!, measured = elements[index]!, style = styles.get(node)!
    if (['base', 'head', 'link', 'meta', 'script', 'style', 'template', 'title'].includes(measured.tagName)
      || style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) return
    if (measured.geometryIssue) {
      let owner = node.parentElement ?? body
      while (owner !== body && (!elements[indices.get(owner)!]?.frame || elements[indices.get(owner)!]?.geometryIssue)) owner = owner.parentElement ?? body
      retain([owner], 'fragmented-layout')
      diagnostics.push({ level: 'info', code: 'html-geometry-source-scope', message: `局部 ${measured.tagName} 的 ${measured.geometryIssue} 由最近可测的 ${owner.localName} 保留原排版。`, sourcePath: measured.sourcePath })
      return
    }
    const kind = classify(elements, index, scopes.has(node)).kind
    if (kind === 'program') { retain([node], 'embedded-program-context'); return }
    if (kind === 'group' && measured.frame) for (const child of measured.children) if (child.kind === 'element') inspectIndependent(child.index)
  }
  for (const child of elements[0]!.children) if (child.kind === 'element') inspectIndependent(child.index)

  // Ancestor shells preserve inherited CSS and descendant selectors. Test their
  // actual selector matches before using them; outside sibling/nth-child context
  // promotes only as far as the smallest measurable matching ancestor.
  const selectorContextMatches = (root: Element): boolean => {
    const cloned = document.cloneNode(true) as Document
    const cloneAt = (path: readonly number[]) => path.reduce<Node | undefined>((node, index) => node?.childNodes[index], cloned.body)
    const path = pathOf(root), target = cloneAt(path) as Element
    let current = target
    while (current !== cloned.body) {
      const parent = current.parentElement!
      for (const child of Array.from(parent.childNodes)) if (child !== current) child.remove()
      current = parent
    }
    const originals = [root, ...root.querySelectorAll('*')], copies = [target, ...target.querySelectorAll('*')]
    for (const selector of selectors) {
      try {
        const potential = potentialSelector(selector)
        if (!potential.trim()) continue
        if (originals.some((value, index) => value.matches(potential) !== copies[index]!.matches(potential))) return false
      } catch { /* Unsupported selectors keep their native browser behavior. */ }
    }
    return true
  }
  const containsPositionedLayout = (root: Element): boolean => [...root.querySelectorAll<HTMLElement>('*')].every(node => {
    const style = styles.get(node)
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') return true
    return style?.position !== 'fixed' && (style?.position !== 'absolute' || !node.offsetParent || root.contains(node.offsetParent))
  })
  for (const [root, reasons] of [...scopes]) {
    let closed = root
    while (closed !== body) {
      const measured = elements[indices.get(closed)!]
      if (measured?.frame && !measured.geometryIssue && containsPositionedLayout(closed) && selectorContextMatches(closed)) break
      closed = closed.parentElement ?? body
    }
    if (closed !== root) {
      scopes.delete(root)
      retain([closed], [...reasons, 'selector-layout-context'].join(', '))
    }
  }
  const stageRoots = [...body.children].filter(node => !['script', 'style', 'template', 'link', 'meta'].includes(node.localName)
    && (styles.get(node) ?? getComputedStyle(node)).display !== 'none')
  const stage = stageRoots.length === 1 ? stageRoots[0] : undefined
  const stageBox = stage?.getBoundingClientRect()
  // A single retained page still depends on the body painted over its HTML
  // canvas. Detaching its only child would clear the body and place any
  // below-the-fold controls outside the slide, with no document to scroll.
  if (slideText && stage && stageBox && scopes.has(stage) && htmlBackground && bodyStyle.backgroundImage !== 'none'
    && Math.abs(stageBox.left) < 1 && Math.abs(stageBox.top) < 1 && stageBox.width >= document.documentElement.clientWidth - 1
    && stageBox.height >= innerHeight - 1 && !stage.querySelector('guoling-native,guoling-chart,iframe,canvas,object,embed')) {
    const scrolling = stageBox.bottom > innerHeight + 1
    retain([body], scrolling ? 'scrolling-page-background' : 'document-background')
    if (scrolling) diagnostics.push({ level: 'warning', code: 'html-source-scope-overflow',
      message: `页面内容比设计视口高 ${Math.ceil(stageBox.bottom - innerHeight)}px，已保留完整文档与原始背景。请检查首屏外的内容和操作。`, sourcePath: pathOf(stage) })
  }
  // Keep a real label/control pair in one DOM. A separate static declaration
  // can occupy its measured slot if reserving it leaves that DOM in place.
  const measuredSlot = (root: Element, node: Element) => {
    if (node.parentElement !== root || !linearOf(root)?.isIdentity) return
    const index = indices.get(node)!, style = styles.get(node)!, box = layoutBoxes.get(node)!, parent = layoutBoxes.get(root)!
    if (!elements[index]!.frame || style.display !== 'block' || style.position !== 'static' || !linearOf(node)?.isIdentity
      || style.visibility !== 'visible' || style.opacity !== '1' || box.left < parent.left || box.right > parent.right
      || box.top < parent.top || box.bottom > parent.bottom || scopes.has(node)) return
    const siblings = [...root.querySelectorAll('*')].filter(other => !node.contains(other))
    if (siblings.some(other => {
      const rect = layoutBoxes.get(other)!
      return rect.width && rect.height && rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top
    })) return
    const spacer = document.createElement('div')
    spacer.setAttribute('aria-hidden', 'true')
    spacer.style.cssText = `visibility:hidden;pointer-events:none;box-sizing:border-box;height:${box.height}px;margin:${style.margin}`
    node.replaceWith(spacer)
    try {
      if ([root, ...siblings].some(other => {
        const rect = layoutBoxes.get(other)!, next = other.getBoundingClientRect()
        return rect.x !== next.x || rect.y !== next.y || rect.width !== next.width || rect.height !== next.height
      })) return
      return { index, placeholder: spacer.outerHTML }
    } finally { spacer.replaceWith(node) }
  }
  const nativeSlot = (root: Element, reasons: Set<string>) => {
    if (!slideText || root === body || reasons.size !== 1 || !reasons.has('label-control') || !root.querySelector(':scope > textarea')) return
    const declarations = root.querySelectorAll('guoling-native'), node = declarations[0]
    if (declarations.length !== 1 || !node || root.querySelector('iframe,canvas,object,embed,form,details')
      || classify(elements, indices.get(root)!, true).kind !== 'web') return
    return measuredSlot(root, node)
  }
  const sourceScopes = [...scopes].filter(([root]) => ![...scopes.keys()].some(parent => parent !== root && parent.contains(root)))
    .map(([root, reasons]) => {
      const horizontal = root.scrollWidth - root.clientWidth, vertical = root.scrollHeight - root.clientHeight
      if (!slideText && (horizontal > 1 || vertical > 1)) diagnostics.push({ level: 'warning', code: 'html-source-scope-overflow',
        message: `关联的 ${root.localName} 初始内容超出已测框：横向 ${Math.max(0, horizontal)}px，纵向 ${Math.max(0, vertical)}px；原内容与溢出样式保留。`, sourcePath: pathOf(root) })
      const slot = nativeSlot(root, reasons)
      return { index: indices.get(root)!, reason: [...reasons].join(', '), ...(slot ? { nativeSlot: slot } : {}) }
    })
  // A program may render more content after startup. Its temporary child bounds
  // are not its stage size; an explicitly sized root is an authored region.
  const typedStyle = (stage as Element & { computedStyleMap?(): { get(name: string): unknown } } | undefined)?.computedStyleMap?.()
  const fixedLength = (name: string) => {
    const value = typedStyle?.get(name)
    return value !== null && typeof value === 'object' && Reflect.get(value, 'unit') === 'px'
      && typeof Reflect.get(value, 'value') === 'number' && Reflect.get(value, 'value') > 0
  }
  if (slideText && stage instanceof HTMLElement) diagnostics.push(...slideText(stage, pathOf))
  const stageStyle = stage && styles.get(stage)
  // Transfer only an absolute fixed region's external baseline. Its own style
  // stays live: programmatic left/top/transform changes must still move it.
  const localPlacement = stage && stageStyle?.position === 'absolute'
    && (styles.get(body)?.position ?? 'static') === 'static'
    && [stage, body, document.documentElement].every(untransformed)
  const programRoot: HtmlDesignCapture['programRoot'] = stage && stageBox && fixedLength('width') && fixedLength('height') && !viewportDependent && !unreadableStylesheet
    && stageBox.width > 0 && stageBox.height > 0 && stageBox.left >= 0 && stageBox.top >= 0
    && ![...body.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
    ? { sourcePath: pathOf(stage), x: stageBox.x, y: stageBox.y, width: stageBox.width, height: stageBox.height,
      ...(localPlacement ? { localPlacement: true as const } : {}),
      ...(mediaQueries.size ? { media: [...mediaQueries].map(query => ({ query, matches: matchMedia(query).matches })) } : {}) } : undefined
  if (programRoot && stage && !localPlacement) {
    const slots = [...stage.querySelectorAll(':scope > guoling-native')].flatMap(node => {
      // Keep named, scripted or decorated nodes in their original DOM.
      if (node.getAttributeNames().some(name => !['style', 'data-native'].includes(name))
        || Object.keys(elements[indices.get(node)!]!.pseudoElements).length) return []
      const slot = measuredSlot(stage, node)
      return slot ? [slot] : []
    })
    if (slots.length) programRoot.nativeSlots = slots
  }
  const documentData = Array.from(document.head.querySelectorAll('script[type]'))
    .filter(node => /^application\/(?:ld\+)?json(?:\s*;|\s*$)/i.test(node.getAttribute('type') ?? '')).map(node => node.outerHTML)
  return { viewport: { width: innerWidth, height: innerHeight }, contentBounds, viewportDependent, ...(programRoot ? { programRoot } : {}), documentData,
    body: 0, pageStyle, sourceCss:sourceRules.join('\n'), supportCss: supportRules.join('\n'), sourceScopes, elements, diagnostics }
}
