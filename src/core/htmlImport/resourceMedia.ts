import { fetchDataFormats } from './staticDataFetch'

const MEDIA_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  ico: 'image/x-icon', bmp: 'image/bmp', avif: 'image/avif', apng: 'image/apng', mp3: 'audio/mpeg', wav: 'audio/wav',
  ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', weba: 'audio/webm', mp4: 'video/mp4',
  webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', m4v: 'video/mp4', woff: 'font/woff', woff2: 'font/woff2',
  ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject', css: 'text/css', js: 'text/javascript',
  mjs: 'text/javascript', wasm: 'application/wasm', html: 'text/html', htm: 'text/html', ...fetchDataFormats,
}

function fileExtension(path: string): string {
  const base = path.split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase()
}

export function extensionOf(reference: string): string {
  return fileExtension(reference.split(/[?#]/, 1)[0])
}

/** After URL resolution, e.g. C%234.flac names the file C#4.flac. */
export function mediaTypeForFile(path: string): string {
  return MEDIA_TYPES[fileExtension(path)] ?? 'application/octet-stream'
}

export function mediaTypeForPath(key: string): string {
  return MEDIA_TYPES[extensionOf(key)] ?? 'application/octet-stream'
}

/** A proven dynamic image prefix can use immediate images, never subdirectories or other files. */
export function* imageDirectoryEntries(paths: Iterable<string>, directory: string, prefix: string,
  directoryKey: (path: string) => string = path => path) {
  const key = directoryKey(directory)
  for (const path of paths) {
    const slash = path.lastIndexOf('/')
    if (slash < 0 || directoryKey(path.slice(0, slash)) !== key) continue
    const mime = mediaTypeForFile(path)
    if (mime.startsWith('image/')) yield { path, mime, reference: prefix + path.slice(slash + 1) }
  }
}
