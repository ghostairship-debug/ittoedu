import { useEffect, useMemo, useRef, useState } from 'react'
import { readVtt } from './storyboardCaptions'
import { alignVtt, loadCurrentClip, saveCurrentClip, trimClip } from './storyboardStorage'

type Draft = Parameters<typeof saveCurrentClip>[1]
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export function ClipRange({ start, end, update, preview }: {
  start: number; end?: number; update(start: number, end?: number): void; preview(): void
}) {
  return <div className="studio-row">
    <label>入点（秒）<input type="number" min={0} step="0.001" value={start}
      onChange={event => update(Number(event.target.value), end)}/></label>
    <label>出点（秒）<input type="number" min={0} step="0.001" value={end ?? ''} placeholder="原片结尾"
      onChange={event => update(start, event.target.value === '' ? undefined : Number(event.target.value))}/></label>
    <button type="button" onClick={preview}>预览片段</button>
  </div>
}

/** Non-destructive in/out points and source-clock captions. The workspace
 * retains one editable cut independently of the multi-shot storyboard. */
export function StudioClip({ workspaceId, close }: { workspaceId: string; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const [draft, setDraft] = useState<Draft>()
  const [url, setUrl] = useState<string>()
  const [clock, setClock] = useState(0)
  const [busy, setBusy] = useState(true)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const media = draft?.media
  const cues = useMemo(() => draft?.captions ? readVtt(draft.captions.vtt).cues : [], [draft?.captions?.vtt])
  useEffect(() => {
    let live = true
    const node = dialog.current!
    node.showModal()
    void loadCurrentClip(workspaceId).then(clip => {
      if (!live || !clip) return
      if (clip.captions) readVtt(clip.captions.vtt)
      setDraft({ ...clip, name: clip.name || '已存片段', revision: clip.revision ?? null })
    }).catch(reason => { if (live) setError(message(reason)) }).finally(() => { if (live) setBusy(false) })
    return () => { live = false; node.close() }
  }, [workspaceId])
  useEffect(() => {
    if (!media) return
    const source = URL.createObjectURL(media)
    setUrl(source)
    return () => URL.revokeObjectURL(source)
  }, [media])
  const offset = draft?.captions?.offsetSeconds ?? 0
  const end = draft?.trimEnd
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
      for (const cue of cues) {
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
  function edit(next: Draft) { setDraft(next); setError(''); setStatus('') }
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setStatus('')
    try { await action() } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const track = draft?.captions
  const time = clock - offset
  return <dialog ref={dialog} className="studio-clip" aria-label="单片段裁剪"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}
    onKeyDown={event => event.stopPropagation()} onDrop={event => event.stopPropagation()}>
    <div className="studio-row"><strong>单片段裁剪</strong><button type="button" disabled={busy} onClick={close}>关闭</button></div>
    <p>工作区保留一段音频或视频。保存只更新裁剪区间和字幕，原文件保持不变。</p>
    <fieldset disabled={busy}>
      <label>选择原片<input type="file" accept="audio/mpeg,audio/wav,audio/ogg,audio/mp4,video/mp4,video/webm,video/ogg"
        onChange={event => {
          const file = event.target.files?.[0]
          if (!file) return
          setUrl(undefined)
          edit({ media: file, name: file.name, revision: draft?.revision ?? null, duration: 0, trimStart: 0, trimEnd: 0 })
        }} /></label>
      {draft && <>
        <strong>{draft.name}</strong>
        {url && <video key={url} ref={player} src={url} controls preload="metadata"
          onError={() => setError('无法播放这份音视频，请检查格式。')}
          onLoadedMetadata={({ currentTarget: video }) => {
            if (!Number.isFinite(video.duration)) return setError('无法读取原片时长。')
            if (!draft.duration) edit({ ...draft, duration: video.duration, trimEnd: video.duration })
            video.currentTime = draft.trimStart
          }}
          onPlay={({ currentTarget: video }) => {
            if (video.currentTime < draft.trimStart || video.currentTime >= draft.trimEnd) video.currentTime = draft.trimStart
          }} />}
        <output>{clock >= draft.trimStart && clock < draft.trimEnd &&
          cues.filter(cue => cue.start <= time && time < cue.end).map(cue => cue.text).join('\n')}</output>
        <ClipRange start={draft.trimStart} end={draft.trimEnd}
          update={(trimStart, end) => edit({ ...draft, trimStart, trimEnd: end ?? draft.duration })}
          preview={() => void run(async () => {
            trimClip(draft)
            const video = player.current!
            video.currentTime = draft.trimStart
            await video.play()
          })} />
        <label>WebVTT 字幕<input key={url} type="file" accept=".vtt,text/vtt" onChange={event => {
          const file = event.target.files?.[0]
          if (file) void run(async () => {
            const vtt = await file.text()
            const { skipped } = readVtt(vtt)
            edit({ ...draft, captions: { vtt, offsetSeconds: 0 } })
            if (skipped.length) setStatus('已保留原字幕，预览和导出会跳过 ' + skipped.length + ' 条异常字幕。')
          })
        }}/></label>
        {track && <div className="studio-row">
          <label>字幕偏移（秒）<input type="number" step="0.1" value={track.offsetSeconds}
            onChange={event => edit({ ...draft, captions: { ...track, offsetSeconds: Number(event.target.value) } })}/></label>
          <button type="button" onClick={() => void run(async () => {
            const vtt = alignVtt(track.vtt, draft, track.offsetSeconds)
            await window.desktopAPI!.exportBinary({ extension: 'vtt', bytes: new TextEncoder().encode(vtt),
              suggestedName: draft.name.replace(/\.[^.]+$/, '') + '.vtt' })
          })}>导出对轴字幕</button>
        </div>}
        <button type="button" className="studio-run" disabled={!draft.duration} onClick={() => void run(async () => {
          const revision = await saveCurrentClip(workspaceId, draft)
          setDraft({ ...draft, revision }); setStatus('片段已保存到本工作区。')
        })}>{draft.revision ? '更新已存片段' : '保存片段'}</button>
      </>}
    </fieldset>
    {error && <p role="alert">{error}</p>}{status && <p role="status">{status}</p>}
  </dialog>
}
