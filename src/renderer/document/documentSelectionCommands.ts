import type { DocumentContextSelection } from '../../shared/document/ports'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { prepareExecutionContentOutput, readTarget, textSelectionTarget } from '../../core/tools/ToolTargets'
import { workbenchSelection, type SelectionCapture } from '../workbench/SelectionContextController'

/** The file owner translates the selection into confirmed source offsets. */
export type DocumentSelectionAdapter = (snapshot: DocumentSnapshot, target: DocumentContextSelection) => SelectionCapture

/** Drain the existing input owner, then capture exactly the held selection in that document. */
export async function prepareDocumentSelection(documentId: string, target: DocumentContextSelection, capture: DocumentSelectionAdapter) {
  const snapshot = await workbenchSelection.prepare(documentId)
  let selection = capture(snapshot, target)
  if (snapshot.model.kind === 'markdown' && target.mode === 'layout')
    selection = { ...selection, targets: [textSelectionTarget(snapshot.model, selection.targets)] }
  return { snapshot, selection }
}

export async function requestDocumentSelection(documentId: string, target: DocumentContextSelection, instruction: string, capture: DocumentSelectionAdapter) {
  const { selection } = await prepareDocumentSelection(documentId, target, capture)
  await workbenchSelection.request(selection, instruction, true)
}

/** The text card reads from its captured target; later response/preview uses the same target. */
export async function prepareDocumentTextEdit(documentId: string, target: DocumentContextSelection, capture: DocumentSelectionAdapter, label?: string) {
  const { snapshot, selection } = await prepareDocumentSelection(documentId, target, capture)
  const range = selection.targets.length === 1 ? selection.targets[0] : textSelectionTarget(snapshot.model, selection.targets)
  if (!range || range.kind !== 'text-selection' && (range.kind !== 'markdown-range' || range.from >= range.to)) {
    throw new Error('请选择连续的一段文字再用 AI 修改。')
  }
  const captured = { ...selection, targets: [range] }
  const content = range.kind === 'text-selection'
    ? JSON.stringify(range.fragments.map(fragment => readTarget(snapshot.model, fragment.target)))
    : readTarget(snapshot.model, range)
  if (typeof content !== 'string') throw new Error('文字选区已改变，请重新选择。')
  return { target: range, label: label ?? selection.label,
    content, capture: captured, contentOutput: prepareExecutionContentOutput(snapshot, range) }
}
