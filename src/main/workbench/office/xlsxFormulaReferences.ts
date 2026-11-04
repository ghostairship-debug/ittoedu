export interface XlsxAxisChange { sheet: string; axis: 'row' | 'column'; index: number; count: number; deleting: boolean }
type Coordinate = { column?: number; row?: number; columnAbsolute?: boolean; rowAbsolute?: boolean }
const columnNumber = (value: string) => [...value.toUpperCase()].reduce((result, char) => result * 26 + char.charCodeAt(0) - 64, 0)
function columnName(value: number): string { let text = ''; for (; value > 0; value = Math.floor((value - 1) / 26)) text = String.fromCharCode(65 + (value - 1) % 26) + text; return text }
function coordinate(value: string): Coordinate | null {
  const point = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)$/.exec(value)
  if (point) { const column = columnNumber(point[2]), row = Number(point[4]); return column <= 16384 && row <= 1048576 ? { column, row, columnAbsolute: !!point[1], rowAbsolute: !!point[3] } : null }
  const column = /^(\$?)([A-Za-z]{1,3})$/.exec(value)
  if (column) { const number = columnNumber(column[2]); return number <= 16384 ? { column: number, columnAbsolute: !!column[1] } : null }
  const row = /^(\$?)([1-9]\d*)$/.exec(value)
  return row && Number(row[2]) <= 1048576 ? { row: Number(row[2]), rowAbsolute: !!row[1] } : null
}
function spelling(point: Coordinate) { return (point.column === undefined ? '' : (point.columnAbsolute ? '$' : '') + columnName(point.column)) + (point.row === undefined ? '' : (point.rowAbsolute ? '$' : '') + point.row) }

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
  const [a, b] = source.replace(/\s+/g, '').split(':'), first = coordinate(a), last = b ? coordinate(b) : first && { ...first }
  if (!first || !last || !!first.column !== !!last.column || !!first.row !== !!last.row) throw new Error(`不能可靠移动引用：${source}`)
  if (first[change.axis] === undefined) return source
  const shifted = shiftAxisInterval(first[change.axis]!, last[change.axis]!, change)
  if (!shifted || shifted.some(value => value < 1 || value > (change.axis === 'row' ? 1048576 : 16384))) return '#REF!'
  first[change.axis] = shifted[0]; last[change.axis] = shifted[1]
  return spelling(first) + (b ? ':' + spelling(last) : '')
}

/** Rebase ordinary A1, whole-row and whole-column references without evaluating
 * formulas. Refuse reference forms whose dependency semantics are not represented. */
export function shiftFormulaReferences(formula: string, ownerSheet: string | undefined, change: XlsxAxisChange): string {
  const fragments = formula.split(/("(?:[^"]|"")*")/g)
  const token = /(?<![\p{L}\p{N}_.$])(?:(('(?:[^']|'')*'|[^\s\\/*+\-^&=<>%:,;()\[\]{}"'!]+)!)?)(\$?[A-Za-z]{1,3}\$?[1-9]\d*(?:\s*:\s*\$?[A-Za-z]{1,3}\$?[1-9]\d*)?|\$?[A-Za-z]{1,3}\s*:\s*\$?[A-Za-z]{1,3}|\$?[1-9]\d*\s*:\s*\$?[1-9]\d*)(?![\p{L}\p{N}_.$(!])/gu
  return fragments.map((part, index) => {
    if (index % 2) return part
    if (/:\s*(?:'(?:[^']|'')*'|[^\s\\/*+\-^&=<>%:,;()\[\]{}"'!]+)!/.test(part)) throw new Error('公式包含双端点工作表限定或三维引用，当前不能安全插入或删除行列。')
    if (/[\[\]{}]/.test(part) || /\b(?:INDIRECT|OFFSET)\s*\(/i.test(part) || /(?:'[^']*:[^']*'|[^\s(),+*/]+:[^\s(),+*/]+)!/.test(part)) throw new Error('公式包含动态、外部、结构化、数组或三维引用，当前不能安全插入或删除行列。')
    return part.replace(token, (match, prefix: string | undefined, sheet: string | undefined, reference: string) => {
      if (!coordinate(reference.split(':')[0].trim())) return match
      const name = sheet ? sheet.startsWith("'") ? sheet.slice(1, -1).replaceAll("''", "'") : sheet : ownerSheet
      if (!name) throw new Error('全局名称包含无工作表限定的引用，当前不能安全插入或删除行列。')
      if (name.toLocaleLowerCase() !== change.sheet.toLocaleLowerCase()) return match
      return (prefix ?? '') + shiftA1Range(reference, change)
    })
  }).join('')
}
