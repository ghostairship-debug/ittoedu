import { XLSX_COLUMN_LIMIT, XLSX_ROW_LIMIT } from './xlsxCoordinates'
import { rewriteXlsxReferences, spellA1, type A1Coordinate } from './xlsxReferenceSyntax'

/** Relative A1 references move on fill/copy; strings, quoted sheet names and
 * absolute axes retain their spelling. This is not structural row/column rebasing. */
export function translateFormula(formula: string, rows: number, columns: number): string {
  function move(point: A1Coordinate): string {
    if (point.column !== undefined && !point.columnAbsolute) {
      point.column += columns
      if (point.column < 1 || point.column > XLSX_COLUMN_LIMIT) return '#REF!'
    }
    if (point.row !== undefined && !point.rowAbsolute) {
      point.row += rows
      if (point.row < 1 || point.row > XLSX_ROW_LIMIT) return '#REF!'
    }
    return spellA1(point)
  }
  return rewriteXlsxReferences(formula, 'copy', ({ first, last, separator }) => {
    const start = move(first)
    if (!last) return start
    const end = move(last)
    if ((first.row === undefined || first.column === undefined) && (start === '#REF!' || end === '#REF!')) return '#REF!'
    return start + separator + end
  })
}
