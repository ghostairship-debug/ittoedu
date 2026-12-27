import { z } from 'zod'
import { scanHtmlSource, type HtmlSourceToken } from './htmlSourceScanner'
import { restoreSerializedResourcePool, type SerializedResourcePool } from '../serializedResourcePool'

// The original JSON spelling can differ from a title or a different field
// containing the same HTML. Capture tokens by owner only for editable reads.
type HtmlTokens = WeakMap<object, { value: string; literal: string }>

function parseCourse(raw: string, tokens?: HtmlTokens) {
  if (!tokens) return JSON.parse(raw)
  return JSON.parse(raw, function (this: object, key, value, context?: { source?: string }) {
    if (key === 'html' && typeof value === 'string' && context?.source)
      tokens.set(this, { value, literal: context.source })
    return value
  })
}

/** Decode the container once, without executing the embedded player. */
export function readCompiledCourse(source: string, htmlTokens?: HtmlTokens) {
  if (!source.includes('course-data') || !/compiled-course-v[12]/.test(source)) return
  const tokens = scanHtmlSource(source).tokens
  const entries = tokens.flatMap((token, index) => token.kind === 'start-tag' && token.name === 'script'
    && token.attributes?.some(attribute => attribute.name === 'id' && attribute.decodedValue === 'course-data') ? [index] : [])
  if (entries.length !== 1) return
  const start = tokens[entries[0]!]!, body = tokens[entries[0]! + 1]
  if (!start.attributes?.some(attribute => attribute.name === 'type' && attribute.decodedValue?.trim().toLowerCase() === 'application/json')
    || body?.kind !== 'raw-text' || body.rawKind !== 'script') return
  let data: { format?: unknown; course?: { assets?: unknown } }
  const poolEntries = tokens.flatMap((token, index) => token.kind === 'start-tag' && token.name === 'script'
    && token.attributes?.some(attribute => attribute.name === 'id' && attribute.decodedValue === 'course-resource-pool') ? [index] : [])
  if (poolEntries.length > 1) return
  let poolSpan: { start: number; end: number } | undefined
  try {
    let pool: SerializedResourcePool | undefined
    if (poolEntries.length) {
      const poolStart = tokens[poolEntries[0]!]!, poolBody = tokens[poolEntries[0]! + 1], poolEnd = tokens[poolEntries[0]! + 2]
      if (poolBody?.kind !== 'raw-text' || poolBody.rawKind !== 'script' || poolEnd?.kind !== 'end-tag' || poolEnd.name !== 'script') return
      pool = JSON.parse(source.slice(poolBody.span.start, poolBody.span.end))
      poolSpan = { start: poolStart.span.start, end: poolEnd.span.end }
    }
    data = restoreSerializedResourcePool(parseCourse(source.slice(body.span.start, body.span.end), htmlTokens), pool) as typeof data
  }
  catch { return }
  if (!data || !['compiled-course-v1', 'compiled-course-v2'].includes(String(data.format)) || !data.course || !data.course.assets
    || typeof data.course.assets !== 'object' || Array.isArray(data.course.assets)) return
  return { tokens, data, body, poolSpan, entriesById: data.course.assets as Record<string, unknown> }
}

// Only the full-page, single native document has an equivalent GLX original.
// Anything the enclosing course still owns (other views, actions, marks,
// transforms, styles or shared layers) must travel with its original player.
const empty = z.strictObject({}).optional()
const none = z.tuple([]).optional()
const bindings = z.record(z.string(), z.string()).optional()
const size = { width: z.number().positive(), height: z.number().positive() }
const instance = z.strictObject({
  id: z.string(), definitionId: z.literal('guoling.html-program'), style: empty,
  frame: z.strictObject({ ...size, transform: z.tuple([z.literal(1), z.literal(0), z.literal(0), z.literal(1), z.literal(0), z.literal(0)]) }),
  data: z.strictObject({ html: z.literal('compiled-web:0'), resourceBindings: bindings }),
})
const single = z.strictObject({
  format: z.string(), id: z.string().optional(), title: z.string().optional(), html: z.string().optional(),
  staticKeys: z.array(z.string()).optional(), diagnostics: none,
  course: z.strictObject({
    id: z.string(), title: z.string().optional(), schemaVersion: z.number(),
    definitions: z.record(z.string(), z.object({
      implementation: z.strictObject({ kind: z.literal('builtin'), key: z.literal('guoling.html-program') }),
    })),
    surfaces: z.tuple([z.strictObject({
      id: z.string(), kind: z.literal('slide'), title: z.string().optional(),
      childIds: z.tuple([z.string()]), designSize: z.strictObject(size),
    })]),
    instances: z.record(z.string(), instance), global: z.strictObject({ underlay: none, overlay: none }).optional(),
    playback: z.strictObject({ controls: z.literal('none').optional(), keyboardNavigation: z.boolean().optional(),
      presenter: z.strictObject({ enabled: z.boolean(), strategy: z.string(), additionalBindings: none }).optional() }).optional(),
    assets: z.record(z.string(), z.object({ url: z.string(), mimeType: z.string().optional(), byteLength: z.number().optional() })),
  }),
  webPrograms: z.record(z.string(), z.tuple([z.strictObject({
    signature: z.string().optional(),
    program: z.strictObject({
      nativeData: z.strictObject({ html: z.string(), resourceBindings: bindings, css: z.literal('').optional() }),
      html: z.string().optional(), nativeReasons: z.array(z.unknown()).optional(),
      css: z.literal('').optional(), fragment: z.literal(false).optional(), fixedViewport: z.literal(false).optional(),
      classicPrograms: none, handlerFactories: none, scriptFactories: none, diagnostics: none,
    }),
  })])),
  staticViews: empty, sourceFactories: empty, nativeSources: empty, sourceStyles: empty, builtinFactories: empty,
})

function hasOuterContent(source: string, tokens: readonly HtmlSourceToken[]) {
  return tokens.some((token, i) => {
    if (token.kind === 'text') return !!source.slice(token.span.start, token.span.end).trim()
    if (token.kind !== 'start-tag') return false
    if (token.attributes?.some(a => /^on/i.test(a.name))) return true
    const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
    if (token.name === 'script') {
      if (id === 'course-data' || id === 'course-resource-pool') return false
      const body = tokens[i + 1]
      if (id || body?.rawKind !== 'script' || token.attributes?.some(a => a.name === 'src')) return true
      const script = source.slice(body.span.start, body.span.end)
      return !/\bCoursewareCompiledPlayer\s*(?:=|\.mountCompiledCourse\b)/.test(script)
    }
    return !['html', 'head', 'meta', 'title', 'style', 'body'].includes(token.name!)
      && id !== 'course-root' && id !== 'course-diagnostic'
  })
}

function isHtmlDocument(html: string) {
  return /<html\b/i.test(html) && /<body\b/i.test(html)
}

export function singleNativeSource(source: string, htmlTokens?: HtmlTokens) {
  const decoded = readCompiledCourse(source, htmlTokens)
  if (!decoded || hasOuterContent(source, decoded.tokens)) return
  const parsed = single.safeParse(decoded.data)
  if (!parsed.success) return
  const { course, webPrograms, html } = parsed.data
  const [{ childIds: [key], designSize }] = course.surfaces
  const item = course.instances[key], web = webPrograms[key]?.[0]
  if (!item || item.id !== key || !web || Object.keys(course.instances).length !== 1 || Object.keys(webPrograms).length !== 1
    || !Object.hasOwn(course.definitions, item.definitionId)
    || item.frame.width !== designSize.width || item.frame.height !== designSize.height) return
  // A compiled placement scaffold is disposable only while it has no extra
  // authored text, markup, or behavior outside the native document.
  if (html && scanHtmlSource(html).tokens.some(token =>
    token.kind === 'text' && !!html.slice(token.span.start, token.span.end).trim()
    || token.kind === 'start-tag' && (!['div', 'section'].includes(token.name!)
      || !token.attributes?.some(a => a.name.startsWith('data-compiled-'))
      || token.attributes.some(a => /^on/i.test(a.name))))) return
  if (web.program.html?.replace(/<\/?(?:html|head|body)\s*>/gi, '').trim()) return
  const native = web.program.nativeData
  if (!isHtmlDocument(native.html)) return
  const references = native.resourceBindings ?? item.data.resourceBindings ?? {}
  if (Object.entries(item.data.resourceBindings ?? {}).some(([alias, id]) => references[alias] !== id)) return
  // Zod returns a clone. The validated path on the decoded object identifies
  // the owner whose original token was captured before pool restoration.
  const token = htmlTokens?.get((decoded.data as z.infer<typeof single>).webPrograms[key]![0].program.nativeData)
  return { html: native.html, token, body: decoded.body, poolSpan: decoded.poolSpan, key, native, course, references, designSize }
}

// Keep the original player, resource pool and signature intact. Its only
// editable document lives in a JSON string, not in the outer DOM.
// Selection, draft reconciliation and submission often read the same
// container in succession. Do not keep its media alive after the edit.
let recent: WeakRef<{ source: string; frame: ReturnType<typeof locateNativeFrame> }> | undefined
export function nativeFrameSource(source: string) {
  if (!source.includes('course-data')) return
  const prior = recent?.deref()
  if (prior?.source === source) return prior.frame
  const frame = locateNativeFrame(source)
  recent = new WeakRef({ source, frame })
  return frame
}

const encode = (value: string) => JSON.stringify(value).replace(/</g, '\\u003c')

function uniqueLiteral(raw: string, literal: string) {
  const index = raw.indexOf(literal)
  return index >= 0 && raw.indexOf(literal, index + 1) < 0 ? index : -1
}

function nativeAt(source: string, html: string, key: string, start: number, end: number,
  body?: { start: number; end: number }) {
  return {
    html, key, start, end, encode,
    replace(next: string): string {
      const literal = encode(next)
      const updated = source.slice(0, start) + literal + source.slice(end)
      // Only the native string changed. Keep its position when it remains the
      // sole match in the unpooled container. Other revisions take the normal path.
      if (body && isHtmlDocument(next)) {
        const span = { start: body.start, end: body.end + updated.length - source.length }
        if (uniqueLiteral(updated.slice(span.start, span.end), literal) === start - span.start) {
          const frame = nativeAt(updated, next, key, start, start + literal.length, span)
          recent = new WeakRef({ source: updated, frame })
        }
      }
      return updated
    },
  }
}

function locateNativeFrame(source: string) {
  const page = singleNativeSource(source, new WeakMap())
  // When the pool contributes to the HTML itself there is no single
  // replacement span. A copy elsewhere must never become the edit target.
  if (!page?.token || page.token.value !== page.html) return
  const { html, body, token: { literal } } = page
  const index = uniqueLiteral(source.slice(body.span.start, body.span.end), literal)
  if (index < 0) return
  const start = body.span.start + index
  return nativeAt(source, html, page.key, start, start + literal.length, page.poolSpan ? undefined : body.span)
}
