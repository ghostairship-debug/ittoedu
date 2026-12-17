import type { AttachmentExtractionResult } from '../../../shared/workbench/attachments'
import { position } from '../../../shared/workbench/xlsxCoordinates'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'

/** Use the editable workbook's calculation, never the imported formula cache.
 * One text representation per visible sheet keeps source locations and lets
 * ordinary material.read/find handle paging and later reads of the same bytes. */
export async function extractWorkbookMaterial(id: string, name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<AttachmentExtractionResult> {
  const { snapshot } = await projectEmbeddedWorkbookOffThread({ id, name, bytes }, signal)
  const material: AttachmentExtractionResult['material'] = {
    version: 1, format: 'xlsx', extractorVersion: 'xlsx-visible-cells-1', fragments: [], assets: [], gaps: [],
  }
  const workbook = { part: 'xl/workbook.xml' }
  for (const issue of snapshot.diagnostics ?? []) material.gaps.push({ locator: workbook, reason: issue.message })
  let hidden = false
  for (const sheet of snapshot.inspection.sheets) {
    if (sheet.state) { hidden = true; continue }
    const locator = { part: sheet.part ?? sheet.name }
    const hiddenRows = new Set(sheet.hiddenRows)
    const rows = new Map<number, string[]>()
    for (const { cell, value, formula, display } of sheet.cells) {
      if (value === null && formula === undefined) continue
      const point = position(cell)!
      if (hiddenRows.has(point.row) || sheet.hiddenColumns?.some(col => col.min <= point.column && point.column <= col.max)) {
        hidden = true
        continue
      }
      const row = rows.get(point.row) ?? []
      const result = value === null ? '未算出' : JSON.stringify(value)
        + (display !== undefined && display !== String(value) ? '（显示 ' + display + '）' : '')
      row.push(cell + (formula !== undefined ? ' =' + formula + ' → ' : ' ') + result)
      rows.set(point.row, row)
    }
    const text = ['工作表 ' + JSON.stringify(sheet.name), ...Array.from(rows.values(), row => row.join(' ｜ '))].join('\n')
    material.fragments.push({ id: sheet.part ?? sheet.name, kind: 'table', locator, text })
    if (sheet.charts?.length) material.gaps.push({ locator, reason: '仅提取可见单元格，未展开图表。' })
  }
  if (hidden) material.gaps.push({ locator: workbook, reason: '隐藏工作表及隐藏行列已略过。' })
  return { material, pageImages: [] }
}
