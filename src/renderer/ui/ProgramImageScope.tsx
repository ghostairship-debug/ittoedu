import { prepareWebImageScopeEdits, sharedStepImage } from '../../components/web/authoringRecords'
import { componentIsLocked, type ComponentAuthorSpot } from '../../shared/contracts/component-platform'
import { equalComponentValue } from '../../shared/componentValue'
import { readRuntimeAuthorSpots } from '../composition/runtime/runtimeLightEditCommands'
import { selectionMatchesSpot } from '../documents/interactionSelection'
import { useEditorStore } from '../store/editorStore'

export function ProgramImageScope({ documentId, spot }: { documentId: string; spot: ComponentAuthorSpot }) {
  const view = useEditorStore(state => state.courseView)
  const step = spot.geometry?.imageStep
  const local = Boolean(spot.binding?.context?.length)
  if (!step || !spot.authorKey || spot.bindingStatus !== 'bound' || spot.scope?.['document:path'])
    return <span role="status" className="program-edit-hint">拖动移位，双击换图。其他画面若复用同一对象，位置也会同步</span>
  const { instanceId } = spot
  const shared = view.editingProject && sharedStepImage(view.editingProject, spot)
  const blocked = !view.editingProject || view.snapshot?.humanEditingBlocked || componentIsLocked(view.editingProject, instanceId)
  const name = step.path.at(-1)?.attributes
  const change = () => {
    const state = useEditorStore.getState()
    void state.navigateCourseView(async doc => {
      const current = state.courseBridge.read(), project = current.editingProject
      const live = readRuntimeAuthorSpots(doc, instanceId).find(field =>
        field.id === spot.id && field.mountGeneration === spot.mountGeneration && selectionMatchesSpot(current.interactionSelection, field))
      if (doc !== documentId || !project || current.snapshot?.humanEditingBlocked || current.snapshot?.epoch !== view.snapshot?.epoch
        || useEditorStore.getState().canvasMode !== 'edit' || componentIsLocked(project, instanceId)
        || !live || !equalComponentValue(live.geometry?.imageStep, step) || !equalComponentValue(live.binding, spot.binding)
        || sharedStepImage(project, live) !== shared)
        throw new Error('当前步骤或选中的图片已变化，请重新选择。')
      const edits = prepareWebImageScopeEdits(project, live, !local)
      if (edits.length) await state.courseBridge.edit(edits, undefined, doc)
    })
  }
  return <button className="program-edit-hint" type="button" data-testid="program-image-scope"
    disabled={blocked} onClick={change} aria-pressed={local}
    title={shared ? '移除此步骤的单独修改，恢复共用设置。可撤销。' : '拖动移位，双击换图。点击切换这张图片的位置、大小和替换内容的适用范围。'}>
    {local ? '仅「' + (name?.['aria-label'] ?? name?.id ?? name?.href) + '」 · ' + (shared ? '恢复共用设置' : '改为共用') : '图片修改共用 · 仅用于当前步骤'}
  </button>
}
