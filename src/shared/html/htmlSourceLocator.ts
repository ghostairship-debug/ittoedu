import type { DefaultTreeAdapterTypes } from 'parse5'
import { parseHtmlSourceDocument } from './htmlSourceParser'
import { htmlAuthorClasses } from './htmlAuthorClasses'
import { authorInlineGraphic, svgShapeKeys } from './inlineGraphic'
import { textBlockAddress } from './preview/authoringDom'
import {
  decodeHtmlEntities, indexHtmlElements, scanHtmlSource,
  type HtmlElementIndexEntry, type HtmlSourceToken,
} from './htmlSourceScanner'
import type {
  HtmlPreviewResolvedTarget, HtmlPreviewSourceLocator,
} from '../workbench/htmlPreview'
import { htmlPreviewTargetReportSchema } from '../workbench/htmlPreview'
import type { z } from 'zod'
import type { HtmlAuthorField, ComponentAuthorRecord } from './preview/contracts'

type HtmlPreviewTargetReport = z.infer<typeof htmlPreviewTargetReportSchema>

export interface HtmlSourceIdentity {
  documentId: string
  epoch: string
  revision: number
  bindingVersion: number
}

type Failure = Extract<HtmlPreviewResolvedTarget, { status: 'not-editable' }>['reason']

type RenderedElement = {
  name: string
  attributes: Record<string, string>
  sourceIndex: number | null
  children: RenderedElement[]
  shadow?: RenderedElement
  parent: RenderedElement | null
}

/** Reuse the HTML parser's tree and exact source locations. Unsupported siblings
 * do not invalidate another element, and implicit wrappers keep browser child indices. */
function renderedSourceTree(
  source: string, _tokens: readonly HtmlSourceToken[], elements: readonly HtmlElementIndexEntry[],
): RenderedElement | null {
  const document = parseHtmlSourceDocument(source)
  const byStart = new Map(elements.map((element, index) => [element.startTag.start, index]))
  const build = (element: DefaultTreeAdapterTypes.Element | DefaultTreeAdapterTypes.Template, parent: RenderedElement | null, shadow = false): RenderedElement => {
    const location = element.sourceCodeLocation
    const at = location?.startTag ? byStart.get(location.startTag.startOffset) : undefined
    const lexical = at === undefined ? undefined : elements[at]
    const proven = lexical && location && lexical.name.toLowerCase() === element.tagName.toLowerCase()
      && lexical.full.start === location.startOffset && lexical.full.end === location.endOffset
    const node: RenderedElement = {
      name: shadow ? '#shadow-root' : element.tagName.toLowerCase(), sourceIndex: proven && !shadow ? at! : null, children: [], parent,
      attributes: shadow ? {} : Object.fromEntries(element.attrs.map(attribute => [attribute.prefix ? attribute.prefix + ':' + attribute.name : attribute.name, attribute.value])),
    }
    // A declarative root consumes its template and has its own child indices.
    // Keep it out of light-DOM id, frame and sibling searches.
    const content = shadow && 'content' in element ? element.content.childNodes : element.childNodes
    for (const child of content) if ('tagName' in child) {
      const template = child.tagName === 'template' && child.attrs.find(a => a.name === 'shadowrootmode')
      if (template && /^(open|closed)$/i.test(template.value) && !node.shadow && !shadow &&
          child.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
          (/^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(node.name) || node.name.includes('-'))) {
        node.shadow = build(child, node, true)
      } else node.children.push(build(child, node))
    }
    return node
  }
  const html = document.childNodes.find((node): node is DefaultTreeAdapterTypes.Element => 'tagName' in node && node.tagName === 'html')
  return html ? build(html, null) : null
}

function pathToSource(root: RenderedElement, path: readonly { name: string; index: number }[]): RenderedElement | null {
  if (path.length === 0 || path[0]!.name.toLowerCase() !== 'html' || path[0]!.index !== 0) return null
  let current = root
  for (const step of path.slice(1)) {
    const next: RenderedElement | undefined = step.name === '#shadow-root' && step.index === 0
      ? current.shadow : current.children[step.index]
    if (!next || next.name !== step.name.toLowerCase()) return null
    current = next
  }
  return current.sourceIndex === null ? null : current
}

function sourceElements(root: RenderedElement): RenderedElement[] {
  return [root, ...root.children.flatMap(sourceElements)]
}

function renderedSectionOrder(node: RenderedElement): number | null {
  let section: RenderedElement | null = node
  while (section && section.name !== 'section' && section.name !== '#shadow-root') section = section.parent
  if (section?.name === '#shadow-root') return null
  if (!section?.parent) return null
  const parent = section.parent
  if (parent.name !== 'body' && !(parent.name === 'main' && parent.parent?.name === 'body')) return null
  return parent.children.filter(child => child.name === 'section').indexOf(section)
}

function rejection(handle: string, reason: Failure): HtmlPreviewResolvedTarget {
  return { handle, status: 'not-editable', reason }
}

function directTextTokens(
  tokens: readonly HtmlSourceToken[], element: HtmlElementIndexEntry,
  children: readonly HtmlElementIndexEntry[],
): HtmlSourceToken[] {
  return tokens.filter(token => token.kind === 'text'
    && token.span.start >= element.content.start && token.span.end <= element.content.end
    && !children.some(child => token.span.start >= child.full.start && token.span.end <= child.full.end))
}

function prepareSource(source: string) {
  const scan = scanHtmlSource(source)
  const index = indexHtmlElements(source, scan.tokens)
  let tree: RenderedElement | null | undefined
  return { scan, index, tree: () => {
    if (tree === undefined) tree = renderedSourceTree(source, scan.tokens, index.elements)
    return tree
  } }
}

/** Match a frame by the address reported by the local preview or its sandbox
 * bridge. A source-only draft report is unambiguous only with a single frame. */
export function locateHtmlFrame(source: string, route: string) {
  const parsed = prepareSource(source), root = parsed.tree()
  if (!root) return
  const frames = sourceElements(root).filter(node => node.name === 'iframe')
  const ordinal = /^\/(srcdoc|frame):(\d+)(?=@|\/|$)/.exec(route)
  const stamped = ordinal && parsed.scan.tokens.filter(token => token.kind === 'start-tag' && token.name === 'iframe')[Number(ordinal[2])]?.span.start
  for (const frame of frames) {
    if (frame.sourceIndex === null || frame.attributes['data-cw-frame-source']) continue
    const parts: string[] = []
    for (let node = frame; node.parent; node = node.parent) parts.unshift(node.name + ':' + node.parent.children.indexOf(node))
    const paths = ['/' + parts.join('/'), '/html:0/' + parts.join('/')]
    const start = parsed.index.elements[frame.sourceIndex]!.startTag.start
    if (ordinal && stamped === start && !frame.attributes.id && !frame.attributes.name) paths.push(ordinal[0])
    for (const attr of ['id', 'name']) {
      const value = frame.attributes[attr]
      if (value && frames.filter(item => item.attributes[attr] === value).length === 1)
        paths.push('/' + attr + ':' + encodeURIComponent(value))
    }
    const path = !route && frames.length === 1 ? '' : paths.find(candidate =>
      candidate === route || route.startsWith(candidate + '/') || route.startsWith(candidate + '@'))
    if (path === undefined) continue
    const token = parsed.scan.tokens.find(token => token.span.start === start)
    if (token) return { token, tokens: parsed.scan.tokens, child: route.slice(path.length), single: frames.length === 1 }
  }
}

export function locateInlineFrame(source: string, route: string) {
  const frame = route && locateHtmlFrame(source, route)
  if (!frame || frame.child.startsWith('@')) return
  const attributes = frame.token.attributes?.filter(a => a.name === 'srcdoc')
  if (attributes?.length === 1) return { attribute: attributes[0]!, child: frame.child }
}

/** One immutable source, one lazily parsed tree for this request or source operation. */
export function createHtmlSourceLocator(source: string) {
  let prepared: ReturnType<typeof prepareSource> | undefined
  const read = () => prepared ??= prepareSource(source)
  return {
    locateTarget: (report: HtmlPreviewTargetReport, identity: HtmlSourceIdentity, textIndex?: number) =>
      locateTarget(source, report, identity, read, textIndex),
    locateAuthorRecord: (record: ComponentAuthorRecord, authorKey: string, afterEdit: boolean | 'relocate' = false) => locateAuthorRecord(source, record, authorKey, afterEdit, read),
    locateRewritten: (record: ComponentAuthorRecord, key: string, id?: string) =>
      locateAuthorRecord(source, record, key, true, read, { id }),
  }
}

/** Locate an exact source span. DOM handles and DOM paths are evidence, never persistent identities. */
export function locateHtmlSourceTarget(
  source: string, report: HtmlPreviewTargetReport, identity: HtmlSourceIdentity,
): HtmlPreviewResolvedTarget {
  return createHtmlSourceLocator(source).locateTarget(report, identity)
}

function locateTarget(source: string, report: HtmlPreviewTargetReport, identity: HtmlSourceIdentity,
  read: () => ReturnType<typeof prepareSource>, textIndex?: number): HtmlPreviewResolvedTarget {
  if (report.scriptCreated) return rejection(report.handle, 'script-created')
  const parsed = read(), { scan, index } = parsed
  const tree = parsed.tree()
  let target = tree && pathToSource(tree, report.domPath)
  const record = report.authoring?.record
  if (tree && record) {
    if (record.kind !== report.kind || record.scope?.['html:frame'] || record.scope?.['document:path'])
      return rejection(report.handle, 'not-unique')
    // A key or action can relocate a field. Other attributes can contradict
    // the reported position, but a class name alone must not choose a sibling.
    const matches = scopedAddress(record)
    if (matches && (!target || !matches(target))) {
      const candidates = sourceElements(tree).filter(matches)
      if (candidates.length !== 1) return rejection(report.handle, 'not-unique')
      target = candidates[0]!
    } else if (!matches && !matchesBindingPath(target, record, report.domPath)) return rejection(report.handle, 'not-unique')
  }
  if (!target || target.sourceIndex === null) return rejection(report.handle, 'not-unique')
  const selected = target.sourceIndex
  const element = index.elements[selected]!
  // A malformed later sibling does not erase the parser-proven source span
  // of this element. Only diagnostics overlapping this target invalidate it.
  if (scan.diagnostics.some(value => value.span.start < element.full.end && value.span.end > element.full.start)) return rejection(report.handle, 'not-unique')
  if (!element.endTag && !element.voidElement && !element.selfClosing) return rejection(report.handle, 'not-unique')
  if (renderedSectionOrder(target) !== report.sectionOrder) return rejection(report.handle, 'not-unique')
  let valueSpan: { start: number; end: number } | null = null
  let attributeName: string | null = null
  if (record && !report.video && authorInlineGraphic(record)) {
    // The whole inline drawing owns its pose. There is no src to replace.
    if (element.name !== record.binding.path.at(-1)?.tag || report.attributeName !== null || report.rawText
      || record.binding.baseline || record.overrides.src !== undefined) return rejection(report.handle, 'unsupported-target')
  } else if (report.kind === 'image') {
    if (element.name !== (report.video ? 'video' : 'img') || report.attributeName !== 'src') return rejection(report.handle, 'unsupported-target')
    const tag = scan.tokens.find(token => token.kind === 'start-tag' && token.span.start === element.startTag.start)
    const attributes = tag?.attributes?.filter(attribute => attribute.name === 'src') ?? []
    if (attributes.length > 1 || (attributes.length === 1 && !attributes[0]!.valueSpan)) return rejection(report.handle, 'not-unique')
    if (attributes.length === 0) {
      if (report.rawText !== '') return rejection(report.handle, 'source-changed')
    } else {
      const attribute = attributes[0]!
      if (decodeHtmlEntities(source.slice(attribute.valueSpan!.start, attribute.valueSpan!.end).replace(/\r\n?/g, '\n')) !== report.rawText) {
        return rejection(report.handle, 'source-changed')
      }
      valueSpan = attribute.valueSpan!
    }
    attributeName = 'src'
  } else {
    if (report.attributeName !== null || ['script', 'style', 'title', 'textarea', 'noscript'].includes(element.name)) {
      return rejection(report.handle, 'unsupported-target')
    }
    const children = index.elements.filter(candidate => candidate.parent === selected)
    // A paragraph edit has the direct Text ordinal, including whitespace
    // nodes. Do not use a different sibling just because its caption matches.
    const candidates = directTextTokens(scan.tokens, element, children)
      .filter((token, index) => (textIndex === undefined || index === textIndex)
        && decodeHtmlEntities(source.slice(token.span.start, token.span.end).replace(/\r\n?/g, '\n')) === report.rawText)
    if (candidates.length === 1) valueSpan = candidates[0]!.span
    else if (!report.rawText && record?.binding.baseline === '' && element.endTag
      && element.content.start === element.content.end) valueSpan = element.content
    else return rejection(report.handle, 'not-unique')
  }
  const locator: HtmlPreviewSourceLocator = {
    ...identity, targetKind: report.kind,
    elementSpan: element.full, valueSpan, attributeName,
    ...(report.kind === 'text' && valueSpan && (valueSpan.start !== element.content.start || valueSpan.end !== element.content.end)
      && { hasTextSiblings: true }),
    expectedRaw: valueSpan ? source.slice(valueSpan.start, valueSpan.end) : '',
  }
  return { handle: report.handle, status: 'editable', locator }
}

export { escapeHtmlText, escapeHtmlAttribute } from './htmlSourceEscaping'

/** Source-owned records can be relocated after an explicit local source operation. Dynamic bindings are untouched. */
export function locateHtmlAuthorRecordSource(source: string, record: ComponentAuthorRecord, authorKey: string, afterEdit: boolean | 'relocate' = false) {
  return createHtmlSourceLocator(source).locateAuthorRecord(record, authorKey, afterEdit)
}

const dataIdentity = /^data-(?:(?:item|record|entity|author|state|scene|view)-)?(?:id|key|state)$/
const controlIdentity = (tag: string, name: string, value: string) => Boolean(value) && (
  name === 'aria-controls' || name === 'aria-labelledby' || tag === 'button' && name === 'value'
  || tag === 'a' && name === 'href' && value.startsWith('#') && value.length > 1)

/** Match a complete computed fragment within its proven destination. */
export function matchesLiteralText(source: string, start: number, text: string, record: ComponentAuthorRecord,
  destination: { part: { tag: string; id: string }; elementPath: number[] }) {
  const parsed = prepareSource(source), root = parsed.tree()
  if (!root) return false
  let node: RenderedElement | null | undefined = sourceElements(root).find(item => {
    if (item.sourceIndex === null || item.children.length) return false
    const element = parsed.index.elements[item.sourceIndex]!
    return element.endTag && element.content.start === start && element.content.end === start + text.length
      && decodeHtmlEntities(source.slice(start, element.content.end)) === text
  })
  if (!node) return false
  let i = record.binding.path.length
  while (node && node.sourceIndex !== null) {
    const step = record.binding.path[--i]
    if (!step || step.tag !== node.name || !matchesAttributes(node, step.attributes)) return false
    const attributes = pathAttributes(node.name, node.attributes)
    if (Object.keys(node.attributes).some(name => dataIdentity.test(name))
      || Object.keys(attributes).some(name => name !== 'class' && attributes[name] !== step.attributes?.[name])) return false
    if (node.parent?.children.indexOf(node) !== step.index) return false
    node = node.parent
  }
  const path = record.binding.path, body = path.findIndex(step => step.tag === 'body')
  const { part, elementPath } = destination
  const owner = path[i - 1]
  if (body < 0 || i !== body + 1 + elementPath.length || owner?.tag !== part.tag
    || owner.attributes?.id && owner.attributes.id !== part.id) return false
  return elementPath.every((index, k) => path[body + k + 1]!.index === index)
}

/** A group label alone does not identify a repeated child in that group. */
export function hasHtmlItemAddress(field: Pick<HtmlAuthorField, 'binding' | 'scope'>) {
  return Object.keys(field.scope ?? {}).some(name => /^dom:\d+:data-.*(?:id|key)$/.test(name))
    || field.binding?.path.some(({ tag, attributes }) => (tag === 'button' || tag === 'a' || attributes?.role === 'button')
      && Object.entries(attributes ?? {}).some(([name, value]) => name === 'id' || controlIdentity(tag, name, value)))
}

function pathAttributes(tag: string, raw: Record<string, string>) {
  const attributes = Object.fromEntries(Object.entries(raw).filter(([name, value]) =>
    ['id', 'role', 'aria-label', 'name', 'class', 'data-cw-author-key'].includes(name) || controlIdentity(tag, name, value)))
  if (attributes.class !== undefined) {
    attributes.class = htmlAuthorClasses(tag, attributes.class).join(' ')
    if (!attributes.class) delete attributes.class
  }
  return attributes
}

function matchesAttributes(node: RenderedElement, attributes: Record<string, string> = {}) {
  if (node.name === 'path' && attributes.d && !attributes['data-cw-author-key'] && node.attributes['data-cw-author-key']) return false
  return Object.entries(attributes).every(([name, value]) => name === 'class'
    ? htmlAuthorClasses(node.name, value).every(token => (node.attributes.class ?? '').split(/\s+/).includes(token))
    : node.attributes[name] === value)
}

function matchesBindingPath(node: RenderedElement | null, record: ComponentAuthorRecord, sourcePath?: HtmlPreviewTargetReport['domPath']) {
  const path = record.binding.path
  for (let i = path.length - 1; i >= 0; i--) {
    const step = path[i]!
    if (!node || node.name !== step.tag.toLowerCase()) return false
    // Only a live hit can attest to the class before script changes. Never
    // use it to relocate a persisted record or choose a different sibling.
    const before = sourcePath?.at(i - path.length)?.originalClass
    if (before !== undefined && before !== (node.attributes.class ?? '')) return false
    if (!matchesAttributes(node, before === undefined ? step.attributes : { ...step.attributes, class: before })) return false
    node = node.parent
  }
  return true
}

/** Attach each DOM key to its original ancestor before ignoring layout wrappers.
 * No sibling index or caption is allowed to break a tie between keyed items. */
function scopedAddress(record: ComponentAuthorRecord, namedAncestor = false) {
  const path = record.binding.path
  const facts = Object.entries(record.scope ?? {}).filter(([name]) => name.startsWith('dom:'))
  const svgPath = record.kind === 'image' && ['path', 'use'].includes(path.at(-1)?.tag ?? '')
  if (!namedAncestor && !svgPath && !facts.length && !hasHtmlItemAddress(record) && !path.some(step => Object.entries(step.attributes ?? {}).some(([name, value]) =>
    controlIdentity(step.tag, name, value)))) return
  const steps = path.map(({ tag, attributes }) => ({ tag, attributes: { ...attributes } })).reverse()
  if (!['body', 'head'].includes(path[0]?.tag ?? '')) steps.push({ tag: 'body', attributes: {} })
  steps.push({ tag: 'html', attributes: {} })
  for (const [name, value] of facts) {
    const [, depth, attribute] = /^dom:(\d+):(.+)$/.exec(name) ?? []
    const step = steps[Number(depth)]
    if (!step || !attribute) return () => false
    step.attributes[attribute] = value
  }
  const wrapper = (tag: string, attributes: Record<string, string>) => (tag === 'div' || tag === 'span')
    && !Object.keys(attributes).some(name => dataIdentity.test(name)) && !Object.keys(pathAttributes(tag, attributes)).length
  const expected = steps.filter((step, depth) => !depth || !wrapper(step.tag, step.attributes))
  return (candidate: RenderedElement) => {
    let index = 0
    for (let node: RenderedElement | null = candidate; node; node = node.parent) {
      if (node !== candidate && wrapper(node.name, node.attributes)) continue
      const step = expected[index++]
      if (!step || step.tag !== node.name || !matchesAttributes(node, step.attributes)) return false
    }
    return index === expected.length
  }
}

function locateAuthorRecord(source: string, record: ComponentAuthorRecord, authorKey: string, afterEdit: boolean | 'relocate',
  read: () => ReturnType<typeof prepareSource>, rewrite?: { id?: string }) {
  // A nested document's path describes its own DOM, never an equal-looking
  // path in this source document. Its existing scoped record remains intact.
  if (record.scope?.['html:frame'] || record.binding.textOrigin || record.binding.textRevision) return null
  const parsed = read(), { scan, index } = parsed, root = parsed.tree()
  if (!root) return null
  const nodes = sourceElements(root)
  let target: RenderedElement | null = null
  let positional = false
  if (record.binding.path.some(step => step.tag === '#shadow-root')) {
    target = pathToSource(root, [{ name: 'html', index: 0 }, ...record.binding.path.map(step => ({ name: step.tag, index: step.index }))])
    if (!matchesBindingPath(target, record)) return null
  } else {
    const last = record.binding.path.at(-1), id = last?.attributes?.id
    const anchor = last?.attributes?.['data-cw-author-key'] || authorKey
    const anchored = nodes.filter(node => node.attributes['data-cw-author-key'] === anchor)
    if (anchored.length > 1) return null
    if (anchored.length === 1) target = anchored[0]!
    else if (rewrite) {
      // An AI rewrite can drop a software anchor. A unique original HTML id is
      // still usable. Position, order and matching content are not identities.
      if (!rewrite.id) return null
      const sameId = nodes.filter(node => node.attributes.id === rewrite.id)
      if (sameId.length !== 1 || sameId[0]!.attributes['data-cw-author-key']) return null
      target = sameId[0]!
    }
    else if (last?.attributes?.['data-cw-author-key']) return null
    else {
      // A moved container can identify a unique child, but its old index
      // alone cannot choose between two equal captions after a reorder.
      const matches = scopedAddress(record, afterEdit === 'relocate' && !id && record.binding.path.some(step => !!step.attributes?.id))
      if (matches || id) {
        const candidates = nodes.filter(node => node.name === last?.tag && (matches ? matches(node) : node.attributes.id === id))
        if (candidates.length === 1) target = candidates[0]!
        else if (afterEdit === 'relocate' && candidates.length > 1 && !id) {
          // Repeated children are usable only if the exact source range
          // independently confirms the old position in both documents.
          const atPath = pathToSource(root, [{ name: 'html', index: 0 }, ...record.binding.path.map(step => ({ name: step.tag, index: step.index }))])
          if (!atPath || !candidates.includes(atPath)) return null
          target = atPath
          positional = true
        } else return null
      }
    }
  }
  if (!target) {
    target = pathToSource(root, [{ name: 'html', index: 0 }, ...record.binding.path.map(step => ({ name: step.tag, index: step.index }))])
    if (!matchesBindingPath(target, record)) return null
  }
  if (!target || target.sourceIndex === null || (rewrite && target.name !== record.binding.path.at(-1)?.tag)) return null
  const element = index.elements[target.sourceIndex]!
  let valueSpan: { start: number; end: number } | null = null
  let hasTextSiblings = false
  let value = ''
  const graphic = authorInlineGraphic(record)
  if (graphic) {
    // Inline artwork has an element address but no replaceable image URL.
    // An old anchor on a different kind of element cannot carry its pose.
    if (target.name !== record.binding.path.at(-1)?.tag || record.binding.baseline || record.overrides.src !== undefined) return null
  } else if (record.kind === 'image') {
    if (target.name !== 'img') return null
    const attribute = scan.tokens.find(token => token.kind === 'start-tag' && token.span.start === element.startTag.start)
      ?.attributes?.find(attribute => attribute.name === 'src')
    valueSpan = attribute?.valueSpan ?? null; value = attribute?.decodedValue ?? ''
  } else {
    const texts = directTextTokens(scan.tokens, element, index.elements.filter(candidate => candidate.parent === target!.sourceIndex))
    hasTextSiblings = target.children.length > 0 || texts.length > 1
    const token = texts[record.binding.textIndex ?? 0]
    if (token) {
      valueSpan = token.span; value = decodeHtmlEntities(source.slice(token.span.start, token.span.end).replace(/\r\n?/g, '\n'))
    } else if ((!record.binding.baseline || afterEdit === 'relocate') && !record.binding.textIndex && element.endTag
      && element.content.start === element.content.end) valueSpan = element.content
    else return null
  }
  if (!afterEdit && value !== record.binding.baseline) return null
  const path: ComponentAuthorRecord['binding']['path'] = []
  for (let node: RenderedElement | null = target; node && node !== root; node = node.parent) {
    const attributes = pathAttributes(node.name, node.attributes)
    // Match the DOM binding: a drawing's label may change on every redraw.
    if (graphic && node === target && attributes.id) delete attributes['aria-label']
    if (graphic && node === target && !attributes.id) for (const name of svgShapeKeys(node.name) ?? []) {
      if (node.attributes[name]) attributes[name] = node.attributes[name]
    }
    path.unshift({ tag: node.name, index: node.name === '#shadow-root' ? 0 : node.parent!.children.indexOf(node),
      ...(Object.keys(attributes).length ? { attributes } : {}) })
  }
  const scope = Object.fromEntries(Object.entries(record.scope ?? {}).filter(([name]) => !name.startsWith('dom:')))
  let depth = 0
  for (let node: RenderedElement | null = target; node; node = node.parent) {
    for (const [name, value] of Object.entries(node.attributes)) if (dataIdentity.test(name))
      scope[`dom:${depth}:${name}`] = value
    depth++
  }
  // The observed text run remains the write address for text. A drag of
  // the control or multiline block belongs to its enclosing source box.
  const geometry = record.overrides.geometry
  let geometryBox: { span: HtmlElementIndexEntry['full']; path: typeof path } | undefined
  if (geometry?.textBlock || geometry?.control) {
    let block = geometry.control ? path.length - 1
      : (textBlockAddress({ ...record.binding, path }, scope)?.path.length ?? 0) - 1
    if (geometry.control) while (block >= 0 && !/^(button|a)$/.test(path[block]!.tag)) block--
    if (block < 0 || geometry.textBlock && !/^(button|p|blockquote|div|h[1-6])$/.test(path[block]!.tag)) return null
    let box: RenderedElement | null = target
    for (let i = path.length - 1; i > block; i--) box = box?.parent ?? null
    if (box?.sourceIndex == null) return null
    geometryBox = { span: index.elements[box.sourceIndex]!.full, path: path.slice(0, block + 1) }
  }
  return { elementSpan: element.full, valueSpan, value, path, scope, hasTextSiblings,
    ...(positional && { positional }), ...(geometryBox && { geometryBox }) }
}
