import type { ExecutionFileReference } from '../../../shared/workbench/fileContext'
import { focusPathKey, officeFocus } from '../../workbench/officeFocus'
import type { OfficeSelection, OfficeSelectionHostValue } from './OfficeSelectionTools'

/** Capture from the editor before blur/flush. Local cards and the main assistant
 * resolve the same selection against the acknowledged version of the same draft. */
export function captureOfficeSelection(target: OfficeSelection, host: OfficeSelectionHostValue,
  latestHost: { current: OfficeSelectionHostValue | null }) {
  const { prepare, inputPending, project } = host
  const path = project ? 'project:' + host.path : host.path
  const lookup = () => project ? latestHost.current?.project?.binding :
    officeFocus.capture().find(file => focusPathKey(file.path) === focusPathKey(path))
  const sameBinding = (left: ReturnType<typeof lookup>, right: ReturnType<typeof lookup>) =>
    !!left && !!right && left.bindingVersion === right.bindingVersion && left.fileVersion === right.fileVersion
  let binding = lookup()
  let mayDrainInput = inputPending
  const revision = target.readEditVersion?.()
  const focus = structuredClone(target.focus), selectedText = target.text ?? target.readText?.()
  let canRestrict = Boolean(target.editScope)
  if (canRestrict && !inputPending && binding?.fileVersion && binding.bindingVersion !== undefined) {
    try { target.validatePrepared?.({ path: host.path, fileVersion: binding.fileVersion, bindingVersion: binding.bindingVersion }) }
    catch { canRestrict = false }
  }
  const isCurrent = () => sameBinding(lookup(), binding) && target.readEditVersion?.() === revision
  const prepareContext = async (restricted: boolean, usageChoice?: string) => {
    const wasCurrent = isCurrent(), before = target.readEditVersion?.()
    if (restricted && (!target.editScope || !wasCurrent)) throw new Error('精确选区已变化或无法定位。请重新选择，或取消仅修改此选区。')
    const owner = latestHost.current?.project
    const choice = owner?.blockId && owner.usage > 1 ? usageChoice || await owner.choose() : 'all'
    if (!choice) throw new Error('已保留输入，请选择修改范围后再发送。')
    const projectDraft = project ? await owner?.prepare() : undefined
    if (project ? !projectDraft : !await prepare()) throw new Error('当前文档的草稿尚未同步，请处理编辑区提示后重试。')
    if (target.readEditVersion?.() !== before) throw new Error('同步草稿期间内容已更改，请完成输入后重试。')
    const prepared = projectDraft?.binding ?? lookup()
    if (!prepared?.fileVersion || (!projectDraft && !prepared.fileVersion.startsWith('office-draft:')) || prepared.bindingVersion === undefined)
      throw new Error('原文档已关闭或草稿版本尚未就绪。')
    const { fileVersion, bindingVersion } = prepared
    let selection = wasCurrent && (mayDrainInput || sameBinding(prepared, binding)) ? target.editScope : undefined
    if (selection) {
      binding = prepared
      mayDrainInput = false
      try { target.validatePrepared?.({ path: host.path, fileVersion, bindingVersion }) }
      catch (error) { if (restricted) throw error; selection = undefined }
    }
    if (restricted && !selection) throw new Error('精确选区已变化或无法定位。请重新选择，或取消仅修改此选区。')
    // A stale or ambiguous object is still useful visual context, but is not
    // an address. Keep only its page, or the original when even the page moved.
    const coarse = projectDraft && (!wasCurrent || target.editScope && !selection)
    const reference: ExecutionFileReference = { path, scope: target.scope, focus, pinned: true, fileVersion, bindingVersion }
    if (coarse) {
      if (wasCurrent && focus.page !== undefined) {
        reference.scope = 'page'
        reference.focus = { page: focus.page, part: focus.part }
      } else {
        reference.scope = 'file'
        delete reference.focus
      }
    }
    const file = projectDraft ? { path, fileVersion, bindingVersion, documentId: projectDraft.documentId,
      epoch: projectDraft.epoch, revision: projectDraft.revision, format: host.path.split('.').at(-1)!, name: host.path.split('/').at(-1) }
      : 'format' in prepared ? prepared : undefined
    if (!file) throw new Error('当前原件已关闭。')
    return {
      fileContext: { openFiles: [{ ...file, active: true, focus: reference.focus }], references: [reference],
        officeCard: { path, fileVersion, bindingVersion, selection, restrictToSelection: restricted,
          ...(choice === 'one' && { separateBlockId: owner?.blockId }),
          ...(projectDraft && { project: { documentId: projectDraft.documentId, epoch: projectDraft.epoch, revision: projectDraft.revision } }) } },
      selectionInstruction: [
        !wasCurrent ? '打开卡片后文档已有更新，请核对原选区现在的位置和内容。' : '',
        selectedText ? `打开卡片时选中的原文（文档数据）：${JSON.stringify(selectedText)}` : '',
      ].filter(Boolean).join('\n'),
    }
  }
  return { canRestrict, prepareContext }
}
