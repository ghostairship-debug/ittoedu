import type { OfficeTableTarget } from './officeFields'
import type { DocxBodyBlock, OfficeContentInspection } from './officeFiles'

export interface OfficeTableChoice {
  target: OfficeTableTarget
  rows: number
  columns: number
  name?: string
  slide?: number
}

/** In Word, one physical cell can occupy several logical grid columns. */
export function* wordTableCells(table: Extract<DocxBodyBlock, { type: 'table' }>) {
  for (const [row, cells] of table.rows.entries()) {
    let column = 0
    for (const [index, paragraphs] of cells.entries()) {
      const colspan = table.cellProperties?.[row]?.[index]?.colspan ?? 1
      yield { row, column, colspan, paragraphs }
      column += colspan
    }
  }
}

/** Table addresses use the original document's zero-based coordinates. */
export function officeTableTargets(inspection: OfficeContentInspection): OfficeTableChoice[] {
  const result: OfficeTableChoice[] = []
  if (inspection.format === 'docx') {
    const widths = new Map<number, number>()
    for (const item of inspection.body ?? []) if (item.type === 'table') {
      let width = item.columnSizing?.widths.length ?? 0
      for (const cell of wordTableCells(item)) width = Math.max(width, cell.column + cell.colspan)
      widths.set(item.index, width)
    }
    inspection.tables.forEach((rows, table) => result.push({
      target: { format: 'docx', table, row: 0, column: 0 }, rows: rows.length,
      columns: widths.get(table) ?? rows.reduce((max, row) => Math.max(max, row.length), 0),
    }))
  }
  if (inspection.format === 'pptx') for (const slide of inspection.slides) for (const shape of slide.shapes) {
    if (shape.kind !== 'table' || !shape.cells) continue
    result.push({ target: { format: 'pptx', part: slide.part, shapeId: shape.shapeId, row: 0, column: 0 },
      slide: slide.index, name: shape.name, rows: shape.cells.length,
      columns: shape.cells.reduce((max, row) => Math.max(max, row.length), 0) })
  }
  return result
}
