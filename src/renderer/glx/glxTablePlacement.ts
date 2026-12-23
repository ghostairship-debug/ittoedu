import { workbookViewHtml } from '../../core/office/linkage/workbook'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { OfficeContentInspection } from '../../shared/workbench/officeFiles'
import { cellName, parsedMergedRanges } from '../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import { prepareArtwork } from './GlxInsertMenu'
import type { OfficeRange } from './glxOfficePlacement'

export function independentTablePlacement(project: ProjectData, pageId: string, stateId: string | undefined,
  inspection: Extract<OfficeContentInspection, { format: 'xlsx' }>, view: Extract<OfficeRange, { format: 'xlsx' }>) {
  const page = project.deck.pages.find(item => item.id === pageId)
  if (!page) throw new Error('目标页已移除，请重新选择。')
  // Start from exactly the same visible cells, computed values and colours as the linked view.
  const html = workbookViewHtml({ inspection }, view)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const table = doc.querySelector('table')!
  table.removeAttribute('data-embedded-workbook-view')
  const cells = new Map(Array.from(table.querySelectorAll('td'), cell => [cell.dataset.cell!, cell]))
  const columns = table.rows[0].cells.length
  const sheet = inspection.sheets.find(item => item.name === view.sheet)!
  const area = parseXlsxSelectionRange(view.range)
  for (const { first, last } of parsedMergedRanges(sheet.mergedRanges)) {
    const anchor = cells.get(cellName(first))
    if (!anchor) continue
    const partners = []
    let width = 1, height = 1
    for (let row = first.row; row <= Math.min(last.row, area.last.row); row++) {
      for (let column = first.column; column <= Math.min(last.column, area.last.column); column++) {
        const other = cells.get(cellName({ row, column }))
        if (!other || other === anchor) continue
        partners.push(other)
        if (row === first.row) width++
        if (column === first.column) height++
      }
    }
    if (partners.some(cell => cell.textContent)) continue
    if (width > 1) anchor.colSpan = width
    if (height > 1) anchor.rowSpan = height
    for (const cell of partners) cell.remove()
  }
  for (const cell of cells.values()) cell.removeAttribute('data-cell')
  const { block, path } = prepareArtwork(project, page, '表格')
  const w = Math.min(page.width, Math.max(150, columns * 110))
  const h = Math.min(page.height, Math.max(48, table.rows.length * 36))
  const { frame } = block
  frame.x = Math.max(0, Math.min(page.width - w, frame.x + (frame.w - w) / 2))
  frame.y = Math.max(0, Math.min(page.height - h, frame.y + (frame.h - h) / 2))
  frame.w = w
  frame.h = h
  const operations: ProjectEditInput['operations'] = [{ op: 'block.place', block }]
  const state = project.canvas.states.find(item => item.pageId === pageId && (stateId ? stateId === item.id : item.initial))
  if (state?.visibleBlockIds) operations.push({ op: 'state.update', stateId: state.id,
    patch: { visibleBlockIds: [...state.visibleBlockIds, block.id] } })
  return { operations, ids: [block.id], pageId, sources: [{ path, after: '<!doctype html>' + doc.documentElement.outerHTML }] }
}
