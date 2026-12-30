// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebFrameMain } from 'electron'
import type { Frame, Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { videoAudioSource, writeVideoAudio } from '../../src/main/workbench/video/videoAudio'
import { videoClockFrame, videoClockSource } from '../../src/main/workbench/video/videoClock'
import { launchTestChromium } from '../helpers/launchTestChromium'

// The change of DC level halfway through this mono WAV distinguishes
// a resumed/seeked sample from a restarted source.
function wav(first = 8192, second = 16384, duration = 1) {
  const samples = Math.round(48000 * duration)
  const bytes = Buffer.alloc(44 + 2 * samples)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(48000, 24)
  bytes.writeUInt32LE(96000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(2 * samples, 40)
  for (let i = 0; i < samples; i++) bytes.writeInt16LE(i < samples / 2 ? first : second, 44 + 2 * i)
  return 'data:audio/wav;base64,' + bytes.toString('base64')
}

async function render(pages: (Page | Frame)[], duration: number, start?: number) {
  const dir = await mkdtemp(join(tmpdir(), 'video-audio-'))
  onTestFinished(() => rm(dir, { recursive: true }))
  const path = join(dir, 'sound.f32le')
  const frames = pages.map(page => ({ executeJavaScript: (script: string) => page.evaluate(script) } as WebFrameMain))
  expect(await writeVideoAudio(frames, path, duration, undefined, start)).toEqual({ audio: true, warnings: [] })
  const pcm = await readFile(path)
  expect(pcm.length).toBe(Math.round(48000 * duration) * 8)
  return (second: number, volume: number) => {
    const index = Math.round(48000 * second) * 8
    for (const channel of [0, 4]) expect(pcm.readFloatLE(index + channel), 't=' + second).toBeCloseTo(volume, 4)
  }
}

it.each([false, true])('replays a clip that ended between frames before the next timer (pause first: %s)', async pause => {
  const browser = await launchTestChromium({ args: ['--mute-audio'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.evaluate(videoClockSource())
  await page.evaluate(videoAudioSource(1.2))
  await page.evaluate(async ({ src, pause }) => {
    const audio = new Audio(src)
    await new Promise<void>(resolve => audio.onloadedmetadata = () => resolve())
    const events: string[] = []
    for (const type of ['timeupdate', 'pause', 'ended']) audio.addEventListener(type, () => {
      if (audio.ended) events.push(type + '@' + performance.now())
      document.body.textContent = events.join(',')
    })
    await audio.play()
    setTimeout(() => {
      if (pause) audio.pause()
      audio.play()
    }, 1000)
  }, { src: wav(8192, 16384, .98), pause })
  for (let i = 0; i < 30; i++) await page.evaluate(videoClockFrame(i / 25))
  expect(await page.locator('body').textContent()).toBe('timeupdate@980,pause@980,ended@980')
  const level = await render([page], 1.2)
  level(.97, .5)
  level(.99, 0)
  level(1.05, .25)
}, 15_000)

it('retains a pending ended after a pause handler rewinds or replays, but not after a source change', async () => {
  const browser = await launchTestChromium({ args: ['--mute-audio'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.evaluate(videoClockSource())
  await page.evaluate(async ({ intro, replacement }) => {
    await Promise.all(['rewind', 'replay', 'replace'].map(async action => {
      const voice = new Audio(intro)
      const output = document.body.appendChild(document.createElement('output'))
      output.id = action
      await new Promise<void>(resolve => voice.onloadedmetadata = () => resolve())
      voice.onplaying = () => { output.textContent += 'playing ' }
      voice.onpause = () => {
        output.textContent += 'pause '
        if (action === 'rewind') voice.currentTime = 0
        else {
          if (action === 'replace') voice.src = replacement
          void voice.play()
        }
      }
      voice.onended = () => { output.textContent += 'ended ' }
      await voice.play()
    }))
  }, { intro: wav(8192, 8192, .12), replacement: wav() })
  await page.evaluate(videoClockFrame(.16, 0))
  expect(await page.locator('#rewind').textContent()).toBe('playing pause ended ')
  expect(await page.locator('#replay').textContent()).toBe('playing pause ended playing ')
  expect(await page.locator('#replace').textContent()).toBe('playing pause playing ')
}, 15_000)

it('records detached autoplay once on the stepped clock and respects explicit pause', async () => {
  const browser = await launchTestChromium({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript({ content: videoClockSource() + ';' + videoAudioSource(.6) })
  await page.goto('data:text/html,<body>')
  await page.evaluate(async src => {
    const silent = new Audio(src)
    const stopped = new Audio(src)
    stopped.autoplay = true
    stopped.pause()
    const voice = new Audio(src)
    const started = new Promise<void>(resolve => {
      voice.onplaying = () => {
        document.body.textContent += 'playing '
        resolve()
      }
    })
    voice.onpause = () => { document.body.textContent += 'pause ' }
    voice.autoplay = true
    await started
    setTimeout(() => {
      voice.pause()
      if (!silent.paused || !stopped.paused) document.body.textContent += 'unexpected '
    }, 360)
  }, wav(8192, 8192))
  for (let i = 0; i < 15; i++) await page.evaluate(videoClockFrame(i / 25))
  expect(await page.locator('body').textContent()).toBe('playing pause ')
  const level = await render([page], .6)
  level(.1, .25)
  level(.35, .25)
  level(.4, 0)
}, 15_000)

it('finishes a late child cue before a parent timer can pause it within the same video frame', async () => {
  const browser = await launchTestChromium({ args: ['--mute-audio'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript({ content: videoClockSource() + ';' + videoAudioSource(1.4) })
  await page.goto('data:text/html,<body>')
  await page.evaluate(videoClockFrame(.2, 0))
  await page.evaluate(async ({ voice, signal, answer }) => {
    const scene = document.createElement('iframe')
    const loaded = new Promise<void>(resolve => scene.onload = () => resolve())
    scene.srcdoc = '<output hidden>42</output>'
    document.body.append(scene)
    await loaded
    const child = scene.contentWindow as Window & typeof globalThis
    const intro = new Audio(voice), cue = new child.Audio(signal), feedback = new child.Audio(answer)
    await Promise.all([intro, cue, feedback].map(clip => new Promise<void>(resolve => {
      clip.onloadedmetadata = () => resolve()
    })))
    intro.onended = () => {
      void cue.play()
      setTimeout(() => cue.pause(), 25)
    }
    cue.onended = () => {
      const output = child.document.querySelector('output')!
      output.hidden = false
      output.dataset.end = [performance.now(), child.performance.now()].join(',')
      void feedback.play()
    }
    await intro.play()
  }, { voice: wav(8192, 8192, .77), signal: wav(13107, 13107, .018), answer: wav(8192, 8192, .5) })
  const scene = page.frames()[1]
  for (let i = 5; i < 35; i++) {
    await page.evaluate(videoClockFrame(i / 25))
    await scene.evaluate(videoClockFrame(i / 25))
  }
  const output = scene.locator('output')
  expect(await output.isVisible()).toBe(true)
  expect(await output.getAttribute('data-end')).toBe('988,788')
  const level = await render([page, scene], 1.4)
  level(.96, .25)
  level(.98, .4)
  level(1.05, .25)
}, 15_000)

it('keeps short clips chained by ended in sync with a delayed child scene and its answer', async () => {
  const browser = await launchTestChromium({ args: ['--mute-audio'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript({ content: videoClockSource() + ';' + videoAudioSource(2.4) })
  await page.goto('data:text/html,<body>')
  await page.evaluate(videoClockFrame(.2, 0))
  await page.evaluate(async () => {
    const child = document.createElement('iframe')
    const loaded = new Promise<void>(resolve => child.onload = () => resolve())
    child.srcdoc = '<output hidden>42</output>'
    document.body.append(child)
    await loaded
  })
  const scene = page.frames()[1]
  await scene.evaluate(async src => {
    const audio = new Audio(src)
    await new Promise<void>(resolve => audio.onloadedmetadata = () => resolve())
    let count = 0
    audio.onended = () => {
      if (++count < 16) return void audio.play()
      const answer = document.querySelector('output')!
      answer.dataset.finishedAt = String(performance.now())
      answer.hidden = false
    }
    setTimeout(() => audio.play(), 10)
  }, wav(8192, 8192, .125))
  // Start at .21 s, play 16 x .125 s. The answer appears on the first frame after 2.21 s.
  const answer = scene.locator('output')
  for (let i = 5; i < 60; i++) {
    await page.evaluate(videoClockFrame(i / 25))
    await scene.evaluate(videoClockFrame(i / 25))
    if (i === 55) expect(await answer.isVisible()).toBe(false)
    if (i === 56) expect.soft(await answer.isVisible()).toBe(true)
  }
  const level = await render([page, scene], 2.4)
  level(.20, 0)
  level(.35, .25)
  level(2.20, .25)
  level(2.30, 0)
  expect(Number(await answer.getAttribute('data-finished-at'))).toBeCloseTo(2010)
}, 15_000)

it('keeps a cloned child soundtrack up to its removal without duplicating later audio', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  const session = await page.context().newCDPSession(page)
  await session.send('Page.enable')
  await session.send('Page.addScriptToEvaluateOnNewDocument', { source: videoClockSource() + ';' + videoAudioSource(2) })
  const src = wav()
  const html = `<!doctype html><body>
    <template><iframe srcdoc="<audio src='${src}'></audio><script>document.querySelector('audio').play()</script>"></iframe></template>
    <audio id="after" src="${src}"></audio>
    <script>
      setTimeout(() => document.body.append(document.querySelector('template').content.cloneNode(true)), 250)
      setTimeout(() => document.querySelector('iframe').remove(), 1000)
      after.volume = .25
      setTimeout(() => after.play(), 1200)
      setTimeout(() => after.pause(), 1500)
    </script>`
  await page.goto('data:text/html,' + encodeURIComponent(html))
  for (const t of [0, .25, .75, 1, 1.5]) {
    await page.evaluate(videoClockFrame(t))
    if (t === .25) await page.frameLocator('iframe').locator('audio').waitFor({ state: 'attached' })
    for (const child of page.frames().slice(1)) await child.evaluate(videoClockFrame(t))
  }
  expect(page.frames()).toHaveLength(1)
  const level = await render([page], 2)
  level(.1, 0)
  level(.32, .25)
  level(.94, .5)
  level(1.1, 0)
  level(1.3, .0625)
}, 15_000)

it('keeps a scene removed before its first step within its actual time on screen', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript({ content: videoClockSource() + ';' + videoAudioSource(1) })
  await page.goto('data:text/html,<body>')
  // Only the parent ticks. One scene leaves immediately, another plays for 250 ms.
  for (const start of [.25, .5]) {
    await page.evaluate(videoClockFrame(start, 0))
    await page.evaluate(async ({ instant, src }) => {
      const frame = document.createElement('iframe')
      const loaded = new Promise<void>(resolve => frame.onload = () => resolve())
      frame.srcdoc = `<audio src="${src}"></audio><script>
        document.querySelector('audio').play()
        const context = new AudioContext(), pulse = context.createConstantSource()
        pulse.offset.value = .125
        pulse.connect(context.destination)
        pulse.start()
      </script>`
      document.body.append(frame)
      await loaded
      if (instant) frame.remove()
      else setTimeout(() => frame.remove(), 250)
    }, { instant: start === .25, src: wav() })
  }
  await page.evaluate(videoClockFrame(.75))
  expect(page.frames()).toHaveLength(1)
  const level = await render([page], 1)
  level(.1, 0)
  level(.4, 0)
  level(.51, .375)
  level(.74, .375)
  level(.8, 0)
}, 15_000)

it('renders a late scene’s Web Audio up to the cut even after its frame is gone', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript({ content: videoClockSource() + ';' + videoAudioSource(2) })
  await page.goto('data:text/html,' + encodeURIComponent(`<body>
    <template><iframe srcdoc="<script>
      const context = new AudioContext(), pulse = context.createConstantSource()
      pulse.offset.value = .125
      pulse.connect(context.destination)
      pulse.start(.1)
    </script>"></iframe></template>
    <script>
      setTimeout(() => document.body.append(document.querySelector('template').content.cloneNode(true)), 250)
      setTimeout(() => document.querySelector('iframe').remove(), 1000)
    </script>`))
  for (const t of [0, .25, .75, 1]) {
    await page.evaluate(videoClockFrame(t))
    if (t === .25) await page.frameLocator('iframe').locator('body').waitFor({ state: 'attached' })
    for (const child of page.frames().slice(1)) await child.evaluate(videoClockFrame(t))
  }
  expect(page.frames()).toHaveLength(1)
  const level = await render([page], 2)
  level(.32, 0)
  level(.4, .125)
  level(.98, .125)
  level(1.02, 0)
}, 15_000)

it('aligns real-time audio from a later frame and stops it when the frame leaves', async () => {
  const browser = await launchTestChromium({ args: ['--autoplay-policy=no-user-gesture-required'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript({ content: videoAudioSource(2) })
  await page.goto('data:text/html,<body>')
  const { start, play, cut } = await page.evaluate(async url => {
    const start = Date.now()
    await new Promise(resolve => setTimeout(resolve, 100))
    const frame = document.createElement('iframe')
    const loaded = new Promise<void>(resolve => frame.onload = () => resolve())
    frame.srcdoc = '<audio></audio>'
    document.body.append(frame)
    await loaded
    const audio = frame.contentDocument!.querySelector('audio')!
    audio.src = url
    await audio.play()
    const play = (Date.now() - start) / 1000
    await new Promise(resolve => setTimeout(resolve, 100))
    frame.remove()
    return { start, play, cut: (Date.now() - start) / 1000 }
  }, wav())
  const level = await render([page], cut + .1, start)
  level(.04, 0)
  level(play + .04, .25)
  level(cut + .04, 0)
}, 15_000)

it('mixes autoplay and a later frame with programmatic seek, mute, pause, loop and volume across PCM chunks', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const pages = await Promise.all([browser.newPage(), browser.newPage()])
  for (const page of pages) {
    await page.evaluate(videoClockSource())
    await page.evaluate(videoAudioSource(1.3))
  }
  await pages[0].evaluate(async url => {
    const objectUrl = URL.createObjectURL(await (await fetch(url)).blob())
    const audio = document.body.appendChild(new Audio(objectUrl))
    audio.volume = .25
    audio.autoplay = true
    setTimeout(() => { audio.pause(); URL.revokeObjectURL(objectUrl) }, 250)
  }, wav())
  await pages[1].evaluate(url => {
    const audio = new Audio(url)
    audio.loop = true
    audio.volume = .5
    setTimeout(() => audio.play(), 100)
    setTimeout(() => { audio.muted = true }, 300)
    setTimeout(() => { audio.muted = false }, 400)
    setTimeout(() => { audio.currentTime = .6 }, 500)
    setTimeout(() => audio.pause(), 600)
    setTimeout(() => {
      const context = new AudioContext()
      const pulse = context.createConstantSource()
      pulse.offset.value = .125
      pulse.connect(context.destination)
      pulse.start()
      pulse.stop(.05)
    }, 700)
    setTimeout(() => audio.play(), 850)
    setTimeout(() => { audio.volume = 1 }, 950)
    setTimeout(() => audio.pause(), 1200)
  }, wav())
  for (const [i, page] of pages.entries()) {
    await page.evaluate(videoClockFrame(i * .05))
    await page.evaluate(videoClockFrame(1.3))
  }
  const level = await render(pages, 1.3)
  level(.07, .0625)
  level(.19, .1875)
  level(.29, .125)
  level(.39, 0)
  level(.49, .125)
  level(.59, .25)
  level(.70, 0)
  level(.78, .125)
  level(.84, 0)
  level(.95, .25)
  level(1.04, .5)
  level(1.23, .25)
  level(1.28, 0)
}, 15_000)

it.each(['playing', 'paused'])('starts a replacement soundtrack at zero when the previous one was %s', async state => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.evaluate(videoClockSource())
  await page.evaluate(videoAudioSource(1.4))
  await page.evaluate(({ a, b, state }) => {
    const audio = new Audio(a)
    audio.play()
    setTimeout(() => audio.play(), 300)
    setTimeout(() => {
      if (state === 'paused') audio.pause()
      audio.src = b
      audio.play()
    }, 600)
    setTimeout(() => audio.pause(), 1200)
  }, { a: wav(), b: wav(-8192, -16384), state })
  await page.evaluate(videoClockFrame(0))
  await page.evaluate(videoClockFrame(1.4))
  const level = await render([page], 1.4)
  level(.55, .5) // repeated play() without a source change must not restart
  level(.65, -.25)
  level(1.15, -.5)
  level(1.25, 0)
}, 15_000)

it('resets on load and source changes but honors an immediate seek into the new audio', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.evaluate(videoClockSource())
  await page.evaluate(videoAudioSource(1))
  await page.evaluate(({ a, b }) => {
    const audio = new Audio(a)
    audio.play()
    setTimeout(() => {
      audio.setAttribute('src', b)
      audio.currentTime = .6
      audio.play()
    }, 200)
    setTimeout(() => { audio.load(); audio.play() }, 400)
    setTimeout(() => { audio.src = a }, 600)
    setTimeout(() => audio.play(), 800)
  }, { a: wav(), b: wav(-8192, -16384) })
  await page.evaluate(videoClockFrame(0))
  await page.evaluate(videoClockFrame(1))
  const level = await render([page], 1)
  level(.1, .25)
  level(.3, -.5)
  level(.5, -.25)
  level(.7, 0)
  level(.9, .25)
}, 15_000)

it('keeps real-time media before the switch to Web Audio and stops direct sound at the switch', async () => {
  const browser = await launchTestChromium({ args: ['--autoplay-policy=no-user-gesture-required'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.evaluate(videoAudioSource(2))
  const { start, second, routed } = await page.evaluate(async src => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 120))
    const context = new AudioContext()
    const silence = context.createGain()
    silence.gain.value = 0
    silence.connect(context.destination)
    const a = new Audio(src), b = new Audio(src)
    await a.play()
    const start = Date.now()
    await delay()
    const paused = new Promise(resolve => a.onpause = resolve)
    a.pause()
    await paused
    context.createMediaElementSource(a).connect(silence)
    await b.play()
    const second = (Date.now() - start) / 1000
    await delay()
    new MediaElementAudioSourceNode(context, { mediaElement: b }).connect(silence)
    const routed = (Date.now() - start) / 1000
    await delay()
    b.pause()
    return { start, second, routed }
  }, wav())
  const level = await render([page], routed + .1, start)
  level(.04, .25)
  level(second + .04, .25)
  level(routed + .04, 0)
}, 15_000)

it('budgets only the remaining movie for a Web Audio graph created in a late scene', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript({ content: videoClockSource() + ';' + videoAudioSource(720) })
  await page.goto('data:text/html,<body>')
  await page.evaluate(videoClockFrame(710, 0))
  await page.evaluate(async () => {
    const frame = document.createElement('iframe')
    const loaded = new Promise<void>(resolve => frame.onload = () => resolve())
    frame.srcdoc = `<script>
      const context = new AudioContext(), pulse = context.createConstantSource()
      pulse.offset.value = .125
      pulse.connect(context.destination)
      pulse.start(.1)
    </script>`
    document.body.append(frame)
    await loaded
  })
  const scene = page.frames()[1]
  await scene.evaluate(videoClockFrame(710))
  await scene.evaluate(videoClockFrame(710.2))
  // Read just the interesting interval of the PCM, not a 720-second file.
  const audio = "window[Symbol.for('guoling.export.audio')]"
  expect(await scene.evaluate(audio + '.finish()')).toEqual({ audio: true, warnings: [] })
  const bytes = Buffer.from(await scene.evaluate(audio + '.read(710 * 48000, 9600)') as string, 'base64')
  expect(bytes.readFloatLE(2400 * 8)).toBe(0)
  expect(bytes.readFloatLE(7200 * 8)).toBe(.125)
}, 15_000)

it.each(['play', 'autoplay'])('aligns real-time detached Audio (%s) with recording start and pause', async mode => {
  const browser = await launchTestChromium({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.evaluate(videoAudioSource(.5))
  const { start, elapsed } = await page.evaluate(async ({ mode, url }) => {
    const audio = new Audio(url)
    if (mode === 'autoplay') {
      const playing = new Promise(resolve => audio.onplaying = resolve)
      audio.autoplay = true
      await playing
    } else await audio.play()
    const start = Date.now()
    await new Promise(resolve => setTimeout(resolve, 100))
    const paused = new Promise(resolve => audio.onpause = resolve)
    audio.pause()
    await paused
    return { start, elapsed: (Date.now() - start) / 1000 }
  }, { mode, url: wav() })
  const level = await render([page], .5, start)
  level(.04, .25)
  level(elapsed + .02, 0)
}, 15_000)
