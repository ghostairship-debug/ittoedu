import { resourceContentSha256 } from '../../../shared/resourceContent'
import type { EmbeddedWorkbookRequest, EmbeddedWorkbookResult } from '../../../shared/workbench/embeddedWorkbook'
import { blankOfficeContent } from './blankOfficeContent'
import { applyOfficeContent } from './OfficeContentService'
import { OfficePackage } from './officePackage'
import { inspectXlsx, recalculateXlsx } from './xlsxContent'
import { calculateXlsxTrialSeries } from './xlsxTrialSeries'

/** Worker only. The editor needs an identity for in-flight edits and clipboard
 * transfers. This virtual binding is never resolved as a workspace file. */
export async function projectEmbeddedWorkbook({ id, name, bytes, expectedVersion, content, selection, delivery }: EmbeddedWorkbookRequest): Promise<EmbeddedWorkbookResult> {
  if (content && content.format !== 'xlsx') throw new Error('内嵌工作簿只能应用 Excel 修改。')
  const before = bytes && resourceContentSha256(bytes)
  if (expectedVersion !== undefined && expectedVersion !== before)
    throw new Error('内嵌工作簿已改变，请重新读取后再修改。')
  const transfer = content?.edits.find(edit => 'type' in edit && edit.type === 'rangeTransfer')
  if (transfer && 'sourceVersion' in transfer && transfer.sourceVersion !== before)
    throw new Error('复制后工作簿已改变，请重新复制。')
  const workbookMoves: NonNullable<EmbeddedWorkbookResult['workbookMoves']> = []
  const prepared = content ? await applyOfficeContent(bytes, { ...content, operation: 'edit' }, undefined, workbookMoves)
    : bytes === undefined ? await applyOfficeContent(undefined, blankOfficeContent('xlsx')) : undefined
  const source = prepared?.bytes ?? bytes!
  const pkg = new OfficePackage(source)
  const diagnostics = prepared?.diagnostics ?? []
  // Imported cells can have stale or missing caches. A read or formatting
  // operation computes a projection without rewriting the source package.
  let outgoing: Uint8Array | undefined
  const cacheCheck = { cacheMismatches: [], formulaInputs: new Map<string, string[]>(), definedNames: new Map<string, string>() }
  if (!prepared?.calculation) {
    const preview = await recalculateXlsx(pkg, undefined, delivery ? 'delivery' : 'edit', delivery ? undefined : cacheCheck)
    outgoing = preview.deliveryBytes
    diagnostics.push(...preview.diagnostics.filter(item => item.code !== 'formula-caches-cleared'))
  }
  const inspection = inspectXlsx(pkg)
  diagnostics.push(...inspection.diagnostics ?? [])
  const filename = name?.trim().split(/[\\/]/).pop() || '工作簿'
  const path = 'glx:' + encodeURIComponent(id) + '/' + filename + (/\.xlsx$/i.test(filename) ? '' : '.xlsx')
  const snapshot = {
    binding: { path, fileVersion: outgoing || prepared ? resourceContentSha256(outgoing ?? source) : before!, bindingVersion: 1 },
    bytes: outgoing ?? source, inspection, history: { undoDepth: 0, redoDepth: 0, entries: [] },
    ...(diagnostics.length ? { diagnostics } : {}),
  }
  const result: EmbeddedWorkbookResult = { snapshot, ...(workbookMoves.length && { workbookMoves }) }
  // A merge can strip every cached value. Its edges still have to be checked
  // against the mismatches recorded on the untouched incoming workbook.
  if (cacheCheck.cacheMismatches.length) result.cacheMismatches = cacheCheck.cacheMismatches
  if (cacheCheck.formulaInputs.size) result.formulaInputs = cacheCheck.formulaInputs
  if (cacheCheck.definedNames.size) result.definedNames = cacheCheck.definedNames
  if (!selection) return result
  try {
    return { ...result, series: await calculateXlsxTrialSeries(pkg, selection) }
  } catch (error) {
    // A missing input or unsupported calculation does not discard an edit.
    return { ...result, trialError: error instanceof Error ? error.message : String(error) }
  }
}
