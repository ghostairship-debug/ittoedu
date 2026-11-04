import type { DocxAdvancedEdit } from '../../../shared/workbench/docxAdvancedEditing'
import { UserFacingError } from '../../../shared/errors'
import { children, descendants, NS, textOf } from './officePackage'
import { sectionElements } from './docxLinksAndPages'

const sectionAttributes: Record<string, string[]> = {
  type: ['val'], pgSz: ['w', 'h', 'orient', 'code'], pgMar: ['top', 'right', 'bottom', 'left', 'header', 'footer', 'gutter'],
  pgNumType: ['fmt', 'start', 'chapStyle', 'chapSep'], cols: ['equalWidth', 'space', 'num', 'sep'], col: ['w', 'space'],
  titlePg: ['val'], docGrid: ['type', 'linePitch', 'charSpace'], bidi: ['val'], rtlGutter: ['val'], textDirection: ['val'],
  vAlign: ['val'], noEndnote: ['val'], formProt: ['val'], paperSrc: ['first', 'other'], headerReference: ['type'], footerReference: ['type'], printerSettings: [],
}
function refusal(message: string): never { throw new UserFacingError('无法插入分页或分节', message, '请将光标放在可编辑的普通正文段落；复杂原件设置可在原软件中调整。') }
function checkSection(section: Element) {
  if (Array.from(section.attributes).some(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/' && (attr.namespaceURI !== NS.word || !['rsidR', 'rsidRPr', 'rsidSect'].includes(attr.localName)))) refusal('原节含未支持的扩展或修订属性，分节操作未应用。')
  const check = (node: Element) => {
    const allowed = sectionAttributes[node.localName]
    if (node.namespaceURI !== NS.word || !allowed || Array.from(node.attributes).some(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/' && !(attr.namespaceURI === NS.word && allowed.includes(attr.localName)) && !(attr.namespaceURI === NS.officeRelationship && attr.localName === 'id' && ['headerReference', 'footerReference', 'printerSettings'].includes(node.localName)))) refusal('原节含复杂或未知设置，分节操作未应用；原结构已保留。')
    if (node.localName.endsWith('Reference') && (!['default', 'first', 'even'].includes(node.getAttributeNS(NS.word, 'type') ?? '') || !node.getAttributeNS(NS.officeRelationship, 'id'))) refusal('原节的页眉页脚引用无法可靠识别，分节操作未应用。')
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3 && !child.textContent?.trim()) continue
      if (child.nodeType !== 1 || node.localName !== 'cols' || (child as Element).localName !== 'col') refusal('原节含复杂或未知设置，分节操作未应用；原结构已保留。')
      check(child as Element)
    }
  }
  const seen = new Set<string>()
  for (const child of Array.from(section.childNodes)) {
    if (child.nodeType === 3 && !child.textContent?.trim()) continue
    if (child.nodeType !== 1) refusal('原节含无法可靠复制的结构，分节操作未应用。')
    const node = child as Element, key = node.localName + (node.localName.endsWith('Reference') ? ':' + node.getAttributeNS(NS.word, 'type') : '')
    if (seen.has(key)) refusal('原节含重复属性，分节操作未应用。')
    seen.add(key); check(node)
  }
}
function paragraphProperties(paragraph: Element) {
  let properties = children(paragraph, NS.word, 'pPr')[0]
  if (!properties) { properties = paragraph.ownerDocument.createElementNS(NS.word, 'w:pPr'); paragraph.insertBefore(properties, paragraph.firstChild) }
  return properties
}
function pageBefore(paragraph: Element, value: boolean) {
  const properties = paragraphProperties(paragraph)
  let node = children(properties, NS.word, 'pageBreakBefore')[0]
  if (!node) { node = paragraph.ownerDocument.createElementNS(NS.word, 'w:pageBreakBefore'); properties.insertBefore(node, children(properties, NS.word, '*').find(child => !['pStyle', 'keepNext', 'keepLines'].includes(child.localName)) ?? null) }
  node.setAttributeNS(NS.word, 'w:val', value ? '1' : '0')
}

/** Reuse the existing safe paragraph/run splitter. A new section keeps the
 * old section's start properties on its prefix and sets the suffix start type. */
export function insertDocxBreak(body: Element, edit: Extract<DocxAdvancedEdit, { type: 'insertBreak' }>, split: (paragraph: Element, offset: number) => Element) {
  const paragraph = descendants(body, NS.word, 'p')[edit.index], message = '请选择普通正文段落中的光标位置；含对象、范围标记或原分节的段落保持原样。'
  if (!paragraph || paragraph.parentNode !== body || Array.from(paragraph.childNodes).some(child => child.nodeType === 3 ? !!child.textContent?.trim() : child.nodeType !== 1 || (child as Element).namespaceURI !== NS.word || !['pPr', 'r'].includes((child as Element).localName)) ||
    children(paragraph, NS.word, 'r').some(run => Array.from(run.childNodes).some(child => child.nodeType === 3 ? !!child.textContent?.trim() : child.nodeType !== 1 || (child as Element).namespaceURI !== NS.word || !['rPr', 't'].includes((child as Element).localName))) ||
    ['sectPr', 'pPrChange', 'rPrChange', 'ins', 'del'].some(name => descendants(paragraph, NS.word, name).length)) refusal(message)
  const text = textOf(paragraph, NS.word)
  if (edit.offset > text.length || edit.offset > 0 && edit.offset < text.length && /[\uD800-\uDBFF]/.test(text[edit.offset - 1]) && /[\uDC00-\uDFFF]/.test(text[edit.offset])) refusal('分页或分节位置必须位于完整字符边界。')
  let section: Element | undefined
  if (edit.kind !== 'page') {
    const nodes: Node[] = Array.from(body.childNodes), at = nodes.indexOf(paragraph)
    const sections = sectionElements(body)
    section = sections.find(section => section.parentNode === body || nodes.indexOf(section.parentNode!.parentNode!) >= at)
    if (!section) {
      if (sections.length) refusal('不能可靠识别当前节的结束位置，原结构已保留。')
      section = body.ownerDocument.createElementNS(NS.word, 'w:sectPr')
    }
    checkSection(section)
  }
  const following = split(paragraph, edit.offset)
  // A fresh paragraph has no inherited editing identity.
  for (const name of ['paraId', 'textId']) following.removeAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', name)
  body.insertBefore(following, paragraph.nextSibling)
  if (edit.kind === 'page') { pageBefore(following, true); return }
  if (!section!.parentNode) body.appendChild(section!)
  paragraphProperties(paragraph).appendChild(section!.cloneNode(true))
  let start = children(section!, NS.word, 'type')[0]
  if (!start) { start = body.ownerDocument.createElementNS(NS.word, 'w:type'); section!.insertBefore(start, children(section!, NS.word, '*').find(node => !['headerReference', 'footerReference', 'footnotePr', 'endnotePr'].includes(node.localName)) ?? null) }
  // w:type controls this (suffix) section relative to its preceding section.
  start.setAttributeNS(NS.word, 'w:val', edit.kind)
  children(section!, NS.word, 'pgNumType')[0]?.removeAttributeNS(NS.word, 'start')
  pageBefore(following, false)
}
