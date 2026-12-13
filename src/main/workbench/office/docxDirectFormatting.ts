import { docxEditError } from './docxEditErrors'
import path from 'node:path'
import { strToU8 } from 'fflate'
import { docxTextStyleKeys, type DocxParagraphStyle, type DocxTextStyle } from '../../../shared/workbench/docxFormatting'
import { children, descendants, NS, OfficePackage } from './officePackage'
import { docxNumbering } from './docxFlowStyles'

const order: Record<string, string[]> = {
  pPr: 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange'.split(' '),
  rPr: 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange'.split(' '),
  numPr: ['ilvl', 'numId', 'numberingChange', 'ins'],
}
function element(xml: Document, name: string, value?: string) {
  const node = xml.createElementNS(NS.word, `w:${name}`)
  if (value !== undefined) node.setAttributeNS(NS.word, 'w:val', value)
  return node
}
function property(parent: Element, name: string) {
  let node = children(parent, NS.word, name)[0]
  if (node) return node
  node = element(parent.ownerDocument, name)
  const sequence = order[parent.localName], rank = sequence?.indexOf(name) ?? -1
  const before = sequence && rank >= 0 ? children(parent, NS.word, '*').find(child => sequence.indexOf(child.localName) > rank) ?? null
    : ['rPr', 'pPr'].includes(name) ? parent.firstChild : null
  parent.insertBefore(node, before)
  return node
}
function set(parent: Element, name: string, value: string) { property(parent, name).setAttributeNS(NS.word, 'w:val', value) }
function value(parent: Element | undefined, name: string) {
  const node = parent && children(parent, NS.word, name)[0]
  return node ? node.getAttributeNS(NS.word, 'val') || 'true' : undefined
}
function attr(parent: Element | undefined, name: string, key: string) {
  const node = parent && children(parent, NS.word, name)[0]
  return node?.hasAttributeNS(NS.word, key) ? node.getAttributeNS(NS.word, key)! : undefined
}
const enabled = (value: string) => !['0', 'false', 'off', 'none'].includes(value)

export function readDocxRunStyle(run: Element): DocxTextStyle {
  const properties = children(run, NS.word, 'rPr')[0], style: DocxTextStyle = {}
  for (const [name, key] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['strike', 'strike']] as const) {
    const setting = value(properties, name)
    if (setting !== undefined) style[key] = enabled(setting)
  }
  const font = attr(properties, 'rFonts', 'eastAsia') ?? attr(properties, 'rFonts', 'ascii') ?? attr(properties, 'rFonts', 'hAnsi')
  if (font) style.fontFamily = font
  const size = Number(value(properties, 'sz')) / 2
  if (Number.isFinite(size) && size > 0) style.fontSize = size
  const color = value(properties, 'color')
  if (color && /^(?:[0-9A-Fa-f]{6}|auto)$/.test(color)) style.color = color
  const highlight = value(properties, 'highlight')
  if (highlight) style.highlight = highlight as DocxTextStyle['highlight']
  const vertical = value(properties, 'vertAlign')
  if (vertical && ['baseline', 'superscript', 'subscript'].includes(vertical)) style.verticalAlign = vertical as DocxTextStyle['verticalAlign']
  return style
}

function applyRunProperties(properties: Element, style: DocxTextStyle) {
  for (const [name, key] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['strike', 'strike']] as const) {
    if (style[key] !== undefined) set(properties, name, key === 'underline' ? style[key] ? 'single' : 'none' : style[key] ? '1' : '0')
  }
  if (style.fontFamily !== undefined) {
    const fonts = property(properties, 'rFonts')
    for (const key of ['ascii', 'hAnsi', 'eastAsia', 'cs']) {
      fonts.setAttributeNS(NS.word, `w:${key}`, style.fontFamily)
      fonts.removeAttributeNS(NS.word, key === 'cs' ? 'cstheme' : `${key}Theme`)
    }
  }
  if (style.fontSize !== undefined) for (const name of ['sz', 'szCs']) set(properties, name, String(Math.round(style.fontSize * 2)))
  if (style.color !== undefined) {
    set(properties, 'color', style.color)
    const color = property(properties, 'color')
    for (const key of ['themeColor', 'themeTint', 'themeShade']) color.removeAttributeNS(NS.word, key)
  }
  if (style.highlight !== undefined) set(properties, 'highlight', style.highlight)
  if (style.verticalAlign !== undefined) set(properties, 'vertAlign', style.verticalAlign)
}
export function applyDocxRunStyle(run: Element, style: DocxTextStyle) {
  if (docxTextStyleKeys.some(key => style[key] !== undefined)) applyRunProperties(property(run, 'rPr'), style)
}

function numberingPart(pkg: OfficePackage) {
  const main = pkg.main(), relName = path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels')
  if (!pkg.parts[relName]) return undefined
  const relation = descendants(pkg.xml(relName), NS.relationship, 'Relationship').find(item => item.getAttribute('Type')?.endsWith('/numbering'))
  return relation ? pkg.relationships(main).get(relation.getAttribute('Id') ?? '') : undefined
}
function appendListLevels(abstract: Element, kind: 'bullet' | 'decimal', first: number) {
  const xml = abstract.ownerDocument
  for (let level = first; level < 9; level++) {
    const definition = element(xml, 'lvl'); definition.setAttributeNS(NS.word, 'w:ilvl', String(level))
    definition.appendChild(element(xml, 'start', '1')); definition.appendChild(element(xml, 'numFmt', kind))
    definition.appendChild(element(xml, 'lvlText', kind === 'bullet' ? ['•', '◦', '▪'][level % 3] : `%${level + 1}.`)); definition.appendChild(element(xml, 'lvlJc', 'left'))
    const paragraph = element(xml, 'pPr'), indent = element(xml, 'ind')
    indent.setAttributeNS(NS.word, 'w:left', String(720 * (level + 1))); indent.setAttributeNS(NS.word, 'w:hanging', '360'); paragraph.appendChild(indent); definition.appendChild(paragraph)
    abstract.appendChild(definition)
  }
}

// Flow and other single-level lists have no child definitions. Preserve the
// concrete counter (including startOverride) and its existing first level.
function extendSingleLevelList(pkg: OfficePackage, numId: string) {
  const part = numberingPart(pkg)
  if (!part || !pkg.parts[part]) return
  const xml = pkg.xml(part), root = xml.documentElement, nums = children(root, NS.word, 'num')
  const num = nums.find(item => item.getAttributeNS(NS.word, 'numId') === numId)
  if (!num) return
  const abstractId = value(num, 'abstractNumId'), abstracts = children(root, NS.word, 'abstractNum')
  let abstract = abstracts.find(item => item.getAttributeNS(NS.word, 'abstractNumId') === abstractId)
  if (!abstract || value(abstract, 'multiLevelType') !== 'singleLevel') return
  const levels = children(abstract, NS.word, 'lvl')
  if (levels.length !== 1 || levels[0].getAttributeNS(NS.word, 'ilvl') !== '0') return
  const kind = value(levels[0], 'numFmt')
  if (kind !== 'decimal' && kind !== 'bullet') return
  if (nums.some(item => item !== num && value(item, 'abstractNumId') === abstractId)) {
    const id = Math.max(-1, ...abstracts.map(item => Number(item.getAttributeNS(NS.word, 'abstractNumId')))) + 1
    abstract = abstract.cloneNode(true) as Element
    abstract.setAttributeNS(NS.word, 'w:abstractNumId', String(id))
    root.insertBefore(abstract, nums[0])
    set(num, 'abstractNumId', String(id))
  }
  set(abstract, 'multiLevelType', 'multilevel')
  appendListLevels(abstract, kind, 1)
  pkg.write(part)
}

function ensureList(pkg: OfficePackage, kind: 'bullet' | 'decimal') {
  let part = numberingPart(pkg)
  if (!part) {
    const main = pkg.main(), base = path.posix.dirname(main), relName = path.posix.join(base, '_rels', path.posix.basename(main) + '.rels')
    if (!pkg.parts[relName]) pkg.setBinary(relName, strToU8(`<Relationships xmlns="${NS.relationship}"/>`))
    const rels = pkg.xml(relName), relations = descendants(rels, NS.relationship, 'Relationship')
    part = path.posix.join(base, 'numbering.xml')
    let suffix = 1; while (pkg.parts[part]) part = path.posix.join(base, `numbering-guoling-${suffix++}.xml`)
    let id = 1; while (relations.some(item => item.getAttribute('Id') === `rId${id}`)) id++
    const relationship = rels.createElementNS(NS.relationship, 'Relationship')
    relationship.setAttribute('Id', `rId${id}`); relationship.setAttribute('Type', `${NS.officeRelationship}/numbering`); relationship.setAttribute('Target', path.posix.relative(base, part))
    rels.documentElement.appendChild(relationship); pkg.write(relName)
    pkg.setBinary(part, strToU8(`<w:numbering xmlns:w="${NS.word}"/>`))
    const types = pkg.xml('[Content_Types].xml'), override = types.createElementNS(types.documentElement.namespaceURI!, 'Override')
    override.setAttribute('PartName', `/${part}`); override.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml')
    types.documentElement.appendChild(override); pkg.write('[Content_Types].xml')
  }
  const xml = pkg.xml(part), root = xml.documentElement, abstracts = children(root, NS.word, 'abstractNum'), nums = children(root, NS.word, 'num')
  let abstract = abstracts.find(item => value(item, 'name') === `Guoling ${kind}`)
  if (!abstract) {
    const id = Math.max(-1, ...abstracts.map(item => Number(item.getAttributeNS(NS.word, 'abstractNumId')))) + 1
    abstract = element(xml, 'abstractNum'); abstract.setAttributeNS(NS.word, 'w:abstractNumId', String(id))
    abstract.appendChild(element(xml, 'multiLevelType', 'multilevel')); abstract.appendChild(element(xml, 'name', `Guoling ${kind}`))
    appendListLevels(abstract, kind, 0)
    root.insertBefore(abstract, nums[0] ?? null)
  }
  const abstractId = abstract.getAttributeNS(NS.word, 'abstractNumId')!
  let num = nums.find(item => value(item, 'abstractNumId') === abstractId)
  if (!num) {
    const id = Math.max(0, ...nums.map(item => Number(item.getAttributeNS(NS.word, 'numId')))) + 1
    num = element(xml, 'num'); num.setAttributeNS(NS.word, 'w:numId', String(id)); num.appendChild(element(xml, 'abstractNumId', abstractId)); root.appendChild(num)
  }
  pkg.write(part)
  return num.getAttributeNS(NS.word, 'numId')!
}

export function readDocxNumbering(pkg: OfficePackage) {
  let resolve: ReturnType<typeof docxNumbering> | undefined
  return (numId: string, level: string) => {
    if (!resolve) {
      const part = numberingPart(pkg)
      resolve = docxNumbering(part && pkg.parts[part] ? pkg.xml(part) : undefined)
    }
    return resolve(numId, level)
  }
}
export function readDocxParagraphFormatting(paragraph: Element, runs: DocxTextStyle[], resolveList: ReturnType<typeof readDocxNumbering>) {
  const properties = children(paragraph, NS.word, 'pPr')[0], style: DocxParagraphStyle = {}
  for (const [key, propertyName, attributeName] of [['indentLeft', 'ind', 'left'], ['indentRight', 'ind', 'right'], ['spaceBefore', 'spacing', 'before'], ['spaceAfter', 'spacing', 'after']] as const) {
    const setting = attr(properties, propertyName, attributeName)
    if (setting !== undefined && Number.isFinite(Number(setting))) style[key] = Number(setting) / 20
  }
  const first = attr(properties, 'ind', 'firstLine'), hanging = attr(properties, 'ind', 'hanging')
  if (first !== undefined) style.firstLineIndent = Number(first) / 20
  else if (hanging !== undefined) style.firstLineIndent = -Number(hanging) / 20
  const line = attr(properties, 'spacing', 'line'), rule = attr(properties, 'spacing', 'lineRule')
  if (line !== undefined && (!rule || rule === 'auto')) style.lineSpacing = Number(line) / 240
  for (const key of ['keepNext', 'pageBreakBefore'] as const) { const setting = value(properties, key); if (setting !== undefined) style[key] = enabled(setting) }
  const numPr = properties && children(properties, NS.word, 'numPr')[0], numId = value(numPr, 'numId'), level = value(numPr, 'ilvl') ?? '0'
  const list = numId && numId !== '0' ? resolveList(numId, level) : undefined
  if (numId === '0') style.list = 'none'
  else if (list?.format === 'bullet' || list?.format === 'decimal') {
    style.list = list.format
    style.listLevel = Number(level)
  }
  for (const key of docxTextStyleKeys) if (runs.length && runs[0][key] !== undefined && runs.every(run => run[key] === runs[0][key])) Object.assign(style, { [key]: runs[0][key] })
  return { style, ...(list && style.listLevel !== undefined
    ? { numbering: { numId: list.numId, level: style.listLevel, start: list.start,
      ...(list.restartAfter !== undefined ? { restartAfter: list.restartAfter } : {}) } } : {}) }
}

export function applyDocxParagraphFormatting(pkg: OfficePackage, paragraph: Element, style: DocxParagraphStyle) {
  const properties = property(paragraph, 'pPr')
  for (const [key, propertyName, attributeName] of [['indentLeft', 'ind', 'left'], ['indentRight', 'ind', 'right'], ['spaceBefore', 'spacing', 'before'], ['spaceAfter', 'spacing', 'after']] as const) {
    if (style[key] !== undefined) {
      const target = property(properties, propertyName)
      target.setAttributeNS(NS.word, `w:${attributeName}`, String(Math.round(style[key]! * 20)))
      if (propertyName === 'ind') {
        target.removeAttributeNS(NS.word, `${attributeName}Chars`)
        target.removeAttributeNS(NS.word, attributeName === 'left' ? 'start' : 'end'); target.removeAttributeNS(NS.word, attributeName === 'left' ? 'startChars' : 'endChars')
      } else { target.removeAttributeNS(NS.word, `${attributeName}Lines`); target.setAttributeNS(NS.word, `w:${attributeName}Autospacing`, '0') }
    }
  }
  if (style.firstLineIndent !== undefined) {
    const indent = property(properties, 'ind'), positive = style.firstLineIndent >= 0
    indent.removeAttributeNS(NS.word, positive ? 'hanging' : 'firstLine')
    indent.setAttributeNS(NS.word, positive ? 'w:firstLine' : 'w:hanging', String(Math.round(Math.abs(style.firstLineIndent) * 20)))
    indent.removeAttributeNS(NS.word, 'firstLineChars'); indent.removeAttributeNS(NS.word, 'hangingChars')
  }
  if (style.lineSpacing !== undefined) { const spacing = property(properties, 'spacing'); spacing.setAttributeNS(NS.word, 'w:line', String(Math.round(style.lineSpacing * 240))); spacing.setAttributeNS(NS.word, 'w:lineRule', 'auto') }
  for (const key of ['keepNext', 'pageBreakBefore'] as const) if (style[key] !== undefined) set(properties, key, style[key] ? '1' : '0')
  if (style.list !== undefined) {
    const numPr = property(properties, 'numPr')
    set(numPr, 'ilvl', String(style.listLevel ?? 0)); set(numPr, 'numId', style.list === 'none' ? '0' : ensureList(pkg, style.list))
  } else if (style.listLevel !== undefined) {
    const numPr = children(properties, NS.word, 'numPr')[0]
    const numId = value(numPr, 'numId')
    if (!numPr || !numId || numId === '0') throw docxEditError('请先为段落应用项目符号或编号。')
    if (style.listLevel > 0) extendSingleLevelList(pkg, numId)
    set(numPr, 'ilvl', String(style.listLevel))
  }
  if (docxTextStyleKeys.some(key => style[key] !== undefined)) {
    applyRunProperties(property(properties, 'rPr'), style)
    for (const run of descendants(paragraph, NS.word, 'r')) applyDocxRunStyle(run, style)
  }
}
