import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import type { HtmlTargetReport } from './htmlPreviewController'
import { pageSources } from '../../../shared/html/pageSources'
import { editProgramStructure, type ProgramStructureEdit } from '../../../shared/html/programStructure'
import { reconcileHtmlRewrite } from '../../../shared/html/htmlRewrite'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { routeTextBindings } from '../../course/programRoutePreviews'
import { commitHtmlSource } from './commitHtmlSource'

type Module = { path: string; text: string }

export function programModules(html: string, entry: DocumentSnapshot, lease: HtmlPreviewLease): Module[] {
  const files = pageSources(html, entry.model.resources).files.filter(file => file.script)
  if (entry.binding.kind === 'untitled') return files
  return (lease.localScripts ?? []).flatMap(({ name }) => {
    const text = lease.openScripts?.find(script => script.name === name)?.source ?? files.find(file => file.path === name)?.text
    return text !== undefined ? [{ path: name, text }] : []
  })
}

/** A rendered string alone cannot locate program data. Resolve the real DOM
 * destination and the indexed read first, then disambiguate its records. */
export function programTextField(html: string, modules: Module[], report: Pick<HtmlTargetReport, 'domPath' | 'rawText'>) {
  const body = report.domPath.findIndex(step => step.name === 'body')
  if (body < 0) return
  const path = report.domPath.slice(body + 1)
  const candidates = [{ path: '', text: html }, ...modules].flatMap(file => {
    const bindings = routeTextBindings(html, file.path ? file.text : undefined)
    if (!bindings) return []
    const matches = [...bindings.writes].filter(([part, { elementPath }]) =>
      part.tag === path.at(-1)?.name && elementPath.length === path.length
      && elementPath.every((index, i) => index === path[i].index))
    return matches.flatMap(([, { key }]) => bindings.pages.flatMap(page =>
      page.fields.some(field => field.key === key && field.value === report.rawText)
        ? [{ file, id: page.id, key }] : []))
  })
  return candidates.length === 1 ? candidates[0] : undefined
}

/** The data panel and direct canvas edits write through the same source owner. */
export async function commitProgramEdit(entry: DocumentSnapshot, lease: HtmlPreviewLease, file: Module,
  edit: ProgramStructureEdit, inline = false) {
  if (entry.model.kind !== 'text') throw new Error('当前网页已关闭。')
  const next = editProgramStructure(file.text, edit, file.path ? 'module' : 'html')
  if (next === undefined) throw new Error('这处改动无法定位到当前网页，原稿已保留。')
  if (!file.path) {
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
