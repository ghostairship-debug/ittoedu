// @vitest-environment node
import { setImmediate as nextTurn } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { runPreviewGesture } from '../../src/main/workbench/observation/previewGesture'

const pair = { action: 'holdKey', code: 'ArrowRight', withKey: 'Space', durationMs: 200 } as const

function gate() {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { open, wait }
}

it('sends the native Enter character exactly once on press and none on release', async () => {
  const events: unknown[] = []
  await runPreviewGesture({ action: 'holdKey', code: 'Enter', durationMs: 1 }, new AbortController().signal, {
    check() {},
    async send(method, event) { events.push([method, event.type, event.key, event.text]) },
  })
  expect(events).toEqual([
    ['Input.dispatchKeyEvent', 'keyDown', 'Enter', '\r'],
    ['Input.dispatchKeyEvent', 'keyUp', 'Enter', undefined],
  ])
})

it.each([false, true])('finishes the gesture without waiting for an unusable late frame (late=%s)', async late => {
  const capture = gate(), released = gate()
  let count = 0, complete = false
  const run = runPreviewGesture(pair, new AbortController().signal, {
    check() {},
    async send(_, event) {
      if (event.type === 'keyUp' && event.code === pair.code) released.open()
    },
    async capture() {
      const index = ++count
      if (late && index === 2) await capture.wait
      return { width: 32, height: 32, png: Uint8Array.of(index) }
    },
  }).then(result => { complete = true; return result })
  await released.wait
  await nextTurn()
  const finishedOnRelease = complete
  capture.open()
  const result = await run
  expect(finishedOnRelease).toBe(true)
  expect(count).toBe(2)
  expect(result.frames.map(f => f.capture.png[0])).toEqual(late ? [1] : [1, 2])
  if (!late) {
    expect(result.frames[1]!.atMs).toBeGreaterThanOrEqual(pair.durationMs / 2)
    expect(result.frames[1]!.atMs).toBeLessThan(result.durationMs)
  }
})

it.each(['keyboard', 'touch'] as const)('releases %s on blur even with unacknowledged input', async kind => {
  const response = gate(), blurred = gate(), stop = new AbortController()
  const events: string[] = []
  const gesture = kind === 'keyboard' ? pair : { action: 'drag' as const, pointer: 'touch' as const,
    durationMs: 200, path: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }
  const run = runPreviewGesture(gesture, stop.signal, {
    check() {},
    async send(_, event) {
      events.push(String(event.type) + (event.code ? ':' + String(event.code) : ''))
      if (events.length === 2) {
        stop.abort(new Error('blur'))
        blurred.open()
        await response.wait
      }
    },
  }).catch(error => error)
  await blurred.wait
  await nextTurn()
  const beforeReply = [...events]
  response.open()
  expect(await run).toMatchObject({ message: 'blur' })
  expect(beforeReply).toEqual(kind === 'keyboard' ?
    ['keyDown:ArrowRight', 'keyDown:Space', 'keyUp:Space', 'keyUp:ArrowRight'] :
    ['touchStart', 'touchMove', 'touchCancel'])
  expect(events).toEqual(beforeReply)
})

it('issues both key releases before the second key acknowledges its release', async () => {
  const response = gate(), lifting = gate(), stop = new AbortController()
  const releases: unknown[] = []
  const run = runPreviewGesture(pair, stop.signal, {
    check() {},
    async send(_, event) {
      if (event.type === 'keyDown' && event.code === pair.withKey) stop.abort()
      if (event.type !== 'keyUp') return
      releases.push(event.code)
      if (event.code === pair.withKey) {
        lifting.open()
        await response.wait
      }
    },
  }).catch(error => error)
  await lifting.wait
  await nextTurn()
  const beforeReply = [...releases]
  response.open()
  expect(await run).toMatchObject({ name: 'AbortError' })
  expect(beforeReply).toEqual([pair.withKey, pair.code])
  expect(releases).toEqual(beforeReply)
})
