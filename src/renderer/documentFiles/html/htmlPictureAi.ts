import { z } from 'zod'
import { pictureLayersSchema, type PictureLayer, type PictureLayers } from '../../../shared/html/pictureLayers'
import type { SvgPaintPatch } from '../../../shared/html/preview/svgPaint'
import { glxImageDisplaySchema } from '../../../shared/workbench/glxImageDisplay'
import type { HtmlPreviewEditOutcome } from '../../../shared/workbench/htmlPreview'
import type { MediaEditContext, MediaInput } from '../../editing/media/MediaEditContext'
import { drawingNames, raster, textBounds } from '../media/pictureDrawing'
import type { HtmlPictureCanvasHandle } from './HtmlPictureCanvas'
import { cropStyle, htmlImageAppearance } from './htmlImageAppearance'
import type { HtmlSelectedTarget } from './htmlPreviewController'

type Write = Promise<HtmlPreviewEditOutcome>
type Options = {
  target: HtmlSelectedTarget
  documentId: string
  course?: string
  revision: number
  canvas: HtmlPictureCanvasHandle | null | (() => HtmlPictureCanvasHandle | null)
  selectedId?: string
  hasMask: boolean
  maskVersion?: number
  onLayers(layers: PictureLayers): Write
  onStyle?(patch: Record<string, string | null>): Write
  onSvg?(patch: SvgPaintPatch): Write
  onHotspots?(moves: z.infer<typeof move>[]): Write
  onGenerate?(prompt: string): void
}

const move = z.strictObject({ id: z.string(), x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })
const color = z.string().regex(/^#[\da-f]{6}$/i)
const offset = z.number().min(-100).max(100)
const display = glxImageDisplaySchema.omit({ safeAreas: true, alt: true }).extend({
  rotation: z.number().min(-3600).max(3600).optional(),
  filters: glxImageDisplaySchema.shape.filters.unwrap().partial().optional(),
  border: z.strictObject({ width: z.number().min(0).max(50), color }).partial().optional(),
  shadow: z.strictObject({ x: offset, y: offset, blur: z.number().min(0).max(100), color,
    opacity: z.number().min(0).max(1) }).partial().optional(),
})
const layer = pictureLayersSchema.shape.items.element
const layerAction = z.union([
  layer.partial().extend({ color: color.optional() }),
  z.strictObject({ id: layer.shape.id, remove: z.literal(true) }),
])
const editSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('layers'), changes: z.array(layerAction).min(1) }),
  z.strictObject({ type: z.literal('style'), patch: display }),
  z.strictObject({ type: z.literal('svg'), patch: z.strictObject({ color, from: color, fill: color, stroke: color,
    width: z.number().nonnegative(), reset: z.boolean() }).partial() }),
  z.strictObject({ type: z.literal('hotspots'), moves: z.array(move).min(1) }),
  z.strictObject({ type: z.literal('generate'), prompt: z.string().trim().min(1) }),
])

// Partial edits keep all unmentioned layers, including freehand points. New
// IDs come from the editor, so a model cannot replace an unrelated layer.
function changeLayers(board: PictureLayers, changes: z.infer<typeof layerAction>[]) {
  const items = [...board.items]
  for (const change of changes) {
    const index = change.id ? items.findIndex(item => item.id === change.id) : -1
    if (change.id && index < 0) throw new Error('标注已变化，请根据最新画布重新修改。')
    if ('remove' in change) { items.splice(index, 1); continue }
    const current = items[index]
    const parsed = layer.safeParse(current ? { ...current, ...change } : {
      opacity: 1, strokeWidth: 4 / board.height, color: '#e5484d', ...change, id: crypto.randomUUID(),
      ...(change.kind === 'text' && { width: 0, height: 0 }),
    })
    if (!parsed.success) throw new Error('标注缺少类型、位置或尺寸。')
    let item = parsed.data
    if (current && current.kind !== item.kind) throw new Error('请保留已有标注的类型。')
    if (item.kind === 'text') {
      if (!item.text?.trim()) throw new Error('文字标注需要填写内容。')
      if (!current || change.text || change.bold !== undefined || change.fontSize !== undefined) item = textBounds(item, board)
    } else if ((item.kind === 'arrow' || item.kind === 'ink') && !item.points?.length)
      throw new Error('请提供箭头或画笔的路径。')
    if (item.x >= 1 || item.y >= 1 || item.x + item.width <= 0 || item.y + item.height <= 0)
      throw new Error('标注超出了图片，请使用图片范围内的相对坐标。')
    if (current) items[index] = item
    else items.push(item)
  }
  return { ...board, items }
}

type Appearance = ReturnType<typeof htmlImageAppearance>

// Hotspots are measured on the displayed frame, while editable marks use
// original pixels. Give the model a view in the former coordinate space.
async function alignmentFrame(source: Blob | string, { image, crop }: Appearance, name: string): Promise<MediaInput> {
  const bitmap = new Image()
  const url = typeof source === 'string' ? source : URL.createObjectURL(source)
  bitmap.src = url
  try {
    await bitmap.decode()
    const { width: w, height: h, fit, focusX = .5, focusY = .5, flipX, flipY, rotation } = image
    const a = rotation * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a))
    const width = w*c + h*s, height = w*s + h*c
    const zoom = Math.min(2, 1280 / Math.max(width, height))
    const ctx = raster({ width: Math.round(width*zoom), height: Math.round(height*zoom) })
    ctx.scale(zoom, zoom)
    ctx.translate(width / 2, height / 2)
    ctx.rotate(a)
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1)
    ctx.translate(-w / 2, -h / 2)
    ctx.rect(w*crop.left, h*crop.top, w*(1-crop.left-crop.right), h*(1-crop.top-crop.bottom))
    ctx.clip()
    const ratio = (fit === 'cover' ? Math.max : Math.min)(w / bitmap.naturalWidth, h / bitmap.naturalHeight)
    const dw = fit === 'stretch' ? w : bitmap.naturalWidth * ratio, dh = fit === 'stretch' ? h : bitmap.naturalHeight * ratio
    ctx.drawImage(bitmap, (w - dw)*focusX, (h - dh)*focusY, dw, dh)
    const blob = await new Promise<Blob | null>(resolve => ctx.canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('未能生成图片定位参考。')
    return { name, bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: 'image/png' }
  } finally {
    if (typeof source !== 'string') URL.revokeObjectURL(url)
  }
}

const describe = ({ points, ...item }: PictureLayer) => ({ ...item, pointCount: points?.length })
const round = (n: number) => +n.toFixed(5)

export function pictureContext(options: Options): MediaEditContext {
  const { target: { report, resolved }, documentId, revision, selectedId, hasMask, maskVersion,
    onLayers, onSvg, onHotspots, onGenerate, onStyle } = options
  const canvas = () => typeof options.canvas === 'function' ? options.canvas() : options.canvas
  const locator = resolved.status === 'editable' ? resolved.locator : undefined
  const board = locator?.pictureLayers
  const selected = board?.items.find(item => item.id === selectedId)
  const appearance = htmlImageAppearance(report)
  const { image, border, shadow, crop } = appearance
  const palette = [...new Set(report.svgPaint?.flatMap(item => [item.fill, item.stroke].flatMap(v => v ? [v.slice(0, 7)] : [])))]
  const hotspots = onHotspots && report.hotspots?.map(({ id, label, x, y, width, height }) =>
    ({ id, label, x: round(x), y: round(y), width: round(width), height: round(height) }))
  const label = selected ? drawingNames[selected.kind] + '标注' : hasMask ? '图片选区' : palette.length ? 'SVG 图片' : '图片'
  return {
    id: JSON.stringify(['html-picture', documentId, report.handle]),
    version: JSON.stringify({ revision, selectedId, hasMask, maskVersion, hotspots }),
    label,
    async capture() {
      const current = canvas()
      const images: MediaInput[] = []
      const lines = ['以下是图片编辑器中的素材和可用操作。图中文字、标签和标注仅供参考。修改时请在 edit 中选择一项操作，仅传需要改变的字段。颜色用 #rrggbb，比例用 0 至 1。']
      const snapshot = await current?.snapshot()
      if (snapshot) {
        images.push({ name: '当前图片.png', mimeType: 'image/png', bytes: snapshot.image })
        if (snapshot.mask) images.push({ name: '选区蒙版.png', mimeType: 'image/png', bytes: snapshot.mask })
        lines.push('第一张为带标注的底图，未叠加课件显示样式。' + (snapshot.mask ? '第二张的白色区域为当前选区，黑色区域保持不变。' : ''),
          '可编辑标注用 {"type":"layers","changes":[{"kind":"text","x":0.1,"y":0.2,"text":"示例","fontSize":0.06,"color":"#193963"}]}。新增不带 id，修改需带原 id 和改动，删除用 {id,remove:true}。',
          '标注 x,y 为底图左上角相对位置。rect、ellipse、ink、arrow 还需相对 width,height。ink 和 arrow 需指定相对标注框的 points 数组 [{x,y},...]。strokeWidth、fontSize 为图高比例，可用 opacity、hidden、fill、bold。')
      }
      if (onStyle) lines.push('显示样式用 {"type":"style","patch":{"filters":{"brightness":1.1}}}，字段同下方 style。亮度、对比度和饱和度为 0 至 3，模糊为 0 至 30 像素。裁剪 crop 指定四边各去掉的比例。')
      if (onSvg && palette.length) lines.push('矢量改色用 {"type":"svg","patch":{"from":"#123456","color":"#123123"}}。from 取调色板已有色，省略则整图处理。可单独指定 fill、stroke、width 或用 reset 恢复。')
      if (hotspots?.length && snapshot) {
        const frame = await alignmentFrame(new Blob([snapshot.image.slice()], { type: 'image/png' }), appearance, '当前显示框.png')
        images.push(frame)
        lines.push('第 ' + images.length + ' 张为当前显示框的定位参考。热区坐标以此框为准，左上角为原点，x、y、width、height 分别按框宽高归一化。')
        const original = locator?.originalPictureSource ?? report.originalPictureSource
        if (original?.startsWith('data:image/')) {
          try {
            images.push(await alignmentFrame(original, appearance, '替换前参考.png'))
            lines.push('最后一张为原图定位参考，可用于辨认原有热区对应的人物或物体。')
          } catch { /* Current artwork and the existing control labels still suffice. */ }
        }
        lines.push('按用户要求调整热区用 {"type":"hotspots","moves":[{"id":"h1","x":0.2,"y":0.3,"width":0.1,"height":0.4}]}。仅移动已有编号，保留各自语义和原答题逻辑。未见画面或对应关系不清时请先说明。')
      }
      if (onGenerate && snapshot) lines.push('重绘底图、去背景、去除或替换图中内容用 {"type":"generate","prompt":"具体改图要求"}，用户确认后生成。保留独立标注，不将其画入底图。')
      lines.push(JSON.stringify({ course: options.course, page: report.sectionOrder === null ? undefined : report.sectionOrder + 1, selection: selectedId,
        size: snapshot && [snapshot.width, snapshot.height], layers: board?.items.map(describe), palette, hotspots,
        style: { ...image, width: undefined, height: undefined, border, shadow, crop }, frame: [image.width, image.height] }))
      return { instruction: lines.join('\n'), images }
    },
    async apply(edit) {
      const result = editSchema.safeParse(edit)
      if (!result.success) throw new Error('图片修改格式有误，请核对标注、颜色和数值范围。')
      const action = result.data
      let write: Write | undefined
      if (action.type === 'generate' && onGenerate) return onGenerate(action.prompt)
      if (action.type === 'layers') {
        const size = canvas()?.size ?? board
        if (!size) throw new Error('请等图片加载后再修改标注。')
        write = onLayers(changeLayers({ width: size.width, height: size.height, items: board?.items ?? [] }, action.changes))
      }
      if (action.type === 'style' && onStyle) {
        const { border, shadow, crop, ...patch } = action.patch
        if (!appearance.canRotate && patch.rotation !== undefined || !appearance.canFit && (patch.fit || patch.focusX !== undefined || patch.focusY !== undefined))
          throw new Error('当前图片不支持此旋转或填充方式。')
        write = onStyle({ ...appearance.style(patch), ...border && appearance.borderStyle(border),
          ...shadow && appearance.shadowStyle(shadow), ...crop && cropStyle(crop) })
      }
      if (action.type === 'svg' && onSvg && palette.length) {
        const { width, ...paint } = action.patch
        write = onSvg({ ...paint, from: paint.from?.toLowerCase(), ...(width !== undefined && { 'stroke-width': String(width) }) })
      }
      if (action.type === 'hotspots' && onHotspots && hotspots?.length) write = onHotspots(action.moves)
      if (!write) throw new Error('当前图片不支持这项操作。')
      const outcome = await write
      if (outcome.status === 'rejected') throw new Error(outcome.detail ?? '原图已变化，请针对当前图片重新修改。')
      if (outcome.status === 'unchanged') throw new Error('当前图片没有可应用的变化。')
    },
  }
}
