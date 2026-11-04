import type { DocxInlineImage } from '../../../shared/workbench/docxAdvancedEditing'
import path from 'node:path'
import { children, descendants, NS, type OfficePackage } from './officePackage'

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
const paragraphProperties = new Set(['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'widowControl', 'numPr', 'spacing', 'ind', 'jc', 'outlineLvl', 'rPr'])
const runProperties = new Set(['rFonts', 'b', 'bCs', 'i', 'iCs', 'u', 'strike', 'sz', 'szCs', 'color', 'highlight', 'vertAlign', 'lang', 'noProof'])
const elements = (node: Element) => Array.from(node.childNodes).filter(child => child.nodeType === 1) as Element[]
const only = (node: Element, namespace: string, names: Set<string>) => elements(node).every(child => child.namespaceURI === namespace && names.has(child.localName))
function representedSpacing(node: Element) {
  const allowed = node.localName === 'spacing' ? new Set(['before', 'after', 'line', 'lineRule', 'beforeAutospacing', 'afterAutospacing']) : new Set(['left', 'right', 'firstLine', 'hanging'])
  if (node.localName === 'ind' && node.hasAttributeNS(NS.word, 'firstLine') && node.hasAttributeNS(NS.word, 'hanging')) return false
  return Array.from(node.attributes).every(attr => {
    if (attr.namespaceURI === 'http://www.w3.org/2000/xmlns/') return true
    if (attr.namespaceURI !== NS.word || !allowed.has(attr.localName)) return false
    if (attr.localName === 'lineRule') return attr.value === 'auto'
    if (attr.localName.endsWith('Autospacing')) return ['0', 'false', 'off'].includes(attr.value)
    return /^\d+$/.test(attr.value) && Number.isFinite(Number(attr.value)) && (attr.localName !== 'line' || Number(attr.value) > 0)
  })
}
function simpleRunProperties(node: Element) {
  return only(node, NS.word, runProperties) && elements(node).every(child => elements(child).length === 0)
}
function simpleParagraphProperties(node: Element) {
  return only(node, NS.word, paragraphProperties) && elements(node).every(child => {
    if (child.localName === 'rPr') return simpleRunProperties(child)
    if (child.localName === 'numPr') return only(child, NS.word, new Set(['ilvl', 'numId'])) && elements(child).every(value => elements(value).length === 0)
    if (['spacing', 'ind'].includes(child.localName) && !representedSpacing(child)) return false
    return elements(child).length === 0
  })
}
function ordinaryPicture(drawing: Element) {
  const top = elements(drawing)
  if (top.length !== 1 || top[0].namespaceURI !== WP || top[0].localName !== 'inline') return false
  const names = new Map([
    [WP, new Set(['inline', 'extent', 'effectExtent', 'docPr', 'cNvGraphicFramePr'])],
    [PIC, new Set(['pic', 'nvPicPr', 'cNvPr', 'cNvPicPr', 'blipFill', 'spPr'])],
    [NS.drawing, new Set(['graphic', 'graphicData', 'graphicFrameLocks', 'picLocks', 'blip', 'stretch', 'fillRect', 'xfrm', 'off', 'ext', 'prstGeom', 'avLst'])],
  ])
  const visit = (node: Element): boolean => {
    if (!names.get(node.namespaceURI ?? '')?.has(node.localName)) return false
    if (node.localName === 'prstGeom' && node.getAttribute('prst') !== 'rect') return false
    if (node.localName === 'graphicData' && node.getAttribute('uri') !== PIC) return false
    if (node.localName === 'blip' && node.hasAttributeNS(NS.officeRelationship, 'link')) return false
    if (node.localName === 'xfrm' && ['rot', 'flipH', 'flipV'].some(name => node.hasAttribute(name) && !['0', 'false', 'off'].includes(node.getAttribute(name) ?? ''))) return false
    if (['effectExtent', 'fillRect', 'off'].includes(node.localName) && Array.from(node.attributes).some(attr => !attr.namespaceURI && Number(attr.value) !== 0)) return false
    return elements(node).every(visit)
  }
  return visit(top[0]) && descendants(drawing, PIC, 'pic').length === 1 && descendants(drawing, NS.drawing, 'blip').length === 1
}
function ordinaryTable(table: Element) {
  // These properties are not represented by the current ordinary table view.
  if (['tblpPr', 'trHeight', 'textDirection', 'vAlign', 'noWrap', 'tcFitText', 'tblPrChange', 'trPrChange', 'tcPrChange'].some(name => descendants(table, NS.word, name).length)) return false
  if (descendants(table, NS.word, 'tbl').length) return false
  const propertySafe = (property: Element) => ['tblBorders', 'tcBorders', 'tblCellMar'].includes(property.localName)
    ? only(property, NS.word, new Set(['top', 'left', 'bottom', 'right', 'start', 'end', ...(property.localName === 'tblCellMar' ? [] : ['insideH', 'insideV'])])) && elements(property).every(side => elements(side).length === 0)
    : elements(property).length === 0
  if (descendants(table, NS.word, 'tcPr').some(properties => !only(properties, NS.word, new Set(['tcW', 'gridSpan', 'vMerge', 'shd', 'tcBorders'])) || !elements(properties).every(propertySafe))) return false
  if (descendants(table, NS.word, 'trPr').some(properties => !only(properties, NS.word, new Set(['cantSplit', 'tblHeader'])) || !elements(properties).every(propertySafe))) return false
  if (descendants(table, NS.word, 'tblGrid').some(grid => !only(grid, NS.word, new Set(['gridCol'])) || elements(grid).some(column => elements(column).length))) return false
  const properties = children(table, NS.word, 'tblPr')[0]
  return !properties || only(properties, NS.word, new Set(['tblStyle', 'tblW', 'jc', 'tblInd', 'tblBorders', 'shd', 'tblLayout', 'tblCellMar', 'tblLook', 'tblCaption', 'tblDescription'])) && elements(properties).every(propertySafe)
}

function packageLayoutGuard(pkg?: OfficePackage) {
  let styles: Document | undefined, supported = true
  try {
    if (pkg) {
      const main = pkg.main(), relPart = path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels')
      const relations = pkg.parts[relPart] ? descendants(pkg.xml(relPart), NS.relationship, 'Relationship') : [], targets = pkg.relationships(main)
      const part = (kind: string) => {
        const matches = relations.filter(value => value.getAttribute('Type')?.endsWith('/' + kind))
        if (matches.length > 1) throw new Error('Ambiguous layout part')
        if (!matches.length) return undefined
        const target = targets.get(matches[0].getAttribute('Id') ?? '')
        if (!target || !pkg.parts[target]) throw new Error('Missing layout part')
        return pkg.xml(target)
      }
      const settings = part('settings'); styles = part('styles')
      supported = !settings || !['mirrorMargins', 'gutterAtTop', 'bookFoldPrinting', 'bookFoldRevPrinting', 'bookFoldPrintingSheets'].some(name => descendants(settings, NS.word, name).some(node => !['0', 'false', 'off'].includes(node.getAttributeNS(NS.word, 'val') || '1')))
    }
  } catch { supported = false }
  const all = styles ? descendants(styles, NS.word, 'style') : [], byId = new Map<string, Element>(), duplicate = new Set<string>()
  for (const style of all) { const id = style.getAttributeNS(NS.word, 'styleId') ?? ''; if (byId.has(id)) duplicate.add(id); byId.set(id, style) }
  const normal = all.find(style => style.getAttributeNS(NS.word, 'type') === 'paragraph' && ['1', 'true', 'on'].includes(style.getAttributeNS(NS.word, 'default') ?? ''))?.getAttributeNS(NS.word, 'styleId')
  const normalTable = all.find(style => style.getAttributeNS(NS.word, 'type') === 'table' && ['1', 'true', 'on'].includes(style.getAttributeNS(NS.word, 'default') ?? ''))?.getAttributeNS(NS.word, 'styleId')
  const defaults = styles && descendants(styles, NS.word, 'docDefaults')[0]
  return (paragraph: Element) => {
    if (!supported) return false
    const direct = children(paragraph, NS.word, 'pPr')[0]
    const propertiesSafe = (owner: Element | undefined) => !owner || descendants(owner, NS.word, 'pPr').every(properties => simpleParagraphProperties(properties) && ['pageBreakBefore', 'keepNext'].every(name => {
      const inherited = children(properties, NS.word, name)[0]
      return !inherited || ['0', 'false', 'off'].includes(inherited.getAttributeNS(NS.word, 'val') ?? '') || !!(direct && children(direct, NS.word, name).length)
    })) && descendants(owner, NS.word, 'rPr').every(simpleRunProperties)
    if (!propertiesSafe(defaults)) return false
    const chain = (first: string | null | undefined, type: 'paragraph' | 'table') => {
      let id = first; const seen = new Set<string>()
      while (id) {
        const style = byId.get(id)
        if (!style || duplicate.has(id) || seen.has(id) || style.getAttributeNS(NS.word, 'type') !== type || !propertiesSafe(style)) return false
        if (type === 'table' && (descendants(style, NS.word, 'tblStylePr').length || !ordinaryTable(style))) return false
        seen.add(id); id = children(style, NS.word, 'basedOn')[0]?.getAttributeNS(NS.word, 'val')
      }
      return true
    }
    if (!chain(direct && children(direct, NS.word, 'pStyle')[0]?.getAttributeNS(NS.word, 'val') || normal, 'paragraph')) return false
    let parent = paragraph.parentNode as Element | null
    while (parent && parent.namespaceURI === NS.word && parent.localName !== 'body') {
      if (parent.localName === 'tbl') {
        const properties = children(parent, NS.word, 'tblPr')[0]
        if (!chain(properties && children(properties, NS.word, 'tblStyle')[0]?.getAttributeNS(NS.word, 'val') || normalTable, 'table')) return false
      }
      parent = parent.parentNode as Element | null
    }
    return true
  }
}

/** Read-only eligibility for the limited HTML pagination view. It never grants
 * edit permission and never writes, normalizes or removes original structures. */
export function readDocxPaginationSafety(body: Element, images: Map<Element, DocxInlineImage[]>, pkg?: OfficePackage): Map<Element, boolean> {
  const sections = descendants(body, NS.word, 'sectPr')
  const section = sections.length === 1 && sections[0].parentNode === body ? sections[0] : undefined
  // A missing docGrid type means "default" (no grid); its stored linePitch is
  // not active. Active East Asian grids are not represented by the HTML view.
  const ordinarySection = !!section && only(section, NS.word, new Set(['pgSz', 'pgMar', 'cols', 'type', 'headerReference', 'footerReference', 'titlePg', 'pgNumType', 'printerSettings', 'docGrid'])) &&
    !children(section, NS.word, 'pgMar').some(margin => Number(margin.getAttributeNS(NS.word, 'gutter') || 0) !== 0) &&
    children(section, NS.word, 'docGrid').every(grid => (!grid.hasAttributeNS(NS.word, 'type') || grid.getAttributeNS(NS.word, 'type') === 'default') && elements(grid).length === 0)
  const tableCache = new Map<Element, boolean>()
  const packageSafe = packageLayoutGuard(pkg)
  return new Map(descendants(body, NS.word, 'p').map(paragraph => {
    const known = images.get(paragraph) ?? [], drawings = descendants(paragraph, NS.word, 'drawing')
    const run = (node: Element) => only(node, NS.word, new Set(['rPr', 't', 'drawing'])) && elements(node).every(child => child.localName === 'rPr' ? simpleRunProperties(child) : child.localName === 'drawing' ? ordinaryPicture(child) : elements(child).length === 0)
    const safe = ordinarySection && packageSafe(paragraph) && drawings.length === known.length && elements(paragraph).every(child => {
      if (child.namespaceURI !== NS.word) return false
      if (child.localName === 'pPr') return simpleParagraphProperties(child)
      if (child.localName === 'r') return run(child)
      if (child.localName === 'hyperlink') return only(child, NS.word, new Set(['r'])) && elements(child).every(run)
      return false
    })
    let parent = paragraph.parentNode as Element | null, tableSafe = true
    while (parent && parent !== body) {
      if (parent.namespaceURI === NS.word && parent.localName === 'tbl') {
        if (!tableCache.has(parent)) tableCache.set(parent, ordinaryTable(parent))
        tableSafe &&= tableCache.get(parent)!
      } else if (parent.namespaceURI !== NS.word || !['tc', 'tr'].includes(parent.localName)) tableSafe = false
      parent = parent.parentNode as Element | null
    }
    return [paragraph, safe && tableSafe] as const
  }))
}
