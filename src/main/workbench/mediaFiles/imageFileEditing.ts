import { isDeepStrictEqual } from 'node:util'
import { mosaicPatch, pixelBounds, placeImage } from './imageComposites'
import { getImageDecoder } from '../imageDecoder'
import { imageDerivativeTraits } from '../../../shared/imageDerivative'
import { maxEditedImagePixels, type MediaFileContent, type MediaFileOperation, type MediaRectangle } from '../../../shared/workbench/mediaFiles'

const formats: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
  avif: 'image/avif', heif: 'image/avif', tiff: 'image/tiff' }
const editableFormats = new Set(['png', 'jpeg', 'webp', 'avif'])

export async function inspectImageFile(bytes: Uint8Array): Promise<Extract<MediaFileContent, { kind: 'image' }>> {
  const sharp = getImageDecoder()
  const metadata = await sharp(bytes, { animated: true }).metadata()
  const format = metadata.format === 'heif' && metadata.compression === 'av1' ? 'avif' : metadata.format
  const mimeType = format && formats[format]
  if (!mimeType || !metadata.width || !metadata.height) throw new Error('当前图片格式无法查看')
  // Some decoders expose only the first frame of animated PNGs.
  const animated = (metadata.pages ?? 1) > 1 ||
    (format === 'png' || format === 'webp') && imageDerivativeTraits(bytes, mimeType).animated
  const editable = !animated && editableFormats.has(format!)
  return { kind: 'image', bytes, mimeType, width: metadata.autoOrient.width, height: animated ? metadata.pageHeight ?? metadata.height : metadata.autoOrient.height,
    editable, ...(!editable ? { editReason: animated ? '此图片包含多帧，目前仅查看；编辑不会把动画静默变成静态图。' : '此图片目前支持查看，原格式编辑尚未接入。' } : {}) }
}

function crop(rect: MediaRectangle, width: number, height: number) {
  return pixelBounds(width, height, rect.x * width, rect.y * height, (rect.x + rect.width) * width, (rect.y + rect.height) * height)
}

/** Select by pixel centres, including masks projected from a rotated frame. */
function rgbaRuns(width: number, height: number, rectangles: MediaRectangle[] | undefined,
  edit: (start: number, end: number) => void) {
  if (!rectangles) return edit(0, width * height * 4)
  for (const r of rectangles) {
    const left = Math.max(0, Math.ceil(r.x * width - .5))
    const right = Math.min(width, Math.ceil((r.x + r.width) * width - .5))
    const top = Math.max(0, Math.ceil(r.y * height - .5))
    const bottom = Math.min(height, Math.ceil((r.y + r.height) * height - .5))
    for (let y = top; y < bottom; y++) edit(4 * (y * width + left), 4 * (y * width + right))
  }
}

/** Lossless intermediates avoid accumulating JPEG/WebP loss for each gesture. */
export async function editImageFile(bytes: Uint8Array, operations: readonly MediaFileOperation[], signal?: AbortSignal,
  output: 'original' | 'allow-png' = 'original'): Promise<MediaFileContent> {
  const editor = new ImageFileEditSession(bytes, output)
  try { return await editor.prepare(operations, signal) }
  finally { editor.dispose() }
}

/** One live file draft keeps only its latest lossless prefix, not a second undo history. */
export class ImageFileEditSession {
  private initial?: ReturnType<typeof inspectImageFile>
  private prefix?: { operations: readonly MediaFileOperation[]; working: Buffer; width: number; height: number; content: MediaFileContent }
  private generation = 0
  private disposed = false
  constructor(private bytes: Uint8Array | undefined, private output: 'original' | 'allow-png' = 'original') {}
  /** Only the pixels already produced for these edits may outlive a disk conflict. */
  preparedBytes(operations: readonly MediaFileOperation[]): Uint8Array | undefined {
    if (!operations.length) return
    const reset = operations.findLastIndex(op => op.type === 'image.restore')
    const edits = reset < 0 ? operations : operations.slice(reset + 1)
    if (!edits.length) return this.bytes
    if (this.prefix && isDeepStrictEqual(this.prefix.operations, edits)) return this.prefix.content.bytes
  }
  async prepare(operations: readonly MediaFileOperation[], signal?: AbortSignal): Promise<MediaFileContent> {
    if (this.disposed || !this.bytes) throw new Error('图片编辑已结束')
    const generation = ++this.generation
    const bytes = this.bytes
    const initial = await (this.initial ??= inspectImageFile(bytes))
    // Reset is an undoable draft action. Starting from the original avoids
    // even a single lossy re-encode when the last action is a restoration.
    const reset = operations.findLastIndex(op => op.type === 'image.restore')
    if (reset >= 0) operations = operations.slice(reset + 1)
    if (!operations.length) return initial
    if (!initial.editable) throw new Error(initial.editReason)
    const sharp = getImageDecoder()
    const prefix = this.prefix
    const reusable = prefix && prefix.operations.length <= operations.length
      && prefix.operations.every((operation, index) => isDeepStrictEqual(operation, operations[index])) ? prefix : undefined
    if (reusable?.operations.length === operations.length) return reusable.content
    let working = reusable?.working ?? await sharp(bytes).autoOrient().keepMetadata().png().toBuffer()
    let width = reusable?.width ?? initial.width, height = reusable?.height ?? initial.height
    for (const operation of operations.slice(reusable?.operations.length ?? 0)) {
      signal?.throwIfAborted()
      let pipeline = sharp(working).keepMetadata()
      if (operation.type === 'image.crop') pipeline = pipeline.extract(crop(operation.rectangle, width, height))
      else if (operation.type === 'image.resample') {
        pipeline = pipeline.resize(operation.width, operation.height, { fit: 'fill', kernel: 'lanczos3' })
      } else if (operation.type === 'image.recolor') {
        const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
        const [r, g, b] = rgb(operation.from), [red, green, blue] = rgb(operation.to)
        const data = await pipeline.toColourspace('srgb').ensureAlpha().raw().toBuffer()
        const limit = operation.tolerance
        let changed = false
        rgbaRuns(width, height, operation.rectangles, (start, end) => {
          for (let i = start; i < end; i += 4) {
            if (!data[i + 3] || Math.abs(data[i] - r) > limit || Math.abs(data[i + 1] - g) > limit ||
              Math.abs(data[i + 2] - b) > limit) continue
            if (data[i] === red && data[i + 1] === green && data[i + 2] === blue) continue
            data[i] = red
            data[i + 1] = green
            data[i + 2] = blue
            changed = true
          }
        })
        if (!changed) throw new Error('没有可替换的像素，请在图上取色或增大容差。')
        pipeline = sharp(data, { raw: { width, height, channels: 4 } })
      } else if (operation.type === 'image.rotate') pipeline = pipeline.rotate(operation.degrees)
      else if (operation.type === 'image.flip') pipeline = operation.direction === 'vertical' ? pipeline.flip() : pipeline.flop()
      else if (operation.type === 'image.adjust') {
        const { brightness, saturation, hue, contrast } = operation
        pipeline = pipeline.modulate({ brightness, saturation, hue }).linear(contrast, 128 * (1 - contrast))
        if (operation.rectangles) {
          // Copy RGB only within the painted runs. Alpha compositing a filtered
          // copy on top of a translucent original would also change its alpha.
          const [base, adjusted] = await Promise.all([
            sharp(working).ensureAlpha().raw().toBuffer(), pipeline.ensureAlpha().raw().toBuffer(),
          ])
          rgbaRuns(width, height, operation.rectangles, (start, end) => {
            for (let i = start; i < end; i += 4) {
              base[i] = adjusted[i]!
              base[i + 1] = adjusted[i + 1]!
              base[i + 2] = adjusted[i + 2]!
            }
          })
          pipeline = sharp(base, { raw: { width, height, channels: 4 } })
        }
      } else if (operation.type === 'image.expand') {
        const { top, bottom, left, right, fill, color } = operation
        if ((width + left + right) * (height + top + bottom) > maxEditedImagePixels) throw new Error('扩边后图片超过 6400 万像素，请缩小边距。')
        pipeline = pipeline.extend({ top, bottom, left, right, extendWith: fill, background: color })
      } else if (operation.type === 'image.place') {
        pipeline = pipeline.composite([await placeImage(operation, crop(operation.rectangle, width, height))])
      } else if (operation.type === 'image.replace-pixels') {
        // Preserve the frame and the new alpha channel. A normal overlay would
        // let the old picture show through every transparent pixel.
        const edge = operation.expansion
        if (edge) {
          width += edge.left + edge.right
          height += edge.top + edge.bottom
          if (width * height > maxEditedImagePixels) throw new Error('扩图后图片超过 6400 万像素，请缩小扩展范围。')
        }
        const { input } = await placeImage({ type: 'image.place', bytes: operation.bytes,
          rectangle: { x: 0, y: 0, width: 1, height: 1 }, fit: 'cover', opacity: 1 }, { left: 0, top: 0, width, height })
        pipeline = sharp(input)
      } else if (operation.type === 'image.mosaic' || operation.type === 'image.mosaic-region') {
        pipeline = pipeline.composite(await mosaicPatch(working, width, height, operation))
      } else if (operation.type === 'image.rectangle' || operation.type === 'image.ink') {
        const stroke = operation.strokeWidth * Math.min(width, height)
        const shape = operation.type === 'image.rectangle'
          ? `<rect x="${operation.rectangle.x * width}" y="${operation.rectangle.y * height}" width="${operation.rectangle.width * width}" height="${operation.rectangle.height * height}"/>`
          : `<polyline points="${operation.points.map(point => `${point.x * width},${point.y * height}`).join(' ')}"/>`
        const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g fill="none" stroke="${operation.color}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round">${shape}</g></svg>`)
        pipeline = pipeline.composite([{ input: overlay }])
      } else throw new Error('图片不能应用 PDF 编辑操作')
      const result = await pipeline.png().toBuffer({ resolveWithObject: true })
      working = result.data; width = result.info.width; height = result.info.height
    }
    signal?.throwIfAborted()
    const output = sharp(working).keepMetadata()
    // A GLX placement can rebind to PNG. A standalone JPEG must keep its format.
    const transparentReplacement = this.output === 'allow-png' && initial.mimeType === 'image/jpeg'
      && operations.some(op => op.type === 'image.replace-pixels') && !(await sharp(working).stats()).isOpaque
    const result = initial.mimeType === 'image/jpeg' && !transparentReplacement ? await output.jpeg({ quality: 95 }).toBuffer()
      : initial.mimeType === 'image/webp' ? await output.webp({ lossless: true }).toBuffer()
        : initial.mimeType === 'image/avif' ? await output.avif({ lossless: true }).toBuffer() : await output.png().toBuffer()
    const content = await inspectImageFile(result)
    signal?.throwIfAborted()
    if (!this.disposed && generation === this.generation) this.prefix = { operations: structuredClone(operations), working, width, height, content }
    return content
  }
  dispose() { this.disposed = true; ++this.generation; this.prefix = undefined; this.initial = undefined; this.bytes = undefined }
}
