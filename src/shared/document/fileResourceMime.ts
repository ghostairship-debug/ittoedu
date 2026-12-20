export const originalImageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] as const

/** A Studio project with its original footage and captions, never a playback asset. */
export const storyboardArchiveMime = 'application/vnd.guoling.storyboard+zip'

export function originalImageExtension(name: string, mime?: string) {
  const suffix = name.split('.').pop()?.toLowerCase()
  return originalImageExtensions.find(type => type === suffix && (!mime || fileResourceMime(name) === mime))
    ?? originalImageExtensions.find(type => fileResourceMime('image.' + type) === mime)
}

/** File metadata shared by disk and canonical attachment readers. */
export function fileResourceMime(filename: string): string {
  const extension = filename.split('.').pop()?.toLowerCase() ?? ''
  const types: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', pdf: 'application/pdf', zip: 'application/zip',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values',
    json: 'application/json', jsonl: 'application/x-ndjson', html: 'text/html', htm: 'text/html', css: 'text/css',
    js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript', jsx: 'text/javascript',
    ts: 'text/typescript', tsx: 'text/typescript', yaml: 'text/yaml', yml: 'text/yaml', xml: 'application/xml' }
  return Object.hasOwn(types, extension) ? types[extension] : 'application/octet-stream'
}
