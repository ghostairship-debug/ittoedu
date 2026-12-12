// @vitest-environment node
import { expect, it } from 'vitest'
import { zipSync } from 'fflate'
import { archiveStory, emptyStory, moveShot, openStoryArchive, storyPrompt, storyTime, storyTimeline, validateStory, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'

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
