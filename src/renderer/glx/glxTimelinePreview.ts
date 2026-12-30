import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { GlxMotionTrack } from '../../shared/html/v2/glxMotionTypes'
import { canWriteFrame } from './glxInlineTarget'

let sequence = 0
type SelectedFrame = { id: string; laps: number; hold: boolean; direction?: string; easing?: string }
export type TimelinePosition = { time: number; keyframe?: SelectedFrame }
type Sample = { frame: HTMLIFrameElement; host: Window; session: number; measuring?: number; keyframe?: SelectedFrame }
type Pose = { x: number; y: number; width: number; height: number; percent: number }
export type TimelineStill = { frame: HTMLIFrameElement; poses: (Pose | null)[] }
export type TimelineSample = { id?: string; name?: string } & Pick<GlxMotionTrack, 'path' | 'imageIndex' | 'frames' | 'kind' | 'duration' | 'delay' |
  'direction' | 'easing' | 'fill' | 'iterations' | 'previewDelay'>

/** A single, author-only preview. Keep the visual tracks in the frame while
 * scrubbing instead of cloning the source and its event handlers. */
export function useTimelinePreview(tracks: TimelineSample[], getFrame: (() => HTMLIFrameElement | null | undefined) | undefined,
  end: number, report: (message: string) => void) {
  const session = useRef<Sample | undefined>(undefined)
  const raf = useRef(0)
  const [position, move] = useState(0)
  const [running, run] = useState(false)
  const [still, show] = useState<TimelineStill>()
  const held = useRef<TimelinePosition | undefined>(undefined)
  function pause() {
    cancelAnimationFrame(raf.current)
    raf.current = 0
    run(false)
  }
  function clear() {
    const active = session.current
    if (active) active.host.postMessage({ type: 'glx.edit.timeline', session: active.session, stop: true }, '*')
    session.current = undefined
    cancelAnimationFrame(raf.current)
  }
  useEffect(() => {
    function receive(event: MessageEvent) {
      const active = session.current
      if (!active || event.source !== active.host || event.data?.session !== active.session) return
      if (event.data.type === 'glx.edit.timelinePose' && active.measuring !== undefined && event.data.time === active.measuring) {
        const poses = event.data.poses
        if (Array.isArray(poses) && poses.length === tracks.length && poses.every(p => !p ||
          [p.x, p.y, p.width, p.height, p.percent].every(Number.isFinite))) show({ frame: active.frame, poses })
      }
      if (event.data.type === 'glx.edit.timelineError') {
        pause()
        clear()
        held.current = undefined
        show(undefined)
        report('这组画面或属性无法单独预演。请选单轨或在作品中试运行。')
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [report, tracks])
  const available = !!getFrame && tracks.length > 0 && tracks.every(track => track.duration !== undefined && (track.delay ?? track.previewDelay) !== undefined &&
    track.frames.length > 0 && track.path.length > 0)
  function sample(time: number, measure = false, keyframe?: SelectedFrame) {
    move(time)
    held.current = measure && available ? { time, keyframe } : undefined
    show(undefined)
    if (!available) return false
    const frame = getFrame?.(), host = frame?.contentWindow
    if (!host || !canWriteFrame(frame)) {
      clear()
      report('画面正在同步或已经改变，请等待更新或重新选择。')
      return false
    }
    const init = session.current?.host !== host || session.current.keyframe !== keyframe
    if (init) {
      clear()
      session.current = { frame, host, session: ++sequence, keyframe }
    }
    session.current!.measuring = held.current?.time
    host.postMessage({ type: 'glx.edit.timeline', session: session.current!.session, time, measure,
      tracks: init ? tracks.map(({ id, name, path, imageIndex, frames, kind, duration, delay, previewDelay, direction, easing, fill, iterations }) => {
        // A WAAPI keyframe uses effect progress, not elapsed time. Bypass
        // effect easing only while editing the explicitly selected frame.
        if (keyframe && id === keyframe.id && direction === keyframe.direction && easing === keyframe.easing &&
          duration !== undefined && keyframe.laps <= (iterations ?? 1) &&
          time === (delay ?? previewDelay ?? 0) + keyframe.laps * duration) {
          if (kind === 'waapi') easing = 'linear'
          if (keyframe.hold) {
            iterations = keyframe.laps
            fill = 'both'
          }
        }
        return { name, path, imageIndex, frames, kind, duration, delay: delay ?? previewDelay, direction, easing, fill, iterations }
      }) : undefined }, '*')
    return true
  }
  // A source edit can patch CSS in place or replace the entire script frame.
  // Keep the playhead and resample only after the new projection is writable.
  useLayoutEffect(() => {
    run(false)
    show(undefined)
    if (!available || held.current === undefined) return clear
    const host = getFrame?.()?.parentElement
    const observer = new MutationObserver(restore)
    function restore() {
      const frame = getFrame?.()
      if (!frame || !canWriteFrame(frame) || held.current === undefined) return
      observer.disconnect()
      sample(held.current.time, true, held.current.keyframe)
    }
    if (host) observer.observe(host, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['data-awaiting', 'data-syncing', 'data-stale'] })
    restore()
    return () => { observer.disconnect(); clear() }
  }, [tracks])
  function play() {
    pause()
    const start = performance.now(), offset = position >= end ? 0 : position
    if (!sample(offset)) return
    run(true)
    const tick = (now: number) => {
      const time = Math.min(end, offset + Math.max(0, now - start) / 1000)
      if (sample(time, time === end) && time < end) raf.current = requestAnimationFrame(tick)
      else pause()
    }
    raf.current = requestAnimationFrame(tick)
  }
  function seek({ time, keyframe }: TimelinePosition) { pause(); sample(time, true, keyframe) }
  function place(stop: TimelinePosition) {
    if (held.current === undefined) return move(stop.time)
    held.current = stop
    const frame = getFrame?.()
    if (frame && canWriteFrame(frame)) seek(stop)
    else move(stop.time)
  }
  return { available, running, position, play, still, pause() { seek({ time: position }) }, place, seek,
    stop(reset = true) { pause(); clear(); held.current = undefined; show(undefined); if (reset) move(0) } }
}
