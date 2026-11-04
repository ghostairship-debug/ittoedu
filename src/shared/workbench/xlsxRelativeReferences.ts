const XLSX_ROW_LIMIT = 1048576, XLSX_COLUMN_LIMIT = 16384
function columnName(value: number): string { let result = ''; for (; value > 0; value = Math.floor((value - 1) / 26)) result = String.fromCharCode(65 + (value - 1) % 26) + result; return result }

/** Relative A1 references move on fill/copy; strings, quoted sheet names and
 * absolute axes retain their spelling. This is not structural row/column rebasing. */
export function translateFormula(formula: string, rows: number, columns: number): string {
  const withoutStrings = formula.replace(/"(?:[^"]|"")*"/g, '""'), sheet = "(?:'(?:[^']|'')*'|[\\p{L}\\p{N}_.]+)"
  if (new RegExp(`${sheet}\\s*:\\s*${sheet}!|${sheet}!\\$?[A-Z]{1,3}\\$?[1-9]\\d*\\s*:\\s*${sheet}!`, 'iu').test(withoutStrings)) throw new Error('当前复制或填充不能可靠移动三维或双限定端点引用。')
  const fragments = formula.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/g)
  return fragments.map((part, index) => {
    if (index % 2) { if (part.startsWith("'") && /[\[\]:]/.test(part)) throw new Error('当前复制或填充不能可靠移动外部或三维引用。'); return part }
    if (/[\[\]{}]/.test(part)) throw new Error('当前复制或填充不能可靠移动结构化、外部或数组引用。')
    if (/[^\s+*/^&=<>(),:!]+:[^\s+*/^&=<>(),:!]+!/.test(part)) throw new Error('当前复制或填充不能可靠移动三维引用。')
    return part.replace(/(?<![\p{L}\p{N}_.])(?:(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})|(\$?)([1-9]\d*):(\$?)([1-9]\d*)|(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*))(?![\p{L}\p{N}_.(!])/gu,
      (match, ca: string, a: string, cb: string, b: string, ra: string, ar: string, rb: string, br: string, absoluteColumn: string, letters: string, absoluteRow: string, digits: string) => {
        const moveColumn = (label: string, absolute: string) => {
          const original = [...label.toUpperCase()].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0)
          if (original > XLSX_COLUMN_LIMIT) return null
          const next = original + (absolute ? 0 : columns)
          return next < 1 || next > XLSX_COLUMN_LIMIT ? '#REF!' : absolute + columnName(next)
        }
        const moveRow = (label: string, absolute: string) => { const next = Number(label) + (absolute ? 0 : rows); return next < 1 || next > XLSX_ROW_LIMIT ? '#REF!' : absolute + next }
        if (a) { const first = moveColumn(a, ca), last = moveColumn(b, cb); return first === null || last === null ? match : first === '#REF!' || last === '#REF!' ? '#REF!' : first + ':' + last }
        if (ar) { const first = moveRow(ar, ra), last = moveRow(br, rb); return first === '#REF!' || last === '#REF!' ? '#REF!' : first + ':' + last }
        const column = moveColumn(letters, absoluteColumn), row = moveRow(digits, absoluteRow)
        return column === null ? match : column === '#REF!' || row === '#REF!' ? '#REF!' : column + row
      })
  }).join('')
}
