import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostService } from '../DocumentHostService'
import type { samplePageFrames } from '../video/exportVideo'
import { observationTimes, type ObservationSelection } from '../video/motionReview'

export type FrameSampler = (snapshot: DocumentSnapshot, seconds: number[], signal: AbortSignal,
  timing?: Parameters<typeof samplePageFrames>[4], observation?: Parameters<typeof samplePageFrames>[5]) => ReturnType<typeof samplePageFrames>

export type ObserveWorkInput = ObservationSelection & {
  views?: string[]
  fallbackViews?: string[]
  autoSize?: boolean
  selectTimes?: (duration: number) => number[]
  samplePageFrames?: FrameSampler
  host: DocumentHostService
  snapshot: DocumentSnapshot
  signal?: AbortSignal
  /** Fallback only for pages without a registered film duration. */
  duration?: number
  fps?: number
  width?: number
  height?: number
  includeAudio?: boolean
}

/** Read the supplied live revision in an isolated renderer. Coordinates are
 * viewport pixels. A duplicate points to the first matching frame in seconds. */
export async function observeWork(input: ObserveWorkInput) {
  const { host, snapshot, signal = new AbortController().signal, width = 640, height = 360,
    duration, fps = 30, region, includeAudio } = input
  signal.throwIfAborted()
  const seconds = input.views?.length ? [0] : observationTimes(input)
  if (![width, height].every(v => Number.isInteger(v) && v >= 2 && v <= 1920) ||
    !Number.isFinite(fps) || fps <= 0 || fps > 60) throw new Error('观察视口尺寸或帧率无效。')
  const autoSize = input.autoSize ?? (input.width === undefined && input.height === undefined)
  if (region) {
    const { x, y, width: w, height: h } = region
    if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w <= 0 || h <= 0 || !autoSize && (x + w > width || y + h > height))
      throw new Error('region 必须是观察视口内的整数像素矩形。')
  }
  const options = { width, height, autoSize, duration, fps, region, includeAudio, views: input.views,
    fallbackViews: input.fallbackViews, selectTimes: input.selectTimes }
  const result = input.samplePageFrames
    ? await input.samplePageFrames(snapshot, seconds, signal, undefined, options)
    : await (await import('../video/exportVideo.js')).samplePageFrames(host, snapshot, seconds, signal, undefined, options)
  const seen = new Map<string, number>()
  const frames = result.frames.map(frame => {
    const { pixelHash, width, height } = frame
    if (!pixelHash || !width || !height) throw new Error('未取得完整的观察帧像素。')
    const duplicateOf = seen.get(pixelHash)
    if (duplicateOf === undefined) seen.set(pixelHash, frame.seconds)
    return { ...frame, width, height, pixelHash, duplicate: duplicateOf !== undefined, duplicateOf }
  })
  return { revision: snapshot.revision, duration: result.stage?.duration ?? result.duration, fps: result.stage?.fps ?? fps, frames,
    ...(result.stage && { stage: result.stage, width: result.stage.width, height: result.stage.height, renderMode: result.stage.renderMode }),
    viewport: result.viewport ?? { width: !region && frames[0]?.width || result.stage?.width || width,
      height: !region && frames[0]?.height || result.stage?.height || height },
    region, coordinates: '视口像素，原点在左上，x 向右，y 向下。region 为裁剪前的视口坐标。',
    errors: result.errors ?? [], warnings: result.warnings,
    ...(includeAudio && { audio: { tracks: result.tracks, levels: result.levels,
      notice: '未听取真实音频，仅提供音轨元数据与能量统计' } }) }
}
