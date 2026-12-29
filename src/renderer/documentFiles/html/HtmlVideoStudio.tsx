import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowLeft, ArrowRight, Camera, Captions, Copy, Film, Pause, Play, RotateCcw, Scissors, Trash2, Type } from 'lucide-react'
import type { HtmlPreviewEditOutcome, HtmlVideoChange } from '../../../shared/workbench/htmlPreview'
import { timelineDuration, type VideoTimeline } from '../../../shared/html/videoTimeline'
import type { MediaEditContext } from '../../editing/media/MediaEditContext'
import { VideoAudioTools } from '../../editing/media/VideoAudioTools'
import { DismissibleError } from '../../ui/DismissibleError'
import { storyTime } from '../../workbench/studio/storyboard'
import { inspectShot } from '../../workbench/studio/storyboardMedia'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import { editSegments, minClip, videoRows, type VideoSegmentEdit } from './HtmlVideoEdits'
import { HtmlVideoStage, captureVideoFrame, sourceSecond, type VideoNote } from './HtmlVideoStage'
import { HtmlVideoTracks, type VideoTrackSelection } from './HtmlVideoTracks'
import { videoContext } from './HtmlVideoContext'
import './htmlVideoStudio.css'

type Props = {
  src: string; poster?: string; target: HtmlSelectedTarget; busy?: boolean; revision?: number
  onChange(change: HtmlVideoChange): Promise<HtmlPreviewEditOutcome>
  onContext?(context: MediaEditContext | null): void
}
type Segment = VideoTimeline['segments'][number]
type LabelKind = 'captions' | 'annotations'
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const labelError = (error: unknown) => error instanceof Error ? error.message : '未能完成视频编辑。'
const selectionAt = (index: number): VideoTrackSelection => ({ kind: 'segments', index })
const first = selectionAt(0)

function NumberField({ label, name, value, min, max, step = .1, change }: {
  label: string; name?: string; value: number; min: number; max: number; step?: number; change(v: number): void
}) {
  const [draft, setDraft] = useState<string>()
  return <label>{label}<input type="number" aria-label={name || label} min={min} max={max} step={step}
    value={draft ?? Number(value.toFixed(3))} onChange={event => setDraft(event.target.value)}
    onKeyDown={e => {
      if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
      if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined) }
    }}
    onBlur={() => {
      setDraft(undefined)
      if (!draft || !Number.isFinite(+draft)) return
      const v = clamp(+draft, min, max)
      if (v !== value) change(v)
    }}/></label>
}

function LabelField({ text, label, change }: { text: string; label: string; change(text: string): void }) {
  const [draft, setDraft] = useState<string>()
  return <textarea rows={1} aria-label={label} value={draft ?? text} placeholder="输入文字"
    onChange={e => setDraft(e.target.value)}
    onBlur={() => {
      if (draft !== undefined && draft.trim() && draft !== text) change(draft)
      setDraft(undefined)
    }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur() }
      if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined) }
    }}/>
}

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(blob)
  })
}

/** Every completed edit uses the document's normal command and undo path.
 * The preview owns only its playhead, transient controls and current selection. */
export function HtmlVideoStudio(props: Props) {
  return <Studio key={props.target.report.handle} {...props}/>
}

function Studio({ src, poster, target, busy, onChange, onContext, revision }: Props) {
  const media = useRef<HTMLVideoElement>(null)
  const video = target.report.video!
  const [loaded, setLoaded] = useState<{ src: string; duration: number }>()
  const duration = (loaded?.src === src ? loaded.duration : video.duration) || 0
  const timeline = useMemo<VideoTimeline>(() => video.timeline ?? {
    segments: duration ? [{ start: 0, end: duration, rate: 1, volume: 1, muted: false }] : [],
    captions: [], annotations: [],
  }, [duration, video.timeline])
  const rows = useMemo(() => videoRows(timeline), [timeline])
  const total = rows.at(-1)?.end ?? 0
  const sourceDurations = rows.map(({ segment }) => segment.source ? timeline.sources![segment.source].duration : duration)
  const [selected, select] = useState(first)
  const [cursor, setCursor] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [seekVersion, seek] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const time = Math.min(cursor, total)
  const locate = (at: number) => rows.find(row => row.end > at) ?? rows.at(-1)
  const current = locate(time)
  const selection = timeline[selected.kind][selected.index] ? selected : first
  const { kind, index } = selection
  const row = kind === 'segments' ? rows[index] : current
  const segment = row?.segment
  const label = kind !== 'segments' && timeline[kind][index]
  const note = kind === 'annotations' && timeline.annotations[index]
  const locked = !!(busy || pending)
  const editable = target.resolved.status === 'editable' && target.resolved.locator.videoEditable
  const disabled = locked || !editable || !total
  const canSplit = current && sourceSecond(current, time) - current.segment.start >= minClip - 1e-8 &&
    current.segment.end - sourceSecond(current, time) >= minClip - 1e-8
  const canDelete = kind !== 'segments' || rows.length > 1
  const request = useRef<AbortController | null>(null)
  const operation = useRef(false)
  useLayoutEffect(() => () => request.current?.abort(), [src, revision])
  // A saved edit can begin on a second source. Its duration must never be
  // used as the upper trim limit of a later clip from the original video.
  useLayoutEffect(() => {
    if (!src || !timeline.segments[0]?.source || loaded?.src === src) return
    const probe = document.createElement('video')
    probe.muted = true
    probe.preload = 'metadata'
    probe.ondurationchange = () => {
      if (Number.isFinite(probe.duration) && probe.duration > 0) setLoaded({ src, duration: probe.duration })
    }
    probe.onloadedmetadata = () => { if (probe.duration === Infinity) probe.currentTime = 1e7 }
    probe.src = src
    return () => {
      probe.ondurationchange = probe.onloadedmetadata = null
      probe.removeAttribute('src'); probe.load()
    }
  }, [src, loaded?.src, timeline.segments[0]?.source])
  useLayoutEffect(() => {
    setPlaying(false); setCursor(0); select(first); setError(null)
  }, [src])
  const issue = (message: string) => { setPlaying(false); setError(message) }
  const position = (at: number, next?: VideoTrackSelection) => {
    setPlaying(false)
    setCursor(Math.max(0, at))
    select(next ?? selectionAt(locate(at)?.index ?? 0))
    seek(v => v + 1)
  }
  const toggle = () => {
    if (playing) { setPlaying(false); return }
    if (time >= total) position(0)
    setPlaying(true)
  }
  const advance = () => {
    if (!current) return
    const following = rows[current.index + 1] ?? (video.loop ? rows[0] : undefined)
    if (!following) { setPlaying(false); setCursor(total); return }
    setCursor(following.start)
    select(selectionAt(following.index))
    seek(v => v + 1)
  }

  async function apply(change: HtmlVideoChange) {
    if (busy || operation.current) throw new Error('正在应用上一项调整，请稍后再试。')
    operation.current = true
    setPlaying(false); setPending(true); setError(null)
    try {
      const result = await onChange(change)
      if (result.status === 'rejected') throw new Error(result.detail || '视频已变化，请重新选择后编辑。')
    } finally { operation.current = false; setPending(false) }
  }
  const save = (next: VideoTimeline | null, at: number, pick: VideoTrackSelection) => {
    void apply({ kind: 'video', timeline: next }).then(() => {
      position(Math.min(at, next ? timelineDuration(next) : duration), pick)
    }).catch(error => issue(labelError(error)))
  }
  function edit(command: VideoSegmentEdit) {
    const next = editSegments(timeline, command)
    if (next === timeline) return
    const nextRows = videoRows(next)
    let targetIndex = command.type === 'split' ? (current?.index ?? 0) + 1
      : command.type === 'append' ? rows.length : command.type === 'move' ? command.to
        : command.type === 'duplicate' ? command.index + 1 : command.index
    targetIndex = Math.min(nextRows.length - 1, targetIndex)
    const dest = nextRows[targetIndex]
    let at = dest.start
    if (command.type === 'patch' && current?.index === command.index) {
      const second = sourceSecond(current, time)
      at = command.patch.start !== undefined ? dest.start
        : command.patch.end !== undefined ? Math.max(dest.start, dest.end - .04)
          : clamp(dest.start + (second - dest.segment.start) / dest.segment.rate, dest.start, dest.end)
    }
    save(next, at, selectionAt(targetIndex))
  }
  const patch = (change: Partial<Segment>) => edit({ type: 'patch', index, patch: change })
  const remove = () => {
    if (kind === 'segments') edit({ type: 'delete', index })
    else save({ ...timeline, [kind]: timeline[kind].filter((_, i) => i !== index) }, time, selectionAt(current!.index))
  }
  const addLabel = (kind: LabelKind) => {
    const start = Math.min(time, Math.max(0, total - minClip))
    const cue = { start, end: Math.min(total, start + 3), text: kind === 'captions' ? '新字幕' : '新标注' }
    const item = kind === 'annotations' ? { ...cue, x: 50, y: 35, color: '#ffdd55', size: 24 } : cue
    const next = { ...timeline, [kind]: [...timeline[kind], item] }
    save(next, start, { kind, index: timeline[kind].length })
  }
  const updateLabel = (kind: LabelKind, index: number, changes: Partial<VideoNote>) => {
    const item = { ...timeline[kind][index], ...changes }
    const next = { ...timeline, [kind]: timeline[kind].map((previous, i) => i === index ? item : previous) }
    save(next, time >= item.start && time < item.end ? time : item.start, { kind, index })
  }
  const read = async (action: (signal: AbortSignal) => Promise<void>) => {
    request.current?.abort()
    const controller = request.current = new AbortController()
    setPending(true); setPlaying(false); setError(null)
    try { await action(controller.signal) }
    catch (error) { if (!controller.signal.aborted) issue(labelError(error)) }
    finally { if (controller === request.current) setPending(false) }
  }
  const append = () => read(async signal => {
    const file = await window.desktopAPI.selectVideo()
    if (!file || signal.aborted) return
    const blob = new Blob([Uint8Array.from(file.bytes)], { type: file.mimeType })
    const { shot } = await inspectShot(blob, file.name, signal)
    const source = { name: file.name, src: await dataUrl(blob), duration: shot.duration! }
    if (signal.aborted) return
    const next = editSegments(timeline, { type: 'append', source, id: crypto.randomUUID() })
    if (next === timeline) throw new Error('无法拼接该视频，请选择可播放的 MP4 或 WebM。')
    await apply({ kind: 'video', timeline: next })
    position(total, selectionAt(rows.length))
  })
  const setCover = () => read(async signal => {
    const frame = await captureVideoFrame(media.current!)
    if (!signal.aborted) await apply({ kind: 'video', poster: frame })
  })
  const shortcut = (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
      (e.target as Element).closest('input, textarea, button, select, [role="slider"]')) return
    if (e.code === 'Space' && total) toggle()
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      position(clamp(time + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : .04), 0, total))
    else if (e.key === 'Delete' && !disabled && canDelete) remove()
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  const currentContext = useRef({ apply, time })
  useLayoutEffect(() => { currentContext.current = { apply, time } })
  useLayoutEffect(() => {
    if (!onContext || !total || !editable) return
    const context = () => videoContext({ handle: target.report.handle, src, duration, timeline, revision,
      selection: { kind, index }, time: currentContext.current.time,
      apply: next => currentContext.current.apply({ kind: 'video', timeline: next }) })
    onContext({ ...context(), capture: () => context().capture() })
    return () => onContext(null)
  }, [onContext, total, editable, target.report.handle, src, duration, timeline, kind, index, revision])

  return <section className="html-video-studio" tabIndex={0} aria-label="视频剪辑" onKeyDown={shortcut}>
    <HtmlVideoStage media={media} target={target} src={src} poster={poster} timeline={timeline} row={current}
      time={time} playing={playing} seekVersion={seekVersion} disabled={disabled}
      selectedNote={kind === 'annotations' ? index : undefined}
      onNote={i => { setPlaying(false); select({ kind: 'annotations', index: i }) }}
      moveNote={(i, x, y) => updateLabel('annotations', i, { x, y })}
      onTick={setCursor} onNext={advance}
      onDuration={duration => setLoaded({ src, duration })} onIssue={issue}/>
    <div className="html-video-stage-audio">
      <VideoAudioTools value={timeline.audio} time={time} duration={total} disabled={disabled} revision={revision}
        onChange={audio => save({ ...timeline, audio }, time, selection)}/>
    </div>
    <DismissibleError message={error} onDismiss={() => setError(null)}/>
    <div className="html-video-commands">
      <button type="button" className="html-video-play" onClick={toggle} disabled={!total || locked}
        title={playing ? '暂停' : '播放预览'} aria-label={playing ? '暂停' : '播放预览'}>
        {playing ? <Pause size={15}/> : <Play size={15}/>}
      </button>
      <output aria-label="播放进度">{storyTime(time)} / {storyTime(total)}</output>
      <button type="button" disabled={disabled || !canSplit} title="在播放头处分割视频" onClick={() => edit({ type: 'split', at: time })}>
        <Scissors size={14}/>分割</button>
      <button type="button" disabled={disabled} title="在末尾拼接另一个视频" onClick={() => void append()}><Film size={14}/>拼接</button>
      <button type="button" disabled={disabled} onClick={() => addLabel('captions')}><Captions size={14}/>字幕</button>
      <button type="button" disabled={disabled} onClick={() => addLabel('annotations')}><Type size={14}/>标注</button>
      <button type="button" disabled={disabled} title="当前帧设为封面" aria-label="当前帧设为封面"
        onClick={() => void setCover()}><Camera size={14}/><span>当前帧设为封面</span></button>
      <button type="button" disabled={disabled || !video.timeline} title="清除本次视频的全部剪辑、字幕和标注"
        onClick={() => save(null, 0, first)}><RotateCcw size={14}/>重置剪辑</button>
    </div>
    <HtmlVideoTracks timeline={timeline} sourceDurations={sourceDurations} time={time} selected={selection}
      disabled={locked || !total} onSeek={at => position(at)} onSelect={select}
      onTrim={(index, patch) => { if (!disabled) edit({ type: 'patch', index, patch }) }}/>
    <fieldset className="html-video-inspector" disabled={disabled} key={kind + index}>
      {row && segment && kind === 'segments' && <>
        <strong>片段 {index + 1}</strong>
        <NumberField label="入点" name="入点（秒）" value={segment.start} min={0} max={segment.end - minClip} change={start => patch({ start })}/>
        <NumberField label="出点" name="出点（秒）" value={segment.end} min={segment.start + minClip} max={sourceDurations[index] || segment.end} change={end => patch({ end })}/>
        <NumberField label="倍速" value={segment.rate} min={.25} max={4} step={.25} change={rate => patch({ rate })}/>
        <NumberField label="音量 %" name="音量（%）" value={segment.volume * 100} min={0} max={100} step={1} change={volume => patch({ volume: volume / 100 })}/>
        <label><input type="checkbox" checked={segment.muted} onChange={e => patch({ muted: e.target.checked })}/>片段静音</label>
        <button type="button" disabled={!index} aria-label="片段前移" title="片段前移" onClick={() => edit({ type: 'move', index, to: index - 1 })}><ArrowLeft size={14}/></button>
        <button type="button" disabled={index === rows.length - 1} aria-label="片段后移" title="片段后移" onClick={() => edit({ type: 'move', index, to: index + 1 })}><ArrowRight size={14}/></button>
        <button type="button" title="复制片段" aria-label="复制片段" onClick={() => edit({ type: 'duplicate', index })}><Copy size={14}/></button>
      </>}
      {kind !== 'segments' && label && <>
        <strong>{kind === 'captions' ? '字幕' : '标注'} {index + 1}</strong>
        <LabelField text={label.text} label={kind === 'captions' ? '字幕内容' : '标注内容'} change={text => updateLabel(kind, index, { text })}/>
        <NumberField label="开始" value={label.start} min={0} max={label.end - .001} change={start => updateLabel(kind, index, { start })}/>
        <NumberField label="结束" value={label.end} min={label.start + .001} max={total} change={end => updateLabel(kind, index, { end })}/>
        {note && <>
          <NumberField label="字号" value={note.size} min={1} max={300} step={1} change={size => updateLabel(kind, index, { size })}/>
          <input type="color" aria-label="标注颜色" value={note.color} onChange={e => updateLabel(kind, index, { color: e.target.value })}/>
        </>}
      </>}
      <button type="button" disabled={!canDelete} onClick={remove} title="删除选中项" aria-label="删除选中项"><Trash2 size={14}/></button>
    </fieldset>
  </section>
}
