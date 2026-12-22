import { isSourceDocumentModel, type DocumentModel, type DocumentSnapshot } from '../../shared/workbench/document'
import type { ToolTarget, TextFragmentTarget } from '../../shared/workbench/tools'
import type { ExecutionContentOutput } from '../../shared/workbench/execution'
import { documentDigest } from '../documents/documentDigest'
import { modelToProjectData } from '../v2/glxDocumentModel'
import { blocksForPage } from '../v2/guolingProject'
import { programTextLookup, replaceProgramText } from '../../shared/html/programTextBindings'
import { pageSources, replacePageSource, type PageSource } from '../../shared/html/pageSources'
import { htmlAuthorRead, rawPageRange } from './htmlAuthorRead'
import { equalComponentValue } from '../../shared/componentValue'
import { analyzeHtmlAuthoringRecords, patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../shared/html/htmlAuthoringRecords'
import { decodeHtmlEntities, indexHtmlElements, parseHtmlStartTag, scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { escapeHtmlAttribute, escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { hasHtmlItemAddress, locateHtmlAuthorRecordSource } from '../../shared/html/htmlSourceLocator'
import { componentAuthorRecordSchema } from '../../shared/html/preview/contracts'
import { anchorOwnedDocumentAuthoring } from '../../shared/html/ownedDocumentIdentity'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { resourceContentSha256 } from '../../shared/resourceContent'
import { sequenceSourceEditRanges } from '../../shared/document/sourceMerge'
import { parseDocumentMarkdown } from '../../shared/document/markdown'
import { readHtmlDocumentText, type DocumentHtmlNode } from '../../shared/document/htmlText'
import { parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { allocateTextSelectionReplacement } from '../../shared/document/textSelectionReplacement'

export type HtmlAuthorFieldTarget = Extract<ToolTarget, { kind: 'html-author-field' }>
/** A dynamic HTML spot owns a decoded content field; the software wrapper is never model content. */
export function readHtmlAuthorField(model: DocumentModel, target: HtmlAuthorFieldTarget) {
  if (model.resources.glx || !isSourceDocumentModel(model)) throw new Error('HTML 作者字段需要源文档')
  const records = readHtmlAuthoringRecords(model.source)
  const frozen = componentAuthorRecordSchema.parse(target.record), current = records[target.authorKey]
  const identity = (record: typeof frozen) => ({ kind: record.kind, scope: record.scope, binding: record.binding })
  if (target.field !== (frozen.kind === 'text' ? 'text' : 'src')) throw new Error('HTML 作者字段类型已改变')
  if (current && !equalComponentValue(identity(current), identity(frozen))) throw new Error('HTML 作者字段绑定已改变，请重新选择')
  // A captured spot supplies its binding when no record exists yet. Its old
  // overrides are never current data after a human undo removes that record.
  const record = current ?? { ...frozen, overrides: {} }
  if (target.source) {
    const { from, to } = target.source
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > model.source.length) throw new Error('HTML 正文字段范围已失效')
    return { records, record, identity: identity(record), value: current?.overrides[target.field] ?? decodeHtmlEntities(model.source.slice(from, to).replace(/\r\n?/g, '\n')) }
  }
  return { records, record, identity: identity(record), value: record.overrides[target.field] ?? record.binding.baseline }
}
function encodedHtmlAuthorField(target: HtmlAuthorFieldTarget, content: string): string {
  return target.field === 'src' ? escapeHtmlAttribute(content, target.source?.quote ?? '') : escapeHtmlText(content)
}
/** Follow a source-backed field with the same range mechanics as source selections.
 * Cards may follow an edit inside the field to show a conflict; write handles may not. */
export function mapHtmlAuthorFieldTarget(before: string, after: string, target: HtmlAuthorFieldTarget, followInside = false): HtmlAuthorFieldTarget {
  if (!target.source || before === after) return target
  const recorded = readHtmlAuthoringRecords(after)[target.authorKey]
  if (recorded) {
    const previous = locateHtmlAuthorRecordSource(before, target.record, target.authorKey, true)
    const anchored = recorded.binding.path.at(-1)?.attributes?.['data-cw-author-key'] === target.authorKey
    const previousAnchor = previous?.path.at(-1)?.attributes?.['data-cw-author-key'] === target.authorKey
    const samePath = (path: typeof recorded.binding.path) => path.map(step => ({ tag: step.tag, index: step.index }))
    if (!anchored || previous?.valueSpan?.start !== target.source.from || previous.valueSpan.end !== target.source.to
      || recorded.kind !== target.record.kind || !equalComponentValue(recorded.scope, target.record.scope)
      || !equalComponentValue(recorded.binding.context, target.record.binding.context)
      || !previousAnchor && !equalComponentValue(samePath(recorded.binding.path), samePath(target.record.binding.path)))
      throw new Error('HTML 作者字段已重新绑定，请重新选择')
    const located = locateHtmlAuthorRecordSource(after, recorded, target.authorKey, true)
    if (!located?.valueSpan) throw new Error('HTML 作者字段源节点已不存在')
    const { start: from, end: to } = located.valueSpan, quote = after[from - 1]
    return { ...target, record: structuredClone(recorded), source: { from, to,
      ...(target.field === 'src' ? { quote: quote === '"' || quote === "'" ? quote : '' } : {}) } }
  }
  const { from, to } = target.source, end = to + after.length - before.length
  const attrs = target.record.binding.path.at(-1)?.attributes
  const id = attrs?.id, anchor = attrs?.['data-cw-author-key']
  if (anchor || hasHtmlItemAddress(target.record) || target.record.binding.path.some(step => !!step.attributes?.id)) {
    // Moving two identical labels can leave their old byte ranges untouched.
    // Follow a complete field by its unique DOM address, including its control.
    const old = locateHtmlAuthorRecordSource(before, target.record, target.authorKey, 'relocate')
    if (!old?.valueSpan) throw new Error('HTML 原正文位置不唯一，请重新选择')
    if (old.valueSpan.start === from && old.valueSpan.end === to) {
      const next = locateHtmlAuthorRecordSource(after, target.record, target.authorKey, 'relocate')
      if (!next?.valueSpan || id && next.path.at(-1)?.attributes?.id !== id
        || old.path.at(-1)?.tag !== next.path.at(-1)?.tag
        || (id || anchor) && !equalComponentValue(old.scope, next.scope))
        throw new Error('HTML 正文位置已变化，请重新选择')
      if (!followInside && old.value !== next.value) throw new Error('原 HTML 正文字段已被其他操作改动，请重新选择')
      let verifyRange = old.positional || next.positional
      if (!verifyRange && target.field === 'text' && (old.hasTextSiblings || next.hasTextSiblings)) {
        const start = parseHtmlStartTag(before, old.elementSpan.start)?.end
        const nextStart = parseHtmlStartTag(after, next.elementSpan.start)?.end
        verifyRange = !start || !nextStart || before.slice(start, from) !== after.slice(nextStart, next.valueSpan.start)
          || before.slice(to, old.elementSpan.end) !== after.slice(next.valueSpan.end, next.elementSpan.end)
      }
      if (verifyRange) {
        const mapped = mapSequenceRange(before, after, target.source, followInside)
        if (mapped.from !== next.valueSpan.start || mapped.to !== next.valueSpan.end) throw new Error('HTML 正文位置已变化，请重新选择')
      }
      const quote = after[next.valueSpan.start - 1]
      return { ...target, source: { from: next.valueSpan.start, to: next.valueSpan.end,
        ...(target.field === 'src' ? { quote: quote === '"' || quote === "'" ? quote : '' } : {}) } }
    }
  }
  const inside = followInside && end >= from && before.slice(0, from) === after.slice(0, from) && before.slice(to) === after.slice(end)
  const source = inside ? { ...target.source, to: end } : mapSequenceRange(before, after, target.source)
  // A prefix or suffix typed into an anonymous text run is also a change to
  // the selected field, even when the original substring still matches.
  if (target.field === 'text' && !followInside && (before[from - 1] !== after[source.from - 1] || before[to] !== after[source.to])) {
    const whole = (html: string, start: number, end: number) => scanHtmlSource(html).tokens.some(token =>
      token.kind === 'text' && token.span.start === start && token.span.end === end)
    if (whole(before, from, to) && !whole(after, source.from, source.to)) throw new Error('HTML 原文字已变化，请重新选择')
  }
  return { ...target, source }
}
/** Re-prepare from the latest source, preserving every unrelated author field and author-authored byte. */
export function prepareHtmlAuthorFieldSource(model: DocumentModel, target: HtmlAuthorFieldTarget, content: string): string {
  return prepareHtmlAuthorFieldEdit(model, target, content).source
}
/** A reused DOM node can display a different record on every click. Resolve the
 * actual writer against this revision, as for an edit on the canvas. */
export function htmlProgramTextOrigin(source: string, files: readonly PageSource[], target: ToolTarget, purpose: 'edit' | 'describe' = 'edit') {
  if (target.kind !== 'html-author-field' || target.source || target.field !== 'text') return
  const { binding, scope, overrides } = target.record
  if (overrides.text !== undefined
    || binding.textSlot || (binding.textIndex ?? 0) !== 0 || scope?.['document:path'] || scope?.['html:frame']) return
  return programTextLookup(source, files.filter(file => file.script), purpose)({
    domPath: binding.path.map(({ tag, index }) => ({ name: tag, index })), rawText: binding.baseline,
  })
}

function htmlProgramText(model: DocumentModel, target: HtmlAuthorFieldTarget, record: HtmlAuthorFieldTarget['record']) {
  if (model.kind !== 'text' || target.field !== 'text') return
  const view = htmlAuthorRead(model.source)
  const origin = htmlProgramTextOrigin(view.source, pageSources(view.source, model.resources).files, { ...target, record })
  return origin === undefined ? undefined : { origin, view }
}

export function prepareHtmlAuthorFieldEdit(model: DocumentModel, target: HtmlAuthorFieldTarget, content: string,
  authorizeSource?: (owner: ToolTarget) => void) {
  const { records, record } = readHtmlAuthorField(model, target)
  if (!isSourceDocumentModel(model)) throw new Error('HTML 作者字段需要源文档')
  const changedSpan = (before: string, after: string) => {
    if (before === after) return []
    let from = 0, to = before.length, end = after.length
    while (from < to && from < end && before[from] === after[from]) from++
    while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end-- }
    return [{ from, to, inserted: end - from }]
  }
  if (target.source) {
    const encoded = encodedHtmlAuthorField(target, content)
    const source = model.source.slice(0, target.source.from) + encoded + model.source.slice(target.source.to)
    const splices = source === model.source ? [] : [{ from: target.source.from, to: target.source.to, inserted: encoded.length }]
    if (!records[target.authorKey]) return { source, splices }
    // A first drag can add the existing geometry owner while this source edit is in flight.
    // Keep that owner's other fields and make the edited source the sole content value.
    const overrides = { ...record.overrides }; delete overrides[target.field]
    records[target.authorKey] = { ...record, binding: { ...record.binding, baseline: content }, overrides }
    const updated = patchHtmlAuthoringRecords(source, records)
    return { source: updated, splices: [...splices, ...changedSpan(source, updated)] }
  }
  const program = authorizeSource && htmlProgramText(model, target, record)
  if (program && authorizeSource) {
    const { origin, view } = program
    if (!origin?.range) throw new Error('无法唯一定位这处动态文字的程序数据，保留原稿。')
    const { path, text } = origin.file
    const owner = path ? { kind: 'source-asset' as const, path } : { kind: 'markdown-range' as const, ...rawPageRange(view, origin.range) }
    authorizeSource(owner)
    const next = content === origin.value ? text : replaceProgramText(origin, content)
    if (next === undefined) throw new Error(typeof origin.literal === 'number' ? '这处文字来自程序数字，请输入数字。' : '程序数据已变化，请重新点选要修改的文字。')
    let { source, resources } = model
    if (owner.kind === 'source-asset') resources = replacePageSource(resources, owner.path, next)
    else {
      const value = next.slice(origin.range.from, origin.range.to + next.length - text.length)
      source = source.slice(0, owner.from) + value + source.slice(owner.to)
    }
    const splices = changedSpan(model.source, source)
    const updated = { ...record, binding: { ...record.binding, baseline: content } }
    if (records[target.authorKey]) {
      records[target.authorKey] = updated
      source = patchHtmlAuthoringRecords(source, records, {}, splices)
    }
    return { source, resources, splices, acknowledged: { ...target, record: updated } }
  }
  records[target.authorKey] = { ...structuredClone(record), overrides: { ...record.overrides, [target.field]: content } }
  const source = patchHtmlAuthoringRecords(model.source, records)
  return { source, splices: changedSpan(model.source, source) }
}

/** Source-side binding facts, without unrelated text/image fields or software records. */
function htmlAuthorFieldSourceIdentity(source: string, target: HtmlAuthorFieldTarget): unknown {
  const childPath = target.record.scope?.['document:path']
  if (childPath) {
    // Comparing the wrapper alone loses the program that owns a nested
    // caption. Use the same parser boundary as the authoring writer.
    let child: string | undefined
    anchorOwnedDocumentAuthoring(source, childPath, html => { child = html; return html })
    if (child === undefined) throw new Error('原子文档已不存在，请重新选择文字。')
    source = child
  }
  // A first drag installs the frame bridge alongside the author records.
  // None of the software regions is a change to the author's program.
  const document = parse(analyzeHtmlAuthoringRecords(source).source), scripts: unknown[] = []
  type Element = DefaultTreeAdapterTypes.Element
  const children = (node: DefaultTreeAdapterTypes.ParentNode) => node.childNodes.filter((child): child is Element => 'tagName' in child)
  const attributes = (element: Element) => Object.fromEntries(element.attrs.filter(attribute => attribute.name !== 'style').map(attribute => [attribute.name, attribute.value]))
  const content = (node: DefaultTreeAdapterTypes.ParentNode): string => node.childNodes.map(child => child.nodeName === '#text'
    ? (child as DefaultTreeAdapterTypes.TextNode).value : 'childNodes' in child ? content(child) : '').join('')
  const visit = (node: DefaultTreeAdapterTypes.ParentNode) => {
    for (const element of children(node)) {
      const attrs = attributes(element)
      if (element.tagName === 'script') scripts.push({ attributes: attrs, content: content(element) })
      visit(element)
    }
  }
  visit(document)
  const root = children(document).find(element => element.tagName === 'html')
  const trace = (path: typeof target.record.binding.path, includeText: boolean) => {
    let candidates = root ? [root] : []
    const steps: unknown[] = []
    for (const step of path) {
      candidates = candidates.flatMap(parent => children(parent).filter(element => element.tagName === step.tag
        && Object.entries(step.attributes ?? {}).every(([name, value]) => name === 'class'
          ? value.split(/\s+/).every(token => (attributes(element).class ?? '').split(/\s+/).includes(token)) : attributes(element)[name] === value)))
      steps.push(candidates.length === 1 ? attributes(candidates[0]!) : null)
    }
    // Runtime scope can distinguish nodes a static parse cannot. Such siblings are
    // not evidence about this field, so their body text must not become its CAS.
    const element = candidates.length === 1 ? candidates[0] : undefined
    return { steps, value: !element ? undefined : includeText ? content(element) : target.field === 'src' ? attributes(element).src
      : element.childNodes.filter(child => child.nodeName === '#text').map(child => (child as DefaultTreeAdapterTypes.TextNode).value)[target.record.binding.textIndex ?? 0] }
  }
  return { scripts, target: trace(target.record.binding.path, false), context: target.record.binding.context?.map(value => trace(value.path, true)) }
}

export function textSelectionTarget<T extends ToolTarget>(model: DocumentModel, targets: readonly T[]): T | Extract<ToolTarget, { kind: 'text-selection' }>
export function textSelectionTarget(model: DocumentModel, targets: readonly ToolTarget[]): ToolTarget {
  if (!targets.length) throw new Error('选区为空，不会扩大到整份文档。')
  if (targets.length === 1 && (model.kind !== 'markdown' || targets[0].kind === 'text-selection')) return targets[0]
  const fragments: Extract<ToolTarget, { kind: 'text-selection' }>['fragments'] = []
  for (const target of targets) {
    if (target.kind !== 'markdown-range') throw new Error('当前选区包含非文字内容，请使用对象内容入口')
    if (target.from >= target.to) continue
    readEditableTargetContent(model, target)
    const previous = fragments.at(-1)?.target
    let separatorBefore = ''
    if (previous) {
      if (target.from < previous.to) throw new Error('正文选区顺序或范围无效')
      const gap = model.source.slice(previous.to, target.from)
      separatorBefore = /\r?\n[\s]*\r?\n/.test(gap) ? '\n\n' : /[\r\n]/.test(gap) ? '\n' : ''
    }
    fragments.push({ target: structuredClone(target), ...(separatorBefore ? { separatorBefore } : {}) })
  }
  if (!fragments.length) throw new Error('选区为空，不会扩大到整份文档。')
  return { kind: 'text-selection', fragments }
}

export function readEditableTargetContent(model: DocumentModel, target: ToolTarget): { text: string; format: 'text' | 'markdown' | 'html' } {
  if (target.kind === 'text-selection') {
    if (!target.fragments.length) throw new Error('选区为空，不会扩大到整份文档。')
    const parsed = model.kind === 'markdown' ? parseDocumentMarkdown(model.source, { target: 'file', createId: () => crypto.randomUUID() }) : undefined
    const units = parsed?.status === 'valid' ? parsed.sourceMap.blocks.flatMap(block => block.slots.flatMap(slot => slot.units)) : undefined
    const text = target.fragments.map(({ target: range, separatorBefore }) => {
      if (range.kind !== 'markdown-range') throw new Error('正文选区范围无效')
      const raw = readTarget(model, range) as string
      const value = units?.filter(unit => !unit.barrier && unit.from >= range.from && unit.to <= range.to).map(unit => unit.text).join('') ?? raw
      return (separatorBefore ?? '') + value
    }).join('')
    return { text, format: 'text' }
  }
  if (target.kind === 'html-author-field') return { text: readHtmlAuthorField(model, target).value, format: 'text' }
  if (target.kind === 'markdown-range') return { text: readTarget(model, target) as string, format: model.kind === 'markdown' ? 'markdown' : 'text' }
  throw new Error('当前目标不是可直接改写的正文')
}

/** Rich source projection does not make unmarked replacement text an HTML formatting reset. */
export function editableReplacementFormat(content: string, representation: 'text' | 'markdown' | 'html'): 'text' | 'html' {
  if (representation !== 'html') return 'text'
  const nodes = parseFragment(content).childNodes
  // Use the same HTML parser as replacement: actual markup and character references
  // retain their existing semantics; ordinary text inherits the selected inline marks.
  const plain = nodes.every(node => node.nodeName === '#text')
    && nodes.map(node => (node as DefaultTreeAdapterTypes.TextNode).value).join('') === content.replace(/\r\n?/g, '\n')
  return plain ? 'text' : 'html'
}
/** Both visible selection entry points and Main use the same current-content eligibility. */
export function prepareExecutionContentOutput(snapshot: DocumentSnapshot, target: ToolTarget): ExecutionContentOutput | undefined {
  if (target.kind !== 'markdown-range' && target.kind !== 'html-author-field' && target.kind !== 'text-selection') return undefined
  try { readTarget(snapshot.model, target) } catch { return undefined }
  return { kind: 'content', documentId: snapshot.documentId, target: structuredClone(target) }
}
/** Content-only replacement is partitioned by the existing text diff; no source gap or platform address comes from the model. */
export function planTextSelectionReplacement(model: DocumentModel, target: Extract<ToolTarget, { kind: 'text-selection' }>, content: string,
  format: 'text' | 'html' = 'text'): { target: TextFragmentTarget; content: string; format: 'text' | 'html' }[] {
  const fragments = target.fragments.map(fragment => ({ ...fragment, text: readTarget(model, fragment.target) as string }))
  const next = format === 'html' ? parseEditableInlineHtml(content) : content
  const allocations = allocateTextSelectionReplacement(fragments, next)
  return fragments.map((fragment, index) => ({ target: fragment.target, content: allocations[index]!.text, format: 'text' }))
}

function parseEditableInlineHtml(html: string): string {
  const project = (node: DefaultTreeAdapterTypes.ChildNode): DocumentHtmlNode[] => {
    if (node.nodeName === '#text') return [{ kind: 'text', text: (node as DefaultTreeAdapterTypes.TextNode).value }]
    if (!('tagName' in node)) return []
    if (['script', 'style', 'iframe', 'img', 'video', 'audio', 'object', 'svg', 'canvas', 'table', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(node.tagName))
      throw new Error('文字字段不能承载媒体、程序或独立块结构；返回的内容已保留，请使用对象内容修改入口')
    const element: DocumentHtmlNode = { kind: 'element', tagName: node.tagName,
      attributes: Object.fromEntries(node.attrs.map(attribute => [attribute.name, attribute.value])), children: node.childNodes.flatMap(project) }
    return node.tagName === 'p' || node.tagName === 'div' ? [element, { kind: 'element', tagName: 'br', attributes: {}, children: [] }] : [element]
  }
  const nodes = parseFragment(html).childNodes.flatMap(project)
  if (nodes.at(-1)?.kind === 'element' && (nodes.at(-1) as { tagName: string }).tagName === 'br'
    && /<\/(?:p|div)>\s*$/i.test(html)) nodes.pop()
  const parsed = readHtmlDocumentText(nodes, { createFormulaId: () => crypto.randomUUID() })
  return parsed.inlines.map(inline => inline.type === 'text' ? inline.text : '\uFFFC').join('')
}

/** A committed replacement carries its exact new extent; continuation never widens to an entire field. */
export function recoverEditableTargetAfterReplacement(model: DocumentModel, original: ToolTarget, content: string,
  _format?: 'text' | 'html'): ToolTarget | null {
  if (original.kind === 'html-author-field') {
    let target = original.source ? { ...original, source: { ...original.source, to: original.source.from + encodedHtmlAuthorField(original, content).length } } : original
    if (original.source && isSourceDocumentModel(model)) {
      const recorded = readHtmlAuthoringRecords(model.source)[original.authorKey]
      if (recorded && recorded.binding.path.at(-1)?.attributes?.['data-cw-author-key'] === original.authorKey
        && recorded.kind === original.record.kind && equalComponentValue(recorded.scope, original.record.scope)) {
        const located = locateHtmlAuthorRecordSource(model.source, recorded, original.authorKey, true)
        if (!located?.valueSpan) return null
        target = { ...original, record: recorded, source: { ...original.source, from: located.valueSpan.start, to: located.valueSpan.end } }
      }
    }
    return readHtmlAuthorField(model, target).value === content ? target : null
  }
  if (original.kind === 'markdown-range' && isSourceDocumentModel(model)) {
    const target = { ...original, to: original.from + content.length }
    return readTarget(model, target) === content ? target : null
  }
  return null
}

// A page address is a scope over its own states and blocks. An original file
// can be shared between pages, so a page grant never grants the file address.
export function containsTarget(allowed: ToolTarget, target: ToolTarget, model?: DocumentModel): boolean {
  if (target.kind === 'text-selection') return target.fragments.length > 0 && target.fragments.every(fragment =>
    fragment.target.kind === 'markdown-range' && containsTarget(allowed, fragment.target, model))
  if (allowed.kind === 'text-selection') return allowed.fragments.some(fragment =>
    fragment.target.kind === 'markdown-range' && containsTarget(fragment.target, target, model))
  if (target.kind === 'course-surface' || target.kind === 'course-instance' || target.kind === 'course-asset') {
    if (model) {
      try { readTarget(model, target) } catch { return false }
    }
    if (allowed.kind === 'document') return true
    if (target.kind === 'course-asset') return allowed.kind === 'course-asset' && allowed.assetId === target.assetId
    if (allowed.kind === 'course-surface') return allowed.surfaceId === target.surfaceId
      && (allowed.stateId === undefined || allowed.stateId === (target.stateId ?? null))
    return allowed.kind === 'course-instance' && target.kind === 'course-instance' && allowed.surfaceId === target.surfaceId
      && allowed.instanceId === target.instanceId && (allowed.stateId ?? null) === (target.stateId ?? null)
  }
  if (target.kind === 'document') return allowed.kind === 'document'
  if (model?.resources.glx) return false
  if (target.kind === 'source-asset') return allowed.kind === 'document' || allowed.kind === 'source-asset' && allowed.path === target.path
  if (target.kind === 'markdown-range') return allowed.kind === 'document'
    || allowed.kind === 'markdown-range' && target.from >= allowed.from && target.to <= allowed.to
  if (allowed.kind === 'document') return target.kind === 'html-author-field'
  if (allowed.kind === 'html-author-field' && target.kind === 'html-author-field')
    return allowed.authorKey === target.authorKey && allowed.field === target.field
      && (allowed.source ? target.source?.from === allowed.source.from && target.source.to === allowed.source.to : !target.source)
      && equalComponentValue({ kind: allowed.record.kind, scope: allowed.record.scope, binding: allowed.record.binding },
        { kind: target.record.kind, scope: target.record.scope, binding: target.record.binding })
  return false
}

type GlxCanvasTarget = Extract<ToolTarget, { kind: 'course-surface' | 'course-instance' }>
function glxCanvasTarget(model: DocumentModel, target: GlxCanvasTarget) {
  const project = modelToProjectData(model)
  const page = project.deck.pages.find(item => item.id === target.surfaceId)
  const state = project.canvas.states.find(item => item.pageId === page?.id && item.id === target.stateId)
  if (!page || (target.stateId != null && !state)) throw new Error('GLX 页面或状态已不存在')
  const block = target.kind === 'course-instance'
    ? blocksForPage(project, page.id).find(item => item.id === target.instanceId) : undefined
  if (target.kind === 'course-instance' && !block) throw new Error('GLX 页面上已没有该对象')
  return { project, page, block, state }
}

export function readTarget(model: DocumentModel, target: ToolTarget): unknown {
  if (target.kind === 'document') return model.source
  if (target.kind === 'course-surface' || target.kind === 'course-instance') {
    const { page, block } = glxCanvasTarget(model, target)
    return block ?? page
  }
  if (target.kind === 'course-asset') {
    const path = target.assetId, mimeType = fileResourceMime(path)
    if (!model.resources.glx || !Object.hasOwn(model.resources.assets, path) || !mimeType.startsWith('image/'))
      throw new Error('GLX 图片原件已不存在')
    return { id: path, path, mimeType, size: model.resources.assets[path]!.byteLength }
  }
  if (target.kind === 'source-asset' && model.resources.glx) {
    // Resolve the exact current project member, never the manifest, private
    // metadata, a binary attachment or a similarly named file on disk.
    const files = modelToProjectData(model).files
    if (!Object.hasOwn(files, target.path) || typeof files[target.path] !== 'string')
      throw new Error('GLX 文本原件已不存在或不可作为文本读取')
    return files[target.path]
  }
  if (model.resources.glx) throw new Error('请选择 GLX 页面、对象或图片原件')
  if (target.kind === 'text-selection') return readEditableTargetContent(model, target).text
  if (target.kind === 'source-asset' && model.kind === 'text' && Object.hasOwn(model.resources.assets, target.path))
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(model.resources.assets[target.path])
  if (target.kind === 'html-author-field') return readHtmlAuthorField(model, target).value
  if (target.kind === 'markdown-range') {
    if (!isSourceDocumentModel(model) || !Number.isSafeInteger(target.from) || !Number.isSafeInteger(target.to) || target.from < 0 || target.to < target.from || target.to > model.source.length) throw new Error('正文范围无效')
    return model.source.slice(target.from, target.to)
  }
  throw new Error('当前目标已不存在')
}

export const readSemanticTarget = readTarget

export function targetFootprint(model: DocumentModel, target: ToolTarget): string {
  if (target.kind === 'text-selection') return documentDigest(target.fragments.map(fragment => ({ separator: fragment.separatorBefore ?? '', footprint: targetFootprint(model, fragment.target) })))
  if (target.kind === 'html-author-field' && isSourceDocumentModel(model)) {
    const { value, identity, record } = readHtmlAuthorField(model, target)
    if (target.source) return documentDigest({ kind: identity.kind, scope: identity.scope, value })
    const origin = htmlProgramText(model, target, record)?.origin
    if (origin) return documentDigest({ identity, value, source: origin.identity ?? origin.file })
    // Program/binding changes may redirect a dynamic object. Unrelated static text,
    // image fields and author records do not change this field's identity or value.
    return documentDigest({ identity, value, source: htmlAuthorFieldSourceIdentity(model.source, target) })
  }
  if (target.kind === 'course-instance' || target.kind === 'course-asset') {
    const value = readTarget(model, target) as { path: string }
    const bytes = model.resources.assets[value.path]
    const version = bytes ? resourceContentSha256(bytes) : model.resources.glx?.media[value.path]?.digest
    return documentDigest({ value, version })
  }
  return documentDigest(readTarget(model, target))
}

/** Verified mapping of disjoint source edits; ambiguous/overlapping edits conflict. */
export function mapMarkdownRange(before: string, after: string, range: Extract<ToolTarget, { kind: 'markdown-range' }>, followInside = false): typeof range {
  if (before === after || range.from === range.to) return mapSequenceRange(before, after, range, followInside)
  // Reordering two elements can leave the same literal at the same offset
  // in a different owner. Compare within the original named element.
  if (before.includes('<')) {
    const old = indexHtmlElements(before).elements
    const owner = [...old].reverse().find(el => el.id && el.full.start <= range.from && el.full.end >= range.to)
    if (owner && old.filter(el => el.id === owner.id).length === 1) {
      const matches = indexHtmlElements(after).elements.filter(el => el.id === owner.id)
      if (matches.length !== 1 || matches[0].name !== owner.name) throw new Error('原元素已变化，请重新读取目标')
      const a = owner.full, b = matches[0].full
      const span = mapSourceTextSpan(before.slice(a.start, a.end), after.slice(b.start, b.end),
        { from: range.from - a.start, to: range.to - a.start }, followInside)
      return { ...range, from: b.start + span.from, to: b.start + span.to }
    }
  }
  return mapSourceTextSpan(before, after, range, followInside)
}

function mapSourceTextSpan<T extends { from: number; to: number }>(before: string, after: string, range: T, followInside: boolean): T {
  // Within an unanchored multi-line replacement, matching characters
  // alone cannot tell whether a value still belongs to its original row.
  const mapped = mapSequenceRange(before, after, range, followInside)
  if (before !== after && before.includes('\n') && !before.slice(range.from, range.to).includes('\n')) {
    const lines = before.split('\n'), next = after.split('\n')
    const row = before.slice(0, range.from).split('\n').length - 1
    const current = after.slice(0, mapped.from).split('\n').length - 1
    if (lines[row] !== next[current] && sequenceSourceEditRanges(lines, next).some(edit =>
      edit.from <= row && edit.to > row && (edit.to - edit.from !== 1 || edit.nextTo - edit.nextFrom !== 1)))
      throw new Error('原文所在的多行同时变化，无法确定目标，请重新读取。')
  }
  return mapped
}

/** The same verified mapping for source code units or rich-text code-point/atom tokens. */
function sameSequenceSpan<T>(before: ArrayLike<T>, from: number, after: ArrayLike<T>, nextFrom: number, length: number) {
  for (let index = 0; index < length; index++) if (before[from + index] !== after[nextFrom + index]) return false
  return true
}

export function mapSequenceRange<T, R extends { from: number; to: number }>(
  before: { readonly length: number; readonly [index: number]: T },
  after: { readonly length: number; readonly [index: number]: T }, range: R, followInside = false): R {
  if (before === after) return { ...range }
  // Current-draft ACK follows this original field's complete edited range.
  // Do this before diff decomposition: incidental equal letters inside a
  // replacement must not split or shorten the manual draft being confirmed.
  const currentEnd = range.to + after.length - before.length
  if (followInside && currentEnd >= range.from && range.from <= before.length && range.to <= before.length
    && sameSequenceSpan(before, 0, after, 0, range.from) && sameSequenceSpan(before, range.to, after, currentEnd, before.length - range.to))
    return { ...range, to: currentEnd }
  const edits = sequenceSourceEditRanges(before, after)
  if (edits.length > 1) {
    let current = before, mapped = { ...range }
    for (const edit of [...edits].reverse()) {
      const currentSource: unknown = current, nextSource: unknown = after
      const next = typeof currentSource === 'string' && typeof nextSource === 'string'
        ? (currentSource.slice(0, edit.from) + nextSource.slice(edit.nextFrom, edit.nextTo) + currentSource.slice(edit.to)) as unknown as typeof before
        : [...Array.from({ length: edit.from }, (_, index) => current[index]!),
          ...Array.from({ length: edit.nextTo - edit.nextFrom }, (_, index) => after[edit.nextFrom + index]!),
          ...Array.from({ length: current.length - edit.to }, (_, index) => current[edit.to + index]!)]
      mapped = mapSingleSequenceRange(current, next, mapped, followInside,
        { from: edit.from, to: edit.to, inserted: edit.nextTo - edit.nextFrom })
      current = next
    }
    if (!followInside && ambiguousRangeCorrespondence(before, after, range, mapped,
      edits.reduce((cost, edit) => cost + edit.to - edit.from + edit.nextTo - edit.nextFrom, 0)))
      throw new Error('重复文字导致范围映射不唯一，请重新读取目标')
    return mapped
  }
  return mapSingleSequenceRange(before, after, range, followInside)
}

/** A known replacement must not recursively regain a fresh fine-diff budget. */
function mapSingleSequenceRange<T, R extends { from: number; to: number }>(before: ArrayLike<T>, after: ArrayLike<T>, range: R, followInside: boolean,
  known?: { from: number; to: number; inserted: number }): R {
  const currentEnd = range.to + after.length - before.length
  if (known && followInside && currentEnd >= range.from && range.from <= before.length && range.to <= before.length
    && sameSequenceSpan(before, 0, after, 0, range.from) && sameSequenceSpan(before, range.to, after, currentEnd, before.length - range.to))
    return { ...range, to: currentEnd }
  // The diff already proves the unchanged prefix/suffix around this one stage.
  // Re-scanning those spans (or diffing the stage again) multiplies large-source work by every edit.
  let from = known?.from ?? 0
  while (from < before.length && from < after.length && before[from] === after[from]) from += 1
  if (from === before.length && from === after.length) return { ...range }
  let oldTo = known?.to ?? before.length, newTo = known ? known.from + known.inserted : after.length
  const slide = Math.max(0, from - Math.min(oldTo, newTo))
  oldTo += slide; newTo += slide
  while (oldTo > from && newTo > from && before[oldTo - 1] === after[newTo - 1]) { oldTo -= 1; newTo -= 1 }
  // Explicit current-draft confirmation can adopt edits inside this same logical range.
  // Ordinary write/read mapping keeps the strict overlap behavior below.
  if (followInside && from >= range.from && oldTo <= range.to)
    return { ...range, to: range.to + newTo - oldTo }
  if (oldTo === from) {
    const added = after.length - before.length
    // Equal surrounding text can make several insertion points explain the same
    // snapshots. A frozen range remains usable only if every point maps it alike.
    let earliest = from
    while (earliest > 0 && before[earliest - 1] === after[earliest - 1 + added]) earliest -= 1
    if (from <= range.from) return { ...range, from: range.from + added, to: range.to + added }
    if (earliest >= range.to && earliest > range.from) return { ...range }
    throw new Error(earliest < from ? '重复文字导致范围映射不唯一，请重新读取目标' : '正文目标已发生重叠修改，请重新读取目标')
  }
  if (newTo === from) {
    const removed = before.length - after.length
    let earliest = from
    while (earliest > 0 && before[earliest - 1 + removed] === after[earliest - 1]) earliest -= 1
    if (from + removed <= range.from) return { ...range, from: range.from - removed, to: range.to - removed }
    if (earliest >= range.to && earliest > range.from) return { ...range }
    throw new Error(earliest < from ? '重复文字导致范围映射不唯一，请重新读取目标' : '正文目标已发生重叠修改，请重新读取目标')
  }
  if (oldTo <= range.from && from < range.from) {
    const shift = newTo - oldTo
    return { ...range, from: range.from + shift, to: range.to + shift }
  }
  if (from >= range.to && from > range.from) return { ...range }
  throw new Error('正文目标已发生重叠修改，请重新读取目标')
}

/** Check alternate equally good alignments, without re-binding a target by text search. */
function ambiguousRangeCorrespondence<T>(before: ArrayLike<T>, after: ArrayLike<T>, range: { from: number; to: number }, mapped: { from: number; to: number }, distance: number): boolean {
  const selectedLength = range.to - range.from, selected = (index: number) => before[range.from + index]
  if (!selectedLength) return false
  const prefix = new Uint32Array(selectedLength)
  for (let index = 1, length = 0; index < selectedLength; index++) {
    while (length && selected(index) !== selected(length)) length = prefix[length - 1]!
    if (selected(index) === selected(length)) length++
    prefix[index] = length
  }
  const placements: number[] = []
  for (let index = 0, length = 0; index < after.length; index++) {
    while (length && after[index] !== selected(length)) length = prefix[length - 1]!
    if (after[index] === selected(length)) length++
    if (length === selectedLength) { placements.push(index + 1 - length); length = prefix[length - 1]! }
  }
  if (placements.length < 2) return false
  const leading = prefixEditCosts(before, after, distance, 0, range.from)
  const trailing = prefixEditCosts(before, after, distance, range.to, before.length, true)
  const cost = (from: number) => (leading.get(from) ?? Infinity) + (trailing.get(after.length - from - selectedLength) ?? Infinity)
  const actual = cost(mapped.from)
  return placements.some(from => from !== mapped.from && cost(from) <= actual)
}

/** Indel distance to each possible boundary, using the same bounded edit cost as the actual diff. */
function prefixEditCosts<T>(before: ArrayLike<T>, after: ArrayLike<T>, limit: number, from: number, to: number, reverse = false): Map<number, number> {
  let previous = new Map<number, number>()
  for (let index = 0; index <= Math.min(after.length, limit); index++) previous.set(index, index)
  for (let row = 1; row <= to - from; row++) {
    const current = new Map<number, number>()
    for (let column = Math.max(0, row - limit); column <= Math.min(after.length, row + limit); column++) {
      const value = Math.min((previous.get(column) ?? Infinity) + 1, (current.get(column - 1) ?? Infinity) + 1,
        column > 0 && before[reverse ? to - row : from + row - 1] === after[reverse ? after.length - column : column - 1] ? previous.get(column - 1) ?? Infinity : Infinity)
      if (value <= limit) current.set(column, value)
    }
    previous = current
  }
  return previous
}

export function childTargets(model: DocumentModel, target: ToolTarget): { target: ToolTarget; label: string }[] {
  if (target.kind === 'document') {
    if (!model.resources.glx) return [{ target: { kind: 'markdown-range', from: 0, to: model.source.length }, label: '正文' }]
    const project = modelToProjectData(model)
    return [
      ...project.deck.pages.map(page => ({ target: { kind: 'course-surface' as const, surfaceId: page.id }, label: page.title })),
      ...Object.keys(project.files).filter(path => fileResourceMime(path).startsWith('image/'))
        .map(assetId => ({ target: { kind: 'course-asset' as const, assetId }, label: assetId })),
    ]
  }
  if (target.kind === 'course-surface') {
    const { project, page, state } = glxCanvasTarget(model, target)
    return blocksForPage(project, page.id).filter(block => block.global || !state?.visibleBlockIds || state.visibleBlockIds.includes(block.id))
      .map(block => ({ target: { kind: 'course-instance', surfaceId: page.id, instanceId: block.id, stateId: target.stateId ?? null }, label: block.path }))
  }
  if (target.kind === 'course-instance' || target.kind === 'course-asset') {
    readTarget(model, target)
    return []
  }
  throw new Error('当前目标没有可列出的子项')
}
