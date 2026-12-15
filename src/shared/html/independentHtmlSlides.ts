import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from './htmlSourceStructure'
import { cssUrlReferences } from '../composition/projectReferences'

function hasClass(node: HtmlSourceNode, name: string): boolean {
  return node.attributes.class?.split(/\s+/).includes(name) ?? false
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

/** An array already declares its own boundaries. A single document needs
 * actual sibling slides, not merely headings, columns or screenfuls. */
export function independentHtmlSlides(source: string): string[] | undefined {
  if (!/\bslides?\b/i.test(source)) return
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
  const deck = hasClass(parent, 'slides')
  if (slides.length < 2 || !slides.every(node => node.address && node.contentSpan
    && (deck && node.name === 'section' || hasClass(node, 'slide') || node.attributes['aria-roledescription'] === 'slide')
    && node.attributes.hidden === undefined && node.attributes['aria-hidden'] !== 'true'
    && !/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(node.attributes.style ?? ''))) return

  // A document's scripts, fragment links, and CSS that select a particular
  // sibling need the original DOM. Keep the working program in that case.
  if (dependsOnOtherSlides(nodes, slides)) return
  if (rules.some(rule => /:(?:target|(?:nth(?:-last)?|first|last|only)-(?:child|of-type))\b|[+~]/i.test(rule.selector)
    || /(?:\.slide\b|section\b)/i.test(rule.selector) && /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(rule.declarations))) return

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
