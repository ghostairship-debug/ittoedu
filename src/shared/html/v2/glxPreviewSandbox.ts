// Only the main process can issue a GLX preview lease. A nested path,
// user-supplied iframe, blob, srcdoc or editor URL never grants this permission.
const storageEntry = /^courseware-preview:\/\/([0-9a-f]{32})\.([0-9a-f]{32})\.app\/\1\2\/file\/(temporary|local)-[0-9a-f]{64}\.html$/

export function glxPreviewSandbox(url?: string) {
  return url && storageEntry.test(url) ? 'allow-scripts allow-same-origin' : 'allow-scripts'
}

export function glxPreviewStorageOrigin(url: string) {
  const match = storageEntry.exec(url)
  return match ? match[1] + match[2] : undefined
}

export function temporaryGlxStorage(url?: string) {
  return !!url && storageEntry.exec(url)?.[3] === 'temporary'
}

export const temporaryStorageNotice = '试用记录仅供本次打开使用。要保留本机记录，请先保存并重新打开 GLX。'
