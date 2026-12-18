import { cellName, position, rangeContains, type CellRange } from './xlsxCoordinates'
import type { Worksheet } from './xlsxProductivity'
import { parseXlsxSelectionRange } from './xlsxSelection'
import type { XlsxTrialDecision, XlsxTrialSeries } from './xlsxTrialSeries'

type TrialInput = Pick<XlsxTrialSeries, 'input' | 'original' | 'minimum' | 'maximum'>

// Only a direct comparison of a selected live reading with a fixed worksheet
// number establishes a reference line. Never extrapolate from rounded results.
const decisionFormula = /^=?\s*IF\s*\(\s*(\$?[A-Z]{1,3}\$?\d+)\s*([<>]=?)\s*(\$?[A-Z]{1,3}\$?\d+)\s*,\s*"((?:[^"]|"")*)"\s*,\s*"((?:[^"]|"")*)"\s*\)\s*$/i
const clean = (ref: string) => ref.replaceAll('$', '').toUpperCase()
const sumRatio = /^=?\s*SUM\s*\(\s*([A-Z]+\d+:[A-Z]+\d+)\s*\)\s*\/\s*SUM\s*\(\s*([A-Z]+\d+:[A-Z]+\d+)\s*\)\s*$/i

/** A label preview and the actual calculation use the same visible formula
 * relationships. Unknown expressions still get the regular workbook trial. */
export function xlsxTrialDecision(sheet: Worksheet, area: CellRange, trial: TrialInput) {
  const hidden = new Set(sheet.hiddenRows)
  const visible = (ref: string) => {
    const point = position(ref)
    return point && !hidden.has(point.row)
      && !sheet.hiddenColumns?.some(col => point.column >= col.min && point.column <= col.max)
  }
  const matches = sheet.cells.flatMap(({ cell, formula }) => {
    if (!formula) return []
    const result = decisionFormula.exec(formula)
    if (!result || !visible(cell) || !rangeContains(area, position(cell)!)) return []
    const [, left, op, right, pass, fail] = result
    const [reading, limit] = op.startsWith('>') ? [clean(left), clean(right)] : [clean(right), clean(left)]
    if (!visible(reading) || !visible(limit) || !rangeContains(area, position(reading)!)
      || limit === trial.input || !pass || !fail || pass === fail) return []
    return [{ cell, reading, limit, strict: op.length === 1, pass: pass.replaceAll('""', '"'), fail: fail.replaceAll('""', '"') }]
  })
  if (matches.length !== 1 || sheet.state) return
  const { cell, reading, limit, strict, pass, fail } = matches[0]
  const cells = new Map(sheet.cells.map(item => [item.cell, item]))
  const source = cells.get(reading), threshold = cells.get(limit)
  if (!source?.formula || !source.numberFormat?.includes('%') || threshold?.formula !== undefined
    || typeof threshold?.value !== 'number' || threshold.value < 0 || threshold.value > 1) return
  function text(row: number, column: number) {
    const ref = cellName({ row, column })
    const item = cells.get(ref)
    return visible(ref) && item?.formula === undefined && typeof item?.value === 'string' ? item.value.trim() : ''
  }
  const point = position(limit)!
  const facts: Omit<XlsxTrialDecision, 'achieved'> = {
    ...(strict && { strict }), cell, reading, threshold: { cell: limit, value: threshold.value, label: text(point.row, point.column - 1) || '参考线' },
  }
  const resolved = { facts, pass, fail }
  // Preserve the exact numerator/denominator only for aligned sums of visible,
  // constant integers. Formulas, blanks and hidden data don't become new facts.
  const ratio = sumRatio.exec(clean(source.formula))
  if (!ratio) return resolved
  let top: CellRange, bottom: CellRange
  try { top = parseXlsxSelectionRange(ratio[1]); bottom = parseXlsxSelectionRange(ratio[2]) }
  catch { return resolved }
  if (top.first.row !== bottom.first.row || top.last.row !== bottom.last.row
    || top.first.column !== top.last.column || bottom.first.column !== bottom.last.column
    || top.first.column === bottom.first.column || !rangeContains(top, position(trial.input)!)) return resolved
  function sum(column: number) {
    let total = 0
    for (let row = top.first.row; row <= top.last.row; row++) {
      const ref = cellName({ row, column })
      const item = cells.get(ref)
      if (!visible(ref) || item?.formula !== undefined || typeof item?.value !== 'number'
        || !Number.isSafeInteger(item.value) || item.value < 0) return
      total += item.value
    }
    return Number.isSafeInteger(total) ? total : undefined
  }
  const numerator = sum(top.first.column), denominator = sum(bottom.first.column)
  if (numerator === undefined || !denominator || !Number.isSafeInteger(numerator - trial.original + trial.maximum)) return resolved
  facts.numerator = Array.from({ length: trial.maximum - trial.minimum + 1 },
    (_, i) => numerator - trial.original + trial.minimum + i)
  facts.denominator = denominator
  const heading = text(top.first.row - 1, top.first.column)
  const denominatorHeading = text(top.first.row - 1, bottom.first.column)
  // The validated sum above identifies the actual input column. Only an
  // explicit unit declaration should override the original count convention.
  const unit = /[（(]\s*单位\s*[:：]\s*([^（）()\n]+)[）)]$/.exec(heading)?.[1].trim()
  if (heading) facts.unitCell = cellName({ row: top.first.row - 1, column: top.first.column })
  if (unit) facts.unit = unit
  else if (denominatorHeading === '人数' || /人数$|[（(]人[）)]$/.test(heading)) facts.unit = '人'
  const inputRow = position(trial.input)!.row
  const category = text(inputRow, Math.min(top.first.column, bottom.first.column) - 1)
  const group = category && sheet.cells.some(item => item.value === category && !item.formula
    && visible(item.cell) && rangeContains(area, position(item.cell)!)) ? category : ''
  if (group && heading) facts.inputLabel = group + heading + (facts.unit === '人' && !heading.includes('人') ? '人数' : '')
  return resolved
}
