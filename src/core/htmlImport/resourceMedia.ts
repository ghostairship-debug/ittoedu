import { fetchDataFormats } from './staticDataFetch'

const MEDIA_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  ico: 'image/x-icon', bmp: 'image/bmp', avif: 'image/avif', apng: 'image/apng', mp3: 'audio/mpeg', wav: 'audio/wav',
  ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', weba: 'audio/webm', mp4: 'video/mp4',
  webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', m4v: 'video/mp4', woff: 'font/woff', woff2: 'font/woff2',
  ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject', css: 'text/css', js: 'text/javascript',
  mjs: 'text/javascript', wasm: 'application/wasm', html: 'text/html', htm: 'text/html', ...fetchDataFormats,
}

export function extensionOf(reference: string): string {
  const clean = reference.split(/[?#]/, 1)[0] ?? ''
  const base = clean.split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase()
}

export function mediaTypeForPath(key: string): string {
  return MEDIA_TYPES[extensionOf(key)] ?? 'application/octet-stream'
}

/** A proven dynamic image prefix can use immediate images, never subdirectories or other files. */
export function* imageDirectoryEntries(paths: Iterable<string>, directory: string, prefix: string) {
  for (const path of paths) {
    if (!path.startsWith(directory + '/') || path.slice(directory.length + 1).includes('/')) continue
    const mime = mediaTypeForPath(path)
    if (mime.startsWith('image/')) yield { path, mime, reference: prefix + path.slice(directory.length + 1) }
  }
}
