import { z } from 'zod'
import { fileArtifactBindingSchema } from './mediaFiles'
import { position, rangeContains } from './xlsxCoordinates'
import { parseXlsxSelectionRange } from './xlsxSelection'
import type { Worksheet } from './xlsxProductivity'
import { xlsxRuleContains } from './xlsxRules'

const selection = z.object({ sheet: z.string().min(1), input: z.string().min(1), range: z.string().min(1) })
export const xlsxTrialSeriesRequest = selection.extend({ binding: fileArtifactBindingSchema }).strict()
export type XlsxTrialSelection = z.infer<typeof selection>
export type XlsxTrialRequest = z.infer<typeof xlsxTrialSeriesRequest>
type IntegerInput = { input: string; original: number; minimum: number; maximum: number }
/** Optional facts about a worksheet IF test. All series start at the same minimum. */
export interface XlsxTrialDecision {
  cell: string
  reading: string
  threshold: { cell: string; value: number; label: string }
  strict?: boolean
  achieved: boolean[]
  numerator?: number[]
  denominator?: number
  unit?: string
  unitCell?: string
  inputLabel?: string
}
export type XlsxTrialSeries = IntegerInput & {
  cells: Array<{ cell: string; values: string[] }>
  decision?: XlsxTrialDecision
}

/** Current visible outputs are also the boundary for showing trial history. */
export function xlsxTrialOutputs(sheet: Worksheet, input: string, range: string) {
  const area = parseXlsxSelectionRange(range)
  const hidden = new Set(sheet.hiddenRows)
  return sheet.cells.filter(({ cell, formula }) => {
    if (cell !== input && formula === undefined) return false
    const point = position(cell)
    return point && rangeContains(area, point) && !hidden.has(point.row)
      && !sheet.hiddenColumns?.some(col => point.column >= col.min && point.column <= col.max)
  })
}

/** Only offer a finite, visible input already defined by the workbook. */
export function xlsxTrialInputs(sheet: Worksheet): IntegerInput[] {
  const rules = sheet.dataValidations?.filter(entry => entry.supported && entry.rule?.kind === 'number'
    && entry.rule.whole && entry.rule.maximum !== undefined)
  if (!rules?.length || sheet.state) return []
  const hidden = new Set(sheet.hiddenRows)
  const choices: IntegerInput[] = []
  for (const { cell, value, formula } of sheet.cells) {
    if (formula !== undefined || typeof value !== 'number' || !Number.isSafeInteger(value)) continue
    const point = position(cell)
    if (!point || hidden.has(point.row) || sheet.hiddenColumns?.some(area => area.min <= point.column && point.column <= area.max)) continue
    const applied = rules.filter(entry => xlsxRuleContains(entry.ranges, cell))
    const rule = applied.length === 1 && applied[0].rule
    if (!rule || rule.kind !== 'number' || rule.maximum === undefined) continue
    const minimum = Math.ceil(rule.minimum), maximum = Math.floor(rule.maximum)
    // The export includes one actual recalculation per integer, including both endpoints.
    if (value >= minimum && value <= maximum && maximum > minimum && maximum - minimum <= 100
      && Number.isSafeInteger(minimum) && Number.isSafeInteger(maximum))
      choices.push({ input: cell, original: value, minimum, maximum })
  }
  return choices
}
