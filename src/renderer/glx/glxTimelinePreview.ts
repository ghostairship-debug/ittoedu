import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { GlxMotionTrack } from '../../shared/html/v2/glxMotionTypes'

let sequence = 0
type Sample = { host: Window; session: number }
export type TimelineSample = { name?: string } & Pick<GlxMotionTrack, 'path' | 'imageIndex' | 'frames' | 'kind' | 'duration' | 'delay' |
  'direction' | 'easing' | 'fill' | 'iterations' | 'previewDelay'>

/** A single, author-only preview. Keep the visual tracks in the frame while
 * scrubbing instead of cloning the source and its event handlers. */
export function useTimelinePreview(tracks: TimelineSample[], getFrame: (() => HTMLIFrameElement | null | undefined) | undefined,
  end: number, report: (message: string) => void) {
  const session = useRef<Sample | undefined>(undefined)
  const raf = useRef(0)
  const [position, move] = useState(0)
  const [running, run] = useState(false)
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
  useLayoutEffect(() => {
    run(false)
    return clear
  }, [tracks])
  useEffect(() => {
    function failed(event: MessageEvent) {
      const active = session.current
      if (active && event.source === active.host && event.data?.type === 'glx.edit.timelineError' && event.data.session === active.session) {
        pause()
        clear()
        report('这组画面或属性无法单独预演。请选单轨或在作品中试运行。')
      }
    }
    window.addEventListener('message', failed)
    return () => window.removeEventListener('message', failed)
  }, [report])
  const available = !!getFrame && tracks.length > 0 && tracks.every(track => track.duration !== undefined && (track.delay ?? track.previewDelay) !== undefined &&
    track.frames.length > 0 && track.path.length > 0)
  function sample(time: number) {
    move(time)
    if (!available) return false
    const frame = getFrame?.(), host = frame?.contentWindow
    if (!host || !frame.isConnected || frame.closest('[hidden],[data-awaiting=true]') || frame.dataset.stale || frame.dataset.syncing) {
      clear()
      report('画面正在同步或已经改变，请等待更新或重新选择。')
      return false
    }
    const init = session.current?.host !== host
    if (init) {
      clear()
      session.current = { host, session: ++sequence }
    }
    host.postMessage({ type: 'glx.edit.timeline', session: session.current!.session, time,
      tracks: init ? tracks.map(({ name, path, imageIndex, frames, kind, duration, delay, previewDelay, direction, easing, fill, iterations }) =>
        ({ name, path, imageIndex, frames, kind, duration, delay: delay ?? previewDelay, direction, easing, fill, iterations })) : undefined }, '*')
    return true
  }
  function play() {
    pause()
    const start = performance.now(), offset = position >= end ? 0 : position
    if (!sample(offset)) return
    run(true)
    const tick = (now: number) => {
      const time = Math.min(end, offset + Math.max(0, now - start) / 1000)
      if (sample(time) && time < end) raf.current = requestAnimationFrame(tick)
      else pause()
    }
    raf.current = requestAnimationFrame(tick)
  }
  return { available, running, position, play, pause, place: move,
    seek(time: number) { pause(); sample(time) },
    stop(reset = true) { pause(); clear(); if (reset) move(0) } }
}
