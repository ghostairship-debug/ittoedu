import { useLayoutEffect, useRef, useState } from 'react'
import { AudioLines, ChevronDown, FileAudio2, Trash2 } from 'lucide-react'
import type { VideoAudio } from '../../../shared/html/videoAudio'
import { bytesToDataUrl } from '../../export/base64'
import { DismissibleError } from '../../ui/DismissibleError'
import './videoAudioTools.css'

type Props = {
  value?: VideoAudio
  disabled?: boolean
  time?: number
  duration?: number
  revision?: string | number
  onChange(audio: VideoAudio): void
}

function AudioNumber({ name, value, max, step = 1, change }: {
  name: string; value: number; max?: number; step?: number; change(n: number): void
}) {
  const [draft, setDraft] = useState<string>()
  return <label>{name}<input type="number" min={0} max={max} step={step}
    value={draft ?? +value.toFixed(3)} onChange={e => setDraft(e.target.value)}
    onKeyDown={e => {
      if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
      if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined) }
    }}
    onBlur={() => {
      setDraft(undefined)
      if (!draft || !Number.isFinite(+draft)) return
      const next = Math.min(max ?? Infinity, Math.max(0, +draft))
      if (next !== value) change(next)
    }}/></label>
}

async function readNarration() {
  const file = await window.desktopAPI.selectAudio()
  if (!file) return
  const src = bytesToDataUrl(file.bytes, file.mimeType)
  const probe = document.createElement('audio')
  probe.preload = 'metadata'
  probe.muted = true
  try {
    await new Promise<void>((resolve, reject) => {
      probe.onloadedmetadata = () => resolve()
      probe.onerror = () => reject(new Error('无法播放这份配音，请尝试 MP3 或 WAV 文件。'))
      probe.src = src
    })
    return { src, name: file.name }
  } finally {
    probe.onloadedmetadata = probe.onerror = null
    probe.removeAttribute('src')
    probe.load()
  }
}

export function VideoAudioTools({ value, disabled, time, duration, revision, onChange }: Props) {
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string>()
  const version = useRef(0)
  useLayoutEffect(() => () => { version.current++ }, [value, disabled, revision])
  const dub = value?.dub
  const update = (change: Partial<VideoAudio>) => onChange({ ...value, ...change })
  const importDub = async () => {
    const started = version.current
    setError(undefined)
    setReading(true)
    try {
      const file = await readNarration()
      if (file && started === version.current) {
        update({ dub: { ...file, start: dub?.start ?? 0, volume: dub?.volume ?? 1 } })
      }
    } catch (reason) {
      if (started === version.current) setError(reason instanceof Error ? reason.message : '未能导入配音。')
    } finally { setReading(false) }
  }
  return <details className="video-audio-tools">
    <summary onKeyDown={e => e.stopPropagation()}><AudioLines size={15}/>声音与配音<ChevronDown size={13}/></summary>
    <fieldset disabled={disabled || reading}>
      <div>
        <label title="减弱低频轰鸣、高频嘶声和停顿处的底噪"><input type="checkbox"
          checked={!!value?.denoise} onChange={e => update({ denoise: e.target.checked })}/>人声降噪</label>
        <label title="缩小原声中强音与弱音的音量差"><input type="checkbox"
          checked={!!value?.normalize} onChange={e => update({ normalize: e.target.checked })}/>音量均衡</label>
      </div>
      <div>
        <AudioNumber name="原声 %" value={(value?.original ?? 1) * 100} max={100}
          change={original => update({ original: original / 100 })}/>
        <button type="button" onClick={() => void importDub()}>
          <FileAudio2 size={14}/>{reading ? '正在读取…' : dub ? '更换配音' : '导入配音'}
        </button>
      </div>
      {dub && <>
        <div className="video-audio-file">
          <span title={dub.name}>{dub.name}</span>
          <button type="button" aria-label="移除配音" title="移除配音" onClick={() => update({ dub: undefined })}>
            <Trash2 size={14}/>
          </button>
        </div>
        <div>
          <AudioNumber name="配音 %" value={dub.volume * 100} max={100}
            change={volume => update({ dub: { ...dub, volume: volume / 100 } })}/>
          <AudioNumber name="起点（秒）" value={dub.start} max={duration} step={.001}
            change={start => update({ dub: { ...dub, start } })}/>
        </div>
        <div>
          <button type="button" onClick={() => update({ original: value?.original === 0 ? 1 : 0 })}>
            {value?.original === 0 ? '恢复原声' : '仅保留配音'}
          </button>
          {time !== undefined && <button type="button" disabled={time === dub.start || time >= (duration ?? Infinity)}
            onClick={() => update({ dub: { ...dub, start: Math.max(0, +time.toFixed(3)) } })}>起点对齐播放头</button>}
        </div>
        {duration !== undefined && dub.start >= duration && <small>配音起点在片尾或之后，请调早起点。</small>}
      </>}
      <small>处理作用于全片原声，片段静音和音量同时影响配音。</small>
    </fieldset>
    <DismissibleError message={error} onDismiss={() => setError(undefined)}/>
  </details>
}
