import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { X } from 'lucide-react'
import { base64ToBytes } from '../../../shared/base64'
import { visualRegionSchema } from '../../../shared/workbench/visualRegion'
import { htmlPreviewSource } from '../../documentFiles/html/htmlRegionTargets'
import { officeFocus } from '../officeFocus'
import { visibleTab } from './captureRegionFrame'
import type { RegionCapture } from './RegionPicker'

type Props = {
  anchor: DOMRect; documentId: string
  onCapture(request: RegionCapture): void
  onFinish?(): void
  close(): void
  report(message: string): void
}

async function currentPage(documentId: string) {
  const snapshot = await window.desktopAPI.documents!.read(documentId)
  const file = officeFocus.current()
  if (snapshot.model.kind !== 'text' || file?.documentId !== documentId) throw new Error('网页已切换，请重新选择。')
  const frame = visibleTab()?.querySelector<HTMLIFrameElement>('.html-preview-pane__body > iframe[title="HTML 预览"]')
  if (frame && (frame.dataset.documentId !== documentId || frame.dataset.epoch !== snapshot.epoch
    || frame.dataset.revision !== String(snapshot.revision))) throw new Error('网页预览已变化，请重新选择。')
  const film = frame && htmlPreviewSource(frame)?.film
  const viewport = film ? { width: film.width, height: film.height } : frame?.clientWidth && frame.clientHeight
    ? { width: frame.clientWidth, height: frame.clientHeight } : { width: 1024, height: 576 }
  return { documentId, epoch: snapshot.epoch, revision: snapshot.revision, viewport, linkedSourceVersion: frame?.dataset.linkedSourceVersion,
    file: file.name?.split(/[\\/]/).at(-1)?.slice(0, 256), duration: film?.duration, fps: film?.fps, position: film?.position ?? 0 }
}

type Page = Awaited<ReturnType<typeof currentPage>>

async function take(page: Page, requestId: string, start: number, end: number) {
  const { documentId, epoch, revision, viewport, file } = page
  const { frames, warnings, linkedSourceVersion } = await window.desktopAPI.sampleRegionFrames!({
    documentId, epoch, revision, viewport, requestId, wholeFrame: true, fps: page.fps, linkedSourceVersion: page.linkedSourceVersion, seconds: start === end ? [start] : [start, end],
  })
  const [first, ...rest] = frames
  if (!first) throw new Error('未取到复演画面，请重新选择时刻。')
  const bounds = { x: 0, y: 0, ...viewport }
  // Whole replay frames need no further canvas decode, mask or crop.
  const bytes = (url: string) => base64ToBytes(url.slice(url.indexOf(',') + 1))
  if (page.linkedSourceVersion !== undefined && linkedSourceVersion !== page.linkedSourceVersion)
    throw new Error('网页关联文件已更改，请重新选取。')
  const comparisons = await Promise.all(rest.map(async ({ url, seconds }) => {
    const image = await window.desktopAPI.attachments!.receive({ requestId: crypto.randomUUID(),
      name: '复演 ' + seconds + ' 秒.png', bytes: bytes(url), source: 'paste', mediaType: 'image/png' })
    const rep = image.representations.find(item => item.kind === 'image')
    if (!rep) throw new Error('对照帧无法读取，请重新选取。')
    return { seconds, attachmentId: image.id, representationId: rep.id }
  }))
  const region = visualRegionSchema.parse({
    id: requestId, capturedAt: Date.now(), documentId, revision, file, viewport, mode: 'rectangle', crop: bounds,
    replayView: { epoch, viewport, box: bounds, linkedSourceVersion }, candidates: [], playbackSeconds: first.seconds,
    comparison: rest.length || warnings.length
      ? { source: 'playback', start: first.seconds, end: frames.at(-1)!.seconds, frames: comparisons, warnings } : undefined,
  })
  return { bytes: bytes(first.url), region }
}

export async function captureTime(documentId: string, start: number, end: number | undefined, id: string) {
  return take(await currentPage(documentId), id, start, end ?? start)
}

export default function TimeReference({ documentId, anchor, onCapture, onFinish, close, report }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const drag = useRef<{ id: number; at: number; scale: number } | null>(null)
  const [page, setPage] = useState<Page>()
  const [range, setRange] = useState(false)
  const [start, setStart] = useState('0')
  const [end, setEnd] = useState('1')
  useLayoutEffect(() => {
    let live = true
    const el = dialog.current!
    el.showModal()
    void currentPage(documentId).then(source => {
      if (live) {
        setPage(source)
        setStart(String(source.position))
        setEnd(String(Math.min(source.position + 1, source.duration ?? 3600)))
      }
    }).catch(error => { if (live) { close(); report(error instanceof Error ? error.message : '未能读取网页。') } })
    return () => { live = false; el.close() }
  }, [documentId])
  useLayoutEffect(() => {
    const el = dialog.current!
    const place = () => {
      el.style.left = Math.max(8, Math.min(anchor.x - 50, innerWidth - el.offsetWidth - 8)) + 'px'
      const top = anchor.top - el.offsetHeight - 8
      el.style.top = Math.max(8, top >= 8 ? top : Math.min(innerHeight - el.offsetHeight - 8, anchor.bottom + 8)) + 'px'
    }
    const observer = new ResizeObserver(place)
    observer.observe(el)
    place()
    window.addEventListener('resize', close)
    return () => { observer.disconnect(); window.removeEventListener('resize', close) }
  }, [anchor])

  const max = page?.duration ?? 3600
  // Keep a user-extended ruler stable while its handles move back through earlier times.
  const scale = drag.current?.scale ?? page?.duration ?? Math.min(max, Math.max(120, +start, range ? +end : 0))
  const first = +start, last = range ? +end : first
  const valid = !!start && (!range || !!end) && first >= 0 && first <= last && last <= max
  const percent = (seconds: number) => Math.max(0, Math.min(100, seconds / scale * 100)) + '%'
  function submit(from: number, to: number) {
    if (!page) return
    const id = crypto.randomUUID()
    onCapture({ id, delivery: 'image', result: take(page, id, from, to) })
    close()
    onFinish?.()
  }
  function at(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    const t = Math.max(0, Math.min(1, (event.clientX - box.x) / box.width)) * scale
    const nearest = Math.round(t)
    return Math.min(scale, Math.abs(t - nearest) <= scale / box.width ? nearest : +t.toFixed(2))
  }
  function move(event: PointerEvent<HTMLDivElement>, finish = false) {
    if (drag.current?.id !== event.pointerId) return
    const t = at(event), origin = range ? drag.current.at : t
    const from = Math.min(t, origin), to = Math.max(t, origin)
    setStart(String(from))
    if (range) setEnd(String(to))
    if (finish) { drag.current = null; submit(from, to) }
  }
  return <dialog ref={dialog} aria-label="按时间引用" className="time-reference" onCancel={close}
    onKeyDown={e => e.stopPropagation()} onPointerDown={e => { if (e.target === e.currentTarget) close() }}>
    <form onSubmit={e => { e.preventDefault(); if (valid) submit(first, last) }}>
      <header><strong>按时间引用</strong>
        <span>{!page ? '读取当前稿…' : page.duration ? '片长 ' + page.duration + ' 秒' : '片长未知，可填至 3600 秒'}</span>
        <button type="button" aria-label="取消时间引用" onClick={close}><X size={15}/></button>
      </header>
      <fieldset disabled={!page}>
        <div className="time-reference__line">
          <div className="time-reference__switch">
            <button type="button" aria-pressed={!range} onClick={() => setRange(false)}>时刻</button>
            <button type="button" aria-pressed={range} onClick={() => {
              setRange(true)
              if (+end <= first) setEnd(String(Math.min(max, first + 1)))
            }}>时段</button>
          </div>
          <span>{range ? '在标尺上拖出一段，松开即引用' : '点击或拖到指定时刻，松开即引用'}</span>
        </div>
        <div className="time-reference__ruler" onPointerDown={e => {
          if (!page || e.button || drag.current) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { id: e.pointerId, at: at(e), scale }
          move(e)
        }} onPointerMove={e => move(e)} onPointerUp={e => move(e, true)}
          onLostPointerCapture={() => { drag.current = null }}>
          <div className="time-reference__rail">
            <div style={{ left: percent(first), right: percent(scale - Math.max(first, last)) }}>
              <i/>{range && <i/>}
            </div>
          </div>
          <div className="time-reference__ticks">{[0, .25, .5, .75, 1].map(p =>
            <span key={p}>{+(p * scale).toFixed(2)}{p === 1 ? ' 秒' : ''}</span>)}</div>
        </div>
        <div className="time-reference__line">
          <label>{range ? '起点' : '时刻'} <input type="number" step="any" min={0} max={max} required value={start}
            onChange={e => setStart(e.target.value)} /> 秒</label>
          {range && <label>终点 <input type="number" step="any" min={first} max={max} required value={end}
            onChange={e => setEnd(e.target.value)} /> 秒</label>}
          <button type="submit" disabled={!valid}>加入输入框</button>
        </div>
        {!valid && <small role="alert">请填写 0–{max} 秒内的有效时间，终点不能早于起点。</small>}
      </fieldset>
      <small>隔离复演{page?.fps ? `，按 ${page.fps} 帧/秒` : ''}取{range ? '首尾画面' : '最近一帧'}。现场操作和随机结果请用“记录试播”。</small>
    </form>
  </dialog>
}
