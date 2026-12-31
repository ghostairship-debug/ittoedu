import { blocksForPage, projectSummary, type ProjectData } from '../../../core/v2/guolingProject'
import { glxPageSelections, type ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import type { ToolTarget } from '../../../shared/workbench/tools'
import type { InputAttachmentReference } from '../../../shared/workbench/attachments'

/** A picture stays with its own placement after the user switches pages. Resolve
 * it against the actual document, never treat a quoted path as a read grant. */
function regionOriginals(project: ProjectData, documentId: string, attachments: readonly InputAttachmentReference[]) {
  return attachments.flatMap(({ region }) => {
    if (!region?.surfaceId || region.documentId !== documentId) return []
    const page = project.deck.pages.find(p => p.id === region.surfaceId)
    if (!page) return []
    const blocks = blocksForPage(project, page.id)
    const seen = new Set<string | undefined>()
    const hints = region.timeline ? [region.timeline, ...region.candidates] : region.candidates
    return hints.flatMap(({ pageId, blockId, sourcePath }) => {
      if (pageId !== page.id || seen.has(blockId)) return []
      const block = blockId && blocks.find(b => b.id === blockId)
      const path = blockId ? block && block.path : page.path
      if (!path || path !== sourcePath || typeof project.files[path] !== 'string') return []
      seen.add(blockId)
      return [{ id: region.id, number: region.number, pageId, blockId, path,
        ...(block && { shared: block.shared, placements: project.canvas.blocks.filter(b => b.path === path).length }) }]
    })
  })
}

/** Source-only focus has no implicit background page. Explicit page pins
 * still travel alongside it, on both the inline and tool-backed paths. */
export function programSelections(project: ProjectData, revision: number, document: {
  documentId?: string; glxSelection?: ExecutionDocumentReference['glxSelection']; selection?: readonly ToolTarget[]
}, attachments: readonly InputAttachmentReference[] = []) {
  const paths = [...new Set(document.selection?.flatMap(item => item.kind === 'source-asset' ? [item.path] : []))]
  for (const path of paths) {
    if (!Object.hasOwn(project.files, path) || typeof project.files[path] !== 'string')
      throw new Error('所选文本原件已改变，请重新选择。')
  }
  const pages = glxPageSelections(document)
  const contexts = pages.map(selection => programSelectionContext(project, revision, selection))
  // A whole-work reference has no implicit first-page reading or editing target.
  const overview = !pages.length && !paths.length
    ? { revision, pages: project.deck.pages.map(({ id, title, path }) => ({ id, title, path })) } : undefined
  const regions = document.documentId ? regionOriginals(project, document.documentId, attachments) : []
  return { paths, contexts, overview, regions }
}

/** Prioritise a selected original or placement over its page when summarising local edits. */
export function selectedProgramOriginals({ paths, contexts, regions }: ReturnType<typeof programSelections>) {
  return [...new Set([...regions.map(item => item.path), ...paths, ...contexts.flatMap(selected => [
    ...selected.blocks.filter(block => selected.selection.includes(block.id)).map(block => block.path),
    selected.pages.find(page => page.id === selected.pageId)!.path,
  ])])]
}

/** A selection tells the assistant which original a person is looking at.
 * It grants no rights. File and layout writes still go through the gateway. */
export function programSelectionContext(project: ProjectData, revision: number, selected?: ExecutionDocumentReference['glxSelection']) {
  if (selected && !project.deck.pages.some(page => page.id === selected.pageId))
    throw new Error('所选页面已移除，请从当前页重新发起。')
  const summary = projectSummary(project, revision, selected?.pageId, selected?.blockIds)
  // projectSummary filters missing and off-page blocks. Do not silently
  // present their parent page as the new target of an old request.
  if (selected && summary.selection.length !== selected.blockIds.length)
    throw new Error('工程选区已改变，请重新选择。')
  return summary
}
