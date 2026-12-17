import type { Worksheet } from './xlsxProductivity'

type Cell = Worksheet['cells'][number]

function entries(sheets: Worksheet[]) {
  const values = new Map<string, Cell>()
  for (const sheet of sheets) for (const item of sheet.cells) {
    // Excel also emits empty cells just to carry a style or border.
    if (item.value === null && !item.formula && !item.display) continue
    values.set(sheet.name + '!' + item.cell, item)
  }
  return values
}

/** Align by sheet and address. Keep the raw cells for views that distinguish
 * a changed formula from a change in its calculated result. */
export function* workbookCellChanges(a: Worksheet[], b: Worksheet[]) {
  const from = entries(a), to = entries(b)
  for (const [address, left] of from) {
    const right = to.get(address)
    to.delete(address)
    if (left.value === right?.value && left.formula === right?.formula && left.display === right?.display) continue
    yield { address, left, right }
  }
  for (const [address, right] of to) yield { address, left: undefined, right }
}

export function workbookCellValues(left?: Cell, right?: Cell, showFormula = true) {
  const shown = (cell?: Cell) => {
    if (!cell) return '空'
    const result = cell.display ?? String(cell.value ?? '空')
    return showFormula && cell.formula ? '=' + cell.formula.replace(/^=/, '') + ' → ' + result : result
  }
  let before = shown(left), after = shown(right)
  if (before === after) {
    if (left) before += '（原值 ' + JSON.stringify(left.value) + '）'
    if (right) after += '（原值 ' + JSON.stringify(right.value) + '）'
  }
  return { before, after }
}

export function changedWorkbookCells(a: Worksheet[], b: Worksheet[]) {
  return Array.from(workbookCellChanges(a, b), ({ address, left, right }) => ({ address, ...workbookCellValues(left, right) }))
}
