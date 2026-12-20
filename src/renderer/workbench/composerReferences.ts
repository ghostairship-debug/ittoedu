import type { ExecutionDocumentReference, ExecutionSelectionTarget } from '../../shared/workbench/executionDesktop'
import type { DocumentSnapshot } from '../../shared/workbench/document'

/** Stable logical identity. Versions are refreshed when submitting, not part of a pin. */
export function referenceIdentity(reference: ExecutionDocumentReference): string {
  return reference.referenceId ?? `${reference.documentId}:${JSON.stringify(reference.selection ?? [])}`
}
export function targetLabel(target: ExecutionSelectionTarget): string {
  if (target.kind === 'course-surface') return '当前页面'
  if (target.kind === 'course-instance' && target.authorField?.kind === 'text' && target.surfaceId === target.instanceId
    || target.kind === 'html-author-field' && target.field === 'text') {
    const text = (target.kind === 'html-author-field' ? target.record.overrides.text ?? target.record.binding.baseline
      : target.authorField!.initialValue).replace(/\s+/g, ' ').trim()
    if (text) return '所选文字「' + (text.length > 20 ? [...text].slice(0, 20).join('') + '…' : text) + '」'
  }
  if (target.kind === 'course-instance') return target.authorField?.kind === 'image' ? '所选图片'
    : target.authorField?.kind === 'text' || target.dataPath ? '所选文字' : '所选对象'
  if (target.kind === 'course-object') return '所选对象'
  if (target.kind === 'flow-block') return '所选内容块'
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
    || references.some(item => item.pinned || item.documentId !== reference.documentId || item !== reference && item.selection?.length)) return
  return { ...reference, writable: [target], selection: [target] }
}
/** The document/page and every selected element have independent pin/remove controls. */
export function splitComposerReferences(captured: readonly ExecutionDocumentReference[]): ExecutionDocumentReference[] {
  return captured.flatMap(reference => {
    const targets = reference.selection ?? []
    const surface = targets.find(target => target.kind === 'course-surface')
      // A standalone HTML program uses the root instance itself as its
      // authoring scope. It has no parent page to add to the submission.
      ?? targets.flatMap(target => target.kind === 'course-instance' && (reference.programRoot || target.surfaceId === target.instanceId) ? []
        : 'surfaceId' in target ? [{ kind: 'course-surface' as const, surfaceId: target.surfaceId }]
        : target.kind === 'course-object' ? [{ kind: 'course-surface' as const, surfaceId: target.locationId }] : [])[0]
    const page = { ...structuredClone(reference), selection: surface ? [surface] : undefined, pinned: false,
      referenceId: surface ? `${reference.documentId}:page:${surface.surfaceId}` : `${reference.documentId}:file`, displayLabel: surface ? '当前页面' : '文档' }
    delete page.textNeighbors
    const { canvasPoint: _point, ...object } = reference
    return [page, ...targets.filter(target => target.kind !== 'course-surface').map(target => ({
      ...structuredClone(object), selection: [structuredClone(target)], pinned: false,
      referenceId: `${reference.documentId}:target:${JSON.stringify(target)}`, displayLabel: targetLabel(target),
    }))]
  })
}
/** Opening the source tab of a restricted selection also emits a document
 * focus. That automatic focus cannot expand the requested write range. */
function respectPinnedScopes(references: ExecutionDocumentReference[]) {
  const restricted = new Set(references.filter(item => item.pinned && item.selection?.length
    && item.writable.length && item.writable.every(scope => scope.kind !== 'document')).map(item => item.documentId))
  // A pinned field of a standalone program already references that document.
  // Keep its existing grants, and always retain an explicit whole-file pin.
  const programs = new Set(references.filter(item => item.pinned && item.selection?.some(target =>
    target.kind === 'course-instance' && (item.programRoot || target.surfaceId === target.instanceId) && target.authorField)
    && item.writable.some(scope => scope.kind === 'document')).map(item => item.documentId))
  return references.filter(item => item.pinned || !restricted.has(item.documentId)
    && (item.selection?.length || !programs.has(item.documentId)))
}
export function mergeAutomaticReferences(current: readonly ExecutionDocumentReference[], automatic: readonly ExecutionDocumentReference[], removed: ReadonlySet<string> = new Set()): ExecutionDocumentReference[] {
  const merged = new Map<string, ExecutionDocumentReference>()
  // Pinning a page fixes its scope. Only a current automatic reference can supply a click.
  const pins = current.filter(item => item.pinned).map(item => item.canvasPoint ? { ...item, canvasPoint: undefined } : item)
  for (const reference of [...pins, ...automatic]) {
    if (!reference.pinned && removed.has(referenceIdentity(reference))) continue
    const target = JSON.stringify([reference.documentId, reference.selection ?? []])
    const fixed = merged.get(target)
    if (!fixed) merged.set(target, reference)
    else if (!reference.pinned && reference.canvasPoint && fixed.epoch === reference.epoch)
      merged.set(target, { ...fixed, canvasPoint: reference.canvasPoint })
  }
  return respectPinnedScopes([...merged.values()])
}
export function pinReferences(current: readonly ExecutionDocumentReference[], added: readonly ExecutionDocumentReference[]): ExecutionDocumentReference[] {
  const replacements = new Map(added.map(reference => [referenceIdentity(reference), { ...structuredClone(reference), pinned: true }]))
  return respectPinnedScopes([...current.map(reference => replacements.get(referenceIdentity(reference)) ?? reference),
    ...[...replacements.values()].filter(reference => !current.some(value => referenceIdentity(value) === referenceIdentity(reference)))])
}

export function documentScopeOptions(reference: ExecutionDocumentReference, current: ExecutionDocumentReference | undefined, paged: boolean) {
  const currentScope = current?.documentId === reference.documentId && current.epoch === reference.epoch ? current : undefined
  const split = currentScope ? splitComposerReferences([currentScope]) : []
  const page = split.find(value => value.selection?.[0]?.kind === 'course-surface')
  const selected = split.filter(value => value.selection?.some(target => target.kind !== 'course-surface'))
  const targets = selected.flatMap(value => value.selection ?? [])
  const label = selected.length > 1 ? `所选 ${selected.length} 项` : selected[0]?.displayLabel ?? (paged ? '当前对象' : '所选文字')
  const whole = { ...reference, selection: undefined, referenceId: `${reference.documentId}:file`, displayLabel: '文档' }
  const options: { id: string; label: string; target?: ExecutionDocumentReference }[] = [
    { id: 'file', label: '整个文档', target: whole },
  ]
  if (paged || page) options.push({ id: 'page', label: '当前页', target: page })
  options.push({ id: 'selection', label: label === '所选对象' ? '当前对象' : label, target: currentScope && targets.length
    ? { ...currentScope, selection: targets, referenceId: `${currentScope.documentId}:target:${JSON.stringify(targets.length === 1 ? targets[0] : targets)}`, displayLabel: label }
    : undefined })
  return options
}

export function documentReferenceLocation(reference: ExecutionDocumentReference, snapshot?: DocumentSnapshot): string | undefined {
  const project = snapshot?.model.kind === 'course-v10' && snapshot.epoch === reference.epoch ? snapshot.model.project : undefined
  const title = (id: string) => {
    const instance = project?.instances[id]
    return instance?.name || (instance && project?.definitions[instance.definitionId]?.title) || id
  }
  const textSource = (snapshot?.model.kind === 'text' || snapshot?.model.kind === 'markdown') && snapshot.epoch === reference.epoch && snapshot.revision === reference.revision
    ? snapshot.model.source : undefined
  const locations = reference.selection?.map(target => {
    if (target.kind === 'course-surface') return `页面「${title(target.surfaceId)}」`
    if (target.kind === 'course-instance' && target.surfaceId === target.instanceId && target.authorField) {
      const field = target.authorField
      const item = field.binding?.context?.map(value => value.value).join(' / ')
        || field.binding?.path.findLast(step => step.attributes?.value)?.attributes?.value
        || Object.entries(field.scope ?? {}).find(([key]) => key.startsWith('dom:'))?.[1]
      return [targetLabel(target), item].filter(Boolean).join(' · ')
    }
    if (target.kind === 'course-instance') return `${targetLabel(target)}「${title(target.instanceId)}」 · ${title(target.surfaceId)}`
    if (target.kind === 'course-object') return `对象「${title(target.itemId)}」 · ${title(target.locationId)}`
    if (target.kind === 'flow-block' || target.kind === 'flow-range') return `内容块「${title(target.blockId)}」 · ${title(target.surfaceId)}`
    if (target.kind === 'markdown-range') {
      const excerpt = textSource?.slice(target.from, Math.min(target.to, target.from + 56)).trim()
      return excerpt ? `文字「${excerpt}${target.to - target.from > 56 ? '…' : ''}」` : `文字位置 ${target.from + 1}–${target.to}`
    }
    if (target.kind === 'html-author-field') return `${targetLabel(target)}（${target.authorKey}）`
    return targetLabel(target)
  })
  return locations?.length ? locations.join('；') : undefined
}
