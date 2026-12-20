import { useEffect, useMemo, useState } from 'react'
import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import { commitHtmlSource } from './commitHtmlSource'
import { cssAnimationSource, editCssAnimation } from './cssAnimationSource'

export default function CssAnimationFields({ analysis, observation, committed, disabled, onPending, close }: {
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

  return <fieldset disabled={disabled || busy}>
    <legend>动画 · {motion.name}</legend>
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
      {error && <p role="alert">{error}</p>}
      <div className="html-inspector__actions">
        <button type="button" disabled={!dirty} onClick={() => {
          setSeconds(String(motion.duration / 1000)); setPositions(motion.points.map(p => p.percent)); setError('')
        }}>重置动画</button>
        <button type="button" disabled={!dirty} onClick={() => void apply()}>应用到动画</button>
      </div>
    </>}
  </fieldset>
}
