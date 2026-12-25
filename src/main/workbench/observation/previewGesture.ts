import { setTimeout as delay } from 'node:timers/promises'
import type { ViewGesture } from '../../../shared/workbench/viewObservation'
import type { HtmlActionCapture } from './HtmlActionDesktopPort'

type Point = { x: number; y: number }
export type GestureEvidence = {
  startedAt: number
  durationMs: number
  frames: { atMs: number; capture: HtmlActionCapture }[]
  during?: { atMs: number; text: string[] }
}

function keyEvent(code: string) {
  const keys: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
    Enter: 13, Escape: 27, Space: 32 }
  const key = code === 'Space' ? ' ' : code.startsWith('Key') || code.startsWith('Digit') ? code.slice(-1).toLowerCase() : code
  return { key, code, windowsVirtualKeyCode: keys[code] ?? key.toUpperCase().charCodeAt(0) }
}

// The desktop port has already checked the target, frame and viewport. Keep
// press and release in this one operation. Never wait on a screenshot to lift.
export async function runPreviewGesture(gesture: ViewGesture, signal: AbortSignal, port: {
  check(): void
  send(method: string, params: Record<string, unknown>): Promise<unknown>
  capture?(): Promise<HtmlActionCapture>
  sample?(): Promise<string[]>
}): Promise<GestureEvidence> {
  const frames: GestureEvidence['frames'] = []
  const key = gesture.action === 'holdKey' ? keyEvent(gesture.code) : undefined
  const path = gesture.action === 'drag' ? gesture.path : []
  const touch = gesture.action === 'drag' && gesture.pointer === 'touch'
  let point: Point | undefined = path[0]
  function dispatch(phase: 'start' | 'move' | 'end' | 'cancel') {
    if (key) return port.send('Input.dispatchKeyEvent', { ...key, type: phase === 'start' ? 'keyDown' : 'keyUp' })
    if (touch) return port.send('Input.dispatchTouchEvent', {
      type: { start: 'touchStart', move: 'touchMove', end: 'touchEnd', cancel: 'touchCancel' }[phase],
      touchPoints: phase === 'start' || phase === 'move' ? [{ ...point, id: 1 }] : [],
    })
    return port.send('Input.dispatchMouseEvent', {
      type: phase === 'start' ? 'mousePressed' : phase === 'move' ? 'mouseMoved' : 'mouseReleased',
      ...point, button: 'left', buttons: phase === 'start' || phase === 'move' ? 1 : 0, clickCount: 1,
    })
  }
  const check = () => { signal.throwIfAborted(); port.check() }
  check()
  if (!key && !touch) await port.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  const start = await port.capture?.().catch(() => undefined)
  check()
  const startedAt = performance.now()
  if (start) frames.push({ atMs: 0, capture: start })
  const elapsed = () => Math.round(performance.now() - startedAt)
  let sampled = false
  let during: GestureEvidence['during']
  let mid: Promise<void> | undefined
  let releasedAt = 0
  try {
    await dispatch('start')
    const interval = key ? 50 : 16
    while (true) {
      check()
      const ms = elapsed()
      if (ms >= gesture.durationMs) break
      if (!sampled && (port.capture || port.sample) && ms >= gesture.durationMs / 2) {
        sampled = true
        // Only count a sample that returned during the press. Read-only sampling
        // cannot delay release or manufacture a result after the key is up.
        void port.sample?.().then(text => {
          const atMs = elapsed()
          if (!releasedAt && text.length) during = { atMs, text }
        }).catch(() => undefined)
        mid = port.capture?.().then(capture => {
          const atMs = elapsed()
          if (!releasedAt) frames.push({ atMs, capture })
        }).catch(() => undefined)
      }
      // Advance by elapsed time, not a fixed number of IPC round trips.
      const next = !sampled && (port.capture || port.sample) && ms < gesture.durationMs / 2 ? gesture.durationMs / 2 : gesture.durationMs
      await delay(Math.min(interval, next - ms), undefined, { signal })
      check()
      if (!key) {
        const progress = (path.length - 1) * Math.min(1, elapsed() / gesture.durationMs)
        const index = Math.min(path.length - 2, Math.floor(progress))
        const from = path[index]!, to = path[index + 1]!, fraction = progress - index
        point = { x: from.x + fraction * (to.x - from.x), y: from.y + fraction * (to.y - from.y) }
        await dispatch('move')
      }
    }
    if (!key && (point?.x !== path.at(-1)?.x || point?.y !== path.at(-1)?.y)) {
      point = path.at(-1)
      await dispatch('move')
    }
    check()
    releasedAt = elapsed()
  } finally {
    await dispatch(releasedAt ? 'end' : 'cancel')
  }
  await mid
  return { durationMs: releasedAt, startedAt, frames, ...(during && { during }) }
}
