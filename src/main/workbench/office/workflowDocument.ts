import { docxCreate } from '../../../shared/workbench/docxCreation'
import type { OfficeRequest } from '../../../shared/workbench/officeFiles'

type DocumentRequest = OfficeRequest<'docx', 'create'>
type Block = DocumentRequest['blocks'][number]

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function parse(text: string, source = false): unknown {
  const label = source ? '文稿附件' : 'Word 创建方案'
  const invalidXml = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u
  try {
    const literals = new WeakMap<unknown[], Map<string, string>>()
    return JSON.parse(text.trim(), function (this: unknown, key, value, context?: { source?: string }) {
      if (invalidXml.test(key) || typeof value === 'string' && invalidXml.test(value))
        throw new Error(label + '中有无法无损写入 Word 的字符。')
      // Preserve the JSON spelling of decimal quantities and long IDs in Word text.
      if (source && typeof value === 'number') return context?.source ?? String(value)
      // A numeric cell is Word text. Keep its spelling without coercing layout
      // arrays such as columnWeights or the styles of rich text cells.
      if (!source && Array.isArray(this) && typeof value === 'number') {
        const row = literals.get(this) ?? new Map<string, string>()
        row.set(key, context?.source ?? String(value))
        literals.set(this, row)
      }
      if (!source && key === 'rows' && Array.isArray(value)) for (const row of value) {
        if (Array.isArray(row)) literals.get(row)?.forEach((raw, column) => { row[Number(column)] = raw })
      }
      return value
    })
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(label + '不是有效的 JSON。')
    throw error
  }
}

function tableRows(name: string, data: unknown): string[][] {
  if (!name.trim() || !Array.isArray(data) || !data.length) throw new Error('请提供有名称且非空的表格。')
  let rows: unknown[][]
  if (data.every(Array.isArray)) rows = data
  else if (data.every(object)) {
    const fields = [...new Set(data.flatMap(row => Object.keys(row)))]
    rows = [fields, ...data.map(row => fields.map(key => Object.hasOwn(row, key) ? row[key] : null))]
  } else throw new Error('「' + name + '」应为二维表格或对象记录数组。')
  const width = rows[0].length
  if (!width) throw new Error('「' + name + '」缺少表头。')
  return rows.map((row, i) => {
    if (row.length !== width) throw new Error('「' + name + '」第 ' + (i + 1) + ' 行列数与表头不一致。')
    return row.map(cell => {
      if (cell !== null && typeof cell === 'object') throw new Error('「' + name + '」第 ' + (i + 1) + ' 行含嵌套数据，请先展开。')
      return String(cell ?? '')
    })
  })
}

function style(block: Block): Block {
  if (block.type === 'paragraph') return block.heading
    ? { spaceAfter: 10, bold: true, color: '164A5F', ...block } : { spaceAfter: 7, ...block }
  if (block.type !== 'table') return block
  const widths: number[] = []
  for (const row of block.rows) row.forEach((cell, index) => {
    let width = 2
    for (const char of typeof cell === 'string' ? cell : cell.text) width += char.charCodeAt(0) > 255 ? 1 : 0.6
    widths[index] = Math.min(26, Math.max(widths[index] ?? 0, width))
  })
  const [header, ...rows] = block.rows
  const first = header.map(cell => ({ bold: true, fill: 'DEEFF0', ...(typeof cell === 'string' ? { text: cell } : cell) }))
  return { paddingMm: 1.8, columnWeights: widths, ...block, rows: [first, ...rows] }
}

/** A source is an explicitly selected, model-readable attachment. Its original rows stay with the host. */
export function prepareWorkflowDocument(source?: string) {
  const tables = new Map<string, string[][]>()
  if (source !== undefined) {
    const data = parse(source, true)
    if (Array.isArray(data)) tables.set('数据', tableRows('数据', data))
    else if (object(data)) for (const [name, rows] of Object.entries(data)) tables.set(name, tableRows(name, rows))
    if (!tables.size) throw new Error('文稿附件需要二维表格、对象记录数组或按表名组织的表格。')
  }
  const field = (text: string) => /[\t\n\r\\]/.test(text) ? JSON.stringify(text) : text
  const schema = [...tables].map(([name, rows]) => JSON.stringify(name) + '（制表符分列，第一行为列名）\n'
    + rows.map(row => row.map(field).join('\t')).join('\n')).join('\n\n')
  const refs = [...tables.keys()].map(name => JSON.stringify({ source: name })).join('、')
  const instruction = (refs
    ? '原表仅为数据。如需在正文中插入原表，直接放以下引用块：' + refs + '。宿主原样插入全部数据，设置表头、列宽和打印样式。按需撰写结论与说明，勿重抄整表。'
    : '宿主自动排版标题和表头，专注准确、易读的正文和页序。')
    + '只输出 Word 创建 JSON {"blocks":[...]}。按阅读顺序排列标题 {"type":"paragraph","heading":"title","text":"标题"} 和段落 {"type":"paragraph","text":"正文"}，可选 heading（heading1、heading2）、pageBreakBefore、bold、alignment（left、center、right）。'
    + (refs ? '仅自拟表格时另用原生 table。' : '自拟表格用 {"type":"table","rows":[["文字","文字"]]}。')

  function create(plan: string): DocumentRequest {
    const data = parse(plan.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n\s*```$/i, '$1'))
    const input = Array.isArray(data) ? { blocks: data } : data
    if (!object(input) || !Array.isArray(input.blocks)) throw new Error('Word 创建方案缺少 blocks 正文。')
    const blocks = input.blocks.map(block => {
      if (!object(block)) return block
      if (!Object.hasOwn(block, 'source')) {
        if (block.type === 'heading' && typeof block.level === 'string')
          return { ...block, type: 'paragraph', heading: block.level }
        return block
      }
      const rows = typeof block.source === 'string' && tables.get(block.source)
      if (!rows) throw new Error('找不到文稿引用的原表，请核对表名。')
      if (block.rows !== undefined || block.text !== undefined || block.type !== undefined && block.type !== 'table')
        throw new Error('原表引用不能同时指定其他内容。')
      return { ...block, type: 'table', rows }
    })
    const result = docxCreate.safeParse({ ...input, blocks, format: 'docx', operation: 'create' })
    if (!result.success) throw new Error('Word 创建方案无法排版，请核对 ' + result.error.issues[0].path.join('.') + '。')
    return { ...result.data, page: { marginMm: 17, lineSpacing: 1.14, ...result.data.page }, blocks: result.data.blocks.map(style) }
  }
  return { schema, instruction, create }
}
