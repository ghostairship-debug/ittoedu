import type { DocxAdvancedEdit } from '../../../shared/workbench/docxAdvancedEditing'
import { docxEditError } from './docxEditErrors'
import { children, descendants, NS, OfficePackage } from './officePackage'

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
const XML = 'http://www.w3.org/XML/1998/namespace', XMLNS = 'http://www.w3.org/2000/xmlns/'
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
const names = (value: string) => new Set(value.split(' '))
const runProperties = names('rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath')
const paragraphProperties = names('pStyle keepNext keepLines pageBreakBefore widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr')
const borders = names('top left bottom right insideH insideV start end between bar')
const margins = names('top left bottom right start end')
const nestedProperties: Record<string, Set<string>> = { rPr: runProperties, numPr: names('ilvl numId'), pBdr: borders, tabs: names('tab'), tblBorders: borders, tcBorders: borders, tblCellMar: margins, tcMar: margins }
const tableProperties = names('tblStyle tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription')
const rowProperties = names('cnfStyle divId gridBefore gridAfter wBefore wAfter cantSplit trHeight tblHeader tblCellSpacing jc hidden')
const cellProperties = names('cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark')

/** Non-element nodes are only ignorable XML whitespace, never range markers or opaque content. */
function elements(node: Element): Element[] | undefined {
  const result: Element[] = []
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 1) result.push(child as Element)
    else if (child.nodeType !== 3 || child.textContent?.trim()) return undefined
  }
  return result
}
function metadata(node: Element) {
  return Array.from(node.attributes).every(attr => attr.namespaceURI === XMLNS ||
    attr.namespaceURI === NS.word && (['rsidR', 'rsidRDefault', 'rsidRPr', 'rsidP', 'rsidDel'].includes(attr.localName) ||
      node.localName === 'tr' && attr.localName === 'rsidTr' && /^[0-9a-f]{8}$/i.test(attr.value)) ||
    attr.namespaceURI === W14 && ['paraId', 'textId'].includes(attr.localName))
}
function properties(node: Element, allowed: Set<string>): boolean {
  const list = elements(node), seen = new Set<string>()
  if (!list || Array.from(node.attributes).some(attr => attr.namespaceURI !== XMLNS && attr.namespaceURI !== NS.word)) return false
  return list.every(child => {
    if (child.namespaceURI !== NS.word || !allowed.has(child.localName) || seen.has(child.localName)) return false
    seen.add(child.localName)
    if (Array.from(child.attributes).some(attr => attr.namespaceURI !== XMLNS && attr.namespaceURI !== NS.word)) return false
    if (child.localName === 'pageBreakBefore' && !['0', 'false', 'off'].includes(child.getAttributeNS(NS.word, 'val') ?? '')) return false
    const nested = nestedProperties[child.localName]
    return nested ? properties(child, nested) : elements(child)?.length === 0
  })
}
function textRun(run: Element) {
  const list = elements(run)
  return metadata(run) && !!list && list.filter(child => child.localName === 'rPr').length <= 1 && list.every(child => child.namespaceURI === NS.word && (
    child.localName === 'rPr' ? properties(child, runProperties) : child.localName === 't' && Array.from(child.attributes).every(attr => attr.namespaceURI === XMLNS || attr.namespaceURI === XML && attr.localName === 'space') && Array.from(child.childNodes).every(node => node.nodeType === 3)))
}
function textParagraph(paragraph: Element) {
  const list = elements(paragraph)
  return metadata(paragraph) && !!list && list.filter(child => child.localName === 'pPr').length <= 1 && list.every(child => child.namespaceURI === NS.word && (
    child.localName === 'pPr' ? properties(child, paragraphProperties) : child.localName === 'r' && textRun(child)))
}
function tableBlock(table: Element): boolean {
  const inspect = (parent: Element, kind: 'tbl' | 'tr' | 'tc'): boolean => {
    const list = elements(parent), seen = new Set<string>()
    if (!metadata(parent) || !list) return false
    return list.every(child => {
      if (child.namespaceURI !== NS.word) return false
      const name = child.localName
      if (kind === 'tbl' && name === 'tr') return inspect(child, 'tr')
      if (kind === 'tr' && name === 'tc') return inspect(child, 'tc')
      if (kind === 'tc' && name === 'p') return textParagraph(child)
      if (kind === 'tc' && name === 'tbl') return tableBlock(child)
      if (seen.has(name)) return false
      seen.add(name)
      if (kind === 'tbl' && name === 'tblPr' || kind === 'tr' && name === 'tblPrEx') return properties(child, tableProperties)
      if (kind === 'tr' && name === 'trPr') return properties(child, rowProperties)
      if (kind === 'tc' && name === 'tcPr') return properties(child, cellProperties)
      if (kind === 'tbl' && name === 'tblGrid') {
        const columns = elements(child)
        return !!columns && columns.every(column => column.namespaceURI === NS.word && column.localName === 'gridCol' && elements(column)?.length === 0 && Array.from(column.attributes).every(attr => attr.namespaceURI === XMLNS || attr.namespaceURI === NS.word && attr.localName === 'w'))
      }
      return false
    })
  }
  return inspect(table, 'tbl')
}
function standaloneParagraph(pkg: OfficePackage, body: Element, drawing: Element) {
  const run = drawing.parentNode as Element | null, paragraph = run?.parentNode as Element | null
  if (!run || run.namespaceURI !== NS.word || run.localName !== 'r' || !paragraph || paragraph.namespaceURI !== NS.word || paragraph.localName !== 'p' || paragraph.parentNode !== body || !metadata(paragraph) || !metadata(run)) return undefined
  const paragraphChildren = elements(paragraph), runChildren = elements(run), drawingChildren = elements(drawing)
  if (!paragraphChildren || paragraphChildren.filter(child => child === run).length !== 1 || paragraphChildren.filter(child => child.localName === 'pPr').length > 1 || paragraphChildren.some(child => child !== run && (child.namespaceURI !== NS.word || child.localName !== 'pPr' || !properties(child, paragraphProperties)))) return undefined
  if (!runChildren || runChildren.filter(child => child === drawing).length !== 1 || runChildren.filter(child => child.localName === 'rPr').length > 1 || runChildren.some(child => child !== drawing && (child.namespaceURI !== NS.word || child.localName !== 'rPr' || !properties(child, runProperties)))) return undefined
  if (!drawingChildren || drawingChildren.length !== 1 || drawingChildren[0].namespaceURI !== WP || drawingChildren[0].localName !== 'inline' || descendants(drawing, WP, 'anchor').length || descendants(paragraph, NS.word, 'drawing').length !== 1 || descendants(drawing, NS.word, '*').length) return undefined
  const pictures = descendants(drawing, PIC, 'pic'), blips = descendants(drawing, NS.drawing, 'blip'), data = descendants(drawing, NS.drawing, 'graphicData')
  if (pictures.length !== 1 || blips.length !== 1 || data.length !== 1 || data[0].getAttribute('uri') !== PIC || elements(data[0])?.length !== 1 || pictures[0].parentNode !== data[0] || blips[0].hasAttributeNS(NS.officeRelationship, 'link')) return undefined
  const part = pkg.relationships(pkg.main()).get(blips[0].getAttributeNS(NS.officeRelationship, 'embed') ?? '')
  return part && pkg.parts[part] ? paragraph : undefined
}

/** Move the original paragraph node one adjacent body block; no image or relationship writer. */
export function moveDocxImage(pkg: OfficePackage, body: Element, edit: Extract<DocxAdvancedEdit, { type: 'moveImage' }>) {
  // The same global drawing order is used by inspectDocxImages, including
  // unsupported/floating entries that the visual inspector does not expose.
  const drawing = descendants(body, NS.word, 'drawing')[edit.image]
  if (!drawing) throw docxEditError('图片定位已失效，请刷新文档后重新选择图片。')
  const paragraph = standaloneParagraph(pkg, body, drawing)
  if (!paragraph) throw docxEditError('只能移动独占普通正文段落的行内图片；混排、浮动、域、范围标记或修订结构保持原样。')
  let adjacent: Node | null = edit.direction === 'up' ? paragraph.previousSibling : paragraph.nextSibling
  while (adjacent?.nodeType === 3 && !adjacent.textContent?.trim()) adjacent = edit.direction === 'up' ? adjacent.previousSibling : adjacent.nextSibling
  if (!adjacent || adjacent.nodeType === 1 && (adjacent as Element).namespaceURI === NS.word && (adjacent as Element).localName === 'sectPr') throw docxEditError('图片已到达正文首尾或分节边界，不能继续向该方向移动。')
  const target = adjacent as Element
  if (adjacent.nodeType !== 1 || target.namespaceURI !== NS.word || !['p', 'tbl'].includes(target.localName) || descendants(target, NS.word, 'drawing').length || !(target.localName === 'p' ? textParagraph(target) : tableBlock(target))) {
    throw docxEditError('相邻内容含绘图、分节、域、范围标记、修订或未支持结构，图片移动未应用；原件保持原样。')
  }
  // Every check precedes this single mutation. Crossing no other drawing also
  // keeps the global image index stable for focus, references and subsequent edits.
  body.insertBefore(paragraph, edit.direction === 'up' ? target : target.nextSibling)
}
