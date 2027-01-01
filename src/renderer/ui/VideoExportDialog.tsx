import { CircleCheck, Clapperboard, Download, Layers, MousePointer2, Volume2, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../shared/workbench/document'
import { isHtmlDocument } from '../../shared/workbench/htmlDocumentExport'
import { gifDefaults, type VideoExportProgress, type VideoExportRequest, type VideoExportResult } from '../../shared/workbench/videoExport'
import { workbenchSelection } from '../workbench/SelectionContextController'
import { DismissibleError } from './DismissibleError'
import './videoExportDialog.css'

type Page = { id: string; title: string; width: number; height: number }
interface Props {
  snapshot: DocumentSnapshot
  page?: Page
  firstPage?: Page
  onClose(): void
}

const ratios = [
  { value: '16:9', name: '横屏 16:9', width: 24, height: 14 },
  { value: '9:16', name: '竖屏 9:16', width: 12, height: 21 },
  { value: '1:1', name: '方形 1:1', width: 17, height: 17 },
]

export function timelineSeconds(source: string) {
  // A range alone could represent volume, percentages or a parameter. Require a
  // matching total in seconds in the control's own readout, without running it.
  if (!/<input\b|data-video-stage/i.test(source)) return
  const template = document.createElement('template')
  template.innerHTML = source
  const stages = template.content.querySelectorAll('[data-video-stage]')
  if (stages.length === 1) {
    const declared = Number(stages[0].getAttribute('data-duration'))
    if (declared >= 0.1 && declared <= 3600) return String(declared)
  }
  const ranges = template.content.querySelectorAll<HTMLInputElement>('input[type="range"]')
  if (ranges.length !== 1) return
  const slider = ranges[0], seconds = Number(slider.max)
  if (Number(slider.min) !== 0 || !(seconds >= 0.1 && seconds <= 3600)) return
  const total = /(?:\/|共|\bof)\s*(\d+(?:\.\d+)?)\s*(?:秒|s(?:econds?)?\b)/i
  const readouts = [slider.getAttribute('aria-valuetext'), slider.parentElement?.querySelector(':scope > output')?.textContent]
  if (readouts.some(text => Number(text?.match(total)?.[1]) === seconds)) return String(seconds)
  // A player can display the two endpoints on either side of the scrubber.
  const clock = (element: Element | null) => {
    const time = element?.textContent?.trim().match(/^(\d+):([0-5]\d(?:\.\d+)?)$/)
    if (time) return Number(time[1]) * 60 + Number(time[2])
  }
  if (clock(slider.previousElementSibling) === 0 && clock(slider.nextElementSibling) === seconds) return String(seconds)
}

export function VideoExportButton({ html, onClick }: { html?: boolean; onClick(): void }) {
  return <button type="button" aria-label="导出视频" title={html ? '导出 MP4 或 HTML（独立播放）' : '导出视频或 GIF 动图'}
    className="video-export-button" onClick={onClick}>
    <Clapperboard size={16} /><span>导出视频</span>
  </button>
}

export function VideoExportDialog({ snapshot, page, firstPage, onClose }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const activeRequest = useRef<string | undefined>(undefined)
  const html = isHtmlDocument(snapshot)
  const [format, setFormat] = useState<VideoExportRequest['format']>('mp4')
  const [method, setMethod] = useState<VideoExportRequest['mode'] | 'remix'>('frames')
  const remix = method === 'remix'
  const [videoFraming, setFraming] = useState<NonNullable<VideoExportRequest['framing']>>('page')
  const [stageSelector, setStageSelector] = useState('')
  const [hideSelector, setHideSelector] = useState('')
  const [videoFps, setFps] = useState(30)
  const timeline = useMemo(() => html ? timelineSeconds(snapshot.model.source) : undefined, [html, snapshot.model.source])
  const [enteredDuration, setDuration] = useState<string>()
  const [submittedDuration, setSubmittedDuration] = useState<string>()
  const [audio, setAudio] = useState<'auto' | 'required' | 'off'>(html ? 'auto' : 'required')
  const [alsoPlayback, setAlsoPlayback] = useState(false)
  const [ratio, setRatio] = useState(page && page.width <= page.height ? (page.width === page.height ? '1:1' : '9:16') : '16:9')
  const [gifWidth, setGifWidth] = useState(String(ratio === '16:9' ? gifDefaults.width : gifDefaults.height))
  const [gifHeight, setGifHeight] = useState(String(ratio === '9:16' ? gifDefaults.width : gifDefaults.height))
  const [gifFps, setGifFps] = useState(String(gifDefaults.fps))
  const [startTime, setStartTime] = useState(String(gifDefaults.startTime))
  const [gifDuration, setGifDuration] = useState<string>()
  const [loop, setLoop] = useState(gifDefaults.loop)
  const [size, setSize] = useState(1080)
  const [start, setStart] = useState('current')
  const [progress, setProgress] = useState<VideoExportProgress>()
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState<VideoExportResult & { version: string }>()
  const title = snapshot.binding.kind === 'file' ? snapshot.binding.path.split(/[\\/]/).pop() : snapshot.binding.suggestedName
  const choosePage = page && firstPage && page.id !== firstPage.id
  const longSide = size === 1080 ? 1920 : 1280
  const gif = format === 'gif'
  const width = gif ? Number(gifWidth) : ratio === '16:9' ? longSide : size
  const height = gif ? Number(gifHeight) : ratio === '9:16' ? longSide : size
  const fps = gif ? Number(gifFps) : videoFps
  const playback = format === 'playback-html'
  const formatName = playback ? 'HTML（独立播放）' : gif ? 'GIF 动图' : format === 'mp4' ? 'MP4' : 'WebM'
  const mode = !playback && !gif && method === 'realtime' ? 'realtime' : 'frames'
  const framing = html && !remix && mode === 'frames' ? videoFraming : undefined
  const canPair = !remix && html && format === 'mp4' && mode === 'frames'
  const paired = canPair && alsoPlayback
  const manualDuration = remix ? '10' : gif ? gifDuration : enteredDuration
  const defaultDuration = (seconds?: string) => gif ? String(Math.min(3, Number(seconds ?? 3))) : mode === 'frames' ? seconds ?? '10' : '10'
  const duration = manualDuration ?? defaultDuration(timeline)
  function chooseFormat(next: VideoExportRequest['format']) {
    if (remix) setMethod('frames')
    setFormat(next)
  }
  const otherFormats = <>
    <option value="webm">WebM</option>
    <option value="gif">GIF 动图</option>
  </>
  const formatField = html ? <div className="video-export__formats">
    <div className="video-export__choices" role="radiogroup" aria-label="格式">
      <label><input type="radio" name="format" checked={format === 'mp4'} onChange={() => chooseFormat('mp4')} />MP4</label>
      <label><input type="radio" name="format" checked={playback} onChange={() => chooseFormat('playback-html')} />HTML（独立播放）</label>
    </div>
    <select aria-label="更多格式" value={gif || format === 'webm' ? format : ''}
      onChange={event => chooseFormat(event.target.value as typeof format)}>
      <option value="" disabled>更多格式</option>
      {otherFormats}
    </select>
  </div> : <div className="video-export__options">
    <label>格式
      <select aria-label="格式" value={format} onChange={event => chooseFormat(event.target.value as typeof format)}>
        <option value="mp4">MP4</option>
        {otherFormats}
      </select>
    </label>
  </div>

  useLayoutEffect(() => {
    const node = modal.current!
    node.showModal()
    return () => node.close()
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (progress || receipt) return
    setError('')
    setSubmittedDuration(undefined)
    setProgress({ requestId: '', progress: 0, message: '正在准备当前稿…' })
    let unsubscribe: (() => void) | undefined
    let published: (VideoExportResult & { version: string }) | undefined
    try {
      const api = window.desktopAPI
      if (!api?.exportVideo) throw new Error('导出服务尚未就绪，请稍后重试。')
      // Applying the current input may advance the revision without saving the original.
      const { documentId, epoch, revision, binding, model } = await workbenchSelection.prepare(snapshot.documentId)
      if (!modal.current) return
      if (documentId !== snapshot.documentId || epoch !== snapshot.epoch) throw new Error('文档已重新打开，请重新导出。')
      // A pending source edit can change the film length. Freeze the prepared
      // default with this export, leaving any explicit clip length alone.
      const seconds = manualDuration === undefined && html && mode === 'frames' && model.source !== snapshot.model.source
        ? defaultDuration(timelineSeconds(model.source)) : duration
      setSubmittedDuration(seconds)
      const requestId = crypto.randomUUID()
      const version = sourceDocumentVersion({ documentId, epoch, revision })
      activeRequest.current = requestId
      setProgress({ requestId, progress: 0, message: remix ? '请选择要保留画面的 MP4…'
        : playback ? '正在准备独立播放页…' : `请选择${formatName} 的保存位置…` })
      unsubscribe = api.onVideoExportProgress?.(update => {
        if (update.requestId !== requestId) return
        if (update.written) published = { ...update.written, version }
        setProgress({ ...update, written: published })
      })
      const result = await api.exportVideo({
        requestId, documentId, epoch, revision, bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null,
        ...(choosePage && start === 'current' && { pageId: page.id }),
        format, mode, width, height, fps, duration: Number(seconds), audio: remix || !gif && audio !== 'off',
        ...(!remix && !gif && mode === 'frames' && audio === 'auto' && { autoAudio: true }),
        ...(remix && { replaceSound: true }),
        ...(paired && { alsoPlayback: true }),
        ...(gif && { startTime: Number(startTime), loop }),
        ...(framing && { framing }),
        ...(!remix && framing === 'content' && stageSelector.trim() && { stageSelector: stageSelector.trim() }),
        ...(!remix && framing === 'content' && hideSelector.trim() && { hideSelector: hideSelector.trim() }),
      })
      setError('')
      if (result) setReceipt({ ...result, version })
      else if (published) setReceipt({ ...published, playback: { status: 'cancelled' } })
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      if (published) setReceipt({ ...published, playback: { status: 'failed', reason: message } })
      else setError(message)
    } finally {
      unsubscribe?.()
      activeRequest.current = undefined
      setProgress(undefined)
      setCancelling(false)
    }
  }
  async function cancel() {
    const requestId = activeRequest.current
    if (!requestId || cancelling || !window.desktopAPI.cancelVideoExport) return
    setError('')
    setCancelling(true)
    try { await window.desktopAPI.cancelVideoExport(requestId) }
    catch (reason) {
      if (activeRequest.current !== requestId) return
      setCancelling(false)
      setError(reason instanceof Error ? reason.message : '未能取消导出，请重试。')
    }
  }

  return createPortal(<dialog ref={modal} aria-label="导出视频" className="modal video-export"
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); if (!progress) onClose() }}>
    <form onSubmit={submit} onChange={() => setError('')}>
      <header>
        <Clapperboard size={19} /><h2>{html ? '导出视频或 HTML' : '导出视频或 GIF'}</h2>
        <span title={title}>{title}</span>
        <button className="icon-button" type="button" aria-label="关闭视频导出" disabled={!!progress} onClick={onClose}><X size={18} /></button>
      </header>
      <div className="video-export__body">
        <DismissibleError message={error} onDismiss={() => setError('')} />
        {receipt ? <section className="video-export__receipt" role="status">
          <strong><CircleCheck size={19} />{html || gif ? formatName : '视频'}已导出</strong>
          <textarea readOnly aria-label={receipt.playback ? 'MP4 保存路径' : '保存路径'} rows={2} value={receipt.path} onFocus={e => e.currentTarget.select()} />
          {receipt.warning && <p>{receipt.warning}</p>}
          {receipt.playback?.status === 'written' && <>
            <strong><CircleCheck size={19} />HTML（独立播放）已导出</strong>
            <textarea readOnly aria-label="HTML 保存路径" rows={2} value={receipt.playback.path} onFocus={e => e.currentTarget.select()} />
            {receipt.playback.warning && <p>{receipt.playback.warning}</p>}
          </>}
          {receipt.playback?.status === 'cancelled' && <p>已取消保存 HTML，MP4 已保留。</p>}
          {receipt.playback?.status === 'failed' && <>
            <p>HTML 未导出。可单独选择「HTML（独立播放）」重试。</p>
            <DismissibleError message={receipt.playback.reason} />
          </>}
          {(playback || receipt.playback?.status === 'written') && <p>用浏览器离线打开网页，点击画面播放或暂停，可拖动时间轴或切换全屏。</p>}
          {receipt.version !== sourceDocumentVersion(snapshot) ? <p>原稿有新改动，如需更新请重新导出。</p>
            : snapshot.dirty && <p>原稿还有未保存的修改。</p>}
        </section> : progress ? <section className="video-export__progress" role="status">
          {progress.written && <p>MP4 已保存到 {progress.written.path}</p>}
          <strong>{cancelling ? '正在取消导出…' : progress.message}</strong>
          <span>{Math.round(progress.progress * 100)}%</span>
          <progress aria-label={gif ? 'GIF 导出进度' : playback ? 'HTML 导出进度' : '视频导出进度'} max={1} value={progress.progress} />
        </section> : <>
          {formatField}
          {!playback && !gif && <div className="video-export__choices" role="radiogroup" aria-label="导出方式">
            <label><input type="radio" name="mode" checked={method === 'frames'} onChange={() => setMethod('frames')} />
              <Layers size={16} />逐帧渲染</label>
            <label><input type="radio" name="mode" checked={method === 'realtime'} onChange={() => setMethod('realtime')} />
              <MousePointer2 size={16} />实时录制</label>
            {html && format === 'mp4' && <label><input type="radio" name="mode" checked={remix} onChange={() => setMethod('remix')} />
              <Volume2 size={16} />只换声音</label>}
          </div>}
          {remix ? <p>选择已有 MP4，保留画面和字幕，按原片规格从当前网页重新采集声音，另存为新片。若字幕、动作或时长有改动，请选逐帧渲染。</p>
            : gif ? <p>逐帧截取一段无声动图。尺寸越小、帧率越低，文件通常越小。{timeline && `原片时长 ${timeline} 秒。`}</p>
            : playback ? <p>按所选画面范围导出单个 HTML 文件，可在浏览器中离线播放。点击画面播放或暂停，可拖动时间轴或切换全屏。</p>
            : <p>{mode === 'frames' ? '按设定帧率逐帧绘制动画。需要点击、拖动或手动翻页时，请选实时录制。'
              : '在弹出的作品窗口中操作，到达设定时长后自动结束。关闭作品窗口会取消录制。'}</p>}
          {framing && <label className="video-export__start">画面范围
            <select aria-label="画面范围" value={framing} onChange={e => setFraming(e.target.value as typeof videoFraming)}>
              <option value="page">原网页视口</option><option value="content">自定义范围</option>
            </select>
          </label>}
          {framing === 'page' && <p>保留完整视口中的字幕和控件。原稿标记了舞台或隐藏元素时，按标记取景。</p>}
          {framing === 'content' && <details open className="video-export__custom">
            <summary>自定义画面 · {stageSelector.trim() || hideSelector.trim() ? '已设置 CSS 选择器' : '沿用网页标记'}</summary>
            <p>用 CSS 选择器指定画面或要隐藏的元素。未指定时只使用网页中的 data-video-stage 和 data-video-hide 标记。</p>
            <div className="video-export__options">
              <label>画面选择器<input type="text" placeholder="例如 #scene" spellCheck={false} value={stageSelector}
                onChange={e => setStageSelector(e.target.value)} /></label>
              <label>隐藏选择器<input type="text" placeholder="例如 .controls, #menu" spellCheck={false} value={hideSelector}
                onChange={e => setHideSelector(e.target.value)} /></label>
            </div>
          </details>}
          {choosePage && <label className="video-export__start">起始页
            <select aria-label="起始页" value={start} onChange={event => setStart(event.target.value)}>
              <option value="current">当前页 · {page.title}</option>
              <option value="first">首页 · {firstPage.title}</option>
            </select>
          </label>}
          {page && <p>{!choosePage && '从首页开始。'}保留作品原有的自动跳页。</p>}
          {remix ? null : gif ? <>
            <div className="video-export__options">
              <label>开始时间（秒）<input type="number" required min={0} max={3600} step="any" value={startTime}
                onChange={e => setStartTime(e.target.value)} /></label>
              <label>时长（秒）<input type="number" required min={0.1} max={3600} step="any" value={duration}
                onChange={e => setGifDuration(e.target.value)} /></label>
            </div>
            <div className="video-export__fields">
              <label>宽度（px）<input type="number" required min={2} max={1920} value={gifWidth}
                onChange={e => setGifWidth(e.target.value)} /></label>
              <label>高度（px）<input type="number" required min={2} max={1920} value={gifHeight}
                onChange={e => setGifHeight(e.target.value)} /></label>
              <label>帧率（fps）<input type="number" required min={1} max={50} value={gifFps}
                onChange={e => setGifFps(e.target.value)} /></label>
            </div>
            <label className="video-export__audio"><input type="checkbox" checked={loop} onChange={e => setLoop(e.target.checked)} />
              循环播放</label>
          </> : <>
          <div className="video-export__row"><span>画面比例</span><span>{width} × {height} px</span></div>
          <div className="video-export__choices" role="radiogroup" aria-label="画面比例">
            {ratios.map(item => <label key={item.value}>
              <input type="radio" name="ratio" checked={ratio === item.value} onChange={() => setRatio(item.value)} />
              <i style={{ width: item.width, height: item.height }} />{item.name}
            </label>)}
          </div>
          <div className="video-export__fields">
            <label>分辨率<select aria-label="分辨率" value={size} onChange={e => setSize(Number(e.target.value))}>
              <option value={720}>720p</option><option value={1080}>1080p</option>
            </select></label>
            <label>帧率<select aria-label="帧率" value={fps} onChange={e => setFps(Number(e.target.value))}>
              {[24, 25, 30, 60].map(rate => <option key={rate} value={rate}>{rate} fps</option>)}
            </select></label>
            <label>时长（秒）<input type="number" required min={0.1} max={3600} step="any" value={duration}
              onChange={e => setDuration(e.target.value)} /></label>
          </div>
          <div className="video-export__extras">
            {html && mode === 'frames' ? <label className="video-export__audio">声音
              <select value={audio} onChange={e => setAudio(e.target.value as typeof audio)}>
                <option value="auto">自动（无音轨则静音）</option>
                <option value="required">必须有声</option>
                <option value="off">无声</option>
              </select>
            </label> : <label className="video-export__audio">
              <input type="checkbox" checked={audio !== 'off'} onChange={e => setAudio(e.target.checked ? 'required' : 'off')} />
              录制作品声音</label>}
            {canPair && <label className="video-export__audio">
              <input type="checkbox" checked={alsoPlayback} onChange={e => setAlsoPlayback(e.target.checked)} />
              同时导出 HTML（独立播放）
            </label>}
          </div>
          {paired && <p>先保存 MP4，再选网页位置。取消保存网页时会保留 MP4。</p>}
          </>}
        </>}
      </div>
      <footer className="modal__actions">
        <span>{remix ? '保留原片画面 · 使用当前稿声音' : progress || receipt ? [receipt?.playback?.status === 'written' ? 'MP4 + HTML' : formatName,
          width + ' × ' + height, fps + ' fps', (submittedDuration ?? duration) + ' 秒'].join(' · ')
          : '导出包含未保存的修改'}</span>
        {receipt ? <button type="button" className="primary-button" onClick={onClose}>完成</button>
          : progress ? <button type="button" className="secondary-button" onClick={() => void cancel()}
            disabled={cancelling || !progress.requestId || !window.desktopAPI?.cancelVideoExport}>取消导出</button>
            : <>
              <button type="button" className="secondary-button" onClick={onClose}>取消</button>
              <button type="submit" className="primary-button"><Download size={15} />{remix ? '选择原片' : paired ? '导出 MP4 和 HTML' : playback ? '导出 HTML' : '导出 ' + formatName}</button>
            </>}
      </footer>
    </form>
  </dialog>, document.body)
}
