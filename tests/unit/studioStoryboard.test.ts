// @vitest-environment node
import { expect, it } from 'vitest'
import { zipSync } from 'fflate'
import { archiveStory, emptyStory, moveShot, openStoryArchive, sourceAt, storyPrompt, storyTime, storyTimeline, validateStory, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { applyStoryboard, applyTimeline, boardFacts, resolveClip, resolveTimeline, storyboardProposal, timelineSummary } from '../../src/renderer/workbench/studio/storyboardAi'
import { studioChanges } from '../../src/renderer/workbench/studio/studioProposal'
import { captionAt, writeVtt } from '../../src/renderer/workbench/studio/storyboardCaptions'

function project() {
  const value = emptyStory()
  const shot: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '晨光.webm', mime: 'video/webm',
    duration: 8.25, start: 1.1, end: 3.2, caption: '城市苏醒', fit: 'cover', muted: false }
  value.story.shots = [shot, { ...shot, id: crypto.randomUUID(), start: 3.2, end: 8.25, caption: '清晨车流' }]
  value.media.set(shot.asset, new Blob([new Uint8Array([1, 4, 8])], { type: shot.mime }))
  return value
}

it('reuses numbered project media without copying timing or captions from the donor', async () => {
  const { story, media } = project()
  const [first, second] = story.shots
  const other = { ...first, asset: crypto.randomUUID(), id: crypto.randomUUID(), name: '傍晚.mp4',
    mime: 'video/mp4' as const, duration: 4, caption: '落日', muted: true, end: 2.5 }
  story.shots.push(other)
  media.set(other.asset, new Blob(['clip'], { type: other.mime }))
  const input = boardFacts(story)
  expect(input).not.toContain(other.asset)
  expect(storyPrompt(story).match(/素材号 \d+/g)).toEqual(['素材号 1', '素材号 1', '素材号 2'])
  expect(JSON.parse(input.split('\n').at(-1)!).rows.map((r: number[]) => r[1])).toEqual([1, 1, 2])
  const target = storyboardProposal(story, 'timeline:test')
  const edit = (id: number, source: number, seconds?: number, current = target) =>
    studioChanges(JSON.stringify({ changes: [{ id, patch: { source, seconds } }] }), target, current)
  const changes = edit(1, 2)
  expect(timelineSummary(story.shots, changes)).toContain('第 1 镜改用「傍晚.mp4」')
  const next = applyStoryboard(story, changes)
  const reopened = openStoryArchive(await archiveStory({ story: next, media }))
  expect(reopened.story.shots).toEqual([{ ...first, asset: other.asset, name: other.name, mime: other.mime, duration: 4 }, second, other])
  expect(reopened.media.size).toBe(2)
  expect(() => edit(2, 2)).toThrow(/时间区间/)
  expect(applyStoryboard(story, edit(2, 2, .5)).shots[1].end).toBe(3.7)
  expect(() => edit(1, 3)).toThrow(/素材号/)
  const moved = storyboardProposal({ ...story, shots: [other, first, second] }, 'timeline:test')
  expect(() => edit(1, 2, undefined, moved)).toThrow(/原选区/)
  const still = { ...other, mime: 'image/png' as const, start: 0, duration: null }
  const mixed = storyboardProposal({ ...story, shots: [first, still] }, 'timeline:test')
  expect(() => studioChanges('{"changes":[{"id":1,"patch":{"source":2}}]}', mixed, mixed)).toThrow(/同类型/)
})

it('retains timed subtitles on replacement and redistributes a kept total if the replacement is shorter', () => {
  const { story } = project()
  const [first, other] = story.shots
  Object.assign(first, { start: 0, end: 7 })
  Object.assign(other, { start: 0, end: 1, asset: crypto.randomUUID(), duration: 4 })
  function edit(patch: object, intent?: object) {
    const target = storyboardProposal(story, 'timeline:test')
    return applyStoryboard(story, studioChanges(JSON.stringify({ changes: [{ id: 1, patch }], intent }), target, target))
  }
  expect(edit({ source: 2 }, { totalSeconds: 'keep' }).shots.map(s => s.end)).toEqual([4, 4])
  Object.assign(first, { start: 5, end: 8, rate: 1.5, cues: [{ start: 5.3, end: 6.5, text: '花开' }] })
  const cut = edit({ source: 2, start: 0 })
  expect(captionAt(cut.shots[0], .4)).toContain('花开')
  expect(writeVtt(cut)).toContain('00:00:00.200 --> 00:00:01.000\n花开')
})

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

it('assigns beats in playback order, excluding fixed shots even when the new order is reversed', () => {
  const { story } = project()
  story.shots.push({ ...story.shots[0], id: crypto.randomUUID(), start: 0, end: 1 })
  const target = storyboardProposal(story, 'timeline:test')
  const edit = (beats: number[]) => studioChanges(JSON.stringify({
    intent: { order: [3, 1, 2], totalSeconds: 6.1, keep: [1], beats },
  }), target, target)
  const { shots } = applyStoryboard(story, edit([3, 1]))
  expect(shots.map(s => s.id)).toEqual([2, 0, 1].map(i => story.shots[i].id))
  expect(shots[1]).toEqual(story.shots[0])
  expect(shots[0].end).toBe(3)
  expect(shots[2].end).toBe(4.2)
  expect(() => edit([1, 2, 3])).toThrow('未固定')
  const withDurations = (seconds: number) => studioChanges(JSON.stringify({
    changes: [{ id: 2, patch: { seconds: 1, caption: '收尾' } }, { id: 3, patch: { seconds } }],
    intent: { order: [3, 1, 2], totalSeconds: 6.1, keep: [1], beats: [3, 1] },
  }), target, target)
  expect(applyStoryboard(story, withDurations(3)).shots).toEqual([shots[0], shots[1], { ...shots[2], caption: '收尾' }])
  expect(() => withDurations(2.9)).toThrow('不一致')
})

it('checks the new out-point after aligning a clip moved near the end of its source', () => {
  const { story } = project()
  const target = storyboardProposal(story, 'timeline:test')
  const edit = (at: number) => studioChanges(JSON.stringify({
    changes: [{ id: 2, patch: { start: 6 } }], intent: { align: [{ at, trim: 2 }] },
  }), target, target)
  expect(applyStoryboard(story, edit(4.1)).shots[1]).toMatchObject({ start: 6, end: 8 })
  expect(() => edit(4.5)).toThrow('无效')
})

it('aligns cuts by original shot after reorder and rate changes without moving other source ranges', () => {
  const { story } = project()
  story.shots.push({ ...story.shots[0], id: crypto.randomUUID(), start: 0, end: 2 })
  const target = storyboardProposal(story, 'timeline:test')
  const edit = (trim: number | number[], at: number, keep?: number[]) => studioChanges(JSON.stringify({
    changes: [{ id: 3, patch: { rate: 2 } }, { id: 2, patch: { start: 1 } }],
    intent: { order: [3, 1, 2], keep, align: [{ at: 5, trim: 2 }, { before: 2, at, trim }] },
  }), target, target)
  const { shots } = applyStoryboard(story, edit(1, 2.8))
  expect(edit([1], 2.8)).toEqual(edit(1, 2.8))
  expect(() => edit([1, 3], 2.8)).toThrow('核对')
  expect(shots.map(s => [s.start, s.end])).toEqual([[0, 2], [1.1, 2.9], [1, 3.2]])
  expect(storyTimeline(shots).map(({ end }) => end)).toEqual([1, 2.8, 5])
  expect(() => edit(2, 2.8)).toThrow('对齐点')
  expect(() => edit(1, 2.8, [1])).toThrow('不一致')
  expect(() => edit(1, 20)).toThrow()
})

it('preserves full source intervals at fractional playback times when locking or reordering shots', () => {
  const { story } = project()
  story.shots = story.shots.map(shot => ({ ...shot, start: 0, end: 4, rate: 1.5, duration: 4 }))
  const target = storyboardProposal(story, 'timeline:test')
  const edit = (intent: object, changes?: unknown[]) => applyStoryboard(story, studioChanges(JSON.stringify({ intent, changes }), target, target))
  expect(edit({ ratio: '9:16', keep: 'all' })).toEqual({ ...story, ratio: '9:16' })
  expect(edit({ order: [2, 1], totalSeconds: 'keep' }).shots).toEqual([...story.shots].reverse())
  const slower = edit({ keep: 'all' }, [{ id: 2, patch: { rate: 0.75 } }])
  expect(slower.shots[1].end).toBe(2)
  expect(() => edit({ keep: 'all' }, [{ id: 2, patch: { rate: 2 } }])).toThrow('无效')
})

it('applies only valid fields when a model includes a prose note and never executes the note', () => {
  const { story } = project()
  const target = storyboardProposal(story, 'timeline:test')
  const notices: string[] = []
  const reply = { changes: [{ id: 1, patch: { caption: '早安' } }], intent: '调整为竖屏' }
  const updated = applyStoryboard(story, studioChanges(JSON.stringify(reply), target, target, m => notices.push(m)))
  expect(notices[0]).toContain('调整为竖屏')
  expect(updated.ratio).toBe(story.ratio)
  expect(updated.shots[0]).toEqual({ ...story.shots[0], caption: '早安' })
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
