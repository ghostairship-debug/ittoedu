// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { path as ffmpeg } from '@seankit/ffmpeg'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { readReferenceMedia, referenceMetadata, referenceMp4, ReusableReferenceMedia } from '../../src/main/workbench/video/referenceMedia'
import * as encoder from '../../src/main/workbench/video/videoEncoder'
import { wavDuration } from '../../src/main/workbench/admittedMediaResource'

const decode = (url: string) => Buffer.from(url.split(',')[1]!, 'base64')

it('按选段的绝对时间读竖屏 MP4，保留切换前后的画面和原声，允许单独听音', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reference-test-'))
  try {
    const file = path.join(dir, 'portrait.mp4')
    execFileSync(ffmpeg!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=90x160:r=10:d=4',
      '-f', 'lavfi', '-i', 'sine=frequency=600:duration=4', '-vf', "drawbox=w=iw:h=ih/2:c=blue:t=fill:enable='gte(t,2)'",
      '-c:v', 'libx264', '-g', '10', '-c:a', 'aac', file], { windowsHide: true })
    const media = { bytes: await readFile(file), mimeType: 'video/mp4' }
    expect(await referenceMetadata(media)).toMatchObject({ width: 90, height: 160, hasAudio: true, fps: 10 })
    const clip = await readReferenceMedia(media, { start: 1.75, end: 2.25, fps: 4, audio: true,
      crop: { x: 0, y: 0, width: 90, height: 80 }, width: 45 })
    expect(clip.frames.map(frame => frame.time)).toEqual([1.75, 2])
    const before = sharp(decode(clip.frames[0]!.dataUrl)), after = sharp(decode(clip.frames[1]!.dataUrl))
    expect(await before.metadata()).toMatchObject({ width: 45, height: 40 })
    expect((await before.stats()).channels[0]!.mean).toBeGreaterThan(235)
    expect((await after.stats()).channels[2]!.mean).toBeGreaterThan(235)
    const overview = await readReferenceMedia(media, { start: 0, end: 4, times: [.1, 3.8] })
    expect(overview.frames.map(frame => frame.time)).toEqual([.1, 3.8])
    const last = sharp(decode(overview.frames[1]!.dataUrl)).extract({ left: 0, top: 0, width: 90, height: 60 })
    expect((await last.raw().toBuffer())[2]).toBeGreaterThan(235)
    const wav = decode(clip.audio!.dataUrl)
    expect(wavDuration(wav)).toBeCloseTo(.5, 3)
    expect(wav.subarray(100).some(value => value)).toBe(true)
    const sound = await readReferenceMedia({ bytes: wav, mimeType: 'audio/wav' }, { start: .15, end: .35, audio: true, frames: false })
    expect(sound.frames).toHaveLength(0)
    expect(wavDuration(decode(sound.audio!.dataUrl))).toBeCloseTo(.2, 3)
    const excerpt = { bytes: await referenceMp4(media, { start: 2.1, end: 2.9, audio: true }), mimeType: 'video/mp4' }
    expect(await referenceMetadata(excerpt)).toMatchObject({ duration: .8, hasAudio: true })
    const first = await readReferenceMedia(excerpt, { start: 0, end: .2, times: [0], audio: true })
    expect((await sharp(decode(first.frames[0]!.dataUrl)).raw().toBuffer())[2]).toBeGreaterThan(235)
    expect(wavDuration(decode(first.audio!.dataUrl))).toBeCloseTo(.2, 3)
    const muted = await referenceMp4(media, { start: 1, end: 2, audio: false })
    expect(await referenceMetadata({ bytes: muted, mimeType: 'video/mp4' })).toMatchObject({ duration: 1, hasAudio: false })
    const still = await referenceMp4(media, { start: 1.985, end: 2, audio: false })
    const sample = await readReferenceMedia({ bytes: still, mimeType: 'video/mp4' }, { start: 0, end: .1, times: [0] })
    expect((await sharp(decode(sample.frames[0]!.dataUrl)).raw().toBuffer())[0]).toBeGreaterThan(235)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('无声 WebM 仅返回指定时刻的画面，拒绝超预算请求并响应取消', async () => {
  const media = { bytes: await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm'), mimeType: 'video/webm' }
  const range = { start: 0, end: .8 }
  const result = await readReferenceMedia(media, { ...range, times: [.1, .11, .6], audio: true })
  expect(result.audio).toBeUndefined()
  expect(result.frames.map(frame => frame.time)).toEqual([.1, .11, .6])
  await expect(readReferenceMedia(media, { ...range, fps: 60 })).rejects.toThrow('24')
  await expect(readReferenceMedia(media, range, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})

it('长片跨分钟跳读与导出共享一次本地原件，取消后回收所有临时文件', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reference-test-'))
  const encode = vi.spyOn(encoder, 'encode')
  try {
    const file = path.join(dir, 'long.mp4')
    execFileSync(ffmpeg!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=48x32:r=2:d=123',
      '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=16000:duration=123', '-c:v', 'libx264', '-g', '8',
      '-c:a', 'aac', file], { windowsHide: true })
    const media = new ReusableReferenceMedia(await readFile(file), 'video/mp4')
    try {
      expect((await referenceMetadata(media)).duration).toBeGreaterThan(122)
      expect(encode).not.toHaveBeenCalled()
      const [first, last] = await Promise.all([
        readReferenceMedia(media, { start: 0, end: 1, times: [.1] }),
        readReferenceMedia(media, { start: 121, end: 122, frames: false, audio: true }),
      ])
      expect(first.frames[0]?.time).toBe(.1)
      expect(last.audio?.start).toBe(121)
      expect(wavDuration(decode(last.audio!.dataUrl))).toBeCloseTo(1, 2)
      await referenceMp4(media, { start: 60, end: 61, audio: false })
      const controller = new AbortController()
      encode.mockImplementationOnce(async (_, signal) => { controller.abort(); signal.throwIfAborted() })
      await expect(readReferenceMedia(media, { start: 100, end: 101, times: [100] }, controller.signal))
        .rejects.toMatchObject({ name: 'AbortError' })
    } finally { await media.dispose() }
    const args = encode.mock.calls.map(([argv]) => argv)
    const inputs = args.map(argv => argv[argv.indexOf('-i') + 1]!)
    expect(inputs).toHaveLength(4)
    expect(new Set(inputs).size).toBe(1)
    await expect(access(inputs[0]!)).rejects.toMatchObject({ code: 'ENOENT' })
    for (const argv of args) await expect(access(path.dirname(argv.at(-1)!))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    encode.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})
