import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useMemo, useState, type RefObject } from 'react'
import type { HtmlAnimationCommand, HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import { commitHtmlSource } from './commitHtmlSource'
import { cssAnimationSource, editCssAnimation } from './cssAnimationSource'

type Stage = { frame: RefObject<HTMLIFrameElement | null>; loadId: string }

function AnimationInspection({ frame, loadId, playbackKey }: Stage & { playbackKey: string }) {
  const [time, setTime] = useState<number>()
  const [waiting, setWaiting] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    const page = frame.current?.contentWindow
    return () => page?.postMessage({ type: 'html-preview.animation', loadId, key: playbackKey, action: 'resume' }, '*')
  }, [frame, loadId, playbackKey])

  const control = async (action: HtmlAnimationCommand['action']) => {
    const page = frame.current?.contentWindow
    if (!page) return
    setWaiting(true)
    const channel = new MessageChannel()
    const result = await new Promise<unknown>(resolve => {
      const timeout = setTimeout(() => resolve(undefined), 3000)
      channel.port1.onmessage = event => { clearTimeout(timeout); resolve(event.data) }
      page.postMessage({ type: 'html-preview.animation', loadId, key: playbackKey, action } satisfies HtmlAnimationCommand, '*', [channel.port2])
    }).finally(() => channel.port1.close())
    setWaiting(false)
    if (typeof result === 'number') setTime(result)
    else if (result === 'running') setTime(undefined)
    else setMessage(result === 'finished' ? '动画已结束。' : '无法控制刚才的动画，请重新拾取。')
  }

  if (message) return <p role="status">{message}</p>
  return <div className="html-inspector__actions">
    <button type="button" disabled={waiting} onClick={() => void control(time === undefined ? 'pause' : 'resume')}>
      {time === undefined ? '暂停此动画' : '继续播放'}
    </button>
    {time !== undefined && <>
      <button type="button" disabled={waiting} onClick={() => void control('step')}>前进 0.1 秒</button>
      <output>{(time / 1000).toFixed(2)} 秒</output>
    </>}
  </div>
}

export default function CssAnimationFields({ frame, loadId, analysis, observation, committed, disabled, onPending, close }: Stage & {
  analysis: HtmlSourceAnalysis; observation: NonNullable<HtmlElementProbe['animation']>
  committed: DocumentSnapshot; disabled: boolean; onPending(pending: boolean): void; close(): void
}) {
  const motion = useMemo(() => cssAnimationSource(analysis, observation), [analysis, observation])
  const [seconds, setSeconds] = useState(String(motion.duration / 1000))
  const [positions, setPositions] = useState(() => motion.points.map(p => p.percent))
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const dirty = seconds !== String(motion.duration / 1000) || positions.some((p, i) => p !== motion.points[i].percent)
  useEffect(() => { onPending(dirty || busy); return () => onPending(false) }, [dirty, busy, onPending])

  if (committed.model.kind !== 'text' || committed.model.source !== analysis.source) return null
  const apply = async () => {
    setBusy(true)
    try {
      await commitHtmlSource(committed, editCssAnimation(analysis.source, motion, seconds, positions))
      close()
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }

  return <>
    <fieldset disabled={disabled || busy}>
      <legend>动画 · {motion.name}</legend>
      {observation.playbackKey && <AnimationInspection frame={frame} loadId={loadId} playbackKey={observation.playbackKey} />}
      {motion.time ? <label>每轮时长（秒）
        <input type="number" min="0" step="any" value={seconds} onChange={event => { setSeconds(event.target.value); setError('') }} />
      </label> : <p>当前每轮 {motion.duration / 1000} 秒，未定位到唯一的时长声明。</p>}
      {motion.points.map((point, i) => <label key={point.from}>
        关键帧 {i + 1} · {positions[i]}%
        <input type="range" aria-label={'关键帧 ' + (i + 1)} min={0} max={100} step="0.1" value={positions[i]}
          onChange={event => { setPositions(positions.map((p, j) => i === j ? Number(event.target.value) : p)); setError('') }} />
      </label>)}
      {(motion.time || !!positions.length) && <>
        <p>{motion.time && <>时长作用于 {motion.selector}。</>}{!!positions.length && <>使用 {motion.name} 的对象共享关键帧。</>}</p>
        <div className="html-inspector__actions">
          <button type="button" disabled={!dirty} onClick={() => {
            setSeconds(String(motion.duration / 1000)); setPositions(motion.points.map(p => p.percent)); setError('')
          }}>重置动画</button>
          <button type="button" disabled={!dirty} onClick={() => void apply()}>应用到动画</button>
        </div>
      </>}
    </fieldset>
    <DismissibleError message={error} onDismiss={() => setError('')} />
  </>
}
