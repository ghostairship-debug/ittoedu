// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { effectiveSceneCanvas, mapSlideFrame, sharedSlideFrameMapping, unmapSlideFrame } from '@/shared/slideCanvas'
describe('per-scene canvas and shared reference frames', () => {
  it('uses one scene source and round-trips shared display edits to its original frame', () => {
    const reference = { width: 1280, height: 720 }
    const target = { width: 720, height: 1280 }
    expect(effectiveSceneCanvas({ canvas: reference }, {})).toEqual(reference)
    expect(effectiveSceneCanvas({ canvas: reference }, { canvas: target })).toEqual(target)
    const mapping = sharedSlideFrameMapping(reference, target)
    const source = { mode: 'absolute' as const, x: 80, y: 40, width: 320, height: 60 }
    const displayed = mapSlideFrame(source, mapping)
    expect(displayed).toEqual({ mode: 'absolute', x: 45, y: 460, width: 180, height: 33.75 })
    expect(unmapSlideFrame(displayed, mapping)).toEqual(source)
    expect(unmapSlideFrame({ x: displayed.x + 9 }, mapping)).toEqual({ x: 96 })
    expect(source.x).toBe(80)
  })
})
