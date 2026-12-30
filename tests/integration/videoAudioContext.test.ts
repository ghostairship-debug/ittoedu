// @vitest-environment node
import { expect, it } from 'vitest'
import { captureContexts } from '../../src/main/workbench/video/audioContextCapture'
import { launchTestChromium } from '../helpers/launchTestChromium'

const install = `((__name) => (${captureContexts.toString()}))(fn => fn)`

it('steps the original Web Audio graph on the visual clock, including delayed starts and gain changes', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const result = await page.evaluate(async install => {
      let time = 0
      const capture = (eval(install) as typeof captureContexts)(() => time, { offset: 0 }, 0.2)
      await capture.step(time = 0.02)
      const context = new AudioContext({ sampleRate: 48000 })
      const gain = context.createGain()
      gain.gain.value = 0.25
      gain.connect(context.destination)
      const source = context.createBufferSource()
      source.buffer = context.createBuffer(1, 4800, 48000)
      source.buffer.getChannelData(0).fill(1)
      source.connect(gain)
      source.start(0.01)
      await capture.step(time = 0.06)
      const elapsed = context.currentTime
      gain.gain.value = 0.5
      await capture.step(time = 0.12)
      await context.suspend()
      await capture.step(time = 0.14)
      await context.resume()
      await capture.step(time = 0.17)
      await context.close()
      const [clip, tail] = await capture.finish(0.2)
      return {
        elapsed, time: clip.time, duration: clip.buffer.duration,
        levels: [0, 0.02, 0.06].map(t => clip.buffer.getChannelData(1)[t * 48000]),
        isContext: context instanceof AudioContext, resumedAt: tail.time,
        warnings: Array.from(capture.warnings)
      }
    }, install)
    expect(result).toMatchObject({ time: 0.02, levels: [0, 0.25, 0.5], isContext: true, resumedAt: 0.14, warnings: [] })
    expect(result.elapsed).toBeCloseTo(0.04, 2)
    expect(result.duration).toBeCloseTo(0.1, 2)
  } finally {
    await browser.close()
  }
}, 15000)

it('samples the live output of a page context and identifies media routed through it', async () => {
  const browser = await launchTestChromium({ args: ['--autoplay-policy=no-user-gesture-required'] })
  try {
    const page = await browser.newPage()
    const result = await page.evaluate(async install => {
      const now = () => performance.now() / 1000
      const capture = (eval(install) as typeof captureContexts)(now, undefined, 1)
      const context = new AudioContext()
      const media = new Audio()
      context.createMediaElementSource(media).connect(context.destination)
      const other = new Audio()
      new MediaElementAudioSourceNode(context, { mediaElement: other }).connect(context.destination)
      const source = context.createConstantSource()
      source.offset.value = 0.125
      source.connect(context.destination)
      await context.resume()
      const ended = new Promise<void>(resolve => { source.onended = () => resolve() })
      source.start()
      source.stop(context.currentTime + 0.1)
      await ended
      const clips = await capture.finish(now())
      await context.close()
      return { routed: capture.routed.has(media) && capture.routed.has(other),
        recorded: clips.some(c => c.buffer.getChannelData(0).includes(0.125)) }
    }, install)
    expect(result).toEqual({ routed: true, recorded: true })
  } finally {
    await browser.close()
  }
}, 15000)
