import { z } from 'zod'

const index = z.number().int().nonnegative()
const size = z.number().int().positive().max(16384)
const identifier = z.string().min(1).max(256)
const coordinates = z.object({ x: index, y: index, width: size, height: size }).strict()

// Attachment metadata only. Never interpreted as a ToolTarget, grant or selection lock.
export const visualRegionSchema = z.object({
  mode: z.enum(['rectangle', 'brush', 'mixed']),
  capturedAt: index,
  viewport: z.object({ width: size, height: size }).strict(),
  crop: coordinates,
  file: identifier.optional(), fileVersion: identifier.optional(),
  documentId: identifier.optional(), revision: index.optional(),
  surfaceId: identifier.optional(), stateId: identifier.optional(),
  page: index.optional(), part: identifier.optional(), sheet: identifier.optional(),
  candidates: z.array(z.object({
    kind: z.enum(['block', 'instance', 'paragraph', 'image', 'cell', 'shape', 'editorElement', 'html', 'media', 'canvas', 'code', 'page', 'path', 'relation']),
    id: identifier,
    // Relative to this specific object, in thousandths of its rendered width and height.
    cropPermille: coordinates.refine(box => box.x + box.width <= 1000 && box.y + box.height <= 1000).optional(),
    from: index.optional(), to: index.optional(),
  }).strict().refine(item => item.from === undefined && item.to === undefined
    || item.from !== undefined && item.to !== undefined && item.from < item.to)).max(32),
  truncated: z.boolean().optional(),
}).strict().refine(value => value.crop.x + value.crop.width <= value.viewport.width && value.crop.y + value.crop.height <= value.viewport.height)
export type VisualRegion = z.infer<typeof visualRegionSchema>

export function regionSummary(region: VisualRegion): string {
  const mode = { rectangle: '矩形框选', brush: '自由涂抹', mixed: '组合选区' }[region.mode]
  return [mode, region.file, region.page === undefined ? undefined : `第 ${region.page + 1} 页`, region.sheet,
    `${region.crop.width} × ${region.crop.height}`,
    region.candidates.length ? `${region.candidates.length}${region.truncated ? '+' : ''} 个定位线索` : '画面坐标'].filter(Boolean).join(' · ')
}

const candidateNames = {
  block: '原件块', instance: '组件', paragraph: '段落', image: '图片', cell: '单元格', shape: '形状', editorElement: '编辑对象',
  html: '网页元素', media: '媒体', canvas: '画布', code: '行', page: '页面', path: '路径', relation: '连线',
}
export function candidateSummary(item: VisualRegion['candidates'][number]) {
  const index = ['paragraph', 'image', 'page'].includes(item.kind) && /^\d+$/.test(item.id)
  const name = item.id === 'viewport' ? '可见区域' : index ? String(Number(item.id) + 1) : item.id
  return [candidateNames[item.kind], name, item.from !== undefined ? `源码 ${item.from}–${item.to}` : undefined].filter(Boolean).join(' · ')
}
