import { componentAuthorRecordsSchema, type ComponentAuthorGeometry, type ComponentAuthorRecord, type DragBasis } from './preview/contracts'
import { equalComponentValue } from '../componentValue'
import { runProperties, styleHtmlRun } from './htmlTextRunStyle'
import { authorSpotIsSvgText } from './inlineGraphic'
import { liveImage, liveLiteral } from './liveLiteral'
import { atTextRevision } from './preview/authoringDom'
import type { HtmlFrameSources } from './htmlFrameAuthoring'
import { applyHtmlSourceEdit } from './htmlSourceEdits'
import type { HtmlSourceEditLeafCommand } from './sourceEditCommands'
import { escapeHtmlAttribute, escapeHtmlText } from './htmlSourceEscaping'
import { overwrittenText } from './v2/documentWrites'
import { legacyRuleScript } from './v2/legacyReplay'
import { proveHitTransformChain, dragStylePatch, visualTranslation, rotatedCss, scaledCss } from './v2/dragHitSync'
import { htmlImageLayoutSource, htmlInlineImageStyle } from './htmlInlineImageStyle'
import { writeTemplateStringSource } from './v2/templateStringSourceMap'
import { constantParagraph, programTextLookup, replaceProgramText } from './programTextBindings'
import { indexHtmlElements, parseHtmlStartTag, scanHtmlSource, type HtmlSourceToken } from './htmlSourceScanner'
import { createHtmlSourceLocator, locateInlineFrame } from './htmlSourceLocator'
import { boundTextOrigin, textOriginRegions } from './htmlTextOrigin'

export const HTML_AUTHORING_DATA_ID = 'cw-html-authoring-records'
export const HTML_AUTHORING_CONSUMER_ID = 'cw-html-authoring-consumer'
export const HTML_IMAGE_LAYOUT_ID = 'cw-paragraph-image-layout'
export { atTextRevision } from './preview/authoringDom'
export type HtmlAuthoringRecords = Record<string, ComponentAuthorRecord>
export class UnresolvedHtmlAuthoringEdit extends Error {
  constructor(message: string, readonly authorKey?: string) { super(message) }
}

function softwareRegions(source: string, tokens?: () => readonly HtmlSourceToken[]) {
  // Editor views already index this revision. Check actual tags there instead
  // of scanning the entire embedded media pool for each software marker.
  if (!tokens && !source.includes(HTML_AUTHORING_DATA_ID) && !source.includes(HTML_AUTHORING_CONSUMER_ID) && !source.includes(HTML_IMAGE_LAYOUT_ID) && !source.includes('cw-html-frame-bootstrap') && !source.includes('__cwPageTextOverrides')) return []
  return indexHtmlElements(source, tokens?.() ?? scanHtmlSource(source).tokens).elements.filter(element =>
    element.endTag && (element.name === 'script' && [HTML_AUTHORING_DATA_ID, HTML_AUTHORING_CONSUMER_ID, HTML_IMAGE_LAYOUT_ID, 'cw-html-frame-bootstrap'].includes(element.id ?? '')
      || element.name === 'script' && !element.id && legacyRuleScript.test(source.slice(element.content.start, element.content.end))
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
  const paired = regions.filter(r => r.id !== HTML_IMAGE_LAYOUT_ID && (r.id !== HTML_AUTHORING_CONSUMER_ID || r.name !== 'script'
    || !parseHtmlStartTag(source, r.startTag.start)?.attributes.some(a => a.name === 'data-cw-layout-only')))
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
  HtmlAuthoringAnalysis & { readonly offsetStyle: boolean; readonly omitted: readonly { start: number; end: number }[]
    legacyData(keep?: ReadonlySet<string>): { start: number; end: number; text: string } | undefined } {
  const regions = readableRegions(source, tokens)
  // Only a legacy record block owns text markers. Reuse the tag check above
  // so an example string neither claims user comments nor triggers a full scan.
  const origins = regions.some(region => region.id === HTML_AUTHORING_DATA_ID) ? textOriginRegions(source) : []
  const omitted = [...regions.map(r => r.full), ...origins].sort((a, b) => a.start - b.start)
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
    // Carry only existing v1 data, including any original child sources. Do
    // not serialize normalized records or revive the old executable consumer.
    legacyData(keep) {
      const block = regions.find(region => region.id === HTML_AUTHORING_DATA_ID)
      if (!block) return
      const original = data()
      if (!keep || keep.size === Object.keys(original.records).length)
        return { ...block.full, text: source.slice(block.full.start, block.full.end) }
      const records = Object.fromEntries(Object.entries(original.records).filter(([key]) => keep.has(key)))
      const json = JSON.stringify({ ...original, records }).replaceAll('<', '\\u003c')
      return { ...block.full, text: source.slice(block.full.start, block.content.start) + json + source.slice(block.content.end, block.full.end) }
    },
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

/** Old records are readable for recovery. Import always gets authored source,
 * never an instrumented JS producer or a saved DOM consumer. */
export function extractHtmlAuthoringRecords(source: string): HtmlAuthoringAnalysis {
  const { authoringRecords, frameSources, source: clean } = analyzeHtmlAuthoringRecords(source)
  return { authoringRecords, frameSources, source: cleanNestedFrames(clean, [], true) }
}

type Change = { from: number; to: number; inserted: number }

type Illustration = NonNullable<ComponentAuthorRecord['overrides']['inlineImage']>
function inlineMarkup({ src, alt, width, side, free }: Illustration) {
  const styles: Record<string, string> = free
    ? { position: 'absolute', left: free.x + 'px', top: free.y + 'px', height: 'auto', 'max-width': '42%', margin: '0' }
    : htmlInlineImageStyle(side)
  const css = Object.entries(styles).map(([name, value]) => name + ':' + value).join(';')
  return '<img src="' + escapeHtmlAttribute(src, '"') + '" alt="' + escapeHtmlAttribute(alt, '"')
    + '" width="' + width + '" style="' + css + '">'
}

function illustrateProgramParagraph(source: string, binding: ComponentAuthorRecord['binding'], illustration: Illustration) {
  const target = constantParagraph(source, binding)
  if (!target) return
  const { start, end } = target
  const image = inlineMarkup(illustration)
  const group = '<figure style="margin:0;position:relative;display:flow-root">'
  const parent = binding.path.at(-2)
  if (parent?.tag === 'figure') {
    const from = source.lastIndexOf(group, start)
    if (from >= 0 && source.startsWith('</figure>', end)) {
      const at = from + group.length, old = parseHtmlStartTag(source, at)
      if (old?.name === 'img' && old.end === start && old.attributes.some(a => a.name === 'src' && a.decodedValue === illustration.src))
        return { source: source.slice(0, at) + image + source.slice(start), changes: [{ from: at, to: start, inserted: image.length }] }
    }
    return
  }
  const prefix = group + image, suffix = '</figure>'
  const next = source.slice(0, start) + prefix + source.slice(start, end) + suffix + source.slice(end)
  const leaf = binding.path.at(-1)!
  const path = [...binding.path.slice(0, -1), { tag: 'figure', index: leaf.index }, { ...leaf, index: 1 }]
  if (constantParagraph(next, { ...binding, path })?.start !== start + prefix.length) return
  return { source: next, changes: [{ from: end, to: end, inserted: suffix.length }, { from: start, to: start, inserted: prefix.length }] }
}

/** A gesture describes motion about the frame's top left. CSS applies
 * scale/rotate about the element's own origin, including after a resize. */
export function cssGestureTranslation(geometry: ComponentAuthorGeometry, basis?: DragBasis) {
  const { translateX, translateY, scaleX, scaleY, rotation, fractionX, fractionY } = geometry
  let dx = (translateX ?? 0) + (fractionX ?? 0) * (basis?.width ?? 0)
  let dy = (translateY ?? 0) + (fractionY ?? 0) * (basis?.height ?? 0)
  const linear = basis?.linear
  if (linear && (rotation !== undefined || scaleX !== undefined || scaleY !== undefined)) {
    const radians = (rotation ?? 0) * Math.PI / 180
    const x = linear.originX * (scaleX ?? 1), y = linear.originY * (scaleY ?? scaleX ?? 1)
    dx += Math.cos(radians) * x - Math.sin(radians) * y - linear.originX
    dy += Math.sin(radians) * x + Math.cos(radians) * y - linear.originY
    if (Math.abs(dx) < 1e-6) dx = 0
    if (Math.abs(dy) < 1e-6) dy = 0
  }
  return { dx, dy }
}

/** Consume an old edit request at its proven source, or leave it to the
 * caller as an unresolved draft. Never seek the same caption elsewhere. */
export function materializeHtmlAuthoringRecord(source: string, key: string, record: ComponentAuthorRecord, css = '', basis?: DragBasis):
  { source: string; changes: Change[] } | undefined {
  const { binding, overrides, kind } = record
  const { text, style, geometry, src, inlineImage } = overrides
  if (!Object.keys(overrides).length) return binding.textRevision?.text === undefined ? { source, changes: [] } : undefined
  const frame = record.scope?.['html:frame']
  if (frame) {
    const match = locateInlineFrame(source, frame)
    if (!match?.attribute.valueSpan || !match.attribute.decodedValue) return
    const { valueSpan, quote, decodedValue } = match.attribute
    const scope = { ...record.scope }
    if (match.child) scope['html:frame'] = match.child
    else delete scope['html:frame']
    delete scope['html:sources']
    const html = patchHtmlAuthoringRecords(decodedValue, { ...readHtmlAuthoringRecords(decodedValue), [key]: { ...record, scope } },
      { drag: basis && { key, basis } })
    const escaped = quote ? escapeHtmlAttribute(html, quote) : '"' + escapeHtmlAttribute(html, '"') + '"'
    const { start, end } = valueSpan
    return { source: source.slice(0, start) + escaped + source.slice(end),
      changes: [{ from: start, to: end, inserted: escaped.length }] }
  }
  const leaf = binding.path.at(-1)
  if (!leaf || binding.jsxLiteral || binding.textSlot || binding.context || binding.imageSource?.unresolved ||
    binding.textRevision || Object.keys(record.scope ?? {}).some(name => !name.startsWith('dom:'))) return
  const located = createHtmlSourceLocator(source).locateAuthorRecord(record, key)
  if (binding.textOrigin || (!located && kind === 'text' && text !== undefined && !binding.textIndex &&
    !Object.keys(record.scope ?? {}).length && boundTextOrigin(source, record, binding.baseline))) {
    // Require the observed sink and the non-repeated template mapper to
    // independently resolve the same literal. An iterator cannot edit a row.
    if (kind !== 'text' || text === undefined || Object.keys(overrides).length !== 1) return
    const edited = writeTemplateStringSource(source, { tag: leaf.tag, rawText: binding.baseline }, text, record)
    if (edited.status !== 'applied' || edited.kind === 'html-text') return
    return { source: edited.source, changes: [{ from: edited.start, to: edited.end,
      inserted: edited.end - edited.start + edited.source.length - source.length }] }
  }
  if (kind === 'text' && leaf.tag === 'p' && inlineImage && !Object.keys(record.scope ?? {}).length &&
    Object.keys(overrides).length === 1 && !located) return illustrateProgramParagraph(source, binding, inlineImage)
  if (kind === 'text' && text !== undefined && !binding.textIndex && !Object.keys(record.scope ?? {}).length && Object.keys(overrides).length === 1 &&
    (!located || located.valueSpan && overwrittenText(source, located.valueSpan.start))) {
    const hit = programTextLookup(source, [])({ rawText: binding.baseline,
      domPath: binding.path.map(({ tag, index }) => ({ name: tag, index })) })
    if (hit && hit.literal !== undefined && hit.range && !hit.identity) {
      const next = replaceProgramText(hit, text)
      if (next === undefined) return
      const { from, to } = hit.range
      return { source: next, changes: [{ from, to, inserted: to - from + next.length - source.length }] }
    }
  }
  if (!located || !equalComponentValue(located.scope, record.scope ?? {}) || located.path.at(-1)?.tag !== leaf.tag) return
  const anchor = leaf.attributes?.['data-cw-author-key']
  if (anchor && anchor !== located.path.at(-1)?.attributes?.['data-cw-author-key']) return
  const target = { kind: 'element' as const, from: located.elementSpan.start, to: located.elementSpan.end }
  const commands: HtmlSourceEditLeafCommand[] = []
  if (text !== undefined) {
    if (kind !== 'text' || !located.valueSpan || overwrittenText(source, located.valueSpan.start)) return
    if (located.valueSpan.start === located.valueSpan.end && Object.keys(overrides).length === 1) {
      const at = located.valueSpan.start, value = escapeHtmlText(text)
      return { source: source.slice(0, at) + value + source.slice(at), changes: [{ from: at, to: at, inserted: value.length }] }
    }
    commands.push({ type: 'text', target: { kind: 'text', from: located.valueSpan.start, to: located.valueSpan.end }, text })
  }
  const patch = { ...style }
  // A paragraph may expose several directly editable text nodes. Font and
  // paint changes belong to the selected run, while alignment, line spacing
  // and box properties still belong to the element.
  const run: Record<string, string> = {}
  if (located.hasTextSiblings) {
    for (const [name, value] of Object.entries(patch)) if (runProperties.has(name)) {
      run[name] = value
      delete patch[name]
    }
  }
  if (inlineImage) {
    if (leaf.tag !== 'p' || kind !== 'text' || inlineImage.free || !located.valueSpan ||
      overwrittenText(source, located.valueSpan.start)) return
    patch.display = 'flow-root'
  }
  if (geometry) {
    const { width, height, scaleX, scaleY, rotation, control, fractionX, fractionY } = geometry
    if (fractionX !== undefined && !basis?.width || fractionY !== undefined && !basis?.height) return
    const box = located.geometryBox?.span ?? located.elementSpan
    const path = located.geometryBox?.path ?? located.path
    const position: Record<string, string> = box.start === target.from ? patch : {}
    const tag = parseHtmlStartTag(source, box.start)
    const interactive = control || /^(a|button|input|select|textarea|summary|canvas|g)$/.test(tag?.name ?? '')
      || tag?.attributes.some(a => a.name === 'onclick' || a.name === 'role' && a.decodedValue === 'button')
    const selector = path.map(step => step.tag + ':nth-child(' + (step.index + 1) + ')').join(' > ')
    const options = { computedTranslate: basis?.computedTranslate }
    const proof = interactive ? proveHitTransformChain(source, selector, options) : visualTranslation(source, box.start, options)
    if (!proof?.provable || proof.start !== box.start) return
    if (proof.inlineBox) position.display = 'inline-block'
    const { dx, dy } = cssGestureTranslation(geometry, basis)
    const linear = basis?.linear
    if (dx || dy) {
      const moved = dragStylePatch(proof, dx, dy, basis)
      if (moved.translate && (position.translate || /\btranslate\s*:/i.test(css))) return
      Object.assign(position, moved)
    }
    if (scaleX !== undefined || scaleY !== undefined) {
      if (position.scale || !linear && (proof.cssTransform.scale || /\bscale\s*:/i.test(css))) return
      position.scale = scaledCss(proof, linear ?? { scaleX: 1, scaleY: 1 }, scaleX ?? 1, scaleY ?? scaleX ?? 1)
    }
    if (rotation !== undefined) {
      if (position.rotate || !linear && (proof.cssTransform.rotate || /\brotate\s*:/i.test(css))) return
      position.rotate = rotatedCss(proof, linear?.rotation ?? 0, rotation)
    }
    if (width !== undefined) position.width = width + 'px' + (proof.cssTransform.width?.important ? ' !important' : '')
    if (height !== undefined) position.height = height + 'px' + (proof.cssTransform.height?.important ? ' !important' : '')
    if (position !== patch) commands.push({ type: 'style', target: { kind: 'element', from: box.start, to: box.end }, patch: position })
  }
  if (Object.keys(patch).length) commands.push({ type: 'style', target, patch })
  if (src !== undefined && (kind !== 'image' || leaf.tag !== 'img' || located.path.some(step => step.tag === 'picture'))) return
  const attributes: Record<string, string | null> = {}
  if (src !== undefined) { attributes.src = src; attributes.srcset = null }
  if (anchor === key) attributes['data-cw-author-key'] = null
  if (Object.keys(attributes).length) commands.push({ type: 'attributes', target, patch: attributes })
  const edited = applyHtmlSourceEdit(source, { type: 'batch', commands })
  if (!edited.ok) return
  if (located.valueSpan && Object.keys(run).length) {
    // Keep the original encoding and line endings, even when a text edit or
    // paragraph style changed offsets in the same operation.
    let { start, end } = located.valueSpan
    for (const change of edited.changes) {
      const delta = change.inserted - (change.to - change.from)
      if (change.to <= start) start += delta
      if (change.to <= end) end += delta
    }
    const styled = styleHtmlRun(edited.source, { start, end }, run, authorSpotIsSvgText({ binding }))
    edited.source = styled.source
    edited.changes.push(...styled.changes)
  }
  if (!inlineImage) return edited
  const at = parseHtmlStartTag(edited.source, target.from)?.end
  if (!at) return
  const image = inlineMarkup(inlineImage)
  return { source: edited.source.slice(0, at) + image + edited.source.slice(at),
    changes: [...edited.changes, { from: at, to: at, inserted: image.length }] }
}

// Saved frame adapters decorated srcdoc recursively. Remove the software
// inside the child's own parser, preserving authored markup and references.
function cleanNestedFrames(source: string, changes: Change[], editing: boolean) {
  if (!needsAuthoringRefresh(source)) return source
  for (const tag of [...scanHtmlSource(source).tokens].reverse()) {
    if (tag.kind !== 'start-tag' || tag.name !== 'iframe') continue
    const attr = tag.attributes?.find(a => a.name === 'srcdoc')
    if (!attr?.valueSpan || !attr.decodedValue) continue
    const child = refreshHtmlAuthoringConsumer(attr.decodedValue, undefined, { editing })
    if (child === attr.decodedValue) continue
    const { start, end } = attr.valueSpan
    const next = attr.quote ? escapeHtmlAttribute(child, attr.quote) : '"' + escapeHtmlAttribute(child, '"') + '"'
    source = source.slice(0, start) + next + source.slice(end)
    changes.push({ from: start, to: end, inserted: next.length })
    // The editor adds this stamp directly before the decorated srcdoc.
    const key = tag.attributes?.find(a => a.name === 'data-cw-frame-key')
    if (key?.valueSpan && key.valueSpan.end + 2 === attr.span.start && attr.decodedValue.includes('cw-html-frame-bootstrap')) {
      source = source.slice(0, key.span.start) + source.slice(attr.span.start)
      changes.push({ from: key.span.start, to: attr.span.start, inserted: 0 })
    }
  }
  return source
}

function needsAuthoringRefresh(source: string) {
  return source.includes('cw-html-') || source.includes('__cwPageTextOverrides') ||
    source.includes('--flow-bilateral') || source.includes(HTML_IMAGE_LAYOUT_ID)
}

/** The preview agent already owns selection and gestures in memory. It
 * reads legacy JSON directly. Do not execute old consumers or rebuild them. */
export function refreshHtmlAuthoringConsumer(source: string, tokens?: () => readonly HtmlSourceToken[], options?: { editing: boolean }): string {
  if (!needsAuthoringRefresh(source)) return source
  if (options?.editing) {
    const regions = readableRegions(source, tokens)
    for (const region of regions.reverse()) if (region.id !== HTML_AUTHORING_DATA_ID && region.id !== HTML_IMAGE_LAYOUT_ID) {
      source = source.slice(0, region.full.start) + source.slice(region.full.end)
    }
    const clean = cleanNestedFrames(source, [], true)
    // Older pages bundled two-sided wrapping in the removed authoring script.
    // Keep the same paragraph layout before and after the first source edit.
    return regions.some(region => region.id === HTML_IMAGE_LAYOUT_ID) ? clean : withParagraphLayout(clean, [])
  }
  return patchHtmlAuthoringRecords(source, analyzeHtmlAuthoringRecords(source, tokens).authoringRecords, { tokens })
}

export const bilateralIssue = '居中双侧绕排依赖旧布局脚本。独立网页将单行居中显示图片，请改用左侧或右侧绕排以保留图文环绕。'

export function hasBilateralImage(source: string) {
  return source.includes('--flow-bilateral') && scanHtmlSource(source).tokens.some(tag =>
    tag.kind === 'start-tag' && (tag.name === 'img' || tag.name === 'figure') && tag.attributes?.some(attr =>
      attr.name === 'style' && /--flow-bilateral\s*:\s*1\b/.test(attr.decodedValue ?? '')))
}

// The text, image and style are the final HTML. Measure lines after layout
// and on resize, without embedding edit addresses or old document contents.
function withParagraphLayout(source: string, changes: Change[]) {
  if (!hasBilateralImage(source)) return source
  const at = scanHtmlSource(source).tokens.find(t => t.kind === 'end-tag' && (t.name === 'body' || t.name === 'html'))?.span.start ?? source.length
  // Serialized functions can reference the source launcher's keepNames helper.
  const layout = '<script id="' + HTML_IMAGE_LAYOUT_ID + '">(()=>{const __name=fn=>fn;const layout=' + htmlImageLayoutSource() +
    ';for(const item of document.querySelectorAll("p>img,.reading-anchor>figure"))layout.mount(item)})()</script>'
  changes.push({ from: at, to: at, inserted: layout.length })
  return source.slice(0, at) + layout + source.slice(at)
}

export function updateHtmlParagraphLayout(source: string) {
  return patchHtmlAuthoringRecords(source, readHtmlAuthoringRecords(source))
}

/** A frame is identified by its enclosing session. Inside it DOM paths are
 * child-local, but the preview presents images relative to the entry file. */
export function patchHtmlChildSource(frame: HtmlFrameSources[string], key: string, record: ComponentAuthorRecord, basis?: DragBasis) {
  const scope = { ...record.scope }
  delete scope['html:frame']
  delete scope['html:sources']
  const path = record.binding.path
  const binding = { ...record.binding, path: path[0]?.tag === 'body' ? path : [{ tag: 'body', index: 1 }, ...path] }
  const child = { ...record, scope, binding }
  if (record.kind === 'image' && binding.baseline) {
    const original = createHtmlSourceLocator(frame.html).locateAuthorRecord(child, key, true)?.value
    if (original && original !== binding.baseline) {
      const base = scanHtmlSource(frame.html).tokens.find(token => token.kind === 'start-tag' && token.name === 'base'
        && token.attributes?.some(a => a.name === 'href'))?.attributes?.find(a => a.name === 'href')?.decodedValue
      try {
        const root = 'https://entry.invalid/'
        const relativeTo = new URL(base ?? '', new URL(frame.base, root))
        if (new URL(original, relativeTo).href === new URL(binding.baseline, root).href) binding.baseline = original
      } catch { /* The ordinary exact-value check below still applies. */ }
    }
  }
  return patchHtmlAuthoringRecords(frame.html, { ...readHtmlAuthoringRecords(frame.html), [key]: child }, { drag: basis && { key, basis } })
}

function savedProgramSelector({ binding, scope }: ComponentAuthorRecord) {
  const id = binding.path.at(-1)?.attributes?.id
  const facts = Object.entries(scope ?? {})
  if (!facts.length) return id && /^[\p{L}_-][\p{L}\p{N}_-]*$/u.test(id) ? '#' + id : undefined
  // A recorded row key can name the owner of a generated caption. Never
  // drop extra scope facts or use a positional index in place of that key.
  if (id || facts.length !== 1) return
  const [name, value] = facts[0]
  const fact = /^dom:(\d+):(data-(?:[a-z]+-)?(?:id|key))$/.exec(name)
  if (!fact || !/^[\p{L}\p{N}_.-]+$/u.test(value) || +fact[1] >= binding.path.length) return
  const chain = binding.path.slice(-1 - Number(fact[1]))
  if (chain.some(step => !/^[a-z][a-z0-9-]*$/i.test(step.tag))) return
  return chain.map((step, i) => step.tag + (i ? '' : '[' + fact[2] + '="' + value + '"]')).join(' > ')
}

/** An existing hand edit on a generated element may identify a constant
 * in a render function. No live DOM is available during export, so never
 * infer an instance from its old ordinal or write a shared literal. */
function migrateSavedProgramValue(source: string, record: ComponentAuthorRecord) {
  const { binding, kind, overrides } = record
  const leaf = binding.path.at(-1), selector = savedProgramSelector(record)
  if (!leaf || !selector || binding.context || binding.textSlot
    || binding.textOrigin || binding.textRevision || binding.imageSource?.unresolved
    || Object.keys(overrides).length !== 1) return
  const value = kind === 'text' ? overrides.text : overrides.src
  if (value === undefined) return
  const target = { selector, tag: leaf.tag }
  const field = kind === 'text' ? liveLiteral(source, { ...target, text: binding.baseline })
    : liveImage(source, { ...target, src: binding.baseline })
  if (!field || 'shared' in field && field.shared) return
  if (selector.startsWith('#') && indexHtmlElements(source).elements.some(element => '#' + element.id === selector)) return
  const next = field.replace(value)
  if (next === source) return
  const { from, to } = field
  return { source: next, changes: [{ from, to, inserted: to - from + next.length - source.length }] }
}

/** Legacy callers still submit records. A successful write now means the
 * native source was changed. Fail before acknowledging a non-source edit,
 * so the caller retains the original and can recover the draft. */
export function patchHtmlAuthoringRecords(source: string, records: HtmlAuthoringRecords, options: {
  sources?: HtmlFrameSources; tokens?: () => readonly HtmlSourceToken[]; drag?: { key: string; basis: DragBasis }
} = {},
  changes?: Change[]): string {
  const previous = analyzeHtmlAuthoringRecords(source, options.tokens)
  // Validate an occupied software region before removing it from the copy.
  const existing = previous.authoringRecords
  const edits = [...previous.omitted].reverse().map(({ start, end }) => ({ from: start, to: end, inserted: 0 }))
  let clean = cleanNestedFrames(previous.source, edits, false)
  const entries = Object.entries(componentAuthorRecordsSchema.parse(records))
  if (entries.length > 1 && entries.some(([, record]) => record.overrides.style)) {
    // Wrapping an earlier run changes its siblings' element and text indices.
    // Consume those addresses first, while they still describe the source.
    const locator = createHtmlSourceLocator(clean)
    const order = new Map(entries.map(([key, record]) =>
      [key, locator.locateAuthorRecord(record, key)?.valueSpan?.start ?? -1]))
    entries.sort(([a], [b]) => order.get(b)! - order.get(a)!)
  }
  const retained = new Set<string>()
  for (const [key, record] of entries) {
    const saved = equalComponentValue(existing[key], record)
    const current = saved ? atTextRevision(record, record.binding.textRevision?.baseline) : record
    let result
    try {
      result = materializeHtmlAuthoringRecord(clean, key, current, '', options.drag?.key === key ? options.drag.basis : undefined)
    } catch (error) {
      if (!(error instanceof UnresolvedHtmlAuthoringEdit)) throw error
    }
    // An unrelated, unchanged legacy edit may be impossible to convert.
    // New requests still require a real write; failed requests are not saved.
    if (!result && saved) result = migrateSavedProgramValue(clean, current)
    if (!result && saved) {
      retained.add(key)
      continue
    }
    if (!result) throw new UnresolvedHtmlAuthoringEdit('“' + key + '” 无法确定唯一可写的源码位置。请保留手改并定位源码，或整理源码后重试。', key)
    clean = result.source
    edits.push(...result.changes)
  }
  if (retained.size) {
    const data = previous.legacyData(retained)!
    let at = data.start
    for (const { from, to, inserted } of edits) {
      if (to <= at) at += inserted - (to - from)
      else if (from < at) at = from + inserted
    }
    edits.push({ from: at, to: at, inserted: data.text.length })
    clean = clean.slice(0, at) + data.text + clean.slice(at)
  }
  const result = withParagraphLayout(clean, edits)
  changes?.push(...edits)
  return result
}
