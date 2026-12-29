// @vitest-environment node
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { applyVideoAudioEdit, videoAudioContext, videoAudioSchema } from '../../src/shared/html/videoAudio'
import { connectVideoAudio, videoAudioRuntimeSource } from '../../src/shared/html/videoAudioRuntime'
import { readVideoTimeline } from '../../src/shared/html/videoTimeline'
import { videoTimelineRuntimeSource } from '../../src/shared/html/videoTimelineRuntime'
import { videoAudioSource } from '../../src/main/workbench/video/videoAudio'
import { videoClockFrame, videoClockSource } from '../../src/main/workbench/video/videoClock'

function wav(level = 128) {
  const bytes = Buffer.alloc(44 + 8000 * 5)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(8000, 28)
  bytes.writeUInt16LE(1, 32)
  bytes.writeUInt16LE(8, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  bytes.fill(level, 44)
  return 'data:audio/wav;base64,' + bytes.toString('base64')
}

const dub = { name: '讲解.wav', start: .15, volume: .5, src: wav() }
const audio = { denoise: true, normalize: true, original: .7, dub }

it('edits a local narration without exposing or accepting inline audio from the model', () => {
  const edited = applyVideoAudioEdit(audio, { denoise: false, dub: { start: 2 } })
  expect(edited).toEqual({ ...audio, denoise: false, dub: { ...dub, start: 2 } })
  expect(videoAudioContext(edited).dub).toEqual({ name: dub.name, start: 2, volume: .5 })
  expect(() => applyVideoAudioEdit(audio, { dub: { src: dub.src } })).toThrow()
  expect(() => applyVideoAudioEdit({}, { dub: { volume: .2 } })).toThrow()
  expect(videoAudioSchema.safeParse({ dub: { ...dub, src: 'https://example.org/test.wav' } }).success).toBe(false)
})

it('reduces hum, narrows voice dynamics and syncs narration when a saved cut is reopened offline', async () => {
  const browser = await launchTestChromium({ args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
  try {
    const page = await browser.newPage()
    await page.context().setOffline(true)
    await page.addScriptTag({ content: 'const __name=f=>f;window.graph=' + connectVideoAudio.toString() })
    const levels = await page.evaluate(async () => {
      const graph: typeof connectVideoAudio = Reflect.get(window, 'graph')
      const rms = async (hz: number, amp: number, mix: Parameters<typeof graph>[1]) => {
        const ctx = new OfflineAudioContext(1, 24000, 24000)
        const input = ctx.createBufferSource()
        const waveform = ctx.createBuffer(1, 24000, 24000)
        const samples = waveform.getChannelData(0)
        for (let i = 0; i < samples.length; i++) samples[i] = amp * Math.sin(i * 2 * Math.PI * hz / 24000)
        input.buffer = waveform
        graph(input, mix).connect(ctx.destination)
        input.start()
        const out = (await ctx.startRendering()).getChannelData(0).subarray(12000)
        return Math.sqrt(out.reduce((sum, v) => sum + v * v, 0) / out.length)
      }
      const d = { denoise: true }, n = { normalize: true }
      return {
        hum: await rms(45, .1, d), voice: await rms(1000, .1, d),
        silence: await rms(1000, .001, d), quiet: await rms(1000, .02, n),
        loud: await rms(1000, .5, n), mix: await rms(1000, .1, { original: .4 }),
      }
    })
    expect(levels.voice).toBeCloseTo(.071, 2)
    expect(levels.hum).toBeLessThan(levels.voice / 4)
    expect(levels.silence).toBeLessThan(.0003)
    expect(levels.loud / levels.quiet).toBeLessThan(12)
    expect(levels.mix).toBeCloseTo(.028, 3)

    const timeline = readVideoTimeline(JSON.stringify({
      segments: [{ start: .5, end: 4.5, rate: 1.5, volume: .8, muted: false }],
      audio, captions: [], annotations: [],
    }))
    expect(timeline?.audio).toEqual(audio)
    await page.setContent('<video></video>')
    await page.evaluate(({ src, raw }) => {
      const video = document.querySelector('video')!
      video.src = src
      video.setAttribute('data-gl-video-timeline', raw)
      const make = document.createElement.bind(document)
      Object.assign(document, { createElement(tag: string) {
        const element = make(tag)
        if (tag === 'audio') Object.assign(window, { voice: element })
        return element
      } })
    }, { src: dub.src, raw: JSON.stringify(timeline) })
    await page.addScriptTag({ content: videoTimelineRuntimeSource() })
    await page.evaluate(() => document.querySelector('video')!.play())
    const audible = () => {
      const voice: HTMLAudioElement = Reflect.get(window, 'voice')
      return voice && !voice.paused && voice.currentTime > 0
    }
    await page.waitForFunction(audible, null, { timeout: 3000 })
    await page.evaluate(() => { document.querySelector('video')!.currentTime = 2.5 })
    await page.waitForFunction(() => {
      const voice: HTMLAudioElement = Reflect.get(window, 'voice')
      return !voice.paused && voice.currentTime > 1
    })
    const outcome = await page.evaluate(async () => {
      const video = document.querySelector('video')! as HTMLVideoElement & {
        __glVideoEdit: { stop(): void }; __glVideoAudioSource?: AudioNode
      }
      const voice: HTMLAudioElement = Reflect.get(window, 'voice')
      const drift = Math.abs((video.currentTime - .5) / 1.5 - .15 - voice.currentTime)
      const speed = voice.playbackRate, volume = voice.volume
      const pause = new Promise<void>(resolve => voice.onpause = () => resolve())
      video.pause()
      await pause
      video.__glVideoEdit.stop()
      return { drift, speed, volume, released: !voice.hasAttribute('src'), routed: !!video.__glVideoAudioSource }
    })
    expect(outcome.drift).toBeLessThan(.15)
    expect(outcome).toMatchObject({ speed: 1, volume: .4, released: true, routed: true })
    await page.addScriptTag({ content: videoAudioRuntimeSource() + 'window.bindMix=installVideoAudio' })
    const native = await page.evaluate(() => {
      const el = document.createElement('video')
      Object.defineProperty(el, 'src', { value: 'glx-media://stream/local' })
      const stop = Reflect.get(window, 'bindMix')(el, { original: .5, denoise: true }, () => ({ time: 0, rate: 1 }))
      el.dispatchEvent(new Event('play'))
      el.volume = .6
      el.dispatchEvent(new Event('volumechange'))
      const level = el.volume
      stop()
      return { level, restored: el.volume, routed: !!Reflect.get(el, '__glVideoAudioSource') }
    })
    expect(native).toEqual({ level: .3, restored: .6, routed: false })
  } finally { await browser.close() }
}, 12000)

it('renders narration and filters the original in stepped export, including the second PCM chunk', async () => {
  const browser = await launchTestChromium({ args: ['--mute-audio'] })
  try {
    const page = await browser.newPage()
    await page.setContent('<video></video>')
    await page.evaluate(videoClockSource())
    await page.evaluate(videoAudioSource(1.3))
    await page.evaluate(async ({ src, plan }) => {
      const video = document.querySelector('video')!
      video.setAttribute('data-gl-video-timeline', JSON.stringify(plan))
      const metadata = new Promise<void>(resolve => video.onloadedmetadata = () => resolve())
      video.src = src
      await metadata
    }, {
      src: wav(160),
      plan: {
        segments: [{ start: 0, end: 4, rate: 1.5, volume: .8, muted: false }],
        audio: { ...audio, dub: { ...dub, start: .4, src: wav(192) } },
        captions: [], annotations: [],
      },
    })
    await page.evaluate(videoTimelineRuntimeSource())
    await page.evaluate(videoClockFrame(0))
    await page.evaluate(() => document.querySelector('video')!.play())
    await page.evaluate(videoClockFrame(1.3))
    const result = await page.evaluate(async () => {
      const exporter = Reflect.get(window, Symbol.for('guoling.export.audio'))
      const plan = await exporter.finish()
      const pcm = async (offset: number) => {
        const data = atob(await exporter.read(offset, offset ? 14400 : 48000))
        return new Float32Array(Uint8Array.from(data, x => x.charCodeAt(0)).buffer)
      }
      const first = await pcm(0), second = await pcm(48000)
      return { plan, original: first[24000], mixed: first[72000], after: second[9600] }
    })
    expect(result.plan).toEqual({ audio: true, warnings: [] })
    expect(result.original).toBeCloseTo(0, 3)
    // 8-bit PCM decoders map the positive range to 127 or 128 steps.
    expect(result.mixed).toBeCloseTo(.2, 2)
    expect(result.after).toBeCloseTo(.2, 2)
  } finally { await browser.close() }
}, 12000)
