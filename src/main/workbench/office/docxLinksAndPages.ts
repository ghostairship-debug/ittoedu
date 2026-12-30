import { docxEditError } from './docxEditErrors'
import path from 'node:path'
import { strToU8 } from 'fflate'
import type { DocxAdvancedEdit, DocxSectionSettings } from '../../../shared/workbench/docxAdvancedEditing'
import { children, descendants, NS, OfficePackage, textOf } from './officePackage'

function relPath(pkg: OfficePackage) { const main = pkg.main(); return path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels') }
export function readDocxHyperlink(pkg: OfficePackage, run: Element): string | undefined {
  let parent = run.parentNode as Element | null
  while (parent && parent.localName !== 'p') {
    if (parent.namespaceURI === NS.word && parent.localName === 'hyperlink') {
      const id = parent.getAttributeNS(NS.officeRelationship, 'id'), path = relPath(pkg)
      if (!id) {
        const anchor = parent.getAttributeNS(NS.word, 'anchor')
        return anchor && !/[\s#]/.test(anchor) ? '#' + anchor : undefined
      }
      if (!pkg.parts[path]) return undefined
      const relation = descendants(pkg.xml(path), NS.relationship, 'Relationship').find(item => item.getAttribute('Id') === id && item.getAttribute('Type')?.endsWith('/hyperlink') && item.getAttribute('TargetMode') === 'External')
      const url = relation?.getAttribute('Target') ?? undefined
      return url && /^(https?:\/\/|mailto:)[^\s]+$/i.test(url) ? url : undefined
    }
    parent = parent.parentNode as Element | null
  }
  return undefined
}
function linkRelation(pkg: OfficePackage, url: string) {
  const path = relPath(pkg)
  if (!pkg.parts[path]) pkg.setBinary(path, strToU8(`<Relationships xmlns="${NS.relationship}"/>`))
  const xml = pkg.xml(path), relations = descendants(xml, NS.relationship, 'Relationship')
  const existing = relations.find(item => item.getAttribute('Type')?.endsWith('/hyperlink') && item.getAttribute('TargetMode') === 'External' && item.getAttribute('Target') === url)
  if (existing) return existing.getAttribute('Id')!
  let index = 1; while (relations.some(item => item.getAttribute('Id') === `rId${index}`)) index++
  const relation = xml.createElementNS(NS.relationship, 'Relationship')
  relation.setAttribute('Id', `rId${index}`); relation.setAttribute('Type', `${NS.officeRelationship}/hyperlink`); relation.setAttribute('TargetMode', 'External'); relation.setAttribute('Target', url)
  xml.documentElement.appendChild(relation); pkg.write(path)
  return `rId${index}`
}

export function plainTextRun(run: Element) {
  return Array.from(run.childNodes).every(child => child.nodeType !== 1 ||
    (child as Element).namespaceURI === NS.word && ['rPr', 't'].includes((child as Element).localName))
}
function paragraphLink(paragraph: Element, link: Element) {
  return link.namespaceURI === NS.word && link.localName === 'hyperlink' && link.parentNode === paragraph &&
    Array.from(link.childNodes).every(child => child.nodeType === 1
      ? (child as Element).namespaceURI === NS.word && (child as Element).localName === 'r'
      : child.nodeType === 3 && !child.textContent?.trim())
}
export function plainTextLink(paragraph: Element, link: Element) {
  return paragraphLink(paragraph, link) && children(link, NS.word, 'r').every(plainTextRun)
}
/** Keep the cleared runs and their formatting. A leftover wrapper would still
 * block paragraph splits. A link containing an image is never empty. */
export function unwrapClearedLink(paragraph: Element, link: Element) {
  if (!plainTextLink(paragraph, link) || textOf(link, NS.word)) return
  while (link.firstChild) paragraph.insertBefore(link.firstChild, link)
  paragraph.removeChild(link)
}

/** The caller splits the run boundaries first; only these runs are moved. */
export function applyDocxHyperlink(pkg: OfficePackage, paragraph: Element, from: number, to: number, url: string | null) {
  let offset = 0
  const selected = new Set(descendants(paragraph, NS.word, 'r').filter(run => { const start = offset, length = textOf(run, NS.word).length; offset += length; return length > 0 && offset > from && start < to }))
  for (const run of selected) {
    if (!plainTextRun(run)) throw docxEditError('链接文字与图片或其他原件对象共用结构；请选择独立文字，原件对象仍保留。')
    const parent = run.parentNode as Element
    if (parent !== paragraph && !paragraphLink(paragraph, parent)) throw docxEditError('链接范围包含受保护的嵌套结构，原件已保留。')
  }
  const xml = paragraph.ownerDocument
  const anchor = url?.startsWith('#') ? url.slice(1) : undefined
  // A clipboard fragment can come from another document. Only bind a local
  // jump if the destination really exists here, never as an external URL.
  const bookmark = anchor && descendants(xml, NS.word, 'bookmarkStart').some(node => node.getAttributeNS(NS.word, 'name') === anchor)
  const id = url && !anchor ? linkRelation(pkg, url) : null
  const wrap = (run: Element) => {
    if (!id && !bookmark) return run
    const link = xml.createElementNS(NS.word, 'w:hyperlink')
    if (id) link.setAttributeNS(NS.officeRelationship, 'r:id', id)
    else link.setAttributeNS(NS.word, 'w:anchor', anchor!)
    link.setAttributeNS(NS.word, 'w:history', '1')
    link.appendChild(run)
    return link
  }
  for (const child of [...Array.from(paragraph.childNodes)]) {
    if (child.nodeType !== 1) continue
    const node = child as Element
    if (node.localName === 'r' && selected.has(node) && (id || bookmark)) {
      const marker = xml.createComment('link-position'); paragraph.insertBefore(marker, node); paragraph.insertBefore(wrap(node), marker); paragraph.removeChild(marker)
    } else if (node.localName === 'hyperlink' && descendants(node, NS.word, 'r').some(run => selected.has(run))) {
      let retained: Element | null = null
      for (const run of [...children(node, NS.word, 'r')]) {
        if (selected.has(run)) {
          if (retained) unwrapClearedLink(paragraph, retained)
          retained = null
          paragraph.insertBefore(wrap(run), node)
        }
        else { if (!retained) { retained = node.cloneNode(false) as Element; paragraph.insertBefore(retained, node) } retained.appendChild(run) }
      }
      if (retained) unwrapClearedLink(paragraph, retained)
      paragraph.removeChild(node)
    }
  }
}

export function sectionElements(body: Element) {
  return descendants(body, NS.word, 'sectPr').filter(section => {
    const parent = section.parentNode as Element | null
    return parent === body || parent?.localName === 'pPr' && parent.parentNode?.parentNode === body
  })
}
const mm = (twips: number) => Math.round(twips * 25.4 / 1440 * 100) / 100
const twips = (mm: number) => String(Math.round(mm * 1440 / 25.4))
export function readDocxSections(body: Element): DocxSectionSettings[] {
  const paragraphs = descendants(body, NS.word, 'p'); let startParagraph = 0
  return sectionElements(body).map((section, index) => {
    const size = children(section, NS.word, 'pgSz')[0], margin = children(section, NS.word, 'pgMar')[0]
    const number = (node: Element | undefined, key: string, fallback: number) => node?.hasAttributeNS(NS.word, key) ? Number(node.getAttributeNS(NS.word, key)) : fallback
    const ending = section.parentNode === body ? undefined : section.parentNode?.parentNode as Element | undefined, endParagraph = ending ? paragraphs.indexOf(ending) : paragraphs.length - 1
    const navigation = { startParagraph, ...(endParagraph >= 0 ? { endParagraph } : {}), startType: children(section, NS.word, 'type')[0]?.getAttributeNS(NS.word, 'val') ?? 'nextPage' }
    startParagraph = endParagraph + 1 + (ending ? descendants(ending, NS.word, 'p').length : 0)
    return { index, ...navigation, width: mm(number(size, 'w', 12240)), height: mm(number(size, 'h', 15840)), orientation: size?.getAttributeNS(NS.word, 'orient') === 'landscape' ? 'landscape' : 'portrait',
      margins: { top: mm(number(margin, 'top', 1440)), bottom: mm(number(margin, 'bottom', 1440)), left: mm(number(margin, 'left', 1440)), right: mm(number(margin, 'right', 1440)) } }
  })
}
export function applyDocxPageSetup(body: Element, edit: Extract<DocxAdvancedEdit, { type: 'pageSetup' }>) {
  let section = sectionElements(body)[edit.section]
  if (!section && edit.section === 0 && !sectionElements(body).length) { section = body.ownerDocument.createElementNS(NS.word, 'w:sectPr'); body.appendChild(section) }
  if (!section) throw docxEditError('页面节不存在，请刷新文档后重试。')
  const current = readDocxSections(body)[edit.section], next = { ...current, ...edit, margins: { ...current.margins, ...edit.margins } }
  if (edit.orientation && edit.width === undefined && edit.height === undefined && edit.orientation !== current.orientation) [next.width, next.height] = [current.height, current.width]
  if (next.margins.left + next.margins.right >= next.width || next.margins.top + next.margins.bottom >= next.height) throw docxEditError('页边距之和必须小于纸张尺寸。')
  const ensure = (name: string, beforeNames: string[]) => {
    let property = children(section, NS.word, name)[0]
    if (!property) { property = body.ownerDocument.createElementNS(NS.word, `w:${name}`); section.insertBefore(property, children(section, NS.word, '*').find(item => beforeNames.includes(item.localName)) ?? null) }
    return property
  }
  const size = ensure('pgSz', ['pgMar', 'paperSrc', 'pgBorders', 'lnNumType', 'pgNumType', 'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange'])
  size.setAttributeNS(NS.word, 'w:w', twips(next.width)); size.setAttributeNS(NS.word, 'w:h', twips(next.height)); size.setAttributeNS(NS.word, 'w:orient', next.orientation)
  const margin = ensure('pgMar', ['paperSrc', 'pgBorders', 'lnNumType', 'pgNumType', 'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange'])
  for (const edge of ['top', 'bottom', 'left', 'right'] as const) margin.setAttributeNS(NS.word, `w:${edge}`, twips(next.margins[edge]))
  for (const [name, fallback] of [['header', '720'], ['footer', '720'], ['gutter', '0']]) if (!margin.hasAttributeNS(NS.word, name)) margin.setAttributeNS(NS.word, `w:${name}`, fallback)
}
