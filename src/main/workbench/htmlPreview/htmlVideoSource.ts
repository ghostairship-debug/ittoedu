import { attributeSplices } from '../../../shared/html/htmlSourceEdits'
import { parseHtmlStartTag, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { templateImage } from '../../../shared/html/templateImage'
import { videoTimelineRuntimeSource } from '../../../shared/html/videoTimelineRuntime'
import type { HtmlPreviewTargetReport } from '../../../shared/html/preview/contracts'
import type { HtmlPreviewSourceLocator, HtmlVideoChange } from '../../../shared/workbench/htmlPreview'
import { locateHtmlSourceTarget } from './htmlSourceLocator'
import { prepareHtmlImage } from './htmlImagePreparation'

const original = 'data-gl-original-video'
const timeline = 'data-gl-video-timeline'
const originalTimeline = 'data-gl-original-video-timeline'

/** Install one self-contained reader per document. Keep edit data on the
 * video, separate from the script, even when captions contain HTML. */
export function updateVideoReader(html: string) {
  const { tokens } = scanHtmlSource(html)
  const existing = tokens.findIndex(t => t.kind === 'start-tag' && t.name === 'script' &&
    t.attributes?.some(a => a.name === 'id' && a.decodedValue === 'gl-video-timeline'))
  const needed = tokens.some(t => t.kind === 'start-tag' && t.name === 'video' && t.attributes?.some(a => a.name === timeline))
  const code = needed ? '<script id="gl-video-timeline">' + videoTimelineRuntimeSource() + '</script>' : ''
  if (existing >= 0) {
    const end = tokens.slice(existing + 1).find(t => t.kind === 'end-tag' && t.name === 'script')
    return end ? html.slice(0, tokens[existing].span.start) + code + html.slice(end.span.end) : html
  }
  const at = tokens.find(t => t.kind === 'end-tag' && (t.name === 'body' || t.name === 'html'))?.span.start ?? html.length
  return html.slice(0, at) + code + html.slice(at)
}

/** Only a parsed video or a single template mount owns a writable opening tag. */
export function videoSource(html: string, report: HtmlPreviewTargetReport, locator: HtmlPreviewSourceLocator, child: boolean) {
  if (!report.video || report.live?.tag !== 'video' || report.attributeName !== 'src') return
  // The preview flags all child nodes as runtime nodes to avoid writing
  // through the outer path. Here the source is already local to that frame.
  const local = child && locateHtmlSourceTarget(html, { ...report, authoring: undefined, scriptCreated: false }, locator)
  const span = local && local.status === 'editable' ? local.locator.elementSpan : locator.elementSpan
  const start = span.end ? span.start : templateImage(html, { ...report.live, src: report.rawText, domPath: report.domPath })?.start
  if (start === undefined) return
  const tag = parseHtmlStartTag(html, start)
  if (tag?.name !== 'video' || (tag.attributes.find(a => a.name === 'src')?.decodedValue ?? '') !== report.rawText) return
  locator.originalVideo = tag.attributes.some(a => a.name === original)
  return start
}

function videoUrl({ bytes, mimeType, name }: HtmlVideoChange) {
  if (!bytes?.length || !mimeType || !name) throw new Error('请选择视频文件')
  const mime = mimeType.toLowerCase()
  const header = Buffer.from(bytes.subarray(0, 12))
  const valid = mime === 'video/webm' ? header.length >= 4 && header.readUInt32BE() === 0x1a45dfa3
    : mime === 'video/ogg' ? header.toString('ascii', 0, 4) === 'OggS'
    : (mime === 'video/mp4' || mime === 'video/quicktime') && header.toString('ascii', 4, 8) === 'ftyp'
  if (!valid) throw new Error('请选择格式正确的视频文件')
  return 'data:' + mime + ';base64,' + Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

/** A video src overrides its source children natively. Leave the children,
 * tracks, event handlers and original selection order intact on restore. */
export async function videoTagEdits(html: string, start: number, change: HtmlVideoChange,
  operationId: string, file?: { entryRealPath: string; rootRealPath: string }) {
  const tag = parseHtmlStartTag(html, start)
  if (tag?.name !== 'video') throw new Error('视频已变化，请重新选择')
  const attr = (name: string) => tag.attributes.find(a => a.name === name)
  const video: Record<string, string | null> = {}
  const stored: Record<string, string | null> = {}
  if (change.restore) {
    const prior: unknown = JSON.parse(attr(original)?.decodedValue ?? '')
    if (prior !== null && typeof prior !== 'string') throw new Error('原视频地址已变化')
    video.src = prior
    stored[original] = null
    if (attr(originalTimeline) || attr(timeline)) {
      video[timeline] = attr(originalTimeline)?.decodedValue ?? null
      stored[originalTimeline] = null
    }
  } else if (change.bytes) {
    const url = videoUrl(change)
    const previous = attr('src')?.decodedValue ?? null
    if (url !== previous) {
      if (!attr(original)) {
        stored[original] = JSON.stringify(previous)
        if (attr(timeline)) stored[originalTimeline] = attr(timeline)!.decodedValue!
      }
      // The original edit points may fall beyond the replacement's duration.
      // Restore them together with that original instead of silently retiming.
      if (attr(timeline)) video[timeline] = null
      video.src = url
    }
  }
  if (change.poster !== undefined) {
    const poster = change.poster && await prepareHtmlImage({ ...change.poster, file, operationId })
    if (poster !== (attr('poster')?.decodedValue ?? null)) video.poster = poster
  }
  for (const name of ['controls', 'muted', 'loop', 'autoplay', 'playsinline'] as const) {
    if (change[name] !== undefined && change[name] !== !!attr(name)) video[name] = change[name] ? '' : null
  }
  if (change.preload !== undefined && change.preload !== attr('preload')?.decodedValue) video.preload = change.preload
  if (change.timeline !== undefined) {
    const value = change.timeline && JSON.stringify(change.timeline)
    if (value !== (attr(timeline)?.decodedValue ?? null)) video[timeline] = value
    else delete video[timeline]
  }
  const videoBefore = Object.fromEntries(Object.keys(video).map(key => {
    const a = attr(key)
    return [key, a ? a.decodedValue ?? '' : null]
  }))
  return { video, videoBefore, edits: attributeSplices(html, start, { ...video, ...stored }) }
}
