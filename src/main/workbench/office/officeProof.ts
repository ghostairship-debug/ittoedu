import type { OfficeContentInspection, OfficeFormat } from '../../../shared/workbench/officeFiles'
import { renderOfficePdf } from './officeProofPdf'
import type { WordPreviewPdf } from './WordPreviewService'
import { renderProofImages, type OfficeProofImage } from './officeProofImages'

type Location = { paragraph: number } | { sheet: string; cell: string } | { slide: number; shapeId: string }
const normalize = (text: string) => text.normalize('NFC').replace(/\s+/gu, '')

// Text in the PDF can split between glyph runs and pages. A hint is useful only
// where the native source is unambiguous. Never use this to decide what to edit.
function nativeText(inspection?: OfficeContentInspection) {
  const sources = new Map<string, Location | null>()
  const index = (text: string, item: Location) => {
    const key = normalize(text)
    if (key.length >= 2) sources.set(key, sources.has(key) ? null : item)
  }
  if (inspection?.format === 'docx') {
    for (const p of inspection.paragraphs) if (p.editable !== false) index(p.text, { paragraph: p.index })
  } else if (inspection?.format === 'xlsx') {
    for (const sheet of inspection.sheets) if (!sheet.state)
      for (const cell of sheet.cells) if (typeof cell.value === 'string') index(cell.display ?? cell.value, { sheet: sheet.name, cell: cell.cell })
  } else if (inspection?.format === 'pptx') {
    for (const slide of inspection.slides) for (const shape of slide.shapes) if (shape.editable.includes('text'))
      for (const text of shape.paragraphs) index(text, { slide: slide.index, shapeId: shape.shapeId })
  }
  return sources
}

function pageHints(image: OfficeProofImage, sources: ReturnType<typeof nativeText>) {
  const anchors = []
  const text = image.text ?? []
  for (let i = 0; i < text.length; i++) {
    const first = text[i]
    let key = ''
    // Join adjacent text fragments on this line, preferring the longest hit.
    let match: { target: Location; end: number } | undefined
    for (let j = i; j < Math.min(i + 12, text.length); j++) {
      if (j > i && (Math.abs(text[j].y - first.y) > 3 || text[j].x < text[j - 1].x)) break
      key += normalize(text[j].text)
      const target = sources.get(key)
      if (target) match = { target, end: j }
    }
    if (!match) continue
    anchors.push({ x: first.x, y: first.y, ...match.target })
    i = match.end
  }
  return { page: image.page, width: image.width, height: image.height,
    ...(image.paperMm ? { paperMm: image.paperMm, inkBoundsMm: image.inkBoundsMm } : {}), anchors }
}

export async function officePrintProof(bytes: Uint8Array, format: OfficeFormat, preview: true | { pages: number[] },
  inspection?: OfficeContentInspection, signal?: AbortSignal, snapshot?: { pdf?: WordPreviewPdf }) {
  try {
    signal?.throwIfAborted()
    const pdf = snapshot?.pdf ?? await renderOfficePdf(bytes, format, { signal })
    if (snapshot) snapshot.pdf = pdf
    const requested = preview === true ? [1, Math.min(2, pdf.pageCount), pdf.pageCount] : preview.pages
    const pages = [...new Set(requested)]
    const outside = pages.filter(page => page > pdf.pageCount)
    const images = await renderProofImages(pdf.pdfBytes, pages.filter(page => page <= pdf.pageCount), signal, format)
    const sources = nativeText(inspection)
    return {
      preview: {
        engine: pdf.engine, pageCount: pdf.pageCount,
        pages: images.map(image => pageHints(image, sources)),
        guide: '图按 pages 顺序。纸页从 1 起，anchors 是文字起点的像素坐标和可能的编辑位置（索引从 0 起），请对照原文。不同排版引擎可能换行或分页不同。'
          + (format === 'docx' ? 'inkBoundsMm 是白纸上非白区域相对左上角的估算（毫米），含线条、图和底色。无文字锚点仍可能有作答区，请看图，不据此删页。' : ''),
        notices: [...pdf.notices, ...(outside.length ? ['超出总页数的请求已略过：' + outside.join('、')] : [])],
      },
      proofImages: images.map(({ page, bytes }) => ({ page, bytes })),
    }
  } catch (error) {
    signal?.throwIfAborted()
    // A print failure must not discard an otherwise usable structural read.
    return { preview: { unavailable: error instanceof Error ? error.message : '未能生成实际印样' } }
  }
}
