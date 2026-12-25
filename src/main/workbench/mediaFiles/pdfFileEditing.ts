import { PDFDocument, PDFHexString, degrees, type PDFPage } from 'pdf-lib'
import type { MediaFileContent, MediaFileOperation, MediaPoint } from '../../../shared/workbench/mediaFiles'

function rotation(page: PDFPage): number { return (page.getRotation().angle % 360 + 360) % 360 }
function describe(pages: readonly PDFPage[], bytes: Uint8Array): Extract<MediaFileContent, { kind: 'pdf' }> {
  return { kind: 'pdf', mimeType: 'application/pdf', bytes, editable: true, pages: pages.map(page => {
    const box = page.getCropBox(), angle = rotation(page)
    return { width: angle % 180 ? box.height : box.width, height: angle % 180 ? box.width : box.height, rotation: angle }
  }) }
}
export async function inspectPdfFile(bytes: Uint8Array): Promise<MediaFileContent> {
  const document = await PDFDocument.load(bytes, { updateMetadata: false })
  return describe(document.getPages(), bytes)
}
/** Convert a visible, top-left point to PDF coordinates, including crop and page rotation. */
export function pdfPagePoint(page: PDFPage, point: MediaPoint): [number, number] {
  const box = page.getCropBox(), angle = rotation(page), { x, y } = point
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
  const box = page.getCropBox()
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
        document.removePage(operation.from)
        document.insertPage(operation.to, page)
        pages.splice(operation.from, 1)
        pages.splice(operation.to, 0, page)
      }
    } else if (operation.type === 'pdf.delete-page') {
      pageAt(pages, operation.page)
      if (pages.length <= 1) throw new Error('PDF 至少需要保留一页')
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
