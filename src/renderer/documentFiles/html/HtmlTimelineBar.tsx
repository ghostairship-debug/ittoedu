import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react'
import { Pause, Play, StepBack, StepForward, Trash2, Volume2, VolumeX } from 'lucide-react'
import { filmAudioTags } from '../../../shared/html/filmAudio'
import { applyHtmlSourceEdit } from '../../../shared/html/htmlSourceEdits'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { HtmlPreviewController } from './htmlPreviewController'
import { commitHtmlSource } from './commitHtmlSource'

export type TimelineFlushResult = { ok: true; source?: string } | { ok: false; issue: string }

type Props = {
  broker: HtmlPreviewController | null
  analysis: HtmlSourceAnalysis
  committed: DocumentSnapshot
  documents?: DocumentHostAPI
  disabled: boolean
  report(message: string): void
  timelineInput?: MutableRefObject<(() => Promise<TimelineFlushResult>) | null>
}

type FieldKind = 'src' | 'at' | 'volume'
type PendingField = {
  key: string
  kind: FieldKind
  track: ReturnType<typeof filmAudioTags>[number]
  input: HTMLInputElement
}

function stamp(seconds: number) {
  const ms = Math.round(seconds * 1000)
  return Math.floor(ms / 60000) + ':' + (ms % 60000 / 1000).toFixed(3).padStart(6, '0')
}
const empty = () => undefined
const idle = () => empty

export function HtmlTimelineBar({ broker, analysis, committed, documents, disabled, report, timelineInput }: Props) {
  const film = useSyncExternalStore(broker?.subscribeFilm ?? idle, broker?.readFilm ?? empty)
  const tracks = useMemo(() => /<audio\b/i.test(analysis.source)
    ? filmAudioTags(analysis.structure.roots).filter(t => 'data-at' in t.attributes) : [], [analysis])
  const [open, setOpen] = useState(false)
  const [start, setStart] = useState<number>()
  const [end, setEnd] = useState<number>()
  const [busy, setBusy] = useState(false)
  const pendingField = useRef<PendingField | null>(null)
  const committedField = useRef<{ key: string; value: string } | null>(null)
  const inflight = useRef<Promise<TimelineFlushResult> | null>(null)

  async function applyTrackChange(track: typeof tracks[number], patch: Record<string, string | null> | null): Promise<TimelineFlushResult> {
    if (disabled) return { ok: true }
    setBusy(true)
    try {
      const target = { kind: 'element' as const, from: track.from, to: track.to }
      const result = applyHtmlSourceEdit(analysis.source, patch ? { type: 'attributes', target, patch } : { type: 'remove', target })
      if (!result.ok) throw new Error(result.message)
      if (result.changed) {
        await commitHtmlSource(committed, result.source, documents)
        return { ok: true, source: result.source }
      }
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      report(message)
      return { ok: false, issue: message }
    } finally {
      setBusy(false)
    }
  }

  async function commitField(field: PendingField, fromPrepare: boolean): Promise<TimelineFlushResult> {
    const { key, kind, track, input } = field
    if (committedField.current?.key === key && committedField.current.value === input.value) return { ok: true }
    const { attributes: a, src = '' } = track
    const embedded = src.startsWith('data:')
    const volume = Number(a['data-volume'] ?? 1)
    let patch: Record<string, string | null> | null = null
    if (kind === 'src') {
      const value = input.value.trim()
      if (!value && !embedded) {
        if (!fromPrepare) input.value = src
        else return { ok: false, issue: '音频来源不能为空，已保留输入。' }
      } else if (value && value !== src) {
        patch = { src: value, 'data-recorded-duration': null,
          ...(a['data-recorded-duration'] === a['data-duration'] && { 'data-duration': null }) }
      }
    } else if (kind === 'at') {
      if (!input.checkValidity()) {
        if (!fromPrepare) input.value = input.defaultValue
        else return { ok: false, issue: '起播秒数格式无效，已保留输入。' }
      } else if (input.valueAsNumber !== track.at) {
        patch = { 'data-at': input.value }
      }
    } else if (kind === 'volume') {
      if (!input.checkValidity()) {
        if (!fromPrepare) input.value = input.defaultValue
        else return { ok: false, issue: '音量应在 0 到 1 之间，已保留输入。' }
      } else if (input.valueAsNumber !== volume) {
        patch = { 'data-volume': input.value }
      }
    }
    if (!patch) return { ok: true }
    committedField.current = { key, value: input.value }
    if (pendingField.current?.key === key) pendingField.current = null
    const work = applyTrackChange(track, patch)
    inflight.current = work
    try {
      const outcome = await work
      if (!outcome.ok) committedField.current = null
      return outcome
    } finally {
      if (inflight.current === work) inflight.current = null
    }
  }

  useEffect(() => {
    if (!timelineInput) return
    timelineInput.current = async () => {
      if (inflight.current) {
        const current = await inflight.current
        if (!current.ok) return current
      }
      const pending = pendingField.current
      if (!pending || !pending.input.isConnected) return { ok: true }
      return commitField(pending, true)
    }
    return () => { timelineInput.current = null }
  })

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
    await applyTrackChange(track, patch)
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
        const rowKey = committed.revision + ':' + track.from
        const bindField = (kind: FieldKind) => {
          const fieldKey = rowKey + ':' + kind
          return {
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
              if (committedField.current?.key === fieldKey) committedField.current = null
              pendingField.current = { key: fieldKey, kind, track, input: e.currentTarget }
            },
            onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
              const target = pendingField.current?.key === fieldKey
                ? pendingField.current : { key: fieldKey, kind, track, input: e.currentTarget }
              if (pendingField.current?.key === fieldKey) pendingField.current = null
              void commitField(target, false)
            },
          }
        }
        return <div key={rowKey} onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.target.blur()
        }}>
          <strong title={name}>{name}</strong>
          <input aria-label="音频来源" type="text" defaultValue={embedded ? '' : src} placeholder={embedded ? '内嵌音频，输入新来源' : '音频路径'}
            {...bindField('src')}/>
          <label>起播 <input aria-label="起播秒数" type="number" step="any" required defaultValue={track.at}
            {...bindField('at')}/> 秒</label>
          <span>{a['data-duration'] ? a['data-duration'] + ' 秒' : '时长未知'}</span>
          <label>音量 <input type="number" aria-label="音量" min={0} max={1} step="any" required
            defaultValue={Number.isFinite(volume) ? volume : 1} {...bindField('volume')}/></label>
          <button type="button" aria-label={muted ? '取消静音' : '静音'} aria-pressed={muted}
            onClick={() => void change(track, { muted: muted ? null : '', 'data-muted': null })}>
            {muted ? <VolumeX size={15}/> : <Volume2 size={15}/>}</button>
          <button type="button" aria-label="删除声轨" onClick={() => void change(track, null)}><Trash2 size={15}/></button>
        </div>
      })}
    </fieldset>}
  </section>
}
