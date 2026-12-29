import { beforeEach, expect, it, vi } from 'vitest'
import type { VideoTimeline } from '../../src/shared/html/videoTimeline'
import { videoContext } from '../../src/renderer/documentFiles/html/HtmlVideoContext'
import { clipEvidence } from '../../src/renderer/workbench/studio/clipEvidence'
import { clipContext } from '../../src/renderer/workbench/studio/clipContext'
import { videoRows } from '../../src/renderer/documentFiles/html/HtmlVideoEdits'

vi.mock('../../src/renderer/workbench/studio/clipEvidence', () => ({ clipEvidence: vi.fn() }))
const sample = vi.mocked(clipEvidence)
beforeEach(() => {
  sample.mockReset().mockResolvedValue({
    frames: [{ time: 6, dataUrl: 'data:image/jpeg;base64,AgM=' }],
    audio: { start: 5, end: 7, bytes: new Uint8Array([3, 4]), mimeType: 'audio/wav' }, issues: [],
  })
})

const timeline: VideoTimeline = {
  sources: { extra: { name: '补充画面', src: 'data:video/webm;base64,AwQ=', duration: 20 } },
  segments: [
    { start: 1, end: 4, rate: 1, volume: 1, muted: false },
    { source: 'extra', start: 4, end: 10, rate: 2, volume: 1, muted: false },
  ],
  captions: [{ start: 3.5, end: 4.5, text: '字幕' }], annotations: [],
}
const input = () => ({
  handle: 'media', revision: 8, src: 'data:video/mp4;base64,AQI=', duration: 8, timeline,
  selection: { kind: 'captions' as const, index: 0 }, time: 4, apply: vi.fn(async (_: VideoTimeline) => {}),
})

it('按选中字幕映射多源变速片段，仅附其抽帧及原声，版本不随播放推进', async () => {
  const args = input()
  const context = videoContext(args)
  expect(sample).not.toHaveBeenCalled()
  expect(context.version).toEqual(videoContext({ ...args, time: 4.1 }).version)
  expect(context.version).not.toEqual(videoContext({ ...args, revision: 9 }).version)
  expect(context.version).not.toEqual(videoContext({ ...args, selection: { kind: 'segments', index: 1 } }).version)
  const evidence = await context.capture()
  expect(sample).toHaveBeenCalledWith(expect.objectContaining({
    start: 5, end: 7, currentTime: 6, audio: true, mimeType: 'video/webm',
  }))
  expect(evidence.images?.[0].bytes).toEqual(new Uint8Array([2, 3]))
  expect(evidence.audio?.bytes).toEqual(new Uint8Array([3, 4]))
  expect(evidence.instruction).toContain('成片 3.5–4.5 秒')
  expect(context.version + evidence.instruction).not.toContain('data:')
})

it('剪辑与字幕标注一次提交，保留素材与未指定轨道，拒绝未绑定的来源', async () => {
  const args = input()
  const context = videoContext(args)
  const note = { start: 3, end: 5, x: 90, y: 18, color: '#ab0000', size: 16, text: '观察这里' }
  await context.apply({ actions: [{ type: 'patch', index: 1, patch: { rate: 1 } }], addAnnotations: [note] })
  expect(args.apply).toHaveBeenCalledWith({
    ...timeline, annotations: [note], captions: [{ start: 4, end: 6, text: '字幕' }],
    segments: [timeline.segments[0], { ...timeline.segments[1], rate: 1 }],
  })
  await context.apply({ timeline: { captions: [{ start: 3.5, end: 4.5, text: 'Caption' }] } })
  expect(args.apply).toHaveBeenLastCalledWith({ ...timeline, captions: [{ start: 3.5, end: 4.5, text: 'Caption' }] })
  await expect(context.apply({ timeline: { sources: {} } })).rejects.toThrow()
  await expect(context.apply({ timeline: { segments: [{ ...timeline.segments[0], source: 'missing' }] } })).rejects.toThrow()
  await expect(context.apply({ timeline: { segments: [{ ...timeline.segments[0], end: 9 }] } })).rejects.toThrow()
  await expect(context.apply({ addCaptions: [{ start: 6, end: 7, text: '超出' }] })).rejects.toThrow()
  expect(args.apply).toHaveBeenCalledTimes(2)
})

it('保留配音字节，只向助手提供设置和实际取样范围', async () => {
  const args = input()
  const dub = { name: '旁白', start: 3, volume: .8, src: 'data:audio/wav;base64,AQID' }
  const context = videoContext({ ...args, duration: 300, time: 150, selection: { kind: 'segments', index: 0 },
    timeline: { ...timeline, segments: [{ ...timeline.segments[0], start: 0, end: 300 }], audio: { dub } } })
  const { instruction } = await context.capture()
  expect(instruction + context.version).not.toContain('data:')
  expect(instruction).toContain('旁白')
  expect(instruction).toContain('成片 90–210 秒')
  await context.apply({ audio: { denoise: true, dub: { volume: .35 } } })
  expect(args.apply.mock.calls[0][0].audio).toEqual({ denoise: true, dub: { ...dub, volume: .35 } })
  await expect(context.apply({ audio: { dub: { src: 'data:audio/wav;base64,BAUG' } } })).rejects.toThrow()
})

function sampleAudio() {
  const bytes = new Uint8Array(44 + 2 * 16000 * 2)
  const wav = new DataView(bytes.buffer)
  wav.setUint16(22, 1, true)
  wav.setUint32(24, 16000, true)
  wav.setUint16(34, 16, true)
  const pcm = new Int16Array(bytes.buffer, 44)
  pcm.fill(1200, 0, 6400)
  pcm.fill(-1200, 25600)
  return { bytes, mimeType: 'audio/wav' as const, start: 5, end: 7, complete: true }
}

it('本地分析选区原声并把静音映射到变速成片，依照相同剪辑指令重排字幕和标注', async () => {
  const args = input()
  const annotation = { start: 5, end: 5.5, x: 5, y: 5, color: '#ffcc77', size: 20, text: '标注' }
  const context = videoContext({ ...args, timeline: { ...timeline, annotations: [annotation] } })
  sample.mockResolvedValue({ frames: [], audio: sampleAudio(), issues: [] })
  const { instruction } = await context.capture()
  const command = JSON.parse(instruction.split('全部剪除的 edit 为')[1])
  expect(command.actions).toEqual([{ type: 'split', at: 3.78 }, { type: 'split', at: 4.22 }, { type: 'delete', index: 2 }])
  await context.apply(command)
  const result = args.apply.mock.calls[0][0]
  expect(result.segments[0]).toEqual(timeline.segments[0])
  expect(result.segments[1].end).toBeCloseTo(5.56)
  expect(result.segments[2].start).toBeCloseTo(6.44)
  expect(result.captions).toHaveLength(1)
  expect(result.captions[0].end).toBeCloseTo(4.06)
  expect(result.annotations[0].start).toBeCloseTo(4.56)
  const shared = await clipContext({ source: new Uint8Array(), mimeType: 'video/webm', start: 5, end: 7, audio: true },
    videoRows(timeline)[1])
  expect(shared.instruction).toContain(JSON.stringify(command))
})

it('无音轨、截断、解码空洞、仅底噪、短停顿或另配旁白时不建议删除原声', async () => {
  const args = input()
  const context = videoContext(args)
  const silent = sampleAudio()
  silent.bytes.fill(0, 44)
  const short = sampleAudio()
  new Int16Array(short.bytes.buffer, 44).fill(180, 15600, 16400)
  for (const audio of [undefined, { ...sampleAudio(), end: 6 }, { ...sampleAudio(), complete: false }, silent, short]) {
    sample.mockResolvedValueOnce({ audio, frames: [], issues: [] })
    expect((await context.capture()).instruction).not.toContain('全部剪除')
  }
  const dub = { name: '旁白', start: 2, volume: 1, src: 'data:audio/wav;base64,AQID' }
  sample.mockResolvedValueOnce({ audio: sampleAudio(), frames: [], issues: [] })
  const dubbed = videoContext({ ...args, timeline: { ...timeline, audio: { dub } } })
  expect((await dubbed.capture()).instruction).not.toContain('全部剪除')
})
