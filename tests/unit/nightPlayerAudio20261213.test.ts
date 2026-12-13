import { afterEach, expect, it, vi } from 'vitest'
import { createAudioData } from '../../src/components/media/data'
import { createAudioRuntimeImplementation } from '../../src/components/media/runtime'
import { AudioManager } from '../../src/player/AudioManager'
import { CourseEventBus } from '../../src/player/CourseEventBus'
import type { ComponentRuntimeContext } from '../../src/shared/contracts/component-platform'

afterEach(() => vi.restoreAllMocks())

async function controls() {
  const manager = new AudioManager({}, id => id, new CourseEventBus())
  const active = new WeakSet<HTMLMediaElement>()
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) { return !active.has(this) })
  const plays = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    active.add(this); this.dispatchEvent(new Event('play'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (active.delete(this)) this.dispatchEvent(new Event('pause'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  const cleanup: Array<() => void> = []
  async function mount(id: string) {
    const root = document.createElement('div')
    const scope: ComponentRuntimeContext['scope'] = {
      runScopeId: 'audio', instanceId: id, generation: 1, signal: new AbortController().signal, isActive: () => true,
      cleanup: fn => { cleanup.push(fn) }, target: () => null,
      state: { get: () => undefined, set() {}, subscribe: () => () => {} },
      events: { emit() {}, subscribe: () => () => {} },
    }
    await createAudioRuntimeImplementation({ audioManager: manager, resolveAssetUrl: key => key, isPlaying: () => true })
      .mount({ instance: { id, definitionId: 'audio', data: { ...createAudioData(id), endTime: 8 } }, root, scope })
    return root.querySelector('audio')!
  }
  return { manager, plays, first: await mount('first'), second: await mount('second'),
    dispose() { cleanup.forEach(fn => fn()); manager.destroy() } }
}

const all = { kind: 'all' } as const

it('continues a paused audio control without starting untouched or already playing controls', async () => {
  const { manager, first, second, plays, dispose } = await controls()
  try {
    await first.play()
    first.currentTime = 3
    manager.execute({ type: 'audio.pause', target: all })
    manager.execute({ type: 'audio.resume', target: all })
    expect(first.paused).toBe(false)
    expect(first.currentTime).toBe(3)
    expect(second.paused).toBe(true)
    await Promise.resolve()
    manager.resume(all)
    expect(plays).toHaveBeenCalledTimes(2)
  } finally { dispose() }
})

it('continues manual pauses but leaves stopped, naturally ended and trimmed controls silent until play', async () => {
  const { manager, first, second, dispose } = await controls()
  try {
    await first.play()
    first.pause()
    await second.play()
    manager.stop({ kind: 'sound', soundId: 'second' })
    manager.resume(all)
    expect(first.paused).toBe(false)
    expect(second.paused).toBe(true)
    await Promise.resolve()
    first.currentTime = 8
    first.dispatchEvent(new Event('timeupdate'))
    await second.play()
    second.pause()
    second.dispatchEvent(new Event('ended'))
    manager.pause(all)
    manager.resume(all)
    expect(first.paused).toBe(true)
    expect(second.paused).toBe(true)
    expect(manager.play('first')).toBe(true)
    expect(first.paused).toBe(false)
  } finally { dispose() }
})
