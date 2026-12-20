import { nanoid } from 'nanoid'
import { planOfficeField, readFieldWord, readFieldWorkbook, type OfficeFieldChange } from '../../core/course/embeddedOfficeFields'
import type { EmbeddedSourceAddress } from '../../core/course/embeddedSourceLink'
import type { WorkbookRunner } from '../../core/course/embeddedWorkbook'
import {
  embeddedOfficeAsset, embeddedOfficeSource, planEmbeddedOfficeEdit, planOfficeInsertion, planOfficeLink, planOfficeView, planPresentationCopy,
  type OfficeInsertOptions, type OfficeLinkInput, type OfficeRenderer,
} from '../../core/course/embeddedOffice'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import type { OfficeViewRange, WorkspaceSourceLink } from '../../shared/contracts/component-platform/project'
import type { EmbeddedOfficeFormat, EmbeddedOfficeRequest, EmbeddedOfficeSnapshot } from '../../shared/workbench/embeddedOffice'
import type { FileArtifactBinding } from '../../shared/workbench/mediaFiles'
import type { OfficeEditContent } from '../../shared/workbench/officeFiles'
import type { OfficeTableTarget } from '../../shared/workbench/officeFields'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { rangeReadings } from '../../shared/workbench/officeCellValue'
import { capturedCourseViewIsCurrent, settleCourseComponentInput, type CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { linkedPresentationBase, rememberOfficeCopy, officeCopyOrigin } from '../documents/programCopyHistory'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { flushPropertiesDrafts } from '../ui/properties/PropertyControls'

export type EmbeddedOfficeInsertOptions = OfficeInsertOptions & {
  format: EmbeddedOfficeFormat
  bytes?: Uint8Array
  /** The page picker already inspected this exact source before the user chose a slide. */
  prepared?: EmbeddedOfficeSnapshot
}
export type EmbeddedOfficeOwner = Pick<CapturedCourseTarget, 'documentId' | 'epoch'> & { assetId: string }

async function run(request: EmbeddedOfficeRequest): Promise<EmbeddedOfficeSnapshot> {
  if (!window.desktopAPI?.embeddedOffice) throw new Error('当前环境无法编辑内嵌文档。')
  return window.desktopAPI.embeddedOffice(request)
}

export const projectLinkedOffice = {
  embeddedOffice: run,
  renderOffice: (async (snapshot, view) =>
    (await import('./officePreview')).buildEmbeddedOfficeHtml(snapshot, view)) as OfficeRenderer,
}

export const fieldWorkbook: WorkbookRunner = async input => {
  if (!window.desktopAPI?.embeddedWorkbook) throw new Error('当前环境无法读取内嵌工作簿。')
  return window.desktopAPI.embeddedWorkbook(input)
}

export function inspectFieldWorkbook(target: CapturedCourseTarget, id: string) {
  return readFieldWorkbook(target, id, fieldWorkbook)
}

export function inspectFieldWord(target: CapturedCourseTarget, id: string) {
  return readFieldWord(target, id, run)
}

export async function previewEmbeddedRange(document: EmbeddedOfficeSnapshot, sheet: Worksheet, range: string, target: OfficeTableTarget) {
  const rows = rangeReadings([sheet], { sheet: sheet.name, range })
  const result = await run({ id: document.binding.path, bytes: document.bytes, format: target.format,
    expectedVersion: document.binding.fileVersion, fieldEdit: { type: 'bindRange', target, rows, preview: true } })
  if (!result.fieldInfo?.range) throw new Error('未能预览所选区域。')
  return result.fieldInfo.range
}

export async function editOfficeField(kernel: EditorStoreKernel, target: CapturedCourseTarget, instanceId: string,
  input: OfficeFieldChange, expectedVersion: string, sourceVersion?: string) {
  if (target.activeStateId) throw new Error('请回到母版修改内嵌文档的关联。')
  const { render, commit, notice } = change(kernel, target)
  const edits = await planOfficeField(target, instanceId, input, expectedVersion, sourceVersion, fieldWorkbook,
    { embeddedOffice: run, renderOffice: render, notice })
  const { id } = embeddedOfficeSource(target, instanceId)
  const reads = [['assets', id]]
  if (input.type !== 'unlink') reads.push(['assets', input.assetId])
  await commit(edits, reads)
}

export function inspectEmbeddedOffice(format: EmbeddedOfficeFormat, name?: string, bytes?: Uint8Array) {
  return run({ id: nanoid(), format, name, bytes })
}

// A pending input can finish after the foreground tab or slide has changed.
// Its source still belongs to the document and asset that opened the editor.
function capture(kernel: EditorStoreKernel, address: EmbeddedSourceAddress, owner?: EmbeddedOfficeOwner) {
  const target = kernel.captureOwnedTarget?.(owner?.documentId) ?? kernel.captureTarget(owner?.documentId)
  const { id, name, bytes, format } = embeddedOfficeSource(target, address)
  if (owner && (owner.epoch !== target.epoch || owner.assetId !== id))
    throw new Error('内嵌文档已切换，请回到原件重新编辑。')
  return { target, source: { id, name, bytes, format } }
}

/** The GLX session acknowledges the source and all its views in one history entry. */
export async function commitEmbeddedEdits(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  edits: ComponentEdit[], readPaths: string[][] = [], historyGroup?: string) {
  if (!edits.length) return
  try { await kernel.editCaptured(kernel.capture(edits, target, readPaths), historyGroup) }
  catch (error) {
    const result = await settleCourseComponentInput(error)
    if (result === 'pending') throw new Error('内嵌文档的修改尚未确认，请先核对当前稿。')
    if (result !== 'applied') throw error
  }
}

function change(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  report = (statusMessage: string) => kernel.setFeedback({ statusMessage })) {
  const notices = new Set<string>()
  const notice = (message: string) => { notices.add(message) }
  const render: OfficeRenderer = async (snapshot, view) => {
    const { buildEmbeddedOfficeHtml } = await import('./officePreview')
    return buildEmbeddedOfficeHtml(snapshot, view, notice)
  }
  async function commit(edits: ComponentEdit[], readPaths: string[][] = [], historyGroup?: string) {
    await commitEmbeddedEdits(kernel, target, edits, readPaths, historyGroup)
    if (notices.size && capturedCourseViewIsCurrent(kernel.readView(), target))
      report([...notices].join(' '))
  }
  return { render, commit, notice }
}

export async function insertEmbeddedOffice(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  { format, bytes, copyOf, prepared, ...options }: EmbeddedOfficeInsertOptions) {
  if (!target.surfaceId || target.activeStateId) throw new Error('请在画布母版中插入文档。')
  const existing = copyOf ?? options.assetId
  const asset = existing && target.project.assets[existing]
  if (existing && (!asset || !asset.officeVersion || !target.resources.assets[existing]))
    throw new Error('要使用的内嵌原件已移除。')
  const name = options.name ?? (asset ? asset.filename : undefined)
  const snapshot = prepared ?? await run({ id: existing ?? nanoid(), format, name,
    bytes: existing ? target.resources.assets[existing] : bytes })
  const { render, commit } = change(kernel, target)
  const { edits, instanceId } = await planOfficeInsertion(target, target.surfaceId,
    { ...options, name, copyOf, assetId: copyOf ? undefined : options.assetId }, snapshot, render)
  await commit(edits, existing ? [['assets', existing]] : [])
  if (capturedCourseViewIsCurrent(kernel.readView(), target)) kernel.selectInstances([instanceId], target.surfaceId, target.documentId)
  return instanceId
}

export async function readEmbeddedOffice(kernel: EditorStoreKernel, address: EmbeddedSourceAddress, owner?: EmbeddedOfficeOwner) {
  return run(capture(kernel, address, owner).source)
}

async function update(kernel: EditorStoreKernel, address: EmbeddedSourceAddress, binding: FileArtifactBinding,
  input: Pick<EmbeddedOfficeRequest, 'content' | 'replacement'>, owner?: EmbeddedOfficeOwner) {
  const { target, source } = capture(kernel, address, owner)
  if (target.activeStateId && !owner) throw new Error('请回到母版编辑内嵌原件。')
  const snapshot = await run({ ...source, ...input, expectedVersion: binding.fileVersion })
  const { render, commit, notice } = change(kernel, { ...target, activeStateId: null })
  const edits = await planEmbeddedOfficeEdit(target, address, snapshot, render, binding.fileVersion, input.content, undefined, run, notice)
  await commit(edits)
  return snapshot
}

export function editEmbeddedOffice(kernel: EditorStoreKernel, address: EmbeddedSourceAddress, binding: FileArtifactBinding,
  content: OfficeEditContent, owner?: EmbeddedOfficeOwner) {
  return update(kernel, address, binding, { content }, owner)
}

export function commitEmbeddedOffice(kernel: EditorStoreKernel, address: EmbeddedSourceAddress, binding: FileArtifactBinding,
  bytes: Uint8Array, owner?: EmbeddedOfficeOwner) {
  return update(kernel, address, binding, { replacement: bytes }, owner)
}

export async function mergePresentationCopy(kernel: EditorStoreKernel, target: CapturedCourseTarget, id: string,
  base: Uint8Array, incoming: Uint8Array) {
  const { render, commit } = change(kernel, { ...target, activeStateId: null })
  const edits = await planPresentationCopy(target, id, base, incoming, run, render)
  if (!edits.length) return false
  await commit(edits, [['assets', id]])
  return true
}

export async function changeOfficeLink(kernel: EditorStoreKernel, target: CapturedCourseTarget, address: EmbeddedSourceAddress,
  input: OfficeLinkInput, applicable: () => boolean, historyGroup?: string, report?: (message: string) => void) {
  const id = typeof address === 'string' ? embeddedOfficeSource(target, address).id : address.assetId
  // The source belongs to the entire GLX, including views on other slides.
  const { render, commit, notice } = change(kernel, { ...target, activeStateId: null }, report)
  let base: WorkspaceSourceLink | undefined
  const edits = await planOfficeLink(target, address, input, run, render, notice, link => { base = link })
  if (!applicable()) throw new Error('文档或来源已切换，当前稿已保留。')
  if (!edits.length) return false
  await commit(edits, [['assets', id]], historyGroup)
  if (base && 'bytes' in input) {
    const doc = kernel.readView().documents.find(d => d.documentId === target.documentId)
    await linkedPresentationBase(target, id, doc, base, input.bytes)
  }
  return true
}

export async function setOfficeView(kernel: EditorStoreKernel, instanceId: string, range: OfficeViewRange) {
  const { target, source } = capture(kernel, instanceId)
  if (target.activeStateId) throw new Error('请回到母版修改显示范围。')
  const snapshot = await run(source)
  const { render, commit } = change(kernel, target)
  const edits = await planOfficeView(target, instanceId, range, snapshot, render)
  await commit(edits, [['assets', source.id]])
}

export async function extractEmbeddedOffice(kernel: EditorStoreKernel, address: EmbeddedSourceAddress, owner?: EmbeddedOfficeOwner) {
  const { target, source } = capture(kernel, address, owner)
  if (!await flushPropertiesDrafts(target.documentId)) throw new Error('请先完成文档中的输入。')
  const current = capture(kernel, address, { ...target, assetId: source.id })
  return extractOfficeAsset(current.target, source.id, kernel)
}

export async function extractOfficeAsset(target: CapturedCourseTarget, assetId: string, kernel: EditorStoreKernel) {
  if (!window.desktopAPI?.extractOffice) throw new Error('当前环境无法取出内嵌文档。')
  const { version, ...source } = embeddedOfficeAsset(target, assetId)
  const snapshot = kernel.readView().documents.find(item => item.documentId === target.documentId)
  const bytes = target.project.assets[assetId].officeCells
    ? (await run({ ...source, expectedVersion: version, fieldEdit: { type: 'extract' } })).bytes : source.bytes
  const saved = await window.desktopAPI.extractOffice({ name: source.name, format: source.format, bytes })
  if (saved && snapshot?.epoch === target.epoch) {
    const remembered = await rememberOfficeCopy(officeCopyOrigin(target, assetId, snapshot), bytes)
    if (!remembered && capturedCourseViewIsCurrent(kernel.readView(), target))
      kernel.setFeedback({ statusMessage: source.format === 'pptx' ? '请保留这份 PPT 文件，合回时需补选本次取出稿。'
        : '请保留这份 Word 文件，合回正文时需补选本次取出稿。' })
  }
  return saved
}
