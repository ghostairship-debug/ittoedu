import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, degrees, type PDFPage } from 'pdf-lib'
import type { MediaFileContent, MediaFileOperation, MediaPoint } from '../../../shared/workbench/mediaFiles'

function rotation(page: PDFPage): number { return (page.getRotation().angle % 360 + 360) % 360 }
export function visiblePdfBox(page: PDFPage): { x: number; y: number; width: number; height: number } {
  const media = page.getMediaBox()
  const crop = page.getCropBox()
  const left = Math.max(media.x, crop.x)
  const bottom = Math.max(media.y, crop.y)
  const right = Math.min(media.x + media.width, crop.x + crop.width)
  const top = Math.min(media.y + media.height, crop.y + crop.height)
  return right > left && top > bottom
    ? { x: left, y: bottom, width: right - left, height: top - bottom }
    : media
}
export function preservePdfPageAttributes(page: PDFPage): void {
  const document = page.doc
  // Materialize effective page-tree attributes (including default rotation 0
  // and MediaBox fallback for CropBox) before reparenting so moving into a
  // different /Pages node never changes rotation, crop, or inherited resources.
  const resources = page.node.getInheritableAttribute(PDFName.of('Resources'))
  if (!page.node.has(PDFName.of('Resources')) && resources) {
    page.node.set(PDFName.of('Resources'), resources instanceof PDFRef ? resources : resources.clone(document.context))
  }
  const mediaBox = page.node.getInheritableAttribute(PDFName.of('MediaBox'))
  if (!page.node.has(PDFName.of('MediaBox')) && mediaBox) {
    page.node.set(PDFName.of('MediaBox'), mediaBox instanceof PDFRef ? mediaBox : mediaBox.clone(document.context))
  }
  if (!page.node.has(PDFName.of('CropBox'))) {
    const cropBox = page.node.getInheritableAttribute(PDFName.of('CropBox')) ?? mediaBox
    if (cropBox) page.node.set(PDFName.of('CropBox'), cropBox instanceof PDFRef ? cropBox : cropBox.clone(document.context))
  }
  if (!page.node.has(PDFName.of('Rotate'))) {
    const rotate = page.node.getInheritableAttribute(PDFName.of('Rotate'))
    page.node.set(PDFName.of('Rotate'), rotate ? (rotate instanceof PDFRef ? rotate : rotate.clone(document.context)) : PDFNumber.of(0))
  }
}
export function movePdfPageInPlace(document: PDFDocument, from: number, to: number, page: PDFPage = document.getPage(from)): void {
  if (from === to) return
  preservePdfPageAttributes(page)
  document.removePage(from)
  document.insertPage(to, page)
}
// pdf-lib mutates these arrays in place when normalizing and writing a page.
// Templates can share the indirect arrays, but each new mark belongs to one page.
export function preparePdfPageEdit(page: PDFPage): void {
  for (const key of [PDFName.Contents, PDFName.Annots]) {
    if (!(page.node.get(key) instanceof PDFRef)) continue
    const entries = page.node.lookup(key)
    if (entries instanceof PDFArray) page.node.set(key, entries.clone())
  }
}
function removePageWidgets(document: PDFDocument, page: PDFPage): void {
  const annots = page.node.Annots()
  const pageWidgets = new Set<string>()
  if (annots) {
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i)
      if (ref instanceof PDFRef) {
        const dict = document.context.lookupMaybe(ref, PDFDict)
        if (dict?.get(PDFName.of('Subtype'))?.toString() === '/Widget') pageWidgets.add(ref.toString())
      }
    }
  }
  const acroForm = document.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
  const fields = acroForm?.lookupMaybe(PDFName.of('Fields'), PDFArray)
  if (!fields) return
  const pageRef = page.ref?.toString()
  const prune = (array: PDFArray, opt?: PDFArray, inheritedFt?: string, inheritedFf = 0): number => {
    let removed = 0
    const syncOpt = !!opt && opt.size() === array.size()
    for (let i = array.size() - 1; i >= 0; i--) {
      const entry = array.get(i)
      if (!(entry instanceof PDFRef)) continue
      const field = document.context.lookupMaybe(entry, PDFDict)
      if (!field) continue
      const parentPage = field.get(PDFName.of('P'))
      const isPageWidget = pageWidgets.has(entry.toString()) || (parentPage instanceof PDFRef && !!pageRef && parentPage.toString() === pageRef)
      const ft = field.lookup(PDFName.of('FT'))?.toString() ?? inheritedFt
      const ffObj = field.lookup(PDFName.of('Ff'))
      const ff = ffObj instanceof PDFNumber ? ffObj.asNumber() : inheritedFf
      const kidsObj = field.lookup(PDFName.of('Kids'))
      const kids = kidsObj instanceof PDFArray ? kidsObj : undefined
      if (kids) {
        // Synchronize /Opt with widget /Kids only for radio-button groups
        // (never for choice dropdowns/listboxes or scalar /Opt values).
        const isRadio = ft === '/Btn' && (ff & 0x8000) !== 0 && (ff & 0x10000) === 0
        const optObj = isRadio ? field.lookup(PDFName.of('Opt')) : undefined
        const childOpt = optObj instanceof PDFArray ? optObj : undefined
        const removedKids = prune(kids, childOpt, ft, ff)
        if (removedKids > 0) {
          if (kids.size() === 0) {
            array.remove(i)
            if (syncOpt) opt.remove(i)
            removed++
          } else if (isRadio && field.has(PDFName.of('V'))) {
            const selected = field.lookup(PDFName.of('V'))?.toString()
            if (selected && selected !== '/Off') {
              let supported = false
              for (let j = 0; j < kids.size(); j++) {
                const kid = document.context.lookupMaybe(kids.get(j), PDFDict)
                const ap = kid?.lookupMaybe(PDFName.of('AP'), PDFDict)
                const normal = ap?.lookupMaybe(PDFName.of('N'), PDFDict)
                if (normal?.has(PDFName.of(selected.slice(1)))) { supported = true; break }
              }
              if (!supported) field.delete(PDFName.of('V'))
            }
          }
        }
      } else if (isPageWidget) {
        array.remove(i)
        if (syncOpt) opt.remove(i)
        removed++
      }
    }
    return removed
  }
  prune(fields)
}
function describe(pages: readonly PDFPage[], bytes: Uint8Array): Extract<MediaFileContent, { kind: 'pdf' }> {
  return { kind: 'pdf', mimeType: 'application/pdf', bytes, editable: true, pages: pages.map(page => {
    const box = visiblePdfBox(page), angle = rotation(page)
    return { width: angle % 180 ? box.height : box.width, height: angle % 180 ? box.width : box.height, rotation: angle }
  }) }
}
export async function inspectPdfFile(bytes: Uint8Array): Promise<MediaFileContent> {
  const document = await PDFDocument.load(bytes, { updateMetadata: false })
  return describe(document.getPages(), bytes)
}
/** Convert a visible, top-left point to PDF coordinates, including crop and page rotation. */
export function pdfPagePoint(page: PDFPage, point: MediaPoint): [number, number] {
  const box = visiblePdfBox(page), angle = rotation(page), { x, y } = point
  if (angle === 90) return [box.x + y * box.width, box.y + x * box.height]
  if (angle === 180) return [box.x + (1 - x) * box.width, box.y + y * box.height]
  if (angle === 270) return [box.x + (1 - y) * box.width, box.y + (1 - x) * box.height]
  return [box.x + x * box.width, box.y + (1 - y) * box.height]
}
function pageAt(pages: readonly PDFPage[], index: number): PDFPage {
  const page = pages[index]
  if (!page) throw new Error('PDF 页码已改变，请重新查看')
  return page
}
function annotate(document: PDFDocument, page: PDFPage, operation: Extract<MediaFileOperation, { type: 'pdf.highlight' | 'pdf.highlight-region' | 'pdf.ink' }>) {
  const color = [1, 3, 5].map(index => parseInt(operation.color.slice(index, index + 2), 16) / 255)
  const box = visiblePdfBox(page)
  const strokeWidth = operation.type === 'pdf.ink' ? operation.strokeWidth * Math.min(box.width, box.height) : 0
  const coordinates: number[] = []
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity
  const append = (point: MediaPoint) => {
    const [x, y] = pdfPagePoint(page, point)
    coordinates.push(x, y)
    left = Math.min(left, x); right = Math.max(right, x)
    bottom = Math.min(bottom, y); top = Math.max(top, y)
  }
  if (operation.type === 'pdf.ink') operation.points.forEach(append)
  else {
    // Multiple quads keep gaps clear in one native, editable highlight.
    const rectangles = operation.type === 'pdf.highlight' ? [operation.rectangle] : operation.rectangles
    for (const { x, y, width, height } of rectangles) {
      append({ x, y }); append({ x: x + width, y })
      append({ x, y: y + height }); append({ x: x + width, y: y + height })
    }
  }
  const ink = operation.type === 'pdf.ink'
  const annotation = document.context.obj({ Type: 'Annot', Subtype: ink ? 'Ink' : 'Highlight',
    Rect: [left - strokeWidth, bottom - strokeWidth, right + strokeWidth, top + strokeWidth],
    C: color, F: 4, Contents: PDFHexString.fromText(''),
    ...(ink ? { InkList: [coordinates], BS: { W: strokeWidth } } : { QuadPoints: coordinates, CA: 0.35 }),
  })
  preparePdfPageEdit(page)
  page.node.addAnnot(document.context.register(annotation))
}

/** Edits the original document and page objects; never rebuilds pages as screenshots. */
export async function editPdfFile(bytes: Uint8Array, operations: readonly MediaFileOperation[], signal?: AbortSignal): Promise<MediaFileContent> {
  const document = await PDFDocument.load(bytes, { updateMetadata: false })
  // pdf-lib removes a leaf without invalidating getPages(). Resolve subsequent
  // gestures and the preview against the visible order of the original page objects.
  const pages = document.getPages().slice()
  if (!operations.length) return describe(pages, bytes)
  for (const operation of operations) {
    signal?.throwIfAborted()
    if (operation.type === 'pdf.move-page') {
      const page = pageAt(pages, operation.from)
      pageAt(pages, operation.to)
      if (operation.from !== operation.to) {
        movePdfPageInPlace(document, operation.from, operation.to, page)
        pages.splice(operation.from, 1)
        pages.splice(operation.to, 0, page)
      }
    } else if (operation.type === 'pdf.delete-page') {
      const page = pageAt(pages, operation.page)
      if (pages.length <= 1) throw new Error('PDF 至少需要保留一页')
      removePageWidgets(document, page)
      document.removePage(operation.page)
      pages.splice(operation.page, 1)
    } else if (operation.type === 'pdf.rotate-page') {
      const page = pageAt(pages, operation.page)
      page.setRotation(degrees((rotation(page) + operation.degrees) % 360))
    } else if (operation.type === 'pdf.highlight' || operation.type === 'pdf.highlight-region' || operation.type === 'pdf.ink')
      annotate(document, pageAt(pages, operation.page), operation)
    else throw new Error('PDF 不能应用图片编辑操作')
  }
  signal?.throwIfAborted()
  const result = await document.save({ addDefaultPage: false, updateFieldAppearances: false })
  return describe(pages, result)
}
