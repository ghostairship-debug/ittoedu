// @vitest-environment node
import { expect, it } from 'vitest'
import { zipSync } from 'fflate'
import { archiveStory, emptyStory, moveShot, openStoryArchive, sourceAt, storyPrompt, storyTime, storyTimeline, validateStory, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { applyTimeline, resolveClip, resolveTimeline, timelineSummary } from '../../src/renderer/workbench/studio/storyboardAi'

function project() {
  const value = emptyStory()
  const shot: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '晨光.webm', mime: 'video/webm',
    duration: 8.25, start: 1.1, end: 3.2, caption: '城市苏醒', fit: 'cover', muted: false }
  value.story.shots = [shot, { ...shot, id: crypto.randomUUID(), start: 3.2, end: 8.25, caption: '清晨车流' }]
  value.media.set(shot.asset, new Blob([new Uint8Array([1, 4, 8])], { type: shot.mime }))
  return value
}

it('persists one embedded source across splits, trims and reordered shots, without local paths in the AI draft', async () => {
  const source = project()
  const restored = openStoryArchive(await archiveStory(source))
  expect(restored.story).toEqual(source.story)
  expect(restored.media.size).toBe(1)
  expect([...new Uint8Array(await [...restored.media.values()][0].arrayBuffer())]).toEqual([1, 4, 8])
  const shots = moveShot(restored.story.shots, 0, 1)
  expect(shots[0].caption).toBe('清晨车流')
  expect(restored.story.shots[0].caption).toBe('城市苏醒')
  const rows = storyTimeline(shots)
  expect(rows[1].start).toBeCloseTo(5.05)
  expect(rows[1].end).toBeCloseTo(7.15)
  expect(storyTime(59.999)).toEqual('01:00.00')
  expect(storyPrompt({ ...restored.story, shots })).toContain('00:05.05–00:07.15')
  expect(storyPrompt(restored.story)).not.toContain(shots[0].asset)
  expect(storyPrompt(restored.story)).not.toMatch(/请按|优化镜头|保持总时长/)
})

it('computes video out points from the chosen in point and respects real source bounds', () => {
  const shots = project().story.shots
  const [first] = shots
  expect(resolveClip(first, [{ id: first.id, patch: { start: 2.1 } }], { seconds: 4.4 }))
    .toEqual([{ id: first.id, patch: { start: 2.1, end: 6.5 } }])
  expect(() => resolveClip(first, [], { seconds: 8 })).toThrow('超过')
  expect(() => resolveTimeline(shots, [], { totalSeconds: 13 })).toThrow('目标总时长')
  expect(() => resolveTimeline(shots, [], { order: [1, 1] })).toThrow('编号')
  expect(() => resolveTimeline(shots, [{ id: first.id, patch: { seconds: 8 } }], { totalSeconds: 9 })).toThrow('超出')
  expect(() => resolveTimeline(shots, [], { totalSeconds: 0.15 })).toThrow('目标总时长')
})

it('keeps declared lengths fixed, redistributes around video limits, and rounds the full timeline only once', () => {
  const shots = project().story.shots
  const [first, second] = shots
  const still: StoryShot = { ...first, mime: 'image/png', id: crypto.randomUUID(), duration: null, start: 0, end: 3 }
  const all = [...shots, still]
  const apply = (intent: object) => applyTimeline(all, resolveTimeline(all, [], intent))
  const changes = resolveTimeline(all, [{ id: first.id, patch: { seconds: 2 } }],
    { order: [3, 2, 1], totalSeconds: 10, weights: [1, 10, 1] })
  const arranged = applyTimeline(all, changes)
  expect(timelineSummary(all, changes)).toContain('第 2 镜已到原片末尾')
  expect(arranged.map(x => x.id)).toEqual([still.id, second.id, first.id])
  expect(arranged[1]).toEqual(second)
  expect(arranged[0].end).toBeCloseTo(2.95)
  expect(arranged[2]).toEqual({ ...first, end: 3.1 })
  const even = apply({ weights: [1, 1, 1], totalSeconds: 1 })
  expect(storyTimeline(even).at(-1)?.end).toBeCloseTo(1, 8)
  expect(even[0].end).toBe(1.434)
  const retained = apply({ weights: [10, 0.001, 1], totalSeconds: 'keep' })
  expect(retained[1].end).toBe(3.3)
  expect(retained[0].end).toBe(first.duration)
  expect(storyTimeline(retained).at(-1)?.end).toBeCloseTo(10.15, 8)
})

it('rejects invalid durations, malformed links and foreign ZIP entries before replacing the current project', () => {
  const value = project()
  const [first, second] = value.story.shots
  expect(() => validateStory({ ...value.story, shots: [first, first] }, value.media)).toThrow()
  expect(() => validateStory({ ...value.story, shots: [{ ...second, end: 12 }] }, value.media)).toThrow()
  expect(() => validateStory({ ...value.story, shots: [{ ...first, start: -2 }] }, value.media)).toThrow()
  expect(() => validateStory({ ...value.story, shots: [{ ...first, asset: 'https://example.org/' }] }, value.media)).toThrow()
  expect(() => validateStory(value.story, new Map())).toThrow()
  expect(() => openStoryArchive(zipSync({ '../story.json': new Uint8Array() }))).toThrow()
  expect(validateStory({ ...value.story, shots: [] }, value.media).media.size).toBe(0)
})

it('keeps source cuts and captions when retiming and converts AI playback seconds back to source seconds', async () => {
  const value = project()
  const [first, second] = value.story.shots
  const changes = resolveTimeline(value.story.shots, [
    { id: first.id, patch: { rate: 2 } }, { id: second.id, patch: { rate: .5 } },
  ], { order: [2, 1] })
  value.story.shots = applyTimeline(value.story.shots, changes)
  const { story, media } = openStoryArchive(await archiveStory(value))
  expect(media.size).toBe(1)
  expect(story.shots).toEqual([{ ...second, rate: .5 }, { ...first, rate: 2 }])
  const [slow, fast] = story.shots
  expect(storyTimeline(story.shots).at(-1)?.end).toBeCloseTo(11.15)
  expect(sourceAt(fast, .5)).toBeCloseTo(2.1)
  expect(storyPrompt(story)).toContain('00:03.20–00:08.25 ×0.5')
  expect(resolveClip(fast, [], { seconds: 2 })[0].patch.end).toBe(5.1)
  expect(() => resolveClip(fast, [], { seconds: 4 })).toThrow('超过')
  const resized = applyTimeline(story.shots, resolveTimeline(story.shots, [], { totalSeconds: 12, weights: [1, 1] }))
  expect(resized[1].end).toBe(fast.duration)
  expect(resized[0].start).toBe(slow.start)
  expect(storyTimeline(resized).at(-1)?.end).toBeCloseTo(12, 8)
  expect(() => applyTimeline([fast], [{ id: fast.id, patch: { rate: 0 } }])).toThrow('倍速')
})
