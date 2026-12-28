import { glxFocusLabel, type ExecutionDocumentReference, type ExecutionSelectionTarget } from '../../shared/workbench/executionDesktop'
import { candidateSummary, isRegionLocation, type VisualRegion } from '../../shared/workbench/visualRegion'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { isInsideRoot } from '../../shared/workbench/executionPermission'
import type { FocusedWorkbenchFile } from './officeFocus'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { containsTarget } from '../../core/tools/ToolTargets'

/** Stable logical identity. Versions are refreshed when submitting, not part of a pin. */
export function referenceIdentity(reference: ExecutionDocumentReference): string {
  return reference.referenceId ?? `${reference.documentId}:${JSON.stringify(reference.selection ?? reference.glxSelection ?? [])}`
}
export function targetLabel(target: ExecutionSelectionTarget): string {
  if (target.kind === 'source-asset') return target.path
  if (target.kind === 'course-surface') return '当前页面'
  if (target.kind === 'course-instance') return '所选内容块'
  if (target.kind === 'html-author-field' && target.field === 'text') {
    const text = (target.record.overrides.text ?? target.record.binding.baseline).replace(/\s+/g, ' ').trim()
    if (text) return '所选文字「' + ([...text].length > 20 ? [...text].slice(0, 20).join('') + '…' : text) + '」'
  }
  if (target.kind === 'html-author-field' && target.field === 'src') return '所选图片'
  return '所选文字'
}
/** The file chip accompanies its selected node. Explicit pins, independently
 * attached documents or multiple selections belong to the general assistant. */
export function singleHtmlTextReference(references: readonly ExecutionDocumentReference[]) {
  const reference = references.find(item => item.selection?.length)
  const target = reference?.selection?.[0]
  if (!reference || reference.selection?.length !== 1 || !reference.writable.length
    || target?.kind !== 'html-author-field' || target.field !== 'text' || target.record.kind !== 'text'
    || !reference.writable.some(scope => containsTarget(scope, target))
    || references.some(item => item.pinned || item.documentId !== reference.documentId || item !== reference && item.selection?.length)) return
  return { ...reference, writable: [target], selection: [target] }
}

/** Only an actual quote/selection can offer the page-edit action. The active
 * tab confirms its file binding, never supplies an implicit target or grant. */
export function selectedHtmlPageId(references: readonly ExecutionDocumentReference[], files: readonly FocusedWorkbenchFile[], root: string | undefined) {
  const target = references.find(ref => ref.htmlFocus?.element || ref.selection?.length)
  if (!root || !target?.writable.some(scope => scope.kind === 'document')
    || !files.some(file => file.active && file.documentId === target.documentId && /\.html?$/i.test(file.path) && isInsideRoot(root, file.path))) return
  if (references.some(ref => isGlxReference(ref) || ref.documentId !== target.documentId &&
    (!ref.pinned || ref.htmlFocus || ref.selection?.length
      || ref.writable.length && files.some(file => file.documentId === ref.documentId && /\.html?$/i.test(file.path))))) return
  return target.documentId
}
function htmlLabel(reference: ExecutionDocumentReference) {
  const page = reference.htmlFocus?.page, element = reference.htmlFocus?.element
  const position = page && page.count > 1 ? `第 ${page.index + 1} 页` : '当前页'
  const selected = reference.selection?.[0]
  const caption = element?.label ?? (selected ? targetLabel(selected) : undefined)
  if (caption) return page && page.count > 1 ? `${position} · ${caption}` : caption
  const title = page?.title.trim().replace(/\.html?$/i, '')
  return title && title !== position && title !== '当前页' ? `${position} · ${title}` : position
}

/** A visible object narrows the page quote. Only an independently resolved
 * field can supply an edit target. Neither choice changes the document grant. */
function htmlChoices(reference: ExecutionDocumentReference): ExecutionDocumentReference[] {
  const { page, element } = reference.htmlFocus!
  const prefix = `${reference.documentId}:html:${page?.index ?? 'view'}`
  const choices: ExecutionDocumentReference[] = []
  if (page) {
    const current = { ...reference, htmlFocus: { page }, selection: undefined, pinned: false, referenceId: prefix }
    choices.push({ ...current, displayLabel: htmlLabel(current) })
  }
  if (element || reference.selection?.length) {
    const key = JSON.stringify(reference.selection ?? element?.location)
    choices.push({ ...reference, pinned: false, displayLabel: htmlLabel(reference), referenceId: prefix + ':element:' + key })
  }
  return choices
}
/** The document/page and every selected element have independent pin/remove controls. */
export function splitComposerReferences(captured: readonly ExecutionDocumentReference[]): ExecutionDocumentReference[] {
  return captured.flatMap(reference => {
    if (reference.htmlFocus) return htmlChoices(reference)
    const focus = reference.glxSelection
    // The working canvas and the source editor describe the same block. Build
    // both chip identities in schema order, including an explicit state if set.
    const targets = (reference.selection ?? []).map(target => {
      if (target.kind !== 'course-instance') return target
      const { kind, surfaceId, instanceId, stateId } = target
      return { kind, surfaceId, instanceId, ...(stateId !== undefined && { stateId }) }
    })
    // The canvas exports a page and block IDs. These chips carry the same
    // document grant as the captured reference, never an inferred write grant.
    if (focus) for (const id of focus.blockIds) {
      if (!targets.some(target => target.kind === 'course-instance' && target.instanceId === id && target.surfaceId === focus.pageId))
        targets.push({ kind: 'course-instance', surfaceId: focus.pageId, instanceId: id })
    }
    const block = targets.find(target => target.kind === 'course-instance')
    const surface = targets.find(target => target.kind === 'course-surface')
      ?? (focus || block ? { kind: 'course-surface' as const, surfaceId: focus?.pageId ?? block!.surfaceId } : undefined)
    const page = { ...structuredClone(reference), selection: surface ? [surface] : undefined, pinned: false,
      referenceId: surface ? `${reference.documentId}:page:${surface.surfaceId}` : `${reference.documentId}:file`, displayLabel: surface ? '当前页面' : reference.displayLabel === '全作' ? '全作' : '文档' }
    if (focus) page.glxSelection = { pageId: focus.pageId, blockIds: [] }
    const { canvasPoint: _point, ...object } = reference
    return [page, ...targets.filter(target => target.kind !== 'course-surface').map(target => ({
      ...structuredClone(object), selection: [structuredClone(target)], pinned: false,
      ...(focus && target.kind === 'course-instance' && { glxSelection: { pageId: target.surfaceId, blockIds: [target.instanceId] } }),
      referenceId: `${reference.documentId}:target:${JSON.stringify(target)}`, displayLabel: targetLabel(target),
    }))]
  })
}
export function isGlxReference(reference: ExecutionDocumentReference) {
  return Boolean(glxFocusLabel(reference) || reference.glxSelection || reference.displayLabel === '全作' || reference.selection?.some(target =>
    target.kind === 'course-instance' || target.kind === 'course-surface' || target.kind === 'source-asset'))
}

/** A saved project and the quoted text at capture are independent facts. A
 * clean document does not prove a particular earlier caption was applied. */
export function projectSaveStatus(snapshot: Pick<DocumentSnapshot, 'saving' | 'dirty' | 'binding'>) {
  return snapshot.saving ? '当前稿正在保存'
    : snapshot.dirty || snapshot.binding.kind !== 'file' ? '当前稿尚未保存' : '当前稿已保存'
}
export function isMediaReference(reference: ExecutionDocumentReference) {
  return reference.referenceId?.startsWith(reference.documentId + ':glx-focus:media:')
}

/** Text-only transport reuses the current GLX read context. A hit is not a write scope. */
export function regionLocation(documents: readonly ExecutionDocumentReference[], region: VisualRegion): ExecutionDocumentReference {
  const base = documents.find(doc => isGlxReference(doc) && doc.documentId === region.documentId && doc.revision === region.revision)
  const pageId = region.surfaceId
  const hits = region.candidates.filter(item => item.role !== 'container' && item.kind !== 'page' && item.kind !== 'canvas')
  if (!base || !pageId || !hits.length) throw new Error('没有可确认的当前文档对象，请切换至支持图片的内置助手。')
  const blockIds = [...new Set(hits.flatMap(item => item.blockId ?? (item.kind === 'block' ? item.id : [])))]
  const displayLabel = ['画面选区（仅文字定位，不含截图）', region.pageName || pageId,
    ...hits.map(item => [item.sourcePath, candidateSummary(item), item.text].filter(Boolean).join(' · '))].join(' / ')
  return { ...base, selection: undefined, canvasPoint: undefined, pinned: true, glxSelection: { pageId, blockIds }, displayLabel,
    referenceId: base.documentId + ':glx-focus:region:' + region.id }
}
/** A canvas focus already locates its parent page. Keep page/file choices available without adding duplicate context. */
export function automaticComposerReferences(captured: readonly ExecutionDocumentReference[]) {
  return captured.flatMap(reference => {
    if (reference.htmlFocus) return htmlChoices(reference).slice(-1)
    if (glxFocusLabel(reference)) return [{ ...reference, pinned: false }]
    const split = splitComposerReferences([reference])
    if (reference.selection?.some(target => target.kind === 'source-asset')) return split.slice(1)
    if (!reference.selection && reference.glxSelection?.blockIds.length) {
      const blocks = split.slice(1)
      if (reference.canvasPoint && blocks.length === 1) blocks[0]!.canvasPoint = reference.canvasPoint
      return blocks
    }
    return split
  })
}

export function wholeDocumentReference(reference: ExecutionDocumentReference) {
  return { ...reference, selection: undefined, htmlFocus: undefined, glxSelection: undefined, canvasPoint: undefined,
    referenceId: `${reference.documentId}:file`, displayLabel: isGlxReference(reference) ? '全作' : '文档' }
}
/** Opening the source tab of a restricted selection also emits a document
 * focus. That automatic focus cannot expand the requested write range. */
function respectPinnedScopes(references: ExecutionDocumentReference[]) {
  const restricted = new Set(references.filter(item => item.pinned && (isGlxReference(item) || item.selection?.length && item.writable.length)
    && item.writable.every(scope => scope.kind !== 'document')).map(item => item.documentId))
  // A pinned HTML field already carries its file grant. Keep explicit file pins.
  const programs = new Set(references.filter(item => item.pinned && item.selection?.some(target => target.kind === 'html-author-field')
    && item.writable.some(scope => scope.kind === 'document')).map(item => item.documentId))
  return references.filter(item => item.pinned || (!restricted.has(item.documentId) || !item.writable.length)
    && (item.selection?.length || !programs.has(item.documentId)))
}
export function mergeAutomaticReferences(current: readonly ExecutionDocumentReference[], automatic: readonly ExecutionDocumentReference[], removed: ReadonlySet<string> = new Set()): ExecutionDocumentReference[] {
  const merged = new Map<string, ExecutionDocumentReference>()
  // A page alone follows the current click. An explicitly captured inline
  // reference keeps its own rendered context, even after switching pages.
  const pins = current.filter(item => item.pinned).map(item => {
    const pin = item.canvasPoint && !item.canvasPoint.rendered ? { ...item, canvasPoint: undefined } : item
    if (pin.glxSelection && !pin.selection && !isRegionLocation(pin) && !automatic.some(reference => reference.documentId === pin.documentId
      && reference.epoch === pin.epoch && reference.glxSelection?.pageId === pin.glxSelection?.pageId
      && JSON.stringify(reference.glxSelection?.blockIds) === JSON.stringify(pin.glxSelection?.blockIds)))
      return { ...pin, glxSelection: undefined }
    return pin
  })
  for (const reference of [...pins, ...automatic]) {
    if (!reference.pinned && removed.has(referenceIdentity(reference))) continue
    // While the preview remounts it can briefly report just the document.
    // A pin must not acquire an extra whole-file reference in that window.
    if (!reference.pinned && pins.some(pin => pin.documentId === reference.documentId
      && pin.epoch === reference.epoch && (reference.htmlFocus || pin.htmlFocus) && (!reference.htmlFocus?.element && !reference.selection?.length
        || !pin.htmlFocus && !pin.selection?.length))) continue
    const target = reference.htmlFocus || glxFocusLabel(reference) ? referenceIdentity(reference) : JSON.stringify([reference.documentId, reference.selection ?? []])
    const fixed = merged.get(target)
    if (!fixed) merged.set(target, reference)
    else if (!reference.pinned && reference.canvasPoint && !fixed.canvasPoint?.rendered && fixed.epoch === reference.epoch)
      merged.set(target, { ...fixed, canvasPoint: reference.canvasPoint })
  }
  return respectPinnedScopes([...merged.values()])
}
/** Changing the visible reference in a GLX draft cannot turn a restricted
 * document into a document-wide grant just because the editor focus has one. */
function retainGlxScope(next: ExecutionDocumentReference, current: readonly ExecutionDocumentReference[]) {
  if (!isGlxReference(next) || !next.writable.some(scope => scope.kind === 'document')) return next
  const previous = current.filter(value => value.documentId === next.documentId && value.epoch === next.epoch && isGlxReference(value))
  if (!previous.length || previous.some(item => item.writable.some(scope => scope.kind === 'document'))) return next
  const owner = previous.find(value => referenceIdentity(value) === referenceIdentity(next)) ?? previous[0]!
  return { ...next, writable: owner.writable }
}

export function pinReferences(current: readonly ExecutionDocumentReference[], added: readonly ExecutionDocumentReference[]): ExecutionDocumentReference[] {
  const replacements = new Map(added.map(reference => [referenceIdentity(reference), { ...structuredClone(retainGlxScope(reference, current)), pinned: true }]))
  return respectPinnedScopes([...current.map(reference => replacements.get(referenceIdentity(reference)) ?? reference),
    ...[...replacements.values()].filter(reference => !current.some(value => referenceIdentity(value) === referenceIdentity(reference)))])
}

export function documentScopeOptions(reference: ExecutionDocumentReference, current: ExecutionDocumentReference | undefined, paged: boolean) {
  const currentScope = current?.documentId === reference.documentId && current.epoch === reference.epoch
    ? retainGlxScope(current, [reference]) : undefined
  const split = currentScope ? splitComposerReferences([currentScope]) : []
  if (currentScope?.htmlFocus || reference.htmlFocus) {
    const options: { id: string; label: string; target?: ExecutionDocumentReference }[] = []
    const page = split.find(value => value.htmlFocus?.page && !value.htmlFocus.element && !value.selection)
    const element = split.find(value => value.htmlFocus?.element || value.selection?.length)
    if (element) options.push({ id: 'selection', label: element.htmlFocus?.element?.label ?? element.displayLabel ?? '所选元素', target: element })
    options.push({ id: 'page', label: '当前页', target: page },
      { id: 'file', label: '整个文档', target: wholeDocumentReference(reference) })
    return options
  }
  const page = split.find(value => value.selection?.[0]?.kind === 'course-surface')
  const selected = split.filter(value => value.selection?.some(target => target.kind !== 'course-surface'))
  const targets = selected.flatMap(value => value.selection ?? [])
  const label = selected.length > 1 ? `所选 ${selected.length} 项` : selected[0]?.displayLabel ?? (paged ? '当前对象' : '所选文字')
  const whole = wholeDocumentReference(reference)
  const options: { id: string; label: string; target?: ExecutionDocumentReference }[] = [
    { id: 'file', label: whole.displayLabel === '全作' ? '全作' : '整个文档', target: whole },
  ]
  if (paged || page) options.push({ id: 'page', label: '当前页', target: page })
  const focus = glxFocusLabel(currentScope)
  if (focus) {
    options.push({ id: 'selection', label: focus, target: currentScope })
    return options
  }
  options.push({ id: 'selection', label: label === '所选对象' ? '当前对象' : label, target: currentScope && targets.length
    ? { ...currentScope, selection: targets, referenceId: `${currentScope.documentId}:target:${JSON.stringify(targets.length === 1 ? targets[0] : targets)}`, displayLabel: label }
    : undefined })
  return options
}

export function documentReferenceLocation(reference: ExecutionDocumentReference, snapshot?: DocumentSnapshot, projected?: ProjectData): string | undefined {
  if (reference.htmlFocus) return htmlLabel(reference)
  const focus = glxFocusLabel(reference)
  if (focus) return focus
  // A pinned placement can still be named by its page and block IDs after a
  // revision. The captured text, range and write scope stay on the original.
  const placement = reference.selection?.some(target => target.kind === 'course-instance' || target.kind === 'course-surface')
  const project = snapshot?.model.resources.glx && snapshot.epoch === reference.epoch && (placement || snapshot.revision === reference.revision)
    ? projected ?? modelToProjectData(snapshot.model) : undefined
  const title = (id: string) => project?.deck.pages.find(page => page.id === id)?.title ?? id
  const point = reference.canvasPoint
  if (point?.rendered) {
    // Only move a verified original path. A user caption can itself contain
    // the separator. Keep the captured address and all following lines intact.
    const caption = point.rendered.split('\n', 1)[0]
    const page = project?.deck.pages.find(page => page.id === point.surfaceId)
    if (!project || !page) return caption
    const target = reference.selection?.[0]
    const block = target?.kind === 'course-instance'
      ? blocksForPage(project, page.id).find(item => item.id === target.instanceId) : undefined
    const path = block?.path ?? page.path
    const prefix = path + ' · '
    if (caption !== path && !caption.startsWith(prefix)) return caption
    const text = caption.slice(prefix.length).trim()
    return [text, block?.name?.trim(), page.title, path].filter(Boolean).join(' · ')
  }
  const textSource = (snapshot?.model.kind === 'text' || snapshot?.model.kind === 'markdown') && snapshot.epoch === reference.epoch && snapshot.revision === reference.revision
    ? snapshot.model.source : undefined
  const locations = reference.selection?.map(target => {
    if (target.kind === 'course-surface') return `页面「${title(target.surfaceId)}」`
    if (target.kind === 'course-instance') {
      const blocks = project ? blocksForPage(project, target.surfaceId) : []
      const block = blocks.find(item => item.id === target.instanceId)
      if (!block) return `内容块「${target.instanceId}」 · ${title(target.surfaceId)}`
      const name = (item: typeof blocks[number]) => item.name?.trim() || item.path.split('/').at(-1) || item.id
      const label = name(block)
      const matches = blocks.filter(item => name(item) === label)
      const number = matches.length > 1 ? `${matches.indexOf(block) + 1} · ` : ''
      return `${title(target.surfaceId)} · ${number}${label}`
    }
    if (target.kind === 'markdown-range') {
      const excerpt = textSource?.slice(target.from, Math.min(target.to, target.from + 56)).trim()
      if (excerpt) return `文字「${excerpt}${target.to - target.from > 56 ? '…' : ''}」`
      return `${textSource === undefined ? '选中时的位置' : '文字位置'} ${target.from + 1}–${target.to}`
    }
    if (target.kind === 'html-author-field') {
      const { binding, scope } = target.record
      const item = binding.context?.map(value => value.value).join(' / ')
        || binding.path.findLast(step => step.attributes?.value)?.attributes?.value
        || Object.entries(scope ?? {}).find(([key]) => key.startsWith('dom:'))?.[1]
      return item ? [targetLabel(target), item].join(' · ') : targetLabel(target)
    }
    return targetLabel(target)
  })
  return locations?.length ? locations.join('；') : undefined
}
