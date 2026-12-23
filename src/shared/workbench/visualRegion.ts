import { z } from 'zod'

const index = z.number().int().nonnegative()
const size = z.number().int().positive().max(16384)
const identifier = z.string().min(1).max(256)
const coordinates = z.object({ x: index, y: index, width: size, height: size }).strict()

// Attachment metadata only. Never interpreted as a ToolTarget, grant or selection lock.
export const visualRegionSchema = z.object({
  id: identifier.optional(), number: z.number().int().positive().optional(),
  pinned: z.boolean().optional(), originMessage: identifier.optional(),
  mode: z.enum(['rectangle', 'brush', 'mixed']),
  capturedAt: index,
  viewport: z.object({ width: size, height: size }).strict(),
  crop: coordinates,
  file: identifier.optional(), fileVersion: identifier.optional(),
  documentId: identifier.optional(), revision: index.optional(),
  surfaceId: identifier.optional(), stateId: identifier.optional(),
  pageName: identifier.optional(), sourcePath: z.string().min(1).max(4096).optional(),
  blockId: identifier.optional(), time: z.number().finite().nonnegative().optional(),
  page: index.optional(), part: identifier.optional(), sheet: identifier.optional(),
  candidates: z.array(z.object({
    kind: z.enum(['block', 'instance', 'paragraph', 'image', 'cell', 'shape', 'editorElement', 'html', 'media', 'canvas', 'code', 'page', 'path', 'relation']),
    id: identifier,
    role: z.enum(['hit', 'container', 'candidate']).optional(),
    text: z.string().max(256).optional(),
    style: z.object({ color: identifier.optional(), fontWeight: identifier.optional() }).strict().optional(),
    sourcePath: z.string().min(1).max(4096).optional(), blockId: identifier.optional(),
    record: identifier.optional(), key: identifier.optional(),
    pageId: identifier.optional(), observed: z.boolean().optional(),
    fromPage: identifier.optional(), toPage: identifier.optional(),
    // Relative to this specific object, in thousandths of its rendered width and height.
    cropPermille: coordinates.refine(box => box.x + box.width <= 1000 && box.y + box.height <= 1000).optional(),
    from: index.optional(), to: index.optional(),
  }).strict().refine(item => item.from === undefined && item.to === undefined
    || item.from !== undefined && item.to !== undefined && item.from < item.to)).max(32),
  truncated: z.boolean().optional(),
}).strict().refine(value => value.crop.x + value.crop.width <= value.viewport.width && value.crop.y + value.crop.height <= value.viewport.height)
export type VisualRegion = z.infer<typeof visualRegionSchema>

/** Text-only region hints are scoped to one message, even though they share the document pin UI. */
export function isRegionLocation(ref: { documentId: string; referenceId?: string }, id?: string) {
  const prefix = ref.documentId + ':glx-focus:region:'
  return id === undefined ? ref.referenceId?.startsWith(prefix) === true : ref.referenceId === prefix + id
}

export const regionNumber = (n: number) => n <= 20 ? String.fromCodePoint(0x245f + n) : '〔选区' + n + '〕'

/** Capture order is assigned on pointer-up. Keep ordinary attachments and legacy captures in place. */
export function orderRegionReferences<T extends { region?: VisualRegion }>(refs: readonly T[]): T[] {
  const numbered = refs.filter(ref => ref.region?.number).sort((a, b) => a.region!.number! - b.region!.number!)
  let i = 0
  return refs.map(ref => ref.region?.number ? numbered[i++] : ref)
}

export function regionSummary(region: VisualRegion): string {
  const mode = { rectangle: '矩形框选', brush: '自由涂抹', mixed: '组合选区' }[region.mode]
  return [mode, region.file, region.page === undefined ? undefined : `第 ${region.page + 1} 页`, region.pageName, region.sheet,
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
  return [item.role && { hit: '命中', container: '所在区域', candidate: '候选' }[item.role],
    candidateNames[item.kind], item.text || name, item.from !== undefined ? `源码 ${item.from}–${item.to}` : undefined].filter(Boolean).join(' · ')
}
