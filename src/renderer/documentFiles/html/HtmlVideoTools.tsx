import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlVideoChange } from '../../../shared/workbench/htmlPreview'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import { HtmlImageImport } from './HtmlImageImport'
import './htmlVideoTools.css'

const switches = [
  ['controls', '显示控制条'], ['loop', '循环播放'], ['autoplay', '自动播放'],
  ['muted', '默认静音'], ['playsinline', '手机内嵌播放'],
] as const

function durationLabel(seconds: number) {
  const t = Math.round(seconds)
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0')
}

function mediaBytes({ name, mimeType, bytes }: { name: string; mimeType: string; bytes: Uint8Array }) {
  return { name, mimeType, bytes: Uint8Array.from(bytes) }
}

export function HtmlVideoTools({ panel, target, committed, busy, onChange, onIssue }: {
  panel: RefObject<HTMLDivElement | null>
  target: HtmlSelectedTarget
  committed: DocumentSnapshot
  busy: boolean
  onChange(change: HtmlVideoChange): void
  onIssue(issue: string | null): void
}) {
  const { video, handle, rawText } = target.report
  const locator = target.resolved.status === 'editable' ? target.resolved.locator : undefined
  const [picking, setPicking] = useState(false)
  const generation = useRef(0)
  useLayoutEffect(() => {
    setPicking(false)
    return () => { generation.current++ }
  }, [committed.documentId, committed.epoch, committed.revision, handle, rawText, locator?.videoEditable])

  if (!video) return null
  if (!locator?.videoEditable) return <p>未找到可单独修改的视频来源，可继续调整画面。</p>
  const disabled = busy || picking
  const details = [
    video.width && video.height ? video.width + ' × ' + video.height : '',
    video.duration === undefined ? '' : durationLabel(video.duration),
  ].filter(Boolean).join(' · ')

  async function choose(poster: boolean) {
    const version = ++generation.current
    setPicking(true)
    onIssue(null)
    try {
      const result = await (poster ? window.desktopAPI.selectImage() : window.desktopAPI.selectVideo())
      if (!result || version !== generation.current || !panel.current || panel.current.closest('[hidden]')) return
      const file = mediaBytes(result)
      onChange(poster ? { kind: 'video', poster: file } : { kind: 'video', ...file })
    } catch (error) {
      if (version === generation.current) onIssue(error instanceof Error ? error.message : String(error))
    } finally { if (version === generation.current) setPicking(false) }
  }

  return <>
    {details && <p className="html-video-details">{details}</p>}
    <div className="image-edit-panel__buttons">
      <button type="button" disabled={disabled} onClick={() => void choose(false)}>替换视频</button>
      <button type="button" disabled={disabled} onClick={() => void choose(true)}>{video.poster ? '替换封面' : '设置封面'}</button>
      {locator.originalVideo && <button type="button" disabled={disabled}
        onClick={() => onChange({ kind: 'video', restore: true })}>恢复原视频</button>}
      {video.poster && <button type="button" disabled={disabled}
        onClick={() => onChange({ kind: 'video', poster: null })}>移除封面</button>}
    </div>
    <HtmlImageImport key={handle} panel={panel} committed={committed} busy={disabled} mediaKind="video"
      onChoose={file => onChange({ kind: 'video', ...mediaBytes(file) })} onIssue={onIssue} />
    {video.timeline && <p>{locator.originalVideo
      ? '替换或恢复视频会同时切换剪辑，可用撤销找回当前剪辑。'
      : '替换后从新片开始剪辑，恢复原视频可找回原剪辑。'}</p>}
    <details className="html-video-playback" open>
      <summary>播放设置</summary>
      <div>
        {switches.map(([key, label]) => <label key={key}>
          <input type="checkbox" checked={video[key]} disabled={disabled}
            onChange={event => onChange({ kind: 'video', [key]: event.target.checked })} />{label}
        </label>)}
      </div>
      <label>预加载<select value={video.preload} disabled={disabled}
        onChange={event => onChange({ kind: 'video', preload: event.target.value as typeof video.preload })}>
        <option value="auto">自动</option><option value="metadata">仅视频信息</option><option value="none">不预加载</option>
      </select></label>
      {video.autoplay && !video.muted && <small>部分浏览器需要开启静音才能自动播放。</small>}
    </details>
    {target.report.interactionFrame && <p data-hotspots>已关联点击热区。换视频或裁剪后，请核对热区位置。</p>}
  </>
}
