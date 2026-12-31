import type { DocumentDeliveryServicePort, ExportFormat, ExportPageOptions, ExportReceipt } from './toolPorts'
import { videoFormats, type PlayerCheck, type VideoFormat, type VideoOptions } from './videoExport'

export type DeliveryFormat = ExportFormat | VideoFormat
export type DeliveryExportRequest = Omit<Parameters<DocumentDeliveryServicePort['export']>[0], 'format' | 'options'> & {
  format: DeliveryFormat
  options?: ExportPageOptions & Partial<VideoOptions>
}
export type DeliveryExportReceipt = Omit<ExportReceipt, 'format'> & {
  format: ExportReceipt['format'] | VideoFormat
  video?: VideoOptions
  hasAudio?: boolean
  speechEnd?: number
  playerCheck?: PlayerCheck
  renderStats?: { frames: number; redrawn: number; encoded: number; reusedPrefix: number; reusedSuffix: number; sharedMix?: boolean }
  playbackSourceVersion?: string
  videoBuildFailed?: true
}

export function isVideoFormat(format: DeliveryFormat): format is VideoFormat {
  return videoFormats.some(value => value === format)
}

function exportExtension(format: DeliveryFormat) {
  if (isVideoFormat(format) && format !== 'playback-html') return '.' + format
  return format === 'web-package' ? '.zip' : '.html'
}

export function validateExportDestination(filename: string, format: DeliveryFormat): void {
  if (!/^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]|\/)/.test(filename)
    || !filename.toLowerCase().endsWith(exportExtension(format)))
    throw new Error(`导出目标必须是绝对路径，扩展名为 ${exportExtension(format)}`)
  if (filename.includes('\u0000')) throw new Error('导出目标路径无效')
}
