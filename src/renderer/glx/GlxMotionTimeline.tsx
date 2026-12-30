import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { DiamondPlus, ListVideo, Minus, Pause, Play, Plus, Route, Square, Trash2, X } from 'lucide-react'
import { glxMotionTracks } from '../../shared/html/v2/glxMotion'
import type { FrameEdit, ProjectMotionTrack as GlxMotionTrack, MotionTiming, MotionWrite } from '../../shared/html/v2/glxMotionTypes'
import type { EditorHit } from './glxSourceEditing'
import { useGlxAiFocus } from './useGlxAiFocus'
import { GlxDrawPath, GlxMotionCurve, GlxMotionPath, motionGeometry } from './GlxMotionPath'
import { GlxMotionPose } from './GlxMotionPose'
import { pathEffect } from '../../shared/html/v2/glxMotionCurve'
import { applyMotion, commitMotion, type MotionStart, type MotionWorkspace } from './glxMotionApply'
import { useTimelinePreview, type TimelinePosition } from './glxTimelinePreview'
import { canWriteFrame, requestInlineHit } from './glxInlineTarget'
import './glxMotionTimeline.css'

export type GlxMotionTimelineHandle = { flush(): Promise<boolean> }
type Props = {
  ref?: Ref<GlxMotionTimelineHandle>
  source: string
  motionFiles?: MotionWorkspace
  hit: EditorHit
  pageId?: string
  disabled?: boolean
  getFrame?(): HTMLIFrameElement | null | undefined
  onSource(source: string): void | Promise<void>
  onRelocate?(hit: EditorHit): void
  onDirtyChange?(dirty: boolean): void
  onError(message: string): void
}
type Draft = { label: string; value: string; source: string; revision?: number; write(value: string): MotionWrite; failed?: boolean; applied?(value: string): void }
type Drag = { track: GlxMotionTrack; start: number; seconds: number; part: string; duration: number; delay: number
  source: string; revision?: number; at?: number; percent?: number }
const round = (n: number) => +n.toFixed(3)
const groupOf = (track: GlxMotionTrack) => track.groupKey ?? track.group
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
const match = (t: GlxMotionTrack, path: EditorHit['path']) => t.path.length === path.length &&
  t.path.every((part, i) => part.index === path[i].index && part.name === path[i].name && part.id === path[i].id)
const endOf = (track: GlxMotionTrack) => (track.delay ?? 0) + (track.duration ?? 0) *
  (track.iterations === Infinity ? 1 : track.iterations ?? 1)
function stopPosition(track: GlxMotionTrack, percent: number, time: number): TimelinePosition {
  const duration = track.duration ?? 0, delay = track.delay ?? track.previewDelay ?? 0
  const count = track.iterations === Infinity ? 1 : track.iterations ?? 1
  let lap = duration ? clamp(Math.floor((time - delay) / duration), 0, Math.ceil(count) - 1) : 0
  const reverse = track.direction === 'reverse' || track.direction === 'alternate' && lap % 2 === 1 ||
    track.direction === 'alternate-reverse' && lap % 2 === 0
  let offset = (reverse ? 100 - percent : percent) / 100
  // A partial last lap may never reach this keyframe. The preceding
  // complete lap visits it in the opposite direction when alternating.
  if (lap > 0 && lap + offset > count) {
    lap--
    if (track.direction?.startsWith('alternate')) offset = 1 - offset
  }
  function position(laps: number, hold = false): TimelinePosition {
    const time = delay + laps * duration
    const { id, direction, easing } = track
    if (!hold && (track.kind !== 'waapi' || !easing || easing === 'linear' || laps > count)) return { time }
    return { time, keyframe: { id, laps, hold, direction, easing } }
  }
  if (offset === 1 && duration > 0 && count >= 1) {
    // At a repeat boundary the browser samples the next lap's start.
    // Alternating laps share that pose, other directions need the true end.
    if (track.direction?.startsWith('alternate') && lap + 1 < count) return position(lap + 1)
    if (track.iterations !== Infinity && Number.isInteger(count) && (track.fill === 'both' || track.fill === 'forwards'))
      return position(count)
    // A tick before the end can still be a whole step away. Let this
    // track's preview finish and hold the selected complete lap.
    return position(lap + 1, true)
  }
  return position(lap + offset)
}
const properties = { translate: '位移', opacity: '透明度', rotate: '旋转', scale: '缩放', transform: '变换',
  color: '文字颜色', 'background-color': '背景色', filter: '滤镜', 'offset-distance': '路径进度',
  'offset-path': '运动路径', 'offset-anchor': '定位锚点', 'offset-rotate': '路径旋转' }
const numeric = (text: string) => {
  if (!text.trim() || !Number.isFinite(Number(text))) throw new Error('请填完数字，或按 Esc 取消。')
  return Number(text)
}

// Resolve tracks chosen from the list against the same placement, without
// changing the author's selection or using a different object's rectangle.
function useCurveAnchor(view: HTMLIFrameElement | undefined, track: GlxMotionTrack | undefined, hit: EditorHit) {
  const local = track && motionGeometry(hit, track)
  const [measured, setMeasured] = useState<{ frame: HTMLIFrameElement; track: GlxMotionTrack; hit: EditorHit }>()
  const remote = !local && track?.curve?.canvas && track.curve.d ? track : undefined
  useLayoutEffect(() => {
    if (!view || !remote) return
    const frame = view, target = remote
    let pending: AbortController | undefined
    const observer = new MutationObserver(measure)
    function stop() {
      pending?.abort()
      observer.disconnect()
      frame.removeEventListener('load', measure)
    }
    // A frame can become addressable before the target has been restored.
    // Retry only on a new readiness signal, cancelling any older measurement.
    function measure() {
      pending?.abort()
      if (!canWriteFrame(frame)) return
      pending = new AbortController()
      const { signal } = pending
      void requestInlineHit({ frame, x: 0, y: 0 }, signal, undefined, true, target.path)
        .then(next => {
          if (!next || signal.aborted || !match(target, next.path) || !match(target, next.box) ||
            !motionGeometry(next, target)) return
          stop()
          setMeasured({ frame, track: target, hit: next })
        }, () => {})
    }
    observer.observe(frame, { attributes: true, attributeFilter: ['data-stale', 'data-syncing'] })
    const host = frame.closest('.glx-live-host')
    if (host) observer.observe(host, { attributes: true, attributeFilter: ['data-awaiting'] })
    frame.addEventListener('load', measure)
    measure()
    return stop
  }, [view, remote])
  return local ?? (remote && measured?.track === remote && measured.frame === view
    ? motionGeometry(measured.hit, remote) : undefined)
}

export function GlxMotionTimeline({ source, motionFiles, hit, pageId, getFrame, onSource, onRelocate, onError, onDirtyChange, ref, disabled }: Props) {
  const revision = motionFiles?.revision
  const toggle = useRef<HTMLButtonElement>(null)
  const lanes = useRef<HTMLDivElement>(null)
  const [open, show] = useState(false)
  const [chosen, select] = useState<string>()
  const [solo, isolate] = useState(false)
  const [zoom, magnify] = useState(1)
  const [draw, setDraw] = useState(false)
  const [pathStart, setPathStart] = useState<MotionStart>('enter')
  const [scope, applyTo] = useState<'one' | 'all'>('one')
  const [selectedStop, selectStop] = useState<number>()
  const [property, choose] = useState('')
  const [error, report] = useState('')
  const [drag, move] = useState<Drag>()
  const pendingSeek = useRef<TimelinePosition | undefined>(undefined)
  const pending = useRef<Promise<boolean> | null>(null)
  const composing = useRef(false)
  const [busy, wait] = useState(false)
  const [draft, remember] = useState<Draft>()
  const editing = useRef<Draft | undefined>(undefined)
  const result = useMemo(() => {
    if (!open) return { tracks: [] }
    try { return { tracks: glxMotionTracks(source, hit, true, motionFiles) } }
    catch (e) { return { tracks: [], error: (e as Error).message } }
  }, [source, hit, open, motionFiles?.path, motionFiles?.files])
  const tracks: GlxMotionTrack[] = result.tracks
  const local = tracks.filter(t => match(t, hit.path) || match(t, hit.box))
  const matched = local.find(t => t.editableFrames)
  const selected = tracks.find(t => t.id === chosen) ?? matched ?? (!draw ? local[0] ?? tracks[0] : undefined)
  const groups = useMemo(() => {
    const rows = new Map<string, GlxMotionTrack[]>()
    for (const item of tracks) {
      const key = groupOf(item)
      if (!rows.has(key)) rows.set(key, [])
      rows.get(key)!.push(item)
    }
    return rows
  }, [tracks])
  const currentGroup = selected && groups.get(groupOf(selected))
  const previous = currentGroup && selected.groupKey === 'enter' && selected.delay !== undefined
    ? currentGroup[currentGroup.indexOf(selected) - 1] : undefined
  const group = useMemo(() => !selected ? [] : solo ? [selected] : currentGroup ?? [], [currentGroup, selected, solo])
  const end = Math.max(.01, ...group.map(endOf))
  const player = useTimelinePreview(group, getFrame, end, report)
  // A click on another track may also switch the preview group. Sample its
  // keyframe after the previous group's clock has detached from the page.
  useLayoutEffect(() => {
    const stop = pendingSeek.current
    if (stop !== undefined) {
      pendingSeek.current = undefined
      player.seek(stop)
    }
  }, [selected])
  useGlxAiFocus(open && selected ? { kind: 'timeline', source: selected.label || selected.selector,
    action: selected.name, triggerLabel: selected.group, pageId } : undefined)
  const locked = busy || !!disabled
  const blocked = locked || !!draft
  const duration = selected?.duration ?? 0
  const posePercent = (track: GlxMotionTrack, value: number) =>
    track.frames.find(f => Math.abs(f.percent - value) < .0005)?.percent ?? round(value)
  const held = selected && player.still?.poses[group.indexOf(selected)]
  const percent = selectedStop ?? (held && selected ? posePercent(selected, held.percent)
    : duration ? clamp(round((player.position - (selected?.delay ?? 0)) * 100 / duration), 0, 100) : 0)
  const frame = selected?.frames.find(row => row.percent === percent)
  const keys = Object.keys(frame?.values ?? {})
  const literal = selected?.kind === 'waapi'
  const current = (literal && !keys.includes(property) ? '' : property) || keys[0] || 'translate'
  const curve = selected?.curve
  const [view, setView] = useState<HTMLIFrameElement>()
  // The page or its host ref can be temporarily detached during a render.
  // Bind the overlay after commit, never move it into the drawer mid-drag.
  useLayoutEffect(() => {
    const current = draw ? getFrame?.() ?? undefined : undefined
    if (current !== view) setView(current)
  })
  const geometry = useCurveAnchor(view, selected, hit)
  useLayoutEffect(() => {
    if (open && matched === selected && curve?.canvas && curve.d) setDraw(true)
  }, [open])
  useLayoutEffect(() => {
    const list = lanes.current
    const row = list?.querySelector<HTMLElement>('.glx-time-row[data-selected=true]')
    if (!list || !row) return
    const rect = row.getBoundingClientRect(), viewport = list.getBoundingClientRect()
    const top = viewport.top + (list.querySelector('.glx-time-ruler')?.clientHeight ?? 0)
    if (rect.top < top) list.scrollTop += rect.top - top
    else if (rect.bottom > viewport.bottom) list.scrollTop += rect.bottom - viewport.bottom
  }, [selected?.id, open])
  const creating = !matched && !result.error && !chosen && !!getFrame
  const root = toggle.current?.closest('.glx-canvas-stack')

  function record(item?: Draft) {
    const changed = !!editing.current !== !!item
    editing.current = item
    remember(item)
    if (changed) onDirtyChange?.(!!item)
  }
  function createPath(d: string) {
    void commit(() => applyMotion(source, hit, { start: pathStart, copy: name => pathEffect(name, d) })).then(ok => {
      if (!ok) return
      choose('offset-distance')
      selectStop(100)
      player.place({ time: 1 })
    })
  }
  function commit(write: () => MotionWrite | {source: string; hit?: EditorHit}, input?: Draft) {
    if (pending.current) return pending.current
    if (disabled) return Promise.resolve(false)
    report('')
    wait(true)
    onDirtyChange?.(true)
    if (player.running) player.pause()
    pending.current = Promise.resolve().then(async () => {
      const result = write()
      if (typeof result === 'string' || Array.isArray(result)) await commitMotion(result, source, onSource, motionFiles)
      else {
        if (result.source !== source) await onSource(result.source)
        if (result.hit) onRelocate?.(result.hit)
      }
      if (input && editing.current === input) { input.applied?.(input.value); record() }
      return true
    }).catch(reason => {
      if (input) input.failed = true
      const message = reason instanceof Error ? reason.message : '未能应用修改。'
      if (toggle.current) report(message)
      else onError(message)
      return false
    }).finally(() => { pending.current = null; wait(false); onDirtyChange?.(!!editing.current) })
    return pending.current
  }
  function flush(explicit = false) {
    if (pending.current) return pending.current
    const item = editing.current
    if (!item) return Promise.resolve(true)
    if (composing.current) report('请先完成输入法选字。')
    else if (item.source !== source || item.revision !== revision) report('原件已变化。输入仍在，按 Esc 取消后可重新选择。')
    else if (!item.failed || explicit) return commit(() => item.write(item.value), item)
    return Promise.resolve(false)
  }
  useImperativeHandle(ref, () => ({ flush: () => flush() }))
  function field(label: string, value: string | number | undefined, write: (value: string) => MotionWrite, wide = false, applied?: Draft['applied']) {
    if (value === undefined) return null
    return <label className={wide ? 'glx-time-wide' : undefined}>{label}
      <input aria-label={label} disabled={locked} spellCheck={false} value={draft?.label === label ? draft.value : String(value)}
        onChange={event => {
          const text = event.currentTarget.value
          if (draft && draft.label !== label) return
          report('')
          record(text === String(value) ? undefined : draft ? { ...draft, value: text, failed: false }
            : { label, source, revision, value: text, write, applied })
        }} onBlur={() => void flush()} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') { event.stopPropagation(); record(); report('') }
          if (event.key === 'Enter') { event.preventDefault(); void flush(true) }
        }} />
    </label>
  }
  function close() {
    if (blocked) return
    player.stop()
    show(false)
    setDraw(false)
    report('')
    requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }))
  }
  function seek(seconds: number) {
    setDraw(false)
    selectStop(undefined)
    choose('')
    report('')
    player.seek({ time: seconds })
  }
  function changeTrack(track: GlxMotionTrack, at?: number) {
    if (blocked) return
    select(track.id)
    selectStop(at)
    choose('')
    report('')
    if (track !== selected) {
      const stay = at === undefined && player.still && group.includes(track)
      setDraw(!stay && at === undefined && !!track.curve?.canvas && !!track.curve.d)
      applyTo('one')
      if (!stay) player.stop()
      if (at !== undefined) pendingSeek.current = stopPosition(track, at, group.includes(track) ? player.position : 0)
    }
    else if (at !== undefined && !draw) player.seek(stopPosition(track, at, player.position))
  }
  function positionActor(track: GlxMotionTrack, value: number, translate?: string) {
    if (blocked) return
    const at = posePercent(track, value)
    if (track !== selected || selectedStop !== at) changeTrack(track)
    if (translate === undefined) return
    if (!track.editableFrames) return report('此轨的关键帧由程序控制，请在原件中调整。')
    const existing = track.frames.find(row => row.percent === at)
    choose('translate')
    void commit(() => track.editFrame({ at: existing?.percent, percent: at, values: { translate } },
      track === selected ? scope : 'one'))
  }
  function focusStop(n?: number) {
    selectStop(n)
    if (n !== undefined && selected) player.place(stopPosition(selected, n, player.position))
  }
  function updateFrame(change: FrameEdit) {
    if (!selected) return
    void commit(() => selected.editFrame(change, scope)).then(ok => {
      if (ok) focusStop(change.remove ? undefined : change.percent ?? change.at)
    })
  }
  useEffect(() => {
    if (!open) return
    function key(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || editing.current) return
      event.preventDefault()
      if (drag) move(undefined)
      else if (draw) setDraw(false)
      else close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  // The ruler stays fixed during a drag. A track spanning its right edge
  // extends the ruler only after the source accepts the user's change.
  const origin = Math.min(0, ...tracks.map(t => t.delay ?? 0))
  const span = Math.max(1, Math.max(...tracks.map(endOf)) - origin) * 1.25
  const pos = (seconds: number) => (seconds - origin) / span * 100 + '%'
  function start(event: PointerEvent<HTMLElement>, track: GlxMotionTrack, part: string, at?: number) {
    event.preventDefault()
    event.stopPropagation()
    if (blocked || event.button !== 0) return
    changeTrack(track, at)
    if (track.duration === undefined || part !== 'end' && part !== 'frame' && track.delay === undefined) return
    const row = event.currentTarget.closest('.glx-time-lane')!
    event.currentTarget.setPointerCapture(event.pointerId)
    move({ track, source, revision, part, start: event.clientX, seconds: span / row.getBoundingClientRect().width,
      delay: track.delay ?? 0, duration: track.duration, at, percent: at })
  }
  function update(event: PointerEvent<HTMLElement>, release = false) {
    if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const { track, part, seconds, at } = drag
    const baseDuration = track.duration!, baseDelay = track.delay ?? 0
    const next = { ...drag }
    const delta = (event.clientX - drag.start) * seconds
    const snap = (n: number) => event.altKey ? round(n) : Math.round(n * (event.shiftKey ? 10 : 100)) / (event.shiftKey ? 10 : 100)
    if (at !== undefined) next.percent = clamp(snap(at + delta * 100 / baseDuration), 0, 100)
    else if (part === 'end') next.duration = Math.max(.01, snap(baseDuration + delta))
    else {
      next.delay = Math.max(origin, snap(baseDelay + delta))
      if (part === 'start') {
        next.delay = Math.min(next.delay, baseDelay + baseDuration - .01)
        next.duration = round(baseDuration - next.delay + baseDelay)
      }
    }
    if (!release) return move(next)
    move(undefined)
    if (blocked || Math.abs(event.clientX - drag.start) < 2) return
    if (source !== drag.source || revision !== drag.revision) return report('原件已变化，请重新拖动。')
    if (at !== undefined) return updateFrame({ at, percent: next.percent })
    const patch: MotionTiming = {}
    if (next.delay !== baseDelay) patch.delay = next.delay
    if (next.duration !== baseDuration) patch.duration = next.duration
    if (Object.keys(patch).length) void commit(() => track.write(patch, scope))
  }
  const handlers = {
    onPointerMove: (e: PointerEvent<HTMLElement>) => update(e),
    onPointerUp: (e: PointerEvent<HTMLElement>) => update(e, true),
    onPointerCancel: () => move(undefined),
  }
  function row(track: GlxMotionTrack) {
    const timing = track === drag?.track ? drag : track
    const startAt = timing.delay ?? track.previewDelay
    const length = timing.duration
    return <div className="glx-time-row" key={track.id} data-selected={track === selected}>
      <button type="button" className="glx-time-name" title={track.selector + ' · ' + track.name}
        onClick={() => changeTrack(track)}>{track.label || track.selector} · {track.name}</button>
      <div className="glx-time-lane">
        {length === undefined || startAt === undefined ? <small>时点或时长由程序控制</small> : <div className="glx-time-bar" title={track.name + ' · ' + length + ' 秒'}
          data-fixed-start={track.delay === undefined}
          style={{ left: pos(startAt), width: length / span * 100 + '%' }}
          onPointerDown={e => start(e, track, 'body')} {...handlers}>
          {track.delay !== undefined && <i data-part="start" title="调整起点，保留结束时间" onPointerDown={e => start(e, track, 'start')} {...handlers} />}
          <span>{length}s{track.iterations === Infinity ? ' · ∞' : (track.iterations ?? 1) > 1 ? ' ×' + track.iterations : ''}</span>
          <i data-part="end" title="调整结束时间" onPointerDown={e => start(e, track, 'end')} {...handlers} />
          {length > 0 && track.frames.map(stop => {
            const n = drag?.track === track && drag.at === stop.percent ? drag.percent! : stop.percent
            return <button type="button" className="glx-time-diamond" key={stop.percent} style={{ left: n + '%' }}
              data-fixed={track.kind === 'waapi' || !track.editableFrames}
              title={n + '% · ' + Object.keys(stop.values).join('、')} aria-label={track.name + ' 关键帧 ' + n + '%'}
              aria-pressed={selected === track && percent === stop.percent}
              onPointerDown={e => {
                if (track.kind !== 'waapi' && track.editableFrames) start(e, track, 'frame', stop.percent)
                else { e.stopPropagation(); changeTrack(track, stop.percent) }
              }} onClick={e => { if (!e.detail) changeTrack(track, stop.percent) }} {...handlers} />
          })}
        </div>}
      </div>
    </div>
  }
  const activeGroup = selected?.group
  const location = selected && (selected.stylesheet || selected.frameStylesheet) && (
    selected.shared > 1 && scope === 'one' ? '仅此处 · 写入当前原件'
      : selected.frames.length && selected.frameStylesheet !== selected.stylesheet
        ? '时长 · ' + (selected.stylesheet ?? '当前原件') + '　关键帧 · ' + (selected.frameStylesheet ?? '当前原件')
        : selected.stylesheet)
  const timing = selected && <div className="glx-time-settings">
    {location && <small title={location}>{location}</small>}
    {selected.cue && field('整组同步秒点', selected.cue.seconds, text => selected.cue!.write(numeric(text)))}
    {field('延时', selected.delay, text => selected.write({ delay: numeric(text) }, scope))}
    {field('时长', selected.duration, text => selected.write({ duration: numeric(text) }, scope))}
    {previous && previous.delay !== undefined && <select aria-label="对齐上一轨" value="" disabled={blocked}
      title={'按“' + previous.label + '”当前时间调整延时'} onChange={e => {
        const delay = e.currentTarget.value === 'start' ? previous.delay : round(endOf(previous))
        if (delay !== undefined) void commit(() => selected.write({ delay }, scope))
      }}>
      <option value="" disabled>对齐上一轨</option>
      <option value="start">对齐开头 · 同时</option>
      {previous.duration !== undefined && previous.iterations !== undefined && previous.iterations !== Infinity &&
        <option value="end">对齐末尾 · 接续</option>}
    </select>}
    {field('缓动', selected.easing, text => selected.write({ easing: text.trim() }, scope), true)}
    {field('次数', selected.iterations === Infinity ? '∞' : selected.iterations,
      text => selected.write({ iterations: ['∞','infinite'].includes(text.trim()) ? Infinity : numeric(text) }, scope))}
    {selected.direction && <select aria-label="播放方向" disabled={blocked} value={selected.direction}
      onChange={e => { const direction = e.currentTarget.value; void commit(() => selected.write({ direction }, scope)) }}>
      <option value="normal">正向</option><option value="reverse">反向</option><option value="alternate">往返</option>
      <option value="alternate-reverse">反向往返</option>
    </select>}
    {selected.fill && <select aria-label="结束保留" value={selected.fill} disabled={blocked}
      onChange={e => { const fill = e.currentTarget.value; void commit(() => selected.write({ fill }, scope)) }}>
      <option value="none">还原</option><option value="forwards">保留结尾</option>
      <option value="backwards">预置开头</option><option value="both">保留两端</option>
    </select>}
    {selected.shared > 1 && <select aria-label="共享动画修改范围" disabled={blocked} value={scope}
      onChange={e => applyTo(e.currentTarget.value === 'one' ? 'one' : 'all')}>
      <option value="one">仅此处复制后改</option><option value="all">共用 · {selected.shared} 处</option>
    </select>}
    {selected.iterations === Infinity && <small>循环没有终点，预演一轮。跳转请另选触发。</small>}
  </div>
  const frameControls = selected?.editableFrames && <div className="glx-time-settings">
    {literal ? <select aria-label="选取关键帧" disabled={blocked} value={frame?.percent ?? ''}
      onChange={e => changeTrack(selected, Number(e.currentTarget.value))}>
      <option value="" disabled>选取关键帧</option>
      {selected.frames.map(row => <option key={row.percent} value={row.percent}>{round(row.percent)}%</option>)}
    </select> : frame ? field('位置 %', frame.percent, text => selected.editFrame({ at: frame.percent, percent: numeric(text) }, scope), false,
      text => focusStop(numeric(text)))
      : <span>在 {percent}%</span>}
    {(!literal || !!keys.length) && <>
    <select aria-label="关键帧属性" disabled={blocked} value={current} onChange={e => choose(e.currentTarget.value)}>
      {(literal ? keys : [...new Set([...keys, ...Object.keys(properties).filter(k => !k.startsWith('offset-') || k === 'offset-distance' && curve?.d)])])
        .map(key => <option key={key} value={key}>
        {properties[key as keyof typeof properties] || key}{keys.includes(key) ? '' : ' ＋'}</option>)}
    </select>
    {field('属性值', frame?.values[current] ?? '', text =>
      selected.editFrame({ at: frame?.percent, percent, values: { [current]: text } }, scope), true)}
    </>}
    {!literal && !frame && <button type="button" disabled={blocked} onClick={() => {
      const defaults: Record<string, string> = { translate: '0px 0px', rotate: '0deg', color: '#087e71',
        'background-color': '#087e71', transform: 'none', filter: 'none', 'offset-distance': percent + '%' }
      updateFrame({ percent, values: { [current]: defaults[current] ?? '1' } })
    }}><DiamondPlus />新增关键帧</button>}
    {!literal && frame && <button type="button" title="删除关键帧" aria-label="删除关键帧" disabled={blocked}
      onClick={() => updateFrame({ at: frame.percent, remove: true })}><Trash2 /></button>}
    {geometry && getFrame && !curve?.d && <button type="button" disabled={blocked} aria-pressed={draw}
      onClick={() => {
        const el = getFrame()
        if (!el || el.dataset.stale || el.dataset.syncing) return report('请先同步画面再编辑路径。')
        player.stop(false)
        setDraw(!draw)
      }}><Route />画布路径</button>}
    {curve && !curve.d && <button type="button" disabled={blocked} onClick={() =>
      void commit(() => curve.write('M0 0 C40 -72 104 -72 144 0', scope)).then(ok => {
        if (ok) { setDraw(true); choose('offset-distance') }
      })}><Route/>添加曲线</button>}
    {curve?.d && <>
      <button type="button" aria-pressed={draw} disabled={blocked}
        onClick={() => { player.stop(false); setDraw(!draw) }}><Route/>编辑曲线</button>
      {draw && field('路径指令', curve.d, text => curve.write(text.trim(), scope), true)}
    </>}
    {draw && <small>{curve?.d ? '拖动橙色控制点调曲率，白点改位置。' : '拖动圆点，或在画布点出当前位置的位移。'}</small>}
  </div>
  const panel = open && <section className="glx-timeline" aria-label="动画时间轴"
    onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}>
    <div className="glx-time-tools">
      <strong>时间轴</strong>
      {selected && <>
        <button type="button" aria-label={player.running ? '暂停预演' : '预演动画'} title={player.running ? '暂停' : '预演'}
          disabled={!player.available || blocked} onClick={() => {
            if (player.running) return player.pause()
            selectStop(undefined)
            choose('')
            setDraw(false)
            report('')
            player.play()
          }}>{player.running ? <Pause /> : <Play />}</button>
        <button type="button" aria-label="复位预演" title="复位预演" onClick={() => {
          player.stop(); selectStop(undefined); choose(''); setDraw(false)
        }}><Square /></button>
        <output>{player.position.toFixed(2)} s</output>
        <button type="button" title="只预演选中的对象轨" aria-pressed={solo}
          onClick={() => { player.stop(false); isolate(!solo) }}>{solo ? '仅此轨' : '触发组'}</button>
        <span className="glx-time-trigger" title={activeGroup}>
          {player.still && !draw ? '拖动画面中的对象，调整当前帧位置' : activeGroup + ' · 相对触发时间'}
        </span>
        <button type="button" disabled={zoom <= 1} aria-label="缩小时间轴" onClick={() => magnify(zoom / 2)}><Minus /></button>
        <button type="button" disabled={zoom >= 16} aria-label="放大时间轴" onClick={() => magnify(zoom * 2)}><Plus /></button>
      </>}
      <button type="button" className="glx-time-close" disabled={blocked} aria-label="关闭时间轴" title="关闭时间轴" onClick={close}><X /></button>
    </div>
    <DismissibleError message={error}>{draft && <button type="button" onClick={() => { record(); report('') }}>取消输入</button>}</DismissibleError>
    {!matched && !result.error && getFrame && <div className="glx-time-settings">
      <label>所选对象<select aria-label="路径触发方式" disabled={blocked} value={pathStart}
        onChange={e => setPathStart(e.currentTarget.value as MotionStart)}>
        <option value="enter">进入页面</option><option value="click">单击对象</option>
      </select></label>
      <button type="button" aria-pressed={creating && draw} disabled={blocked} onClick={() => {
        player.stop()
        select(undefined)
        setDraw(!(creating && draw))
      }}><Route/>画路径</button>
      {creating && draw && <small>在画布上点选或拖出终点，之后可拖动中间控制点。</small>}
      {creating && view && <GlxDrawPath frame={view} hit={hit} disabled={blocked} finish={createPath}/>}
    </div>}
    {!selected ? !creating && <p>{result.error || '当前原件没有能定位到来源的动画，可选对象添加效果或打开源码。'}</p> : <>
      <div className="glx-time-scroll" ref={lanes}>
        <div style={{ width: zoom * 100 + '%' }}>
          <div className="glx-time-ruler">
            <span>对象 · 动效</span>
            <div>
              {Array.from({ length: zoom * 5 }, (_, i) => <span key={i} style={{ left: i * 20 / zoom + '%' }}>
                {round(origin + span * i / (zoom * 5))}</span>)}
              <input aria-label="播放头" type="range" step="any" min={origin} max={origin + span} disabled={blocked}
                value={player.position} onChange={e => seek(Number(e.currentTarget.value))} />
            </div>
          </div>
          {[...groups].map(([key, items]) =>
            <div key={key} className="glx-time-group" data-current={currentGroup === items}>
              <b>{items[0].group}</b>
              {items.map(row)}
              {items === currentGroup && <div className="glx-time-head"><i style={{ left: pos(player.position) }} /></div>}
            </div>)}
        </div>
      </div>
      {timing}
      {frameControls}
      {player.still && !draw && <GlxMotionPose still={player.still} tracks={group} selected={selected}
        disabled={blocked} pick={positionActor} report={report}/>}
      {!player.available && <small>预演需可定位的关键帧和时长。可切到单轨或试运行查看真实效果。</small>}
      {draw && !creating && curve?.d && (!curve.canvas || !getFrame || view && geometry) &&
        <GlxMotionCurve key={selected.id} frame={view} d={curve.d}
        matrix={curve.canvas ? geometry?.curveMatrix : undefined} disabled={blocked}
        edit={value => void commit(() => curve.write(value, scope))}/>}
      {draw && view && geometry && !curve?.d && <GlxMotionPath frame={view} geometry={geometry} percent={percent}
        disabled={blocked} edit={change => updateFrame({ ...change, at: change.at ?? selected.frames.find(f => f.percent === change.percent)?.percent })} />}
    </>}
  </section>
  return <>
    <button className="glx-time-open" ref={toggle} type="button" disabled={disabled} aria-expanded={open}
      onClick={() => open ? close() : show(true)}><ListVideo />动画时间轴</button>
    {!open && getFrame && <button type="button" className="glx-time-open" disabled={disabled}
      title="从所选对象直接画运动路径" onClick={() => {
        select(undefined)
        show(true)
        setDraw(true)
      }}><Route/>画运动路径</button>}
    {panel && (root ? createPortal(panel, root) : panel)}
  </>
}
