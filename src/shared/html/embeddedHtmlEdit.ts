import { escapeHtmlAttribute, escapeHtmlText } from './htmlSourceEscaping'
import { createHtmlSourceLocator, locateInlineFrame } from './htmlSourceLocator'
import { nativeFrameSource } from './nativeFrameSource'
import { liveField } from './liveEdit'
import type { LiveTarget } from './liveTarget'
import type { ComponentAuthorRecord } from './preview/contracts'
import { programTextReader, replaceProgramText } from './programTextBindings'
import { overwrittenText } from './v2/documentWrites'

type DocumentSource = { html: string; replace(next: string): string }
type Address = { authorKey: string; record: ComponentAuthorRecord }

// Follow the frame route, never the visible words. File-backed frames have
// their own resource owner. The compiled player hosts one generated frame.
function childDocument(source: string, route: string): DocumentSource | undefined {
  if (!route || route.includes('@')) return
  if (source.includes('course-data') && /\/iframe:\d+$/.test(route) && route.indexOf('/iframe:') === route.lastIndexOf('/iframe:')) {
    const native = nativeFrameSource(source)
    if (native) return native
  }
  if (!/\bsrcdoc\s*=/i.test(source)) return
  const found = locateInlineFrame(source, route)
  if (!found?.attribute.valueSpan || !found.attribute.decodedValue) return
  const { valueSpan: { start, end }, decodedValue, quote } = found.attribute
  const child = found.child ? childDocument(decodedValue, found.child) : undefined
  if (found.child && !child) return
  return { html: child?.html ?? decodedValue, replace(next) {
    const encoded = escapeHtmlAttribute(child ? child.replace(next) : next, quote || '"')
    return source.slice(0, start) + (quote ? encoded : '"' + encoded + '"') + source.slice(end)
  } }
}

/** A child owns its own document positions, writer table and text overrides.
 * A saved draft resolves against precisely the same source as a live edit. */
export function embeddedHtmlEdit(source: string, route: string) {
  const child = childDocument(source, route)
  if (!child) return
  const { html } = child
  const locate = createHtmlSourceLocator(html)
  const program = programTextReader(html, [])
  function text(target: LiveTarget, address: Address, existingOnly = false) {
    const { record, authorKey } = address
    if (record.kind !== 'text' || !target.text || target.index === undefined ||
        record.scope?.['html:frame'] !== route || (record.scope['html:sources'] ?? '[]') !== '[]') return
    const direct = liveField(html, target, { nativeOnly: true })
    if (direct) return direct
    const scope = { ...record.scope }
    delete scope['html:frame']
    delete scope['html:sources']
    const local = { ...record, scope, binding: { ...record.binding, baseline: target.text } }
    const domPath = local.binding.path.map(({ tag, index }) => ({ name: tag, index }))
    const field = program({ domPath, rawText: target.text, authoring: { record: local }, scriptCreated: true })
    if (field) return { override: false, replace: (value: string) => replaceProgramText(field, value) }
    const span = locate.locateAuthorRecord(local, authorKey, false)?.valueSpan
    if (span && !overwrittenText(html, span.start)) return { override: false, replace: (value: string) =>
      html.slice(0, span.start) + escapeHtmlText(value) + html.slice(span.end) }
    if (!existingOnly) return liveField(html, target)
  }
  return { ...child, text }
}
