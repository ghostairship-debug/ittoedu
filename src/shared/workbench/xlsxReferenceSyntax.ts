import { columnName, XLSX_COLUMN_LIMIT, XLSX_ROW_LIMIT } from './xlsxCoordinates'

export interface A1Coordinate { column?: number; row?: number; columnAbsolute?: boolean; rowAbsolute?: boolean }
export interface A1Range { source: string; first: A1Coordinate; last?: A1Coordinate; separator?: string }

function coordinate(value: string): A1Coordinate | null {
  const match = /^(?:(\$?)([A-Za-z]{1,3}))?(?:(\$?)([1-9]\d*))?$/.exec(value)
  if (!match || !value) return null
  const column = match[2] ? [...match[2].toUpperCase()].reduce((result, char) => result * 26 + char.charCodeAt(0) - 64, 0) : undefined
  const row = match[4] ? Number(match[4]) : undefined
  if ((column && column > XLSX_COLUMN_LIMIT) || (row && row > XLSX_ROW_LIMIT)) return null
  return { column, row, columnAbsolute: !!match[1], rowAbsolute: !!match[3] }
}

const rangeSeparator = /(\s*:\s*)/

export function parseA1Range(source: string): A1Range | null {
  const [a, separator, b] = source.trim().split(rangeSeparator)
  const first = coordinate(a)
  if (!first) return null
  if (!separator) return { source, first }
  const last = coordinate(b)
  if (!last || !!first.column !== !!last.column || !!first.row !== !!last.row) return null
  return { source, first, last, separator }
}

export function spellA1(point: A1Coordinate): string {
  return (point.column === undefined ? '' : (point.columnAbsolute ? '$' : '') + columnName(point.column))
    + (point.row === undefined ? '' : (point.rowAbsolute ? '$' : '') + point.row)
}

// Consume strings and quoted sheet labels as a whole, including labels
// qualifying a defined name or #REF!.
const token = /"(?:[^"]|"")*"|(?<![\p{L}\p{N}_.$])(?:('(?:[^']|'')*'|[^\s\\/*+\-^&=<>%:,;()\[\]{}"'!]+)!)?(\$?[A-Za-z]{1,3}\$?[1-9]\d*(?:\s*:\s*\$?[A-Za-z]{1,3}\$?[1-9]\d*)?|\$?[A-Za-z]{1,3}\s*:\s*\$?[A-Za-z]{1,3}|\$?[1-9]\d*\s*:\s*\$?[1-9]\d*)(?![\p{L}\p{N}_.$(!])|'(?:[^']|'')*'/gu

/** Identify A1 references once. Copying and structural edits have different
 * rules for absolute axes, affected sheets and deleted range endpoints. */
export function rewriteXlsxReferences(formula: string, mode: 'copy' | 'structure', rewrite: (range: A1Range, sheet?: string) => string): string {
  const copying = mode === 'copy'
  const code = formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, quoted => {
    if (quoted.startsWith('"')) return '""'
    if (/[\[\]:]/.test(quoted)) throw new Error(copying ? '当前复制或填充不能可靠移动外部或三维引用。' : '公式包含外部或三维引用，当前不能安全插入或删除行列。')
    return "''"
  })
  if (/:\s*(?:''|[^\s\\/*+\-^&=<>%:,;()\[\]{}"'!]+)!/.test(code))
    throw new Error(copying ? '当前复制或填充不能可靠移动三维或双限定端点引用。' : '公式包含双端点工作表限定或三维引用，当前不能安全插入或删除行列。')
  if (/[\[\]{}]/.test(code) || !copying && /\b(?:INDIRECT|OFFSET)\s*\(/i.test(code))
    throw new Error(copying ? '当前复制或填充不能可靠移动结构化、外部或数组引用。' : '公式包含动态、外部、结构化或数组引用，当前不能安全插入或删除行列。')
  return formula.replace(token, (match, sheet: string | undefined, source: string | undefined, offset: number) => {
    if (!source) return match
    // LOG10 is also a valid address. Only its bare function name can consume
    // a space before "(" here; after other references the space is intersection.
    if (!sheet && /^LOG10$/i.test(source) && /^\s+\(/.test(formula.slice(offset + source.length))) return match
    const name = sheet?.startsWith("'") ? sheet.slice(1, -1).replaceAll("''", "'") : sheet
    const prefix = sheet ? sheet + '!' : ''
    const range = parseA1Range(source)
    if (range) return prefix + rewrite(range, name)
    if (!source.includes(':')) return match
    // Outside the grid an A1 lookalike (e.g. YTD1) can be a defined name.
    // In a mixed range the sheet qualifier belongs to the first operand only.
    const [a, separator, b] = source.split(rangeSeparator)
    const first = coordinate(a), last = coordinate(b)
    if (first?.column && first.row) return prefix + rewrite({ source: a, first }, name) + separator + b
    if (last?.column && last.row) return prefix + a + separator + rewrite({ source: b, first: last })
    return match
  })
}
