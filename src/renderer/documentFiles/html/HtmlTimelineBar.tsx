import { useMemo, useState, useSyncExternalStore } from 'react'
import { Pause, Play, StepBack, StepForward, Trash2, Volume2, VolumeX } from 'lucide-react'
import { filmAudioTags } from '../../../shared/html/filmAudio'
import { applyHtmlSourceEdit } from '../../../shared/html/htmlSourceEdits'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { HtmlPreviewController } from './htmlPreviewController'
import { commitHtmlSource } from './commitHtmlSource'

type Props = {
  broker: HtmlPreviewController | null
  analysis: HtmlSourceAnalysis
  committed: DocumentSnapshot
  documents?: DocumentHostAPI
  disabled: boolean
  report(message: string): void
}

function stamp(seconds: number) {
  const ms = Math.round(seconds * 1000)
  return Math.floor(ms / 60000) + ':' + (ms % 60000 / 1000).toFixed(3).padStart(6, '0')
}
const empty = () => undefined
const idle = () => empty

export function HtmlTimelineBar({ broker, analysis, committed, documents, disabled, report }: Props) {
  const film = useSyncExternalStore(broker?.subscribeFilm ?? idle, broker?.readFilm ?? empty)
  const tracks = useMemo(() => /<audio\b/i.test(analysis.source)
    ? filmAudioTags(analysis.structure.roots).filter(t => 'data-at' in t.attributes) : [], [analysis])
  const [open, setOpen] = useState(false)
  const [start, setStart] = useState<number>()
  const [end, setEnd] = useState<number>()
  const [busy, setBusy] = useState(false)
  if (!film && !tracks.length) return null
  const range = start !== undefined && end !== undefined && film && end <= film.duration
  const at = film?.position ?? 0
  const control = (action: 'play' | 'pause') => broker?.controlFilm({ action })
  const step = (deltaFrames: number) => broker?.controlFilm({ action: 'step', deltaFrames })
  function reference() {
    control('pause')
    const event = new CustomEvent('guoling:reference-time', { cancelable: true,
      detail: { documentId: committed.documentId, start: range ? start : at, end: range ? end : undefined } })
    if (window.dispatchEvent(event)) report('请打开可接收截图的主输入框后再引用。')
  }
  async function change(track: typeof tracks[number], patch: Record<string, string | null> | null) {
    if (busy || disabled) return
    setBusy(true)
    try {
      const target = { kind: 'element' as const, from: track.from, to: track.to }
      const result = applyHtmlSourceEdit(analysis.source, patch ? { type: 'attributes', target, patch } : { type: 'remove', target })
      if (!result.ok) throw new Error(result.message)
      if (result.changed) await commitHtmlSource(committed, result.source, documents)
    } catch (error) { report(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return <section className="html-timeline" aria-label="时间轴">
    <div className="html-timeline__controls">
      {film && <>
        <button type="button" aria-label="上一帧" onClick={() => step(-1)}><StepBack size={15}/></button>
        <button type="button" aria-label={film.playing ? '暂停' : '播放'} onClick={() => control(film.playing ? 'pause' : 'play')}>
          {film.playing ? <Pause size={16}/> : <Play size={16}/>}</button>
        <button type="button" aria-label="下一帧" onClick={() => step(1)}><StepForward size={15}/></button>
        <span title={film.width + ' × ' + film.height + ' · ' + film.fps + ' fps · ' + film.renderMode +
          (film.assetsReady ? '' : ' · 素材未就绪')}>{stamp(at)} / {stamp(film.duration)}</span>
        <input aria-label="播放进度" type="range" min={0} max={film.duration} step="any" value={at}
          onPointerDown={() => control('pause')} onChange={e => broker?.controlFilm({ action: 'seek', seconds: e.target.valueAsNumber })}/>
        <button type="button" onClick={() => { setStart(at); if (end !== undefined && end <= at) setEnd(undefined) }}>
          起点{start !== undefined && ' ' + +start.toFixed(3)}</button>
        <button type="button" disabled={start === undefined || at <= start} onClick={() => setEnd(at)}>
          终点{end !== undefined && ' ' + +end.toFixed(3)}</button>
        {start !== undefined && <button type="button" onClick={() => { setStart(undefined); setEnd(undefined) }}>清除区间</button>}
        <button type="button" disabled={disabled} onClick={reference}>{range ? '引用区间' : '引用时刻'}</button>
      </>}
      {!!tracks.length && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>声轨 ({tracks.length})</button>}
    </div>
    {open && !!tracks.length && <fieldset className="html-timeline__tracks" disabled={disabled || busy}>
      {tracks.map((track, index) => {
        const { attributes: a, src = '' } = track
        const muted = 'muted' in a || 'data-muted' in a && !/^(false|0)$/i.test(a['data-muted'])
        const name = a.title || a['data-role'] || a.id || a['data-video-track'] || '声轨 ' + (index + 1)
        const embedded = src.startsWith('data:')
        const volume = Number(a['data-volume'] ?? 1)
        return <div key={committed.revision + ':' + track.from} onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.target.blur()
        }}>
          <strong title={name}>{name}</strong>
          <input aria-label="音频来源" type="text" defaultValue={embedded ? '' : src} placeholder={embedded ? '内嵌音频，输入新来源' : '音频路径'}
            onBlur={e => {
              const value = e.target.value.trim()
              if (!value && !embedded) e.target.value = src
              if (value && value !== src) void change(track, { src: value, 'data-recorded-duration': null,
                ...(a['data-recorded-duration'] === a['data-duration'] && { 'data-duration': null }) })
            }}/>
          <label>起播 <input aria-label="起播秒数" type="number" step="any" required defaultValue={track.at}
            onBlur={e => {
              if (!e.target.checkValidity()) e.target.value = e.target.defaultValue
              else if (e.target.valueAsNumber !== track.at)
                void change(track, { 'data-at': e.target.value })
            }}/> 秒</label>
          <span>{a['data-duration'] ? a['data-duration'] + ' 秒' : '时长未知'}</span>
          <label>音量 <input type="number" aria-label="音量" min={0} max={1} step="any" required
            defaultValue={Number.isFinite(volume) ? volume : 1} onBlur={e => {
              if (!e.target.checkValidity()) e.target.value = e.target.defaultValue
              else if (e.target.valueAsNumber !== volume)
                void change(track, { 'data-volume': e.target.value })
            }}/></label>
          <button type="button" aria-label={muted ? '取消静音' : '静音'} aria-pressed={muted}
            onClick={() => void change(track, { muted: muted ? null : '', 'data-muted': null })}>
            {muted ? <VolumeX size={15}/> : <Volume2 size={15}/>}</button>
          <button type="button" aria-label="删除声轨" onClick={() => void change(track, null)}><Trash2 size={15}/></button>
        </div>
      })}
    </fieldset>}
  </section>
}
