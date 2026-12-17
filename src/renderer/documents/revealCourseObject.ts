import type { WorkspaceCellTarget, WorkspaceObjectTarget } from '../../shared/workbench/workspaceLinks'
import { parsedMergedRanges, position, rangeContains } from '../../shared/workbench/xlsxCoordinates'
import type { CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { sameWorkspacePath } from '../../shared/workspaceIdentity'
import { useEditorStore } from '../store/editorStore'
import { proEditorRailController } from '../ui/proEditorRailController'
import { resolveCourseProjectDiagnosticTargetRoute, selectCourseProjectDiagnosticRoute } from '../diagnostics/projectHealthNavigation'

export function currentCourseAt(path: string) {
  const binding = useEditorStore.getState().courseView.snapshot?.binding
  return binding?.kind === 'file' && sameWorkspacePath(binding.path, path)
}

/** Follow the actual owner in the current draft; a saved page number may already be obsolete. */
export async function revealCourseObject(target: WorkspaceObjectTarget | WorkspaceCellTarget, path?: string) {
  if (path && !currentCourseAt(path)) return
  await useEditorStore.getState().navigateCourseView(() => {
    const editor = useEditorStore.getState(), project = editor.courseView.project
    if (!project || (path && !currentCourseAt(path))) return
    const owner = 'cell' in target ? workbookView(project, target) : target
    if (!owner) {
      editor.setStatus('当前工程中没有可见的来源表格，请在「工程原件与关联」中核对。')
      return
    }
    const route = resolveCourseProjectDiagnosticTargetRoute(project, { kind: 'instance', ...owner })
    if (!route.available) {
      editor.setStatus('当前稿中找不到原来的位置，请核对工程中的修改。')
      return
    }
    selectCourseProjectDiagnosticRoute(editor.courseKernel, route, editor.setEditingScope)
    if ('cell' in target) {
      const { sheet, cell, version, embedded } = target
      if (editor.canvasMode !== 'edit' || !embedded || project.assets[embedded.assetId]?.workbookVersion !== version) {
        editor.setStatus('已定位表格。请在编辑模式中核对工作簿版本，再查看原单元格。')
        return
      }
      useEditorStore.setState({ workbookReveal: { instanceId: owner.instanceId, sheet, cell, version } })
    } else proEditorRailController.open('properties')
  })
}

function workbookView(project: CourseProjectV10, target: WorkspaceCellTarget) {
  const { embedded, sheet, cell } = target
  if (!embedded || project.id !== embedded.projectId) return
  const point = position(cell)
  const views = Object.values(project.instances).filter(item =>
    item.visible !== false && item.authoring?.workbook?.assetId === embedded.assetId)
  const selected = views.find(item => {
    const view = item.authoring!.workbook!
    return view.sheet === sheet && point && parsedMergedRanges([view.range]).some(area => rangeContains(area, point))
  }) ?? views[0]
  if (selected) return { projectId: project.id, instanceId: selected.id }
}
