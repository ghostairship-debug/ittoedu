import { createMediaAssetMetadata, type HostMediaInput, type MediaAssetResource } from '../../core/tools/mediaResource'
import { prepareImageResource } from './admittedImageResource'
import { htmlPreviewContentType } from './htmlPreview/htmlPreviewResources'

/** WAV headers expose duration without a second decoder or a network metadata request. */
export function wavDuration(bytes: Uint8Array): number | undefined {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return
  let byteRate = 0, dataBytes: number | undefined
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const kind = buffer.toString('ascii', offset, offset + 4), size = buffer.readUInt32LE(offset + 4), start = offset + 8
    if (kind === 'fmt ' && size >= 16 && start + 16 <= buffer.length) byteRate = buffer.readUInt32LE(start + 8)
    if (kind === 'data') dataBytes = Math.min(size, buffer.length - start)
    offset = start + size + (size % 2)
  }
  if (byteRate > 0 && dataBytes !== undefined) return dataBytes / byteRate
}

/** FileService has already frozen authorized bytes. Existing MIME and asset rules are shared with human import. */
export function mediaFileInput(file: { name: string; bytes: Uint8Array }): HostMediaInput {
  const mimeType = htmlPreviewContentType(file.name)
  if (!mimeType || !/^(image|audio|video)\//.test(mimeType)) throw new Error('所选文件不是当前支持的图片、音频或视频')
  return { filename: file.name, bytes: file.bytes, mimeType }
}

export async function prepareMediaResource(input: HostMediaInput, createId: () => string): Promise<MediaAssetResource> {
  if (input.mimeType.startsWith('image/')) return prepareImageResource(input, createId)
  const kind = input.mimeType.startsWith('audio/') ? 'audio' : input.mimeType.startsWith('video/') ? 'video' : undefined
  if (!kind) throw new Error('所选来源不是图片、音频或视频')
  return createMediaAssetMetadata({ name: input.filename, mimeType: input.mimeType, bytes: input.bytes }, kind, undefined, { idFactory: createId })
}
