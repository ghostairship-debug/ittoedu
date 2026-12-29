import { isSourceDocumentModel, type DocumentAcceptedChange, type DocumentModel, type DocumentModelUpdate, type DocumentResources } from './document'

export function applyDocumentAcceptedChange(model: DocumentModel, change: DocumentAcceptedChange, direction: 'forward' | 'inverse'): DocumentModel {
  if (change.kind === 'replace') return direction === 'forward' ? change.after : change.before
  const resources = direction === 'forward' ? change.afterResources : change.beforeResources
  if (!isSourceDocumentModel(model) || model.kind !== change.documentKind) throw new Error('已接受源文变化与文档类型不一致')
  let source = model.source
  let offset = 0
  const located = change.edits.map(edit => {
    const at = edit.from + offset
    offset += edit.text.length - edit.removed.length
    return { ...edit, at }
  })
  const edits = direction === 'forward' ? located : located.reverse()
  for (const edit of edits) {
    const removed = direction === 'forward' ? edit.removed : edit.text
    const text = direction === 'forward' ? edit.text : edit.removed
    if (!Number.isSafeInteger(edit.from) || edit.from < 0 || source.slice(edit.at, edit.at + removed.length) !== removed) throw new Error('已接受源文变化无法还原当前版本')
    source = source.slice(0, edit.at) + text + source.slice(edit.at + removed.length)
  }
  return { kind: model.kind, source, resources }
}

/** A renderer applies committed state facts to the exact base; no author command runs. */
export function applyDocumentModelUpdate(model: DocumentModel, update: DocumentModelUpdate): DocumentModel {
  const resources: DocumentResources = { ...model.resources, assets: { ...model.resources.assets }, components: { ...model.resources.components } }
  for (const [id, bytes] of Object.entries(update.resources.assets)) {
    if (bytes === null) delete resources.assets[id]
    else Object.defineProperty(resources.assets, id, { value: bytes, enumerable: true, configurable: true, writable: true })
  }
  for (const [id, changes] of Object.entries(update.resources.components)) {
    if (changes === null) { delete resources.components[id]; continue }
    const files = { ...resources.components[id] }
    for (const [name, bytes] of Object.entries(changes)) {
      if (bytes === null) delete files[name]
      else Object.defineProperty(files, name, { value: bytes, enumerable: true, configurable: true, writable: true })
    }
    Object.defineProperty(resources.components, id, { value: files, enumerable: true, configurable: true, writable: true })
  }
  return applyDocumentAcceptedChange(model, { ...update, beforeResources: model.resources, afterResources: resources }, 'forward')
}
