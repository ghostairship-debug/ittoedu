import type { CourseInsertionOptions } from '../../core/course/courseElementInsertion'
import { embeddedOfficeAsset } from '../../core/course/embeddedOffice'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { flushPropertiesDrafts } from '../ui/properties/PropertyControls'
import { extractDesignAsset, insertEmbeddedDesign } from './embeddedDesign'
import { extractOfficeAsset, insertEmbeddedOffice } from './embeddedOffice'
import { extractWorkbookAsset, insertEmbeddedWorkbook } from './embeddedWorkbook'

/** A dependent original, such as the workbook brought along with a copied
 * poster, belongs to the GLX even when it has no placement of its own. */
function originalFormat(target: CapturedCourseTarget, assetId: string) {
  const asset = target.project.assets[assetId]
  if (!asset || !target.resources.assets[assetId]) throw new Error('工程中的原件已移除，请重新选择。')
  if (asset.workbookVersion) return 'xlsx'
  if (asset.designVersion) return 'design'
  if (asset.officeVersion) return embeddedOfficeAsset(target, assetId).format
  throw new Error('请选择工程内的 Excel、Word、PPT 或分层设计原件。')
}

export async function placeExistingOriginal(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  assetId: string, placement: CourseInsertionOptions): Promise<string> {
  const format = originalFormat(target, assetId)
  const options = { ...placement, assetId }
  if (format === 'xlsx') return insertEmbeddedWorkbook(kernel, target, options)
  if (format === 'design') return insertEmbeddedDesign(kernel, target, options)
  return insertEmbeddedOffice(kernel, target, { ...options, format })
}

export async function extractExistingOriginal(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  assetId: string): Promise<boolean> {
  const format = originalFormat(target, assetId)
  if (!await flushPropertiesDrafts(target.documentId)) throw new Error('请先完成当前输入，再取出原件。')
  const current = kernel.captureOwnedTarget?.(target.documentId) ?? kernel.captureTarget(target.documentId)
  if (current.epoch !== target.epoch || originalFormat(current, assetId) !== format)
    throw new Error('待取出的原件已经改变，请重新选择。')
  const name = current.project.assets[assetId].filename, bytes = current.resources.assets[assetId]
  if (format === 'xlsx') return extractWorkbookAsset(name ?? '工作簿.xlsx', bytes)
  if (format === 'design') return extractDesignAsset(name ?? '画布.design.json', bytes)
  return extractOfficeAsset(current, assetId, kernel)
}
