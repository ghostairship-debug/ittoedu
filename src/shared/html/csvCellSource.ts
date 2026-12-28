import { parseFragment } from 'parse5'

// The ?raw module reverses these escapes after reading script.textContent.
// Ordinary text/csv scripts, including literal entity spellings, stay verbatim.
export function encodeTable(raw: string): string {
  return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('\r', '&#13;')
}

export function decodeSnapshot(value: string): string {
  return value.replaceAll('&#13;', '\r').replaceAll('&lt;', '<').replaceAll('&amp;', '&')
}

// An ordinary script data block has no decoder. An imported table already has
// a reader, including its line-ending convention. Keep that reader untouched.
export function replaceCsvTable(value: unknown, csv: { escaped: boolean; crlf?: boolean }) {
  if (typeof value !== 'string') throw new Error('请选择 CSV 文本。')
  if (csv.escaped) return encodeTable(csv.crlf ? value.replaceAll('\r\n', '\n') : value)
  checkScriptBoundary(value)
  return value
}

function checkScriptBoundary(body: string) {
  if (!/<!--|<\/script/i.test(body)) return
  const start = '<script type="text/csv">'
  const node = parseFragment(start + body + '</script>', { sourceCodeLocationInfo: true }).childNodes[0]
  if (!node || !('tagName' in node) || node.sourceCodeLocation?.endTag?.startOffset !== start.length + body.length) {
    throw new Error('此内容会改变 CSV 所在的 script 标签结束位置')
  }
}

function* cells(raw: string, escaped: boolean) {
  // Scan the source itself so even a decoded CRLF occupies its original span.
  const boundary = escaped ? /[",\n]|\r\n?|&#13;\n?/g : /[",\n]|\r\n?/g
  let from = raw.charCodeAt(0) === 0xfeff ? 1 : 0
  if (from === raw.length) return
  let row = 0, column = 0
  for (;;) {
    const quoted = raw[from] === '"'
    let end = from
    if (quoted) {
      do {
        const quote = raw.indexOf('"', end + 1)
        if (quote < 0) throw new Error('CSV 第 ' + (row + 1) + ' 行第 ' + (column + 1) + ' 列引号未闭合')
        end = quote + 1
      } while (raw[end] === '"')
    }
    boundary.lastIndex = end
    const next = boundary.exec(raw)
    const to = next?.index ?? raw.length
    if (next?.[0] === '"' || quoted && to !== end) {
      throw new Error('CSV 第 ' + (row + 1) + ' 行第 ' + (column + 1) + ' 列引号位置有误')
    }
    yield { row, column, from, to, quoted }
    if (!next) return
    from = boundary.lastIndex
    if (next[0] === ',') column++
    else {
      if (from === raw.length) return
      row++
      column = 0
    }
  }
}

export function csvCells(raw: string, escaped: boolean): string[][] {
  const rows: string[][] = []
  for (const { row, from, to, quoted } of cells(raw, escaped)) {
    const value = quoted ? raw.slice(from + 1, to - 1).replaceAll('""', '"') : raw.slice(from, to)
    const fields = rows[row] ??= []
    fields.push(escaped ? decodeSnapshot(value) : value)
  }
  return rows
}

function fieldText(raw: string, cell: { from: number; to: number; column: number; quoted: boolean }, value: string) {
  // An unquoted empty last record would disappear after the preceding newline.
  const quote = cell.quoted || /[",\r\n]/.test(value)
    || (value === '' && cell.column === 0 && cell.to === raw.length)
    || (cell.from === 0 && value.startsWith('\uFEFF'))
  return quote ? '"' + value.replaceAll('"', '""') + '"' : value
}

// Copy only the cells the author has selected, into the incoming file text.
// The normal whole-table operation still owns escaping for its HTML data block.
export function keepCsvFields(file: string, kept: ReadonlyMap<string, string>) {
  if (!kept.size) return file
  const parts: string[] = []
  let cursor = 0
  for (const cell of cells(file, false)) {
    const value = kept.get(cell.row + ',' + cell.column)
    if (value === undefined) continue
    parts.push(file.slice(cursor, cell.from), fieldText(file, cell, value))
    cursor = cell.to
  }
  return parts.join('') + file.slice(cursor)
}

export function csvCellEdit(raw: string, escaped: boolean, path: readonly (string | number)[], value: unknown):
  { from: number; to: number; text: string } {
  if (path.length !== 2 || path.some(i => typeof i !== 'number' || !Number.isInteger(i) || i < 0)) {
    throw new Error('CSV 单元格需要从零开始的行号和列号')
  }
  if (typeof value !== 'string') throw new Error('CSV 单元格的值必须是文本')
  for (const { row, column, from, to, quoted } of cells(raw, escaped)) {
    if (row !== path[0] || column !== path[1]) continue
    let text = fieldText(raw, { from, to, column, quoted }, value)
    if (escaped) text = encodeTable(text)
    else if (raw.includes('<!--') || /<!--|<\/script/i.test(text)) {
      // A comment can put the tokenizer in a double-escaped script state.
      // Check the actual closing tag, including the surrounding untouched cells.
      checkScriptBoundary(raw.slice(0, from) + text + raw.slice(to))
    }
    return { from, to, text }
  }
  throw new Error('找不到指定的 CSV 单元格')
}
