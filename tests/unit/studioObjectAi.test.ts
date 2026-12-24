import { expect, it } from 'vitest'
import { studioChanges } from '../../src/renderer/workbench/studio/StudioObjectAi'
import { shotSeconds, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { applyTimeline, resolveTimeline, timelineItem } from '../../src/renderer/workbench/studio/storyboardAi'

const item = { id: 'a', label: '标题', values: { text: '手工初稿', x: 20 } }
const sent = { scope: 'design:alpha', items: [item] }
const response = (patch: object) => JSON.stringify({ changes: [{ id: 'a', patch }] })

it('preserves later manual edits to other fields while rejecting a stale target or value', () => {
  const moved = { ...sent, items: [{ ...item, values: { ...item.values, x: 40 } }] }
  const reply = response({ text: '新标题', x: 20 })
  expect(studioChanges(reply, sent, moved)).toEqual([{ id: 'a', patch: { text: '新标题' } }])
  expect(() => studioChanges(response({ x: 30 }), sent, moved)).toThrow('已变动')
  expect(() => studioChanges(reply, sent, { ...sent, scope: 'design:beta' })).toThrow('选区')
  expect(() => studioChanges(reply, sent, { ...sent, items: [] })).toThrow('选区')
})

it('rejects ambiguous, unselected and non-editable changes before any edit is applied', () => {
  for (const id of ['a', 'unselected']) {
    const reply = JSON.stringify({ changes: [{ id: 'a', patch: { x: 12 } }, { id, patch: { text: '越界' } }] })
    expect(() => studioChanges(reply, sent, sent)).toThrow('选区')
  }
  expect(() => studioChanges(response({ text: '新标题', locked: false }), sent, sent)).toThrow('locked')
  expect(() => studioChanges(response({ x: '40' }), sent, sent)).toThrow('属性')
})

const clip: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '转场.webm', mime: 'video/webm',
  duration: 6, start: .5, end: 2.5, caption: '远景', fit: 'contain', muted: true }

function retime(patch: object, intent?: object, current = clip) {
  const selection = { scope: 'timeline:alpha', items: [timelineItem(clip, 0)] }
  const reply = JSON.stringify({ changes: [{ id: 1, patch }], intent })
  const changes = studioChanges(reply, selection, {
    scope: selection.scope, items: [timelineItem(current, 0)],
    resolve: (edits, plan) => resolveTimeline([current], edits, plan),
  })
  return applyTimeline([current], changes)[0]
}

it.each([undefined, { totalSeconds: 'keep' }])('honors an explicit unchanged playback length while changing speed (intent %j)', intent => {
  const edited = retime({ rate: 1.5, seconds: 2 }, intent, { ...clip, caption: '手改字幕' })
  expect(edited).toMatchObject({ start: .5, end: 3.5, rate: 1.5, caption: '手改字幕' })
  expect(shotSeconds(edited)).toBe(2)
})

it('keeps the original source interval for a speed-only edit and rejects a conflicting manual speed change', () => {
  expect(retime({ rate: 2 })).toEqual({ ...clip, rate: 2 })
  expect(() => retime({ rate: 2 }, undefined, { ...clip, rate: 1.5 })).toThrow('已变动')
})
