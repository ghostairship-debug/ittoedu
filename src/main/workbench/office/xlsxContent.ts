import path from 'node:path'
import { strToU8 } from 'fflate'
import { children, descendants, NS, OfficePackage, textOf } from './officePackage'
import type { OfficeCalculation, OfficeCellValue, OfficeContentInspection, OfficeDiagnostic, OfficeRequest } from '../../../shared/workbench/officeFiles'
import type { XlsxPrimitiveEdit } from '../../../shared/workbench/xlsxProductivity'
import { isWorkbookStructureCommand, type RowPermutation, type WorkbookStructureEdit } from '../../../shared/workbench/workbookStructure'
import type { EmbeddedWorkbookResult } from '../../../shared/workbench/embeddedWorkbook'
import { calculateXlsxHeadless, mapXlsxFunctionNames, xlsxFutureFunctionName } from './xlsxHeadlessCalculation'
import type { XlsxCalculationSheet } from '../../../core/office/xlsxCalculation'
import { editXlsxObject } from './xlsxObjectCompiler'
import { shiftFormulaReferences } from './xlsxFormulaReferences'
import { parseA1Range, shiftA1Range, shiftAxisInterval, xlsxAxisChange, type XlsxAxisChange } from '../../../shared/workbench/xlsxReferenceSyntax'
import { editXlsxRules, inspectXlsxRules, shiftXlsxValidations } from './xlsxRuleEngine'
import { xlsxConditionalStyle, xlsxRuleContains, xlsxValidationFeedback } from '../../../shared/workbench/xlsxRules'
import { transferXlsxRange } from './xlsxRangeTransfer'
import { inspectXlsxCharts } from './xlsxChartInspection'
import { addXlsxChart } from './xlsxChartWriter'
import { composeXlsxSheet, sizeXlsxSheet } from './xlsxComposition'
import { validateSheetName, type XlsxCreationSheet } from '../../../shared/workbench/xlsxCreation'
import { translateFormula } from '../../../shared/workbench/xlsxRelativeReferences'
import { xlsxFormulaReader } from './xlsxFormulaReader'
import { isXlsxTime, isXlsxTimeFormat, xlsxTimeFormat, xlsxTimeSerial } from '../../../shared/workbench/xlsxTime'
import { xlsxNumberDisplay } from '../../../shared/workbench/xlsxNumberDisplay'

// Expand the service's parsed copy once. Both layout passes then see the same
// ordinary, individually editable formulas, including rows omitted by the caller.
function fillDown(input: XlsxCreationSheet, diagnostics: OfficeDiagnostic[]) {
  function skipped(ref: string, message: string) {
    diagnostics.push({ code: 'xlsx-fill-skipped', location: `${input.name}!${ref}`, message })
  }
  for (const range of input.fillDown ?? []) {
    let area
    try {
      if (range.split(':').length !== 2) throw new Error('请用 D6:F10 这样的区域指定首行公式和末行。')
      area = checkedRange(range)
    } catch (error) {
      skipped(range, `未向下填充：${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    const { first, last } = area
    for (let column = first.column; column <= last.column; column++) {
      const label = columnLabel(column)
      const source = input.rows[first.row - 1]?.[column - 1]
      if (!isFormula(source) || !normalizeFormula(source.formula)) {
        skipped(label + first.row, `未填充 ${range} 的 ${label} 列，首格需要 {formula:"…"}。`)
        continue
      }
      for (let row = first.row + 1; row <= last.row; row++) {
        let formula
        try { formula = translateFormula(source.formula, row - first.row, 0) }
        catch (error) {
          skipped(label + first.row, `未填充 ${label}${row}:${label}${last.row}：${error instanceof Error ? error.message : String(error)}`)
          break
        }
        const line = input.rows[row - 1] ??= []
        // ExcelJS treats a missing index zero as a one-based array.
        if (!line.length && column > 1) line.push(null)
        const current = line[column - 1]
        if (current == null) line[column - 1] = { formula }
        else if (!isFormula(current) || current.formula !== formula)
          skipped(label + row, '已保留原有内容，未向下填充该格。')
      }
    }
  }
}

export async function createXlsx(request: OfficeRequest<'xlsx', 'create'>, diagnostics: OfficeDiagnostic[] = []): Promise<Uint8Array> {
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  workbook.creator = '果铃'
  for (const input of request.sheets) {
    if (input.fillDown?.length) fillDown(input, diagnostics)
    const sheet = workbook.addWorksheet(input.name)
    for (const inputRow of input.rows) sheet.addRow(inputRow.map(value => isFormula(value)
      ? { formula: normalizeFormula(value.formula) } : isXlsxTime(value) ? xlsxTimeSerial(value.time) : value))
    composeXlsxSheet(sheet, input, creationLayout)
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}

function isFormula(value: OfficeCellValue): value is { formula: string } { return typeof value === 'object' && value !== null && 'formula' in value }
// [MS-XLSX] §2.2.3. Excel needs the on-disk spelling even when it already
// knows the function. A dot alone is no indicator (e.g. WORKDAY.INTL).
const futureFunctions = new Set(`
  ACOT ACOTH AGGREGATE ARABIC BASE BETA.DIST BETA.INV BINOM.DIST BINOM.DIST.RANGE BINOM.INV
  BITAND BITLSHIFT BITOR BITRSHIFT BITXOR BYCOL BYROW CEILING.MATH CEILING.PRECISE
  CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHOOSECOLS CHOOSEROWS COMBINA
  CONCAT CONFIDENCE.NORM CONFIDENCE.T COT COTH COVARIANCE.P COVARIANCE.S CSC CSCH DAYS DECIMAL
  DROP ERF.PRECISE ERFC.PRECISE EXPAND EXPON.DIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST
  FIELDVALUE FILTERXML FLOOR.MATH FLOOR.PRECISE FORECAST.ETS FORECAST.ETS.CONFINT
  FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT FORECAST.LINEAR FORMULATEXT GAMMA GAMMA.DIST
  GAMMA.INV GAMMALN.PRECISE GAUSS HSTACK HYPGEOM.DIST IFNA IFS IMAGE IMCOSH IMCOT IMCSC
  IMCSCH IMSEC IMSECH IMSINH IMTAN ISFORMULA ISOMITTED ISOWEEKNUM LAMBDA LET LOGNORM.DIST
  LOGNORM.INV MAKEARRAY MAP MAXIFS MINIFS MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NORM.DIST
  NORM.INV NORM.S.DIST NORM.S.INV NUMBERVALUE PDURATION PERCENTILE.EXC PERCENTILE.INC
  PERCENTRANK.EXC PERCENTRANK.INC PERMUTATIONA PHI POISSON.DIST PQSOURCE PYTHON_STR PYTHON_TYPE
  PYTHON_TYPENAME QUARTILE.EXC QUARTILE.INC QUERYSTRING RANDARRAY RANK.AVG RANK.EQ REDUCE RRI
  SCAN SEC SECH SEQUENCE SHEET SHEETS SKEW.P SORTBY STDEV.P STDEV.S SWITCH T.DIST T.DIST.2T
  T.DIST.RT T.INV T.INV.2T T.TEST TAKE TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TOCOL TOROW
  UNICHAR UNICODE UNIQUE VAR.P VAR.S VSTACK WEBSERVICE WEIBULL.DIST WRAPCOLS WRAPROWS XLOOKUP
  XMATCH XOR Z.TEST
`.trim().split(/\s+/))
const worksheetFunctions = new Set(['FILTER', 'PY', 'SORT'])
function storedFunction(name: string) {
  const upper = (xlsxFutureFunctionName(name) ?? name).toUpperCase()
  if (futureFunctions.has(upper)) return '_xlfn.' + upper
  if (worksheetFunctions.has(upper)) return '_xlfn._xlws.' + upper
}
function normalizeFormula(value: string) {
  return mapXlsxFunctionNames(value.trim().replace(/^=/, ''), storedFunction)
}
function editableFormula(value: string) {
  // Only hide prefixes we can re-create when the user writes the formula back.
  return mapXlsxFunctionNames(value, name => {
    const plain = xlsxFutureFunctionName(name)
    return plain && storedFunction(plain)?.toUpperCase() === name.toUpperCase() ? plain : undefined
  })
}
export function address(value: string): { name: string; row: number; column: number } {
  const name = value.toUpperCase()
  const match = /^([A-Z]{1,3})([1-9]\d*)$/.exec(name)
  if (!match) throw new Error(`Excel 单元格位置无效：${value}`)
  const row = Number(match[2])
  const column = [...match[1]].reduce((result, char) => result * 26 + char.charCodeAt(0) - 64, 0)
  if (column > 16384 || row > 1048576) throw new Error(`Excel 单元格超出格式范围：${value}`)
  return { name, row, column }
}
interface Sheet { name: string; part: string; xml: Document; node: Element; sheetId: string; state?: 'hidden' | 'veryHidden' }
export function sheets(pkg: OfficePackage): Sheet[] {
  const main = pkg.main(); const workbook = pkg.xml(main); const relationships = pkg.relationships(main)
  if (workbook.documentElement.namespaceURI !== NS.sheet) throw new Error('该文件不是支持的 XLSX 工作簿')
  return descendants(workbook, NS.sheet, 'sheet').map(sheet => {
    const part = relationships.get(sheet.getAttributeNS(NS.officeRelationship, 'id') ?? '')
    if (!part) throw new Error('Excel 工作表关系不存在')
    const state = sheet.getAttribute('state')
    return { name: sheet.getAttribute('name') ?? '', part, xml: pkg.xml(part), node: sheet, sheetId: sheet.getAttribute('sheetId') ?? '',
      state: state === 'hidden' || state === 'veryHidden' ? state : undefined }
  })
}
function stringItems(pkg: OfficePackage): Element[] {
  const related = pkg.relationships(pkg.main())
  const name = [...related.values()].find(part => part.endsWith('/sharedStrings.xml'))
  return name ? descendants(pkg.xml(name), NS.sheet, 'si') : []
}
export function sharedStrings(pkg: OfficePackage): string[] {
  return stringItems(pkg).map(value => textOf(value, NS.sheet))
}
export function cellScalar(cell: Element, strings: string[]): string | number | boolean | null {
  const type = cell.getAttribute('t')
  const value = children(cell, NS.sheet, 'v')[0]?.textContent
  if (type === 'inlineStr') return textOf(cell, NS.sheet)
  if (value === undefined || value === null) return null
  if (type === 's') return strings[Number(value)] ?? ''
  if (type === 'b') return value === '1'
  if (type === 'str' || type === 'e' || type === 'd') return value
  return value === '' ? null : Number(value)
}
function element(xml: Document, name: string, text?: string): Element {
  const node = xml.createElementNS(NS.sheet, name)
  if (text !== undefined) node.textContent = text
  return node
}
function clearCellValue(cell: Element, includeFormula: boolean) {
  for (const name of includeFormula ? ['f', 'v', 'is'] : ['v', 'is']) for (const node of children(cell, NS.sheet, name)) cell.removeChild(node)
  cell.removeAttribute('t')
}
function writeScalar(cell: Element, value: string | number | boolean | null, formulaResult = false, error = false) {
  if (value === null) return
  const xml = cell.ownerDocument
  if (typeof value === 'string' && !formulaResult && !error) {
    cell.setAttribute('t', 'inlineStr')
    const inline = element(xml, 'is'); const text = element(xml, 't', value); text.setAttribute('xml:space', 'preserve')
    inline.appendChild(text); cell.appendChild(inline)
  } else {
    if (error) cell.setAttribute('t', 'e')
    else if (typeof value === 'string') cell.setAttribute('t', 'str')
    else if (typeof value === 'boolean') cell.setAttribute('t', 'b')
    cell.appendChild(element(xml, 'v', typeof value === 'boolean' ? value ? '1' : '0' : String(value)))
  }
}
/** A short-lived index for one contiguous operation. Structural edits discard
 * it, so it never holds identities across sheet changes or draft versions. */
export function xlsxCellWriter(sheet: Sheet) {
  const data = children(sheet.xml.documentElement, NS.sheet, 'sheetData')[0]
  if (!data) throw new Error(`工作表不含普通单元格：${sheet.name}`)
  const columns = descendants(sheet.xml, NS.sheet, 'col')
  // Sheet rows and cells must remain in numerical order, including sparse writes.
  function index(parent: Element, name: 'row' | 'c', key: (node: Element) => number) {
    const byId = new Map<number, Element>()
    for (const node of children(parent, NS.sheet, name)) byId.set(key(node), node)
    const keys = [...byId.keys()].sort((a, b) => a - b)
    return (id: number, create: () => Element, replacement?: Element) => {
      const previous = byId.get(id)
      if (previous && !replacement) return previous
      const node = replacement ?? create()
      if (previous) parent.replaceChild(node, previous)
      else {
        let lo = 0, hi = keys.length
        while (lo < hi) { const mid = (hi + lo) >>> 1; if (keys[mid] < id) lo = mid + 1; else hi = mid }
        const next = byId.get(keys[lo]) ?? (name === 'c' && parent.lastChild?.nodeType === 1 && (parent.lastChild as Element).localName === 'extLst' ? parent.lastChild : null)
        if (next) parent.insertBefore(node, next)
        else parent.appendChild(node)
        keys.splice(lo, 0, id)
      }
      byId.set(id, node)
      return node
    }
  }
  const rowIndex = index(data, 'row', row => Number(row.getAttribute('r')))
  const byRow = new Map<number, ReturnType<typeof index>>()
  let added = false
  function rowAt(id: number) {
    return rowIndex(id, () => {
      const row = element(sheet.xml, 'row')
      row.setAttribute('r', String(id))
      return row
    })
  }
  function at(input: string, replacement?: Element) {
    const target = address(input), row = rowAt(target.row)
    let cells = byRow.get(target.row)
    if (!cells) {
      cells = index(row, 'c', cell => address(cell.getAttribute('r') ?? '').column)
      byRow.set(target.row, cells)
    }
    return cells(target.column, () => {
      added = true
      const cell = element(sheet.xml, 'c')
      cell.setAttribute('r', target.name)
      const column = columns.find(node => Number(node.getAttribute('min')) <= target.column && Number(node.getAttribute('max')) >= target.column)
      const inherited = row.hasAttribute('s') && ['1', 'true', 'on'].includes(row.getAttribute('customFormat') ?? '') ? row.getAttribute('s') : column?.getAttribute('style')
      if (inherited && inherited !== '0') cell.setAttribute('s', inherited)
      return cell
    }, replacement)
  }
  return { at, rowAt, get added() { return added } }
}
export function cellAt(sheet: Sheet, input: string): Element {
  return xlsxCellWriter(sheet).at(input)
}
function includesCell(range: string, target: string): boolean {
  const [from, to = from] = range.replaceAll('$', '').split(':').map(address)
  const cell = address(target)
  return cell.row >= from.row && cell.row <= to.row && cell.column >= from.column && cell.column <= to.column
}
export function updateDimension(sheet: Sheet) {
  const refs = descendants(sheet.xml, NS.sheet, 'c').map(cell => address(cell.getAttribute('r') ?? ''))
  const dimension = descendants(sheet.xml, NS.sheet, 'dimension')[0]
  if (!dimension) return
  if (!refs.length) { dimension.setAttribute('ref', 'A1'); return }
  let minColumn = refs[0].column, maxColumn = minColumn, minRow = refs[0].row, maxRow = minRow
  for (const ref of refs) { minColumn = Math.min(minColumn, ref.column); maxColumn = Math.max(maxColumn, ref.column); minRow = Math.min(minRow, ref.row); maxRow = Math.max(maxRow, ref.row) }
  function columnName(value: number) { let text = ''; for (; value > 0; value = Math.floor((value - 1) / 26)) text = String.fromCharCode(65 + (value - 1) % 26) + text; return text }
  dimension.setAttribute('ref', `${columnName(minColumn)}${minRow}:${columnName(maxColumn)}${maxRow}`)
}

function relationPart(main: string): string { return path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels') }
export function xlsxStylePart(pkg: OfficePackage): string | undefined {
  const main = pkg.main(), relation = relationPart(main)
  if (!pkg.parts[relation]) return undefined
  const style = descendants(pkg.xml(relation), NS.relationship, 'Relationship').find(node => node.getAttribute('Type')?.endsWith('/styles'))
  return style ? pkg.relationships(main).get(style.getAttribute('Id') ?? '') : undefined
}
function assertWorkbookStructureEditable(pkg: OfficePackage) {
  const protection = descendants(pkg.xml(pkg.main()), NS.sheet, 'workbookProtection')[0]
  if (protection && ['1', 'true', 'on'].includes(protection.getAttribute('lockStructure') ?? '')) throw new Error('工作簿结构受保护，请先在原软件中解除结构保护。')
}
/** A direct name binds its whole A1 area to one sheet, independently of localSheetId. */
function directNamedRange(formula: string) {
  const match = /^(\s*=?\s*)(?:'((?:[^'\[\]:]|'')+)'|([\p{L}\p{N}_.]+))!(\s*[\w$]+(?:\s*:\s*[\w$]+)?\s*)$/u.exec(formula)
  if (!match) return
  const range = parseA1Range(match[4])
  if (!range || !range.last && !(range.first.row && range.first.column)) return
  return { sheet: match[2]?.replaceAll("''", "'") ?? match[3], prefix: match[1], area: match[4] }
}
function prepareSheetReferences(pkg: OfficePackage, target: Sheet, edit: Extract<XlsxPrimitiveEdit, { type: 'sheetRename' | 'sheetDelete' | 'sheetMove' }>) {
  const deleting = edit.type === 'sheetDelete', moving = edit.type === 'sheetMove'
  const action = deleting ? '删除' : moving ? '移动' : '改名'
  const main = pkg.main(), renamed = new Map<Element, string>()
  const escaped = target.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const quoted = target.name.replaceAll("'", "''").replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const reference = new RegExp(`(?:'${quoted}'|(?:^|[^A-Za-z0-9_.])${escaped})\\s*!`, 'i')
  const index = sheets(pkg).findIndex(sheet => sheet.part === target.part)
  for (const part of Object.keys(pkg.parts).filter(name => name.endsWith('.xml'))) {
    if (deleting && part === target.part) continue
    const xml = pkg.xml(part)
    for (const node of Array.from(xml.getElementsByTagName('*'))) {
      const name = node.localName ?? node.nodeName.split(':').pop()
      if (name === 'definedName' && deleting && Number(node.getAttribute('localSheetId')) === index && node.hasAttribute('localSheetId')) continue
      if (['f', 'formula', 'formula1', 'formula2', 'definedName', 'calculatedColumnFormula', 'totalsRowFormula'].includes(name ?? '')) {
        const formula = node.textContent ?? ''
        if (edit.type === 'sheetRename' && part === main && node.namespaceURI === NS.sheet && name === 'definedName') {
          const ref = directNamedRange(formula)
          if (ref) {
            if (ref.sheet.toLocaleLowerCase() === target.name.toLocaleLowerCase())
              renamed.set(node, ref.prefix + "'" + edit.name.replaceAll("'", "''") + "'!" + ref.area)
            continue
          }
        }
        // 3-D and external references require a dedicated dependency-aware operation.
        // MS-XLSX 2.2.2 excludes operators and delimiters, not Unicode or symbols, from unquoted sheet names.
        if ((!moving && reference.test(formula)) || /(?:'[^']*'|[^ :'\[\]\\?^*\/+&=<>%,-]+):(?:'[^']*'|[^ :'\[\]\\?^*\/+&=<>%,-]+)!/.test(formula) || /'(?:[^']|'')*:(?:[^']|'')*'\s*!/.test(formula)) throw new Error(`工作表 ${target.name} 被公式、名称或图表引用；当前简单${action}不能可靠维护该依赖，请使用专业格式操作。`)
      }
      if (!moving && node.getAttribute('sheet')?.toLocaleLowerCase() === target.name.toLocaleLowerCase()) throw new Error(`工作表 ${target.name} 被透视表或其他结构引用；请先处理依赖。`)
    }
  }
  for (const [node, formula] of renamed) node.textContent = formula
}
function remapSheetPositions(pkg: OfficePackage, previous: Sheet[], current: Sheet[], deleted?: Sheet) {
  const xml = pkg.xml(pkg.main())
  for (const name of descendants(xml, NS.sheet, 'definedName')) {
    if (!name.hasAttribute('localSheetId')) continue
    const owner = previous[Number(name.getAttribute('localSheetId'))]
    if (!owner) throw new Error('工作簿包含无效的局部名称范围，不能安全调整工作表顺序。')
    const next = current.findIndex(sheet => sheet.part === owner.part)
    if (next < 0 && owner.part === deleted?.part) name.parentNode?.removeChild(name)
    else if (next < 0) throw new Error('工作表名称范围无法重定位。')
    else name.setAttribute('localSheetId', String(next))
  }
  for (const view of descendants(xml, NS.sheet, 'workbookView')) for (const attribute of ['activeTab', 'firstSheet']) {
    if (!view.hasAttribute(attribute)) continue
    const owner = previous[Number(view.getAttribute(attribute))]
    const next = owner ? current.findIndex(sheet => sheet.part === owner.part) : -1
    const fallback = current.findIndex(sheet => !sheet.state)
    view.setAttribute(attribute, String(next < 0 ? Math.max(0, fallback) : next))
  }
}
function addSheet(pkg: OfficePackage, name: string, deletedSheetIds: ReadonlySet<number>) {
  const main = pkg.main(), workbook = pkg.xml(main), existing = sheets(pkg)
  validateSheetName(existing, name)
  const container = children(workbook.documentElement, NS.sheet, 'sheets')[0]
  if (!container) throw new Error('工作簿缺少工作表列表。')
  let ordinal = 1, part = ''
  do { part = path.posix.join(path.posix.dirname(main), 'worksheets', `sheet${ordinal++}.xml`) } while (pkg.parts[part])
  const relationsName = relationPart(main)
  if (!pkg.parts[relationsName]) pkg.setBinary(relationsName, strToU8(`<Relationships xmlns="${NS.relationship}"/>`))
  const relations = pkg.xml(relationsName), usedIds = new Set(descendants(relations, NS.relationship, 'Relationship').map(value => value.getAttribute('Id')))
  let relationshipId = 1
  while (usedIds.has(`rId${relationshipId}`)) relationshipId++
  const relation = relations.createElementNS(NS.relationship, 'Relationship')
  relation.setAttribute('Id', `rId${relationshipId}`); relation.setAttribute('Type', `${NS.officeRelationship}/worksheet`); relation.setAttribute('Target', path.posix.relative(path.posix.dirname(main), part))
  relations.documentElement.appendChild(relation); pkg.write(relationsName)
  const node = element(workbook, 'sheet'); node.setAttribute('name', name)
  let sheetId = Math.max(0, ...existing.map(sheet => Number(sheet.sheetId) || 0)) + 1
  while (deletedSheetIds.has(sheetId)) sheetId++
  node.setAttribute('sheetId', String(sheetId)); node.setAttributeNS(NS.officeRelationship, 'r:id', `rId${relationshipId}`)
  container.appendChild(node); pkg.write(main)
  pkg.setBinary(part, strToU8(`<worksheet xmlns="${NS.sheet}"><dimension ref="A1"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/></worksheet>`))
  const types = pkg.xml('[Content_Types].xml'), type = types.createElementNS(types.documentElement.namespaceURI!, 'Override')
  type.setAttribute('PartName', '/' + part); type.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml')
  types.documentElement.appendChild(type); pkg.write('[Content_Types].xml')
}

/** Split only the touched column interval; retain styles, outline and unrelated parts. */
function setColumnProperties(sheet: Sheet, column: number, properties: Record<string, string>) {
  const root = sheet.xml.documentElement, protection = children(root, NS.sheet, 'sheetProtection')[0]
  if (protection && ['1', 'true', 'on'].includes(protection.getAttribute('sheet') ?? '') && !['0', 'false', 'off'].includes(protection.getAttribute('formatColumns') ?? '')) throw new Error('工作表受保护，当前不能调整列宽。')
  let cols = children(root, NS.sheet, 'cols')[0]
  if (!cols) { cols = element(sheet.xml, 'cols'); root.insertBefore(cols, children(root, NS.sheet, 'sheetData')[0] ?? null) }
  const existing = children(cols, NS.sheet, 'col'), matches = existing.filter(node => column >= Number(node.getAttribute('min')) && column <= Number(node.getAttribute('max')))
  if (matches.length > 1) throw new Error('该列含重叠列格式范围，当前不能可靠调整列宽。')
  const previous = matches[0], target = previous ? previous.cloneNode(true) as Element : element(sheet.xml, 'col')
  target.setAttribute('min', String(column)); target.setAttribute('max', String(column))
  for (const [name, value] of Object.entries(properties)) target.setAttribute(name, value)
  if ('width' in properties) { target.setAttribute('customWidth', '1'); target.removeAttribute('bestFit') }
  if (previous) {
    const first = Number(previous.getAttribute('min')), last = Number(previous.getAttribute('max'))
    if (first < column) { const before = previous.cloneNode(true) as Element; before.setAttribute('max', String(column - 1)); cols.insertBefore(before, previous) }
    cols.insertBefore(target, previous)
    if (last > column) { const after = previous.cloneNode(true) as Element; after.setAttribute('min', String(column + 1)); cols.insertBefore(after, previous) }
    cols.removeChild(previous)
  } else cols.insertBefore(target, existing.find(node => Number(node.getAttribute('min')) > column) ?? null)
}

type XlsxEdit = OfficeRequest<'xlsx', 'edit'>['edits'][number]
function columnLabel(value: number): string { let result = ''; for (; value > 0; value = Math.floor((value - 1) / 26)) result = String.fromCharCode(65 + (value - 1) % 26) + result; return result }
function cellRange(value: string) {
  const [a, b = a] = value.split(':').map(address)
  const first = { row: Math.min(a.row, b.row), column: Math.min(a.column, b.column) }, last = { row: Math.max(a.row, b.row), column: Math.max(a.column, b.column) }
  return { first, last, ref: `${columnLabel(first.column)}${first.row}:${columnLabel(last.column)}${last.row}` }
}
function overlaps(a: ReturnType<typeof cellRange>, b: ReturnType<typeof cellRange>) { return a.first.row <= b.last.row && b.first.row <= a.last.row && a.first.column <= b.last.column && b.first.column <= a.last.column }
function contained(inner: ReturnType<typeof cellRange>, outer: ReturnType<typeof cellRange>) { return inner.first.row >= outer.first.row && inner.last.row <= outer.last.row && inner.first.column >= outer.first.column && inner.last.column <= outer.last.column }
function checkedRange(value: string) {
  const range = cellRange(value)
  if ((range.last.row - range.first.row + 1) * (range.last.column - range.first.column + 1) > 20000) throw new Error('单次范围操作最多支持 20,000 个单元格，请缩小选择范围。')
  return range
}
const creationLayout = { parse: checkedRange, display: basicNumberDisplay }
function assertSheetOperation(sheet: Sheet, permission: string) {
  const protection = children(sheet.xml.documentElement, NS.sheet, 'sheetProtection')[0]
  if (protection && ['1', 'true', 'on'].includes(protection.getAttribute('sheet') ?? '') && !['0', 'false', 'off'].includes(protection.getAttribute(permission) ?? '')) throw new Error('工作表受保护，当前不能执行该操作。')
}
function rowAt(sheet: Sheet, index: number): Element {
  const data = descendants(sheet.xml, NS.sheet, 'sheetData')[0]
  if (!data) throw new Error('工作表缺少单元格区域。')
  const rows = children(data, NS.sheet, 'row'), existing = rows.find(row => Number(row.getAttribute('r')) === index)
  if (existing) return existing
  const row = element(sheet.xml, 'row'); row.setAttribute('r', String(index))
  data.insertBefore(row, rows.find(row => Number(row.getAttribute('r')) > index) ?? null)
  return row
}
function mergeCells(sheet: Sheet, requested: string, merge: boolean) {
  assertSheetOperation(sheet, 'formatCells')
  const range = checkedRange(requested), root = sheet.xml.documentElement
  let list = children(root, NS.sheet, 'mergeCells')[0]
  const existing = list ? children(list, NS.sheet, 'mergeCell') : []
  for (const node of existing) {
    const previous = cellRange(node.getAttribute('ref') ?? '')
    if (overlaps(previous, range) && (!contained(previous, range) || merge && previous.ref !== range.ref)) throw new Error('所选范围只覆盖合并区域的一部分，请选择完整的合并区域后操作。')
  }
  if (!merge) {
    for (const node of existing) if (contained(cellRange(node.getAttribute('ref') ?? ''), range)) list!.removeChild(node)
    if (list) { const count = children(list, NS.sheet, 'mergeCell').length; if (count) list.setAttribute('count', String(count)); else root.removeChild(list) }
    return
  }
  if (range.first.row === range.last.row && range.first.column === range.last.column || existing.some(node => cellRange(node.getAttribute('ref') ?? '').ref === range.ref)) return
  for (const cell of descendants(sheet.xml, NS.sheet, 'c')) {
    const point = address(cell.getAttribute('r') ?? '')
    if (includesCell(range.ref, point.name) && (point.row !== range.first.row || point.column !== range.first.column) && ['f', 'v', 'is'].some(name => children(cell, NS.sheet, name).length)) throw new Error('合并会覆盖其他单元格内容；请先移动或清空这些内容。')
  }
  if (!list) { list = element(sheet.xml, 'mergeCells'); const order = ['phoneticPr', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst']; root.insertBefore(list, children(root, NS.sheet, '*').find(node => order.includes(node.localName)) ?? null) }
  const entry = element(sheet.xml, 'mergeCell'); entry.setAttribute('ref', range.ref); list.appendChild(entry); list.setAttribute('count', String(children(list, NS.sheet, 'mergeCell').length))
}
function applyRangeStyle(pkg: OfficePackage, sheet: Sheet, edit: Extract<XlsxEdit, { type: 'rangeStyle' }>) {
  assertSheetOperation(sheet, 'formatCells')
  const range = checkedRange(edit.range), input = edit.style
  const rgb = (value: string) => (value.length === 6 ? 'FF' + value : value).toUpperCase()
  const attribute = (value: string) => { if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value)) throw new Error('字体名称包含不能写入 Office XML 的字符。'); return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') }
  // Explicit font names must opt out of the inherited theme scheme in native Excel.
  const font = [input.fontFamily === undefined ? '' : `<name val="${attribute(input.fontFamily)}"/><scheme val="none"/>`, input.fontSize === undefined ? '' : `<sz val="${input.fontSize}"/>`,
    input.bold === undefined ? '' : `<b val="${input.bold ? 1 : 0}"/>`, input.italic === undefined ? '' : `<i val="${input.italic ? 1 : 0}"/>`, input.underline === undefined ? '' : `<u val="${input.underline ? 'single' : 'none'}"/>`, input.fontColor ? `<color rgb="${rgb(input.fontColor)}"/>` : ''].join('')
  const alignment = (input.horizontal ? ` horizontal="${input.horizontal}"` : '') + (input.wrapText === undefined ? '' : ` wrapText="${input.wrapText ? 1 : 0}"`)
  const style = { ...(font ? { font: `<font>${font}</font>` } : {}), ...(input.fillColor ? { fill: `<fill><patternFill patternType="solid"><fgColor rgb="${rgb(input.fillColor)}"/><bgColor indexed="64"/></patternFill></fill>` } : {}),
    ...(alignment ? { alignment: `<alignment${alignment}/>` } : {}), ...(input.numberFormat !== undefined ? { numberFormat: input.numberFormat } : {}) }
  // Each style is a pure patch of an existing xf and the requested border edges.
  // Compile identical combinations once, retaining the native compiler's merge rules.
  const writer = xlsxCellWriter(sheet), compiled = new Map<string, string>()
  for (let row = range.first.row; row <= range.last.row; row++) for (let column = range.first.column; column <= range.last.column; column++) {
    const edges = input.border ? (['left', 'right', 'top', 'bottom'] as const).filter(edge => input.border!.preset !== 'outside' || edge === 'left' && column === range.first.column || edge === 'right' && column === range.last.column || edge === 'top' && row === range.first.row || edge === 'bottom' && row === range.last.row) : []
    const border = edges.length ? '<border>' + edges.map(edge => input.border!.preset === 'none' ? `<${edge}/>` : `<${edge} style="${input.border!.line ?? 'thin'}"><color rgb="${rgb(input.border!.color ?? '000000')}"/></${edge}>`).join('') + '</border>' : undefined
    const local = { ...style, ...(border ? { border } : {}) }
    if (!Object.keys(local).length) continue
    const ref = columnLabel(column) + row, cell = writer.at(ref)
    const key = (cell.getAttribute('s') || '0') + ':' + edges.join(',')
    const cached = compiled.get(key)
    if (cached !== undefined) cell.setAttribute('s', cached)
    else {
      editXlsxObject(pkg, { format: 'xlsx', target: { sheet: sheet.name, cell: ref }, style: local })
      compiled.set(key, cell.getAttribute('s')!)
    }
  }
  if (writer.added) updateDimension(sheet)
}
function sortCells(pkg: OfficePackage, sheet: Sheet, edit: Extract<XlsxEdit, { type: 'sortRange' }>, workbookMoves?: WorkbookStructureEdit[]) {
  assertSheetOperation(sheet, 'sort')
  const range = checkedRange(edit.range), start = range.first.row + (edit.header ? 1 : 0)
  if (edit.column < range.first.column || edit.column > range.last.column) throw new Error('排序列必须位于所选范围内。')
  if (descendants(sheet.xml, NS.sheet, 'mergeCell').some(node => overlaps(cellRange(node.getAttribute('ref') ?? ''), range))) throw new Error('排序范围包含合并单元格，请先取消合并。')
  if (['tableParts', 'dataValidations', 'hyperlinks', 'drawing', 'legacyDrawing', 'autoFilter'].some(name => descendants(sheet.xml, NS.sheet, name).length)) throw new Error('该工作表包含表格、链接、筛选或对象依赖，当前排序不能可靠维护这些依赖。')
  const cells = descendants(sheet.xml, NS.sheet, 'c')
  const source = cells.filter(cell => { const point = address(cell.getAttribute('r') ?? ''); return point.row >= start && includesCell(range.ref, point.name) })
  if (source.some(cell => children(cell, NS.sheet, 'f').length || cell.hasAttribute('cm') || cell.hasAttribute('vm'))) throw new Error('排序范围包含公式或单元格元数据，请先选择普通数据范围。')
  const strings = sharedStrings(pkg), byRow = new Map<number, Element[]>()
  for (const cell of source) { const row = address(cell.getAttribute('r') ?? '').row; const values = byRow.get(row) ?? []; values.push(cell.cloneNode(true) as Element); byRow.set(row, values) }
  const rows = Array.from({ length: Math.max(0, range.last.row - start + 1) }, (_, index) => start + index)
  const keys = new Map(rows.map(row => { const cell = byRow.get(row)?.find(value => address(value.getAttribute('r') ?? '').column === edit.column); return [row, cell ? cellScalar(cell, strings) : null] }))
  const collator = new Intl.Collator('zh-CN', { numeric: true })
  rows.sort((a, b) => {
    const av = keys.get(a), bv = keys.get(b), emptyA = av === null || av === '', emptyB = bv === null || bv === ''
    if (emptyA !== emptyB) return emptyA ? 1 : -1
    const comparison = typeof av === 'number' && typeof bv === 'number' ? av - bv : collator.compare(String(av ?? ''), String(bv ?? ''))
    return comparison ? (edit.direction === 'asc' ? comparison : -comparison) : a - b
  })
  // Use the order just computed (including ties). Sorting part of a contiguous
  // table edits individual fields, not record identities. Separate blocks stay put.
  if (workbookMoves) {
    const fixed = new Set<number>()
    let complete = true
    for (const cell of cells) {
      const { row, column } = address(cell.getAttribute('r') ?? '')
      if (column >= range.first.column && column <= range.last.column) continue
      fixed.add(column)
      if (row >= range.first.row && row <= range.last.row &&
        (column === range.first.column - 1 || column === range.last.column + 1) && cell.hasChildNodes()) complete = false
    }
    if (complete) {
      const moves: RowPermutation['rows'] = []
      rows.forEach((from, i) => { if (from !== start + i) moves.push([from, start + i]) })
      if (moves.length) workbookMoves.push({ type: 'rowPermutation', sheet: sheet.name, rows: moves, fixed: [...fixed].map(columnLabel) })
    }
  }
  for (const cell of source) cell.parentNode!.removeChild(cell)
  const writer = xlsxCellWriter(sheet)
  rows.forEach((previous, index) => {
    for (const cell of byRow.get(previous) ?? []) {
      const target = columnLabel(address(cell.getAttribute('r') ?? '').column) + (start + index)
      cell.setAttribute('r', target)
      writer.at(target, cell)
    }
  })
  updateDimension(sheet)
}

const filterStateNS = 'urn:guoling:office-filter-state:v1'
const filterStateURI = '{3174965E-C27F-453F-8AD5-44351368B4CE}'
function sheetFilters(node: Element): { column: number; values: string[] }[] {
  const range = cellRange(node.getAttribute('ref') ?? '')
  return children(node, NS.sheet, 'filterColumn').map(column => {
    const filters = children(column, NS.sheet, 'filters')[0]
    if (!filters || children(column, NS.sheet, '*').some(child => child.localName !== 'filters') || children(filters, NS.sheet, '*').some(child => child.localName !== 'filter')) throw new Error('已有筛选包含自定义或日期条件，当前不能可靠改写。')
    const values = children(filters, NS.sheet, 'filter').map(filter => filter.getAttribute('val') ?? '')
    if (filters.getAttribute('blank') === '1') values.push('')
    return { column: range.first.column + Number(column.getAttribute('colId')), values }
  })
}
function filterRows(pkg: OfficePackage, sheet: Sheet, range: ReturnType<typeof cellRange>, filters: { column: number; values: string[] }[]): Set<number> {
  const cells = new Map(descendants(sheet.xml, NS.sheet, 'c').map(cell => [cell.getAttribute('r'), cell])), strings = sharedStrings(pkg), hidden = new Set<number>()
  const accepted = filters.map(filter => ({ prefix: columnLabel(filter.column), values: new Set(filter.values) }))
  for (let row = range.first.row + 1; row <= range.last.row; row++) {
    if (accepted.some(filter => { const cell = cells.get(filter.prefix + row); return !filter.values.has(String(cell ? cellScalar(cell, strings) ?? '' : '')) })) hidden.add(row)
  }
  return hidden
}
export function xlsxFilterState(sheet: Sheet) {
  const extList = children(sheet.xml.documentElement, NS.sheet, 'extLst')[0], stateExt = extList && children(extList, NS.sheet, 'ext').find(node => node.getAttribute('uri') === filterStateURI)
  const state = stateExt && children(stateExt, filterStateNS, 'filterState')[0]
  return { extList, stateExt, state }
}
// Editing a criterion cell does not reapply a filter. SUBTOTAL and clear must
// use the rows actually filtered out, including rows also hidden by hand.
function appliedFilter(pkg: OfficePackage, sheet: Sheet, filter: Element, state: Element | undefined, hidden: Set<number>) {
  const range = checkedRange(filter.getAttribute('ref') ?? ''), filters = sheetFilters(filter)
  const rows = (name: string) => new Set((state?.getAttribute(name) ?? '').split(' ').filter(Boolean).map(Number))
  const manual = rows('hiddenRows')
  const filtered = state?.hasAttribute('filteredRows') ? rows('filteredRows') : filterRows(pkg, sheet, range, filters)
  if (state) {
    if (state.getAttribute('ref') !== range.ref) throw new Error('筛选范围已经变化，请重新检查后操作。')
    for (let row = range.first.row + 1; row <= range.last.row; row++)
      if (hidden.has(row) !== (manual.has(row) || filtered.has(row))) throw new Error('筛选中的行可见性已被其他操作修改，请先处理筛选冲突。')
  }
  return { range, filters, manual, filtered }
}
function setAutoFilter(pkg: OfficePackage, sheet: Sheet, edit: Extract<XlsxEdit, { type: 'autoFilter' }>) {
  assertSheetOperation(sheet, 'autoFilter')
  const root = sheet.xml.documentElement, old = children(root, NS.sheet, 'autoFilter')[0]
  const { extList, stateExt, state } = xlsxFilterState(sheet)
  const rows = descendants(sheet.xml, NS.sheet, 'row'), isHidden = (row: Element) => ['1', 'true', 'on'].includes(row.getAttribute('hidden') ?? '')
  const byIndex = new Map(rows.map(row => [Number(row.getAttribute('r')), row]))
  const previous = old && appliedFilter(pkg, sheet, old, state, new Set(rows.filter(isHidden).map(row => Number(row.getAttribute('r')))))
  const oldRange = previous?.range
  if (oldRange && !state && rows.some(row => { const index = Number(row.getAttribute('r')); return index > oldRange.first.row && index <= oldRange.last.row && isHidden(row) })) throw new Error('已有筛选包含无法区分的手动隐藏行；请先在原软件清除筛选，再设置新的筛选。')
  const range = edit.range === null ? undefined : checkedRange(edit.range)
  if ((edit.column === undefined) !== (edit.values === undefined)) throw new Error('筛选条件需要同时提供列和允许值。')
  if (range && edit.column !== undefined && (edit.column < range.first.column || edit.column > range.last.column)) throw new Error('筛选列必须位于筛选范围内。')
  // Restore only rows whose previous visibility is explicitly recorded in this
  // worksheet extension; never guess whether an imported hidden row was manual.
  if (previous) for (let row = previous.range.first.row + 1; row <= previous.range.last.row; row++) {
    const target = byIndex.get(row)
    if (target) { if (previous.manual.has(row)) target.setAttribute('hidden', '1'); else target.removeAttribute('hidden') }
  }
  if (old) root.removeChild(old)
  if (stateExt) extList!.removeChild(stateExt)
  if (extList && !children(extList, NS.sheet, '*').length) root.removeChild(extList)
  let properties = children(root, NS.sheet, 'sheetPr')[0]
  if (!range) { properties?.removeAttribute('filterMode'); return }
  const baseline = new Set(rows.filter(row => isHidden(row) && Number(row.getAttribute('r')) > range.first.row && Number(row.getAttribute('r')) <= range.last.row).map(row => Number(row.getAttribute('r'))))
  const filters = previous?.range.ref === range.ref ? previous.filters.filter(filter => filter.column !== edit.column) : []
  if (edit.column !== undefined) filters.push({ column: edit.column, values: [...new Set(edit.values!)] })
  const node = element(sheet.xml, 'autoFilter'); node.setAttribute('ref', range.ref)
  for (const filter of filters) {
    const column = element(sheet.xml, 'filterColumn'); column.setAttribute('colId', String(filter.column - range.first.column))
    const list = element(sheet.xml, 'filters'); if (filter.values.includes('')) list.setAttribute('blank', '1')
    for (const value of filter.values.filter(Boolean)) { const item = element(sheet.xml, 'filter'); item.setAttribute('val', value); list.appendChild(item) }
    column.appendChild(list); node.appendChild(column)
  }
  const following = ['sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst']
  root.insertBefore(node, children(root, NS.sheet, '*').find(child => following.includes(child.localName)) ?? null)
  const filtered = filterRows(pkg, sheet, range, filters)
  const writer = xlsxCellWriter(sheet)
  for (const row of filtered) writer.rowAt(row).setAttribute('hidden', '1')
  if (!properties) { properties = element(sheet.xml, 'sheetPr'); root.insertBefore(properties, root.firstChild) }
  if (filters.length) properties.setAttribute('filterMode', '1'); else properties.removeAttribute('filterMode')
  let extensions = children(root, NS.sheet, 'extLst')[0]
  if (!extensions) { extensions = element(sheet.xml, 'extLst'); root.appendChild(extensions) }
  const extension = element(sheet.xml, 'ext'); extension.setAttribute('uri', filterStateURI)
  const metadata = sheet.xml.createElementNS(filterStateNS, 'gl:filterState'); metadata.setAttribute('ref', range.ref); metadata.setAttribute('hiddenRows', [...baseline].join(' '))
  metadata.setAttribute('filteredRows', [...filtered].join(' '))
  extension.appendChild(metadata); extensions.appendChild(extension)
}

function changeSheetAxis(pkg: OfficePackage, sheet: Sheet, change: XlsxAxisChange) {
  assertSheetOperation(sheet, `${change.deleting ? 'delete' : 'insert'}${change.axis === 'row' ? 'Rows' : 'Columns'}`)
  const limit = change.axis === 'row' ? 1048576 : 16384
  if (change.index + change.count - 1 > limit) throw new Error('行列操作超出工作表边界。')
  if (['autoFilter', 'tableParts', 'conditionalFormatting', 'hyperlinks', 'drawing', 'legacyDrawing', 'oleObjects', 'controls', 'rowBreaks', 'colBreaks', 'extLst'].some(name => descendants(sheet.xml, NS.sheet, name).length) ||
    Object.keys(pkg.parts).some(part => /^xl\/(?:charts|drawings|tables|pivotTables|pivotCache|externalLinks|comments|threadedComments)\//.test(part) || /^xl\/comments\d*\.xml$/.test(part)))
    throw new Error('工作簿包含筛选、表格、对象或区域规则依赖，当前不能安全插入或删除行列。')
  const allSheets = sheets(pkg), formulas: { part: string; node: Element; value: string }[] = []
  for (const owner of allSheets) for (const formula of descendants(owner.xml, NS.sheet, 'f')) {
    if (formula.hasAttribute('t') && formula.getAttribute('t') !== 'normal' || formula.hasAttribute('ref')) throw new Error('共享或数组公式需要整组维护，当前不能安全插入或删除行列。')
    formulas.push({ part: owner.part, node: formula, value: shiftFormulaReferences(formula.textContent ?? '', owner.name, change) })
  }
  for (const node of descendants(pkg.xml(pkg.main()), NS.sheet, 'definedName')) {
    const owner = node.hasAttribute('localSheetId') ? allSheets[Number(node.getAttribute('localSheetId'))]?.name : undefined
    formulas.push({ part: pkg.main(), node, value: shiftFormulaReferences(node.textContent ?? '', owner, change) })
  }
  const sourceCells = descendants(sheet.xml, NS.sheet, 'c')
  if (!change.deleting && sourceCells.some(cell => { const point = address(cell.getAttribute('r') ?? ''); return point[change.axis] >= change.index && point[change.axis] + change.count > limit })) throw new Error('插入会把现有单元格移出工作表边界，请先移动末尾数据。')
  const rowNodes = change.axis === 'row' ? descendants(sheet.xml, NS.sheet, 'row') : []
  if (!change.deleting && rowNodes.some(row => { const index = Number(row.getAttribute('r')); return index >= change.index && index + change.count > limit })) throw new Error('插入会把现有行属性移出工作表边界。')
  shiftXlsxValidations(sheet, change)
  for (const value of formulas) if (value.node.textContent !== value.value) { value.node.textContent = value.value; pkg.write(value.part) }
  if (change.axis === 'row') {
    for (const row of rowNodes) {
      const index = Number(row.getAttribute('r')), next = shiftAxisInterval(index, index, change)
      if (!next) row.parentNode!.removeChild(row)
      else { if (next[0] > limit) throw new Error('插入会把现有行属性移出工作表边界。'); row.setAttribute('r', String(next[0])) }
    }
  }
  for (const cell of sourceCells) {
    if (change.axis === 'row' && !cell.parentNode?.parentNode) continue
    const next = shiftA1Range(cell.getAttribute('r') ?? '', change)
    if (next === '#REF!') cell.parentNode?.removeChild(cell)
    else cell.setAttribute('r', next)
  }
  if (change.axis === 'column') for (const col of descendants(sheet.xml, NS.sheet, 'col')) {
    const next = shiftAxisInterval(Number(col.getAttribute('min')), Number(col.getAttribute('max')), change)
    if (!next || next[0] > limit) col.parentNode!.removeChild(col)
    else { col.setAttribute('min', String(next[0])); col.setAttribute('max', String(Math.min(limit, next[1]))) }
  }
  for (const row of descendants(sheet.xml, NS.sheet, 'row')) if (row.hasAttribute('spans')) {
    const columns = children(row, NS.sheet, 'c').map(cell => address(cell.getAttribute('r') ?? '').column)
    if (columns.length) row.setAttribute('spans', `${Math.min(...columns)}:${Math.max(...columns)}`); else row.removeAttribute('spans')
  }
  for (const merge of descendants(sheet.xml, NS.sheet, 'mergeCell')) {
    const next = shiftA1Range(merge.getAttribute('ref') ?? '', change)
    if (next === '#REF!') merge.parentNode!.removeChild(merge); else merge.setAttribute('ref', next)
  }
  const mergeList = children(sheet.xml.documentElement, NS.sheet, 'mergeCells')[0]
  if (mergeList) { const count = children(mergeList, NS.sheet, 'mergeCell').length; if (count) mergeList.setAttribute('count', String(count)); else mergeList.parentNode!.removeChild(mergeList) }
  const viewAddress = (value: string) => { const next = shiftA1Range(value, change); if (next !== '#REF!') return next; const previous = address(value.replaceAll('$', '').split(':')[0]); previous[change.axis] = Math.min(change.index, limit); return columnLabel(previous.column) + previous.row }
  for (const node of [...descendants(sheet.xml, NS.sheet, 'pane'), ...descendants(sheet.xml, NS.sheet, 'selection')]) {
    for (const attribute of ['topLeftCell', 'activeCell']) if (node.hasAttribute(attribute)) node.setAttribute(attribute, viewAddress(node.getAttribute(attribute)!))
    if (node.hasAttribute('sqref')) node.setAttribute('sqref', node.getAttribute('sqref')!.split(/\s+/).map(viewAddress).join(' '))
    if (node.localName === 'pane' && ['frozen', 'frozenSplit'].includes(node.getAttribute('state') ?? '')) {
      const attribute = change.axis === 'row' ? 'ySplit' : 'xSplit', count = Number(node.getAttribute(attribute))
      if (count > 0) { const next = shiftAxisInterval(1, count, change); if (next) node.setAttribute(attribute, String(next[1])); else node.removeAttribute(attribute) }
    }
  }
  updateDimension(sheet); pkg.write(sheet.part)
}

/** Compile a run of ordinary cell writes against the current sheet. A run may
 * add regular formulas, but cannot create/delete merged or shared ranges. */
function editCells(pkg: OfficePackage, sheet: Sheet, edits: readonly Extract<XlsxEdit, { cell: string }>[]) {
  const writer = xlsxCellWriter(sheet)
  const timeStyles = new Map<string, string>()
  const groups = descendants(sheet.xml, NS.sheet, 'f').flatMap(node => {
    const ref = node.getAttribute('ref')
    return ref ? [cellRange(ref.replaceAll('$', ''))] : []
  })
  const merges = descendants(sheet.xml, NS.sheet, 'mergeCell').map(node => cellRange((node.getAttribute('ref') ?? '').replaceAll('$', '')))
  for (const edit of edits) {
    const point = address(edit.cell)
    const contains = (area: ReturnType<typeof cellRange>) => point.row >= area.first.row && point.row <= area.last.row && point.column >= area.first.column && point.column <= area.last.column
    const cell = writer.at(point.name)
    const formulas = children(cell, NS.sheet, 'f')
    if (formulas.some(formula => formula.hasAttribute('t') && formula.getAttribute('t') !== 'normal') || groups.some(contains))
      throw new Error(`目标位于共享或数组公式区域，须保持整组公式语义，不能单格改写：${edit.sheet}!${edit.cell}`)
    const merge = merges.find(contains)
    if (merge && (merge.first.row !== point.row || merge.first.column !== point.column)) throw new Error('合并单元格请修改左上角主单元格')
    // Repeated fills can leave every calculation input unchanged. Keep this cell's cached result and type.
    if (formulas.length && isFormula(edit.value) && formulas[0].textContent === normalizeFormula(edit.value.formula)) continue
    clearCellValue(cell, true)
    if (isFormula(edit.value)) cell.appendChild(element(sheet.xml, 'f', normalizeFormula(edit.value.formula)))
    else if (isXlsxTime(edit.value)) {
      writeScalar(cell, xlsxTimeSerial(edit.value.time))
      // Preserve explicit formats. Give general cells a clock format, reusing
      // the existing style compiler so fills, borders and fonts remain intact.
      const style = cell.getAttribute('s') || '0'
      if (!timeStyles.has(style)) {
        const part = xlsxStylePart(pkg)
        const formats = part && children(pkg.xml(part).documentElement, NS.sheet, 'cellXfs')[0]
        const current = formats && children(formats, NS.sheet, 'xf')[Number(style)]
        if (current && !Number(current.getAttribute('numFmtId')))
          applyRangeStyle(pkg, sheet, { type: 'rangeStyle', sheet: sheet.name, range: point.name, style: { numberFormat: xlsxTimeFormat } })
        timeStyles.set(style, cell.getAttribute('s') || '0')
      }
      const nextStyle = timeStyles.get(style)!
      if (nextStyle !== style) cell.setAttribute('s', nextStyle)
    } else writeScalar(cell, edit.value)
  }
  updateDimension(sheet)
}

export function editXlsx(pkg: OfficePackage, request: Omit<OfficeRequest<'xlsx', 'edit'>, 'edits'> & { edits: XlsxPrimitiveEdit[] },
  deletedSheetIds = new Set<number>(), workbookMoves?: WorkbookStructureEdit[]) {
  for (let index = 0; index < request.edits.length; index++) {
    const edit = request.edits[index]
    // Capture structure and computed permutations in their actual execution order.
    if (workbookMoves && isWorkbookStructureCommand(edit)) workbookMoves.push(edit)
    const allSheets = sheets(pkg)
    if ('type' in edit) {
      if (edit.type === 'rangeTransfer') { transferXlsxRange(pkg, edit); continue }
      if (edit.type === 'chartAdd') {
        const sheet = allSheets.find(value => value.name === edit.sheet)
        if (!sheet) throw new Error(`Excel 工作表不存在：${edit.sheet}`)
        assertSheetOperation(sheet, 'objects')
        const strings = sharedStrings(pkg)
        addXlsxChart(pkg, sheet, allSheets, edit, cell => cellScalar(cell, strings))
        continue
      }
      if (edit.type === 'dataValidation' || edit.type === 'conditionalFormat') {
        const sheet = allSheets.find(value => value.name === edit.sheet)
        if (!sheet) throw new Error(`Excel 工作表不存在：${edit.sheet}`)
        editXlsxRules(pkg, sheet, edit); continue
      }
      if (edit.type === 'insertRows' || edit.type === 'deleteRows' || edit.type === 'insertColumns' || edit.type === 'deleteColumns') {
        const sheet = allSheets.find(value => value.name === edit.sheet)
        if (!sheet) throw new Error(`Excel 工作表不存在：${edit.sheet}`)
        changeSheetAxis(pkg, sheet, xlsxAxisChange(edit)); continue
      }
      if (edit.type === 'columnWidth' || edit.type === 'columnHidden' || edit.type === 'rowHeight' || edit.type === 'rowHidden' || edit.type === 'mergeCells' || edit.type === 'unmergeCells' || edit.type === 'rangeStyle' || edit.type === 'sortRange' || edit.type === 'autoFilter') {
        const sheet = allSheets.find(value => value.name === edit.sheet)
        if (!sheet) throw new Error(`Excel 工作表不存在：${edit.sheet}`)
        if (edit.type === 'columnWidth') setColumnProperties(sheet, edit.column, { width: String(edit.width) })
        if (edit.type === 'columnHidden') setColumnProperties(sheet, edit.column, { hidden: edit.hidden ? '1' : '0' })
        if (edit.type === 'rowHeight' || edit.type === 'rowHidden') {
          assertSheetOperation(sheet, 'formatRows')
          if (edit.type === 'rowHidden') { const filter = children(sheet.xml.documentElement, NS.sheet, 'autoFilter')[0]; if (filter && includesCell(filter.getAttribute('ref') ?? '', columnLabel(cellRange(filter.getAttribute('ref') ?? '').first.column) + edit.row)) throw new Error('请先清除筛选，再手动隐藏或显示筛选区域中的行。') }
          const row = rowAt(sheet, edit.row)
          if (edit.type === 'rowHidden') row.setAttribute('hidden', edit.hidden ? '1' : '0')
          else if (edit.height === 'auto') { row.removeAttribute('ht'); row.removeAttribute('customHeight') }
          else { row.setAttribute('ht', String(edit.height)); row.setAttribute('customHeight', '1') }
        }
        if (edit.type === 'mergeCells' || edit.type === 'unmergeCells') mergeCells(sheet, edit.range, edit.type === 'mergeCells')
        if (edit.type === 'rangeStyle') applyRangeStyle(pkg, sheet, edit)
        if (edit.type === 'sortRange') sortCells(pkg, sheet, edit, workbookMoves)
        if (edit.type === 'autoFilter') setAutoFilter(pkg, sheet, edit)
        pkg.write(sheet.part); continue
      }
      assertWorkbookStructureEditable(pkg)
      if (edit.type === 'sheetAdd') { addSheet(pkg, edit.name, deletedSheetIds); continue }
      const sheet = allSheets.find(value => value.name === edit.sheet)
      if (!sheet) throw new Error(`Excel 工作表不存在：${edit.sheet}`)
      if (edit.type === 'sheetRename') {
        validateSheetName(allSheets, edit.name, sheet.name)
        if (sheet.name !== edit.name) prepareSheetReferences(pkg, sheet, edit)
        sheet.node.setAttribute('name', edit.name)
      } else if (edit.type === 'sheetMove') {
        if (edit.index < 0 || edit.index >= allSheets.length) throw new Error('工作表排序位置超出范围。')
        // Reversing 3-D endpoints can require rewriting the reference itself.
        // Preserve the original formula by refusing moves we cannot maintain.
        prepareSheetReferences(pkg, sheet, edit)
        const container = sheet.node.parentNode!, remaining = allSheets.filter(value => value !== sheet)
        container.removeChild(sheet.node); container.insertBefore(sheet.node, remaining[edit.index]?.node ?? null)
        remapSheetPositions(pkg, allSheets, sheets(pkg))
      } else if (edit.type === 'sheetDelete') {
        if (allSheets.length <= 1 || (!sheet.state && allSheets.filter(value => !value.state).length <= 1)) throw new Error('工作簿必须保留至少一张可见工作表。')
        prepareSheetReferences(pkg, sheet, edit)
        deletedSheetIds.add(Number(sheet.sheetId))
        const id = sheet.node.getAttributeNS(NS.officeRelationship, 'id')
        sheet.node.parentNode?.removeChild(sheet.node)
        const relationsName = relationPart(pkg.main()), relations = pkg.xml(relationsName)
        for (const relation of descendants(relations, NS.relationship, 'Relationship')) if (relation.getAttribute('Id') === id) relation.parentNode?.removeChild(relation)
        pkg.write(relationsName)
        const types = pkg.xml('[Content_Types].xml')
        for (const type of Array.from(types.documentElement.childNodes)) if (type.nodeType === 1 && (type as Element).getAttribute('PartName') === '/' + sheet.part) type.parentNode?.removeChild(type)
        pkg.write('[Content_Types].xml'); pkg.remove(sheet.part)
        const sheetRelations = relationPart(sheet.part); if (pkg.parts[sheetRelations]) pkg.remove(sheetRelations)
        remapSheetPositions(pkg, allSheets, sheets(pkg), sheet)
      }
      pkg.write(pkg.main()); continue
    }
    const sheet = allSheets.find(value => value.name === edit.sheet)
    if (!sheet) throw new Error(`Excel 工作表不存在：${edit.sheet}`)
    const batch = [edit]
    while (index + 1 < request.edits.length) {
      const next = request.edits[index + 1]
      if (!('cell' in next) || next.sheet !== sheet.name) break
      batch.push(next)
      index++
    }
    editCells(pkg, sheet, batch)
    pkg.write(sheet.part)
  }
}

function removeCalculationChain(pkg: OfficePackage) {
  const main = pkg.main()
  const relationPart = path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels')
  if (!pkg.parts[relationPart]) return
  for (const relation of descendants(pkg.xml(relationPart), NS.relationship, 'Relationship').filter(node => node.getAttribute('Type')?.endsWith('/calcChain'))) {
    const part = pkg.relationships(main).get(relation.getAttribute('Id') ?? '')
    relation.parentNode?.removeChild(relation); pkg.write(relationPart)
    if (part) {
      pkg.remove(part)
      const types = pkg.xml('[Content_Types].xml')
      for (const node of Array.from(types.documentElement.childNodes)) if (node.nodeType === 1 && (node as Element).getAttribute('PartName') === '/' + part) node.parentNode?.removeChild(node)
      pkg.write('[Content_Types].xml')
    }
  }
}

/** Build the in-memory model without carrying over any cached formula results. */
export function projectXlsxCalculation(pkg: OfficePackage) {
  const allSheets = sheets(pkg), strings = sharedStrings(pkg)
  const workbook = pkg.xml(pkg.main())
  const date1904 = ['1', 'true', 'on'].includes(children(workbook.documentElement, NS.sheet, 'workbookPr')[0]?.getAttribute('date1904') ?? '')
  const model: XlsxCalculationSheet[] = []
  const formulas: Array<{ sheet: Sheet; cell: Element; ref: string; key: string }> = []
  const diagnostics: OfficeDiagnostic[] = []
  for (const sheet of allSheets) {
    const calcSheet: XlsxCalculationSheet = { id: sheet.part, name: sheet.name, cells: [],
      hiddenRows: descendants(sheet.xml, NS.sheet, 'row').filter(node => ['1', 'true', 'on'].includes(node.getAttribute('hidden') ?? '')).map(node => Number(node.getAttribute('r'))) }
    const autoFilter = children(sheet.xml.documentElement, NS.sheet, 'autoFilter')[0]
    if (autoFilter) {
      try { calcSheet.filteredRows = [...appliedFilter(pkg, sheet, autoFilter, xlsxFilterState(sheet).state, new Set(calcSheet.hiddenRows)).filtered] }
      catch { calcSheet.visibilityUnsupported = true }
    }
    if (descendants(sheet.xml, NS.sheet, 'tableParts').length) calcSheet.visibilityUnsupported = true
    model.push(calcSheet)
    const readFormula = xlsxFormulaReader(sheet.xml)
    for (const cell of descendants(sheet.xml, NS.sheet, 'c')) {
      const ref = cell.getAttribute('r') ?? '', point = address(ref)
      let value = cellScalar(cell, strings)
      if (cell.getAttribute('t') === 'd' && typeof value === 'string') {
        const date = Date.parse(value)
        if (!Number.isFinite(date)) diagnostics.push({ code: 'formula-date-not-supported', location: `${sheet.name}!${ref}`, message: '保留原日期：该日期值不能可靠投影到 Excel 日期系统。' })
        else value = date1904 ? (date - Date.UTC(1904, 0, 1)) / 86400000
          : (date - Date.UTC(1899, 11, 31)) / 86400000 + (date >= Date.UTC(1900, 2, 1) ? 1 : 0)
      }
      const formula = children(cell, NS.sheet, 'f')[0]
      const expression = formula && readFormula(formula, point)
      if (formula) {
        formulas.push({ sheet, cell, ref, key: `${sheet.part}:${point.row}:${point.column}` })
        if (!expression)
          diagnostics.push({ code: 'formula-not-supported', location: `${sheet.name}!${ref}`, message: '保留原公式：当前计算路径不能安全展开共享、数组或空公式。' })
      }
      calcSheet.cells.push({ row: point.row, column: point.column, value: formula ? null : value,
        ...(formula ? { formula: expression ?? '' } : {}), ...(cell.getAttribute('t') === 'e' ? { error: true } : {}) })
    }
  }
  const names = descendants(workbook, NS.sheet, 'definedName').map(node => {
    const owner = node.hasAttribute('localSheetId') ? allSheets[Number(node.getAttribute('localSheetId'))] : undefined
    if (node.hasAttribute('localSheetId') && !owner) diagnostics.push({ code: 'formula-name-not-supported', message: `名称 ${node.getAttribute('name')} 的工作表范围无效。` })
    return { name: node.getAttribute('name') ?? '', formula: node.textContent ?? '', ...(owner ? { sheetId: owner.part } : {}) }
  })
  const settings = children(workbook.documentElement, NS.sheet, 'calcPr')[0]
  if (formulas.length && ['0', 'false', 'off'].includes(settings?.getAttribute('fullPrecision') ?? '')) diagnostics.push({ code: 'formula-precision-not-supported', message: '保留原公式：该工作簿要求按显示精度计算，当前计算路径不能完整复现该设置。' })
  if (formulas.length && ['1', 'true', 'on'].includes(settings?.getAttribute('iterate') ?? '')) diagnostics.push({ code: 'formula-iteration-not-supported', message: '保留原公式：该工作簿启用了迭代计算，当前计算路径不能完整复现其迭代次数与收敛设置。' })
  return { allSheets, formulas, diagnostics, input: { sheets: model, names, date1904 } }
}

export async function recalculateXlsx(pkg: OfficePackage, creation?: OfficeRequest<'xlsx', 'create'>,
  purpose: 'edit' | 'delivery' = 'edit',
  cacheCheck?: Required<Pick<EmbeddedWorkbookResult, 'cacheMismatches' | 'formulaInputs' | 'definedNames'>>
): Promise<{ calculation: OfficeCalculation; diagnostics: OfficeDiagnostic[]; deliveryBytes?: Uint8Array }> {
  const { allSheets, formulas, diagnostics, input } = projectXlsxCalculation(pkg)
  const cacheMismatches = cacheCheck?.cacheMismatches
  if (cacheCheck && input.names.length) {
    const sheets = new Map(input.sheets.map(sheet => [sheet.id, sheet.name]))
    for (const { sheetId, name, formula } of input.names) {
      if (/^_xlnm\./i.test(name)) continue
      const scope = sheetId ? sheets.get(sheetId) : ''
      cacheCheck.definedNames.set((scope + '!' + name).toUpperCase(), formula)
    }
  }
  let results = new Map<string, { value: string | number | boolean; error: boolean }>()
  if (!diagnostics.length && formulas.length) {
    try {
      const result = await calculateXlsxHeadless(input, { formulaInputs: cacheCheck?.formulaInputs })
      diagnostics.push(...result.issues)
      results = new Map(result.cells.map(cell => [`${cell.sheetId}:${cell.row}:${cell.column}`, cell]))
    } catch (error) {
      diagnostics.push({ code: 'formula-calculation-incomplete', message: error instanceof Error ? error.message : String(error) })
    }
  }
  const complete = diagnostics.length === 0 && formulas.every(formula => results.has(formula.key))
  const values: OfficeCalculation['values'] = []
  const delivery = purpose === 'delivery'
  const strings = delivery || cacheMismatches && formulas.length ? sharedStrings(pkg) : []
  for (const { sheet, cell, ref, key } of formulas) {
    const result = results.get(key)
    if (result) {
      const { value, error } = result
      values.push({ sheet: sheet.name, cell: ref, value, ...(error ? { error: true } : {}) })
      if (cacheMismatches && !error) {
        const cached = cellScalar(cell, strings)
        if (cached != null && (cached !== value || cell.getAttribute('t') === 'e'))
          cacheMismatches.push({ sheet: sheet.name, cell: ref })
      }
      if (delivery && cellScalar(cell, strings) === value && (cell.getAttribute('t') === 'e') === error) continue
    } else if (delivery) continue
    clearCellValue(cell, false)
    if (result) writeScalar(cell, result.value, true, result.error)
    pkg.write(sheet.part)
  }
  if (delivery) {
    // Preserve calculation settings, formula groups and any unsupported caches
    // in the copy. Never let an unverified cache supply a new live reference.
    const deliveryBytes = pkg.changed.size ? pkg.save() : undefined
    if (!complete) for (const { cell, key } of formulas) if (!results.has(key)) clearCellValue(cell, false)
    return { calculation: { engine: 'univer', status: complete ? 'complete' : 'partial', values }, diagnostics, deliveryBytes }
  }
  if (!complete) {
    const pending = formulas.filter(item => !results.has(item.key))
    const examples = pending.slice(0, 4).map(item => item.sheet.name + '!' + item.ref).join('、')
    diagnostics.push({ code: 'formula-caches-cleared', message: '修改与原公式已保留。' +
      (examples ? examples + (pending.length > 4 ? ' 等 ' + pending.length + ' 格' : '') + ' 待更新，' : '') +
      '仅清除未能重算的公式缓存，请在兼容 Office 软件中更新。' })
  }
  // Only the creator owns automatic sizing. Later recalculation must respect manual dimensions.
  if (creation && complete && formulas.length) {
    for (const [index, sheet] of allSheets.entries()) {
      const input = creation.sheets[index]
      const measured = sizeXlsxSheet(input, creationLayout, (row, column) => results.get(`${sheet.part}:${row}:${column}`)?.value)
      if (!measured.hasFormulas) continue
      const columns = descendants(sheet.xml, NS.sheet, 'col')
      for (const [column, width] of measured.widths) {
        const current = columns.find(node => Number(node.getAttribute('min')) <= column && Number(node.getAttribute('max')) >= column)
        if (Number(current?.getAttribute('width')) !== width) setColumnProperties(sheet, column, { width: String(width) })
      }
      for (const row of descendants(sheet.xml, NS.sheet, 'row')) {
        const height = measured.heights.get(Number(row.getAttribute('r')))
        if (height) { row.setAttribute('ht', String(height)); row.setAttribute('customHeight', '1') }
      }
      for (const cell of measured.wrap) {
        if (cell.role || !isFormula(input.rows[cell.row - 1][cell.column - 1])) continue
        applyRangeStyle(pkg, sheet, { type: 'rangeStyle', sheet: sheet.name, range: columnLabel(cell.column) + cell.row, style: { wrapText: true } })
      }
      children(sheet.xml.documentElement, NS.sheet, 'pageSetup')[0]?.setAttribute('orientation', measured.orientation)
      pkg.write(sheet.part)
    }
  }
  removeCalculationChain(pkg)
  const main = pkg.main(); const root = pkg.xml(main).documentElement
  let calc = children(root, NS.sheet, 'calcPr')[0]
  if (!calc) { calc = element(root.ownerDocument, 'calcPr'); root.appendChild(calc) }
  calc.setAttribute('calcMode', 'auto'); calc.setAttribute('fullCalcOnLoad', '1'); calc.setAttribute('forceFullCalc', '1'); pkg.write(main)
  return { calculation: { engine: 'univer', status: complete ? 'complete' : 'partial', values }, diagnostics }
}

export function basicNumberDisplay(value: number, code: string, date1904: boolean, formula: boolean): string | undefined {
  // Keep complex native format codes intact and show the raw value when the preview cannot represent them.
  if (isXlsxTimeFormat(code) && value >= 0) {
    // The minute is rounded for display only. Comparisons use the stored value.
    const minute = Math.round((value % 1) * 1440) % 1440
    return String(Math.floor(minute / 60)).padStart(code === 'hh:mm' ? 2 : 1, '0') + ':' + String(minute % 60).padStart(2, '0')
  }
  if (code.includes('"') && code.includes(';')) {
    // A three-section format may put the sign into a label and use a literal for zero.
    const sections = code.split(';')
    if (sections.length !== 3) return undefined
    const section = sections[value > 0 ? 0 : value < 0 ? 1 : 2]
    const literal = /^"([^"]*)"$/.exec(section)
    if (literal) return literal[1]
    const parts = /^(?:"([^"]*)")?((?:0|#,##0)(?:\.0{1,20})?%?)(?:"([^"]*)")?$/.exec(section)
    if (!parts) return undefined
    const number = basicNumberDisplay(Math.abs(value), parts[2], date1904, formula)
    return number === undefined ? undefined : (parts[1] ?? '') + number + (parts[3] ?? '')
  }
  if (['yyyy-mm-dd', 'mm-dd-yy', 'm/d/yy', 'yyyy/m/d'].includes(code)) {
    const serial = Math.floor(value)
    if (!date1904 && serial === 60) return '1900-02-29'
    const date = new Date((date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)) + (serial - (!date1904 && serial >= 60 ? 1 : 0)) * 86400000)
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : undefined
  }
  return xlsxNumberDisplay(value, code, formula)
}

// Time-only formats and elapsed durations do not use the workbook's date epoch.
function calendarFormat(id: number, code?: string | null) {
  if (id < 164) return [14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 36, 50, 51, 54, 57, 58, 71, 72, 73, 74, 77, 81].includes(id)
  if (!code) return false
  const { numfmt } = require('@univerjs/core') as typeof import('@univerjs/core')
  const type = numfmt.getFormatInfo(code).type
  return type === 'date' || type === 'datetime'
}

export function inspectXlsx(pkg: OfficePackage): Extract<OfficeContentInspection, { format: 'xlsx' }> {
  const items = stringItems(pkg), strings = items.map(value => textOf(value, NS.sheet))
  const workbookSheets = sheets(pkg)
  const styles = xlsxStylePart(pkg)
  const styleRoot = styles && pkg.parts[styles] ? pkg.xml(styles).documentElement : undefined
  const formats = styleRoot && children(styleRoot, NS.sheet, 'cellXfs')[0]
  const numberFormats = new Map<string | null, string | null>([['1', '0'], ['2', '0.00'], ['3', '#,##0'], ['4', '#,##0.00'], ['9', '0%'], ['10', '0.00%'], ['14', 'mm-dd-yy'], ['20', xlsxTimeFormat], ['49', '@'],
    ...(styleRoot ? descendants(styleRoot, NS.sheet, 'numFmt').map(node => [node.getAttribute('numFmtId'), node.getAttribute('formatCode')] as [string | null, string | null]) : [])])
  const styleCodes = formats ? children(formats, NS.sheet, 'xf').map(node => numberFormats.get(node.getAttribute('numFmtId'))) : []
  const xfs = formats ? children(formats, NS.sheet, 'xf') : []
  const fontList = styleRoot && children(styleRoot, NS.sheet, 'fonts')[0], fillList = styleRoot && children(styleRoot, NS.sheet, 'fills')[0]
  const fonts = fontList ? children(fontList, NS.sheet, 'font') : [], fills = fillList ? children(fillList, NS.sheet, 'fill') : []
  const borderList = styleRoot && children(styleRoot, NS.sheet, 'borders')[0], borders = borderList ? children(borderList, NS.sheet, 'border') : []
  const date1904 = ['1', 'true', 'on'].includes(children(pkg.xml(pkg.main()).documentElement, NS.sheet, 'workbookPr')[0]?.getAttribute('date1904') ?? '')
  const dateSystem = date1904 ? 1904 as const : 1900 as const
  const calendars = xfs.map((xf, index) => calendarFormat(Number(xf.getAttribute('numFmtId') || 0), styleCodes[index]))
  let errorCount = 0
  const errorExamples: string[] = []
  const inspectedSheets = workbookSheets.map(sheet => { const rules = inspectXlsxRules(pkg, sheet)
    const charts = inspectXlsxCharts(pkg, sheet, workbookSheets, cell => cellScalar(cell, strings), cell => styleCodes[Number(cell.getAttribute('s') || 0)])
    const readFormula = xlsxFormulaReader(sheet.xml)
    return { name: sheet.name, part: sheet.part, sheetId: sheet.sheetId,
    ...(sheet.state ? { state: sheet.state } : {}),
    ...(charts.length ? { charts } : {}),
    ...(rules.dataValidations.length ? { dataValidations: rules.dataValidations } : {}), ...(rules.conditionalFormats.length ? { conditionalFormats: rules.conditionalFormats } : {}),
    columnWidths: descendants(sheet.xml, NS.sheet, 'col').filter(node => node.hasAttribute('width')).map(node => ({ min: Number(node.getAttribute('min')), max: Number(node.getAttribute('max')), width: Number(node.getAttribute('width')) })).filter(value => Number.isInteger(value.min) && Number.isInteger(value.max) && value.min >= 1 && value.max <= 16384 && value.max >= value.min && Number.isFinite(value.width) && value.width >= 0),
    mergedRanges: descendants(sheet.xml, NS.sheet, 'mergeCell').map(node => node.getAttribute('ref') ?? '').filter(Boolean),
    rowHeights: descendants(sheet.xml, NS.sheet, 'row').filter(node => node.hasAttribute('ht')).map(node => ({ row: Number(node.getAttribute('r')), height: Number(node.getAttribute('ht')) })).filter(value => Number.isInteger(value.row) && value.row > 0 && value.row <= 1048576 && Number.isFinite(value.height) && value.height >= 0),
    hiddenRows: descendants(sheet.xml, NS.sheet, 'row').filter(node => ['1', 'true', 'on'].includes(node.getAttribute('hidden') ?? '')).map(node => Number(node.getAttribute('r'))),
    hiddenColumns: descendants(sheet.xml, NS.sheet, 'col').filter(node => ['1', 'true', 'on'].includes(node.getAttribute('hidden') ?? '')).map(node => ({ min: Number(node.getAttribute('min')), max: Number(node.getAttribute('max')) })),
    ...(() => { const filter = children(sheet.xml.documentElement, NS.sheet, 'autoFilter')[0]; if (!filter) return {}; const range = filter.getAttribute('ref') ?? ''; try { return { autoFilter: { range, columns: sheetFilters(filter) } } } catch { return { autoFilter: { range, columns: [] } } } })(),
    cells: descendants(sheet.xml, NS.sheet, 'c').map(cell => {
    const formula = children(cell, NS.sheet, 'f')[0]
    const point = address(cell.getAttribute('r') ?? '')
    const styleId = Number(cell.getAttribute('s') || 0)
    const value = cellScalar(cell, strings), numberFormat = styleCodes[styleId], xf = xfs[styleId]
    const numberFormatId = xf ? Number(xf.getAttribute('numFmtId') || 0) : styleId === 0 && !xfs.length ? 0 : undefined
    const feedback = rules.dataValidations.filter(rule => xlsxRuleContains(rule.ranges, point.name)).map(rule => xlsxValidationFeedback(value, rule, !!formula && (!children(cell, NS.sheet, 'v').length || cell.getAttribute('t') === 'e')))
    const validation = feedback.find(value => value.state === 'invalid') ?? feedback.find(value => value.state === 'unsupported') ?? feedback[0]
    const conditionalStyle = xlsxConditionalStyle(value, rules.conditionalFormats, point.name)
    const display = typeof value === 'number' && numberFormat ? basicNumberDisplay(value, numberFormat, date1904, !!formula) : undefined
    const font = fonts[Number(xf?.getAttribute('fontId') || 0)], fill = fills[Number(xf?.getAttribute('fillId') || 0)]
    const bold = font && children(font, NS.sheet, 'b')[0], italic = font && children(font, NS.sheet, 'i')[0]
    const fontFamily = font && children(font, NS.sheet, 'name')[0]?.getAttribute('val'), fontSize = Number(font && children(font, NS.sheet, 'sz')[0]?.getAttribute('val'))
    const underline = font && children(font, NS.sheet, 'u')[0]
    const rgb = (node?: Element) => { const value = node?.getAttribute('rgb'); return value && /^[a-f\d]{6,8}$/i.test(value) ? '#' + value.slice(-6) : undefined }
    const color = font && rgb(children(font, NS.sheet, 'color')[0]), pattern = fill && children(fill, NS.sheet, 'patternFill')[0], background = pattern?.getAttribute('patternType') === 'solid' ? rgb(children(pattern, NS.sheet, 'fgColor')[0]) : undefined
    const alignment = xf && children(xf, NS.sheet, 'alignment')[0]
    const horizontal = alignment?.getAttribute('horizontal')
    const borderNode = borders[Number(xf?.getAttribute('borderId') || 0)]
    const border: Partial<Record<'left' | 'right' | 'top' | 'bottom', { style: string; color?: string }>> = {}
    for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
      const node = borderNode && children(borderNode, NS.sheet, edge)[0], line = node?.getAttribute('style')
      if (line && line !== 'none') { const color = rgb(children(node!, NS.sheet, 'color')[0]); border[edge] = { style: line, ...(color ? { color } : {}) } }
    }
    const style = { ...(bold ? { bold: !['0', 'false', 'off'].includes(bold.getAttribute('val') ?? '') } : {}), ...(italic ? { italic: !['0', 'false', 'off'].includes(italic.getAttribute('val') ?? '') } : {}), ...(color ? { color } : {}), ...(background ? { background } : {}),
      ...(fontFamily && fontFamily !== 'Calibri' ? { fontFamily } : {}), ...(Number.isFinite(fontSize) && fontSize > 0 && fontSize !== 11 ? { fontSize } : {}),
      ...(underline ? { underline: !['none', '0', 'false'].includes(underline.getAttribute('val') ?? '') } : {}), ...(Object.keys(border).length ? { border } : {}),
      ...(alignment?.hasAttribute('wrapText') ? { wrapText: ['1', 'true', 'on'].includes(alignment.getAttribute('wrapText') ?? '') } : {}),
      ...(horizontal && ['left', 'center', 'right'].includes(horizontal) ? { horizontal: horizontal as 'left' | 'center' | 'right' } : {}) }
    const kind = cell.getAttribute('t')
    // A successful calculation can return Excel errors. Text with the same spelling is still text.
    if (formula && kind === 'e' && value) {
      errorCount++
      if (errorExamples.length < 3) errorExamples.push(`${sheet.name}!${point.name} ${value}`)
    }
    const source = kind === 's' ? items[Number(children(cell, NS.sheet, 'v')[0]?.textContent)] : children(cell, NS.sheet, 'is')[0]
    const skipTextReplace = typeof value === 'string' && !formula &&
      (kind === 'd' || kind === 'e' || !!source && children(source, NS.sheet, '*').some(node => node.localName !== 't'))
    return { cell: cell.getAttribute('r') ?? '', value, ...(skipTextReplace ? { skipTextReplace: true as const } : {}), ...(formula ? { formula: editableFormula(readFormula(formula, point) ?? formula.textContent ?? '') } : {}),
      ...(validation ? { validation } : {}), ...(conditionalStyle ? { conditionalStyle } : {}),
      ...(numberFormat ? { numberFormat } : {}), ...(numberFormatId !== undefined && Number.isInteger(numberFormatId) && numberFormatId >= 0 ? { numberFormatId } : {}),
      ...(calendars[styleId] && { dateSystem }),
      ...(display !== undefined ? { display } : {}), ...(Object.keys(style).length ? { style } : {}) }
  }) } })
  return { format: 'xlsx', ...(errorCount ? { diagnostics: [{ code: 'formula-cache-errors',
    message: `当前公式缓存中有 ${errorCount} 个错误值（${errorExamples.join('、')}${errorCount > errorExamples.length ? '等' : ''}）。` }] } : {}),
    sheets: inspectedSheets }
}
