import { captureSelection, workbenchSelection } from '../SelectionContextController'
import type { ElementCardView } from './elementCardController'

/** A card may outlive its toolbar. Resolve it in the original editor after pending input has settled. */
export async function selectElementCardField(card: ElementCardView) {
  const { documentId, epoch, revision, label } = card
  const target = structuredClone(card.target)
  const view = workbenchSelection.targetView(documentId)
  const previousSelection = workbenchSelection.getManual(documentId)
  const snapshot = await workbenchSelection.prepare(documentId)
  if (snapshot.documentId !== documentId || (epoch && epoch !== snapshot.epoch))
    throw new Error('这份作品已经重新打开，请重新定位当前内容。')
  if (!view || view !== workbenchSelection.targetView(documentId)) throw new Error('编辑视图已切换，请重新选择。')
  if (workbenchSelection.getManual(documentId) !== previousSelection) throw new Error('选区已改变，请重新选择。')
  if (revision !== undefined && (snapshot.revision !== revision || view.matches?.(snapshot.epoch, snapshot.revision) === false)
    && target.kind !== 'html-author-field' && target.kind !== 'course-surface' && target.kind !== 'course-instance')
    throw new Error('原文字范围已变化，请重新选择。')
  const selected = captureSelection(snapshot, card.group ?? [target], label)
  if (!view.select(target, card.group)) throw new Error('原选区暂不可定位，请重新选择。')
  if (target.kind !== 'course-surface' && target.kind !== 'course-instance') workbenchSelection.setManual(documentId, selected)
}
