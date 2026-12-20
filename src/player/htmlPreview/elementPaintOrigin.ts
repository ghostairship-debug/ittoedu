type Paint = {
  property: string
  value: string
  declaration: string
  selector: string
  variables?: { property: string; selector: string }[]
}

function visitStyleRules(view: Window & typeof globalThis, layers: boolean, accept: (rule: CSSStyleRule | CSSKeyframesRule) => void) {
  const doc = view.document
  const visit = (list: CSSRuleList) => {
    for (const rule of list) {
      if (rule instanceof view.CSSStyleRule || view.CSSKeyframesRule && rule instanceof view.CSSKeyframesRule) accept(rule)
      else if (layers && rule instanceof view.CSSLayerBlockRule) visit(rule.cssRules)
      else if (rule instanceof view.CSSMediaRule && view.matchMedia(rule.conditionText).matches) visit(rule.cssRules)
      else if (rule instanceof view.CSSSupportsRule && view.CSS.supports(rule.conditionText)) visit(rule.cssRules)
    }
  }
  for (const sheet of [...doc.styleSheets, ...doc.adoptedStyleSheets]) {
    if (sheet.disabled || sheet.media.mediaText && !view.matchMedia(sheet.media.mediaText).matches) continue
    try { visit(sheet.cssRules) } catch { /* Cross-origin sheets have no readable source here. */ }
  }
}

/** A running CSS animation can belong to a group built by script. Report the
 * active definition and the duration owner independently, never a DOM write. */
export function elementAnimationOrigin(element: Element, track?: (target: Element, animation: CSSAnimation) => string | undefined) {
  const view = element.ownerDocument.defaultView
  if (!view?.CSSAnimation || !view.CSSKeyframesRule) return
  const animations = element.getAnimations().filter((a): a is CSSAnimation =>
    a instanceof view.CSSAnimation && a.effect instanceof view.KeyframeEffect && !a.effect.pseudoElement)
  if (animations.length !== 1) return
  const [animation] = animations, name = animation.animationName
  const effect = animation.effect as KeyframeEffect
  const duration = effect.getTiming().duration
  if (typeof duration !== 'number' || !Number.isFinite(duration)) return
  const definitions: CSSKeyframesRule[] = [], owners: CSSStyleRule[] = []
  visitStyleRules(view, true, rule => {
    if (rule instanceof view.CSSKeyframesRule) {
      if (rule.name === name) definitions.push(rule)
    } else if (Array.from(rule.style).includes('animation-duration') && element.matches(rule.selectorText)) owners.push(rule)
  })
  const embedded = (rule: CSSRule) => rule.parentStyleSheet?.ownerNode?.nodeName.toLowerCase() === 'style'
  const [owner] = owners
  const selector = owners.length === 1 && embedded(owner) && owner.style.animationDuration &&
    !Array.from((element as HTMLElement).style).includes('animation-duration') ? owner.selectorText : undefined
  const offsets = definitions.length === 1 && embedded(definitions[0])
    ? effect.getKeyframes().map(frame => frame.computedOffset) : []
  return { name, duration, selector, offsets, playbackKey: track?.(element, animation) }
}

/** Read the selected element only. Keep the CSS declaration alongside its
 * actual paint or position, as a percentage and a used pixel value can differ. */
export function elementPaintOrigin(element: Element, colorsOnly = false): Paint[] {
  const doc = element.ownerDocument, view = doc.defaultView
  if (!view || !(element instanceof view.HTMLElement || element instanceof view.SVGElement)) return []
  const rules: CSSStyleRule[] = []
  visitStyleRules(view, colorsOnly, rule => { if (rule instanceof view.CSSStyleRule) rules.push(rule) })

  const sources = (node: Element, property: string) => {
    // A variable in a shorthand can leave a declared longhand empty in
    // CSSOM. That competing rule must not give another mark the edit.
    const includes = (style: CSSStyleDeclaration) => style.getPropertyValue(property)
      || colorsOnly && Array.from(style).includes(property)
    const candidates = rules.filter(rule => includes(rule.style) && node.matches(rule.selectorText))
      .map(rule => ({ selector: rule.selectorText, style: rule.style }))
    const inline = (node as HTMLElement).style
    if (includes(inline)) candidates.push({ selector: 'style', style: inline })
    const important = candidates.filter(item => item.style.getPropertyPriority(property))
    const active = important.length ? important : candidates
    return (active.at(-1)?.style === inline ? active.slice(-1) : active)
      .map(({ selector, style }) => ({ selector, declaration: style.getPropertyValue(property).trim() }))
  }
  const variableOwner = (start: Element, variable: string) => {
    for (let node: Element | null = start; node; node = node.parentElement) {
      const declarations = sources(node, variable)
      if (declarations.length) return declarations.length === 1 ? { node, ...declarations[0] } : undefined
    }
  }

  const computed = view.getComputedStyle(element), paints: Paint[] = []
  const visible = (color: string) => color !== 'none' && !/^(?:transparent|rgba\(.+, 0\))$/.test(color)
  const properties: string[] = []
  const positions = ['left', 'top', 'right', 'bottom']
  if (element instanceof view.SVGElement) {
    if (visible(computed.stroke) && Number(computed.strokeOpacity) && parseFloat(computed.strokeWidth))
      properties.push('stroke', 'stroke-width')
    if (element.localName !== 'line' && visible(computed.fill) && Number(computed.fillOpacity)) properties.push('fill')
  } else {
    for (const edge of ['border-left', 'border-top', 'border-right', 'border-bottom']) {
      if (parseFloat(computed.getPropertyValue(edge + '-width')) && visible(computed.getPropertyValue(edge + '-color')))
        properties.push(colorsOnly ? edge + '-color' : edge)
    }
    if (visible(computed.backgroundColor)) properties.push(colorsOnly ? 'background-color' : 'background')
    if (!colorsOnly && computed.position !== 'static') properties.push(...positions)
    for (const size of ['width', 'height'] as const) {
      if (!colorsOnly && element.style[size].endsWith('%')) properties.push(size)
    }
  }

  // Named colors (e.g. stroke="blue") survive CSSOM serialization, while
  // computed paints use RGB. Compare in a detached canvas only if necessary.
  let context: OffscreenCanvasRenderingContext2D | null = null
  const sameColor = (first: string, second: string) => {
    if (!view.CSS.supports('color', first) || !view.CSS.supports('color', second)) return false
    context ??= new view.OffscreenCanvas(1, 1).getContext('2d')
    if (!context) return false
    context.fillStyle = first
    const color = context.fillStyle
    context.fillStyle = second
    return color === context.fillStyle
  }
  const probe = doc.createElement('span').style
  for (const property of properties) {
    if (paints.length === 8) break
    const value = property === 'background' ? computed.backgroundColor : computed.getPropertyValue(property)
    if (value === 'auto') continue
    let owner = element, declarations = sources(element, property)
    while (owner instanceof view.SVGElement && !declarations.length) {
      const attribute = owner.getAttribute(property)
      if (attribute) {
        declarations.push({ selector: 'attribute', declaration: attribute })
        break
      }
      if (!(owner.parentElement instanceof view.SVGElement)) break
      owner = owner.parentElement
      declarations = sources(owner, property)
    }
    // A substituted value (including a fallback) may render the same
    // color as another rule. Its raw spelling cannot disqualify that rule.
    if (colorsOnly && declarations.some(({ declaration }) =>
      !declaration || view.CSSStyleValue.parse(property, declaration) instanceof view.CSSUnparsedValue)) continue
    const matches: Paint[] = []
    for (const source of declarations) {
      const paint: Paint = { property, value, ...source }
      const resolved = source.declaration.replace(/var\(\s*(--[\w-]+)\s*\)/, (_, variable: string) => {
        const value = view.getComputedStyle(owner).getPropertyValue(variable).trim()
        let from: Element = owner, name: string | undefined = variable
        const chain: NonNullable<Paint['variables']> = []
        while (name && !chain.some(part => part.property === name)) {
          const next = variableOwner(from, name)
          if (!next) break
          chain.push({ property: name, selector: next.selector })
          from = next.node
          name = /^var\(\s*(--[\w-]+)\s*\)$/.exec(next.declaration)?.[1]
        }
        if (chain.length) paint.variables = chain
        return value
      })
      // Let CSSOM normalize authors' color syntax without modifying the page.
      probe.cssText = ''
      probe.setProperty(property, resolved)
      let parsed = property === 'background' ? probe.backgroundColor : probe.getPropertyValue(property)
      if (property === 'stroke-width' && parsed && Number.isFinite(Number(parsed))) parsed += 'px'
      if (parsed === 'currentcolor') parsed = view.getComputedStyle(owner).color
      const dimension = positions.includes(property) || property === 'width' || property === 'height'
      const actual = dimension ? element.computedStyleMap?.().get(property)?.toString() ?? value : value
      if (!parsed || actual === 'auto') continue
      if (parsed === actual || sameColor(parsed, actual)) matches.push(paint)
      else if (property.startsWith('border-') && ['-width', '-style'].every(part =>
        probe.getPropertyValue(property + part) === computed.getPropertyValue(property + part)) &&
        sameColor(probe.getPropertyValue(property + '-color'), computed.getPropertyValue(property + '-color'))) matches.push(paint)
    }
    // Equal colors in two applicable rules are not sufficient to attribute either.
    if (matches.length === 1) paints.push(matches[0])
  }
  return paints
}
