import { z } from 'zod'
import { boardSchema, cloneLayers, type DesignBoard } from './designBoard'

const limit = 96 * 1024 * 1024
const tooLarge = '可编辑设计文件最大为 96 MB，请减少图片数量或压缩素材。'
const invalid = '请导入完整的果铃设计文件。'
const mime = /^data:(image\/(?:png|jpeg|webp|avif));base64,/
const archive = z.object({
  format: z.literal('guoling.design'), version: z.literal(1), assets: z.array(z.string().regex(mime)).max(1000),
  board: z.object({ layers: z.array(z.object({ image: z.number().int().nonnegative().optional() }).passthrough()).max(2000) }).passthrough(),
}).strict()

// Duplicated layers share a Blob. Importing or pasting the same file again creates a new one.
export async function packDesign(board: DesignBoard) {
  if (board.layers.length > 2000) throw new Error(tooLarge)
  const images = new Map<Blob, number>(), urls = new Map<string, number>()
  let assetBytes = 0
  for (const { image } of board.layers) {
    if (!image || images.has(image)) continue
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('无法读取设计图片。'))
      reader.readAsDataURL(image)
    })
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

export async function unpackDesign(file: Blob): Promise<DesignBoard> {
  if (!file.size || file.size > limit) throw new Error(file.size > limit ? tooLarge : invalid)
  try {
    const { assets, board } = archive.parse(JSON.parse(await file.text()))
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
      if (!source[image]) throw new Error(invalid)
      return { ...layer, image: source[image] }
    })
    const loaded = boardSchema.parse({ ...board, layers })
    if (loaded.layers.some(l => l.width > 64000 || l.height > 64000 || Math.abs(l.x) > 1e6 || Math.abs(l.y) > 1e6
      || l.fontSize > 2000 || l.fontSize < 1 || l.text.length > 100000 || l.radius > 64000 || Math.abs(l.rotation) > 360)) throw new Error(invalid)
    return { ...loaded, id: crypto.randomUUID(), layers: cloneLayers(loaded.layers, 0, true) }
  } catch { throw new Error(invalid) }
}
