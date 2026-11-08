import path from 'node:path'
import { children, descendants, NS, OfficePackage } from './officePackage'

const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math'

/** Make Word's implicit standalone-math layout explicit for PDF conversion.
 * This projection never becomes an author edit or a saved Office package. */
export function projectDocxDisplayMath(bytes: Uint8Array): Uint8Array {
  const pkg = new OfficePackage(bytes), main = pkg.main(), document = pkg.xml(main)
  const relPart = path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels')
  const related = (kind: string) => {
    const relation = pkg.parts[relPart] && descendants(pkg.xml(relPart), NS.relationship, 'Relationship')
      .find(node => node.getAttribute('Type')?.endsWith('/' + kind))
    const part = relation && pkg.relationships(main).get(relation.getAttribute('Id') ?? '')
    return part && pkg.parts[part] ? pkg.xml(part) : undefined
  }
  const settings = related('settings')
  // Keep an explicitly chosen document mathematics alignment on its current path.
  if (settings && descendants(settings, math, 'defJc').length) return bytes
  const styles = related('styles')
  const paragraphStyles = styles ? descendants(styles, NS.word, 'style')
    .filter(style => style.getAttributeNS(NS.word, 'type') === 'paragraph') : []
  const byId = new Map(paragraphStyles.map(style => [style.getAttributeNS(NS.word, 'styleId'), style]))
  const defaultStyle = paragraphStyles.find(style => style.hasAttributeNS(NS.word, 'default')
    && !['0', 'false', 'off'].includes(style.getAttributeNS(NS.word, 'default') ?? ''))?.getAttributeNS(NS.word, 'styleId')
  const aligned = (properties?: Element) => !!properties && children(properties, NS.word, 'jc').length > 0
  const defaults = styles && descendants(styles, NS.word, 'docDefaults')[0]
  const defaultAlignment = defaults && descendants(defaults, NS.word, 'pPr').some(aligned)
  const hasAlignment = (paragraph: Element) => {
    const properties = children(paragraph, NS.word, 'pPr')[0]
    if (defaultAlignment || aligned(properties)) return true
    let id = properties && children(properties, NS.word, 'pStyle')[0]?.getAttributeNS(NS.word, 'val') || defaultStyle
    const seen = new Set<string>()
    while (id && !seen.has(id)) {
      seen.add(id)
      const style = byId.get(id)
      if (!style) break
      if (aligned(children(style, NS.word, 'pPr')[0])) return true
      id = children(style, NS.word, 'basedOn')[0]?.getAttributeNS(NS.word, 'val')
    }
    return false
  }
  let changed = false
  for (const paragraph of descendants(document, NS.word, 'p')) {
    const equations = children(paragraph, math, 'oMath')
    if (equations.length !== 1 || hasAlignment(paragraph)) continue
    const equation = equations[0]!
    const standalone = Array.from(paragraph.childNodes).every(node => {
      if (node === equation || node.nodeType === 3 && !node.textContent?.trim()) return true
      if (node.nodeType !== 1) return node.nodeType === 8
      const element = node as Element
      if (element.namespaceURI !== NS.word) return false
      if (['pPr', 'bookmarkStart', 'bookmarkEnd'].includes(element.localName)) return true
      return element.localName === 'r' && children(element, NS.word, '*').every(child => child.localName === 'rPr'
        || child.localName === 't' && !child.textContent?.trim())
        && Array.from(element.childNodes).every(child => child.nodeType !== 1 || (child as Element).namespaceURI === NS.word)
    })
    if (!standalone) continue
    const wrapper = document.createElementNS(math, 'm:oMathPara'), properties = document.createElementNS(math, 'm:oMathParaPr')
    const alignment = document.createElementNS(math, 'm:jc'); alignment.setAttributeNS(math, 'm:val', 'center')
    properties.appendChild(alignment); wrapper.appendChild(properties)
    paragraph.insertBefore(wrapper, equation); wrapper.appendChild(equation)
    changed = true
  }
  if (!changed) return bytes
  pkg.write(main)
  return pkg.save()
}
