import { XLSX_COLUMN_LIMIT, XLSX_ROW_LIMIT } from '../../../shared/workbench/xlsxCoordinates'
import { parseA1Range, rewriteXlsxReferences, spellA1, type A1Range } from '../../../shared/workbench/xlsxReferenceSyntax'

export interface XlsxAxisChange { sheet: string; axis: 'row' | 'column'; index: number; count: number; deleting: boolean }

/** Return the remaining interval after insertion/deletion. Absolute references
 * participate in structural edits too: dollar signs only affect copying. */
export function shiftAxisInterval(a: number, b: number, change: Omit<XlsxAxisChange, 'sheet' | 'axis'>): [number, number] | null {
  const reverse = a > b, first = Math.min(a, b), last = Math.max(a, b), end = change.index + change.count - 1
  let nextFirst = first, nextLast = last
  if (!change.deleting) {
    if (first >= change.index) nextFirst += change.count
    if (last >= change.index) nextLast += change.count
  } else if (last < change.index) { /* unchanged */ }
  else if (first > end) { nextFirst -= change.count; nextLast -= change.count }
  else {
    const remainingFirst = first < change.index ? first : end + 1
    const remainingLast = last > end ? last : change.index - 1
    if (remainingFirst > remainingLast) return null
    nextFirst = remainingFirst > end ? remainingFirst - change.count : remainingFirst
    nextLast = remainingLast > end ? remainingLast - change.count : remainingLast
  }
  return reverse ? [nextLast, nextFirst] : [nextFirst, nextLast]
}

export function shiftA1Range(source: string, change: XlsxAxisChange): string {
  const range = parseA1Range(source)
  if (!range) throw new Error(`不能可靠移动引用：${source}`)
  return shiftRange(range, change)
}

function shiftRange({ source, first, last }: A1Range, change: XlsxAxisChange): string {
  const axis = change.axis, start = first[axis]
  if (start === undefined) return source
  const shifted = shiftAxisInterval(start, last?.[axis] ?? start, change)
  if (!shifted || shifted.some(value => value < 1 || value > (axis === 'row' ? XLSX_ROW_LIMIT : XLSX_COLUMN_LIMIT))) return '#REF!'
  first[axis] = shifted[0]
  if (last) last[axis] = shifted[1]
  return spellA1(first) + (last ? ':' + spellA1(last) : '')
}

/** Absolute references participate in structural changes on their own sheet. */
export function shiftFormulaReferences(formula: string, ownerSheet: string | undefined, change: XlsxAxisChange): string {
  return rewriteXlsxReferences(formula, 'structure', (range, sheet) => {
    const name = sheet ?? ownerSheet
    if (!name) throw new Error('全局名称包含无工作表限定的引用，当前不能安全插入或删除行列。')
    return name.toLocaleLowerCase() === change.sheet.toLocaleLowerCase() ? shiftRange(range, change) : range.source
  })
}
