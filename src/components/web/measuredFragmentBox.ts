import type { ComponentDefinition, ComponentInstance, ComponentLayoutInput, CourseProjectV10 } from '../../shared/contracts/component-platform'
import { allDocumentTextSlots, inlineComponentIds } from '../../shared/document/textInteraction'
import { isNativeFlowLayoutGroup } from '../../shared/flowNativeLayout'

export { isMeasuredWebFragmentBox, measuredFragmentBoxStyle, measuredFragmentExtent } from './fragmentGeometry'

/** Parsed CSS layout values, rather than text mentioning viewport unit names. */
export function cssUsesViewport(style: CSSStyleDeclaration, blockOnly = false): boolean {
  const numericCss = (globalThis as unknown as { CSSNumericValue?: { parse(value: string): unknown } }).CSSNumericValue
  const units = new Set(blockOnly ? ['vh', 'vb', 'vmin', 'vmax', 'svh', 'svb', 'svmin', 'svmax',
    'lvh', 'lvb', 'lvmin', 'lvmax', 'dvh', 'dvb', 'dvmin', 'dvmax']
    : ['vw', 'vh', 'vi', 'vb', 'vmin', 'vmax', 'svw', 'svh', 'svi', 'svb', 'svmin', 'svmax',
      'lvw', 'lvh', 'lvi', 'lvb', 'lvmin', 'lvmax', 'dvw', 'dvh', 'dvi', 'dvb', 'dvmin', 'dvmax'])
  const contains = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false
    if (units.has(Reflect.get(value, 'unit'))) return true
    const values = Reflect.get(value, 'values') as ArrayLike<unknown> | undefined
    return Boolean(values && Array.from(values).some(contains)) || contains(Reflect.get(value, 'value'))
  }
  if (!numericCss) return false
  for (const name of Array.from(style)) {
    try { if (contains(numericCss.parse(style.getPropertyValue(name)))) return true }
    catch { /* Non-numeric declarations keep their authored semantics. */ }
  }
  return false
}

/** Only a whole design region is fixed; a local canvas in an article stays in normal flow. */
export function webUsesFixedViewport(html: string, css = ''): boolean {
  if (typeof DOMParser === 'undefined') return false
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const roots = [...parsed.body.children].filter(element => !['script', 'style', 'template'].includes(element.localName))
  if (roots.length === 1 && ['canvas', 'iframe', 'object', 'embed'].includes(roots[0]!.localName)) return true
  const inspect = (style: CSSStyleDeclaration, documentBox = false) => style.getPropertyValue('position').trim() === 'fixed'
    || cssUsesViewport(style, true)
    || documentBox && ['height', 'block-size', 'min-height', 'min-block-size'].some(name => /%$/.test(style.getPropertyValue(name).trim()))
  for (const element of [...parsed.querySelectorAll<HTMLElement>('[style]')])
    if (inspect(element.style, element === parsed.body || element === parsed.documentElement)) return true
  if (typeof CSSStyleSheet === 'undefined' || !CSSStyleSheet.prototype.replaceSync) return false
  const sheet = new CSSStyleSheet()
  sheet.replaceSync([...parsed.querySelectorAll('style')].map(style => style.textContent ?? '').join('\n') + '\n' + css)
  const visit = (rules: CSSRuleList): boolean => [...rules].some(rule => {
    if (rule.type === CSSRule.MEDIA_RULE && /(?:^|[^\w-])(?:(?:min-|max-)?(?:height|aspect-ratio)|orientation)(?:[^\w-]|$)/.test((rule as CSSMediaRule).conditionText)) return true
    if (rule.type === CSSRule.STYLE_RULE) {
      const styled = rule as CSSStyleRule
      let documentBox = false
      try { documentBox = parsed.body.matches(styled.selectorText) || parsed.documentElement.matches(styled.selectorText) } catch { /* Browser unsupported selector remains authored CSS. */ }
      if (inspect(styled.style, documentBox)) return true
    }
    return 'cssRules' in rule && visit((rule as CSSGroupingRule).cssRules)
  })
  return visit(sheet.cssRules)
}

// Flow consumes this predicate for both block placement and measured layout in
// the same projection. Reuse the source result while that live instance remains.
const flowViewportSources = new WeakMap<ComponentInstance, { html: string; css: string; fixed: boolean }>()
function instanceWebUsesFixedViewport(instance: ComponentInstance, html: string, css: string): boolean {
  const previous = flowViewportSources.get(instance)
  if (previous?.html === html && previous.css === css) return previous.fixed
  const fixed = webUsesFixedViewport(html, css)
  if (typeof DOMParser !== 'undefined') flowViewportSources.set(instance, { html, css, fixed })
  return fixed
}

/** Software derives Surface input; the returned height is never a formal edit. */
export function componentLayoutInput(instance: ComponentInstance, host: {
  project: Pick<CourseProjectV10, 'instances' | 'definitions'>; kind: 'free-frame' | 'flow' | 'program'; inlineSize: number; viewport?: { width: number; height: number }; definition?: ComponentDefinition
}, fixedViewport?: boolean): ComponentLayoutInput {
  const width = instance.frame?.width ?? host.viewport?.width ?? host.inlineSize
  const height = instance.frame?.height ?? host.viewport?.height ?? 0
  if (host.kind === 'program') return { mode: 'program-viewport', inlineSize: host.viewport?.width ?? host.inlineSize, blockSize: host.viewport?.height ?? height }
  if (host.kind === 'free-frame') return { mode: 'free-frame', inlineSize: width, blockSize: height }
  if (isNativeFlowLayoutGroup(instance, host.definition)) return { mode: 'flow-content', inlineSize: host.inlineSize }
  const implementation = instance.implementationOverride ?? host.definition?.implementation
  const key = implementation?.kind === 'builtin' ? implementation.key : instance.definitionId
  const data = instance.data && typeof instance.data === 'object' && !Array.isArray(instance.data) ? instance.data : null
  const web = implementation?.kind !== 'source' && ['guoling.web', 'guoling.html-program'].includes(key)
  // Inline slots and attached behaviors own their internal layout. Only actual
  // free child geometry turns a reading block into a local viewport assembly.
  const childGeometry = (owner: ComponentInstance): boolean => {
    const inline = new Set(allDocumentTextSlots(owner.data).flatMap(slot => inlineComponentIds(slot.content)))
    return (owner.childIds ?? []).some(id => {
      const child = host.project.instances[id]
      if (!child || inline.has(id) || host.project.definitions[child.definitionId]?.role === 'behavior') return false
      return Boolean(child.frame || child.flowPlacement) || childGeometry(child)
    })
  }
  // A formal HTML program carries an assigned design region. Its effective
  // implementation and frame own that viewport, before foreign CSS inference.
  // Ordinary Web fragments keep natural Flow even when assembly measured a frame.
  const viewport = Boolean(instance.frame) && ['guoling.image', 'guoling.video', 'guoling.audio', 'guoling.html-program'].includes(key)
    || key !== 'guoling.document-block' && childGeometry(instance)
    || (web && typeof data?.html === 'string' ? fixedViewport ?? instanceWebUsesFixedViewport(instance, data.html, typeof data.css === 'string' ? data.css : '')
      : key !== 'guoling.document-block' && implementation?.kind === 'source' && Boolean(instance.frame))
  return viewport ? { mode: 'flow-viewport', inlineSize: width, blockSize: height } : { mode: 'flow-content', inlineSize: host.inlineSize }
}

/** A software selector marks the single measured outer root; descendants retain authored CSS. */
export function measuredFragmentRootCss(selector: string, flowContent = false): string {
  return `${selector}{position:relative!important;inset:auto!important;left:auto!important;right:auto!important;top:auto!important;bottom:auto!important;margin:0!important;transform:none!important;transform-origin:0 0!important;translate:none!important;rotate:none!important;scale:none!important;zoom:1!important;width:100%!important;height:${flowContent ? 'auto' : '100%'}!important;min-width:0!important;max-width:none!important;min-height:0!important;max-height:none!important;box-sizing:border-box!important;float:none!important;clear:none!important;z-index:auto!important;order:0!important;flex-basis:auto!important;flex-grow:0!important;flex-shrink:1!important;grid-area:auto!important;align-self:auto!important;justify-self:auto!important}`
}

/** A detached measured fragment uses its formal frame, not the original page's body box. */
export function measuredFragmentDocumentCss(flowContent = false): string {
  return `html,body{margin:0!important;padding:0!important;border:0!important;background:transparent!important;min-width:0!important;min-height:0!important;width:100%!important;height:${flowContent ? 'auto' : '100%'}!important;box-sizing:border-box!important}`
}
