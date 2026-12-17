import type { MaterialExtraction, MaterialFragment, PdfMaterialPage, PdfMaterialSummary } from '../../shared/materialExtraction'
import { openPptxPackage, pptxRelationshipId, xmlAll, xmlChildren, xmlFirst, type PptxPackage } from './pptxPackage'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { inspectImageTransformSource } from './imageTransform'

export interface MaterialExtractionOptions {
  signal?: AbortSignal
  pages?: { from: number; to: number }
  maxPages?: number
  fromPage?: number
  images?: 'auto' | 'all'
  onProgress?: (page: number, total: number) => void
  onSelectedPages?: (range: { from: number; to: number }) => void
  onPageCount?: (total: number) => void
  onPageImage?: (image: { assetId: string; width: number; height: number; downsampled: boolean }) => void
  onGraphicSlide?: (page: number, part: string) => void
}
function pageRange(total: number, options: MaterialExtractionOptions) {
  options.signal?.throwIfAborted()
  options.onPageCount?.(total)
  const range = options.pages ?? { from: options.fromPage ?? 1, to: total }
  if (!Number.isSafeInteger(range.from) || !Number.isSafeInteger(range.to) || range.from < 1 || range.to < range.from || range.to > total) throw new Error(`页范围必须在 1–${total} 内`)
  const selected = { from: range.from, to: options.maxPages ? Math.min(range.to, range.from + options.maxPages - 1) : range.to }
  options.onSelectedPages?.(selected)
  return selected
}

function result(format: MaterialExtraction['format']): MaterialExtraction {
  return { version: 1, extractorVersion: 'material-3', format, fragments: [], assets: [], gaps: [] }
}
function add(out: MaterialExtraction, fragment: Omit<MaterialFragment, 'id'>) {
  out.fragments.push({ id: `fragment-${out.fragments.length + 1}`, ...fragment })
}
function verify(out: MaterialExtraction, allowEmpty = false): MaterialExtraction {
  if (!out.fragments.length && !out.gaps.length && !allowEmpty) throw new Error('材料没有可读取内容')
  return out
}
function images(pkg: PptxPackage, node: Element, part: string, locator: MaterialFragment['locator'], out: MaterialExtraction) {
  const relationships = pkg.relationships(part)
  for (const image of [...xmlAll(node, 'blip'), ...xmlAll(node, 'imagedata')]) {
    const id = pptxRelationshipId(image, 'embed') || pptxRelationshipId(image)
    const rel = relationships.find(item => item.id === id)
    if (!rel || rel.external || !pkg.files[rel.target]) { out.gaps.push({ locator, reason: '图片关系缺失或为外部链接' }); continue }
    const ext = rel.target.split('.').pop()?.toLowerCase()
    const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', emf: 'image/emf', wmf: 'image/wmf' } as Record<string, string>)[ext ?? '']
    if (!mime) { out.gaps.push({ locator, reason: `无法识别图片格式：${ext}` }); continue }
    let asset = out.assets.find(item => item.id === rel.target)
    if (!asset) { asset = { id: rel.target, mime, bytes: pkg.files[rel.target] }; out.assets.push(asset) }
    add(out, { kind: 'image', locator, assetId: asset.id })
    if (['emf', 'wmf', 'tif', 'tiff'].includes(ext!)) out.gaps.push({ locator, reason: '原图已保留，但此格式需要转换后才能视觉读取' })
  }
}
function content(pkg: PptxPackage, root: Element, part: string, out: MaterialExtraction, page?: number) {
  const partLocator = { part, ...(page ? { page } : {}) }
  let graphics = false
  for (const name of ['chart', 'relIds', 'oleObj', 'object', 'altChunk', 'pict', 'custGeom', 'prstGeom']) {
    const unresolved = xmlAll(root, name).filter(node => {
      // Office pictures carry a rectangular geometry for their image frame.
      // Their actual pixels are extracted by images(); this is not an unread shape.
      // Keep independent shapes and nonrectangular/custom picture geometry visible.
      const properties = node.parentElement
      const picture = properties?.parentElement
      return !(name === 'prstGeom' && node.getAttribute('prst') === 'rect'
        && properties?.localName === 'spPr' && picture?.localName === 'pic'
        && xmlAll(picture, 'blip').length > 0)
    })
    if (unresolved.length) {
      if (['chart', 'relIds', 'custGeom', 'prstGeom'].includes(name)) graphics = true
      out.gaps.push({ locator: partLocator, reason: `需要复核未展开图形或对象：${name}` })
    }
  }
  for (const background of xmlAll(root, 'bg')) images(pkg, background, part, partLocator, out)
  let paragraph = 0
  const visit = (node: Element) => {
    const locator = { part, ...(page ? { page } : {}), paragraph: ++paragraph }
    if (node.localName === 'tbl') {
      const text = xmlAll(node, 'tr').map(row => xmlChildren(row).filter(cell => cell.localName === 'tc').map(cell => xmlAll(cell, 'p').map(paragraphText).join('\n')).join('\t')).join('\n')
      if (text.trim()) add(out, { kind: 'table', locator, text })
      images(pkg, node, part, locator, out)
      for (const formula of xmlAll(node, 'oMath')) add(out, { kind: 'formula', locator, text: new XMLSerializer().serializeToString(formula) })
      return
    }
    if (node.localName === 'p') {
      const text = paragraphText(node)
      if (text.trim()) add(out, { kind: 'text', locator, text })
      images(pkg, node, part, locator, out)
      for (const formula of xmlAll(node, 'oMath')) add(out, { kind: 'formula', locator, text: new XMLSerializer().serializeToString(formula) })
      return
    }
    if (node.localName === 'pic') { images(pkg, node, part, locator, out); return }
    for (const child of xmlChildren(node)) visit(child)
  }
  visit(root)
  return graphics
}
function paragraphText(root: Element): string {
  if (root.localName === 'oMath') return ''
  if (root.localName === 't') return root.textContent ?? ''
  if (root.localName === 'tab') return '\t'
  if (root.localName === 'br' || root.localName === 'cr') return '\n'
  return xmlChildren(root).map(paragraphText).join('')
}
export function extractOfficeMaterial(bytes: Uint8Array, format: 'docx' | 'pptx', options: MaterialExtractionOptions = {}): MaterialExtraction {
  options.signal?.throwIfAborted()
  const out = result(format)
  const part = format === 'docx' ? 'word/document.xml' : 'ppt/presentation.xml'
  const pkg = openPptxPackage(bytes, part)
  if (format === 'docx') {
    if (options.pages) throw new Error('Word XML 没有可靠页边界，不能按页选择；请使用全文或导出 PDF 后选择页范围')
    const body = xmlFirst(pkg.xml(part), 'body')
    if (!body) throw new Error('Word 正文缺失')
    content(pkg, body, part, out)
    for (const rel of pkg.relationships(part).filter(item => /\/(header|footer|footnotes|endnotes)$/.test(item.type))) {
      options.signal?.throwIfAborted()
      if (rel.external || !pkg.files[rel.target]) { out.gaps.push({ locator: { part }, reason: '附属正文关系缺失' }); continue }
      content(pkg, pkg.xml(rel.target).documentElement, rel.target, out)
    }
  } else {
    const slides = xmlAll(pkg.xml(part), 'sldId')
    if (!slides.length) throw new Error('材料没有幻灯片')
    const range = pageRange(slides.length, options)
    const relationships = pkg.relationships(part)
    slides.forEach((slide, index) => {
      options.signal?.throwIfAborted()
      if (index + 1 < range.from || index + 1 > range.to) return
      options.onProgress?.(index + 1, slides.length)
      options.signal?.throwIfAborted()
      const rel = relationships.find(item => item.id === pptxRelationshipId(slide) && item.type.endsWith('/slide'))
      if (!rel || rel.external || !pkg.files[rel.target]) { out.gaps.push({ locator: { part: rel?.target ?? part, page: index + 1 }, reason: `第 ${index + 1} 页内容缺失` }); return }
      let slideRoot: Element
      try { slideRoot = pkg.xml(rel.target).documentElement }
      catch { out.gaps.push({ locator: { part: rel.target, page: index + 1 }, reason: `第 ${index + 1} 页内容无法解析` }); return }
      let graphics = content(pkg, slideRoot, rel.target, out, index + 1)
      const inherited = new Set<string>([rel.target])
      const readInherited = (source: string) => {
        options.signal?.throwIfAborted()
        for (const relation of pkg.relationships(source).filter(item => /\/(slideLayout|slideMaster)$/.test(item.type))) {
          if (relation.external || !pkg.files[relation.target]) { out.gaps.push({ locator: { part: source, page: index + 1 }, reason: '版式或母版内容缺失' }); continue }
          if (inherited.has(relation.target)) continue
          inherited.add(relation.target)
          const root = pkg.xml(relation.target).documentElement.cloneNode(true) as Element
          // A layout/master placeholder supplies properties, never its sample text. Match the importer visibility rule.
          for (const placeholder of xmlAll(root, 'ph')) {
            let object: Element | null = placeholder
            while (object && !['sp', 'pic', 'graphicFrame', 'grpSp'].includes(object.localName)) object = object.parentElement
            object?.remove()
          }
          if (content(pkg, root, relation.target, out, index + 1)) graphics = true
          if (!['0', 'false'].includes(root.getAttribute('showMasterSp') ?? '')) readInherited(relation.target)
        }
      }
      if (!['0', 'false'].includes(slideRoot.getAttribute('showMasterSp') ?? '')) readInherited(rel.target)
      if (graphics) options.onGraphicSlide?.(index + 1, rel.target)
      for (const note of pkg.relationships(rel.target).filter(item => item.type.endsWith('/notesSlide'))) {
        if (note.external || !pkg.files[note.target]) { out.gaps.push({ locator: { part: rel.target, page: index + 1 }, reason: '备注内容缺失' }); continue }
        content(pkg, pkg.xml(note.target).documentElement, note.target, out, index + 1)
      }
    })
  }
  options.signal?.throwIfAborted()
  return verify(out, format === 'pptx' && (options.maxPages !== undefined || options.fromPage !== undefined))
}

/** Each PDF page is also rasterized: scanned text, equations and diagrams remain readable. */
export async function extractPdfMaterialPages(bytes: Uint8Array, options: MaterialExtractionOptions, consume: (page: PdfMaterialPage) => Promise<void>): Promise<PdfMaterialSummary> {
  options.signal?.throwIfAborted()
  const pdfjs = await import('pdfjs-dist')
  options.signal?.throwIfAborted()
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  const loading = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true })
  const abort = () => { void loading.destroy().catch(() => undefined) }
  options.signal?.addEventListener('abort', abort, { once: true })
  let fragmentCount = 0
  try {
    if (options.signal?.aborted) { abort(); options.signal.throwIfAborted() }
    const pdf = await loading.promise
    options.signal?.throwIfAborted()
    const range = pageRange(pdf.numPages, options)
    for (let page = range.from; page <= range.to; page++) {
      options.signal?.throwIfAborted()
      options.onProgress?.(page, pdf.numPages)
      const out = result('pdf')
      const emit = async () => {
        options.signal?.throwIfAborted()
        for (const fragment of out.fragments) fragment.id = `fragment-${++fragmentCount}`
        await consume({ page, total: pdf.numPages, material: out })
        options.signal?.throwIfAborted()
      }
      const source = await pdf.getPage(page)
      options.signal?.throwIfAborted()
      const locator = { part: 'document.pdf', page }
      const text = (await source.getTextContent()).items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim()
      options.signal?.throwIfAborted()
      if (text) add(out, { kind: 'text', locator, text })
      if (options.images === 'auto' && text) {
        const ops = (await source.getOperatorList()).fnArray
        const visual = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject, pdfjs.OPS.constructPath, pdfjs.OPS.shadingFill])
        if (!ops.some(op => visual.has(op))) { source.cleanup(); await emit(); continue }
      }
      const initial = source.getViewport({ scale: 1 })
      const viewport = source.getViewport({ scale: Math.min(2, 1600 / Math.max(initial.width, initial.height)) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height)
      try {
        await source.render({ canvas, viewport }).promise
        options.signal?.throwIfAborted()
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('PDF 页面图像编码失败')), 'image/png'))
        const imageBytes = new Uint8Array(await blob.arrayBuffer())
        const id = `page-${page}.png`
        options.onPageImage?.({ assetId: id, width: canvas.width, height: canvas.height, downsampled: viewport.scale < 1 })
        out.assets.push({ id, mime: 'image/png', bytes: imageBytes })
        add(out, { kind: 'image', locator, assetId: id })
        if (!text) out.gaps.push({ locator, reason: '本页没有可提取文字；需要实际阅读保存的页面图像', resolution: { kind: 'read-page-image', assetId: id } })
      } finally { canvas.width = 0; canvas.height = 0; source.cleanup() }
      await emit()
    }
    if (!fragmentCount) throw new Error('材料没有可读取内容')
    return { streamed: true, totalPages: pdf.numPages, selectedPages: range }
  } finally { options.signal?.removeEventListener('abort', abort); await loading.destroy() }
}
export async function extractPdfMaterial(bytes: Uint8Array, options: MaterialExtractionOptions = {}): Promise<MaterialExtraction> {
  const out = result('pdf')
  await extractPdfMaterialPages(bytes, options, async page => {
    out.fragments.push(...page.material.fragments); out.assets.push(...page.material.assets); out.gaps.push(...page.material.gaps)
  })
  return verify(out)
}
export async function extractMaterial(bytes: Uint8Array, filename: string, options: MaterialExtractionOptions = {}): Promise<MaterialExtraction> {
  options.signal?.throwIfAborted()
  if (!bytes.length) throw new Error('材料须为非空文件')
  const extension = filename.split('.').pop()?.toLowerCase()
  if (extension === 'docx' || extension === 'pptx') return extractOfficeMaterial(bytes, extension, options)
  if (extension === 'pdf') return extractPdfMaterial(bytes, options)
  const imageMime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' } as Record<string, string>)[extension ?? '']
  if (imageMime) {
    const inspected = await inspectImageTransformSource(bytes, imageMime, options.signal)
    options.signal?.throwIfAborted()
    if (inspected.status !== 'ready') throw new Error(inspected.message)
    const out = result('image'), assetId = `original.${extension === 'jpeg' ? 'jpg' : extension}`
    out.assets.push({ id: assetId, mime: imageMime, bytes: bytes.slice() })
    add(out, { kind: 'image', locator: { part: filename, page: 1 }, assetId })
    return verify(out)
  }
  if (!['txt', 'md', 'csv'].includes(extension ?? '')) throw new Error('不支持此材料格式')
  const out = result('text')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (text.trim()) add(out, { kind: 'text', locator: { part: filename }, text })
  return verify(out)
}
