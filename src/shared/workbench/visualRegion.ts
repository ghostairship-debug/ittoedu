import { z } from 'zod'

const index = z.number().int().nonnegative()
const size = z.number().int().positive().max(16384)
const identifier = z.string().min(1).max(256)
const coordinates = z.object({ x: index, y: index, width: size, height: size }).strict()
const seconds = z.number().nonnegative()
const viewport = z.object({ width: size, height: size }).strict()
export const maxRegionImageSide = 2560
export const regionFrameRequestSchema = z.object({
  requestId: z.uuid(), documentId: identifier, epoch: identifier, revision: index, viewport,
  seconds: z.array(seconds.max(3600)).min(1).max(2),
  fps: z.number().positive().max(240).optional(),
  wholeFrame: z.literal(true).optional(),
  linkedSourceVersion: identifier.optional(),
}).strict()
export type RegionFrameRequest = z.infer<typeof regionFrameRequestSchema>
export type RegionFrameResult = { frames: { seconds: number; url: string }[]; warnings: string[]; linkedSourceVersion?: string }

// Attachment metadata only. Never interpreted as a ToolTarget, grant or selection lock.
export const visualRegionSchema = z.object({
  id: identifier.optional(), number: z.number().int().positive().optional(),
  pinned: z.boolean().optional(), originMessage: identifier.optional(),
  mode: z.enum(['rectangle', 'brush', 'mixed', 'point']),
  moveTarget: z.object({ x: index, y: index, dx: z.int(), dy: z.int() }).strict().optional(),
  point: z.object({ x: index, y: index }).strict().optional(),
  output: z.string().max(160).optional(),
  annotated: z.literal(true).optional(),
  capturedAt: index,
  viewport,
  // The HTML canvas may have been panned or zoomed inside the captured viewport.
  replayView: z.object({ epoch: identifier, viewport, linkedSourceVersion: identifier.optional(),
    box: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).strict(),
  }).strict().optional(),
  trialSeconds: seconds.optional(),
  playbackSeconds: seconds.optional(),
  // Relative to the selected trigger, including negative delays on the ruler.
  timeline: z.object({
    seconds: z.number(), trigger: z.string(), solo: z.boolean(),
    pageId: identifier, blockId: identifier.optional(), sourcePath: z.string().optional(),
    name: z.string(), selector: z.string(), percent: z.number().optional(),
    stylesheet: z.string().optional(), frameStylesheet: z.string().optional(),
  }).strict().optional(),
  comparison: z.object({
    source: z.enum(['playback', 'trial', 'timeline']), start: z.number(), end: z.number(),
    frames: z.array(z.object({ seconds: z.number(), attachmentId: z.uuid(), representationId: z.string().min(1) }).strict()).max(2),
    warnings: z.array(z.string()).optional(),
  }).strict().optional(),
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
  .refine(({ moveTarget: target, crop, viewport }) => !target ||
    target.x === crop.x + target.dx && target.y === crop.y + target.dy &&
    target.x + crop.width <= viewport.width && target.y + crop.height <= viewport.height)
export type VisualRegion = z.infer<typeof visualRegionSchema>
export const comparisonSources = { playback: '隔离复演', trial: '现场试播', timeline: '时间轴预演' } as const

export function playbackLabel({ playbackSeconds, comparison }: VisualRegion) {
  if (playbackSeconds === undefined) return
  const end = comparison?.source === 'playback' && comparison.start === playbackSeconds && comparison.end > playbackSeconds
    ? '–' + comparison.end : ''
  return `隔离复演 ${playbackSeconds}${end} 秒`
}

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

export function moveSummary({ x, y, dx, dy }: NonNullable<VisualRegion['moveTarget']>) {
  return `移至 (${x}, ${y})，位移 (${dx}, ${dy})`
}

export function regionSummary(region: VisualRegion): string {
  const mode = playbackLabel(region) ?? { rectangle: '矩形框选', brush: '自由涂抹', mixed: '组合选区', point: '播放中点选' }[region.mode]
  return [mode, region.annotated && '已标绘', region.file, region.page === undefined ? undefined : `第 ${region.page + 1} 页`, region.pageName, region.sheet,
    region.moveTarget && moveSummary(region.moveTarget),
    region.point && `按下位置 (${region.point.x}, ${region.point.y})`, region.output,
    region.time !== undefined && `${region.time} 秒`, region.point && '截图可能与点选相隔数帧',
    region.trialSeconds !== undefined && `现场试播 ${region.trialSeconds} 秒`,
    region.timeline && `预演 · ${region.timeline.trigger} · ${region.timeline.name} · ${+region.timeline.seconds.toFixed(3)} 秒`,
    region.comparison && `${region.comparison.frames.length + 1} 张图`,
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
