import type { ExportFormat } from './toolPorts'

function exportExtension(format: ExportFormat) {
  return format === 'web-package' ? '.zip' : '.html'
}

export function validateExportDestination(filename: string, format: ExportFormat): void {
  if (!/^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]|\/)/.test(filename)
    || !filename.toLowerCase().endsWith(exportExtension(format)))
    throw new Error(`导出目标必须是绝对路径，扩展名为 ${exportExtension(format)}`)
  if (filename.includes('\u0000')) throw new Error('导出目标路径无效')
}
