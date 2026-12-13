import path from 'node:path'
import type { PDFPageProxy, PageViewport } from 'pdfjs-dist'
import type { OfficeFormat } from '../../../shared/workbench/officeFiles'

export interface OfficeProofImage {
  page: number
  width: number
  height: number
  bytes: Uint8Array
  /** PDF text layer, with baseline origins in PNG pixels from the top left. */
  text?: Array<{ text: string; x: number; y: number }>
  paperMm?: { width: number; height: number }
  /** White-paper estimate from the top left, including images and shading. Null if no ink detected. */
  inkBoundsMm?: { left: number; top: number; right: number; bottom: number } | null
}

// PDF.js exposes canvasFactory as Object. Its Node factory returns a Skia canvas.
type Surface = { canvas: HTMLCanvasElement & { encode(format: 'png'): Promise<Uint8Array> } }
interface NodeCanvasFactory {
  create(width: number, height: number): Surface
  destroy(surface: Surface): void
}

const pointsToMm = (points: number) => Math.round(points * 25.4 / 72 * 10) / 10

// Sample the existing white-backed proof at full resolution so thin writing
// lines survive. This is a layout hint only, never a crop or page filter.
function wordPageMeasurements(canvas: HTMLCanvasElement, size: PageViewport) {
  const paperMm = { width: pointsToMm(size.width), height: pointsToMm(size.height) }
  const { width, height } = canvas
  let pixels
  try {
    pixels = canvas.getContext('2d')?.getImageData(0, 0, width, height).data
  } catch {
    // A canvas without pixel readback can still deliver the full proof.
    return { paperMm }
  }
  if (!pixels) return { paperMm }
  let left = width, top = height, right = 0, bottom = 0
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (pixels[i] >= 250 && pixels[i + 1] >= 250 && pixels[i + 2] >= 250) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + 1)
      bottom = y + 1
    }
  }
  return { paperMm, inkBoundsMm: bottom === 0 ? null : {
    left: pointsToMm(left * size.width / width), top: pointsToMm(top * size.height / height),
    right: pointsToMm(right * size.width / width), bottom: pointsToMm(bottom * size.height / height),
  } }
}

async function textAnchors(page: PDFPageProxy, viewport: PageViewport) {
  const content = await page.getTextContent()
  const anchors = []
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
    if (x >= 0 && x < viewport.width && y >= 0 && y <= viewport.height) {
      anchors.push({ text: item.str, x: Math.round(x), y: Math.round(y) })
    }
  }
  return anchors
}

/** Render selected one-based Office print pages in request order. */
export async function renderProofImages(pdf: Uint8Array, pages: number[], signal?: AbortSignal, format?: OfficeFormat): Promise<OfficeProofImage[]> {
  signal?.throwIfAborted()
  if (!pages.length) return []
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  signal?.throwIfAborted()
  const assets = path.dirname(require.resolve('pdfjs-dist/package.json'))
  const task = getDocument({
    // PDF.js transfers the buffer and rejects Node Buffers. Keep the caller's PDF intact.
    data: new Uint8Array(pdf),
    cMapUrl: assets + '/cmaps/',
    standardFontDataUrl: assets + '/standard_fonts/',
    wasmUrl: assets + '/wasm/',
  })
  try {
    const document = await task.promise
    const factory = document.canvasFactory as NodeCanvasFactory
    const images: OfficeProofImage[] = []
    for (const page of pages) {
      signal?.throwIfAborted()
      if (!Number.isInteger(page) || page < 1 || page > document.numPages) {
        throw new RangeError(`请求的第 ${page} 页超出范围，文档共 ${document.numPages} 页`)
      }
      const source = await document.getPage(page)
      signal?.throwIfAborted()
      const size = source.getViewport({ scale: 1 })
      const viewport = source.getViewport({ scale: 1400 / Math.max(size.width, size.height) })
      const width = Math.round(viewport.width), height = Math.round(viewport.height)
      const surface = factory.create(width, height)
      try {
        const render = source.render({ canvas: surface.canvas, viewport })
        const cancel = () => render.cancel()
        signal?.addEventListener('abort', cancel, { once: true })
        try { await render.promise }
        finally { signal?.removeEventListener('abort', cancel) }
        signal?.throwIfAborted()
        const measurements = format === 'docx' ? wordPageMeasurements(surface.canvas, size) : undefined
        const [bytes, text] = await Promise.all([
          surface.canvas.encode('png'),
          // A missing or unusable text layer must not hide a correct page image.
          textAnchors(source, viewport).catch(() => undefined),
        ])
        signal?.throwIfAborted()
        images.push({ page, width, height, bytes, text, ...measurements })
      } finally {
        factory.destroy(surface)
        source.cleanup()
      }
    }
    return images
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    await task.destroy()
  }
}
