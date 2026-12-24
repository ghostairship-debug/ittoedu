import { flattenHtmlSourceNodes, inspectHtmlSource, styleRules, type HtmlSourceNode, type HtmlSourceStyleRule } from './htmlSourceStructure'
import { cssUrlReferences } from '../composition/projectReferences'
import { localReference } from './v2/glxLocalReference'
import { scanHtmlSource } from './htmlSourceScanner'
import { independentHtmlPrograms } from './independentHtmlPrograms'

// Only rule subjects matter for shared layout. A grid *inside* a page does
// not arrange its siblings. An unresolved selector can prevent a split but
// cannot establish a page break.
function matchesSubject(node: HtmlSourceNode, subject: string, includeUnresolved: boolean) {
  const simple = subject.match(/^(?:\*|[\w-]+)?(?:[.#][\w-]+)*/)?.[0] ?? ''
  if (simple !== subject) {
    if (!includeUnresolved) return false
    if (!/^[:\[]/.test(subject.slice(simple.length))) return true
  }
  const classes = node.attributes.class?.split(/\s+/)
  return (simple.match(/[.#]?[\w-]+/g) ?? []).every(part =>
    part.startsWith('.') ? classes?.includes(part.slice(1)) : part.startsWith('#')
      ? node.attributes.id === part.slice(1) : node.name === part.toLowerCase())
}

function declarations(node: HtmlSourceNode, rules: HtmlSourceStyleRule[], includeUnresolved: boolean, print = false): string {
  const applies = (selector: string) => {
    const subject = selector.trim().split(/[\s>+~]+/).at(-1)!
    if (!includeUnresolved && subject !== selector.trim()) return false
    return matchesSubject(node, subject, includeUnresolved)
  }
  return [node.attributes.style, ...rules.filter(rule => (includeUnresolved || !rule.context.length
    || print && rule.context.every(c => /^@media\s+print$/i.test(c))) && rule.selector.split(',').some(applies))
    .map(rule => rule.declarations)].join(';').replace(/\/\*[\s\S]*?\*\//g, '')
}

// e.g. "li:first-child" and "label + input" keep their original siblings
// inside the slide. "section:nth-child(2)" would lose its position.
function changesSiblingStyles(selector: string, siblings: HtmlSourceNode[]) {
  if (/:(?:target|has)\b/i.test(selector)) return true
  const normalized = selector.replace(/(:nth(?:-last)?-(?:child|of-type))\([^()]*\)/gi, '$1')
  for (const op of normalized.matchAll(/:(?:nth(?:-last)?|first|last|only)-(?:child|of-type)\b|[+~]/gi)) {
    const left = normalized.slice(0, op.index)
    const subject = (op[0][0] === ':' ? left : left.trimEnd()).split(/[\s>,+~]+/).at(-1)!
    if (siblings.some(node => matchesSubject(node, subject, true))) return true
  }
  return false
}

/** Local labels and SVG symbols can travel with the slide that owns them. */
function dependsOnOtherSlides(nodes: HtmlSourceNode[], slides: HtmlSourceNode[], rules: HtmlSourceStyleRule[], entry?: string): boolean {
  const targets = new Map<string, HtmlSourceNode>()
  const radioGroups = new Map<string, HtmlSourceNode>()
  for (const slide of slides) {
    const visit = (node: HtmlSourceNode, inForm: boolean): boolean => {
      const a = node.attributes
      if (a.id) targets.set(a.id, slide)
      // A stylesheet declared inside one slide still styles the whole document.
      if (node.name === 'style' || (node.name === 'link' && /\bstylesheet\b/i.test(a.rel ?? ''))) return true
      if (node.name === 'input' && a.type?.toLowerCase() === 'radio' && a.name && (!inForm || a.form)) {
        const key = JSON.stringify([a.form || '', a.name])
        if (radioGroups.has(key) && radioGroups.get(key) !== slide) return true
        radioGroups.set(key, slide)
      }
      return node.children.some(child => visit(child, inForm || node.name === 'form'))
    }
    if (visit(slide, false)) return true
  }
  if (rules.some(rule => /url\(/i.test(rule.declarations) && cssUrlReferences(rule.declarations)
    .some(({ reference }) => reference.startsWith('#') && targets.has(reference.slice(1))))) return true
  const outside = (node: HtmlSourceNode, id: string) => {
    const target = targets.get(id)?.address
    return target && node.address && (node.address.from < target.from || node.address.to > target.to)
  }
  for (const node of nodes) {
    for (const [key, value] of Object.entries(node.attributes)) {
      if (/^(?:href|src|action|formaction)$/.test(key)) {
        const url = value.trim().replace(/[\t\r\n]/g, '')
        if (/^javascript:/i.test(url)) return true
        const fragment = url.indexOf('#')
        if (fragment >= 0 && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) {
          let id = url.slice(fragment + 1)
          try { id = decodeURIComponent(id) } catch { /* Use the literal fragment. */ }
          // Explicit references back to the original file still go to the first
          // page after splitting, even for a link within a later slide.
          const file = url.slice(0, fragment).split('?')[0]
          if (file) {
            if ((!entry || localReference(entry, file) === entry) && targets.has(id)) return true
          } else if (outside(node, id)) return true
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
export function independentHtmlSlideNodes(source: string, read?: (href: string) => string | undefined,
  bySection = false, entry?: string): HtmlSourceNode[] | undefined {
  if (!/<(?:section|article|div)\b|aria-roledescription|doc-chapter|break-(?:before|after)/i.test(source)) return
  // Template strings in a large bundled program are not independent DOM pages.
  if (/<script\b/i.test(source)) {
    let candidates = 0
    for (const token of scanHtmlSource(source).tokens) {
      if (token.kind === 'start-tag' && (/^(?:section|article|div)$/.test(token.name!)
        || token.attributes?.some(a => a.name === 'aria-roledescription' || a.decodedValue === 'doc-chapter'))) {
        if (++candidates >= 2) break
      }
    }
    if (candidates < 2) return
  }
  const { roots, rules } = inspectHtmlSource(source)
  const nodes = flattenHtmlSourceNodes(roots)
  // A local stylesheet is part of the same import. Inspect its actual layout
  // without inlining it or changing the base of its image and font URLs.
  for (const node of nodes) {
    if (node.name === 'base' && node.attributes.href) return
    if (node.name === 'link' && /\bstylesheet\b/i.test(node.attributes.rel ?? '')) {
      const css = read?.(node.attributes.href ?? '')
      if (css === undefined || /@import\b/i.test(css)) return
      rules.push(...styleRules(css))
    }
  }
  if (/@import\b/i.test(source)) return
  let parent = nodes.find(node => node.name === 'body')
  if (!parent) return
  const content = (node: HtmlSourceNode) => {
    const children = node.children.filter(child => !['style', 'link', 'meta', 'script'].includes(child.name))
    // A shared masthead and footer can travel with every leaf. Do not clone
    // forms, media players, or other stateful content into separate sessions.
    const shared = children.filter((child, i) => (i === 0 && child.name === 'header')
      || (i === children.length - 1 && child.name === 'footer'))
    if (!shared.length || flattenHtmlSourceNodes(shared).some(child =>
      /^(?:form|input|select|textarea|button|details|audio|video|iframe|object|embed)$/.test(child.name)
      || child.attributes.contenteditable !== undefined)) return children
    return children.filter(child => !shared.includes(child))
  }
  let slides = content(parent)
  while (slides.length === 1 && ['div', 'main'].includes(slides[0]!.name)) {
    parent = slides[0]!
    slides = content(parent)
  }
  if (slides.length < 2 || !slides.every(node => node.address && node.contentSpan
    && node.attributes.hidden === undefined && node.attributes['aria-hidden'] !== 'true')) return

  // A fragment link or CSS that selects a particular sibling needs the original DOM.
  if (dependsOnOtherSlides(nodes, slides, rules, entry)) return
  if (rules.some(rule => changesSiblingStyles(rule.selector, parent.children))) return
  if (/\bdisplay\s*:[^;]*(?:grid|flex|table|var\()|\b(?:columns|column-count|column-width)\s*:/i.test(declarations(parent, rules, true))) return
  if (slides.some(node => /\b(?:display\s*:\s*(?:none|inline|table-cell)|visibility\s*:\s*hidden|position\s*:\s*(?:absolute|fixed)|float\s*:\s*(?:left|right))/i
    .test(declarations(node, rules, true)))) return

  const pages = slides.every(node => {
    if (node.attributes['aria-roledescription']?.toLowerCase() === 'slide' || node.attributes.role === 'doc-chapter') return true
    const semantic = ['section', 'article'].includes(node.name)
    if (semantic && (bySection || node.children.some(child => child.name === 'h1'
      || child.name === 'header' && child.children.some(n => n.name === 'h1')))) return true
    // Full-screen vertical presentations often use h2 inside a wrapper.
    // A sequence of cards with the same class alone is not a page sequence.
    const css = declarations(node, rules, false)
    return /(?:^|;)\s*(?:min-)?(?:height|block-size)\s*:\s*100(?:[sld]?vh|vb)\b/i.test(css)
      && (semantic || flattenHtmlSourceNodes(node.children).some(child => /^h[1-6]$/.test(child.name)))
  })
  if (!pages) {
    const styles = slides.map(node => declarations(node, rules, false, true))
    if (!styles.slice(1).every((css, i) => /\bbreak-before\s*:\s*(?:page|always)\b/i.test(css)
      || /\bbreak-after\s*:\s*(?:page|always)\b/i.test(styles[i]!))) return
  }
  return independentHtmlPrograms(source, nodes, slides, read) ? slides : undefined
}

export function independentHtmlPages(source: string, read?: (href: string) => string | undefined, bySection = false, entry?: string) {
  const slides = independentHtmlSlideNodes(source, read, bySection, entry)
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
  return parts.map(({ offset, html }, index) => {
    const node = slides[index]!
    const heading = flattenHtmlSourceNodes(node.children).find(n => /^h[1-6]$/.test(n.name))
    const text = heading && flattenHtmlSourceNodes(heading.children).map(n => n.value ?? '').join('')
    const title = (text?.trim() || node.attributes['aria-label'] || node.attributes.title || '').replace(/\s+/g, ' ').trim()
    return { title: title || '第 ' + (index + 1) + ' 页', html: shared.slice(0, offset) + html + shared.slice(offset) }
  })
}
