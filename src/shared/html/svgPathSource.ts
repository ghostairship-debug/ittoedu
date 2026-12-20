import type { ComponentAuthorSpot } from '../contracts/component-platform/runtime'
import { createHtmlSourceLocator } from './htmlSourceLocator'
import { indexHtmlElements, scanHtmlSource, type HtmlSourceToken, type HtmlSpan } from './htmlSourceScanner'

const attribute = (tag: HtmlSourceToken, name: string) => tag.attributes?.find(a => a.name === name)
const link = (tag: HtmlSourceToken) => attribute(tag, 'href') ?? attribute(tag, 'xlink:href')
function replace(source: string, edits: [HtmlSpan, string][]) {
  for (const [span, value] of edits.sort(([a], [b]) => b.start - a.start))
    source = source.slice(0, span.start) + value + source.slice(span.end)
  return source
}

/** The live hit supplies the coordinates, never the source address on its own. */
export function svgPathSource(html: string, spot: ComponentAuthorSpot) {
  const { authorKey, binding, scope } = spot, observed = spot.geometry?.svgPath
  if (!observed || !binding || !authorKey || spot.kind !== 'image' || spot.bindingStatus !== 'bound'
    || scope?.['document:path'] || scope?.['html:frame']) return
  const path = binding.path[0]?.tag === 'body' ? binding.path : [{ tag: 'body', index: 1 }, ...binding.path]
  const location = createHtmlSourceLocator(html).locateAuthorRecord({
    kind: 'image', binding: { ...binding, path }, scope, overrides: {},
  }, authorKey)
  if (!location) return
  const { tokens } = scanHtmlSource(html)
  const tags = tokens.filter(tag => tag.kind === 'start-tag')
  const picked = tags.find(tag => tag.span.start === location.elementSpan.start)
  if (!picked || picked.name !== (observed.href ? 'use' : 'path')) return
  const ref = observed.href ? link(picked) : undefined
  if (observed.href && (!observed.href.startsWith('#') || ref?.decodedValue !== observed.href)) return
  const id = observed.href?.slice(1) ?? attribute(picked, 'id')?.decodedValue
  const named = id ? tags.filter(tag => attribute(tag, 'id')?.decodedValue === id) : [picked]
  const source = named[0]
  if (named.length !== 1 || source?.name !== 'path') return
  const d = attribute(source, 'd')
  if (!d?.valueSpan || d.decodedValue?.replace(/\r\n?/g, '\n') !== observed.d) return
  const value = d.valueSpan
  const elements = indexHtmlElements(html, tokens).elements
  const definition = elements.find(el => el.startTag.start === source.span.start)
  const inDefs = definition?.parent != null && elements[definition.parent]?.name === 'defs'
  // Count native consumers, including text and motion along the same path.
  // Changing a use inside another reused object also changes its instances.
  const owners = new Set(elements.filter(el => el.id && el.full.start <= picked.span.start
    && el.full.end >= picked.span.end).map(el => '#' + el.id))
  const refs = tags.filter(tag => ['use', 'textpath', 'mpath'].includes(tag.name ?? ''))
    .map(tag => link(tag)?.decodedValue).filter((v): v is string => !!v)
  const nested = refs.some(href => owners.has(href) && href !== '#' + id)
  const uses = refs.filter(href => owners.has(href) || id && href === '#' + id).length
  const shared = nested || (inDefs ? uses > 1 : uses > 0)
  const ownId = attribute(source, 'id')?.valueSpan
  // Keep a private copy inside defs. Never duplicate children, animations or another author's key.
  const local = !nested && !observed.styled && inDefs && definition && ownId && ref?.valueSpan && !attribute(source, 'data-cw-author-key')
    && definition.content.start === definition.content.end && (definition.selfClosing || definition.endTag)
  return {
    html, observed, uses, shared, local: !!local,
    change(next: string, onlyHere: boolean) {
      const data = d.quote ? next : '"' + next + '"'
      if (onlyHere) {
        if (!local || !definition || !ownId || !ref?.valueSpan) throw new Error('无法单独修改此引用。')
        const name = 'path-' + crypto.randomUUID()
        const start = definition.full.start, end = definition.full.end
        const inCopy = (span: HtmlSpan) => ({ start: span.start - start, end: span.end - start })
        const copy = replace(html.slice(start, end), [[inCopy(ownId), name], [inCopy(value), data]])
        const updated = replace(html, [[ref.valueSpan, '#' + name], [{ start: end, end }, copy]])
        return { html: updated, attribute: ref.name, value: '#' + name }
      }
      // An anonymous drawing's geometry is part of its address. If the new
      // value repeats another path, retain the existing stable author key.
      const edits: [HtmlSpan, string][] = [[value, data]]
      let anchor: string | undefined
      if (!id && !attribute(source, 'data-cw-author-key') && tags.some(tag => tag.name === 'path'
        && tag !== source && attribute(tag, 'd')?.decodedValue === next)) {
        const at = source.span.end - (source.selfClosing ? 2 : 1)
        anchor = authorKey
        edits.push([{ start: at, end: at }, ' data-cw-author-key="' + anchor.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;') + '"'])
      }
      return { html: replace(html, edits), attribute: 'd', value: next, anchor }
    },
  }
}
export type SvgPathSource = NonNullable<ReturnType<typeof svgPathSource>>
