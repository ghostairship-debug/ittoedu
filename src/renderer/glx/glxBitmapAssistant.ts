import { z } from 'zod'
import { maxPlacedImageBytes, mediaFileOperationSchema, type MediaFileOperation, type MediaRectangle } from '../../shared/workbench/mediaFiles'
import type { EmbeddedImageDraft } from '../documentFiles/media/MediaFileEditor'
import { renderCaption } from '../documentFiles/media/ImageTools'
import { pictureSnapshot } from '../documentFiles/media/pictureDrawing'
import type { MediaEditContext } from '../editing/media/MediaEditContext'
import type { ImageExpansion } from '../editing/media/ImageGeneration'

const caption = z.object({ type: z.literal('image.caption'), text: z.string().trim().min(1),
  color: z.string().regex(/^#[0-9a-f]{6}$/i), bold: z.boolean().optional(), rectangle: z.unknown() })

const instructions = [
  'edit 是单个图片操作对象，有 type 和下列对应字段。每项可单独应用和撤销。新增或重绘画面内容使用 {"type":"generate","prompt":"给图像模型的清晰改图要求"}，由用户确认生成。',
  '调色 image.adjust: brightness/contrast/saturation 均为 0 至 2（1 不变），hue 是 -180 到 180 的整数。换色 image.recolor: from、to 为 #RRGGBB，tolerance 是 0 至 255 的整数。打码 image.mosaic-region: block 是 2 至 160 的整数。三种操作都支持 rectangles 数组。',
  '所有坐标相对当前完整原图左上角，范围 0 至 1。rectangle 为 {x,y,width,height}。颜色使用 #RRGGBB。',
  '裁剪 image.crop: rectangle。旋转 image.rotate: degrees 为 90、180 或 270。翻转 image.flip: direction 为 horizontal 或 vertical。重采样 image.resample: width、height 为像素整数。',
  '扩边 image.expand: top/right/bottom/left 各 0 至 4096 整数，fill 取 background、copy 或 mirror，color 为填充色。',
  '写字 image.caption: text、color、bold、rectangle。描框 image.rectangle: rectangle、color、strokeWidth。画笔 image.ink: points 为至少两个 {x,y}、color、strokeWidth，线宽为短边比例 0 到 0.1。恢复原图 image.restore 只在明确要求时使用。',
]

export function bitmapProposal(edit: unknown, selection: MediaRectangle[]): MediaFileOperation {
  if (!edit || typeof edit !== 'object' || !('type' in edit)) throw new Error('未收到可应用的图片操作。')
  const { type } = edit
  let input: unknown = edit
  if (type === 'image.adjust') input = { brightness: 1, contrast: 1, saturation: 1, hue: 0, ...edit }
  if (selection.length) {
    if (type === 'image.adjust' || type === 'image.recolor' || type === 'image.mosaic-region') {
      input = { ...input as object, rectangles: selection }
    } else if (selection.length === 1 && (type === 'image.crop' || type === 'image.rectangle' || type === 'image.caption')) {
      input = { ...edit, rectangle: selection[0] }
    } else throw new Error('此操作需要完整图片或矩形区域。请清除选区或重新框选。')
  }
  if (type === 'image.caption') {
    const result = caption.safeParse(input)
    if (!result.success) throw new Error('标注文字或颜色不完整，请重新描述。')
    const { text, color, bold, rectangle } = result.data
    input = { type: 'image.place', rectangle, fit: 'contain', opacity: 1, bytes: renderCaption(text, color, !!bold)?.bytes }
  } else if (type === 'image.place' || type === 'image.replace-pixels' || type === 'image.replace-original') {
    throw new Error('请从“替换图片”或“生成改图”选择实际图片。')
  }
  const result = mediaFileOperationSchema.safeParse(input)
  if (!result.success || !result.data.type.startsWith('image.')) throw new Error('图片编辑参数不适用，请调整要求后重试。')
  return result.data
}

export function bitmapAssistant(draft: EmbeddedImageDraft, id: string, revision: number, label: string, description: string,
  generate: (prompt: string) => void) {
  const { content, selection } = draft
  const { width, height } = content
  const region = selection.length ? '选区' : '整图'
  const snapshot = async () => {
    if (!draft.current()) throw new Error('图片或选区已变化，请重新提交。')
    if (!selection.length && content.mimeType === 'image/png') return { image: content.bytes, width, height, mask: undefined }
    const image = new Image()
    const url = URL.createObjectURL(new Blob([content.bytes.slice().buffer], { type: content.mimeType }))
    try {
      image.src = url
      await image.decode()
      const result = await pictureSnapshot(image, { width, height, items: [] }, [], true, selection)
      if (!draft.current()) throw new Error('图片或选区已变化，请重新提交。')
      return result
    } finally { URL.revokeObjectURL(url) }
  }
  const context: MediaEditContext = {
    id, version: revision + '/' + draft.version, label: label + ' · ' + region,
    async capture() {
      const { image, mask } = await snapshot()
      const images = [{ name: '当前图片.png', mimeType: 'image/png', bytes: image }]
      if (mask) images.push({ name: '选区蒙版.png', mimeType: 'image/png', bytes: mask })
      const scope = !mask ? '当前编辑整图。' : '第二张图白色为选区，系统自动套用选区，只允许生成改图、调色、换色、打码' +
        (selection.length === 1 ? '、裁剪、描框和写字。' : '。')
      return { images, instruction: [description, '当前原图 ' + width + ' × ' + height + '。', ...instructions, scope].join('\n') }
    },
    async apply(edit) {
      if (!draft.current()) throw new Error('图片或选区已变化，请重新提交。')
      if (edit && typeof edit === 'object' && 'type' in edit && edit.type === 'generate') {
        if (!('prompt' in edit) || typeof edit.prompt !== 'string' || !edit.prompt.trim()) throw new Error('请补充生成要求。')
        generate(edit.prompt.trim())
        return
      }
      await draft.apply(bitmapProposal(edit, selection))
    },
  }
  const replace = async ({ bytes }: { bytes: Uint8Array }, expansion?: ImageExpansion) => {
    if (bytes.length > maxPlacedImageBytes) throw new Error('图片超过 24 MB，请缩小后重试。')
    await draft.apply({ type: 'image.replace-pixels', bytes: bytes.slice(), expansion })
  }
  return { context, snapshot, replace }
}
