import { projectSummary, type ProjectData } from '../../../core/v2/guolingProject'
import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'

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
