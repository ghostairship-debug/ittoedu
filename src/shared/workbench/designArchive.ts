import { z } from 'zod'
import { assetSourceSchema } from '../contracts/media-v1'

const id = z.string().min(1)
const finite = z.number().finite()
const color = z.string().regex(/^#[a-f0-9]{6}$/i)
export const layerKinds = { text: '文字', rectangle: '矩形', ellipse: '椭圆', image: '图片' }
export type LayerKind = keyof typeof layerKinds
export const blendNames = {
  'source-over': '正常', multiply: '正片叠底', screen: '滤色', overlay: '叠加', 'soft-light': '柔光',
  'hard-light': '强光', darken: '变暗', lighten: '变亮', difference: '差值', color: '颜色',
} as const
export type Blend = keyof typeof blendNames
const layerShape = z.object({
  id, group: id.optional(), name: z.string(), type: z.enum(['text', 'rectangle', 'ellipse', 'image']),
  x: finite, y: finite, width: finite.positive(), height: finite.positive(), rotation: finite, opacity: finite.min(0).max(1),
  hidden: z.boolean(), locked: z.boolean(), flip: z.boolean(), color, radius: finite.nonnegative(),
  blend: z.enum(Object.keys(blendNames) as [Blend, ...Blend[]]).optional(), flipY: z.boolean().optional(),
  gradient: color.optional(), gradientAngle: finite.min(-360).max(360).optional(),
  border: color.optional(), borderWidth: finite.min(0).max(200).optional(),
  text: z.string(), fontSize: finite.positive(), bold: z.boolean(), align: z.enum(['left', 'center', 'right']),
  image: z.instanceof(Blob).optional(), source: assetSourceSchema.optional(), fit: z.enum(['cover', 'contain', 'fill']),
}).strict()
const hasImage = (layer: { type: LayerKind; image?: unknown }) => (layer.type === 'image') === (layer.image !== undefined)
const layerSchema = layerShape.refine(hasImage)
const packedLayer = layerShape.extend({ image: z.number().int().nonnegative().optional() }).refine(hasImage)
const dimension = finite.int().min(16).max(6144)
const boardShape = z.object({
  id, name: z.string(), width: dimension, height: dimension, background: color, transparent: z.boolean(), layers: z.array(layerSchema),
}).strict()
const uniqueLayers = (board: { layers: { id: string }[] }) => new Set(board.layers.map(l => l.id)).size === board.layers.length
export const boardSchema = boardShape.refine(uniqueLayers)
export type DesignLayer = z.infer<typeof layerSchema>
export type DesignBoard = z.infer<typeof boardSchema>
export type PackedDesignLayer = z.infer<typeof packedLayer>

export const designArchiveLimit = 96 * 1024 * 1024
export const designArchiveTooLarge = '可编辑设计文件最大为 96 MB，请减少图片数量或压缩素材。'
export const invalidDesignArchive = '请导入完整的果铃设计文件。'
export const designImageMime = /^data:(image\/(?:png|jpeg|webp|avif));base64,/
const archive = z.object({
  format: z.literal('guoling.design'), version: z.literal(1), assets: z.array(z.string().regex(designImageMime)).max(1000),
  board: boardShape.extend({ layers: z.array(packedLayer).max(2000) }).refine(uniqueLayers),
}).strict()

/** Decode the source once, preserving the actual layer IDs and image slots.
 * Only a renderer that opens a document needs to allocate image Blobs. */
export function readDesignArchive(text: string) {
  try {
    const data = archive.parse(JSON.parse(text))
    if (data.board.layers.some(l => (l.image !== undefined && l.image >= data.assets.length)
      || l.width > 64000 || l.height > 64000 || Math.abs(l.x) > 1e6 || Math.abs(l.y) > 1e6
      || l.fontSize > 2000 || l.fontSize < 1 || l.text.length > 100000 || l.radius > 64000 || Math.abs(l.rotation) > 360))
      throw new Error(invalidDesignArchive)
    return data
  } catch { throw new Error(invalidDesignArchive) }
}
