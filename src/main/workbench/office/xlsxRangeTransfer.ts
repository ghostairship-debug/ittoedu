import { XMLSerializer } from '@xmldom/xmldom'
import { UserFacingError } from '../../../shared/errors'
import type { RangeMove } from '../../../shared/workbench/workbookStructure'
import { xlsxRangeTransferBounds, type XlsxRangeTransferEdit } from '../../../shared/workbench/xlsxRangeTransfer'
import { xlsxRuleRange } from '../../../shared/workbench/xlsxRules'
import { translateFormula } from '../../../shared/workbench/xlsxRelativeReferences'
import { children, descendants, NS, type OfficePackage } from './officePackage'
import { address, xlsxCellWriter, sheets, updateDimension, xlsxStylePart } from './xlsxContent'
import { inspectPartRelationships } from './officeNativeDependencies'

type Sheet = ReturnType<typeof sheets>[number]
type Range = ReturnType<typeof xlsxRuleRange>
const enabled = (value: string | null | undefined) => ['1', 'true', 'on'].includes(value ?? '')
const serializer = new XMLSerializer()
function cellName(point: { row: number; column: number }) { let column = point.column, result = ''; for (; column; column = Math.floor((column - 1) / 26)) result = String.fromCharCode(65 + (column - 1) % 26) + result; return result + point.row }
function overlap(a: Range, b: Range) { return a.first.row <= b.last.row && a.last.row >= b.first.row && a.first.column <= b.last.column && a.last.column >= b.first.column }
function refusal(message: string, suggestion = '请选择普通单元格区域后重试。'): never { throw new UserFacingError('无法完成区域复制或剪切', message, suggestion) }
function bounds(value: string): Range { try { return xlsxRuleRange(value) } catch { return refusal('原件区域引用无法可靠定位，当前未移动任何单元格。', '请在原软件中核对该区域。') } }
function guardRange(pkg: OfficePackage, sheet: Sheet, range: Range, writing: boolean) {
  if (writing && children(sheet.xml.documentElement, NS.sheet, 'sheetProtection').some(node => enabled(node.getAttribute('sheet')))) refusal(`${sheet.name} 工作表受保护，当前不能粘贴或剪切。`, '请先在原软件中解除工作表保护。')
  if (descendants(sheet.xml, NS.sheet, 'mergeCell').some(node => overlap(bounds(node.getAttribute('ref') ?? ''), range))) refusal(`${sheet.name} 所选范围包含合并单元格，当前不能完整复制或移动该结构。`, '请先取消合并，或选择不相交的区域。')
  if (descendants(sheet.xml, NS.sheet, 'hyperlink').some(node => overlap(bounds(node.getAttribute('ref') ?? ''), range))) refusal(`${sheet.name} 所选范围含超链接，当前复制或剪切不能完整维护链接。`)
  for (const formula of descendants(sheet.xml, NS.sheet, 'f')) if (formula.hasAttribute('ref') && overlap(bounds(formula.getAttribute('ref')!), range)) refusal(`${sheet.name} 所选范围与数组或共享公式区域相交，当前不能拆分或重建该结构。`)
  const relationships = pkg.relationships(sheet.part)
  for (const table of descendants(sheet.xml, NS.sheet, 'tablePart')) {
    const part = relationships.get(table.getAttributeNS(NS.officeRelationship, 'id') ?? '')
    if (!part || !pkg.parts[part]) refusal('原件表格关系不完整，不能可靠确认复制范围。')
    if (overlap(bounds(pkg.xml(part).documentElement.getAttribute('ref') ?? ''), range)) refusal(`${sheet.name} 所选范围与原生表格相交，当前不能复制表格结构或覆盖表格单元格。`)
  }
}
function guardCell(cell: Element | undefined, location: string) {
  if (!cell) return
  if (Array.from(cell.attributes).some(attribute => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/' && (attribute.namespaceURI || !['r', 's', 't'].includes(attribute.name))) ||
    Array.from(cell.childNodes).some(node => node.nodeType === 1 && ((node as Element).namespaceURI !== NS.sheet || !['f', 'v', 'is'].includes((node as Element).localName)))) refusal(`${location} 含未支持的单元格元数据，当前保持原件不变。`)
  const formula = children(cell, NS.sheet, 'f')[0]
  if (formula && ((!formula.textContent) || formula.hasAttribute('t') && formula.getAttribute('t') !== 'normal' || Array.from(formula.attributes).some(attribute => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/' && (attribute.namespaceURI || !['t', 'ca'].includes(attribute.name))))) refusal(`${location} 含共享、数组或特殊公式，当前不能可靠复制。`)
}
function guardCut(pkg: OfficePackage, all: Sheet[]) {
  if (descendants(pkg.xml(pkg.main()), NS.sheet, 'definedName').length || descendants(pkg.xml(pkg.main()), NS.sheet, 'externalReferences').length || all.some(sheet => descendants(sheet.xml, NS.sheet, 'f').length))
    refusal('工作簿包含公式、命名区域或外部引用，当前剪切不能可靠维护这些引用，来源内容未清空。', '可先复制内容，或在原软件中移动该区域。')
  const dependencies = new Set(['mergeCells', 'dataValidations', 'conditionalFormatting', 'hyperlinks', 'tableParts', 'autoFilter', 'drawing', 'legacyDrawing', 'oleObjects', 'controls', 'extLst', 'pivotTableParts', 'dataConsolidate', 'scenarios', 'cellWatches', 'queryTableParts', 'webPublishItems'])
  if (all.some(sheet => Array.from(sheet.xml.getElementsByTagName('*')).some(node => dependencies.has(node.localName))))
    refusal('工作簿包含区域规则、表格或对象依赖，当前剪切不能可靠维护这些依赖，来源内容未清空。', '可先复制内容，或在原软件中移动该区域。')
  const ordinaryWorkbook = new Set(['worksheet', 'styles', 'sharedStrings', 'theme'].map(type => `${NS.officeRelationship}/${type}`))
  if (inspectPartRelationships(pkg, pkg.main()).some(relation => !ordinaryWorkbook.has(relation.type)) || all.some(sheet => inspectPartRelationships(pkg, sheet.part).some(relation => relation.type !== `${NS.officeRelationship}/printerSettings`)))
    refusal('工作簿包含透视缓存、查询、批注或其他引用关系，当前剪切不能可靠维护这些依赖，来源内容未清空。', '可先复制内容，或在原软件中移动该区域。')
}

/** File owner verifies sourceVersion and the full binding before this transform.
 * Stage every source clone before touching targets, including overlapping copies. */
export function transferXlsxRange(pkg: OfficePackage, edit: XlsxRangeTransferEdit): RangeMove | undefined {
  let ranges: ReturnType<typeof xlsxRangeTransferBounds>
  try { ranges = xlsxRangeTransferBounds(edit) } catch { return refusal('复制来源或粘贴目标超出有效工作表范围。', '请选择工作表边界内的单元格。') }
  const { source, target } = ranges, count = (source.last.row - source.first.row + 1) * (source.last.column - source.first.column + 1)
  if (count > 20000) refusal('单次区域复制或剪切最多支持 20,000 个单元格。', '请缩小选择范围后重试。')
  const all = sheets(pkg), from = all.find(sheet => sheet.name === edit.sheet), to = all.find(sheet => sheet.name === edit.targetSheet)
  if (!from || !to) refusal('复制来源或粘贴目标的工作表已不存在。', '请重新选择工作表并复制。')
  if (from.part === to.part && source.first.row === target.first.row && source.first.column === target.first.column) return
  if (edit.mode === 'cut' && from.part === to.part && overlap(source, target)) refusal('剪切来源与目标相互重叠，当前未清空任何来源单元格。', '请粘贴到不重叠的区域。')
  guardRange(pkg, from, source, edit.mode === 'cut'); guardRange(pkg, to, target, true)
  if (edit.mode === 'cut') guardCut(pkg, all)
  const fromCells = new Map(descendants(from.xml, NS.sheet, 'c').map(cell => [cell.getAttribute('r')!, cell])), toCells = new Map(descendants(to.xml, NS.sheet, 'c').map(cell => [cell.getAttribute('r')!, cell]))
  const rows = new Map(descendants(from.xml, NS.sheet, 'row').map(row => [Number(row.getAttribute('r')), row])), columns = descendants(from.xml, NS.sheet, 'col')
  const stylePart = xlsxStylePart(pkg), styles = stylePart ? children(pkg.xml(stylePart).documentElement, NS.sheet, 'cellXfs')[0] : undefined, styleCount = styles ? children(styles, NS.sheet, 'xf').length : 0
  const staged: { sourceRef: string; targetRef: string; cell: Element }[] = []
  for (let row = source.first.row; row <= source.last.row; row++) for (let column = source.first.column; column <= source.last.column; column++) {
    const sourceRef = cellName({ row, column }), targetRef = cellName({ row: row + target.first.row - source.first.row, column: column + target.first.column - source.first.column })
    const original = fromCells.get(sourceRef), previous = toCells.get(targetRef)
    guardCell(original, `${from.name}!${sourceRef}`); guardCell(previous, `${to.name}!${targetRef}`)
    const clone = original ? to.xml.importNode(original, true) as Element : to.xml.createElementNS(NS.sheet, 'c')
    clone.setAttribute('r', targetRef)
    const ownerRow = rows.get(row), ownerColumn = columns.find(node => Number(node.getAttribute('min')) <= column && Number(node.getAttribute('max')) >= column)
    const style = original ? original.getAttribute('s') || '0' : (ownerRow?.hasAttribute('s') && enabled(ownerRow.getAttribute('customFormat')) ? ownerRow.getAttribute('s') : ownerColumn?.getAttribute('style')) || '0'
    if (!/^\d+$/.test(style) || (stylePart ? Number(style) >= styleCount : Number(style) !== 0)) refusal(`${from.name}!${sourceRef} 的样式索引无法可靠解释。`)
    if (stylePart) clone.setAttribute('s', style); else clone.removeAttribute('s')
    const formula = children(clone, NS.sheet, 'f')[0]
    if (formula) {
      try { formula.textContent = translateFormula(formula.textContent ?? '', target.first.row - source.first.row, target.first.column - source.first.column) }
      catch { refusal(`${from.name}!${sourceRef} 的公式包含当前不能可靠平移的外部、结构化、数组或三维引用。`, '请使用普通 A1 公式，或在原软件中复制该公式。') }
      const previousFormula = previous && children(previous, NS.sheet, 'f')[0]
      const identical = previousFormula && serializer.serializeToString(previousFormula) === serializer.serializeToString(formula)
      for (const node of [...children(clone, NS.sheet, 'v'), ...children(clone, NS.sheet, 'is')]) clone.removeChild(node)
      clone.removeAttribute('t')
      // The unified owner skips recalculation if every formula input is unchanged.
      // Retain that target's own result; a source cache may be wrong for ROW()/COLUMN().
      if (identical) { if (previous!.hasAttribute('t')) clone.setAttribute('t', previous!.getAttribute('t')!); for (const node of children(previous!, NS.sheet, 'v')) clone.appendChild(to.xml.importNode(node, true)) }
    }
    staged.push({ sourceRef, targetRef, cell: clone })
  }
  const writer = xlsxCellWriter(to)
  for (const item of staged) writer.at(item.targetRef, item.cell)
  if (edit.mode === 'cut') for (const item of staged) fromCells.get(item.sourceRef)?.parentNode?.removeChild(fromCells.get(item.sourceRef)!)
  for (const sheet of new Map([from, to].map(sheet => [sheet.part, sheet])).values()) {
    if (sheet.part === from.part && edit.mode === 'copy' && from.part !== to.part) continue
    for (const row of descendants(sheet.xml, NS.sheet, 'row')) if (row.hasAttribute('spans')) { const cells = children(row, NS.sheet, 'c').map(cell => address(cell.getAttribute('r')!).column); if (cells.length) row.setAttribute('spans', `${Math.min(...cells)}:${Math.max(...cells)}`); else row.removeAttribute('spans') }
    updateDimension(sheet); pkg.write(sheet.part)
  }
  if (edit.mode === 'cut') return {
    type: 'rangeMove', sheet: from.name, targetSheet: to.name, from: source.first, to: target.first,
    rows: source.last.row - source.first.row + 1, columns: source.last.column - source.first.column + 1,
  }
}
