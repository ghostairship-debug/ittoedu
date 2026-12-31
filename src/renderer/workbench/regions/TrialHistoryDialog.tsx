import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Pause, Play, Scissors, Square, SquareDashed, Trash2 } from 'lucide-react'
import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import { DismissibleError } from '../../ui/DismissibleError'
import type { RegionFrame } from './captureRegionFrame'
import { RegionPicker, type RegionCapture } from './RegionPicker'
import { nearestSample, recordTrial, trialSelection, wholeTrial, type TrialHistory } from './trialHistory'
import './trialHistory.css'

type Props = {
  documents: readonly ExecutionDocumentReference[]
  disabled: boolean
  onCapture(request: RegionCapture): void
  onFinish?(): void
  close(): void
  report(message: string): void
}

export default function TrialHistoryDialog(props: Props) {
  const latest = useRef(props)
  latest.current = props
  const [history, setHistory] = useState<TrialHistory>()
  const [seconds, setSeconds] = useState(0)
  const [rolling, setRolling] = useState(false)
  const [recording, setRecording] = useState<ReturnType<typeof recordTrial>>()
  useLayoutEffect(() => {
    function fail(message: string) {
      latest.current.close()
      latest.current.report(message)
    }
    try {
      const session = recordTrial(() => latest.current.documents, setSeconds, result => {
        if (!result.samples.length) return fail(result.notice || '还没有取到试播画面，请再录一次。')
        setHistory(result)
        setRecording(undefined)
      })
      setRecording(session)
      return session.dispose
    } catch (error) { fail(error instanceof Error ? error.message : '无法记录试播。') }
  }, [])
  useEffect(() => {
    if (!recording) return
    function stop(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      recording?.stop()
    }
    window.addEventListener('keydown', stop, true)
    return () => window.removeEventListener('keydown', stop, true)
  }, [recording])
  if (history) return <Review {...props} history={history} />
  if (!recording) return null
  const { x, y, width, height } = recording.bounds
  return <div className="trial-status" role="group" aria-label="正在记录试播"
    style={{ left: Math.max(221, Math.min(x + width / 2, innerWidth - 221)),
      top: y >= 42 ? y - 41 : y + height + 3 }}>
    {rolling ? <span>持续记录中 · 仅保留最近 8 秒</span> : <>
      <span>试播 {seconds.toFixed(1)} / 8 秒</span>
      <button type="button" title="仅在当前网页前台持续记录，离开时停止"
        onClick={() => { recording.keepRecent(); setRolling(true) }}>持续记录，只保留最近 8 秒</button>
    </>}
    <button type="button" className="trial-status__stop" onClick={() => recording.stop()}><Square size={13} fill="currentColor" />停止并回看</button>
    <button type="button" title="取消记录" aria-label="取消记录" onClick={props.close}><Trash2 size={14} /></button>
  </div>
}

const stamp = (seconds: number) => seconds.toFixed(3) + ' 秒'

function Review({ history, close, disabled, onCapture, onFinish }: Props & { history: TrialHistory }) {
  const { samples, location, bounds } = history
  const last = samples.length - 1
  const [cursor, setCursor] = useState<number>()
  const [range, setRange] = useState<[number, number]>()
  const [playing, setPlaying] = useState(false)
  const [picker, setPicker] = useState<RegionFrame>()
  const [issue, setIssue] = useState(history.notice)
  const dialog = useRef<HTMLDialogElement>(null)
  const { main, trial } = trialSelection(samples, cursor, range)
  const sample = samples[main]
  const [start, end] = range ?? [0, last]
  useLayoutEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    return () => el.close()
  }, [picker])
  useEffect(() => {
    if (!playing) return
    if (main >= end) { setPlaying(false); return }
    const timer = window.setTimeout(() => setCursor(main + 1), (samples[main + 1].seconds - sample.seconds) * 1000)
    return () => window.clearTimeout(timer)
  }, [main, playing, end, samples, sample])
  function seek(index: number) { setPlaying(false); setCursor(index) }
  function finish() { close(); onFinish?.() }
  if (picker) return <RegionPicker frame={picker} disabled={disabled} onCapture={onCapture}
    onFinish={finish} close={() => setPicker(undefined)} />
  function slider(label: string, index: number, change: (index: number) => void) {
    return <input type="range" aria-label={label} min={samples[0].seconds} max={samples[last].seconds}
      value={samples[index].seconds} step="0.001" disabled={!last} aria-valuetext={stamp(samples[index].seconds)}
      onKeyDown={event => {
        const key = event.key
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return
        event.preventDefault()
        change(Math.min(last, Math.max(0, index + (key === 'ArrowLeft' || key === 'ArrowDown' ? -1 : 1))))
      }}
      onChange={event => change(nearestSample(samples, event.target.valueAsNumber))} />
  }
  function take(area: boolean) {
    setPlaying(false)
    if (area) {
      const image = new Image()
      image.src = sample.dataUrl
      return setPicker({ image, bounds, location, anchors: [], capturedAt: sample.capturedAt, trial })
    }
    const id = crypto.randomUUID()
    onCapture({ id, delivery: 'image', result: wholeTrial(history, { main, trial }, id) })
    finish()
  }
  const comparisons = trial.frames.map(item => stamp(item.seconds)).join('、')
  return <dialog ref={dialog} className="trial-review" aria-label="试播回看" onCancel={close}
    onKeyDown={event => event.stopPropagation()}>
    <header>
      <strong>试播回看</strong><span>本次实录 · {samples.length} 张 · 网页可能仍在运行</span>
      <button type="button" onClick={close} title="关闭并清除本次记录"><Trash2 size={15} />清除</button>
    </header>
    <img className="trial-review__image" src={sample.dataUrl} alt="试播主帧" draggable={false} />
    <div className="trial-review__line">
      <button type="button" disabled={!last || start === end} aria-label={playing ? '暂停回看' : '播放实录'}
        onClick={() => {
          if (!playing && (main < start || main >= end)) setCursor(start)
          setPlaying(!playing)
        }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
      <button type="button" disabled={!main} aria-label="上一张实录" onClick={() => seek(main - 1)}><ChevronLeft size={16} /></button>
      {slider('定位实录', main, seek)}
      <button type="button" disabled={main === last} aria-label="下一张实录" onClick={() => seek(main + 1)}><ChevronRight size={16} /></button>
      <output>主帧 {stamp(trial.seconds)}</output>
    </div>
    {range && <div className="trial-review__range">
      <label>起点 {slider('试播起点', start, index => { setPlaying(false); setRange([Math.min(index, end), end]) })}
        <output>{stamp(trial.start)}</output></label>
      <label>终点 {slider('试播终点', end, index => { setPlaying(false); setRange([start, Math.max(index, start)]) })}
        <output>{stamp(trial.end)}</output></label>
      <span>{(main < start || main > end) && '主帧在片段外，单独保留。'}{comparisons ? '另附实录 ' + comparisons : '仅引用主帧'}</span>
    </div>}
    <DismissibleError message={issue} onDismiss={() => setIssue(undefined)} />
    <footer>
      <button type="button" aria-pressed={!!range} disabled={!last} onClick={() => {
        setPlaying(false)
        if (range) setCursor(main)
        setRange(range ? undefined : [0, last])
      }}><Scissors size={15} />{range ? '只取主帧' : '选择片段'}</button>
      <button type="button" disabled={disabled} onClick={() => take(true)}><SquareDashed size={15} />框选或涂抹</button>
      <button type="button" className="trial-review__confirm" disabled={disabled}
        onClick={() => take(false)}>{range ? '引用片段' : '引用这帧'}</button>
    </footer>
  </dialog>
}
