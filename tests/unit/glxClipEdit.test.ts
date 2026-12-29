import { expect, it } from 'vitest'
import { editGlxClip, type ClipDraft } from '../../src/renderer/glx/glxClipEdit'
import { readVtt } from '../../src/renderer/workbench/studio/storyboardCaptions'

const draft: ClipDraft = { start: 1, end: 9, revision: 2, rate: 1, muted: false, volume: 1,
  edits: {}, offset: 0, loop: false, autoplay: false, controls: true, fit: 'contain' }
const input = { draft, isVideo: true, index: 0, duration: 10, captionPath: 'files/demo.vtt',
  cover: async (time: number) => 'captured:' + time }

it('applies a compound proposal to the current edit without mutating the original', async () => {
  const patch = await editGlxClip(input, { posterTime: 4, actions: [
    { type: 'split', at: 3 }, { type: 'patch', index: 1, patch: { start: 6, volume: .4, rate: 2 } },
    { type: 'move', index: 1, to: 0 },
  ], audio: { denoise: true }, addCaptions: [
    { start: 6.5, end: 8, text: '后段' }, { start: 1, end: 2.5, text: '前段' },
  ] })
  expect(patch).toMatchObject({ start: 6, end: 9, poster: 'captured:4', captions: 'files/demo.vtt',
    timeline: { segments: [{ start: 6, end: 9, volume: .4, rate: 2 }, { start: 1, end: 4 }], audio: { denoise: true } } })
  expect(readVtt(patch.imported!).cues.map(c => c.text)).toEqual(['前段', '后段'])
  const next = await editGlxClip({ ...input, draft: { ...draft, ...patch }, index: 1 }, { muted: true })
  expect(next.timeline?.segments.map(s => s.muted)).toEqual([false, true])
  expect(patch.timeline?.segments[1].muted).toBe(false)
  expect(draft.start).toBe(1)
})

it('keeps pending manual text, VTT identifiers, settings and cues on the source clock', async () => {
  const track = readVtt('WEBVTT\n\nNOTE 保留\n\n字幕编号\n00:02.000 --> 00:03.000 align:start\n原文\n\n00:05.000 --> 00:07.000\n第二句\n')
  const patch = await editGlxClip({ ...input, draft: { ...draft, offset: .25, edits: { 0: '<b>手改</b>' } }, track }, {
    updateCaptions: [{ index: 1, text: '新句', start: 5.5, end: 7 }],
    addCaptions: [{ start: .5, end: 1, text: '新开场' }, { start: 4, end: 5, text: '过渡' }],
  })
  expect(patch.imported).toContain('NOTE 保留')
  expect(patch.imported).toContain('字幕编号\n00:00:02.250 --> 00:00:03.250 align:start\n<b>手改</b>')
  expect(readVtt(patch.imported!).cues.map(c => [c.start, c.text])).toEqual([[.5, '新开场'], [2.25, '手改'], [4, '过渡'], [5.5, '新句']])
  expect(patch.offset).toBe(0)
})

it('rejects out-of-range edits and invalid supplied tracks before any write', async () => {
  await expect(editGlxClip(input, { volume: 2 })).rejects.toThrow()
  await expect(editGlxClip(input, { rate: 2, actions: [{ type: 'split', at: 7 }] })).rejects.toThrow()
  await expect(editGlxClip(input, { posterTime: 11 })).rejects.toThrow()
  await expect(editGlxClip(input, { actions: [{ type: 'patch', index: 0, patch: { end: 21 } }] })).rejects.toThrow()
  await expect(editGlxClip(input, { audio: { dub: { src: 'unknown' } } })).rejects.toThrow()
})
