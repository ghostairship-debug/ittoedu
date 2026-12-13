import { position, rangeContains, type CellPosition, type CellRange } from '../../../shared/workbench/xlsxCoordinates'
import { translateFormula } from '../../../shared/workbench/xlsxRelativeReferences'
import { xlsxRuleRange } from '../../../shared/workbench/xlsxRules'
import { descendants, NS } from './officePackage'

// Excel may compress filled formulas on save. Resolve their relative references
// for display and recalculation only. Keep the original group intact on disk.
export function xlsxFormulaReader(xml: Document) {
  type Master = { area: CellRange; anchor: CellPosition; formula: string }
  const masters = new Map<string, Master | undefined>()
  for (const node of descendants(xml, NS.sheet, 'f')) {
    if (node.getAttribute('t') !== 'shared' || !node.textContent) continue
    const id = node.getAttribute('si')
    if (!id) continue
    const anchor = position((node.parentNode as Element).getAttribute('r') ?? '')
    if (masters.has(id) || !anchor) { masters.set(id, undefined); continue }
    try {
      const area = xlsxRuleRange(node.getAttribute('ref') ?? '')
      masters.set(id, rangeContains(area, anchor) ? { area, anchor, formula: node.textContent } : undefined)
    } catch { masters.set(id, undefined) }
  }
  return (node: Element, point: CellPosition): string | undefined => {
    const kind = node.getAttribute('t')
    if (!kind || kind === 'normal') return node.textContent || undefined
    if (kind !== 'shared') return
    const master = masters.get(node.getAttribute('si') ?? '')
    if (!master || !rangeContains(master.area, point)) return
    try {
      return translateFormula(master.formula, point.row - master.anchor.row, point.column - master.anchor.column)
    } catch { return undefined }
  }
}
