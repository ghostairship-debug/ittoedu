import { readImageDimensions } from '../../src/renderer/project/assetManager'

export async function run(badBase64: string) {
  const bad = Uint8Array.from(atob(badBase64), c => c.charCodeAt(0))
  const image = new Image(), url = URL.createObjectURL(new Blob([bad], { type: 'image/png' }))
  image.src = url
  await image.decode()
  const permissiveDimensions = { width: image.naturalWidth, height: image.naturalHeight }
  URL.revokeObjectURL(url)
  let badError = ''
  try { await readImageDimensions(bad, 'image/png') } catch (error) { badError = String(error) }
  const canvas = document.createElement('canvas')
  canvas.width = 4; canvas.height = 4
  canvas.getContext('2d')!.fillRect(0, 0, 4, 4)
  const valid: Array<{ name: string; mimeType: string; bytes: Uint8Array }> = []
  for (const mimeType of ['image/png', 'image/jpeg', 'image/webp']) {
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Cannot encode fixture')), mimeType))
    valid.push({ name: mimeType, mimeType, bytes: new Uint8Array(await blob.arrayBuffer()) })
  }
  valid.push({ name: 'image/gif', mimeType: 'image/gif', bytes: Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0)) })
  for (const [name, dimensions] of [['svg-explicit', 'width="4" height="4"'], ['svg-viewbox', 'viewBox="0 0 4 4"']]) {
    valid.push({ name: name!, mimeType: 'image/svg+xml', bytes: new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" ${dimensions}><rect width="4" height="4" fill="red"/></svg>`) })
  }
  const accepted = []
  for (const item of valid) accepted.push({ name: item.name, ...await readImageDimensions(item.bytes, item.mimeType) })
  return { badBytes: bad.length, permissiveDimensions, badError, accepted }
}
