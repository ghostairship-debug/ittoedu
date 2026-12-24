import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { workbenchSelection } from '../../workbench/SelectionContextController'
import { replacePageSource } from '../../../shared/html/pageSources'
import type { HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'

export type OpenScript = NonNullable<HtmlPreviewLease['openScripts']>[number]
export type EditedModule = Pick<OpenScript, 'name' | 'documentId' | 'epoch' | 'revision'> & { path: string }
export async function currentScript(lease: HtmlPreviewLease | null, script: OpenScript | EditedModule) {
  const current = await workbenchSelection.prepare(script.documentId)
  const local = 'path' in script ? script : lease?.localScripts?.find(item => item.name === script.name)
  if (!local || current.binding.kind !== 'file' || !sameWorkspacePath(current.binding.path, local.path)
    || current.epoch !== script.epoch || current.revision !== script.revision)
    throw new Error(script.name + ('path' in script ? ' 已变化，请在源码标签中核对并保存。' : ' 已变化，请刷新预览后继续。'))
  return current
}

/** Commit one toolbar action against the same page that the author saw. */
export async function commitHtmlSource(committed: DocumentSnapshot, source: string, documents?: DocumentHostAPI,
  member?: { path: string; text: string }, inline = false) {
  // The inline editor owns its in-flight draft. Asking it to prepare again
  // would turn the same input into a display override before this edit.
  const current = inline ? committed : await workbenchSelection.prepare(committed.documentId)
  if (committed.model.kind !== 'text' || current.documentId !== committed.documentId || current.epoch !== committed.epoch ||
    current.model.kind !== 'text' || current.model.source !== committed.model.source ||
    member && (current.binding.kind !== 'untitled' || current.revision !== committed.revision))
    throw new Error('网页已经变化，请核对当前内容后重试。')
  const api = documents ?? window.desktopAPI.documents
  if (!api) throw new Error('文档尚未连接。')
  const result = await api.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    actor: 'human', operationId: crypto.randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source,
      ...(member && { resources: replacePageSource(current.model.resources, member.path, member.text) }) } } })
  if ('message' in result) throw new Error(result.message)
  return result.revision
}
