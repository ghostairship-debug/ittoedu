import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { VideoTimeline } from '../../../shared/html/videoTimeline'
import { installVideoAudio } from '../../../shared/html/videoAudioRuntime'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import type { VideoRow } from './HtmlVideoEdits'

export type VideoNote = VideoTimeline['annotations'][number]

/** The source clock can jump backwards at a cut. Only the composed clock
 * reaches the scrubber, the subtitle track or an assistant selection. */
export function sourceSecond(row: VideoRow, time: number) {
  return Math.min(row.segment.end, row.segment.start + Math.max(0, time - row.start) * row.segment.rate)
}

export async function captureVideoFrame(video: HTMLVideoElement) {
  if (!video.videoWidth || video.readyState < 2) throw new Error('视频画面尚未就绪。')
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  canvas.getContext('2d')!.drawImage(video, 0, 0)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92))
  if (!blob) throw new Error('无法获取当前视频帧。')
  return { name: '视频封面.jpg', mimeType: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) }
}

function Annotation({ note, selected, disabled, onPick, onMove }: {
  note: VideoNote; selected: boolean; disabled: boolean; onPick(): void; onMove(x: number, y: number): void
}) {
  const drag = useRef<{ left: number; top: number; width: number; height: number } | undefined>(undefined)
  const [preview, setPreview] = useState<{ x: number; y: number }>()
  const clamp = (v: number) => Math.min(100, Math.max(0, Math.round(v * 10) / 10))
  return <button className="html-video-annotation" type="button" disabled={disabled}
    aria-pressed={selected} title="拖动调整标注位置" onClick={onPick}
    style={{ left: (preview?.x ?? note.x) + '%', top: (preview?.y ?? note.y) + '%',
      color: note.color, fontSize: note.size + 'px' }}
    onPointerDown={e => {
      if (e.button !== 0) return
      const { width, height } = e.currentTarget.parentElement!.getBoundingClientRect()
      drag.current = { left: e.clientX, top: e.clientY, width, height }
      e.currentTarget.setPointerCapture(e.pointerId)
      onPick()
    }}
    onPointerMove={e => {
      const start = drag.current
      if (!start) return
      setPreview({ x: clamp(note.x + (e.clientX - start.left) / start.width * 100),
        y: clamp(note.y + (e.clientY - start.top) / start.height * 100) })
    }}
    onPointerUp={() => {
      drag.current = undefined
      if (preview && (preview.x !== note.x || preview.y !== note.y)) onMove(preview.x, preview.y)
      setPreview(undefined)
    }}
    onLostPointerCapture={() => { drag.current = undefined; setPreview(undefined) }}>{note.text}</button>
}

export function HtmlVideoStage({ media, target, src, poster, timeline, row, time, playing, seekVersion, selectedNote, disabled, volume,
  onNote, moveNote, onTick, onNext, onDuration, onIssue }: {
  media: RefObject<HTMLVideoElement | null>; target: HtmlSelectedTarget; src: string; poster?: string
  timeline: VideoTimeline; row?: VideoRow; time: number; playing: boolean; seekVersion: number
  selectedNote?: number; disabled: boolean; volume?: number
  onNote(index: number): void; moveNote(index: number, x: number, y: number): void
  onTick(time: number): void; onNext(): void; onDuration(duration: number): void; onIssue(issue: string): void
}) {
  const video = target.report.video!
  const segment = row?.segment
  const source = segment?.source ? timeline.sources?.[segment.source]?.src : src
  const css = target.report.imageStyle ?? {}
  const scale = css.scale?.split(/\s+/).map(Number)
  const style: CSSProperties = {
    objectFit: css['object-fit'] as CSSProperties['objectFit'], objectPosition: css['object-position'],
    rotate: css.rotate, scale: scale?.length ? [scale[0] < 0 ? -1 : 1, (scale[1] ?? scale[0]) < 0 ? -1 : 1].join(' ') : undefined,
    opacity: css.opacity, filter: css.filter, clipPath: css['clip-path'], borderRadius: css['border-top-left-radius'],
    maskImage: css['mask-image'], maskComposite: css['mask-composite'] as CSSProperties['maskComposite'],
  }
  const aspect = Math.max(1, parseFloat(css.width) || target.report.rect.width || video.width || 16) /
    Math.max(1, parseFloat(css.height) || target.report.rect.height || video.height || 9)

  // Synchronise on explicit seeks or a new clip, never feed each paint back
  // into currentTime. This also plays repeated uses of one source correctly.
  useLayoutEffect(() => {
    const el = media.current
    if (!el || !source || !row) return
    let released = false, frame = 0, advanced = false
    function advance() {
      if (released || advanced) return
      advanced = true
      onNext()
    }
    function tick() {
      if (released || advanced) return
      if (!el!.seeking) {
        if (el!.currentTime >= row!.segment.end || el!.ended) return advance()
        onTick(row!.start + Math.max(0, el!.currentTime - row!.segment.start) / row!.segment.rate)
      }
      frame = requestAnimationFrame(tick)
    }
    const start = () => {
      const second = sourceSecond(row, time)
      if (Math.abs(second - el.currentTime) > .001) el.currentTime = second
      el.playbackRate = row.segment.rate
      if (!playing) { el.pause(); return }
      el.addEventListener('ended', advance)
      void el.play().then(() => { if (!released) tick() }).catch(() => {
        if (!released) onIssue('视频无法播放，请检查文件格式和来源。')
      })
    }
    if (el.readyState >= 1) start()
    else el.addEventListener('loadedmetadata', start, { once: true })
    return () => {
      released = true
      cancelAnimationFrame(frame)
      el.removeEventListener('loadedmetadata', start)
      el.removeEventListener('ended', advance)
      el.pause()
    }
  }, [source, row?.index, segment?.start, segment?.end, segment?.rate, playing, seekVersion])

  useLayoutEffect(() => {
    const el = media.current
    if (!el) return
    el.volume = volume ?? segment?.volume ?? 1
    el.muted = !!video.muted || !!segment?.muted
  }, [source, segment?.muted, segment?.volume, volume, video.muted])

  useLayoutEffect(() => {
    const el = media.current
    if (!el || !row || !timeline.audio) return
    return installVideoAudio(el, timeline.audio, () => ({
      time: row.start + Math.max(0, el.currentTime - row.segment.start) / row.segment.rate,
      rate: el.playbackRate / row.segment.rate,
    }))
  }, [source, row, timeline.audio])

  const visible = (item: { start: number; end: number }) => item.start <= time && item.end > time
  const captions = timeline.captions.filter(visible)
  return <div className="html-video-stage">
    <div className="html-video-frame" style={{ width: 'min(100cqw, ' + 100 * aspect + 'cqh)', aspectRatio: String(aspect) }}>
      <video ref={media} src={source || undefined} poster={!segment?.source && !time ? poster : undefined}
        aria-label="剪辑预览" playsInline preload="auto" style={style}
        onLoadedMetadata={event => {
          const el = event.currentTarget
          if (el.duration === Infinity) el.currentTime = 1e7
        }}
        onDurationChange={event => {
          const el = event.currentTarget
          if (!segment?.source && Number.isFinite(el.duration) && el.duration > 0) onDuration(el.duration)
        }}
        onError={() => onIssue('无法加载视频，请检查来源或替换视频。')} />
      {captions.length > 0 && <div className="html-video-subtitles">
        {captions.map((caption, i) => <span key={i}>{caption.text}</span>)}
      </div>}
      {timeline.annotations.map((note, index) => visible(note) && <Annotation key={index} note={note}
        disabled={disabled} selected={index === selectedNote} onPick={() => onNote(index)}
        onMove={(x, y) => moveNote(index, x, y)}/>)}
    </div>
  </div>
}
