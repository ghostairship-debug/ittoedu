import { z } from 'zod'
import { position, XLSX_COLUMN_LIMIT, XLSX_ROW_LIMIT } from './xlsxCoordinates'

export const embeddedWorkbookOriginSchema = z.strictObject({
  projectId: z.string().min(1), assetId: z.string().min(1), name: z.string().min(1),
})
export type EmbeddedWorkbookOrigin = z.infer<typeof embeddedWorkbookOriginSchema>

// The XLSX editor and the saved position history use the same operations.
export const workbookStructureOperations = [
  z.object({ type: z.literal('sheetAdd'), name: z.string().min(1).max(31) }),
  z.object({ type: z.literal('sheetRename'), sheet: z.string(), name: z.string().min(1).max(31) }),
  z.object({ type: z.literal('sheetDelete'), sheet: z.string() }),
  z.object({ type: z.enum(['insertRows', 'deleteRows']), sheet: z.string(), index: z.number().int().min(1).max(1048576), count: z.number().int().min(1).max(20000) }),
  z.object({ type: z.enum(['insertColumns', 'deleteColumns']), sheet: z.string(), index: z.number().int().min(1).max(16384), count: z.number().int().min(1).max(16384) }),
] as const
// A confirmed move of external records is history, never an XLSX editing command.
function permutation<T>(pairs: [T, T][]) {
  const from = new Set(pairs.map(([a]) => a)), to = new Set(pairs.map(([, b]) => b))
  return from.size === pairs.length && to.size === pairs.length && pairs.every(([a]) => to.has(a))
}
const rowMove = {
  type: z.literal('rowPermutation'), sheet: z.string(),
  rows: z.array(z.tuple([z.number().int().min(1).max(1048576), z.number().int().min(1).max(1048576)])),
}
const columnIndex = z.number().int().min(1).max(XLSX_COLUMN_LIMIT)
export const rowPermutationSchema = z.union([
  // A range sort knows its inclusive column bounds, even across empty cells.
  z.strictObject({ ...rowMove, columns: z.tuple([columnIndex, columnIndex]).refine(([first, last]) => first <= last) }),
  // Earlier journals and externally matched records list stationary columns.
  z.strictObject({ ...rowMove, fixed: z.array(z.string().regex(/^[A-Z]{1,3}$/)) }),
]).refine(({ rows }) => permutation(rows))
const column = z.string().regex(/^[A-Z]{1,3}$/).refine(name => !!position(name + '1'))
export const columnPermutationSchema = z.strictObject({
  type: z.literal('columnPermutation'), sheet: z.string(),
  columns: z.array(z.tuple([column, column])),
}).refine(({ columns }) => permutation(columns))
const rowIndex = z.number().int().min(1).max(XLSX_ROW_LIMIT)
const corner = z.strictObject({ row: rowIndex, column: columnIndex })
// A completed cut has one destination, regardless of how many cells moved.
export const rangeMoveSchema = z.strictObject({
  type: z.literal('rangeMove'), sheet: z.string(), targetSheet: z.string(),
  from: corner, to: corner, rows: rowIndex, columns: columnIndex,
}).refine(({ from, to, rows, columns }) => Math.max(from.row, to.row) + rows - 1 <= XLSX_ROW_LIMIT &&
  Math.max(from.column, to.column) + columns - 1 <= XLSX_COLUMN_LIMIT)
export const workbookStructureSchema = z.union([...workbookStructureOperations, rowPermutationSchema, columnPermutationSchema, rangeMoveSchema])
