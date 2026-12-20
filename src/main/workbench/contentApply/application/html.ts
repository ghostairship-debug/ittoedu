import { parse, serialize, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'
import { htmlObjectPaintStyle, htmlObjectStyle, type HtmlAssembly, type HtmlAssemblyObject, type HtmlObjectContent } from '../../../../core/contentApply/assembly/htmlAssembly'
import { componentDefinitionBuiltinKey, containerChildIds, type ComponentDefinition, type ComponentFrame, type CourseProjectV10, type JsonObject } from '../../../../shared/contracts/component-platform'
import { htmlContentTargetIds } from './plan'
import type { ContentApplyDiagnostic, ContentChangeRequest, ContentObjectDraft, HtmlContentProjection } from './types'
import { professionalHtmlDraft } from './professionalHtml'
import { resolveRetainedHtmlDeclarations } from './typedProfessionalHtml'
import { measuredFragmentBoxStyle, measuredFragmentRootCss, measuredFragmentDocumentCss } from '../../../../components/web/measuredFragmentBox'
import { HTML_PROGRAM_DEFINITION, WEB_DEFINITION } from '../../../../components/web/data'
import { retainedMeasurementScopeHtml } from '../measurement/prepareMeasurementDocument'
import { htmlDocumentKind } from '../../../../shared/html/documentKind'
import { pageHtmlAssembly, type HtmlPageTarget } from './pageHtmlAssembly'
import { equalComponentValue } from '../../../../shared/componentValue'

type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.ChildNode
const isElement = (node: Node): node is Element => 'tagName' in node
const attr = (node: Element, name: string) => node.attrs.find(value => value.name === name)?.value
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

export const WEB_DEFINITIONS: ComponentDefinition[] = [WEB_DEFINITION, HTML_PROGRAM_DEFINITION]

interface HtmlSerialization { nextPseudo: number }
function contentHtml(content: HtmlObjectContent, serialization: HtmlSerialization, rawText = false): string {
  if (content.kind !== 'element') return content.kind === 'comment' ? `<!--${content.text}-->` : rawText ? content.text : escape(content.text)
  const attributes = { ...content.attributes }
  // A computed pseudo-element has no DOM node. Keep its measured declarations
  // under a software-owned selector instead of dropping generated text/paint.
  const pseudos = content.sourceStyle === undefined ? Object.entries(content.pseudoElements) : []
  let pseudoCss = ''
  if (pseudos.length) {
    const anchor = `p${serialization.nextPseudo++}`
    attributes['data-guoling-measured-pseudo'] = anchor
    pseudoCss = `<style>${pseudos.map(([pseudo, declarations]) =>
      `[data-guoling-measured-pseudo="${anchor}"]${pseudo}{${Object.entries(declarations).map(([name, value]) => `${name}:${value}`).join(';')}}`
    ).join('\n').replace(/<\/style/gi, '<\\/style')}</style>`
  }
  if (content.sourceStyle !== undefined) delete attributes.style
  const style = Object.entries(content.sourceStyle === undefined ? content.style : { ...content.inheritedStyle, ...content.sourceStyle }).map(([key, value]) => `${key}:${value}`).join(';')
  if (style) attributes.style = style
  const open = `<${content.tagName}${Object.entries(attributes).map(([key, value]) => ` ${key}="${escape(value)}"`).join('')}>`
  if (VOID.has(content.tagName)) return pseudoCss + open
  return `${pseudoCss}${open}${content.children.map(child => contentHtml(child, serialization, ['style', 'script'].includes(content.tagName))).join('')}</${content.tagName}>`
}

/** One ordered parent list; measured stacking values are consumed here and then discarded. */
function orderedChildren(object: HtmlAssemblyObject): HtmlAssemblyObject[] {
  const numeric = (value?: string) => value !== undefined && Number.isFinite(Number(value)) ? Number(value) : 0
  // A parent iframe paints before all detached children. Decorations that can
  // interleave with those children therefore need their own ordinary Web frame.
  const children = [...object.children, ...object.decorations.filter(value => value.interleaves).map<HtmlAssemblyObject>(decoration => ({
    kind: 'web', label: '装饰', sourcePath: decoration.sourcePath, frame: decoration.frame,
    style: decoration.content.kind === 'element' ? decoration.content.style : {},
    paintStyle: decoration.content.kind === 'element' ? decoration.content.paintStyle : undefined,
    sourceStyle: decoration.content.kind === 'element' ? decoration.content.sourceStyle : undefined,
    inheritedStyle: decoration.content.kind === 'element' ? decoration.content.inheritedStyle : undefined,
    pseudoElements: decoration.content.kind === 'element' ? decoration.content.pseudoElements : {},
    content: decoration.content, stacking: decoration.stacking, children: [], decorations: [], sourceRegions: [],
  }))]
  const sourceOrder = (a: readonly number[], b: readonly number[]) => {
    for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return a[index]! - b[index]!
    return a.length - b.length
  }
  const phase = (child: HtmlAssemblyObject) => {
    const z = numeric(child.stacking?.zIndex)
    return z < 0 ? 0 : z > 0 ? 3 : child.stacking?.positioned ? 2 : 1
  }
  return children.map((child, index) => ({ child, index })).sort((a, b) =>
    phase(a.child) - phase(b.child) || numeric(a.child.stacking?.zIndex) - numeric(b.child.stacking?.zIndex)
      || numeric(a.child.stacking?.layoutOrder) - numeric(b.child.stacking?.layoutOrder)
      || sourceOrder(a.child.sourcePath, b.child.sourcePath) || a.index - b.index).map(value => value.child)
}

function backgroundDecorationHtml(object: HtmlAssemblyObject, serialization: HtmlSerialization): string {
  // Ordinary in-flow block backgrounds paint below in-flow text, even when the
  // block follows that text in DOM order and overlaps it through negative margin.
  return object.decorations.filter(value => !value.interleaves).map(decoration => {
    const frame = decoration.frame
    const content = decoration.content.kind === 'element'
      ? { ...decoration.content, attributes: { ...decoration.content.attributes, ...(decoration.content.sourceStyle !== undefined ? { 'data-guoling-measured-root': '' } : {}) }, style: measuredFragmentBoxStyle(decoration.content.style) } : decoration.content
    return `<div style="position:absolute;left:0;top:0;width:${frame.width}px;height:${frame.height}px;transform-origin:0 0;transform:matrix(${frame.transform.join(',')})">${contentHtml(content, serialization)}</div>`
  }).join('')
}

export function assemblyContentDraft(assembly: HtmlAssembly, resourceBindings: Record<string, string>, options: {
  modules?: Record<string, string>
  /** Failed image bytes remain source assets; they are not professional image admission. */
  admittedResourceBindings?: Readonly<Record<string, string>>
  createFormulaId(): string
  definitions: Readonly<Record<string, ComponentDefinition>>
  flow?: boolean
  /** Only an explicit whole-surface redo can transfer page paint to its owner. */
  flowPage?: boolean
  page?: HtmlPageTarget
}): { draft: ContentObjectDraft; drafts?: ContentObjectDraft[]; definitions: ComponentDefinition[]; diagnostics: ContentApplyDiagnostic[]; flowBackgroundColor?: string; pageBackground?: import('../../../../shared/contracts/component-platform').ComponentBackground; pageLayout?: true } {
  const definitions = new Map<string, ComponentDefinition>(), diagnostics: ContentApplyDiagnostic[] = []
  const serialization: HtmlSerialization = { nextPseudo: 0 }
  const isDefaultImplementation = (existing: ComponentDefinition, expected: ComponentDefinition) =>
    existing.role === expected.role && (existing.implementation.kind === 'builtin'
      && expected.implementation.kind === 'builtin' && existing.implementation.key === expected.implementation.key
      || equalComponentValue({ ...existing, id: expected.id }, expected))
  const definitionFor = (expected: ComponentDefinition): ComponentDefinition => {
    const existing = definitions.get(expected.id) ?? options.definitions[expected.id]
    if (!existing) { definitions.set(expected.id, expected); return expected }
    if (isDefaultImplementation(existing, expected)) return existing
    // Source editing keeps the original definition identity. New HTML uses a
    // default implementation under its own identity without changing old instances.
    const reusable = [...definitions.values(), ...Object.values(options.definitions)]
      .find(value => isDefaultImplementation(value, expected))
    if (reusable) return reusable
    let id = `${expected.id}.builtin`, suffix = 2
    while (definitions.has(id) || Object.hasOwn(options.definitions, id)) id = `${expected.id}.builtin-${suffix++}`
    const definition = { ...expected, id }
    definitions.set(id, definition)
    return definition
  }
  const draft = (object: HtmlAssemblyObject): ContentObjectDraft => makeDraft(object)
  const makeDraft = (object: HtmlAssemblyObject, prepared?: ReturnType<typeof professionalHtmlDraft>): ContentObjectDraft => {
    const source = object.retainedSource, slot = source?.nativeSlot
    if (source && slot) {
      const native = professionalHtmlDraft(slot.object, options.admittedResourceBindings ?? resourceBindings, options.createFormulaId, assembly.supportCss)
      if (native?.kind === 'native') {
        const body = documentBodyFrom(parse(source.html, { sourceCodeLocationInfo: true }))
        const location = allElements(body).find(node => node.tagName === 'guoling-native')?.sourceCodeLocation
        if (location) {
          const html = source.html.slice(0, location.startOffset) + slot.placeholder + source.html.slice(location.endOffset)
          const card = draft({ ...object, retainedSource: { html, reason: source.reason } })
          return { ...card, children: [makeDraft(slot.object, native)] }
        }
      }
    }
    const professionalObject = object.kind === 'group' && !object.sourceRegions.length ? { ...object, decorations: [] } : object
    const professional = prepared ?? (object.retainedSource ? undefined : professionalHtmlDraft(professionalObject, options.admittedResourceBindings ?? resourceBindings, options.createFormulaId, assembly.supportCss))
    if (professional?.kind === 'native') {
      const ownDefinitions = new Map([...(professional.definitions ?? []), professional.definition].map(value => [value.id, value]))
      const definitionIds = new Map<string, string>()
      // Adapters return dependency definitions before their consumers. Register
      // the entire closure, including behaviors without a visible instance.
      for (const [id, definition] of ownDefinitions) {
        const implementation = definition.implementation
        const rebound = implementation.kind !== 'source' ? implementation : { ...implementation,
          ...(implementation.moduleBindings ? { moduleBindings: Object.fromEntries(Object.entries(implementation.moduleBindings)
            .map(([name, dependency]) => [name, definitionIds.get(dependency) ?? dependency])) } : {}),
          ...(implementation.dependencies ? { dependencies: implementation.dependencies.map(dependency => definitionIds.get(dependency) ?? dependency) } : {}),
        }
        definitionIds.set(id, definitionFor({ ...definition, implementation: rebound }).id)
      }
      const remap = (value: ContentObjectDraft): ContentObjectDraft => ({ ...value,
        definitionId: definitionIds.get(value.definitionId) ?? value.definitionId,
        ...(value.children ? { children: value.children.map(remap) } : {}) })
      const converted = remap(professional.draft)
      converted.name ??= object.label
      if (professional.diagnostics) diagnostics.push(...professional.diagnostics)
      if (object.kind === 'group') {
        const background = object.decorations.filter(value => !value.interleaves).map<HtmlAssemblyObject>(value => ({
          kind: 'web', label: '装饰', sourcePath: value.sourcePath, frame: value.frame,
          style: value.content.kind === 'element' ? value.content.style : {}, content: value.content,
          paintStyle: value.content.kind === 'element' ? value.content.paintStyle : undefined,
          pseudoElements: value.content.kind === 'element' ? value.content.pseudoElements : {},
          children: [], decorations: [], sourceRegions: [],
        }))
        converted.children = [...(converted.children ?? []), ...background.map(draft), ...orderedChildren(object).map(draft)]
      }
      return converted
    } else if (professional?.kind === 'web') diagnostics.push(professional.diagnostic)
    const definition = definitionFor(WEB_DEFINITIONS.find(value => value.id === (object.kind === 'program' ? 'guoling.html-program' : 'guoling.web'))!)
    const originalContent = object.content?.kind === 'element' && object.content.tagName === 'body'
      ? { ...object.content, tagName: 'div' } : object.content
    const measuredStyle = object.kind === 'group' ? htmlObjectStyle(htmlObjectPaintStyle(object), true) : object.kind === 'program' ? object.style : object.sourceStyle === undefined
      ? measuredFragmentBoxStyle(htmlObjectPaintStyle(object)) : htmlObjectStyle({ ...object.inheritedStyle, ...object.sourceStyle })
    const content = object.kind !== 'program' && originalContent?.kind === 'element'
      ? { ...originalContent, attributes: { ...originalContent.attributes, ...(originalContent.sourceStyle !== undefined ? { 'data-guoling-measured-root': '', ...(object.kind === 'group' ? { 'data-guoling-measured-group': '' } : {}) } : {}) },
        ...(object.kind === 'group' && originalContent.sourceStyle !== undefined ? { sourceStyle: measuredStyle } : {}),
        style: measuredFragmentBoxStyle(originalContent.style) } : originalContent
    // An unmeasured child still uses its ancestor selectors (e.g. a zero-height
    // image inside a padded frame). Keep that subtree only when it has one owner.
    const ownsSubtree = !object.children.length && !object.decorations.some(decoration => decoration.interleaves)
    const needsSourceScope = object.kind !== 'group' || object.sourceRegions.some(region => region.reason === 'not-laid-out')
    const localProgram = object === assembly.root && object.kind === 'program' && object.sourcePath.length > 0
    const staticSlide = options.page && object.style['animation-name'] === 'none'
    const staticText = staticSlide && object.kind === 'text'
    const singleLabel = staticText && originalContent?.kind === 'element'
      && ['block', 'inline', 'inline-block'].includes(object.style.display ?? '')
      && !['a', 'label', 'summary'].includes(originalContent.tagName)
      && !['role', 'tabindex', 'contenteditable'].some(name => name in originalContent.attributes)
      && originalContent.children.every(child => child.kind !== 'element')
    const sourceScope = localProgram
      ? retainedMeasurementScopeHtml(assembly.source, object.sourcePath, { programOrigin: { x: object.frame.transform[4], y: object.frame.transform[5], viewport: assembly.viewport } })
      : !object.retainedSource && ownsSubtree && needsSourceScope && object.sourceStyle !== undefined && object.sourcePath.length
      ? retainedMeasurementScopeHtml(assembly.source, object.sourcePath, {
        measuredBlock: staticSlide && object.style.display === 'block',
        measuredBlockFontSize: staticText ? object.style['font-size'] : undefined, singleLabel,
      }) : undefined
    let html = object.retainedSource?.html ?? sourceScope ?? object.program?.html ?? (content ? contentHtml(content, serialization) : '')
    const retained = sourceScope ? '' : backgroundDecorationHtml(object, serialization) + object.sourceRegions.map(region => region.html).join('')
    if (retained) {
      const closing = content?.kind === 'element' && !VOID.has(content.tagName) ? `</${content.tagName}>` : ''
      html = closing && html.endsWith(closing) ? html.slice(0, -closing.length) + retained + closing : html + retained
    }
    // Inspect the actual opaque output, including retained scopes and source
    // regions. A valid native request cannot become an empty custom element.
    const alreadyDiagnosed = professional?.kind === 'web' && professional.diagnostic.code === 'html-professional-declaration-retained'
    const programChildren: ContentObjectDraft[] = []
    html = resolveRetainedHtmlDeclarations(html, object, alreadyDiagnosed ? undefined : issue => diagnostics.push(issue),
      (slot, native) => programChildren.push(makeDraft(slot, native)))
    const sourceCss = assembly.sourceCss
    const supportCss = object.sourcePath.length === 0 && object.kind === 'program'
      ? assembly.source.themeCss
      : [...new Set([assembly.source.themeCss, sourceCss, assembly.supportCss,
        ...(object.kind !== 'program' && !object.retainedSource && !sourceScope && object.sourceStyle !== undefined
          ? [measuredFragmentDocumentCss(Boolean(options.flow)), measuredFragmentRootCss('[data-guoling-measured-root]', Boolean(options.flow)),
            ...(object.kind === 'group' ? ['[data-guoling-measured-group]{display:block!important;padding:0!important;gap:0!important;align-items:normal!important;justify-content:normal!important}'] : [])] : [])].filter((css): css is string => !!css))].join('\n')
    const data: JsonObject = { html, ...(supportCss ? { css: supportCss } : {}),
      ...(object.kind === 'program' && options.modules ? { modules: options.modules } : {}),
      ...(Object.keys(resourceBindings).length ? { resourceBindings } : {}) }
    return { definitionId: definition.id, name: object.label, data,
      frame: { width: object.frame.width, height: object.frame.height, transform: [...object.frame.transform] } as ComponentFrame,
      style: object.retainedSource || sourceScope ? {} : object.kind === 'program' ? htmlObjectStyle(object.style, false) : measuredStyle,
      ...(object.kind === 'group' ? { children: orderedChildren(object).map(draft) } : programChildren.length ? { children: programChildren } : {}) }
  }
  const rootStyle = assembly.root.style
  const rootColor = rootStyle['background-color']
  const hasColor = Boolean(rootColor && !['transparent', 'rgba(0, 0, 0, 0)'].includes(rootColor))
  const complexRootPaint = ['background-image', 'box-shadow', 'clip-path', 'mask-image', '-webkit-mask-image', 'filter', 'backdrop-filter']
    .some(name => Boolean(rootStyle[name] && rootStyle[name] !== 'none'))
    || parseFloat(rootStyle['outline-width'] ?? '0') > 0 && rootStyle['outline-style'] !== 'none'
    || ['top', 'right', 'bottom', 'left'].some(side => parseFloat(rootStyle[`border-${side}-width`] ?? '0') > 0 && rootStyle[`border-${side}-style`] !== 'none')
    || Number(rootStyle.opacity ?? '1') < 1 || Boolean(Object.keys(assembly.root.pseudoElements).length)
  if (options.flow && assembly.root.kind !== 'program' && (assembly.flowCoupled || complexRootPaint || !options.flowPage && hasColor)) {
    const html = resolveRetainedHtmlDeclarations(assembly.source.html, assembly.root, issue => diagnostics.push(issue))
    const definition = definitionFor(WEB_DEFINITIONS.find(value => value.id === 'guoling.web')!)
    // One responsive DOM owns the coupled CSS/disclosure layout. Do not turn its
    // descendants into a fixed free-frame stage or stamp used pixel heights into it.
    const root: ContentObjectDraft = { definitionId: definition.id, data: {
      html,
      ...(assembly.source.themeCss ? { css: assembly.source.themeCss } : {}),
      ...(Object.keys(resourceBindings).length ? { resourceBindings } : {}),
    }, frame: { width: assembly.root.frame.width, height: assembly.root.frame.height, transform: [1, 0, 0, 1, 0, 0] } }
    return { draft: root, definitions: [...definitions.values()], diagnostics }
  }
  if (options.flow && assembly.root.kind === 'group' && assembly.root.children.length) {
    // Independent text/images remain professional or atomic Web reading blocks.
    const roots = assembly.root.children.map(draft)
    return { draft: roots[0]!, drafts: roots, definitions: [...definitions.values()], diagnostics,
      ...(options.flowPage && hasColor ? { flowBackgroundColor: rootColor } : {}) }
  }
  const page = options.page && pageHtmlAssembly(assembly, options.page, options.admittedResourceBindings ?? resourceBindings, orderedChildren)
  if (page) {
    diagnostics.push(...page.diagnostics)
    const roots = orderedChildren({ ...assembly.root, children: page.roots, decorations: [] }).map(draft)
    return { draft: roots[0] ?? draft(assembly.root), drafts: roots, definitions: [...definitions.values()], diagnostics, pageLayout: true,
      ...(page.background ? { pageBackground: page.background } : {}) }
  }
  const root = draft(assembly.root)
  return { draft: root, definitions: [...definitions.values()], diagnostics }
}

function documentBodyFrom(document: DefaultTreeAdapterTypes.Document): Element {
  const root = document.childNodes.find(isElement)
  const body = root?.childNodes.find(node => isElement(node) && node.tagName === 'body')
  if (!body || !isElement(body)) throw new Error('HTML 没有可解析的正文')
  return body
}
function documentBody(html: string): Element { return documentBodyFrom(parse(html)) }
function atPath(body: Element, path: readonly number[]): Element {
  let current: Node = body
  for (const index of path) {
    if (!isElement(current) || !current.childNodes[index]) throw new Error('当前投影路径已不存在')
    current = current.childNodes[index]!
  }
  if (!isElement(current)) throw new Error('当前投影路径不是内容对象')
  return current
}
function allElements(root: Element): Element[] {
  return [root, ...root.childNodes.flatMap(node => isElement(node) ? allElements(node) : [])]
}
/** Text changes do not alter the tree shape; inserted or removed nodes require an author anchor. */
function shape(node: Node): string {
  return isElement(node) ? `${node.namespaceURI}:${node.tagName}(${node.childNodes.filter(isElement).map(shape).join(',')})` : node.nodeName
}

export function projectedHtmlElements(html: string, projection: HtmlContentProjection, instanceIds: readonly string[]): Map<string, Element> {
  const before = documentBody(projection.html), after = documentBody(html)
  const nodes = allElements(after), beforeNodes = allElements(before)
  const sameShape = shape(before) === shape(after)
  const result = new Map<string, Element>()
  for (const instanceId of instanceIds) {
    const entry = projection.entries.find(value => value.instanceId === instanceId)
    if (!entry) throw new Error(`软件投影缺少目标映射：${instanceId}`)
    const prior = atPath(before, entry.sourcePath)
    const anchor = attr(prior, 'id')
    const anchors = anchor ? nodes.filter(node => attr(node, 'id') === anchor) : []
    const beforeAnchors = anchor ? beforeNodes.filter(node => attr(node, 'id') === anchor) : []
    let node: Element | undefined = anchors.length === 1 && beforeAnchors.length === 1 ? anchors[0] : undefined
    if (!node) {
      const signature = serializeOuter(prior)
      const matches = nodes.filter(candidate => serializeOuter(candidate) === signature)
      if (matches.length === 1 && beforeNodes.filter(candidate => serializeOuter(candidate) === signature).length === 1) node = matches[0]
    }
    if (!node && sameShape) {
      // Ignore whitespace-only nodes when translating a path; source formatting may change.
      const ancestors: Element[] = []
      let current: Element = prior
      while (current !== before) { ancestors.unshift(current); current = current.parentNode as Element }
      node = after
      let parent = before
      for (const child of ancestors) {
        const siblings = parent.childNodes.filter(isElement)
        const nextSiblings: Element[] = node?.childNodes.filter(isElement) ?? []
        // An unchanged sibling that moved disproves positional identity for this gap.
        const moved = siblings.some((sibling, index) => {
          const signature = serializeOuter(sibling)
          const matches = nextSiblings.flatMap((candidate, nextIndex) => serializeOuter(candidate) === signature ? [nextIndex] : [])
          return matches.length === 1 && siblings.filter(candidate => serializeOuter(candidate) === signature).length === 1 && matches[0] !== index
        })
        if (moved) { node = undefined; break }
        const index = siblings.indexOf(child)
        node = nextSiblings[index]
        parent = child
      }
    }
    if (!node) throw new Error(`局部目标映射有歧义，原对象和输入均保留：${instanceId}。content 只修改原对象内容；若要重做已授权范围的整体布局，请沿用该范围路径使用 intent: "redo"；若只追加独立内容，使用 intent: "insert"，它不会替换原对象。`)
    result.set(instanceId, node)
  }
  return result
}

function cloneWithout(node: Node, skip: Set<Element>): Node | undefined {
  if (isElement(node)) {
    if (skip.has(node)) return undefined
    return { ...node, attrs: node.attrs.map(value => ({ ...value })),
      childNodes: node.childNodes.flatMap(child => { const cloned = cloneWithout(child, skip); return cloned ? [cloned] : [] }) }
  }
  return { ...node }
}

/** Target extraction precedes resource admission, so unrelated full-page input cannot add assets. */
export function localHtmlInputs(project: CourseProjectV10, request: ContentChangeRequest): { instanceId: string; html: string; unchanged?: boolean }[] {
  if (request.source.kind !== 'html') throw new Error('当前源不是 HTML')
  const ids = htmlContentTargetIds(project, request)
  if (request.source.scope !== 'projection') {
    const roots = request.target.kind === 'instance' ? [request.target.instanceId] : containerChildIds(project, request.target.container)
    // A program owns its HTML independently of its native child plane.
    // Other mixed groups still need their current mapped projection.
    if (roots.length === 1) {
      const instance = project.instances[roots[0]!]!, definition = project.definitions[instance.definitionId]
      const implementation = instance.implementationOverride ?? definition?.implementation
      const key = implementation?.kind === 'builtin' ? implementation.key : componentDefinitionBuiltinKey(definition)
      if (!instance.childIds?.length || key === 'guoling.html-program') return [{ instanceId: instance.id, html: request.source.html }]
    }
    // A read-back projection passed as complete content can still modify its mapped objects.
    // Independent replacement programs take redo's assembly path and never enter this mapper.
    if (!request.projection) throw new Error('编组内容修改需要当前软件投影；独立新内容可沿同一范围使用 intent: "redo"')
  }
  if (!request.projection) throw new Error('整页输入缺少当前软件投影，未扩大修改范围')
  const mapped = projectedHtmlElements(request.source.html, request.projection, ids)
  const previous = projectedHtmlElements(request.projection.html, request.projection, ids)
  return ids.map(instanceId => {
    const instance = project.instances[instanceId]!
    const node = mapped.get(instanceId)!
    const entry = request.projection!.entries.find(value => value.instanceId === instanceId)!
    const implementation = instance.implementationOverride ?? project.definitions[instance.definitionId]?.implementation
    const data = instance.data
    const authorHtml = data && typeof data === 'object' && !Array.isArray(data) ? data.html : undefined
    if (!entry.sourcePath.length && implementation?.kind === 'builtin'
      && (implementation.key === 'guoling.html-program' || implementation.key === 'guoling.web'
        && typeof authorHtml === 'string' && htmlDocumentKind(authorHtml) === 'document')) {
      return { instanceId, html: request.source.kind === 'html' ? request.source.html : '' }
    }
    const skip = new Set((instance.childIds ?? []).map(id => mapped.get(id)).filter((value): value is Element => !!value))
    const cloned = cloneWithout(node, skip) as Element
    if (cloned.tagName === 'body') { cloned.tagName = 'div'; cloned.nodeName = 'div' }
    const prior = cloneWithout(previous.get(instanceId)!, new Set((instance.childIds ?? []).map(id => previous.get(id)).filter((value): value is Element => !!value))) as Element
    return { instanceId, html: serializeOuter(cloned), unchanged: serializeOuter(cloned) === serializeOuter(prior) }
  })
}

export function htmlForAssembly(request: ContentChangeRequest): string {
  if (request.source.kind !== 'html') throw new Error('当前源不是 HTML')
  if (request.source.scope !== 'projection' || request.target.kind !== 'instance') return request.source.html
  if (!request.projection) throw new Error('整页输入缺少当前软件投影，未扩大重做范围')
  const node = projectedHtmlElements(request.source.html, request.projection, [request.target.instanceId]).get(request.target.instanceId)!
  if (node.tagName === 'body') return request.source.html
  const document = parse(request.source.html), body = documentBodyFrom(document)
  const head = document.childNodes.find(isElement)?.childNodes.find(child => isElement(child) && child.tagName === 'head')
  // The selected body region is the assembly scope; its document styles, language
  // and resource declarations remain its rendering context. Ordinary fragments
  // without a document context retain their existing fragment sizing behavior.
  if (htmlDocumentKind(request.source.html) === 'fragment' && (!head || !isElement(head) || !head.childNodes.length)) return serializeOuter(node)
  body.childNodes = [node]
  node.parentNode = body
  return serialize(document)
}

/** A selected region keeps content bounds even when its document CSS context is retained. */
export function htmlAssemblyFraming(request: ContentChangeRequest): 'content' | 'viewport' | undefined {
  if (request.intent !== 'redo' && request.intent !== 'insert') return undefined
  if (request.target.kind === 'container') return request.intent === 'redo' && request.target.container.kind === 'surface' ? 'viewport' : undefined
  if (request.source.kind !== 'html' || request.source.scope !== 'projection') return undefined
  const instanceId = request.target.instanceId
  return request.projection?.entries.find(entry => entry.instanceId === instanceId)?.sourcePath.length ? 'content' : undefined
}

/** Existing computed outer appearance survives a content edit; nested formatting remains author content. */
export function preserveHtmlOuterStyle(previous: string, next: string): string {
  const oldDocument = parse(previous), nextDocument = parse(next)
  const oldBody = documentBodyFrom(oldDocument), body = documentBodyFrom(nextDocument)
  const oldRoots = oldBody.childNodes.filter(isElement)
  const roots = body.childNodes.filter(isElement)
  if (oldRoots.length === 1 && roots.length === 1 && oldRoots[0]!.tagName === roots[0]!.tagName) {
    roots[0]!.attrs = roots[0]!.attrs.filter(value => value.name !== 'style')
    const style = oldRoots[0]!.attrs.find(value => value.name === 'style')
    if (style) roots[0]!.attrs.push({ ...style })
  }
  if (htmlDocumentKind(next) === 'document') return serialize(nextDocument)
  if (htmlDocumentKind(previous) === 'document') {
    // A local fragment changes this body's content, not its document resources,
    // language, body attributes or doctype. Newly authored fragment styles stay usable.
    oldBody.childNodes = body.childNodes
    oldBody.childNodes.forEach(node => { node.parentNode = oldBody })
    const headOf = (document: DefaultTreeAdapterTypes.Document) => document.childNodes.find(isElement)?.childNodes
      .find((node): node is Element => isElement(node) && node.tagName === 'head')
    const head = headOf(oldDocument), newHead = headOf(nextDocument)
    if (head && newHead) for (const node of newHead.childNodes) { node.parentNode = head; head.childNodes.push(node) }
    return serialize(oldDocument)
  }
  // parse() moves leading fragment styles and resource declarations into head.
  // Keep both parts without promoting a local edit to a full document.
  const head = nextDocument.childNodes.find(isElement)?.childNodes
    .find((node): node is Element => isElement(node) && node.tagName === 'head')
  return (head ? serialize(head) : '') + serialize(body)
}
