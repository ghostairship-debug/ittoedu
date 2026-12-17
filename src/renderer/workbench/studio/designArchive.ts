import { readDesignArchive, designArchiveLimit as limit, designImageMime as mime, invalidDesignArchive as invalid,
  designArchiveTooLarge as tooLarge } from '../../../shared/workbench/designArchive'
import { cloneLayers, type DesignBoard } from './designBoard'

export function designImageUrl(image: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取设计图片。'))
    reader.readAsDataURL(image)
  })
}

// Duplicated layers share a Blob. Importing or pasting the same file again creates a new one.
export async function packDesign(board: DesignBoard) {
  if (board.layers.length > 2000) throw new Error(tooLarge)
  const images = new Map<Blob, number>(), urls = new Map<string, number>()
  let assetBytes = 0
  for (const { image } of board.layers) {
    if (!image || images.has(image)) continue
    const url = await designImageUrl(image)
    if (!mime.test(url)) throw new Error('设计中存在不支持的图片类型。')
    let index = urls.get(url)
    if (index === undefined) {
      assetBytes += url.length
      if (assetBytes > limit || urls.size >= 1000) throw new Error(tooLarge)
      index = urls.size
      urls.set(url, index)
    }
    images.set(image, index)
  }
  const assets = [...urls.keys()]
  const layers = board.layers.map(({ image, ...layer }) => image ? { ...layer, image: images.get(image) } : layer)
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'guoling.design', version: 1, board: { ...board, layers }, assets }))
  if (bytes.byteLength > limit) throw new Error(tooLarge)
  return bytes
}

/** Reopening an existing GLX source must keep the targets of layer edits.
 * Ordinary imports and independent copies still receive fresh identities. */
export async function unpackDesign(file: Blob, options?: { preserveIds?: boolean }): Promise<DesignBoard> {
  if (!file.size || file.size > limit) throw new Error(file.size > limit ? tooLarge : invalid)
  try {
    const { assets, board } = readDesignArchive(await file.text())
    const source = assets.map(url => {
      const [, type] = mime.exec(url)!
      const raw = atob(url.slice(url.indexOf(',') + 1))
      if (!raw.length || raw.length > 32 * 1024 * 1024) throw new Error(invalid)
      const data = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i)
      return new Blob([data], { type })
    })
    const layers = board.layers.map(({ image, ...layer }) => {
      if (image === undefined) return layer
      return { ...layer, image: source[image] }
    })
    const loaded = { ...board, layers }
    return options?.preserveIds ? loaded : { ...loaded, id: crypto.randomUUID(), layers: cloneLayers(loaded.layers, 0, true) }
  } catch { throw new Error(invalid) }
}
