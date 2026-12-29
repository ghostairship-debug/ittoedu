import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { VideoTimeline } from '../../../shared/html/videoTimeline'
import { minClip, videoRows } from './HtmlVideoEdits'
import './htmlVideoTracks.css'

export type VideoTrackSelection = { kind: 'segments' | 'captions' | 'annotations'; index: number }
type Props = {
  timeline: VideoTimeline
  sourceDurations: number[]
  time: number
  selected: VideoTrackSelection
  disabled: boolean
  onSeek(time: number): void
  onSelect(selection: VideoTrackSelection): void
  onTrim(index: number, patch: { start?: number; end?: number }): void
}
type Edge = 'start' | 'end'
type Gesture = { id: number; x: number; trim?: { index: number; edge: Edge } }
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(x, max))
const round = (x: number) => Math.round(x * 1000) / 1000
const stamp = (s: number) => {
  const value = round(s)
  return Math.floor(value / 60) + ':' + (value % 60).toFixed(3).padStart(6, '0').replace(/\.?0+$/, '')
}
const edgeName = { start: '入点', end: '出点' }

// Concurrent notes retain their own hit targets on a scrollable lane.
function cueTracks(items: VideoTimeline['captions']) {
  const ends: number[] = []
  return items.map((item, index) => ({ ...item, index })).sort((a, b) => a.start - b.start).map(item => {
    const free = ends.findIndex(end => end <= item.start)
    const line = free < 0 ? ends.length : free
    ends[line] = item.end
    return { ...item, line }
  })
}

export function HtmlVideoTracks({ timeline, sourceDurations, time, selected, disabled, onSeek, onSelect, onTrim }: Props) {
  const rows = videoRows(timeline)
  const duration = rows.at(-1)?.end ?? 0
  const position = (s: number) => 100 * clamp(s / (duration || 1), 0, 1) + '%'
  const range = (start: number, end: number) => ({ left: position(start), width: position(end - start) })
  const scroll = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const drag = useRef<Gesture | null>(null)
  const [preview, setPreview] = useState<{ time: number; text: string }>()
  const locked = disabled || !duration

  useLayoutEffect(() => {
    const box = scroll.current
    if (!box || !duration || drag.current) return
    const x = time / duration * box.scrollWidth
    if (x < box.scrollLeft || x > box.scrollLeft + box.clientWidth)
      box.scrollLeft = x - box.clientWidth / 2
  }, [time, duration, zoom])

  function seekAt(clientX: number) {
    const rect = content.current!.getBoundingClientRect()
    return clamp((clientX - rect.left) * duration / (rect.width || 1), 0, duration)
  }
  function begin(event: PointerEvent, selection?: VideoTrackSelection, edge?: Edge) {
    if (locked || event.button !== 0 || drag.current) return
    event.preventDefault()
    event.stopPropagation()
    content.current!.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX,
      trim: edge && selection ? { edge, index: selection.index } : undefined }
    if (!edge) onSeek(seekAt(event.clientX))
    if (selection) onSelect(selection)
  }
  function cancel() {
    drag.current = null
    setPreview(undefined)
  }
  function update(event: PointerEvent, finish = false) {
    const gesture = drag.current
    if (!gesture || event.pointerId !== gesture.id) return
    if (finish || locked) cancel()
    if (locked) return
    if (!gesture.trim) {
      if (!finish || event.clientX !== gesture.x) onSeek(seekAt(event.clientX))
      return
    }
    const { index, edge } = gesture.trim
    const row = rows[index]
    if (!row || event.clientX === gesture.x) { setPreview(undefined); return }
    const { segment } = row
    // Drag distance is in output seconds. Trim values are in original media seconds.
    const delta = (event.clientX - gesture.x) * duration / (content.current!.getBoundingClientRect().width || 1)
    const next = round(segment[edge] + delta * segment.rate)
    const value = edge === 'start' ? clamp(next, 0, segment.end - minClip)
      : clamp(next, segment.start + minClip, sourceDurations[index] || segment.end)
    if (finish) {
      if (value !== segment[edge]) onTrim(index, { [edge]: value })
    } else setPreview({ time: row[edge] + (value - segment[edge]) / segment.rate, text: edgeName[edge] + ' ' + stamp(value) })
  }
  function pick(kind: VideoTrackSelection['kind'], index: number, start: number) {
    return {
      disabled: locked,
      'aria-pressed': selected.kind === kind && selected.index === index,
      onPointerDown: (e: PointerEvent) => begin(e, { kind, index }),
      onClick: (e: { detail: number }) => { if (!e.detail) { onSeek(start); onSelect({ kind, index }) } },
    }
  }
  const ticks = 5 * zoom
  return <section className="html-video-tracks" aria-label="视频时间轴">
    <div className="html-video-tracks__labels">
      <div>
        <button type="button" title="缩小时间轴" aria-label="缩小时间轴" disabled={locked || zoom === 1}
          onClick={() => setZoom(zoom / 2)}><Minus size={13}/></button>
        <button type="button" title="放大时间轴" aria-label="放大时间轴" disabled={locked || zoom >= 16}
          onClick={() => setZoom(zoom * 2)}><Plus size={13}/></button>
      </div>
      <span>视频</span><span>字幕</span><span>标注</span>
    </div>
    <div ref={scroll} className="html-video-tracks__scroll">
      <div ref={content} className="html-video-tracks__content" style={{ width: zoom * 100 + '%' }}
        onPointerDown={e => begin(e)} onPointerMove={e => update(e)} onPointerUp={e => update(e, true)}
        onPointerCancel={cancel} onLostPointerCapture={cancel}>
        <div className="html-video-tracks__ruler" role="slider" aria-label="播放头" tabIndex={locked ? -1 : 0}
          aria-valuemin={0} aria-valuemax={duration} aria-valuenow={time} aria-valuetext={stamp(time)} aria-disabled={locked}
          onKeyDown={e => {
            const step = e.shiftKey ? 1 : .1
            const next = { Home: 0, End: duration, ArrowLeft: time - step, ArrowRight: time + step }[e.key]
            if (locked || next === undefined) return
            e.preventDefault(); e.stopPropagation(); onSeek(clamp(next, 0, duration))
          }}>
          {Array.from({ length: ticks }, (_, n) => <span key={n} style={{ left: n * 100 / ticks + '%' }}>{stamp(duration * n / ticks)}</span>)}
        </div>
        <div className="html-video-tracks__lane">
          {rows.map(({ index, segment, start, end }) => {
            const name = (segment.source && timeline.sources?.[segment.source]?.name) || '片段 ' + (index + 1)
            return <div key={index} className="html-video-tracks__segment" style={range(start, end)}>
              <button type="button" {...pick('segments', index, start)} aria-label={'视频片段 ' + (index + 1)}
                title={name + ' · ' + stamp(segment.start) + ' – ' + stamp(segment.end)}>
                {name} · {round(end - start)}s{segment.rate !== 1 && ' · ' + segment.rate + '×'}
              </button>
              {(['start', 'end'] as const).map(edge => <span key={edge} data-trim={edge}
                title={'拖动调整片段 ' + (index + 1) + ' 的' + edgeName[edge]}
                onPointerDown={e => begin(e, { kind: 'segments', index }, edge)}/>)}
            </div>
          })}
        </div>
        {(['captions', 'annotations'] as const).map(kind =>
          <div key={kind} className="html-video-tracks__lane" data-kind={kind}>
            {cueTracks(timeline[kind]).map(({ start, end, text, index, line }) => <button type="button" key={index}
              {...pick(kind, index, start)} style={{ ...range(start, end), top: line * 100 + '%' }} title={text}
              aria-label={(kind === 'captions' ? '字幕 ' : '标注 ') + (index + 1) + ' ' + text}>{text}</button>)}
          </div>)}
        <i className="html-video-tracks__head" style={{ left: position(time) }}/>
        {preview && <i className="html-video-tracks__preview" style={{ left: position(preview.time) }}>
          <span style={{ [preview.time > duration / 2 ? 'right' : 'left']: 0 }}>{preview.text}</span>
        </i>}
      </div>
    </div>
  </section>
}
