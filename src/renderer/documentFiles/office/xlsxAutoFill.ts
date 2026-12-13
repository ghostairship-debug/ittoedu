import type { OfficeCellValue } from '../../../shared/workbench/officeFiles'
import { cellName, fillRange, position, type CellRange } from './xlsxGridModel'

export interface XlsxAutoFillCell { value: OfficeCellValue; numberFormat?: string; numberFormatId?: number }
export interface XlsxAutoFillPlan {
  edits: { cell: string; value: OfficeCellValue }[]
  mode: 'copy' | 'series'
  message: string
}
interface Decimal { coefficient: bigint; exponent: number }
interface Series { first: bigint; step: bigint; exponent: number }

function normalized(coefficient: bigint, exponent: number): Decimal {
  if (coefficient === 0n) return { coefficient: 0n, exponent: 0 }
  while (coefficient % 10n === 0n) { coefficient /= 10n; exponent++ }
  return { coefficient, exponent }
}
function decimal(value: number): Decimal {
  if (!Number.isFinite(value)) throw new Error('填充来源包含无效数字；未修改单元格。')
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value))!
  const fraction = match[3] ?? ''
  return normalized(BigInt(match[1] + match[2] + fraction), Number(match[4] ?? 0) - fraction.length)
}
function significantDigits(value: Decimal): number { return value.coefficient.toString().replace('-', '').length }
function seriesValue(coefficient: bigint, exponent: number): number {
  const exact = normalized(coefficient, exponent)
  if (significantDigits(exact) > 15) throw new Error('等差填充结果超出支持的 15 位有效数字精度；请缩小范围或改用复制填充。未修改单元格。')
  const value = Number(exact.coefficient.toString() + 'e' + exact.exponent)
  if (!Number.isFinite(value)) throw new Error('等差填充结果超出有限数字范围；未修改单元格。')
  const represented = decimal(value)
  if (represented.coefficient !== exact.coefficient || represented.exponent !== exact.exponent) throw new Error('等差填充结果无法保持精确数值；请缩小范围或改用复制填充。未修改单元格。')
  return value
}

/** Number formats are evidence about the raw seed, never values parsed from display text. */
function numericFormat(cell: XlsxAutoFillCell): boolean {
  const id = cell.numberFormatId, code = cell.numberFormat?.trim()
  // Resetting the format in the ribbon writes General as a custom numFmt.
  if (id === 0 || code === 'General' && (id === undefined || id >= 164)) return true
  if (id !== undefined && ((id >= 1 && id <= 11) || (id >= 37 && id <= 44) || id === 48)) return true
  // Date/time, text, fractional and unknown built-in formats do not infer a series.
  if (id === undefined || id < 164 || !code) return false
  const tokens = code.replace(/"(?:[^"]|"")*"/g, '').replace(/\\./g, '').replace(/[_*]./g, '')
    .replace(/\[(?:black|blue|cyan|green|magenta|red|white|yellow)\]/gi, '')
  return /[0#]/.test(tokens) && /^[0#?,.%+\-() €£¥￥$Ee;\s]*$/.test(tokens)
}

/**
 * Only the drag handle uses inference. Toolbar fill keeps fillRange's copy semantics.
 * One mixed or unsupported lane makes the entire source rectangle use ordinary copy.
 * All values are prepared before the owner receives its single existing cells transaction.
 */
export function planXlsxAutoFill(target: CellRange, direction: 'down' | 'right', read: (cell: string) => XlsxAutoFillCell, source: CellRange): XlsxAutoFillPlan {
  const captured = new Map<string, XlsxAutoFillCell>()
  const seedAt = (ref: string) => { let value = captured.get(ref); if (!value) { value = read(ref); captured.set(ref, value) } return value }
  // Reuse geometry, size limits and relative formula translation from ordinary fill.
  const edits = fillRange(target, direction, ref => seedAt(ref).value, source)
  const copy = (message: string): XlsxAutoFillPlan => ({ edits, mode: 'copy', message })
  const count = direction === 'down' ? source.last.row - source.first.row + 1 : source.last.column - source.first.column + 1
  if (count < 2) return copy('单个数值种子默认复制；公式沿相对引用填充。')
  const seeds: XlsxAutoFillCell[][] = []
  const lanes = direction === 'down' ? source.last.column - source.first.column + 1 : source.last.row - source.first.row + 1
  for (let lane = 0; lane < lanes; lane++) {
    const values: XlsxAutoFillCell[] = []
    for (let offset = 0; offset < count; offset++) values.push(seedAt(cellName({
      row: source.first.row + (direction === 'down' ? offset : lane),
      column: source.first.column + (direction === 'right' ? offset : lane),
    })))
    seeds.push(values)
  }
  const all = seeds.flat()
  if (all.some(cell => cell.value !== null && typeof cell.value === 'object')) return copy('来源包含公式，按原区域复制内容并调整相对引用，不推算数列。')
  if (all.some(cell => typeof cell.value !== 'number')) return copy('来源含文本、空白或逻辑值，按原区域复制；不推断月份等文本序列。')
  if (all.some(cell => !numericFormat(cell))) return copy('来源含日期、文本或未支持的数字格式，按原区域复制，不推算日期或数列。')
  const series: Series[] = []
  for (const lane of seeds) {
    const values = lane.map(cell => decimal(cell.value as number))
    if (values.some(value => significantDigits(value) > 15)) return copy('来源数字超出支持的 15 位有效数字精度，按原区域复制，不推算数列。')
    const exponent = Math.min(...values.map(value => value.exponent))
    const coefficients = values.map(value => value.coefficient * 10n ** BigInt(value.exponent - exponent))
    const step = coefficients[1] - coefficients[0]
    if (coefficients.some((value, index) => value !== coefficients[0] + BigInt(index) * step)) return copy('来源数字未形成等差序列，按原区域重复复制。')
    series.push({ first: coefficients[0], step, exponent })
  }
  const inferred = edits.map(edit => {
    const point = position(edit.cell)!
    const lane = direction === 'down' ? point.column - source.first.column : point.row - source.first.row
    const offset = direction === 'down' ? point.row - source.first.row : point.column - source.first.column
    const line = series[lane]
    return { cell: edit.cell, value: seriesValue(line.first + BigInt(offset) * line.step, line.exponent) }
  })
  return { edits: inferred, mode: 'series', message: '已按数值等差序列延伸；保留目标格式。' }
}
