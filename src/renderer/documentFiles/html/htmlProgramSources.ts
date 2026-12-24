import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import { pageSources } from '../../../shared/html/pageSources'
import { editProgramStructure, type ProgramStructureEdit } from '../../../shared/html/programStructure'
import { replaceProgramText, type ProgramTextHit } from '../../../shared/html/programTextBindings'
import { reconcileHtmlRewrite } from '../../../shared/html/htmlRewrite'
import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID, patchHtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { commitHtmlSource } from './commitHtmlSource'

export { programTextField } from '../../../shared/html/programTextBindings'

type Module = { path: string; text: string; entryHtml?: string }

export function programModules(html: string, entry: DocumentSnapshot, lease: HtmlPreviewLease): Module[] {
  const files = pageSources(html, entry.model.resources).files.filter(file => file.script)
  if (entry.binding.kind === 'untitled') return files
  return (lease.localScripts ?? []).flatMap(({ name }) => {
    const text = lease.openScripts?.find(script => script.name === name)?.source ?? files.find(file => file.path === name)?.text
    return text !== undefined ? [{ path: name, text }] : []
  })
}

/** The data panel and direct canvas edits write through the same source owner. */
export async function commitProgramEdit(entry: DocumentSnapshot, lease: HtmlPreviewLease, file: Module,
  edit: ProgramStructureEdit | { field: ProgramTextHit; value: string }, inline = false) {
  if (entry.model.kind !== 'text') throw new Error('当前网页已关闭。')
  const next = 'field' in edit ? replaceProgramText(edit.field, edit.value)
    : editProgramStructure(file.text, edit, file.path ? 'module' : 'html', file.entryHtml)
  if (next === undefined) throw new Error('这处改动无法定位到当前网页，原稿已保留。')
  if (!file.path) {
    if ('field' in edit && 'observed' in edit.field && entry.model.source.includes(HTML_AUTHORING_DATA_ID)) {
      // This was a verified program field in this exact page, not a rewrite
      // of the page. Keep unrelated legacy data under its existing owner.
      const previous = analyzeHtmlAuthoringRecords(entry.model.source)
      if (file.text !== previous.source) throw new Error('网页已经变化，请刷新预览后继续。')
      const source = patchHtmlAuthoringRecords(next + (previous.legacyData()?.text ?? ''), previous.authoringRecords)
      await commitHtmlSource(entry, source, undefined, undefined, inline)
      return {}
    }
    const rewrite = reconcileHtmlRewrite(entry.model.source, next)
    await commitHtmlSource(entry, rewrite.source, undefined, undefined, inline)
    return { notice: rewrite.notice }
  }
  if (entry.binding.kind === 'untitled') {
    await commitHtmlSource(entry, entry.model.source, undefined, { path: file.path, text: next }, inline)
    return {}
  }
  const local = lease.localScripts?.find(item => item.name === file.path)
  if (!local) throw new Error('未找到这份脚本，请刷新预览后继续。')
  const owner = await window.desktopAPI.documents!.open(local.path)
  if (owner.binding.kind !== 'file' || !sameWorkspacePath(owner.binding.path, local.path)
    || owner.model.kind !== 'text' || owner.model.source !== file.text)
    throw new Error('脚本内容已变化，请刷新预览后继续。')
  await commitHtmlSource(owner, next)
  return { reload: true }
}
