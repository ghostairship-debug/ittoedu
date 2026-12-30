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
    Home: 36, End: 35, Enter: 13, Escape: 27, Space: 32 }
  const key = code === 'Space' ? ' ' : code.startsWith('Key') || code.startsWith('Digit') ? code.slice(-1).toLowerCase() : code
  return { key, code, windowsVirtualKeyCode: keys[code] ?? key.toUpperCase().charCodeAt(0) }
}

// The desktop port has already checked the target, frame and viewport. Keep
// press and release in this one operation. Never wait on a screenshot to lift.
export async function runPreviewGesture(gesture: ViewGesture, signal: AbortSignal, port: {
  check(): void
  send(method: string, params: Record<string, unknown>): Promise<unknown>
  start?: HtmlActionCapture
  capture?(): Promise<HtmlActionCapture>
  sample?(): Promise<string[]>
}): Promise<GestureEvidence> {
  const frames: GestureEvidence['frames'] = []
  const key = gesture.action === 'holdKey' ? keyEvent(gesture.code) : undefined
  const path = gesture.action === 'drag' ? gesture.path : []
  const extraKey = gesture.action === 'holdKey' && gesture.withKey ? keyEvent(gesture.withKey) : undefined
  const extraPoint = gesture.action === 'drag' ? gesture.withTouch : undefined
  if (extraKey && extraKey.code === key?.code) throw new Error('withKey 请指定另一个键')
  if (extraPoint && gesture.action === 'drag' && gesture.pointer === 'mouse')
    throw new Error('withTouch 仅支持触摸拖动')
  const touch = gesture.action === 'drag' && (gesture.pointer === 'touch' || !!extraPoint)
  let paired = false
  let point: Point | undefined = path[0]
  // Chromium needs the carriage return on keyDown for Enter's native
  // default action, including the page's own preventDefault handling.
  const press = (event: ReturnType<typeof keyEvent>) => port.send('Input.dispatchKeyEvent',
    { ...event, type: 'keyDown', ...(event.code === 'Enter' && { text: '\r' }) })
  async function dispatch(phase: 'start' | 'move' | 'end' | 'cancel') {
    if (key) return phase === 'start' ? press(key) : port.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' })
    if (touch) return port.send('Input.dispatchTouchEvent', {
      type: { start: 'touchStart', move: 'touchMove', end: 'touchEnd', cancel: 'touchCancel' }[phase],
      touchPoints: phase === 'start' || phase === 'move'
        ? [{ ...point, id: 1 }, ...(paired && extraPoint ? [{ ...extraPoint, id: 2 }] : [])] : [],
    })
    return port.send('Input.dispatchMouseEvent', {
      type: phase === 'start' ? 'mousePressed' : phase === 'move' ? 'mouseMoved' : 'mouseReleased',
      ...point, button: 'left', buttons: phase === 'start' || phase === 'move' ? 1 : 0, clickCount: 1,
    })
  }
  const check = () => { signal.throwIfAborted(); port.check() }
  check()
  if (!key && !touch) await port.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  const start = port.start ?? await port.capture?.().catch(() => undefined)
  check()
  const startedAt = performance.now()
  if (start) frames.push({ atMs: 0, capture: start })
  const elapsed = () => Math.round(performance.now() - startedAt)
  const pairAt = (extraKey || extraPoint) ? gesture.durationMs / 2 : Infinity
  const sampleAt = gesture.durationMs * (Number.isFinite(pairAt) ? 0.75 : 0.5)
  let sampled = false
  let during: GestureEvidence['during']
  let releasedAt = 0
  // Chromium can lose the ACK for an already issued press when focus changes.
  // Interrupt the wait, not the release commands on the same input session.
  let interrupt!: () => void
  const interrupted = new Promise<never>((_, reject) => { interrupt = () => reject(signal.reason) })
  const wait = (issued: Promise<unknown>) => Promise.race([issued, interrupted])
  signal.addEventListener('abort', interrupt, { once: true })
  try {
    await wait(dispatch('start'))
    const interval = key ? 50 : 16
    while (true) {
      check()
      const ms = elapsed()
      if (ms >= gesture.durationMs) {
        if (!paired && Number.isFinite(pairAt)) throw new Error('持续时间已过，未发出第二次按下')
        break
      }
      if (!paired && ms >= pairAt) {
        paired = true
        if (extraKey) await wait(press(extraKey))
        else await wait(dispatch('start'))
        continue
      }
      if (!sampled && (port.capture || port.sample) && ms >= sampleAt) {
        sampled = true
        // Only count a sample that returned during the press. Read-only sampling
        // cannot delay release or manufacture a result after the key is up.
        void port.sample?.().then(text => {
          const atMs = elapsed()
          if (!releasedAt && text.length) during = { atMs, text }
        }).catch(() => undefined)
        void port.capture?.().then(capture => {
          const atMs = Math.round((capture.capturedAt ?? performance.now()) - startedAt)
          if (!releasedAt) frames.push({ atMs, capture })
        }).catch(() => undefined)
      }
      // Advance by elapsed time, not a fixed number of IPC round trips.
      const next = Math.min(gesture.durationMs, paired ? Infinity : pairAt,
        !sampled && (port.capture || port.sample) ? sampleAt : Infinity)
      await delay(Math.min(interval, next - ms), undefined, { signal })
      check()
      if (!key) {
        const progress = (path.length - 1) * Math.min(1, elapsed() / gesture.durationMs)
        const index = Math.min(path.length - 2, Math.floor(progress))
        const from = path[index]!, to = path[index + 1]!, fraction = progress - index
        point = { x: from.x + fraction * (to.x - from.x), y: from.y + fraction * (to.y - from.y) }
        await wait(dispatch('move'))
      }
    }
    if (!key && (point?.x !== path.at(-1)?.x || point?.y !== path.at(-1)?.y)) {
      point = path.at(-1)
      await wait(dispatch('move'))
    }
    check()
    releasedAt = elapsed()
  } finally {
    signal.removeEventListener('abort', interrupt)
    // Issue both releases in order before waiting on either response.
    const liftExtra = async () => {
      if (paired && extraKey) await port.send('Input.dispatchKeyEvent', { ...extraKey, type: 'keyUp' })
    }
    const releases = await Promise.allSettled([liftExtra(), dispatch(releasedAt ? 'end' : 'cancel')])
    for (const reply of releases) if (reply.status === 'rejected') throw reply.reason
  }
  return { durationMs: releasedAt, startedAt, frames, ...(during && { during }) }
}
