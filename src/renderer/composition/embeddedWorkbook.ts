import { embeddedSource, planEmbeddedWorkbookEdit, planWorkbookBinding, planWorkbookUnbinding, planWorkbookInsertion, planWorkbookLink, planWorkbookView,
  type WorkbookInsertOptions, type WorkbookLinkInput, type WorkbookRunner } from '../../core/course/embeddedWorkbook'
import { readFieldWorkbook } from '../../core/course/embeddedOfficeFields'
import type { EmbeddedSourceAddress } from '../../core/course/embeddedSourceLink'
import { workbookCopyEdits } from '../../core/course/workbookRowIdentity'
import type { OfficeEditContent } from '../../shared/workbench/officeFiles'
import type { FileArtifactBinding } from '../../shared/workbench/mediaFiles'
import type { WorkbookProgramSelection } from '../../shared/contracts/component-platform/project'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { capturedCourseViewIsCurrent, settleCourseComponentInput, type CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { captureCourseInsertionTarget } from '../media/commitCourseMediaAuthoring'
import { flushPropertiesDrafts } from '../ui/properties/PropertyControls'
import { officeCopyOrigin, rememberOfficeCopy } from '../documents/programCopyHistory'
import { commitEmbeddedEdits, projectLinkedOffice } from './embeddedOffice'
import { renderEmbeddedDesign } from './embeddedDesign'

const linkedSources = { ...projectLinkedOffice, renderDesign: renderEmbeddedDesign }

const run: WorkbookRunner = async request => {
  if (!window.desktopAPI?.embeddedWorkbook) throw new Error('当前环境无法编辑内嵌工作簿。')
  return window.desktopAPI.embeddedWorkbook(request)
}

function capture(kernel: EditorStoreKernel) {
  const target = captureCourseInsertionTarget(kernel)
  if (target.activeStateId) throw new Error('请回到母版编辑内嵌原件。')
  return target
}

export async function insertEmbeddedWorkbook(kernel: EditorStoreKernel, target: CapturedCourseTarget, options: WorkbookInsertOptions) {
  if (!target.surfaceId || target.activeStateId) throw new Error('请在画布母版中插入工作簿。')
  const { edits, instanceId } = await planWorkbookInsertion(target, target.surfaceId, options, run)
  await kernel.editCaptured(kernel.capture(edits, target))
  if (capturedCourseViewIsCurrent(kernel.readView(), target)) kernel.selectInstances([instanceId], target.surfaceId, target.documentId)
  return instanceId
}

export async function readEmbeddedWorkbook(kernel: EditorStoreKernel, instanceId: EmbeddedSourceAddress) {
  const target = captureCourseInsertionTarget(kernel)
  return (await run(embeddedSource(target, instanceId))).snapshot
}

export async function editEmbeddedWorkbook(kernel: EditorStoreKernel, instanceId: EmbeddedSourceAddress, binding: FileArtifactBinding, content: OfficeEditContent) {
  const target = capture(kernel)
  const { edits, snapshot } = await planEmbeddedWorkbookEdit(target, instanceId, content, run, binding.fileVersion, linkedSources)
  await kernel.editCaptured(kernel.capture(edits, target))
  return snapshot
}

export function workbookFieldNotice(snapshot: Awaited<ReturnType<typeof editEmbeddedWorkbook>>) {
  return snapshot.diagnostics?.filter(item => item.code === 'office-field-local').map(item => item.message).join(' ')
}

export async function mergeWorkbookCopy(kernel: EditorStoreKernel, target: CapturedCourseTarget, assetId: string,
  sent: Uint8Array, incoming: Uint8Array) {
  const address = { assetId }, source = embeddedSource(target, address)
  const [base, returned, local] = await Promise.all([sent, incoming, source.bytes].map(async bytes =>
    (await run({ ...source, bytes })).snapshot.inspection.sheets))
  const plan = workbookCopyEdits(base, returned, local)
  if (plan.edits.length) {
    const result = await planEmbeddedWorkbookEdit(target, address, { format: 'xlsx', edits: plan.edits },
      run, target.project.assets[assetId].workbookVersion, linkedSources)
    await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, result.edits, [['assets', assetId]])
    if (result.notices) plan.notices.push(...result.notices)
  }
  return { count: plan.edits.length, notices: plan.notices }
}

export async function changeWorkbookLink(kernel: EditorStoreKernel, target: CapturedCourseTarget, address: EmbeddedSourceAddress,
  input: WorkbookLinkInput, applicable: () => boolean, historyGroup?: string, report?: (message: string) => void) {
  const id = typeof address === 'string' ? embeddedSource(target, address).id : address.assetId
  const edits = await planWorkbookLink(target, address, input, run, linkedSources, report)
  if (!applicable()) throw new Error('工作簿或来源已切换，当前稿已保留。')
  if (!edits.length) return false
  // The link belongs to the shared asset, independently of the displayed slide state.
  try {
    await kernel.editCaptured(kernel.capture(edits, { ...target, activeStateId: null }, [['assets', id]]), historyGroup)
    return true
  } catch (error) {
    const result = await settleCourseComponentInput(error)
    if (result === 'applied') return true
    if (result === 'pending') throw new Error('刷新结果尚未确认，请先核对当前稿。')
    throw error
  }
}

export async function extractEmbeddedWorkbook(kernel: EditorStoreKernel, instanceId: EmbeddedSourceAddress) {
  const target = captureCourseInsertionTarget(kernel), source = embeddedSource(target, instanceId)
  if (!await flushPropertiesDrafts(target.documentId)) throw new Error('请先完成工作簿中的输入。')
  const current = kernel.captureTarget(target.documentId)
  const { id } = embeddedSource(current, instanceId)
  if (target.epoch !== current.epoch || id !== source.id) throw new Error('待取出的原件已经改变，请重新选择。')
  return extractWorkbookAsset(current, id, kernel)
}

export async function extractWorkbookAsset(target: CapturedCourseTarget, assetId: string, kernel: EditorStoreKernel) {
  if (!window.desktopAPI?.extractWorkbook) throw new Error('当前环境无法取出工作簿。')
  const name = target.project.assets[assetId].filename ?? '工作簿.xlsx'
  const snapshot = kernel.readView().documents.find(item => item.documentId === target.documentId)
  const { bytes } = await readFieldWorkbook(target, assetId, request => run({ ...request, delivery: true }))
  const saved = await window.desktopAPI.extractWorkbook({ name, bytes })
  if (saved && snapshot?.epoch === target.epoch) {
    const remembered = await rememberOfficeCopy(officeCopyOrigin(target, assetId, snapshot), bytes)
    if (!remembered && capturedCourseViewIsCurrent(kernel.readView(), target))
      kernel.setFeedback({ statusMessage: '请保留这份 Excel 文件，合回单元格改动时需补选本次取出稿。' })
  }
  return saved
}

export async function setWorkbookView(kernel: EditorStoreKernel, instanceId: string, view: { sheet: string; range: string }) {
  const target = capture(kernel)
  const edits = await planWorkbookView(target, instanceId, view, run)
  const source = embeddedSource(target, instanceId)
  await kernel.editCaptured(kernel.capture(edits, target, [['assets', source.id]]))
}

export async function bindWorkbookProgram(kernel: EditorStoreKernel, instanceId: string, programId: string,
  selection: WorkbookProgramSelection | null, read: string[], append = false) {
  const target = capture(kernel)
  const source = embeddedSource(target, instanceId)
  const edits = selection ? await planWorkbookBinding(target, instanceId, programId, selection, read, run, append)
    : planWorkbookUnbinding(target, { assetId: source.id }, programId)
  if (!edits.length) return
  await kernel.editCaptured(kernel.capture(edits, target, [['assets', source.id], ['instances', instanceId, 'authoring', 'workbook']]))
}
