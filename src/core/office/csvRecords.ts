import { CsvParserStream, ParserOptions } from '@fast-csv/parse'

export function sheetRecords<T>({ columns, rows }: { columns: string[]; rows: T[][] }) {
  return rows.map(row => Object.fromEntries(columns.map((name, index) => [name, row[index]])))
}

export async function csvRecords(source: Uint8Array | string) {
  let text: string
  try {
    text = typeof source === 'string' ? source.replace(/^\uFEFF/, '') : new TextDecoder('utf-8', { fatal: true }).decode(source)
  }
  catch { throw new Error('CSV 无法按 UTF-8 解码，请另存为 UTF-8 CSV。') }
  if (text.includes('\0')) throw new Error('CSV 含空字符，请检查编码并另存为 UTF-8 CSV。')

  // Keep fields as strings, including leading zeroes and literal formula text.
  const rows: string[][] = []
  // The default next-token pattern skips leading whitespace, turning a
  // first field made only of spaces into an empty one.
  const parser = new CsvParserStream({ ...new ParserOptions(), NEXT_TOKEN_REGEXP: /(\r\n|[\s\S])/ })
  parser.end(text)
  try { for await (const row of parser) rows.push(row) }
  catch { throw new Error('CSV 解析失败，请检查字段引号和逗号分隔符。') }
  const headers = rows.shift()
  if (!headers?.length || headers.some(name => !name.trim())) throw new Error('CSV 首行有空列名，请补全表头。')
  if (new Set(headers).size !== headers.length) throw new Error('CSV 表头有重复列名，请改为不同的名称。')
  if (!rows.length) throw new Error('CSV 表头后缺少数据记录。')
  rows.forEach((row, index) => {
    if (row.length !== headers.length)
      throw new Error(`CSV 第 ${index + 1} 条数据有 ${row.length} 列，表头有 ${headers.length} 列，请核对分隔符。`)
  })
  return { name: '数据', columns: headers, rows }
}
