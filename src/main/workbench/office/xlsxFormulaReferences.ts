import { rewriteXlsxReferences, shiftRange, type XlsxAxisChange } from '../../../shared/workbench/xlsxReferenceSyntax'
export { shiftA1Range, shiftAxisInterval, type XlsxAxisChange } from '../../../shared/workbench/xlsxReferenceSyntax'

/** Absolute references participate in structural changes on their own sheet. */
export function shiftFormulaReferences(formula: string, ownerSheet: string | undefined, change: XlsxAxisChange): string {
  return rewriteXlsxReferences(formula, 'structure', (range, sheet) => {
    const name = sheet ?? ownerSheet
    if (!name) throw new Error('全局名称包含无工作表限定的引用，当前不能安全插入或删除行列。')
    return name.toLocaleLowerCase() === change.sheet.toLocaleLowerCase() ? shiftRange(range, change) : range.source
  })
}
