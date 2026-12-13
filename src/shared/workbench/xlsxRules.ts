import { z } from 'zod'

const range = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*(?::[A-Z]{1,3}[1-9][0-9]*)?$/i)
const color = z.string().regex(/^(?:[A-Fa-f0-9]{6}|[A-Fa-f0-9]{8})$/)
const xmlText = (value: string) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value)
export const xlsxDataValidationRuleSchema = z.union([
  z.object({ kind: z.literal('list'), values: z.array(z.string().min(1).refine(value => xmlText(value) && value.trim().length > 0 && !/[,\r\n]/.test(value), '列表选项不能包含逗号、换行或非法字符')).min(1).max(255), allowBlank: z.boolean().optional() })
    .refine(value => value.values.join(',').length <= 255, '直接列表内容总长最多为 255 个字符'),
  z.object({ kind: z.literal('number'), minimum: z.number().finite(), maximum: z.number().finite().optional(), whole: z.boolean().optional(), allowBlank: z.boolean().optional() })
    .refine(value => value.maximum === undefined || value.maximum >= value.minimum, '最大值不能小于最小值'),
])
export const xlsxConditionalFormatRuleSchema = z.object({
  operator: z.enum(['greaterThan', 'lessThan', 'equal', 'between']), value: z.number().finite(), maximum: z.number().finite().optional(),
  fillColor: color.optional(), fontColor: color.optional(),
}).refine(value => !!value.fillColor || !!value.fontColor, '请设置底纹或文字颜色')
  .refine(value => value.operator !== 'between' || value.maximum !== undefined && value.maximum >= value.value, '区间规则需要不小于起始值的结束值')

export const xlsxRuleEditSchema = z.union([
  z.object({ type: z.literal('dataValidation'), sheet: z.string(), range, rule: xlsxDataValidationRuleSchema.nullable() }),
  z.object({ type: z.literal('conditionalFormat'), sheet: z.string(), range, rule: xlsxConditionalFormatRuleSchema.nullable() }),
])
export type XlsxDataValidationRule = z.infer<typeof xlsxDataValidationRuleSchema>
export type XlsxConditionalFormatRule = z.infer<typeof xlsxConditionalFormatRuleSchema>
export type XlsxRuleEdit = z.infer<typeof xlsxRuleEditSchema>
export interface XlsxValidationInspection { id: string; ranges: string[]; supported: boolean; enforce: boolean; rule?: XlsxDataValidationRule; message: string }
export interface XlsxDataBar { minimum?: number; maximum?: number; color: string; negativeColor: string; axisColor: string }
export interface XlsxConditionalInspection { id: string; ranges: string[]; supported: boolean; priority: number; rule?: XlsxConditionalFormatRule; dataBar?: XlsxDataBar; message: string }
export interface XlsxCellValidationFeedback { state: 'valid' | 'invalid' | 'unsupported'; message: string; options?: string[] }
export type XlsxRuleScalar = string | number | boolean | null

export function xlsxRuleRange(value: string) {
  const parse = (text: string) => {
    const match = /^([A-Z]{1,3})([1-9]\d*)$/i.exec(text.replaceAll('$', ''))
    if (!match) throw new Error(`无效的单元格范围：${value}`)
    const column = [...match[1].toUpperCase()].reduce((number, char) => number * 26 + char.charCodeAt(0) - 64, 0), row = Number(match[2])
    if (column > 16384 || row > 1048576) throw new Error(`单元格范围超出工作表：${value}`)
    return { row, column }
  }
  const parts = value.split(':'); if (parts.length > 2) throw new Error(`无效的单元格范围：${value}`)
  const first = parse(parts[0]), last = parse(parts[1] ?? parts[0])
  return { first: { row: Math.min(first.row, last.row), column: Math.min(first.column, last.column) }, last: { row: Math.max(first.row, last.row), column: Math.max(first.column, last.column) } }
}
export function xlsxRuleContains(ranges: readonly string[], cell: string): boolean {
  const point = xlsxRuleRange(cell).first
  return ranges.some(value => { try { const range = xlsxRuleRange(value); return point.row >= range.first.row && point.row <= range.last.row && point.column >= range.first.column && point.column <= range.last.column } catch { return false } })
}
export function xlsxValidationDescription(rule: XlsxDataValidationRule): string {
  if (rule.kind === 'list') return `请选择列表中的值：${rule.values.join('、')}`
  const bounds = rule.maximum === undefined ? `不小于 ${rule.minimum} 的` : `${rule.minimum} 至 ${rule.maximum} 之间的`
  return `请输入 ${bounds}${rule.whole ? '整数' : '数值'}`
}
export function xlsxValidationFeedback(value: XlsxRuleScalar, inspection: XlsxValidationInspection, pendingFormula = false): XlsxCellValidationFeedback {
  const rule = inspection.rule
  if (!inspection.supported || !rule || pendingFormula) return { state: 'unsupported', message: pendingFormula ? '该公式尚未得到可靠计算结果，暂时无法验证。' : inspection.message }
  const blank = value === null || value === '', valid = blank ? rule.allowBlank !== false
    : rule.kind === 'list' ? rule.values.some(option => option.toLocaleLowerCase() === String(value).toLocaleLowerCase())
      : typeof value === 'number' && Number.isFinite(value) && value >= rule.minimum && (rule.maximum === undefined || value <= rule.maximum) && (!rule.whole || Number.isInteger(value))
  return { state: valid ? 'valid' : 'invalid', message: xlsxValidationDescription(rule) + (rule.allowBlank !== false ? '；允许留空。' : '；不能留空。'), ...(rule.kind === 'list' ? { options: rule.values } : {}) }
}
export function xlsxConditionalStyle(value: XlsxRuleScalar, rules: readonly XlsxConditionalInspection[], cell: string): { color?: string; background?: string } | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  if (rules.some(entry => !entry.supported && (!entry.ranges.length || entry.ranges.some(value => { try { xlsxRuleRange(value); return false } catch { return true } }) || xlsxRuleContains(entry.ranges, cell)))) return undefined
  const result: { color?: string; background?: string } = {}
  for (const entry of [...rules].sort((a, b) => a.priority - b.priority)) {
    const rule = entry.rule
    if (!entry.supported || !rule || !xlsxRuleContains(entry.ranges, cell)) continue
    const matches = rule.operator === 'greaterThan' ? value > rule.value : rule.operator === 'lessThan' ? value < rule.value : rule.operator === 'equal' ? value === rule.value : value >= rule.value && value <= rule.maximum!
    if (matches) { if (!result.color && rule.fontColor) result.color = '#' + rule.fontColor.slice(-6); if (!result.background && rule.fillColor) result.background = '#' + rule.fillColor.slice(-6) }
  }
  return Object.keys(result).length ? result : undefined
}
