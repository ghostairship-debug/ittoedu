import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { isSourceDocumentModel } from '../../../shared/workbench/document'
import type { ToolTarget } from '../../../shared/workbench/tools'
import { documentDigest } from '../../../core/documents/documentDigest'
import { mapHtmlAuthorFieldTarget, mapMarkdownRange, readTarget } from '../../../core/tools/ToolTargets'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import { blocksForPage } from '../../../core/v2/guolingProject'
import { mapAcknowledgedRange } from '../../../core/tools/ToolReadCoverage'

/** Own edits can replace a captured range when both surrounding spans still match. */
function traceSourceRange(before: string, after: string, from: number, to: number) {
  const end = to + after.length - before.length
  return end >= from && before.slice(0, from) === after.slice(0, from) && before.slice(to) === after.slice(end) ? { from, to: end } : null
}
const disjoint = (range: { from: number; to: number }, edit: { from: number; to: number }) =>
  edit.to <= range.from || edit.from >= range.to

/** Refreshes only the original stable targets, following committed changes without searching for equal text. */
export async function continueDocumentTargets<T extends { documentId: string; epoch: string; revision: number;
  writable: readonly ToolTarget[]; selection?: readonly ToolTarget[]
  glxSelection?: { pageId: string; blockIds: readonly string[] } }>(session: DocumentSession, reference: T, ownRuns: ReadonlySet<string>, options: { followCurrent?: boolean } = {}): Promise<T> {
  const snapshot = await session.drain()
  if (snapshot.documentId !== reference.documentId) throw new Error('恢复的文档身份不一致')
  if (reference.glxSelection) {
    const { pageId, blockIds } = reference.glxSelection
    const project = modelToProjectData(snapshot.model)
    const blocks = blocksForPage(project, pageId)
    if (!project.deck.pages.some(page => page.id === pageId)
      || blockIds.some(id => !blocks.some(block => block.id === id))) {
      throw new Error('原 GLX 页面或所选对象已不存在，请重新选择')
    }
  }
  const ranges = [...reference.writable, ...(reference.selection ?? [])].some(target => target.kind === 'text-selection'
    || target.kind === 'markdown-range' || target.kind === 'html-author-field' && target.source)
  if (snapshot.epoch !== reference.epoch && (!options.followCurrent || ranges)) throw new Error('原文档会话已改变，请重新选择')
  const changes = ranges ? session.committedChangesSince(reference.revision) : []
  const advance = (target: ToolTarget, change: typeof changes[number], own: boolean): ToolTarget => {
      if (target.kind === 'text-selection') {
        const acknowledged = own && change.textChanges?.aggregateMappings?.find(mapping => documentDigest(mapping.before) === documentDigest(target))
        if (acknowledged) return structuredClone(acknowledged.after)
        return { ...target, fragments: target.fragments.map(fragment => ({ ...fragment,
          target: advance(fragment.target, change, own) as typeof fragment.target })) }
      }
      if (target.kind === 'html-author-field' && target.source) {
        if (!change.before || !change.after || !isSourceDocumentModel(change.before) || !isSourceDocumentModel(change.after))
          throw new Error('原 HTML 作者字段历史不足以确认')
        const before = readTarget(change.before, target)
        const mapped = mapHtmlAuthorFieldTarget(change.before.source, change.after.source, target, own)
        if (!own && readTarget(change.after, mapped) !== before) throw new Error('原 HTML 正文字段已被其他操作改动，请重新选择')
        target = mapped
        return target
      }
      if (target.kind !== 'markdown-range') return target
      const edits = change.textChanges?.source
      if (edits?.length) {
        for (const edit of edits) {
          if (!own && !disjoint(target, edit)) throw new Error('原选区已被其他操作改动，请重新选择')
          if (!own && edit.to <= target.from) {
            const delta = edit.inserted - (edit.to - edit.from)
            target = { ...target, from: target.from + delta, to: target.to + delta }
          } else if (own || edit.from < target.to) target = mapAcknowledgedRange(target, [edit])
        }
        return target
      }
      if (change.sourceChange) {
        if (change.sourceChange.kind === 'unchanged') return target
        const { before, after } = change.sourceChange
        const moved: { from: number; to: number } | null = own ? traceSourceRange(before, after, target.from, target.to) : null
        target = moved ? { ...target, ...moved } : mapMarkdownRange(before, after, target)
        return target
      }
      if (!change.before || !change.after) throw new Error('原选区历史不足以确认当前位置，请重新选择')
      if (target.kind === 'markdown-range' && isSourceDocumentModel(change.before) && isSourceDocumentModel(change.after)) {
        const moved: { from: number; to: number } | null = own ? traceSourceRange(change.before.source, change.after.source, target.from, target.to) : null
        target = moved ? { ...target, ...moved } : mapMarkdownRange(change.before.source, change.after.source, target)
      } else throw new Error('原选区文档格式已改变')
    return target
  }
  const map = (original: ToolTarget): ToolTarget => {
    let target: ToolTarget = structuredClone(original)
    for (const change of changes) target = advance(target, change,
      options.followCurrent === true || change.actor === 'agent' && !!change.runId && ownRuns.has(change.runId))
    readTarget(snapshot.model, target)
    if (target.kind === 'markdown-range' && target.to <= target.from) throw new Error('原选区已删除，请重新选择')
    return target
  }
  return { ...reference, epoch: snapshot.epoch, revision: snapshot.revision,
    writable: reference.writable.map(map), ...(reference.selection ? { selection: reference.selection.map(target => map(target) as typeof target) } : {}) }
}
