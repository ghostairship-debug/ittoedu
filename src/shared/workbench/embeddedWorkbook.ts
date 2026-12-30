import { z } from 'zod'
import type { OfficeDocumentSnapshot } from './officeDocument'
import { officeEditContentSchema, type OfficeContentInspection, type OfficeEditContent } from './officeFiles'
import { cellName, position } from './xlsxCoordinates'
import { shiftA1Range, xlsxAxisChange } from './xlsxReferenceSyntax'
import { xlsxTrialSeriesRequest, type XlsxTrialSelection, type XlsxTrialSeries } from './xlsxTrialSeries'

/** Source bytes belong to GLX. An omitted source creates an empty workbook. A
 * trial selection always addresses the resulting workbook, after any edits. */
export const embeddedWorkbookRequestSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().optional(),
  bytes: z.custom<Uint8Array>(value => value instanceof Uint8Array).optional(),
  expectedVersion: z.string().min(1).optional(),
  /** Return the standalone workbook with current formula caches. GLX keeps its input bytes. */
  delivery: z.literal(true).optional(),
  content: officeEditContentSchema.optional(),
  selection: xlsxTrialSeriesRequest.omit({ binding: true }).optional(),
})
export type EmbeddedWorkbookRequest = z.infer<typeof embeddedWorkbookRequestSchema>
export const scheduleKeySchema = z.strictObject({
  sheet: z.string().min(1), keyColumn: z.string().min(1), keyValue: z.string().min(1),
})
export type ScheduleKey = z.infer<typeof scheduleKeySchema>

export interface EmbeddedWorkbookResult {
  workbookMoves?: import('./workbookStructure').WorkbookStructureEdit[]
  /** Original caches that disagree with a successful calculation. Never expose their contents. */
  cacheMismatches?: { sheet: string; cell: string }[]
  /** Edges between formula cells in the original calculation, only needed for stale caches. */
  formulaInputs?: Map<string, string[]>
  /** Uppercase Sheet!Name or !Name (workbook scope), including dynamic expressions. */
  definedNames?: Map<string, string>
  snapshot: OfficeDocumentSnapshot & { inspection: Extract<OfficeContentInspection, { format: 'xlsx' }> }
  series?: XlsxTrialSeries
  trialError?: string
}

export function embeddedWorkbookCell(snapshot: OfficeDocumentSnapshot, sheet: string, cell: string) {
  if (snapshot.inspection.format !== 'xlsx') return
  const address = cell.trim().replaceAll('$', '').toUpperCase()
  return snapshot.inspection.sheets.find(tab => tab.name === sheet)?.cells.find(entry => entry.cell === address)
}

export type WorkbookReferenceChange = OfficeEditContent | { format: 'xlsx'; edits: import('./workbookStructure').WorkbookStructureEdit[] }

type Source = { sheet: string; range: string }

/** Follow explicit structural operations in order, using the same interval
 * shifts as Excel formulas. Deletion breaks a reference even if a later edit
 * reuses the same name or address. */
export function shiftEmbeddedWorkbookRef(source: Source, content: WorkbookReferenceChange, kind?: 'field'): (Source & { overwritten?: true }) | undefined {
  if (content.format !== 'xlsx') return source
  let { sheet, range } = source, overwritten = false
  for (const edit of content.edits) {
    if (!('type' in edit) || !('sheet' in edit)) continue
    if (edit.type === 'rangeMove' && kind === 'field') {
      // The old destination keeps its address. Remember that a second
      // field moved onto it so undo can distinguish the two readings.
      const at = position(range)
      if (!at) continue
      const inside = (first: typeof edit.from) => at.row >= first.row && at.row < first.row + edit.rows
        && at.column >= first.column && at.column < first.column + edit.columns
      if (sheet === edit.targetSheet && inside(edit.to)) overwritten = true
      if (sheet === edit.sheet && inside(edit.from)) {
        sheet = edit.targetSheet
        range = cellName({ row: edit.to.row + at.row - edit.from.row, column: edit.to.column + at.column - edit.from.column })
      }
      continue
    }
    if (edit.sheet !== sheet) continue
    if (edit.type === 'sheetRename') sheet = edit.name
    if (edit.type === 'sheetDelete') return
    if (!range) continue
    if (edit.type === 'rowPermutation' || edit.type === 'columnPermutation') {
      // Rectangular views keep displaying the sorted table. Only individual
      // readings, including the input and output aliases, follow records.
      const cell = /^([A-Z]+)([0-9]+)$/.exec(range)
      if (!cell) continue
      if (edit.type === 'columnPermutation') {
        const column = edit.columns.find(([from]) => from === cell[1])
        if (column) range = column[1] + cell[2]
      } else {
        if ('columns' in edit) {
          const column = position(range)?.column
          if (!column || column < edit.columns[0] || column > edit.columns[1]) continue
        } else if (edit.fixed.includes(cell[1])) continue
        const row = edit.rows.find(([from]) => from === Number(cell[2]))
        if (row) range = cell[1] + row[1]
      }
    }
    if (edit.type === 'insertRows' || edit.type === 'deleteRows' || edit.type === 'insertColumns' || edit.type === 'deleteColumns') {
      range = shiftA1Range(range, xlsxAxisChange(edit))
      if (range === '#REF!') return
    }
  }
  return overwritten ? { sheet, range, overwritten } : { sheet, range }
}

export function shiftEmbeddedWorkbookSelection(selection: XlsxTrialSelection, content: WorkbookReferenceChange): XlsxTrialSelection | undefined {
  const output = shiftEmbeddedWorkbookRef(selection, content)
  const input = shiftEmbeddedWorkbookRef({ sheet: selection.sheet, range: selection.input }, content)
  if (output && input) return { ...output, input: input.range }
}
