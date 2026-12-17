import { serializeEditDoc } from '@web-ppt/edit-core/save'
import { disposeOpcPackage, patchOpcPackage } from '@web-ppt/edit-core/opc'
import { findXmlChild, parseXmlTree, serializeXmlTreeBytes, setXmlAttribute, xmlElementChildren } from '@web-ppt/edit-core/xml'

const presentation = 'ppt/presentation.xml'
const officeRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** Some source decks declare xmlns:r on individual slide entries. The
 * editor creates new siblings with r:id but no declaration in scope.
 * Close only those unbound attributes in the outgoing package. */
export async function serializePptxCanvas(doc: Parameters<typeof serializeEditDoc>[0]) {
  const result = await serializeEditDoc(doc)
  const bytes = result.package.parts[presentation]
  if (!bytes) return result
  let keepResult = false
  try {
    const xml = parseXmlTree(bytes)
    const list = findXmlChild(xml.root, { localName: 'sldIdLst' })
    let changed = false
    if (list) for (const slide of xmlElementChildren(list, { localName: 'sldId' })) {
      if (!slide.attributes.some(attribute => attribute.name === 'r:id' && !attribute.namespaceUri)) continue
      setXmlAttribute(slide, 'xmlns:r', officeRelationships)
      changed = true
    }
    if (changed) return patchOpcPackage(result.package, { [presentation]: serializeXmlTreeBytes(xml) })
    keepResult = true
    return result
  } finally {
    if (!keepResult && result.package !== doc.package) disposeOpcPackage(result.package)
  }
}
