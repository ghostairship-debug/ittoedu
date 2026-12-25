import { z } from 'zod'
import { columnName } from './xlsxCoordinates'
import { xlsxTimePattern } from './xlsxTime'

export const scalar = z.union([z.string(), z.number().finite(), z.boolean(), z.null()])
export const cellValue = z.union([
  scalar, z.object({ formula: z.string().min(1) }),
  z.object({ time: z.string().regex(xlsxTimePattern, '时刻请用 0:00 到 23:59，如 9:05 或 12:20。') }),
]).describe('公式用对象 {formula:"A1*B1"}。当天时刻用 {time:"12:20"}，自动换算 Excel 时间并默认显示 h:mm。字符串始终按文本写入，包括以 = 开头的字符串。')
const range = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*(?::[A-Z]{1,3}[1-9][0-9]*)?$/i)
const dataBar = z.object({
  range, minimum: z.number().finite().optional(), maximum: z.number().finite().optional(),
}).refine(bar => bar.minimum === undefined || bar.maximum === undefined || bar.minimum < bar.maximum, '数据条的上限应大于下限。')

export function validateSheetName(allSheets: readonly { name: string }[], name: string, previous?: string) {
  if (!name.trim() || name.length > 31 || /[\\/?*\[\]:\x00-\x1f]/.test(name) || name.startsWith("'") || name.endsWith("'")) throw new Error('工作表名须为 1—31 个字符，不能包含 \\ / ? * [ ] : 或首尾单引号。')
  if (allSheets.some(sheet => sheet.name !== previous && sheet.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error(`工作表名称已存在：${name}`)
}

export function xlsxBarBound(range: string, bound: 'MIN' | 'MAX') {
  const absolute = range.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')
  return `${bound}(0,${absolute})`
}

const numberFormat = z.string().min(1).max(255)
const region = z.object({
  range,
  role: z.enum(['title', 'section', 'header', 'data', 'input', 'output', 'total', 'note'])
    .describe('input 为蓝框浅蓝底蓝字，output 为浅青绿底。title、section 仅左端有文字时横向合并。note 逐行将末段文字或公式扩展到区域右侧空列，可在行首另放标签。').optional(),
  numberFormat: numberFormat.optional(),
}).refine(area => area.role || area.numberFormat, '请给出用途 role 或数字格式 numberFormat。')

// Keep cell values canonical. Explicit formats override broader regions
// without assigning a design role to a cell or changing the workbook data.
const numberFormats = z.record(range, numberFormat)
const sheet = z.preprocess((raw, ctx) => {
  if (!raw || typeof raw !== 'object' || !('rows' in raw) || !Array.isArray(raw.rows)) return raw
  const formats: { range: string; numberFormat: string }[] = []
  if ('numberFormats' in raw) {
    const map = numberFormats.safeParse(raw.numberFormats)
    if (!map.success) {
      ctx.addIssue({ code: 'custom', path: ['numberFormats'], message: '请按区域给出数字格式，如 {"H2:H25":"0.00"}' })
      return z.NEVER
    }
    for (const [range, numberFormat] of Object.entries(map.data)) formats.push({ range, numberFormat })
  }
  let columns = 0
  const rows = raw.rows.map((row, r) => {
    if (!Array.isArray(row)) return row
    columns = Math.max(columns, row.length)
    return row.map((cell, c) => {
      if (!cell || typeof cell !== 'object' || !('numberFormat' in cell)) return cell
      if (!numberFormat.safeParse(cell.numberFormat).success) {
        ctx.addIssue({ code: 'custom', path: ['rows', r, c, 'numberFormat'], message: '请给出数字格式字符串，如 "0.00"' })
        return z.NEVER
      }
      formats.push({ range: columnName(c + 1) + (r + 1), numberFormat: cell.numberFormat })
      return 'value' in cell && !('formula' in cell || 'time' in cell) ? cell.value : cell
    })
  })
  const regions = 'regions' in raw ? raw.regions : undefined
  const full = 'autoFilter' in raw && typeof raw.autoFilter === 'string' && !('fillDown' in raw)
    && columns && raw.autoFilter.toUpperCase() === 'A1:' + columnName(columns) + rows.length
  return { ...raw, rows, ...(full && { autoFilter: true }),
    ...(formats.length && (regions === undefined || Array.isArray(regions)) && { regions: [...regions ?? [], ...formats] }) }
}, z.object({
  name: z.string().min(1), rows: z.array(z.array(cellValue)),
  fillDown: z.array(z.string()).optional().describe('如 ["D6:F10"]，只写 D6:F6 的公式。逐列向下平移相对引用，保留 $ 锁定和已有值，目标格可省略或用 null。'),
  dataBars: z.array(dataBar).optional().describe('同单位的数值用原生数据条比较，如 [{"range":"D6:E10"}]。每个区域共用含零的动态刻度，保留数值与公式。固定刻度可指定 minimum、maximum，比例用 0 和 1。'),
  columnWidths: z.array(z.number().positive()).optional().describe('省略时按内容和公式结果定宽。'),
  header: z.boolean().optional(),
  freezeRows: z.number().int().nonnegative().optional(),
  autoFilter: z.union([z.boolean(), range]).optional().describe('true 为整张表启用首行筛选，也可指定含表头的区域。'),
  regions: z.array(region).optional().describe('按 A1 区域标注用途，如 [{"range":"B3","role":"input"},{"range":"C3:D3","role":"output"}]。'),
}))

export const xlsxCreate = z.object({
  format: z.literal('xlsx'), operation: z.literal('create'),
  sheets: z.array(sheet).min(1),
})
export type XlsxCreationSheet = z.infer<typeof xlsxCreate>['sheets'][number]
