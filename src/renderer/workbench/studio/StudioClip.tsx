import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Redo2, Undo2 } from 'lucide-react'
import { DismissibleError } from '../../ui/DismissibleError'
import { ClipActions, useClipHistory } from './ClipActions'
import { cueText, readVtt } from './storyboardCaptions'
import { standaloneEvidence, standaloneRange } from './storyboardEvidence'
import type { AddMediaClip } from '../attachments/AttachmentComposer'
import { alignVtt, loadCurrentClip, saveCurrentClip, trimClip } from './storyboardStorage'

type Draft = Omit<Parameters<typeof saveCurrentClip>[1], 'revision'> & { edits: Record<number, string> }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function ClipPoint({ label, value, placeholder, change, cancel }: {
  label: string; value?: number; placeholder: string; change(value?: number): void; cancel(): void
}) {
  const [editing, setEditing] = useState<'empty' | 'number'>()
  // Keep the field clear while replacing a time. The parent still owns the
  // effective range for immediate preview and saving from the keyboard.
  return <label>{label}<input type="number" min={0} step="0.001" placeholder={placeholder}
    value={editing === 'empty' ? '' : value ?? ''}
    onChange={event => {
      const text = event.currentTarget.value
      setEditing(text === '' ? 'empty' : 'number')
      change(text === '' ? undefined : Number(text))
    }}
    onBlur={() => setEditing(undefined)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Enter') event.currentTarget.blur()
      if (event.key !== 'Escape' || !editing) return
      event.preventDefault(); event.stopPropagation()
      setEditing(undefined)
      cancel()
    }}/></label>
}

export function ClipRange({ start, end, update, preview, cancel }: {
  start: number; end?: number; update(start: number, end?: number): void; preview(): void; cancel(): void
}) {
  return <div className="studio-row">
    <ClipPoint label="入点（秒）" value={start} placeholder="原片开头" cancel={cancel} change={value => update(value ?? 0, end)}/>
    <ClipPoint label="出点（秒）" value={end} placeholder="原片结尾" cancel={cancel} change={value => update(start, value)}/>
    <button type="button" onClick={preview}>预览片段</button>
  </div>
}

/** Non-destructive in/out points and source-clock captions. The workspace
 * retains one editable cut independently of the multi-shot storyboard. */
export function StudioClip({ workspaceId, close, open = true, onInsert, onInsertMedia, reopen }: {
  workspaceId: string; close(): void; open?: boolean; onInsert?(snapshot: string): void; reopen?(): void
  onInsertMedia?: AddMediaClip
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const history = useClipHistory<Draft>()
  const { draft } = history
  const [revision, setRevision] = useState<string | null>(null)
  const [selected, setSelected] = useState<number>()
  const [includeAudio, setIncludeAudio] = useState(false)
  const [url, setUrl] = useState<string>()
  const [clock, setClock] = useState(0)
  const [busy, setBusy] = useState(true)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const media = draft?.media
  const sourceId = useMemo(() => crypto.randomUUID(), [media])
  const track = draft?.captions
  const parsed = useMemo(() => track && readVtt(track.vtt), [track?.vtt])
  const cues = parsed?.cues
  useLayoutEffect(() => {
    const node = dialog.current!
    if (open) node.showModal()
    else { player.current?.pause(); node.close() }
    return () => node.close()
  }, [open])
  useEffect(() => {
    let live = true
    void loadCurrentClip(workspaceId).then(clip => {
      if (!live || !clip) return
      if (clip.captions) readVtt(clip.captions.vtt)
      setRevision(clip.revision ?? null)
      history.reset({ ...clip, name: clip.name || '已存片段', edits: {} })
    }).catch(reason => { if (live) setError(message(reason)) }).finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [workspaceId])
  useEffect(() => {
    if (!media) return
    const source = URL.createObjectURL(media)
    setUrl(source)
    return () => URL.revokeObjectURL(source)
  }, [media])
  const offset = draft?.captions?.offsetSeconds ?? 0
  const end = draft?.trimEnd
  const rate = draft?.rate ?? 1, volume = draft?.volume ?? 1, muted = draft?.muted ?? false
  useLayoutEffect(() => {
    const video = player.current
    if (!video) return
    video.defaultPlaybackRate = rate
    video.playbackRate = rate
    video.volume = volume
    video.muted = muted
  }, [url, rate, volume, muted])
  useEffect(() => {
    const video = player.current
    if (!video || !url || end === undefined) return
    // timeupdate alone can arrive a quarter of a second after a cue or cut.
    // Schedule the next boundary against the media clock and resync on seek,
    // buffering and playback-rate changes.
    let timer: number | undefined
    const update = () => {
      window.clearTimeout(timer)
      const now = video.currentTime
      if (!video.paused && !video.seeking && now >= end) {
        video.pause()
        video.currentTime = Math.max(0, end)
        setClock(video.currentTime)
        return
      }
      setClock(now)
      if (video.paused || video.seeking || video.playbackRate <= 0 || video.readyState < 3) return
      let next = end
      for (const cue of cues ?? []) {
        if (cue.start + offset > now) next = Math.min(next, cue.start + offset)
        if (cue.end + offset > now) next = Math.min(next, cue.end + offset)
      }
      timer = window.setTimeout(update, Math.max(5, (next - now) * 1000 / video.playbackRate))
    }
    const events = ['playing', 'pause', 'timeupdate', 'seeking', 'seeked', 'ratechange']
    for (const name of events) video.addEventListener(name, update)
    update()
    return () => {
      window.clearTimeout(timer)
      for (const name of events) video.removeEventListener(name, update)
    }
  }, [url, end, cues, offset])
  function edit(next: Draft, field?: string) { history.record(next, field); setError(''); setStatus('') }
  function undo(redo: boolean) {
    if (busy || !(redo ? history.canRedo : history.canUndo)) return
    history.undo(redo); setSelected(undefined); setError(''); setStatus('')
  }
  function removeCaption(index: number) {
    if (!draft || !track || !parsed) return
    const next = parsed.removeCue(index, draft.edits)
    edit({ ...draft, captions: next && { ...track, vtt: next.vtt }, edits: next?.edits ?? {} })
    setSelected(undefined)
  }
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setStatus('')
    try { await action() } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const time = clock - offset
  return <dialog ref={dialog} className="studio-clip" aria-label="单片段裁剪"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}
    onBlur={history.endField} onKeyDown={event => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing || (event.target as HTMLElement).closest('input,textarea')) return
      const key = event.key.toLowerCase()
      if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
        event.preventDefault(); undo(event.shiftKey || key === 'y')
      } else if ((key === 'delete' || key === 'backspace') && selected !== undefined && !busy) {
        event.preventDefault(); removeCaption(selected)
      }
    }} onDrop={event => event.stopPropagation()}>
    <div className="studio-row"><strong>单片段裁剪</strong>
      <button type="button" disabled={busy || !history.canUndo} aria-label="撤销" onClick={() => undo(false)}><Undo2 size={15} /></button>
      <button type="button" disabled={busy || !history.canRedo} aria-label="重做" onClick={() => undo(true)}><Redo2 size={15} /></button>
      <button type="button" disabled={busy} onClick={close}>关闭</button></div>
    {!draft && <p>工作区保留一段音频或视频。保存裁剪区间、播放设置和字幕，原文件保持不变。</p>}
    <DismissibleError message={error} onDismiss={() => setError('')} />
    <fieldset disabled={busy}>
      <div className="studio-row">
        <label className="clip-file">{draft ? '更换原片' : '选择音频或视频'}
          <input type="file" aria-label="选择原片" accept="audio/mpeg,audio/wav,audio/ogg,audio/mp4,video/mp4,video/webm,video/ogg"
            onChange={event => {
              const file = event.target.files?.[0]
              if (!file) return
              event.target.value = ''
              setUrl(undefined); setSelected(undefined); setIncludeAudio(false); setClock(0); setError(''); setStatus('')
              history.reset({ media: file, name: file.name, duration: 0, trimStart: 0, trimEnd: 0, edits: {} })
            }} /></label>
        {draft && <strong>{draft.name}</strong>}
      </div>
      {draft && <>
        {url && <video key={url} ref={player} src={url} controls preload="metadata" data-audio={draft.media.type.startsWith('audio/')}
          onError={() => setError('无法播放这份音视频，请检查格式。')}
          onLoadedMetadata={({ currentTarget: video }) => {
            if (!Number.isFinite(video.duration)) return setError('无法读取原片时长。')
            if (!draft.duration) history.reset({ ...draft, duration: video.duration, trimEnd: video.duration })
            video.currentTime = draft.trimStart
          }}
          onPlay={({ currentTarget: video }) => {
            if (video.currentTime < draft.trimStart || video.currentTime >= draft.trimEnd) video.currentTime = draft.trimStart
          }}
          onRateChange={({ currentTarget: video }) => {
            if (!busy && video.readyState && rate !== video.playbackRate) edit({ ...draft, rate: video.playbackRate })
          }}
          onVolumeChange={({ currentTarget: video }) => {
            if (!busy && video.readyState && (volume !== video.volume || muted !== video.muted))
              edit({ ...draft, volume: video.volume, muted: video.muted }, 'volume')
          }} />}
        <output>{clock >= draft.trimStart && clock < draft.trimEnd &&
          cues?.flatMap((cue, i) => cue.start <= time && time < cue.end
            ? [draft.edits[i] === undefined ? cue.text : cueText(draft.edits[i])] : []).join('\n')}</output>
        <div className="studio-row">
          <small>AI 修改参考{selected !== undefined ? '当前字幕时段' : '选段'}的{draft.media.type.startsWith('video/') ? '画面' : '时间'}{track && '和字幕'}</small>
          <label><input type="checkbox" checked={includeAudio} onChange={event => setIncludeAudio(event.currentTarget.checked)} />
            附原音{onInsertMedia ? '（对话可分段分析，修改预览取前 60 秒）' : '（修改预览取前 60 秒）'}</label>
          {onInsertMedia && <button type="button" disabled={!draft.duration} title="将原片和所选时段加入对话草稿，发送时按模型能力分析"
            onClick={() => {
              try {
                if (!includeAudio && draft.media.type.startsWith('audio/')) throw new Error('引用音频片段请先勾选“附原音”。')
                const { start, end } = standaloneRange(draft, parsed, offset, selected)
                onInsertMedia(new File([draft.media], draft.name, { type: draft.media.type }), { start, end, audio: includeAudio })
                close()
              } catch (reason) { setError(message(reason)) }
            }}>引用片段到对话</button>}
        </div>
        <ClipActions scope={'clip:' + workspaceId + ':' + sourceId} name={draft.name} duration={draft.duration}
          evidence={() => standaloneEvidence(draft, parsed, offset, selected, includeAudio)}
          clip={{ start: draft.trimStart, end: draft.trimEnd, offset: track?.offsetSeconds, rate, volume, muted }}
          track={parsed} edits={draft.edits} selected={selected} disabled={busy || !draft.duration}
          onInsert={onInsert && (snapshot => { onInsert(snapshot); close() })} reopen={reopen} onError={reason => setError(message(reason))}
          deselect={() => setSelected(undefined)} removeCaption={removeCaption}
          setCaption={(i, text) => edit({ ...draft, edits: { ...draft.edits, [i]: text } })}
          apply={patch => edit({ ...draft, trimStart: patch.start ?? draft.trimStart, trimEnd: patch.end ?? draft.trimEnd,
            rate: patch.rate ?? rate, volume: patch.volume ?? volume, muted: patch.muted ?? muted,
            captions: track && { ...track, offsetSeconds: patch.offset ?? offset } })}/>
        <ClipRange start={draft.trimStart} end={draft.trimEnd} cancel={() => history.cancelField('range')}
          update={(trimStart, end) => {
            const trimEnd = end ?? draft.duration
            if (trimStart === draft.trimStart && trimEnd === draft.trimEnd) return
            setSelected(undefined)
            edit({ ...draft, trimStart, trimEnd }, 'range')
          }}
          preview={() => void run(async () => {
            trimClip(draft)
            const video = player.current!
            video.currentTime = draft.trimStart
            await video.play()
          })} />
        <div className="studio-row">
          <label>播放倍速<select value={rate} onChange={event => edit({ ...draft, rate: Number(event.target.value) })}>
            {[...new Set([.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4, rate])].sort((a, b) => a - b)
              .map(value => <option key={value} value={value}>{value}×</option>)}
          </select></label>
          <label>音量 {Math.round(volume * 100)}%<input type="range" min={0} max={1} step=".01"
            value={volume} onChange={event => edit({ ...draft, volume: event.target.valueAsNumber }, 'volume')} /></label>
          <label><input type="checkbox" checked={muted} onChange={event => edit({ ...draft, muted: event.target.checked })} />静音</label>
          <small>片长 {Math.max(0, (draft.trimEnd - draft.trimStart) / rate).toFixed(3)} 秒</small>
        </div>
        <div className="studio-row">
          <label className="clip-file">{track ? '更换字幕' : '导入 WebVTT 字幕'}
            <input key={url} type="file" aria-label="WebVTT 字幕" accept=".vtt,text/vtt" onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void run(async () => {
                const vtt = await file.text()
                const { skipped } = readVtt(vtt)
                setSelected(undefined)
                edit({ ...draft, captions: { vtt, offsetSeconds: 0 }, edits: {} })
                if (skipped.length) setStatus('已保留原字幕，预览和导出会跳过 ' + skipped.length + ' 条异常字幕。')
              })
            }}/></label>
          {cues && <span>已载入 {cues.length} 条字幕</span>}
        </div>
        {track && parsed && <><div className="studio-row">
          <label>字幕偏移（秒）<input type="number" step="0.1" value={track.offsetSeconds}
            onChange={event => edit({ ...draft, captions: { ...track, offsetSeconds: Number(event.target.value) } }, 'offset')}/></label>
          <button type="button" onClick={() => void run(async () => {
            const vtt = alignVtt(parsed.edit(draft.edits), draft, track.offsetSeconds)
            await window.desktopAPI!.exportBinary({ extension: 'vtt', bytes: new TextEncoder().encode(vtt),
              suggestedName: draft.name.replace(/\.[^.]+$/, '') + '.vtt' })
          })}>导出对轴字幕</button>
          <button type="button" onClick={() => { setSelected(undefined); edit({ ...draft, captions: undefined, edits: {} }) }}>移除字幕</button>
        </div>
        <div className="clip-subtitles">
          {parsed.cues.map((cue, i) => <div key={i}>
            <button type="button" aria-pressed={selected === i} onClick={() => {
              setSelected(i)
              if (player.current) { player.current.pause(); player.current.currentTime = Math.max(0, cue.start + offset) }
            }}>{(cue.start + offset).toFixed(3)} – {(cue.end + offset).toFixed(3)} 秒</button>
            <textarea aria-label={'第 ' + (i + 1) + ' 条字幕'} rows={1} value={draft.edits[i] ?? parsed.parts[i].raw}
              onFocus={() => setSelected(i)}
              onChange={e => edit({ ...draft, edits: { ...draft.edits, [i]: e.target.value } }, 'cue:' + i)} />
          </div>)}
        </div></>}
        <button type="button" className="studio-run" disabled={!draft.duration} onClick={() => void run(async () => {
          const saved = await saveCurrentClip(workspaceId, { ...draft, revision,
            captions: track && parsed && { ...track, vtt: parsed.edit(draft.edits) } })
          setRevision(saved); setStatus('片段已保存到本工作区。')
        })}>{revision ? '更新已存片段' : '保存片段'}</button>
      </>}
    </fieldset>
    {status && <p role="status">{status}</p>}
  </dialog>
}
