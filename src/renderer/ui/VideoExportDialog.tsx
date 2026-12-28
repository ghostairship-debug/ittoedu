import { CircleCheck, Clapperboard, Download, Layers, MousePointer2, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../shared/workbench/document'
import type { VideoExportProgress, VideoExportRequest } from '../../shared/workbench/videoExport'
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

export function VideoExportButton({ onClick }: { onClick(): void }) {
  return <button type="button" aria-label="导出视频" title="导出视频" className="video-export-button" onClick={onClick}>
    <Clapperboard size={16} /><span>导出视频</span>
  </button>
}

export function VideoExportDialog({ snapshot, page, firstPage, onClose }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const activeRequest = useRef<string | undefined>(undefined)
  const [mode, setMode] = useState<VideoExportRequest['mode']>('frames')
  const [format, setFormat] = useState<VideoExportRequest['format']>('mp4')
  const [fps, setFps] = useState<VideoExportRequest['fps']>(30)
  const [duration, setDuration] = useState('10')
  const [audio, setAudio] = useState(true)
  const [ratio, setRatio] = useState(page && page.width <= page.height ? (page.width === page.height ? '1:1' : '9:16') : '16:9')
  const [size, setSize] = useState(1080)
  const [start, setStart] = useState('current')
  const [progress, setProgress] = useState<VideoExportProgress>()
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState<{ path: string; warning?: string; version: string }>()
  const title = snapshot.binding.kind === 'file' ? snapshot.binding.path.split(/[\\/]/).pop() : snapshot.binding.suggestedName
  const choosePage = page && firstPage && page.id !== firstPage.id
  const longSide = size === 1080 ? 1920 : 1280
  const width = ratio === '16:9' ? longSide : size, height = ratio === '9:16' ? longSide : size
  const formatName = format === 'mp4' ? 'MP4' : 'WebM'

  useLayoutEffect(() => {
    const node = modal.current!
    node.showModal()
    return () => node.close()
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (progress || receipt) return
    setError('')
    setProgress({ requestId: '', progress: 0, message: '正在准备当前稿…' })
    let unsubscribe: (() => void) | undefined
    try {
      const api = window.desktopAPI
      if (!api?.exportVideo) throw new Error('视频导出服务尚未就绪，请稍后重试。')
      // Applying the current input may advance the revision without saving the original.
      const { documentId, epoch, revision, binding } = await workbenchSelection.prepare(snapshot.documentId)
      if (!modal.current) return
      if (documentId !== snapshot.documentId || epoch !== snapshot.epoch) throw new Error('文档已重新打开，请重新导出。')
      const requestId = crypto.randomUUID()
      activeRequest.current = requestId
      setProgress({ requestId, progress: 0, message: '请选择视频保存位置…' })
      unsubscribe = api.onVideoExportProgress?.(update => {
        if (update.requestId === requestId) setProgress(update)
      })
      const result = await api.exportVideo({
        requestId, documentId, epoch, revision, bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null,
        ...(choosePage && start === 'current' && { pageId: page.id }),
        format, mode, width, height, fps, duration: Number(duration), audio,
      })
      if (result) setReceipt({ ...result, version: sourceDocumentVersion({ documentId, epoch, revision }) })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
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
    <form onSubmit={submit}>
      <header>
        <Clapperboard size={19} /><h2>导出视频</h2>
        <span title={title}>{title}</span>
        <button className="icon-button" type="button" aria-label="关闭视频导出" disabled={!!progress} onClick={onClose}><X size={18} /></button>
      </header>
      <div className="video-export__body">
        {receipt ? <section className="video-export__receipt" role="status">
          <strong><CircleCheck size={19} />视频已导出</strong>
          <textarea readOnly aria-label="保存路径" rows={2} value={receipt.path} onFocus={e => e.currentTarget.select()} />
          {receipt.warning && <p>{receipt.warning}</p>}
          {receipt.version !== sourceDocumentVersion(snapshot) ? <p>导出后原稿有改动，如需更新视频请重新导出。</p>
            : snapshot.dirty && <p>原稿还有未保存的修改。</p>}
        </section> : progress ? <section className="video-export__progress" role="status">
          <strong>{cancelling ? '正在取消导出…' : progress.message}</strong>
          <span>{Math.round(progress.progress * 100)}%</span>
          <progress aria-label="视频导出进度" max={1} value={progress.progress} />
        </section> : <>
          <div className="video-export__choices" role="radiogroup" aria-label="导出方式">
            <label><input type="radio" name="mode" checked={mode === 'frames'} onChange={() => setMode('frames')} />
              <Layers size={16} />逐帧渲染</label>
            <label><input type="radio" name="mode" checked={mode === 'realtime'} onChange={() => setMode('realtime')} />
              <MousePointer2 size={16} />实时录制</label>
          </div>
          <p>{mode === 'frames' ? '按设定帧率逐帧绘制动画。需要点击、拖动或手动翻页时，请选实时录制。'
            : '在弹出的作品窗口中操作，到达设定时长后自动结束。关闭作品窗口会取消录制。'}</p>
          {choosePage && <label className="video-export__start">起始页
            <select aria-label="起始页" value={start} onChange={event => setStart(event.target.value)}>
              <option value="current">当前页 · {page.title}</option>
              <option value="first">首页 · {firstPage.title}</option>
            </select>
          </label>}
          {page && <p>{!choosePage && '从首页开始。'}保留作品原有的自动跳页。</p>}
          <div className="video-export__row"><span>画面比例</span><span>{width} × {height} px</span></div>
          <div className="video-export__choices" role="radiogroup" aria-label="画面比例">
            {ratios.map(item => <label key={item.value}>
              <input type="radio" name="ratio" checked={ratio === item.value} onChange={() => setRatio(item.value)} />
              <i style={{ width: item.width, height: item.height }} />{item.name}
            </label>)}
          </div>
          <div className="video-export__fields">
            <label>格式<select aria-label="格式" value={format} onChange={e => setFormat(e.target.value as typeof format)}>
              <option value="mp4">MP4</option><option value="webm">WebM</option>
            </select></label>
            <label>分辨率<select aria-label="分辨率" value={size} onChange={e => setSize(Number(e.target.value))}>
              <option value={720}>720p</option><option value={1080}>1080p</option>
            </select></label>
            <label>帧率<select aria-label="帧率" value={fps} onChange={e => setFps(Number(e.target.value) as typeof fps)}>
              {[24, 25, 30, 60].map(rate => <option key={rate} value={rate}>{rate} fps</option>)}
            </select></label>
            <label>时长（秒）<input type="number" required min={0.1} max={3600} step="any" value={duration}
              onChange={e => setDuration(e.target.value)} /></label>
          </div>
          <label className="video-export__audio"><input type="checkbox" checked={audio} onChange={e => setAudio(e.target.checked)} />
            录制作品声音</label>
        </>}
        <DismissibleError message={error} onDismiss={() => setError('')} />
      </div>
      <footer className="modal__actions">
        <span>{progress || receipt ? [formatName, width + ' × ' + height, fps + ' fps', duration + ' 秒'].join(' · ')
          : '导出包含未保存的修改'}</span>
        {receipt ? <button type="button" className="primary-button" onClick={onClose}>完成</button>
          : progress ? <button type="button" className="secondary-button" onClick={() => void cancel()}
            disabled={cancelling || !progress.requestId || !window.desktopAPI?.cancelVideoExport}>取消导出</button>
            : <>
              <button type="button" className="secondary-button" onClick={onClose}>取消</button>
              <button type="submit" className="primary-button"><Download size={15} />导出 {formatName}</button>
            </>}
      </footer>
    </form>
  </dialog>, document.body)
}
