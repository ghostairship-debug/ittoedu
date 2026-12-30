import type { OfficeEditContent } from './officeFiles'
import type { SheetEdit } from './xlsxProductivity'

export type RowPermutation = import('zod').infer<typeof import('./workbookStructureSchema').rowPermutationSchema>
export type ColumnPermutation = import('zod').infer<typeof import('./workbookStructureSchema').columnPermutationSchema>
export type RangeMove = import('zod').infer<typeof import('./workbookStructureSchema').rangeMoveSchema>
export type WorkbookStructureEdit = RowPermutation | ColumnPermutation | RangeMove | WorkbookStructureCommand
export type WorkbookStructureCommand = Extract<SheetEdit, {
  type: 'sheetAdd' | 'sheetDelete' | 'sheetRename' | 'insertRows' | 'deleteRows' | 'insertColumns' | 'deleteColumns'
}>

/** Keyed by the actual version adopted by each reader. A null entry signals
 * a known discontinuity, never an instruction to read a recycled address. */
export type WorkbookChanges = Record<string, WorkbookStructureEdit[] | null>

export function isWorkbookStructureCommand(edit: SheetEdit): edit is WorkbookStructureCommand {
  return 'type' in edit && (
    edit.type === 'sheetAdd' || edit.type === 'sheetDelete' || edit.type === 'sheetRename' && edit.name !== edit.sheet ||
    edit.type === 'insertRows' || edit.type === 'deleteRows' || edit.type === 'insertColumns' || edit.type === 'deleteColumns'
  )
}

/** The history carries only structural intent. Cell values, style changes
 * and formulas already belong to the saved workbook. */
export function structuralWorkbookEdits(content: OfficeEditContent): WorkbookStructureEdit[] | undefined {
  if (content.format === 'xlsx') return content.edits.filter(isWorkbookStructureCommand)
}

/** Inverse movement for a saved undo. This maps coordinates only. The file
 * owner has already restored the original workbook from its history. */
export function reverseWorkbookEdits(edits: readonly WorkbookStructureEdit[]): WorkbookStructureEdit[] {
  return [...edits].reverse().map((edit): WorkbookStructureEdit => {
    switch (edit.type) {
      case 'rangeMove': return { ...edit, sheet: edit.targetSheet, targetSheet: edit.sheet, from: edit.to, to: edit.from }
      case 'rowPermutation': return { ...edit, rows: edit.rows.map(([a, b]) => [b, a]) }
      case 'columnPermutation': return { ...edit, columns: edit.columns.map(([a, b]) => [b, a]) }
      case 'sheetAdd': return { type: 'sheetDelete', sheet: edit.name }
      case 'sheetDelete': return { type: 'sheetAdd', name: edit.sheet }
      case 'sheetRename': return { type: 'sheetRename', sheet: edit.name, name: edit.sheet }
      case 'insertRows': case 'deleteRows': return { ...edit, type: edit.type === 'insertRows' ? 'deleteRows' : 'insertRows' }
      case 'insertColumns': case 'deleteColumns': return { ...edit, type: edit.type === 'insertColumns' ? 'deleteColumns' : 'insertColumns' }
    }
  })
}

function rowMoveKey(edit: RowPermutation) {
  return JSON.stringify([edit.rows, 'columns' in edit ? edit.columns : edit.fixed])
}

function sameEdit(a: WorkbookStructureEdit, b: WorkbookStructureEdit) {
  if (a.type === 'rangeMove' && b.type === 'rangeMove')
    return a.sheet === b.sheet && a.targetSheet === b.targetSheet && a.rows === b.rows && a.columns === b.columns
      && a.from.row === b.from.row && a.from.column === b.from.column && a.to.row === b.to.row && a.to.column === b.to.column
  if (a.type === 'columnPermutation' && b.type === 'columnPermutation')
    return a.sheet === b.sheet && JSON.stringify(a.columns) === JSON.stringify(b.columns)
  if (a.type === 'rowPermutation' && b.type === 'rowPermutation')
    return a.sheet === b.sheet && rowMoveKey(a) === rowMoveKey(b)
  return a.type === b.type && (!('sheet' in a) || 'sheet' in b && a.sheet === b.sheet)
    && (!('name' in a) || 'name' in b && a.name === b.name)
    && (!('index' in a) || 'index' in b && a.index === b.index && a.count === b.count)
}

export function sameWorkbookMoves(a: readonly WorkbookStructureEdit[] = [], b: readonly WorkbookStructureEdit[] = []) {
  return a.length === b.length && a.every((edit, i) => sameEdit(edit, b[i]))
}

/** An adopted GLX workbook can be on a sibling branch after an undo and save.
 * Return only the moves from our current coordinates to the saved ones. */
export function workbookMovesBetween(before: readonly WorkbookStructureEdit[] = [], after: readonly WorkbookStructureEdit[] = []) {
  let common = 0
  while (common < before.length && common < after.length && sameEdit(before[common], after[common])) common++
  return [...reverseWorkbookEdits(before.slice(common)), ...after.slice(common)]
}
