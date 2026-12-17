import { getImageDecoder } from './imageDecoder'
import { assertSupportedImage, createImageAssetMetadata, type ImageAssetResource } from '../../core/tools/imageAssetMetadata'
import type { HostImageInput } from '../../core/tools/imageResource'
import type { AttachmentRepresentation } from '../../shared/workbench/attachments'

type AlphaBounds = Extract<AttachmentRepresentation, { kind: 'image' }>['alphaBounds']

/** Reuse the mandatory full decode. Count any visible pixel, including soft edges. */
function alphaBounds(data: Buffer, info: { width: number; height: number; channels: number; hasAlpha: boolean }): AlphaBounds {
  if (!info.hasAlpha) return 'opaque'
  let left = info.width, top = info.height, right = -1, bottom = -1, opaque = true
  let i = info.channels - 1
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++, i += info.channels) {
      if (data[i] !== 255) opaque = false
      if (!data[i]) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = y
    }
  }
  return opaque ? 'opaque' : right < 0 ? 'empty' : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

export async function prepareImageResource(input: HostImageInput, createId: () => string,
  inspectAlpha = false): Promise<ImageAssetResource & { alphaBounds?: AlphaBounds }> {
  input = { bytes: Uint8Array.from(input.bytes), mimeType: input.mimeType, filename: input.filename }
  const bytes = input.bytes
  assertSupportedImage(input.mimeType, bytes)
  const sharp = getImageDecoder()
  const decoder = sharp(bytes, { animated: true, failOn: 'warning', limitInputPixels: false })
  const metadata = await decoder.metadata()
  const expected: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' }
  if (!metadata.format || expected[metadata.format] !== input.mimeType) throw new Error('图片声明类型与真实字节不匹配')
  // metadata alone can accept damaged compressed pixels; decode the entire admitted image.
  const { data, info } = await decoder.raw().toBuffer({ resolveWithObject: true })
  const width = metadata.width, height = metadata.pageHeight ?? metadata.height
  if (!width || !height) throw new Error('图片没有有效尺寸')
  const resource = createImageAssetMetadata({ name: input.filename, mimeType: input.mimeType, bytes }, { idFactory: createId, dimensions: { width, height } })
  return inspectAlpha && (metadata.pages ?? 1) === 1 && (metadata.orientation ?? 1) === 1
    ? { ...resource, alphaBounds: alphaBounds(data, info) } : resource
}
