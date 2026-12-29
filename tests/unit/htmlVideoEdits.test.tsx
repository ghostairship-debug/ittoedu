import { expect, it } from 'vitest'
import { editSegments, videoRows } from '../../src/renderer/documentFiles/html/HtmlVideoEdits'
import { videoTimelineSchema, type VideoTimeline } from '../../src/shared/html/videoTimeline'

const source = { name: '补充.webm', duration: 4, src: 'data:video/webm;base64,QQ==' }
const clip = { start: 10, end: 18, rate: 2, volume: .6, muted: false }
const mark = { start: 5, end: 6, text: '这里', x: 75, y: 30, color: '#c00000', size: 24 }
const original: VideoTimeline = {
  segments: [clip, { ...clip, start: 0, end: 4, rate: 1 }],
  captions: [{ start: 2, end: 7, text: '连续解说' }],
  annotations: [mark],
}

it('在成片时间分割变速片段，保持原片时间和跨切点的字幕', () => {
  const cut = editSegments(original, { type: 'split', at: 3 })
  expect(cut.segments).toEqual([{ ...clip, end: 16 }, { ...clip, start: 16 }, original.segments[1]])
  expect(videoRows(cut).map(r => [r.start, r.end])).toEqual([[0, 3], [3, 4], [4, 8]])
  expect(cut.captions).toEqual(original.captions)
  const faster = editSegments(cut, { type: 'patch', index: 1, patch: { rate: 4 } })
  expect(faster.captions).toEqual([{ start: 2, end: 6.5, text: '连续解说' }])
  expect(faster.annotations).toEqual([{ ...mark, start: 4.5, end: 5.5 }])
  expect(original.segments).toHaveLength(2)
  expect(original.captions[0].end).toBe(7)
})

it('调整原片入点、出点与删除后，字幕和标注跟随保留下来的画面', () => {
  const trimmed = editSegments(original, { type: 'patch', index: 0, patch: { start: 15, end: 17 } })
  expect(trimmed.captions).toEqual([{ start: 0, end: 4, text: '连续解说' }])
  expect(trimmed.annotations).toEqual([{ ...mark, start: 2, end: 3 }])
  const deleted = editSegments(trimmed, { type: 'delete', index: 1 })
  expect(deleted.annotations).toEqual([])
  expect(deleted.captions).toEqual([{ start: 0, end: 1, text: '连续解说' }])
  expect(editSegments(deleted, { type: 'delete', index: 0 })).toBe(deleted)
})

it('移动拆开原本相邻的画面，复制时只有对应片段的内容出现两次', () => {
  const moved = editSegments(original, { type: 'move', index: 1, to: 0 })
  expect(moved.captions).toEqual([{ start: 0, end: 3, text: '连续解说' }, { start: 6, end: 8, text: '连续解说' }])
  const duplicate = editSegments(moved, { type: 'duplicate', index: 0 })
  expect(duplicate.annotations).toEqual([{ ...mark, start: 1, end: 2 }, mark])
  const quiet = editSegments(duplicate, { type: 'patch', index: 0, patch: { muted: true, volume: 0 } })
  expect(quiet.segments[1].muted).toBe(false)
  expect(quiet.captions).toBe(duplicate.captions)
})

it('拼接外部视频后仅在最后一个引用删除时移除源数据', () => {
  const appended = editSegments(original, { type: 'append', id: 'extra', source })
  expect(appended.segments[2]).toEqual({ source: 'extra', start: 0, end: 4, rate: 1, muted: false, volume: 1 })
  const split = editSegments(appended, { type: 'split', at: 10 })
  const half = editSegments(split, { type: 'delete', index: 2 })
  expect(videoTimelineSchema.parse(half).sources?.extra).toEqual(source)
  expect(editSegments(half, { type: 'delete', index: 2 })).toEqual(original)
  expect(editSegments(appended, { type: 'append', id: 'extra', source })).toBe(appended)
  expect(editSegments(appended, { type: 'patch', index: 2, patch: { end: 5 } })).toBe(appended)
})

it('无效操作返回原时间轴', () => {
  expect(editSegments(original, { type: 'split', at: 3.99 })).toBe(original)
  expect(editSegments(original, { type: 'split', at: 4 })).toBe(original)
  expect(editSegments(original, { type: 'patch', index: 0, patch: { rate: 0 } })).toBe(original)
  expect(editSegments(original, { type: 'move', index: 0, to: 2 })).toBe(original)
})
