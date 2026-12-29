import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useRef, useState } from 'react'
import { Headphones, Pause, Play, Volume2 } from 'lucide-react'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import { glxVideoTimeline, isGlxMedia } from './GlxMediaShelf'

export { isGlxMedia }

type Block = ProjectData['canvas']['blocks'][number]
type Settings = NonNullable<Block['media']>
type Props = {
  project: ProjectData; block: Block; scope?: GlxDocumentScope; pageId: string; readOnly?: boolean
  onPick?(blockId: string, kind: 'replace' | 'captions'): Promise<void>
  onEdit(operations: ProjectEditInput['operations']): Promise<void>
  onSelect(ids: string[]): void
  onError(message: string): void
}
const label = (block: Block) => block.name ?? block.path.split('/').at(-1)
const audio = (path: string) => fileResourceMime(path).startsWith('audio/')

// Change volume continuously while dragging, but commit just once on release.
export function Volume({ value, disabled, onPreview, onCommit, name = '音量' }: {
  value: number; disabled?: boolean; onPreview(v: number): void; onCommit(v: number): void; name?: string
}) {
  const [level, setLevel] = useState<number>()
  const draft = useRef<number>(undefined)
  function commit() {
    const change = draft.current
    draft.current = undefined
    setLevel(undefined)
    if (change !== undefined && change !== value) onCommit(change)
  }
  return <label className="glx-inspector__row" style={{ gap: 6 }}>
    <Volume2 size={14} />
    <input type="range" min={0} max={100} disabled={disabled} aria-label={name} style={{ accentColor: 'var(--accent)' }}
      value={Math.round((level ?? value) * 100)} onChange={e => {
        const next = e.currentTarget.valueAsNumber / 100
        draft.current = next
        setLevel(next)
        onPreview(next)
      }} onPointerUp={commit} onKeyUp={commit} onBlur={commit} onPointerCancel={commit} />
    <output style={{ minWidth: 34 }}>{Math.round((level ?? value) * 100)}%</output>
  </label>
}

type Meter = { duration: number; playing: boolean; failed?: boolean }
type Preview = { key: string; url: string }

/** Audition exactly one placement, in its own sandbox. The canvas player
 * and the original file stay untouched, including their playback clocks. */
export function GlxMediaEditor({ block, pageId, project, scope, onEdit, onPick, onSelect, onError, readOnly }: Props) {
  const tracks = blocksForPage(project, pageId).filter(b => isGlxMedia(project, b.path))
  const [solo, setSolo] = useState<string>()
  const current = tracks.find(b => b.id === solo) ?? block
  const mix = project.deck.mix ?? {}
  const master = (change: typeof mix) => void onEdit([{ op:'page.update', pageId, patch:{}, mix:{ ...mix, ...change } }])
  const timeline = glxVideoTimeline(current)
  const auditionSettings = timeline ? undefined : { loop: current.media?.loop, fit: current.media?.fit,
    playbackRate: current.media?.playbackRate, volume:(current.media?.volume ?? 1) * (mix.volume ?? 1),
    muted:!!current.media?.muted || !!mix.muted }
  const [preview, setPreview] = useState<Preview>()
  const [meter, setMeter] = useState<Meter>()
  const player = useRef<HTMLIFrameElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const start = useRef<string>(undefined)
  const key = JSON.stringify([scope?.documentId, scope?.epoch, current.id, current.path, current.clip, current.captions,
    current.captions && project.files[current.captions], timeline ? current.media : current.media?.poster])
  const send = (message: { playing?: boolean; volume?: number; settings?: Settings }) =>
    player.current?.contentWindow?.postMessage({ type: 'glx.media.audition', ...message }, '*')
  const sendMix = (gain = mix.volume ?? 1) =>
    player.current?.contentWindow?.postMessage({ type: 'glx.media.mix', gain, muted: mix.muted }, '*')
  useEffect(() => {
    if (!scope) {
      start.current = undefined
      setSolo(undefined)
      setPreview(undefined)
      setMeter(undefined)
      return
    }
    if (!window.desktopAPI?.glx || preview?.key === key) return
    let active = true
    setMeter(undefined)
    void window.desktopAPI.glx({ type: 'preview', ...scope, pageId, blockId: current.id, path: current.path })
      .then(url => { if (active) setPreview({ key, url }) },
        error => { if (active) onError(error instanceof Error ? error.message : String(error)) })
    return () => { active = false }
  }, [key, scope?.baseRevision, pageId])
  useEffect(() => {
    const panel = root.current?.closest('details')
    function pauseHidden() {
      if (document.hidden || panel && !panel.open) {
        start.current = undefined
        send({ playing: false })
      }
    }
    document.addEventListener('visibilitychange', pauseHidden)
    panel?.addEventListener('toggle', pauseHidden)
    return () => {
      document.removeEventListener('visibilitychange', pauseHidden)
      panel?.removeEventListener('toggle', pauseHidden)
    }
  }, [])
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (!player.current || event.source !== player.current.contentWindow) return
      if (event.data?.type === 'glx.media.metadata') {
        const { duration, playing, failed } = event.data
        setMeter({ duration, playing, failed })
      }
      if (event.data?.type === 'glx.edit.mediaBlocked') onError('请在试听区点播放。')
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [onError])
  useEffect(() => {
    if (timeline) sendMix()
    else send({ settings: auditionSettings })
  }, [JSON.stringify(auditionSettings), mix.volume, mix.muted])

  const update = (patch: { media?: Settings; path?: string; captions?: string | null }) => {
    setSolo(undefined)
    void onEdit([{ op: 'block.update', blockId: block.id, patch }])
  }
  const setting = (changes: Settings) => update({ media: { ...block.media, ...changes } })
  const pick = (kind: 'replace' | 'captions') => {
    setSolo(undefined)
    void onPick?.(block.id, kind).catch(error => onError(error instanceof Error ? error.message : String(error)))
  }
  const sources = [...project.manifest.media ?? [], ...Object.keys(project.files).filter(path => isGlxMedia(project, path))]
    .filter(path => path === block.path || block.shared && !project.canvas.blocks.some(b => b.path === path && !b.shared)
      || !project.canvas.blocks.some(b => b.path === path))
  const captions = Object.keys(project.files).filter(path => /\.vtt$/i.test(path))
  const duration = meter?.duration
  const measured = duration !== undefined && Number.isFinite(duration)
  const clip = timeline?.segments.find(part => part.start >= (duration ?? Infinity) || part.end > (duration ?? Infinity)) ?? current.clip
  const settings = block.media ?? {}
  const sequence = glxVideoTimeline(block)
  const toggle = (field: 'autoplay' | 'controls' | 'loop' | 'muted' | 'togglePlayback', text: string) =>
    <label><input type="checkbox" checked={settings[field] ?? (field === 'controls')}
      onChange={e => setting({ [field]: e.target.checked })} />{text}</label>
  function audition(target: Block) {
    if (current.id === target.id && preview?.key === key) send({ playing: !meter?.playing })
    else {
      start.current = target.id
      setSolo(target.id)
    }
  }

  return <div ref={root} role="group" aria-label="音视频与音轨" style={{ display: 'grid', gap: 8, minWidth: 0 }}>
    <fieldset disabled={readOnly} style={{ display: 'grid', gap: 7, minWidth: 0, border: 0, padding: 0, margin: 0 }}>
      <div className="glx-inspector__row">
        <select aria-label="媒体来源" title={block.path} value={block.path} onChange={e => update({ path: e.target.value })}>
          {sources.map(path => <option key={path} value={path}>{path}</option>)}
        </select>
        {onPick && <button style={{ flexShrink: 0 }} type="button" onClick={() => pick('replace')}>换源</button>}
      </div>
      <div className="glx-inspector__row">
        <select aria-label="字幕文件" value={block.captions ?? ''} onChange={e => update({ captions: e.target.value || null })}>
          <option value="">无字幕</option>
          {captions.map(path => <option key={path} value={path}>{path}</option>)}
        </select>
        {onPick && <button style={{ flexShrink: 0 }} type="button" onClick={() => pick('captions')}>导入字幕</button>}
      </div>
      <div className="glx-inspector__actions">
        {toggle('autoplay', '自动播放')}{toggle('loop', '循环')}
        {!sequence && toggle('muted', '静音')}{toggle('controls', '播放控件')}
        {toggle('togglePlayback', '点击播放或暂停')}
      </div>
      {settings.controls === false && !settings.autoplay && !settings.togglePlayback && <small>已关闭自动播放和控件，读者无法直接播放。</small>}
      <div className="glx-inspector__actions">
        {!sequence && <select aria-label="播放倍速" value={settings.playbackRate ?? 1}
          onChange={e => setting({ playbackRate: Number(e.target.value) })}>
          {[...new Set([.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4, settings.playbackRate ?? 1])].sort((a,b) => a-b)
            .map(rate => <option key={rate} value={rate}>{rate} 倍速</option>)}
        </select>}
        {!audio(block.path) && <select aria-label="视频填充" value={settings.fit ?? 'contain'}
          onChange={e => setting({ fit: e.target.value as Settings['fit'] })}>
          <option value="contain">完整显示</option><option value="cover">铺满裁切</option><option value="fill">拉伸填充</option>
        </select>}
      </div>
      {!sequence && <Volume value={settings.volume ?? 1} onCommit={volume => setting({ volume })}
        onPreview={volume => { if (current.id === block.id) send({ volume:volume * (mix.volume ?? 1) }) }} />}
      <label>音轨用途 <select value={settings.track ?? 'normal'}
        onChange={e => setting({track:e.target.value as Settings['track']})}>
        <option value="normal">普通</option><option value="voice">旁白</option><option value="background">背景</option>
      </select></label>
      <h3>全作音量</h3>
      <Volume name="主音量" value={mix.volume ?? 1} onCommit={volume => master({volume})}
        onPreview={volume => timeline ? sendMix(volume) : send({volume:volume * (current.media?.volume ?? 1)})} />
      <label><input type="checkbox" checked={!!mix.muted} onChange={e => master({muted:e.target.checked})} />默认全部静音</label>
      <label>旁白播放时，背景音量保留
        <select value={mix.duck ?? .25} onChange={e => master({duck:Number(e.target.value)})}>
          {[...new Set([0,.15,.25,.5,.75,1,mix.duck ?? .25])].sort((a,b) => a-b)
            .map(level => <option key={level} value={level}>{level === 1 ? '不压低' : Math.round(level * 100) + '%'}</option>)}
        </select>
      </label>
      <small>适用于全作独立音视频。单轨试听时不压低背景。</small>
    </fieldset>
    {scope && <>
      <h3><Headphones size={14} />单轨试听
        {measured && <small>原片 {duration.toFixed(2)} 秒</small>}
      </h3>
      {current.id !== block.id && <div className="glx-inspector__row">
        <small style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>试听中 · {label(current)}</small>
        <button type="button" onClick={() => setSolo(undefined)}>回到所选轨</button>
      </div>}
      {meter?.failed && <DismissibleError key={current.id} message="无法播放此媒体，请检查文件格式或更换来源。" />}
      {measured && clip && (clip.start >= duration || (clip.end ?? 0) > duration) && <DismissibleError key={'clip:' + current.id}
        message={clip.start >= duration ? '入点超出原片时长，请调整入点。' : '出点超出原片时长，将播放到原片末尾。'} />}
      {preview?.key === key && <iframe ref={player} src={preview.url} title={'试听 ' + label(current)}
        sandbox="allow-scripts" allow="autoplay" style={{ width: '100%', height: audio(current.path) ? 48 : 108, border: 0 }}
        onLoad={() => {
          if (timeline) sendMix()
          send({ playing: start.current === current.id, settings: auditionSettings })
          start.current = undefined
        }} />}
      <div className="glx-inspector__list">
        {tracks.map(track => {
          const playing = current.id === track.id && meter?.playing
          return <div key={track.id} className="glx-inspector__row">
            <button type="button" title={track.path} aria-pressed={track.id === block.id}
              onClick={() => { setSolo(undefined); onSelect([track.id]) }}>
              <span>{label(track)}</span>{track.global && <small>跨页</small>}
            </button>
            <button type="button" style={{ flex: 'none' }} aria-label={(playing ? '暂停 ' : '试听 ') + label(track)}
              onClick={() => audition(track)}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
            <small>{track.media?.muted ? '静音' : Math.round((track.media?.volume ?? 1) * 100) + '%'}</small>
          </div>
        })}
      </div>
    </>}
  </div>
}
