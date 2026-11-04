import type { EditorState } from 'prosemirror-state'
import { wordSelectedParagraphs, type WordInspection } from './wordEditorModel'

export function wordTableContext(inspection: WordInspection, state: EditorState) {
  const selected = wordSelectedParagraphs(state).map(paragraph => paragraph.index)
  if (!selected.length) return null
  const block = inspection.body?.find(block => block.type === 'table' && block.paragraphs.includes(selected[0]))
  if (!block || block.type !== 'table' || !block.simple || !selected.every(index => block.paragraphs.includes(index))) return null
  const cells = block.rows.flatMap((row, rowIndex) => {
    let column = 0
    return row.map((paragraphs, cellIndex) => {
      const properties = block.cellProperties?.[rowIndex]?.[cellIndex], value = { row: rowIndex, column, colspan: properties?.colspan ?? 1, rowspan: properties?.rowspan ?? 1, skip: properties?.skip ?? false, paragraphs }
      column += value.colspan
      return value
    })
  })
  const selectedCells = cells.filter(cell => !cell.skip && cell.paragraphs.some(index => selected.includes(index)))
  if (!selectedCells.length) return null
  const row = Math.min(...selectedCells.map(cell => cell.row)), column = Math.min(...selectedCells.map(cell => cell.column))
  const rowCount = Math.max(...selectedCells.map(cell => cell.row + cell.rowspan)) - row, columnCount = Math.max(...selectedCells.map(cell => cell.column + cell.colspan)) - column
  return { table: block.index, row, column, rowCount, columnCount, selectedCells: selectedCells.length,
    ...(block.columnSizing ? { columnSizing: block.columnSizing } : {}),
    merged: cells.some(cell => cell.colspan > 1 || cell.rowspan > 1 || cell.skip), canSplit: selectedCells.length === 1 && selectedCells[0].colspan * selectedCells[0].rowspan > 1 }
}
