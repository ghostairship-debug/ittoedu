import { extractOfficeMaterial, extractPdfMaterial, extractPdfMaterialPages, type MaterialExtractionOptions } from '../../project/materialExtraction'
import type { AttachmentExtractionInput, AttachmentExtractionResult } from '../../../shared/workbench/attachments'

/** Parses bytes only. Office XML is never mounted as HTML; macros and PDF actions are never executed. */
export async function extractAttachmentMaterial(input: AttachmentExtractionInput, callOptions: { signal?: AbortSignal; onProgress?: (page: number, total: number) => void } = {}): Promise<AttachmentExtractionResult> {
  if (!(input.bytes instanceof Uint8Array) || !input.bytes.length) throw new Error('材料须为非空文件')
  const format = input.filename.split('.').pop()?.toLowerCase()
  if (format !== 'pdf' && format !== 'docx' && format !== 'pptx') throw new Error('仅支持 PDF、DOCX 与 PPTX 提取')
  const onProgress = (page: number, total: number) => { callOptions.signal?.throwIfAborted(); callOptions.onProgress?.(page, total) }
  callOptions.signal?.throwIfAborted()
  const pageImages: AttachmentExtractionResult['pageImages'] = []
  let totalPages: number | undefined, selectedPages: { from: number; to: number } | undefined
  const options: MaterialExtractionOptions = { pages: input.pages, maxPages: input.maxPages, fromPage: input.fromPage, images: input.images, onProgress, onSelectedPages: range => { selectedPages = range }, onPageCount: total => { totalPages = total }, onPageImage: image => pageImages.push(image) }
  // The opening excerpt and text search need no rendering. A deliberate image
  // read can also ask for graphics for which there are no embedded pixels.
  const slides: { page: number; part: string }[] = []
  if (input.images === 'all') options.onGraphicSlide = (page, part) => slides.push({ page, part })
  const material = format === 'pdf' ? await extractPdfMaterial(input.bytes, options) : extractOfficeMaterial(input.bytes, format, options)
  if (slides.length) await addSlideImages(input.bytes, slides, material, pageImages, options.signal)
  return { material, ...(totalPages === undefined ? {} : { totalPages, selectedPages: selectedPages ?? input.pages ?? { from: 1, to: totalPages } }), pageImages }
}

async function addSlideImages(bytes: Uint8Array, slides: { page: number; part: string }[],
  material: AttachmentExtractionResult['material'], pageImages: AttachmentExtractionResult['pageImages'], signal?: AbortSignal) {
  let deck: import('@web-ppt/core').Presentation | undefined
  try {
    const [{ parse, slideToPng, staticHidden }, { prepareLocalPreview }] = await Promise.all([
      import('@web-ppt/core'), import('../../documentFiles/office/pptxLocalPreview'),
    ])
    signal?.throwIfAborted()
    deck = await parse(bytes, { edit: true, embeddedFonts: 'source' })
    const notices = prepareLocalPreview(deck)
    const scale = Math.min(2, 1600 / Math.max(deck.width, deck.height))
    const previews: typeof material.fragments = []
    for (const locator of slides) {
      signal?.throwIfAborted()
      try {
        const index = locator.page - 1, slide = deck.slides[index]
        if (slide?.editInfo?.origin.part !== locator.part) throw new Error('无法定位同一张幻灯片')
        const png = await slideToPng(deck, slide, scale, { strictResources: true, hiddenElements: [...staticHidden(slide)] })
        const pixels = await png.arrayBuffer(), header = new DataView(pixels)
        const id = 'slide-preview:' + locator.part
        pageImages.push({ assetId: id, width: header.getUint32(16), height: header.getUint32(20), downsampled: scale < 1 })
        material.assets.push({ id, mime: 'image/png', bytes: new Uint8Array(pixels) })
        previews.push({ id: 'preview-' + locator.page, kind: 'image', locator, assetId: id })
        const notice = notices.get(index)!
        if (notice.externalAssets || notice.unsupported.length || notice.media)
          material.gaps.push({ locator, reason: '静态页图未呈现外链、媒体播放或部分特殊对象，请核对原件。' })
      } catch {
        signal?.throwIfAborted()
        material.gaps.push({ locator, reason: '本页图形未能生成预览，仍可读取文字与内嵌图片。' })
      }
    }
    // A single image goes to each model request. Retain the original pictures
    // for follow-up reads, after the requested layouts.
    material.fragments.unshift(...previews)
  } catch {
    signal?.throwIfAborted()
    material.gaps.push({ locator: slides[0]!, reason: '未能打开演示文稿生成页图，已保留提取内容和原件。' })
  } finally { deck?.dispose?.() }
}

export async function runAttachmentExtractionJob(input: import('../../../shared/workbench/attachments').AttachmentExtractionJobInput,
  options: import('../../../shared/workbench/attachments').AttachmentExtractionJobOptions = {}): Promise<import('../../../shared/workbench/attachments').AttachmentExtractionJobResult> {
  if (!input.streamPdfPages) return extractAttachmentMaterial(input, options)
  if (!(input.bytes instanceof Uint8Array) || !input.bytes.length || input.filename.split('.').pop()?.toLowerCase() !== 'pdf') throw new Error('逐页提取须为非空 PDF')
  if (!options.onPage) throw new Error('PDF 页面保存端口不可用')
  return extractPdfMaterialPages(input.bytes, { pages: input.pages, maxPages: input.maxPages, fromPage: input.fromPage, images: input.images, onProgress: options.onProgress }, options.onPage)
}
