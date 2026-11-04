import { z } from 'zod'
import { xlsxRuleRange } from './xlsxRules'

const cell = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*$/i)
export const xlsxRangeTransferEditSchema = z.object({
  type: z.literal('rangeTransfer'), mode: z.enum(['copy', 'cut']), sheet: z.string().min(1),
  range: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*(?::[A-Z]{1,3}[1-9][0-9]*)?$/i),
  targetSheet: z.string().min(1), targetCell: cell, sourceVersion: z.string().min(1),
}).strict()
export type XlsxRangeTransferEdit = z.infer<typeof xlsxRangeTransferEditSchema>

export function xlsxRangeTransferBounds(edit: Pick<XlsxRangeTransferEdit, 'range' | 'targetCell'>) {
  const source = xlsxRuleRange(edit.range), first = xlsxRuleRange(edit.targetCell).first
  const target = { first, last: { row: first.row + source.last.row - source.first.row, column: first.column + source.last.column - source.first.column } }
  if (target.last.row > 1048576 || target.last.column > 16384) throw new Error('粘贴范围超出工作表边界。')
  return { source, target }
}
