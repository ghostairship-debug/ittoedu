import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode, type HtmlSourceStyleRule } from './htmlSourceStructure'
import { cssUrlReferences } from '../composition/projectReferences'

// Only rule subjects matter for shared layout. A grid *inside* a page does
// not arrange its siblings. An unresolved selector can prevent a split but
// cannot establish a page break.
function declarations(node: HtmlSourceNode, rules: HtmlSourceStyleRule[], includeUnresolved: boolean): string {
  const classes = node.attributes.class?.split(/\s+/)
  const applies = (selector: string) => {
    const subject = selector.trim().split(/[\s>+~]+/).at(-1)!
    if (!includeUnresolved && subject !== selector.trim()) return false
    if (!/^(?:\*|[\w-]+)?(?:[.#][\w-]+)*$/.test(subject)) return includeUnresolved
    return (subject.match(/[.#]?[\w-]+/g) ?? []).every(part =>
      part.startsWith('.') ? classes?.includes(part.slice(1)) : part.startsWith('#')
        ? node.attributes.id === part.slice(1) : node.name === part.toLowerCase())
  }
  return [node.attributes.style, ...rules.filter(rule => (includeUnresolved || !rule.context.length) && rule.selector.split(',').some(applies))
    .map(rule => rule.declarations)].join(';').replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Local labels and SVG symbols can travel with the slide that owns them. */
function dependsOnOtherSlides(nodes: HtmlSourceNode[], slides: HtmlSourceNode[]): boolean {
  const targets = new Map<string, HtmlSourceNode>()
  for (const slide of slides) for (const node of flattenHtmlSourceNodes([slide])) {
    if (node.attributes.id) targets.set(node.attributes.id, slide)
  }
  const outside = (node: HtmlSourceNode, id: string) => {
    const target = targets.get(id)?.address
    return target && node.address && (node.address.from < target.from || node.address.to > target.to)
  }
  for (const node of nodes) {
    if (node.sourceOnly) return true
    for (const [key, value] of Object.entries(node.attributes)) {
      if (/^on[a-z]/i.test(key)) return true
      if (/^(?:href|src|action|formaction)$/.test(key)) {
        const url = value.trim().replace(/[\t\r\n]/g, '')
        if (/^javascript:/i.test(url)) return true
        if (url.startsWith('#')) {
          let id = url.slice(1)
          try { id = decodeURIComponent(id) } catch { /* Use the literal fragment. */ }
          if (outside(node, id)) return true
        }
      }
      if (/^(?:for|form|list|headers|popovertarget|aria-(?:controls|describedby|labelledby|owns))$/.test(key)
        && value.split(/\s+/).some(id => outside(node, id))) return true
      if (/url\(/i.test(value) && cssUrlReferences(value).some(({ reference }) =>
        reference.startsWith('#') && outside(node, reference.slice(1)))) return true
    }
  }
  return false
}

/** Both automatic importers need positive page boundaries and a layout
 * which survives removing siblings. Class names have no page semantics. */
export function independentHtmlSlideNodes(source: string): HtmlSourceNode[] | undefined {
  if (!/<(?:section|article)\b|aria-roledescription|break-(?:before|after)/i.test(source)) return
  const { roots, rules } = inspectHtmlSource(source)
  const nodes = flattenHtmlSourceNodes(roots)
  let parent = nodes.find(node => node.name === 'body')
  if (!parent) return
  const content = (node: HtmlSourceNode) => node.children.filter(child => !['style', 'link', 'meta'].includes(child.name))
  let slides = content(parent)
  while (slides.length === 1 && ['div', 'main'].includes(slides[0]!.name)) {
    parent = slides[0]!
    slides = content(parent)
  }
  if (slides.length < 2 || !slides.every(node => node.address && node.contentSpan
    && node.attributes.hidden === undefined && node.attributes['aria-hidden'] !== 'true')) return

  // A document's scripts, fragment links, and CSS that select a particular
  // sibling need the original DOM. Keep the working program in that case.
  if (dependsOnOtherSlides(nodes, slides)) return
  if (rules.some(rule => /:(?:target|(?:nth(?:-last)?|first|last|only)-(?:child|of-type))\b|[+~]/i.test(rule.selector))) return
  if (nodes.some(node => node.name === 'link' && /\bstylesheet\b/i.test(node.attributes.rel ?? ''))) return
  if (/\bdisplay\s*:[^;]*(?:grid|flex|table|var\()|\b(?:columns|column-count|column-width)\s*:/i.test(declarations(parent, rules, true))) return
  if (slides.some(node => /\b(?:display\s*:\s*(?:none|inline|table-cell)|visibility\s*:\s*hidden|position\s*:\s*(?:absolute|fixed)|float\s*:\s*(?:left|right))/i
    .test(declarations(node, rules, true)))) return

  const pages = slides.every(node => node.attributes['aria-roledescription'] === 'slide'
    || ['section', 'article'].includes(node.name) && node.children.some(child => child.name === 'h1'))
  if (!pages) {
    const styles = slides.map(node => declarations(node, rules, false))
    if (!styles.slice(1).every((css, i) => /\bbreak-before\s*:\s*(?:page|always)\b/i.test(css)
      || /\bbreak-after\s*:\s*(?:page|always)\b/i.test(styles[i]!))) return
  }
  return slides
}

export function independentHtmlSlides(source: string): string[] | undefined {
  const slides = independentHtmlSlideNodes(source)
  if (!slides) return

  // Remove only the other slides. Keep even styles between slides, without
  // serializing the head, wrapper geometry or responsive rules.
  let shared = '', cursor = 0
  const parts = slides.map(node => {
    const { from, to } = node.address!
    shared += source.slice(cursor, from)
    cursor = to
    return { offset: shared.length, html: source.slice(from, to) }
  })
  shared += source.slice(cursor)
  return parts.map(({ offset, html }) => shared.slice(0, offset) + html + shared.slice(offset))
}
