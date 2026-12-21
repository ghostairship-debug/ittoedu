import { UserFacingError } from '../../shared/errors'
import type { MediaMetadata } from '../../core/tools/mediaResource'

export async function readMediaMetadata(
  bytes: Uint8Array,
  mimeType: string,
  kind: 'audio' | 'video',
): Promise<MediaMetadata> {
  if (typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    throw new UserFacingError('媒体读取失败', '当前环境不能读取媒体元数据。', '请重新启动编辑器后再试。')
  }
  const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mimeType }))
  try {
    return await new Promise<MediaMetadata>((resolve, reject) => {
      const media = document.createElement(kind === 'video' ? 'video' : 'audio')
      media.preload = 'metadata'
      media.onloadedmetadata = () => {
        const duration = Number.isFinite(media.duration) ? media.duration : 0
        if (kind === 'video') {
          const video = media as HTMLVideoElement
          if (video.videoWidth <= 0 || video.videoHeight <= 0) {
            reject(new Error('视频尺寸无效'))
            return
          }
          resolve({ duration, width: video.videoWidth, height: video.videoHeight })
        } else {
          resolve({ duration })
        }
      }
      media.onerror = () => reject(new Error('浏览器无法解码媒体'))
      media.src = url
    })
  } catch (error) {
    throw new UserFacingError(
      '媒体读取失败',
      '无法读取媒体元数据；容器或编码可能不受浏览器支持。',
      '请重新编码为标准 MP4/WebM 或 MP3/OGG/WAV/M4A 后再试。',
      { cause: error },
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}
