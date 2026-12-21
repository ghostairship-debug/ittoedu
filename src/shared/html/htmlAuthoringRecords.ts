import type { ComponentAuthorRecord } from '../contracts/component-platform/runtime'
import { componentAuthorRecordsSchema } from '../contracts/component-platform/schema'
import { domAuthoringFactorySource } from '../../components/web/authoringDom'
import { createNestedDomAuthoring } from '../../components/web/nestedAuthoringDom'
import { createAuthoringFrameGeometry } from '../../components/web/authoringFrame'
import { decorateHtmlFrameAuthoring, htmlFrameAuthoringBootstrapSource, type HtmlFrameSources } from './htmlFrameAuthoring'
import { indexHtmlElements, parseHtmlStartTag, scanHtmlSource, type HtmlSourceToken } from './htmlSourceScanner'
import { createHtmlSourceLocator } from './htmlSourceLocator'
import { boundTextOrigin, markTextOrigins, textOriginRegions } from './htmlTextOrigin'
import { htmlImageLayoutSource } from './htmlInlineImageStyle'

export const HTML_AUTHORING_DATA_ID = 'cw-html-authoring-records'
export const HTML_AUTHORING_CONSUMER_ID = 'cw-html-authoring-consumer'
export { atTextRevision } from '../../components/web/authoringDom'
export type HtmlAuthoringRecords = Record<string, ComponentAuthorRecord>

function softwareRegions(source: string, tokens?: () => readonly HtmlSourceToken[]) {
  if (!source.includes(HTML_AUTHORING_DATA_ID) && !source.includes(HTML_AUTHORING_CONSUMER_ID) && !source.includes('cw-html-frame-bootstrap')) return []
  return indexHtmlElements(source, tokens?.() ?? scanHtmlSource(source).tokens).elements.filter(element =>
    element.endTag && (element.name === 'script' && [HTML_AUTHORING_DATA_ID, HTML_AUTHORING_CONSUMER_ID, 'cw-html-frame-bootstrap'].includes(element.id ?? '')
      || element.name === 'style' && element.id === HTML_AUTHORING_CONSUMER_ID))
}

function authoringData(source: string, allRegions = softwareRegions(source)) {
  const regions = allRegions.filter(element => element.id === HTML_AUTHORING_DATA_ID)
  if (regions.length === 0) return undefined
  if (regions.length !== 1) throw new Error('HTML 作者数据区重复，请在源码中保留一份。')
  const region = regions[0]!
  return JSON.parse(source.slice(region.content.start, region.content.end))
}

export const isHtmlJsonType = (type?: string) => /^application\/(?:ld\+)?json$/i.test((type ?? '').trim())

// An imported page can already use our id for unrelated JSON. Keep it in the
// page. Writers still check the occupied id before installing a new wrapper.
function standaloneProgramData(source: string, regions: ReturnType<typeof softwareRegions>) {
  const region = regions[0]
  if (regions.length !== 1 || region?.id !== HTML_AUTHORING_DATA_ID) return false
  const type = parseHtmlStartTag(source, region.startTag.start)?.attributes.find(attr => attr.name === 'type')
  if (!isHtmlJsonType(type?.decodedValue)) return false
  try {
    const value = authoringData(source, regions)
    return !value || typeof value !== 'object' || !('records' in value || 'sources' in value)
  } catch { return false } // Keep the existing diagnostic for damaged records.
}

// The paragraph solver runs independently and does not own any JSON on the page.
function readableRegions(source: string, tokens?: () => readonly HtmlSourceToken[]) {
  const regions = softwareRegions(source, tokens)
  if (!regions.some(region => region.id === HTML_AUTHORING_DATA_ID)) return regions
  const paired = regions.filter(r => r.id !== HTML_AUTHORING_CONSUMER_ID || r.name !== 'script'
    || !parseHtmlStartTag(source, r.startTag.start)?.attributes.some(a => a.name === 'data-cw-layout-only'))
  return standaloneProgramData(source, paired) ? regions.filter(r => r.id !== HTML_AUTHORING_DATA_ID) : regions
}

function recordsFromData(value: ReturnType<typeof JSON.parse>): HtmlAuthoringRecords {
  if (value === undefined) return {}
  if (value?.version !== 1 || !value.records || typeof value.records !== 'object' || Array.isArray(value.records)) {
    throw new Error('HTML 作者数据区格式不完整；原数据保留。')
  }
  return componentAuthorRecordsSchema.parse(value.records)
}

function sourcesFromData(value: ReturnType<typeof JSON.parse>): HtmlFrameSources {
  const sources = value?.sources
  if (!sources) return {}
  if (typeof sources !== 'object' || Array.isArray(sources) || Object.values(sources).some(source => !source || typeof source !== 'object'
    || typeof (source as { html?: unknown }).html !== 'string' || typeof (source as { base?: unknown }).base !== 'string')) throw new Error('HTML 子页面源数据格式不完整；原数据保留。')
  return sources
}

// A saved revision is recoverable data, not permission to project onto
// another program. Recheck its source when importing or preparing playback.
function currentRecords(records: HtmlAuthoringRecords, source: () => string) {
  for (const record of Object.values(records)) {
    // A standalone page keeps the displayed text, never a live GLX asset reference.
    delete record.workbookField
    const { binding } = record
    if (!binding.textVersion) continue
    const field = binding.textRevision && boundTextOrigin(source(), record, binding.textRevision.baseline)
    if (field?.version !== binding.textVersion) delete binding.textVersion
  }
  return records
}

export interface HtmlAuthoringAnalysis {
  readonly source: string
  readonly authoringRecords: HtmlAuthoringRecords
  readonly frameSources: HtmlFrameSources
}

/** A caller-owned pure analysis; no global cache or document/runtime state. */
export function analyzeHtmlAuthoringRecords(source: string, tokens?: () => readonly HtmlSourceToken[]):
  HtmlAuthoringAnalysis & { readonly offsetStyle: boolean; readonly omitted: readonly { start: number; end: number }[] } {
  const regions = readableRegions(source, tokens)
  const omitted = [...regions.map(r => r.full), ...textOriginRegions(source)].sort((a, b) => a.start - b.start)
  let parsed = false, value: ReturnType<typeof JSON.parse>, clean: string | undefined
  let records: HtmlAuthoringRecords | undefined, sources: HtmlFrameSources | undefined
  const data = () => { if (!parsed) { value = authoringData(source, regions); parsed = true }; return value }
  return {
    offsetStyle: regions.some(region => region.name === 'style' && region.id === HTML_AUTHORING_CONSUMER_ID),
    omitted,
    get source() {
      if (clean === undefined) {
        clean = source
        for (const { start, end } of [...omitted].reverse()) {
          clean = clean.slice(0, start) + clean.slice(end)
        }
      }
      return clean
    },
    get authoringRecords() { return records ??= currentRecords(recordsFromData(data()), () => this.source) },
    get frameSources() { return sources ??= sourcesFromData(data()) },
  }
}

/** The software wrapper is source owned by the existing HTML Session, never a sidecar. */
export function readHtmlAuthoringRecords(source: string): HtmlAuthoringRecords {
  return analyzeHtmlAuthoringRecords(source).authoringRecords
}

export function readHtmlFrameSources(source: string): HtmlFrameSources {
  if (!source.includes(HTML_AUTHORING_DATA_ID)) return {}
  return analyzeHtmlAuthoringRecords(source).frameSources
}

/** The H5 component mounts its own consumer. Keep the same origins on
 * the imported nodes even though the standalone playback layer is removed. */
export function extractHtmlAuthoringRecords(source: string): HtmlAuthoringAnalysis {
  const analysis = analyzeHtmlAuthoringRecords(source)
  const { authoringRecords, frameSources } = analysis
  return { authoringRecords, frameSources, source: markTextOrigins(analysis.source, authoringRecords) }
}

// Top-level text and images with ordinary URLs use the same playback adapter.
// Frame documents, closed roots and resource resolution need the early bridge.
function pageRecordsOnly(records: HtmlAuthoringRecords, sources: HtmlFrameSources) {
  const items = Object.values(records)
  return !Object.keys(sources).length && items.length > 0 && items.every(({ kind, binding, overrides, scope }) =>
    (kind === 'text' || kind === 'image' && !binding.baseline.startsWith('cw-resource:'))
    && !overrides.inlineImage && !overrides.src && !scope?.['html:frame'] && !scope?.['html:sources']
    && !binding.path.some(step => step.tag === '#shadow-root')
    && !binding.context?.some(item => item.path.some(step => step.tag === '#shadow-root')))
}

function authoringConsumerSource(mode: 'shared' | 'standalone' | 'page'): string {
  const factory = mode === 'shared' ? 'bridge.domFactory' : domAuthoringFactorySource(false, mode === 'page' ? 'playback' : 'edit')
  const load = `const w=window;const data=JSON.parse(document.getElementById('${HTML_AUTHORING_DATA_ID}').textContent);w.__cwHtmlAuthoringConsumer?.dispose();w.__cwHtmlAuthoringRecords=data.records;`
  if (mode === 'page') return load + `w.__cwHtmlAuthoringConsumer=(${factory})(document.documentElement,{records:()=>w.__cwHtmlAuthoringRecords,imageLayout,inlineGraphics:'frame'});`
  return load + `const bridge=w.__cwHtmlFrameAuthoring;bridge?.setRecords(data.records);bridge?.setSources(data.sources??{});w.__cwHtmlAuthoringConsumer=(${createNestedDomAuthoring.toString()})(document.documentElement,${factory},{records:()=>w.__cwHtmlAuthoringRecords,imageLayout,inlineGraphics:'frame',shadowRoot:host=>bridge?.shadowRoot(host),resourceReference:value=>bridge?.resourceReference(value),resolveResource:value=>bridge?.resolveResource(value),matchesResource:(value,live)=>bridge?.matchesResource(value,live)??false},(${createAuthoringFrameGeometry.toString()}));`
}

const needsImageLayout = (records: HtmlAuthoringRecords) =>
  Object.values(records).some(record => record.overrides.inlineImage?.side === 'both')

function paragraphLayoutSource(tokens: readonly HtmlSourceToken[], consumer = '', dynamic = false): string {
  const placed = tokens.some(token => token.kind === 'start-tag' && token.name === 'img' &&
    token.attributes?.some(a => a.name === 'style' && a.decodedValue?.includes('--flow-bilateral')))
  if (!placed && !consumer) return ''
  const mount = placed ? `for(const img of document.querySelectorAll('p>img[style*="--flow-bilateral"]:not([data-cw-inline-image])'))imageLayout.mount(img);` : ''
  return `((imageLayout)=>{${consumer}${mount}})(${placed || dynamic ? htmlImageLayoutSource() : 'undefined'});`
    .replace(/<\/script/gi, '<\\/script')
}

function pagePlayback(tokens: readonly HtmlSourceToken[], consumer = '') {
  const script = paragraphLayoutSource(tokens, consumer)
  return script ? `<script id="${HTML_AUTHORING_CONSUMER_ID}"${consumer ? '' : ' data-cw-layout-only'}>${script}</script>` : ''
}

/** Static image placement needs only layout, not a new authoring record or an
 * extra frame bridge. Use the same removable consumer as other HTML edits. */
export function updateHtmlParagraphLayout(source: string) {
  if (!source.includes('--flow-bilateral')) return source
  const tokens = scanHtmlSource(source).tokens
  const regions = readableRegions(source, () => tokens)
  const existing = regions.find(r => r.id === HTML_AUTHORING_CONSUMER_ID)
  if (existing && regions.some(r => r.id === HTML_AUTHORING_DATA_ID)) return refreshHtmlAuthoringConsumer(source, () => tokens)
  const wrapper = pagePlayback(tokens)
  const end = tokens.findLast(token => token.kind === 'end-tag' && token.name === 'body')
  const at = existing?.full.start ?? end?.span.start ?? source.length
  return source.slice(0, at) + wrapper + source.slice(existing?.full.end ?? at)
}

/** A page can clone its source anchor. Follow just the unique live text
 * and add the delta to the browser's current translate, including redraws. */
function mountAnchoredOffsets(records: HtmlAuthoringRecords) {
  const active = new Map<string, Animation>()
  const update = () => {
    for (const [key, { binding, overrides }] of Object.entries(records)) {
      const prior = active.get(key)
      const previous = (prior?.effect as KeyframeEffect | undefined)?.target
      // A mounted button can replace its caption. For clones, keep
      // the original text check before testing uniqueness.
      const nodes = Array.from(document.querySelectorAll('[data-cw-author-key="' + CSS.escape(key) + '"]'))
        .filter(el => el.localName === binding.path.at(-1)!.tag && (
          overrides.geometry?.control && el === previous ||
          Array.from(el.childNodes).filter(n => n.nodeType === 3)[binding.textIndex ?? 0]?.nodeValue === binding.baseline))
      const element = nodes.length === 1 ? nodes[0] : undefined
      if (element === previous) continue
      prior?.cancel()
      active.delete(key)
      if (element) {
        const { translateX = 0, translateY = 0 } = overrides.geometry!
        const delta = { translate: translateX + 'px ' + translateY + 'px' }
        active.set(key, element.animate([delta, delta], { composite: 'add', fill: 'both', duration: 0 }))
      }
    }
  }
  update()
  new MutationObserver(update).observe(document, {
    subtree: true, childList: true, characterData: true, attributeFilter: ['data-cw-author-key'],
  })
}

function translationLayer(source: string, records: HtmlAuthoringRecords, tokens: () => readonly HtmlSourceToken[]) {
  const locator = createHtmlSourceLocator(source)
  const rules: string[] = []
  for (const [key, record] of Object.entries(records)) {
    const { geometry } = record.overrides
    const target = record.binding.path.at(-1)
    const anchor = target?.attributes?.['data-cw-author-key']
    // Nested labels move a surrounding control. Keep the DOM adapter
    // for those, and for placements that depend on further path selectors.
    if (geometry?.control && (target?.tag !== 'button' ||
      record.binding.path.some(step => Object.keys(step.attributes ?? {}).some(name => name !== 'data-cw-author-key')))) return
    if (!geometry || record.kind !== 'text' || !anchor || anchor !== key || !/^[\w-]+$/.test(anchor)
      || Object.keys(record.overrides).some(k => k !== 'geometry')
      || Object.keys(geometry).some(k => k !== 'translateX' && k !== 'translateY' && k !== 'control')
      || record.binding.jsxLiteral || record.binding.textSlot || record.binding.context || Object.keys(record.scope ?? {}).length
      || !locator.locateAuthorRecord(record, key)) return
    rules.push(`[data-cw-author-key="${anchor}"]{translate:${geometry.translateX ?? 0}px ${geometry.translateY ?? 0}px}`)
  }
  if (!rules.length || source.includes('--flow-bilateral')) return
  // Pure markup needs only CSS. A program may redraw the target or
  // change its base style. Leave that composition to the browser.
  const dynamic = tokens().some(token =>
    token.kind === 'start-tag' && (token.name === 'script'
      || token.name === 'link' && token.attributes?.some(a => a.name === 'rel' && /stylesheet/i.test(a.decodedValue ?? ''))
      || token.attributes?.some(a => a.name.startsWith('on') || a.name === 'style' && /\btranslate\s*:/i.test(a.decodedValue ?? '')))
    || token.rawKind === 'style' && /\btranslate\s*:|@import\b/i.test(source.slice(token.span.start, token.span.end)))
  return dynamic
    ? `<script id="${HTML_AUTHORING_CONSUMER_ID}">(${mountAnchoredOffsets.toString()})(JSON.parse(document.getElementById('${HTML_AUTHORING_DATA_ID}').textContent).records)</script>`
    : `<style id="${HTML_AUTHORING_CONSUMER_ID}">${rules.join('\n')}</style>`
}

/** A saved consumer can expose today's API but still replay older binding rules.
 * Refresh its body in the served copy, keeping the source session and records intact. */
export function refreshHtmlAuthoringConsumer(source: string, tokens?: () => readonly HtmlSourceToken[], options?: { editing: boolean }): string {
  if (!source.includes(HTML_AUTHORING_CONSUMER_ID) || !source.includes(HTML_AUTHORING_DATA_ID)) return source
  const regions = readableRegions(source, tokens)
  const consumer = regions.find(region => region.id === HTML_AUTHORING_CONSUMER_ID)
  if (!consumer || !regions.some(region => region.id === HTML_AUTHORING_DATA_ID)) return source
  const data = authoringData(source, regions)
  const records = recordsFromData(data)
  if (Object.values(records).some(record => record.binding.textVersion)) {
    const checked = readHtmlAuthoringRecords(source)
    if (Object.keys(records).some(key => records[key]!.binding.textVersion !== checked[key]?.binding.textVersion))
      return patchHtmlAuthoringRecords(source, checked, { tokens })
  }
  // Reconsider legacy offsets and newly added stylesheet dependencies at
  // export. Reuse the save path so stale runtimes are replaced as a unit.
  if (!options?.editing && (consumer.name === 'style' || pageRecordsOnly(records, sourcesFromData(data)) || Object.values(records).some(record =>
    record.overrides.geometry && record.binding.path.at(-1)?.attributes?.['data-cw-author-key'])))
    return patchHtmlAuthoringRecords(source, records, { tokens })
  const { start, end } = consumer.content
  const bootstrap = regions.find(region => region.id === 'cw-html-frame-bootstrap' && region.full.end <= consumer.full.start)
  // The preview can gain its first centred image without reloading the page.
  // Saved files carry the solver only while an image actually uses it.
  const dynamic = options?.editing || needsImageLayout(records)
  const current = paragraphLayoutSource(source.includes('--flow-bilateral') ? tokens?.() ?? scanHtmlSource(source).tokens : [],
    authoringConsumerSource(bootstrap ? 'shared' : 'standalone'), dynamic)
  const updated = consumer.name === 'style'
    ? source.slice(0, consumer.full.start) + '<script id="' + HTML_AUTHORING_CONSUMER_ID + '">' + current + '</script>' + source.slice(consumer.full.end)
    : source.slice(start, end) === current ? source : source.slice(0, start) + current + source.slice(end)
  // Upgrade the installed bridge in place. Its tag and position precede the
  // consumer, so it can supply the same adapter even on a previous release.
  if (!bootstrap) return updated
  const bridge = htmlFrameAuthoringBootstrapSource()
  const { start: from, end: to } = bootstrap.content
  return source.slice(from, to) === bridge ? updated : updated.slice(0, from) + bridge + updated.slice(to)
}

export function patchHtmlAuthoringRecords(source: string, records: HtmlAuthoringRecords, options: { sources?: HtmlFrameSources; tokens?: () => readonly HtmlSourceToken[] } = {},
  changes?: Array<{ from: number; to: number; inserted: number }>): string {
  // The caller may already have scanned this immutable source. Keep those
  // lexical facts local to the operation, including validation of old data.
  let scanned: readonly HtmlSourceToken[] | undefined
  const tokens = options.tokens ?? (() => scanned ??= scanHtmlSource(source).tokens)
  const regions = softwareRegions(source, tokens), previous = authoringData(source, regions)
  recordsFromData(previous)
  const sources = { ...sourcesFromData(previous), ...options.sources }
  let clean = source
  const omitted = [...regions.map(r => r.full), ...textOriginRegions(source)]
  for (const { start, end } of omitted.sort((a, b) => b.start - a.start)) {
    clean = clean.slice(0, start) + clean.slice(end)
    changes?.push({ from: start, to: end, inserted: 0 })
  }
  records = currentRecords(componentAuthorRecordsSchema.parse(records), () => clean)
  clean = markTextOrigins(clean, records, changes)
  const json = JSON.stringify({ version: 1, records, ...(Object.keys(sources).length ? { sources } : {}) }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  let cleanScan: readonly HtmlSourceToken[] | undefined
  const cleanTokens = clean !== source ? () => cleanScan ??= scanHtmlSource(clean).tokens : tokens
  const data = `<script id="${HTML_AUTHORING_DATA_ID}" type="application/json">${json}</script>`
  const translation = !Object.keys(sources).length && translationLayer(clean, records, cleanTokens)
  if (translation || pageRecordsOnly(records, sources)) {
    const at = cleanTokens().findLast(t => t.kind === 'end-tag' && t.name === 'body')?.span.start ?? clean.length
    // A source rewrite can absorb the last override. Keep the binding for the
    // next edit without installing a DOM observer in the delivered page.
    const active = Object.values(records).some(record => Object.keys(record.overrides).length)
    const layer = data + (translation || pagePlayback(cleanTokens(), active ? authoringConsumerSource('page') : ''))
    changes?.push({ from: at, to: at, inserted: layer.length })
    return clean.slice(0, at) + layer + clean.slice(at)
  }
  let decorated = decorateHtmlFrameAuthoring(clean, undefined, { sources }, changes, cleanTokens())
  const decoratedTokens = scanHtmlSource(decorated).tokens
  const bootstrap = softwareRegions(decorated, () => decoratedTokens).find(region => region.id === 'cw-html-frame-bootstrap')!
  const bodyClose = decoratedTokens.filter(token => token.kind === 'end-tag' && token.name === 'body').at(-1)
  decorated = decorated.slice(0, bootstrap.full.start) + data + decorated.slice(bootstrap.full.start)
  changes?.push({ from: bootstrap.full.start, to: bootstrap.full.start, inserted: data.length })
  const wrapper = `<script id="${HTML_AUTHORING_CONSUMER_ID}">${paragraphLayoutSource(decoratedTokens, authoringConsumerSource('shared'), needsImageLayout(records))}</script>`
  const at = bodyClose ? bodyClose.span.start + (bodyClose.span.start >= bootstrap.full.start ? data.length : 0) : decorated.length
  changes?.push({ from: at, to: at, inserted: wrapper.length })
  return decorated.slice(0, at) + wrapper + decorated.slice(at)
}
