import { createDocx, editDocx, inspectDocx } from './docxContent'
import { createPptx, editPptx, inspectPptx } from './pptxContent'
import { createXlsx, inspectXlsx, recalculateXlsx } from './xlsxContent'
import { applyXlsxEdits } from './xlsxProductivity'
import { xlsxCalculationInputs } from './xlsxCalculationInputs'
import { assertXlsxValidationChanges } from './xlsxRuleEngine'
import { OfficePackage } from './officePackage'
import { officeContentRequestSchema, type OfficeContentInspection, type OfficeContentRequest, type OfficeContentResult, type OfficeFormat } from '../../../shared/workbench/officeFiles'

export { officeContentRequestSchema } from '../../../shared/workbench/officeFiles'
export type { OfficeContentRequest, OfficeContentResult, OfficeContentInspection, OfficeFormat } from '../../../shared/workbench/officeFiles'

/** Pure file transformation. The existing file owner applies returned bytes with its save/CAS rules. */
export async function applyOfficeContent(bytes: Uint8Array | undefined, input: OfficeContentRequest,
  paragraphOrders?: Record<number, number[]>): Promise<OfficeContentResult> {
  const request = officeContentRequestSchema.parse(input)
  if (request.operation === 'create' && bytes !== undefined) throw new Error('新建操作不能覆盖已有 Office 字节；请使用 edit')
  if (request.operation === 'edit' && bytes === undefined) throw new Error('Office 编辑需要当前文件字节')
  let created = false
  const diagnostics: OfficeContentResult['diagnostics'] = []
  if (request.operation === 'create') {
    bytes = request.format === 'docx' ? await createDocx(request) : request.format === 'xlsx' ? await createXlsx(request, diagnostics) : await createPptx(request, diagnostics)
    created = true
  }
  const pkg = new OfficePackage(bytes!)
  const previous = request.format === 'xlsx' && !created ? new OfficePackage(bytes!) : undefined
  const inputProjection = request.format === 'xlsx' ? xlsxCalculationInputs : undefined
  const previousInputs = inputProjection && !created ? inputProjection(pkg) : undefined
  let xlsxProductivity: OfficeContentResult['xlsxProductivity']
  const workbookMoves: OfficeContentResult['workbookMoves'] = previous ? [] : undefined
  if (request.operation === 'edit') {
    if (request.format === 'docx') editDocx(pkg, request, paragraphOrders)
    else if (request.format === 'xlsx') xlsxProductivity = await applyXlsxEdits(pkg, request.edits, undefined, workbookMoves)
    else await editPptx(pkg, request, diagnostics)
  }
  // Human, semantic AI, native edits and candidates use the same calculation
  // inputs. Direct formatting and dimensions keep their existing cached values.
  const calculation = request.format === 'xlsx' && (created || previousInputs !== inputProjection!(pkg))
    ? await recalculateXlsx(pkg, request.operation === 'create' ? request : undefined) : undefined
  if (previous && request.operation === 'edit') assertXlsxValidationChanges(previous, pkg, request)
  return {
    format: request.format, bytes: pkg.save(), changedParts: created ? Object.keys(pkg.parts) : [...pkg.changed],
    ...(xlsxProductivity ? { xlsxProductivity } : {}), ...(workbookMoves && { workbookMoves }),
    diagnostics: [...diagnostics, ...(calculation?.diagnostics ?? [])], ...(calculation ? { calculation: calculation.calculation } : {}),
  }
}

export function inspectOfficeContent(bytes: Uint8Array, format: OfficeFormat): OfficeContentInspection {
  const pkg = new OfficePackage(bytes)
  return format === 'docx' ? inspectDocx(pkg) : format === 'xlsx' ? inspectXlsx(pkg) : inspectPptx(pkg)
}
