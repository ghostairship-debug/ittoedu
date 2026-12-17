import type { ComponentAuthorField } from '../../shared/contracts/component-platform/runtime'
import { locateHtmlAuthorRecordSource } from '../../shared/html/htmlSourceLocator'
import { escapeHtmlAttribute, escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { decodeHtmlEntities, indexHtmlElements, parseHtmlStartTag, scanHtmlSource, type HtmlSpan, type HtmlAttributeSpan } from '../../shared/html/htmlSourceScanner'

function binding(attrs: readonly HtmlAttributeSpan[], shared: boolean) {
  const unique = (name: string) => {
    const matches = attrs.filter(a => a.name === name)
    return matches.length === 1 ? matches[0] : undefined
  }
  const go = unique('data-go'), nav = unique('data-guoling-nav')
  if (go && nav) return
  if (shared && go?.valueSpan && go.decodedValue) {
    const at = go.valueSpan, to = go.decodedValue
    if (!to.startsWith('#') && !['prev', 'next', 'glx:return'].includes(to)) return
    return { to, write: (source: string, target: string) =>
      source.slice(0, at.start) + escapeHtmlAttribute(target, go.quote) + source.slice(at.end) }
  }
  if (shared || !nav?.valueSpan) return
  const page = unique('data-guoling-page-id')
  const to = nav.decodedValue === 'step.next' ? 'next' : nav.decodedValue === 'step.previous' ? 'prev'
    : nav.decodedValue === 'scene.go' && page?.decodedValue ? '#' + page.decodedValue : undefined
  if (!to) return
  return { to, write(source: string, target: string) {
    const fixed = target.startsWith('#')
    const action = fixed ? 'scene.go' : target === 'next' ? 'step.next' : 'step.previous'
    const value = 'data-guoling-nav="' + action + '"' + (fixed ? ' data-guoling-page-id="' + escapeHtmlAttribute(target.slice(1), '"') + '"' : '')
    const attribute = (attr: HtmlAttributeSpan) => ({
      start: attr.span.start, end: attr.valueSpan ? attr.valueSpan.end + (attr.quote ? 1 : 0) : attr.span.end,
    })
    const edits = [{ ...attribute(nav), value }]
    if (page) edits.push({ ...attribute(page), value: '' })
    for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.value + source.slice(edit.end)
    return source
  } }
}

/** Addresses are scoped to this exact source snapshot. No listener or DOM index survives an edit. */
export function lessonButtons(html: string, pageId: string | null, field?: ComponentAuthorField) {
  const scan = scanHtmlSource(html)
  const { elements } = indexHtmlElements(html, scan.tokens)
  const pages = pageId === null ? [{ content: { start: 0, end: html.length } }]
    : elements.filter(e => e.id === pageId && parseHtmlStartTag(html, e.startTag.start)?.attributes.some(a => a.name === 'data-page'))
  if (pages.length !== 1) return []
  const inside = (outer: HtmlSpan, inner: HtmlSpan) => outer.start <= inner.start && outer.end >= inner.end
  const region = field?.sourceRegion
  const selected = field?.binding && field.bindingStatus !== 'unresolved' && !field.scope?.['html:frame'] ? locateHtmlAuthorRecordSource(html, {
    kind: field.kind, scope: field.scope, binding: field.binding, overrides: {},
  }, field.authorKey ?? '')?.valueSpan : undefined
  const exact = field?.bindingStatus === 'unresolved' || field?.scope?.['html:frame'] ? undefined : selected ?? (region?.kind === 'data' && region.path?.length === 1 && region.path[0] === 'html'
    && decodeHtmlEntities(html.slice(region.start, region.end)) === field?.initialValue ? region : undefined)
  return elements.flatMap(element => {
    if (element.name !== 'button' || !inside(pages[0].content, element.full)) return []
    for (let i = element.parent; i !== null; i = elements[i].parent) {
      if (['nav', 'dialog', 'template'].includes(elements[i].name)) return []
    }
    const attrs = parseHtmlStartTag(html, element.startTag.start)?.attributes
    const route = attrs && binding(attrs, pageId !== null)
    if (!route) return []
    const labels = scan.tokens.filter(t => t.kind === 'text' && inside(element.content, t.span) && html.slice(t.span.start, t.span.end).trim())
    const label = labels.map(t => decodeHtmlEntities(html.slice(t.span.start, t.span.end)).trim()).join(' ')
    const text = labels.length === 1 ? labels[0].span : undefined
    const picked = Boolean(exact && inside(element.content, exact))
    return [{
      start: element.startTag.start, label, to: route.to, canRename: picked && Boolean(text),
      selected: picked,
      change(destination: string, caption = label) {
        let source = html
        if (text && caption.trim() && caption !== label) {
          const before = html.slice(text.start, text.end)
          source = html.slice(0, text.start) + before.match(/^\s*/)![0] + escapeHtmlText(caption.trim()) + before.match(/\s*$/)![0] + html.slice(text.end)
        }
        return route.write(source, destination)
      },
    }]
  })
}
