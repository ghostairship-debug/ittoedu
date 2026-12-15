import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { workbenchSelection } from '../../workbench/SelectionContextController'

/** Commit one toolbar action against the same page that the author saw. */
export async function commitHtmlSource(committed: DocumentSnapshot, source: string, documents?: DocumentHostAPI) {
  const current = await workbenchSelection.prepare(committed.documentId)
  if (committed.model.kind !== 'text' || current.documentId !== committed.documentId || current.epoch !== committed.epoch ||
    current.model.kind !== 'text' || current.model.source !== committed.model.source)
    throw new Error('网页已经变化，请核对当前内容后重试。')
  const api = documents ?? window.desktopAPI.documents
  if (!api) throw new Error('文档尚未连接。')
  const result = await api.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    actor: 'human', operationId: crypto.randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  if ('message' in result) throw new Error(result.message)
}
