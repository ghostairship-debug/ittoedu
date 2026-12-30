// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Browser } from 'playwright'
import { videoClockFrame, videoClockSource } from '../../src/main/workbench/video/videoClock'
import { launchTestChromium } from '../helpers/launchTestChromium'

let browser: Browser
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => { await browser?.close() })

async function pageWithClock(html: string) {
  const page = await browser.newPage()
  await page.addInitScript({ content: `
    window.nativeTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime').get;
    ${videoClockSource()}` })
  await page.route('https://video.test/', route => route.fulfill({ contentType: 'text/html', body: html }))
  await page.goto('https://video.test/')
  return page
}

it('samples CSS, WAAPI, timers and rAF at local frame time, including a late-mounted document', async () => {
  const page = await pageWithClock(`
    <style>
      @keyframes fade { from {opacity:0} to {opacity:1} }
      #a, .fade { animation: fade 1s linear both }
    </style>
    <i id=a></i><i id=b></i><i id=c></i><i id=d></i>
    <script>
      b.animate([{opacity:0}, {opacity:1}], {duration:1000, fill:'both'})
      const paused = d.animate([{opacity:0}, {opacity:1}], 1000)
      paused.pause()
      paused.currentTime = 125
      setTimeout(() => paused.play(), 750)
      window.times = []
      window.audioSteps = []
      window[Symbol.for('guoling.export.audio')] = {
        step(time) { audioSteps.push([time, performance.now()]) }
      }
      const start = Date.now()
      const interval = setInterval(() => times.push(performance.now()), 100)
      setTimeout(() => { clearInterval(interval); c.className = 'fade' }, 250)
      function draw(t) {
        times.push([t, Date.now()-start, new Date().getTime()-start])
        requestAnimationFrame(draw)
      }
      requestAnimationFrame(draw)
    </script>`)
  const opacity = () => page.locator('i').evaluateAll(nodes => nodes.map(node => Number(getComputedStyle(node).opacity)))
  expect(await page.evaluate(videoClockFrame(3))).toEqual({ time: 0, pendingMedia: 0 })
  expect(await opacity()).toEqual([0, 0, 1, 0.125])
  await page.evaluate(videoClockFrame(3.5))
  await page.evaluate(videoClockFrame(3.5))
  expect(await opacity()).toEqual([0.5, 0.5, 0.25, 0.125])
  expect(await page.evaluate('times')).toEqual([[0, 0, 0], 100, 200, [500, 500, 500]])
  expect(await page.evaluate('audioSteps')).toEqual([[0, 0], [0.1, 100], [0.2, 200], [0.25, 250], [0.5, 500]])
  await page.evaluate(videoClockFrame(4))
  expect(await opacity()).toEqual([1, 1, 0.75, 0.375])
  await page.close()
})

it('decodes the requested video position without emitting mix changes for internal seeks', async () => {
  const video = await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const page = await pageWithClock(`
    <video id="v" muted preload="auto" src="data:video/webm;base64,${video.toString('base64')}"></video>
    <script>
      window.changes = []
      window[Symbol.for('guoling.export.audio')] = {
        media(element, event) { changes.push(event) }
      }
      v.play()
      requestAnimationFrame(function draw() {
        window.timeAtDraw = nativeTime.call(v)
        requestAnimationFrame(draw)
      })
    </script>`)
  const read = () => page.locator('video').evaluate((video: HTMLVideoElement) => ({
    time: video.currentTime, paused: video.paused, decoded: video.readyState >= 2 && !video.seeking,
    decodedTime: Reflect.get(window, 'nativeTime').call(video)
  }))
  await page.evaluate(videoClockFrame(0))
  expect(await page.evaluate(videoClockFrame(0.1))).toEqual({ time: 0.1, pendingMedia: 0 })
  expect(await read()).toEqual({ time: 0.1, paused: false, decoded: true, decodedTime: 0.1 })
  expect(await page.evaluate('timeAtDraw')).toBe(0.1)
  await page.evaluate('v.playbackRate = 2')
  await page.evaluate(videoClockFrame(0.15))
  await page.evaluate('v.pause(); v.currentTime = 0.05')
  await page.evaluate(videoClockFrame(0.4))
  expect(await read()).toEqual({ time: 0.05, paused: true, decoded: true, decodedTime: 0.05 })
  expect(await page.evaluate('changes')).toEqual([
    { playing: true, position: 0, rate: 1 },
    { playing: true, position: 0.1, rate: 2 },
    { playing: false, position: 0.2, rate: 2 },
    { playing: false, position: 0.05, rate: 2 }
  ])
  await page.close()
})

it('advances once at the end of an autoplaying video, without a pause from the decoder', async () => {
  const video = await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const page = await pageWithClock(`
    <video id="v" muted autoplay src="data:video/webm;base64,${video.toString('base64')}"></video>
    <script>
      window.events = []
      for (const type of ['playing', 'timeupdate', 'pause', 'ended']) v.addEventListener(type, () => {
        if (type !== 'timeupdate' || v.ended) events.push(type)
      })
    </script>`)
  await page.evaluate(videoClockFrame(0))
  await page.evaluate(videoClockFrame(.1))
  expect(await page.evaluate('events')).toEqual(['playing'])
  await page.evaluate(videoClockFrame(3))
  expect(await page.evaluate('events')).toEqual(['playing', 'timeupdate', 'pause', 'ended'])
  await page.close()
})
