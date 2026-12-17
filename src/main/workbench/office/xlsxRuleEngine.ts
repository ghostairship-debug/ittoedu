import path from 'node:path'
import { strToU8 } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { UserFacingError } from '../../../shared/errors'
import { children, descendants, NS, type OfficePackage } from './officePackage'
import { address, cellScalar, sharedStrings, sheets, xlsxStylePart } from './xlsxContent'
import { xlsxBarBound } from '../../../shared/workbench/xlsxCreation'
import { shiftA1Range, type XlsxAxisChange } from '../../../shared/workbench/xlsxReferenceSyntax'
import { shiftEmbeddedWorkbookRef } from '../../../shared/workbench/embeddedWorkbook'
import { structuralWorkbookEdits } from '../../../shared/workbench/workbookStructure'
import type { OfficeEditContent } from '../../../shared/workbench/officeFiles'
import { xlsxConditionalFormatRuleSchema, xlsxDataValidationRuleSchema, xlsxRuleContains, xlsxRuleRange, xlsxValidationDescription, xlsxValidationFeedback,
  type XlsxConditionalFormatRule, type XlsxConditionalInspection, type XlsxDataValidationRule, type XlsxRuleEdit, type XlsxRuleScalar, type XlsxValidationInspection } from '../../../shared/workbench/xlsxRules'

type Sheet = ReturnType<typeof sheets>[number]
const enabled = (value: string | null | undefined) => ['1', 'true', 'on'].includes(value ?? '')
const numeric = (value: string | null | undefined) => value !== undefined && value !== null && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) && Number.isFinite(Number(value)) ? Number(value) : undefined
const element = (xml: Document, name: string, text?: string) => { const node = xml.createElementNS(NS.sheet, name); if (text !== undefined) node.textContent = text; return node }
const rgb = (value: string) => (value.length === 6 ? 'FF' + value : value).toUpperCase()
const color = (node?: Element) => { const value = node?.getAttribute('rgb'); return value && Array.from(node!.attributes).every(attribute => attribute.name === 'rgb') && /^(?:[a-f\d]{6}|[a-f\d]{8})$/i.test(value) ? value.toUpperCase() : undefined }
function ranges(node: Element) { return (node.getAttribute('sqref') ?? '').trim().split(/\s+/).filter(Boolean) }
function validRanges(values: string[]) { try { return !!values.length && values.every(value => !!xlsxRuleRange(value)) } catch { return false } }
function noUnknownChildren(node: Element, allowed: string[]) { return children(node, NS.sheet, '*').every(child => allowed.includes(child.localName)) && Array.from(node.childNodes).every(child => child.nodeType !== 1 || (child as Element).namespaceURI === NS.sheet) }
function knownAttributes(node: Element, allowed: string[]) { return Array.from(node.attributes).every(attribute => attribute.namespaceURI === 'http://www.w3.org/2000/xmlns/' || !attribute.namespaceURI && allowed.includes(attribute.name)) }
function ordinaryValidationContainer(node: Element) { return noUnknownChildren(node, ['dataValidation']) && knownAttributes(node, ['count', 'disablePrompts', 'xWindow', 'yWindow']) }
function extensionRules(sheet: Sheet, kind: 'dataValidation' | 'conditionalFormatting') { return Array.from(sheet.xml.getElementsByTagName('*')).filter(node => node.localName === kind && node.namespaceURI !== NS.sheet) }
function extensionRanges(node: Element) { return (node.getAttribute('sqref') || Array.from(node.getElementsByTagName('*')).find(child => child.localName === 'sqref')?.textContent || '').trim().split(/\s+/).filter(Boolean) }

function validation(node: Element, index: number): XlsxValidationInspection {
  const refs = ranges(node), type = node.getAttribute('type'), formulas = children(node, NS.sheet, 'formula1'), second = children(node, NS.sheet, 'formula2')
  const enforce = enabled(node.getAttribute('showErrorMessage')) && (!node.getAttribute('errorStyle') || node.getAttribute('errorStyle') === 'stop')
  let rule: XlsxDataValidationRule | undefined
  if (validRanges(refs) && noUnknownChildren(node, ['formula1', 'formula2']) && knownAttributes(node, ['type', 'errorStyle', 'imeMode', 'operator', 'allowBlank', 'showDropDown', 'showInputMessage', 'showErrorMessage', 'errorTitle', 'error', 'promptTitle', 'prompt', 'sqref']) && (!node.getAttribute('imeMode') || node.getAttribute('imeMode') === 'noControl') && ordinaryValidationContainer(node.parentNode as Element) && [...formulas, ...second].every(formula => knownAttributes(formula, []) && noUnknownChildren(formula, [])) && formulas.length === 1) {
    const source = (formulas[0].textContent ?? '').trim(), allowBlank = enabled(node.getAttribute('allowBlank'))
    if (type === 'list' && !second.length && /^"(?:[^"]|"")*"$/.test(source)) {
      const parsed = xlsxDataValidationRuleSchema.safeParse({ kind: 'list', values: source.slice(1, -1).replaceAll('""', '"').split(','), allowBlank })
      if (parsed.success) rule = parsed.data
    }
    if (type === 'whole' || type === 'decimal') {
      const operator = node.getAttribute('operator') || 'between'
      const maximum = second.length === 1 ? numeric(second[0].textContent) : undefined
      // A non-literal upper bound in a between rule is not an open interval.
      if ((operator === 'between' && maximum !== undefined) || (operator === 'greaterThanOrEqual' && second.length === 0)) {
        const parsed = xlsxDataValidationRuleSchema.safeParse({ kind: 'number', minimum: numeric(source), maximum, whole: type === 'whole', allowBlank })
        if (parsed.success) rule = parsed.data
      }
    }
  }
  return { id: `validation-${index}`, ranges: refs, supported: !!rule, enforce, ...(rule ? { rule } : {}),
    message: rule ? xlsxValidationDescription(rule) : '此区域保留了原件中的复杂数据验证；当前无法可靠解释该规则。' }
}

/** The supported list and numeric bounds are literals. Only their target ranges
 * move. Keep the actual XML so prompts, stop behaviour and blanks survive. */
export function shiftXlsxValidations(sheet: Sheet, change: XlsxAxisChange) {
  const root = sheet.xml.documentElement
  const containers = descendants(sheet.xml, NS.sheet, 'dataValidations')
  if (!containers.length) return
  const [container] = containers
  if (containers.length !== 1 || container.parentNode !== root || !ordinaryValidationContainer(container))
    throw new Error('工作表包含扩展数据验证，当前无法随行列移动。')
  for (const [index, node] of children(container, NS.sheet, 'dataValidation').entries()) {
    const current = validation(node, index)
    if (!current.supported)
      throw new Error(`${sheet.name}!${current.ranges.join(' ')} 包含复杂数据验证，当前无法随行列移动。`)
    const next = current.ranges.map(ref => shiftA1Range(ref, change))
    if (!change.deleting && next.includes('#REF!')) throw new Error('插入会把数据验证区域移出工作表边界。')
    const kept = next.filter(ref => ref !== '#REF!')
    if (kept.length) node.setAttribute('sqref', kept.join(' '))
    else container.removeChild(node)
  }
  const count = children(container, NS.sheet, 'dataValidation').length
  if (count) container.setAttribute('count', String(count))
  else root.removeChild(container)
}

function conditionFormula(rule: XlsxConditionalFormatRule, anchor: string): string {
  const comparison = rule.operator === 'between' ? `${anchor}>=${rule.value},${anchor}<=${rule.maximum}` : `${anchor}${rule.operator === 'greaterThan' ? '>' : rule.operator === 'lessThan' ? '<' : '='}${rule.value}`
  return `AND(ISNUMBER(${anchor}),${comparison})`
}
function parseCondition(node: Element, refs: string[], dxf?: Element): XlsxConditionalFormatRule | undefined {
  const priority = Number(node.getAttribute('priority'))
  if (node.getAttribute('type') !== 'expression' || enabled(node.getAttribute('stopIfTrue')) || !knownAttributes(node, ['type', 'dxfId', 'priority', 'stopIfTrue']) || !Number.isInteger(priority) || priority < 1 || priority > 4294967295 || !validRanges(refs) || refs.length !== 1 || !dxf || !noUnknownChildren(node, ['formula']) || !noUnknownChildren(dxf, ['font', 'fill']) || !knownAttributes(dxf, [])) return
  const formulas = children(node, NS.sheet, 'formula'); if (formulas.length !== 1 || !knownAttributes(formulas[0], []) || !noUnknownChildren(formulas[0], [])) return
  const font = children(dxf, NS.sheet, 'font')[0], fill = children(dxf, NS.sheet, 'fill')[0]
  if (children(dxf, NS.sheet, 'font').length > 1 || children(dxf, NS.sheet, 'fill').length > 1 || font && (!knownAttributes(font, []) || !noUnknownChildren(font, ['color']) || children(font, NS.sheet, 'color').length !== 1) || fill && (!knownAttributes(fill, []) || !noUnknownChildren(fill, ['patternFill']) || children(fill, NS.sheet, 'patternFill').length !== 1)) return
  const pattern = fill && children(fill, NS.sheet, 'patternFill')[0]
  // Differential fills use bgColor for the cell background. Excel reads
  // fgColor as Interior.PatternColor, unlike an ordinary solid cell fill.
  // Native writers may omit patternType for this simple differential fill.
  if (pattern && (!knownAttributes(pattern, ['patternType']) || !['', 'solid'].includes(pattern.getAttribute('patternType') ?? '') || !noUnknownChildren(pattern, ['fgColor', 'bgColor']) || children(pattern, NS.sheet, 'fgColor').length > 1 || children(pattern, NS.sheet, 'bgColor').length !== 1 || children(pattern, NS.sheet, '*').some(node => !color(node) || !noUnknownChildren(node, [])))) return
  const fontColor = font && color(children(font, NS.sheet, 'color')[0]), fillColor = pattern && color(children(pattern, NS.sheet, 'bgColor')[0])
  if (font && !fontColor || fill && !fillColor) return
  const source = (formulas[0].textContent ?? '').replace(/\s+/g, ''), anchor = refs[0].split(':')[0].replaceAll('$', '').toUpperCase()
  const escaped = anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), number = '([+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?)'
  const between = new RegExp(`^AND\\(ISNUMBER\\(${escaped}\\),${escaped}>=${number},${escaped}<=${number}\\)$`, 'i').exec(source)
  const threshold = new RegExp(`^AND\\(ISNUMBER\\(${escaped}\\),${escaped}([>=<])${number}\\)$`, 'i').exec(source)
  const parsed = xlsxConditionalFormatRuleSchema.safeParse({ ...(between ? { operator: 'between', value: Number(between[1]), maximum: Number(between[2]) }
    : threshold ? { operator: threshold[1] === '>' ? 'greaterThan' : threshold[1] === '<' ? 'lessThan' : 'equal', value: Number(threshold[2]) } : {}), ...(fontColor ? { fontColor } : {}), ...(fillColor ? { fillColor } : {}) })
  return parsed.success ? parsed.data : undefined
}

const x14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main'

// Excel stores the positive colour and the signed scale in two parts of one
// rule. Join by native id, leaving unrelated extensions to the usual fallback.
function inspectDataBar(node: Element, refs: string[], extensions: Map<string, Element>) {
  if (node.getAttribute('type') !== 'dataBar' || refs.length !== 1 || !validRanges(refs)) return
  const base = children(node, NS.sheet, 'dataBar')[0]
  const id = descendants(node, x14, 'id')[0]?.textContent
  const extension = id && extensions.get(id)
  if (!base || !extension || extensionRanges(extension).join(' ') !== refs[0] ||
    ['0', 'false'].includes(base.getAttribute('showValue') ?? '')) return
  const bar = descendants(extension, x14, 'dataBar')[0]
  if (!bar || bar.getAttribute('gradient') !== '0' || enabled(bar.getAttribute('border')) ||
    (bar.getAttribute('axisPosition') || 'auto') !== 'auto' || bar.getAttribute('direction') === 'rightToLeft' ||
    Number(bar.getAttribute('minLength') || 0) !== 0 || Number(bar.getAttribute('maxLength') || 100) !== 100) return
  const positive = color(children(base, NS.sheet, 'color')[0])
  const negative = color(children(bar, x14, 'negativeFillColor')[0])
  const axis = color(children(bar, x14, 'axisColor')[0])
  const limits = children(bar, x14, 'cfvo')
  if (!positive || !negative || !axis || limits.length !== 2) return
  const bounds = limits.map((limit, index) => {
    const type = limit.getAttribute('type'), value = limit.textContent?.trim()
    if (type === 'num') return numeric(value) ?? null
    if (type === (index ? 'autoMax' : 'autoMin') ||
      type === 'formula' && value === xlsxBarBound(refs[0], index ? 'MAX' : 'MIN')) return undefined
    return null
  })
  const [minimum, maximum] = bounds
  if (minimum === null || maximum === null) return
  return { extension, dataBar: { minimum, maximum, color: positive, negativeColor: negative, axisColor: axis } }
}

export function inspectXlsxRules(pkg: OfficePackage, sheet: Sheet): { dataValidations: XlsxValidationInspection[]; conditionalFormats: XlsxConditionalInspection[] } {
  const validations = children(sheet.xml.documentElement, NS.sheet, 'dataValidations')[0]
  const dataValidations: XlsxValidationInspection[] = validations ? children(validations, NS.sheet, 'dataValidation').map(validation) : []
  dataValidations.push(...extensionRules(sheet, 'dataValidation').map((node, index) => ({ id: `validation-extension-${index}`, ranges: extensionRanges(node), supported: false, enforce: enabled(node.getAttribute('showErrorMessage')) && (!node.getAttribute('errorStyle') || node.getAttribute('errorStyle') === 'stop'), message: '原件包含扩展数据验证；当前保留规则，不能可靠解释其条件。' })))
  const stylePart = xlsxStylePart(pkg), styleRoot = stylePart ? pkg.xml(stylePart).documentElement : undefined
  const dxfs = styleRoot && children(styleRoot, NS.sheet, 'dxfs')[0], records = dxfs ? children(dxfs, NS.sheet, 'dxf') : []
  const extensions = new Set(extensionRules(sheet, 'conditionalFormatting'))
  const bars = new Map<string, Element>()
  for (const extension of extensions) {
    const rules = children(extension, x14, 'cfRule'), id = rules[0]?.getAttribute('id')
    if (id && rules.length === 1 && rules[0].getAttribute('type') === 'dataBar') bars.set(id, extension)
  }
  const conditionalFormats: XlsxConditionalInspection[] = children(sheet.xml.documentElement, NS.sheet, 'conditionalFormatting').flatMap((container, index) => {
    const refs = ranges(container)
    const nodes = children(container, NS.sheet, 'cfRule')
    if (!nodes.length) return [{ id: `conditional-${index}-0`, ranges: refs, supported: false, priority: 0, message: '原件条件格式容器无法可靠解释；当前保留原内容。' }]
    return nodes.map((node, ruleIndex) => {
      const simple = noUnknownChildren(container, ['cfRule']) && knownAttributes(container, ['sqref'])
      const priority = Number(node.getAttribute('priority')) || 0
      const bar = simple && inspectDataBar(node, refs, bars)
      if (bar) {
        extensions.delete(bar.extension)
        return { id: `conditional-${index}-${ruleIndex}`, ranges: refs, supported: true, priority, dataBar: bar.dataBar,
          message: '数据条共用刻度，随数值变化。可在 Excel 中调整规则。' }
      }
      const rule = simple ? parseCondition(node, refs, node.hasAttribute('dxfId') ? records[Number(node.getAttribute('dxfId'))] : undefined) : undefined
      return { id: `conditional-${index}-${ruleIndex}`, ranges: refs, supported: !!rule, priority, ...(rule ? { rule } : {}),
        message: rule ? `数值${rule.operator === 'between' ? `介于 ${rule.value} 至 ${rule.maximum}` : rule.operator === 'greaterThan' ? `大于 ${rule.value}` : rule.operator === 'lessThan' ? `小于 ${rule.value}` : `等于 ${rule.value}`}时应用颜色。` : '此区域保留了原件中的复杂条件格式；当前显示不代替原软件的完整规则效果。' }
    })
  })
  conditionalFormats.push(...Array.from(extensions, (node, index) => ({ id: `conditional-extension-${index}`, ranges: extensionRanges(node), supported: false, priority: 0, message: '原件包含扩展条件格式；当前保留规则，显示不代替原软件的完整规则效果。' })))
  return { dataValidations, conditionalFormats }
}

function overlaps(a: ReturnType<typeof xlsxRuleRange>, b: ReturnType<typeof xlsxRuleRange>) { return a.first.row <= b.last.row && b.first.row <= a.last.row && a.first.column <= b.last.column && b.first.column <= a.last.column }
function contains(outer: ReturnType<typeof xlsxRuleRange>, inner: ReturnType<typeof xlsxRuleRange>) { return outer.first.row <= inner.first.row && outer.last.row >= inner.last.row && outer.first.column <= inner.first.column && outer.last.column >= inner.last.column }
function validateReplacement(nodes: Element[], target: ReturnType<typeof xlsxRuleRange>, supported: (node: Element, index: number) => boolean): Element[] {
  return nodes.filter((node, index) => {
    const refs = ranges(node)
    if (!validRanges(refs)) throw new UserFacingError('无法定位原件规则', '原件规则含无法定位的范围，不能可靠设置新规则。', '请在原软件中核对规则范围后重试。')
    const areas = refs.map(xlsxRuleRange)
    if (!areas.some(area => overlaps(area, target))) return false
    if (!supported(node, index)) throw new UserFacingError('无法覆盖复杂原件规则', '所选范围与原件中的复杂规则重叠；当前保留该规则，请在原软件中调整。', '请选择不重叠的区域，或在原软件中调整已有规则。')
    if (!areas.every(area => contains(target, area))) throw new UserFacingError('请选中完整规则范围', '所选范围只覆盖已有规则的一部分；请选择该规则的完整范围，避免改变未选单元格。', '请选中已有规则的完整范围后重试。')
    return true
  })
}
function assertEditable(sheet: Sheet) { const protection = children(sheet.xml.documentElement, NS.sheet, 'sheetProtection')[0]; if (protection && enabled(protection.getAttribute('sheet'))) throw new UserFacingError('工作表受保护', '工作表受保护，当前不能修改数据规则。', '请先在原软件中解除工作表保护。') }
function insertWorksheetNode(root: Element, node: Element, following: string[]) { root.insertBefore(node, children(root, NS.sheet, '*').find(child => following.includes(child.localName)) ?? null) }

function stylesForRules(pkg: OfficePackage): { part: string; root: Element } {
  const existing = xlsxStylePart(pkg)
  if (existing) return { part: existing, root: pkg.xml(existing).documentElement }
  const main = pkg.main(), directory = path.posix.dirname(main)
  let part = path.posix.join(directory, 'styles.xml'), index = 1
  while (pkg.parts[part]) part = path.posix.join(directory, `styles${index++}.xml`)
  pkg.setBinary(part, strToU8(`<styleSheet xmlns="${NS.sheet}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/></styleSheet>`))
  const relPart = path.posix.join(directory, '_rels', path.posix.basename(main) + '.rels'), rels = pkg.xml(relPart), relation = rels.createElementNS(NS.relationship, 'Relationship')
  const ids = new Set(descendants(rels, NS.relationship, 'Relationship').map(node => node.getAttribute('Id'))); let ordinal = 1; while (ids.has(`rIdRuleStyle${ordinal}`)) ordinal++
  relation.setAttribute('Id', `rIdRuleStyle${ordinal}`); relation.setAttribute('Type', `${NS.officeRelationship}/styles`); relation.setAttribute('Target', path.posix.relative(directory, part)); rels.documentElement.appendChild(relation); pkg.write(relPart)
  const types = pkg.xml('[Content_Types].xml'), entry = types.createElementNS(types.documentElement.namespaceURI!, 'Override'); entry.setAttribute('PartName', '/' + part); entry.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'); types.documentElement.appendChild(entry); pkg.write('[Content_Types].xml')
  return { part, root: pkg.xml(part).documentElement }
}
function differentialStyle(pkg: OfficePackage, rule: XlsxConditionalFormatRule): number {
  const styles = stylesForRules(pkg), xml = styles.root.ownerDocument
  let dxfs = children(styles.root, NS.sheet, 'dxfs')[0]
  if (!dxfs) { dxfs = element(xml, 'dxfs'); styles.root.insertBefore(dxfs, children(styles.root, NS.sheet, '*').find(node => ['tableStyles', 'colors', 'extLst'].includes(node.localName)) ?? null) }
  const dxf = element(xml, 'dxf')
  if (rule.fontColor) { const font = element(xml, 'font'), color = element(xml, 'color'); color.setAttribute('rgb', rgb(rule.fontColor)); font.appendChild(color); dxf.appendChild(font) }
  if (rule.fillColor) {
    const fill = element(xml, 'fill'), pattern = element(xml, 'patternFill')
    pattern.setAttribute('patternType', 'solid')
    // Keep both colors equal, as in the OOXML differential-style example:
    // Excel's effective solid background comes from bgColor, not fgColor.
    for (const name of ['fgColor', 'bgColor']) { const color = element(xml, name); color.setAttribute('rgb', rgb(rule.fillColor)); pattern.appendChild(color) }
    fill.appendChild(pattern); dxf.appendChild(fill)
  }
  const records = children(dxfs, NS.sheet, 'dxf'), serializer = new XMLSerializer(), encoded = serializer.serializeToString(dxf), previous = records.findIndex(record => serializer.serializeToString(record) === encoded)
  if (previous >= 0) return previous
  dxfs.appendChild(dxf); dxfs.setAttribute('count', String(records.length + 1)); pkg.write(styles.part); return records.length
}

export function editXlsxRules(pkg: OfficePackage, sheet: Sheet, edit: XlsxRuleEdit): void {
  assertEditable(sheet)
  let target: ReturnType<typeof xlsxRuleRange>
  try { target = xlsxRuleRange(edit.range) } catch { throw new UserFacingError('规则范围无效', `${sheet.name}!${edit.range} 不是有效的工作表范围。`, '请输入工作表边界内的范围，例如 A1:C10。') }
  const label = (point: { row: number; column: number }) => { let column = point.column, result = ''; for (; column; column = Math.floor((column - 1) / 26)) result = String.fromCharCode(65 + (column - 1) % 26) + result; return result + point.row }, first = label(target.first), last = label(target.last)
  const ref = first === last ? first : `${first}:${last}`, root = sheet.xml.documentElement, inspected = inspectXlsxRules(pkg, sheet)
  for (const node of extensionRules(sheet, edit.type === 'dataValidation' ? 'dataValidation' : 'conditionalFormatting')) { const refs = extensionRanges(node); if (!validRanges(refs) || refs.some(value => overlaps(xlsxRuleRange(value), target))) throw new UserFacingError('无法覆盖扩展规则', '所选范围与原件中的扩展规则重叠或无法可靠定位；请在原软件中调整该规则。', '请在原软件中处理该扩展规则。') }
  if (edit.type === 'dataValidation') {
    let container = children(root, NS.sheet, 'dataValidations')[0]
    if (container && !ordinaryValidationContainer(container)) throw new UserFacingError('无法修改扩展数据验证', '原件数据验证容器包含未识别的属性或扩展内容，当前保留原件规则，请在原软件中调整。', '请在原软件中修改该区域的验证规则。')
    const existing = container ? children(container, NS.sheet, 'dataValidation') : []
    const replace = validateReplacement(existing, target, (_, index) => inspected.dataValidations[index]?.supported ?? false)
    if (!replace.length && !edit.rule) return
    for (const node of replace) container!.removeChild(node)
    if (edit.rule) {
      if (!container) { container = element(sheet.xml, 'dataValidations'); insertWorksheetNode(root, container, ['hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst']) }
      const node = element(sheet.xml, 'dataValidation'), rule = edit.rule
      node.setAttribute('sqref', ref); node.setAttribute('type', rule.kind === 'list' ? 'list' : rule.whole ? 'whole' : 'decimal'); node.setAttribute('allowBlank', rule.allowBlank === false ? '0' : '1'); node.setAttribute('showErrorMessage', '1'); node.setAttribute('errorStyle', 'stop'); node.setAttribute('showInputMessage', '1')
      const message = xlsxValidationDescription(rule).slice(0, 255); node.setAttribute('errorTitle', '输入不符合规则'); node.setAttribute('error', message); node.setAttribute('promptTitle', '数据验证'); node.setAttribute('prompt', message)
      if (rule.kind === 'list') node.appendChild(element(sheet.xml, 'formula1', '"' + rule.values.join(',').replaceAll('"', '""') + '"'))
      else {
        node.setAttribute('operator', rule.maximum === undefined ? 'greaterThanOrEqual' : 'between')
        node.appendChild(element(sheet.xml, 'formula1', String(rule.minimum)))
        if (rule.maximum !== undefined) node.appendChild(element(sheet.xml, 'formula2', String(rule.maximum)))
      }
      container.appendChild(node)
    }
    if (container) { const count = children(container, NS.sheet, 'dataValidation').length; if (count) container.setAttribute('count', String(count)); else root.removeChild(container) }
  } else {
    const existing = children(root, NS.sheet, 'conditionalFormatting')
    const replace = validateReplacement(existing, target, (node, index) => { const rules = inspected.conditionalFormats.filter(rule => rule.id.startsWith(`conditional-${index}-`)); return rules.length > 0 && noUnknownChildren(node, ['cfRule']) && rules.every(rule => rule.supported) })
    if (!replace.length && !edit.rule) return
    for (const node of replace) root.removeChild(node)
    if (edit.rule) {
      const dxf = differentialStyle(pkg, edit.rule), container = element(sheet.xml, 'conditionalFormatting'), rule = element(sheet.xml, 'cfRule')
      const priority = Math.max(0, ...descendants(sheet.xml, NS.sheet, 'cfRule').map(node => Number(node.getAttribute('priority'))).filter(value => Number.isInteger(value) && value > 0)) + 1
      if (priority > 4294967295) throw new UserFacingError('无法追加条件格式', '原件条件格式优先级已到上限，不能可靠追加规则。', '请在原软件中整理条件格式后重试。')
      container.setAttribute('sqref', ref); rule.setAttribute('type', 'expression'); rule.setAttribute('dxfId', String(dxf)); rule.setAttribute('priority', String(priority))
      rule.appendChild(element(sheet.xml, 'formula', conditionFormula(edit.rule, ref.split(':')[0]))); container.appendChild(rule)
      insertWorksheetNode(root, container, ['dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'])
    }
  }
  pkg.write(sheet.part)
}

export function assertXlsxRuleValue(pkg: OfficePackage, sheet: Sheet, cell: string, value: XlsxRuleScalar, pendingFormula = false): void {
  assertRuleValue(sheet.name, inspectXlsxRules(pkg, sheet).dataValidations, cell, value, pendingFormula)
}
function assertRuleValue(sheet: string, rules: XlsxValidationInspection[], cell: string, value: XlsxRuleScalar, pendingFormula: boolean) {
  for (const rule of rules.filter(rule => rule.enforce && (!validRanges(rule.ranges) || xlsxRuleContains(rule.ranges, cell)))) {
    const feedback = xlsxValidationFeedback(value, rule, pendingFormula)
    if (feedback.state !== 'valid') throw new UserFacingError(pendingFormula ? '公式结果暂时无法验证' : '输入不符合数据验证', `${sheet}!${cell}：${feedback.message} 当前修改未应用，请调整输入。`,
      pendingFormula ? '请使用可以可靠计算的公式，或输入符合规则的常量。' : rule.supported ? '请按所示规则修正输入后重试。' : '请先在原软件中确认该验证规则。')
  }
}

/** Validate changed inputs only, after this candidate's calculation. Rule creation
 * may reveal existing invalid values; it must not silently erase those values. */
export function assertXlsxValidationChanges(before: OfficePackage, after: OfficePackage, changes?: OfficeEditContent): void {
  const previousSheets = new Map(sheets(before).map(sheet => [sheet.part, sheet])), oldStrings = sharedStrings(before), strings = sharedStrings(after)
  const moves = changes && structuralWorkbookEdits(changes)
  for (const sheet of sheets(after)) {
    const rules = inspectXlsxRules(after, sheet).dataValidations
    if (!rules.some(rule => rule.enforce)) continue
    const previous = previousSheets.get(sheet.part), previousCells = new Map<string, Element>()
    // Compare the same logical cell. A new, invalid value can be identical to
    // the old occupant of its address when a row moves in the same batch.
    if (previous) for (const cell of descendants(previous.xml, NS.sheet, 'c')) {
      const range = cell.getAttribute('r') ?? ''
      const ref = moves?.length ? shiftEmbeddedWorkbookRef({ sheet: previous.name, range }, { format: 'xlsx', edits: moves })?.range : range
      if (ref) previousCells.set(ref, cell)
    }
    const nextCells = new Map(descendants(sheet.xml, NS.sheet, 'c').map(cell => [cell.getAttribute('r') ?? '', cell]))
    const signature = (cell: Element | undefined, pool: string[]) => { const formula = cell && children(cell, NS.sheet, 'f')[0]; return formula ? JSON.stringify({ formula: formula.textContent, attributes: Array.from(formula.attributes).map(attr => [attr.name, attr.value]) }) : JSON.stringify(cell ? cellScalar(cell, pool) : null) }
    for (const ref of new Set([...previousCells.keys(), ...nextCells.keys()])) {
      const cell = nextCells.get(ref); if (signature(previousCells.get(ref), oldStrings) === signature(cell, strings)) continue
      const value = cell ? cellScalar(cell, strings) : null, pending = !!cell && !!children(cell, NS.sheet, 'f').length && (!children(cell, NS.sheet, 'v').length || cell.getAttribute('t') === 'e')
      assertRuleValue(sheet.name, rules, address(ref).name, value, pending)
    }
  }
}
