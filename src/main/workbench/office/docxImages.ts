import { docxEditError } from './docxEditErrors'
import path from 'node:path'
import { strToU8 } from 'fflate'
import type { DocxAdvancedEdit, DocxInlineImage } from '../../../shared/workbench/docxAdvancedEditing'
import { OMML_NAMESPACE } from '../../../shared/document/omml'
import { children, descendants, NS, OfficePackage } from './officePackage'

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
const maxImageBytes = 5 * 1024 * 1024
function node(xml: Document, namespace: string, name: string, attributes: Record<string, string> = {}) {
  const value = xml.createElementNS(namespace, name)
  for (const [name, text] of Object.entries(attributes)) value.setAttribute(name, text)
  return value
}
function imageMime(bytes: Uint8Array) {
  if (bytes.length > maxImageBytes || bytes.length < 12) return undefined
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) return 'image/png' as const
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg' as const
  return undefined
}
function relPath(main: string) { return path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels') }
function inlinePicture(drawing: Element) {
  const inline = descendants(drawing, WP, 'inline')[0], pictures = descendants(drawing, PIC, 'pic'), blips = descendants(drawing, NS.drawing, 'blip')
  return inline && !descendants(drawing, WP, 'anchor').length && pictures.length === 1 && blips.length === 1 ? { inline, picture: pictures[0], blip: blips[0] } : undefined
}
export function inlinePosition(paragraph: Element, object: Element) {
  let offset = 0, order = 0, found = false
  const walk = (parent: Element) => { for (const child of Array.from(parent.childNodes)) {
    if (child === object) { found = true; return }
    if (found || child.nodeType !== 1) continue
    const element = child as Element
    if (element.namespaceURI === NS.word && element.localName === 'drawing' ||
        element.namespaceURI === OMML_NAMESPACE && element.localName === 'oMath') order++
    if (element.namespaceURI === NS.word && element.localName === 't') offset += element.textContent?.length ?? 0
    else walk(element)
  } }
  walk(paragraph); return { offset, order }
}
export function inspectDocxImages(pkg: OfficePackage, body: Element) {
  const drawings = descendants(body, NS.word, 'drawing'), relationships = pkg.relationships(pkg.main()), result = new Map<Element, DocxInlineImage[]>()
  for (const [index, drawing] of drawings.entries()) {
    const picture = inlinePicture(drawing)
    if (!picture) continue
    let paragraph = drawing.parentNode as Element | null
    while (paragraph && !(paragraph.namespaceURI === NS.word && paragraph.localName === 'p')) paragraph = paragraph.parentNode as Element | null
    if (!paragraph) continue
    const part = relationships.get(picture.blip.getAttributeNS(NS.officeRelationship, 'embed') ?? ''), bytes = part && pkg.parts[part], mime = bytes && imageMime(bytes)
    const extent = descendants(picture.inline, WP, 'extent')[0], docPr = descendants(picture.inline, WP, 'docPr')[0]
    const width = Number(extent?.getAttribute('cx')) / 36000, height = Number(extent?.getAttribute('cy')) / 36000
    if (!bytes || !mime || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue
    const image: DocxInlineImage = { index, name: docPr?.getAttribute('name') || path.posix.basename(part!), part, width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100,
      ...inlinePosition(paragraph, drawing), dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`, ...(docPr?.getAttribute('descr') ? { alt: docPr.getAttribute('descr')! } : {}) }
    result.set(paragraph, [...result.get(paragraph) ?? [], image])
  }
  return result
}

export function insertDocxImage(pkg: OfficePackage, body: Element, edit: Extract<DocxAdvancedEdit, { type: 'insertImage' }>) {
  const bytes = Uint8Array.from(Buffer.from(edit.base64, 'base64'))
  if (imageMime(bytes) !== edit.mime) throw docxEditError('请使用不超过 5 MB 的有效 PNG 或 JPEG 图片。')
  const anchor = edit.after < 0 ? undefined : descendants(body, NS.word, 'p')[edit.after]
  if (edit.after >= 0 && (!anchor || anchor.parentNode !== body)) throw docxEditError('请在正文段落后插入图片；表格内和浮动图片的原结构继续保留。')
  const main = pkg.main(), base = path.posix.dirname(main), extension = edit.mime === 'image/png' ? 'png' : 'jpg'
  let partIndex = 1, part = path.posix.join(base, `media/guoling-image-${partIndex}.${extension}`)
  while (pkg.parts[part]) part = path.posix.join(base, `media/guoling-image-${++partIndex}.${extension}`)
  pkg.setBinary(part, bytes)
  const relationshipsPath = relPath(main)
  if (!pkg.parts[relationshipsPath]) pkg.setBinary(relationshipsPath, strToU8(`<Relationships xmlns="${NS.relationship}"/>`))
  const relationships = pkg.xml(relationshipsPath), existing = descendants(relationships, NS.relationship, 'Relationship')
  let relationshipId = 1; while (existing.some(value => value.getAttribute('Id') === `rId${relationshipId}`)) relationshipId++
  relationships.documentElement.appendChild(node(relationships, NS.relationship, 'Relationship', { Id: `rId${relationshipId}`, Type: `${NS.officeRelationship}/image`, Target: path.posix.relative(base, part) })); pkg.write(relationshipsPath)
  const types = pkg.xml('[Content_Types].xml')
  if (!descendants(types, types.documentElement.namespaceURI!, 'Default').some(value => value.getAttribute('Extension')?.toLowerCase() === extension && value.getAttribute('ContentType') === edit.mime)) {
    types.documentElement.appendChild(node(types, types.documentElement.namespaceURI!, 'Override', { PartName: `/${part}`, ContentType: edit.mime })); pkg.write('[Content_Types].xml')
  }
  const xml = body.ownerDocument, paragraph = node(xml, NS.word, 'w:p'), run = node(xml, NS.word, 'w:r'), drawing = node(xml, NS.word, 'w:drawing')
  const inline = node(xml, WP, 'wp:inline', { distT: '0', distB: '0', distL: '0', distR: '0' }), cx = String(Math.round(edit.width * 36000)), cy = String(Math.round(edit.height * 36000))
  inline.appendChild(node(xml, WP, 'wp:extent', { cx, cy }))
  const docPrId = Math.max(0, ...descendants(xml, WP, 'docPr').map(value => Number(value.getAttribute('id')) || 0)) + 1
  inline.appendChild(node(xml, WP, 'wp:docPr', { id: String(docPrId), name: edit.name, descr: edit.alt ?? edit.name }))
  const frame = node(xml, WP, 'wp:cNvGraphicFramePr'); frame.appendChild(node(xml, NS.drawing, 'a:graphicFrameLocks', { noChangeAspect: '1' })); inline.appendChild(frame)
  const graphic = node(xml, NS.drawing, 'a:graphic'), data = node(xml, NS.drawing, 'a:graphicData', { uri: PIC }), picture = node(xml, PIC, 'pic:pic')
  const nonvisual = node(xml, PIC, 'pic:nvPicPr'); nonvisual.appendChild(node(xml, PIC, 'pic:cNvPr', { id: '0', name: edit.name })); nonvisual.appendChild(node(xml, PIC, 'pic:cNvPicPr')); picture.appendChild(nonvisual)
  const fill = node(xml, PIC, 'pic:blipFill'), blip = node(xml, NS.drawing, 'a:blip'); blip.setAttributeNS(NS.officeRelationship, 'r:embed', `rId${relationshipId}`); fill.appendChild(blip)
  const stretch = node(xml, NS.drawing, 'a:stretch'); stretch.appendChild(node(xml, NS.drawing, 'a:fillRect')); fill.appendChild(stretch); picture.appendChild(fill)
  const shape = node(xml, PIC, 'pic:spPr'), transform = node(xml, NS.drawing, 'a:xfrm'); transform.appendChild(node(xml, NS.drawing, 'a:off', { x: '0', y: '0' })); transform.appendChild(node(xml, NS.drawing, 'a:ext', { cx, cy })); shape.appendChild(transform)
  const geometry = node(xml, NS.drawing, 'a:prstGeom', { prst: 'rect' }); geometry.appendChild(node(xml, NS.drawing, 'a:avLst')); shape.appendChild(geometry); picture.appendChild(shape)
  data.appendChild(picture); graphic.appendChild(data); inline.appendChild(graphic); drawing.appendChild(inline); run.appendChild(drawing); paragraph.appendChild(run)
  body.insertBefore(paragraph, anchor ? anchor.nextSibling : body.firstChild)
}

export function resizeDocxImage(body: Element, edit: Extract<DocxAdvancedEdit, { type: 'imageSize' }>) {
  const drawing = descendants(body, NS.word, 'drawing')[edit.image], picture = drawing && inlinePicture(drawing)
  if (!picture) throw docxEditError('此图片不是可调整的行内图片，原有浮动或复合结构已保留。')
  const extent = descendants(picture.inline, WP, 'extent')[0], transform = descendants(picture.picture, NS.drawing, 'xfrm')[0], imageExtent = transform && children(transform, NS.drawing, 'ext')[0]
  for (const [attribute, millimeters] of [['cx', edit.width], ['cy', edit.height]] as const) {
    if (millimeters === undefined) continue
    if (!extent || !imageExtent) throw docxEditError('图片尺寸结构不完整，原件已保留。')
    const current = Number(extent.getAttribute(attribute)), requested = Math.round(millimeters * 36000)
    // Inspection/UI display two decimals. Reusing that current value for an alt
    // edit must preserve original EMU precision and any distinct inner geometry.
    if (requested === current || millimeters === Math.round(current / 36000 * 100) / 100) continue
    for (const target of [extent, imageExtent]) target.setAttribute(attribute, String(requested))
  }
  if (edit.alt !== undefined) { const properties = descendants(picture.inline, WP, 'docPr')[0]; if (properties) properties.setAttribute('descr', edit.alt) }
}
