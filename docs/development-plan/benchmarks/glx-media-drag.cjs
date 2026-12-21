'use strict'
// Run from the repository root. See GLX_V2_MEDIA_EVIDENCE.md.
require('tsx/cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { fileURLToPath } = require('node:url')
const { expect } = require('@playwright/test')
const { prepareElectronLaunchEnvironment } = require('../../../scripts/electronLaunchEnvironment.ts')
const { desktop, canvas, deliver, offline } = require('../../../tests/e2e/helpers/glxOfficeDesktop.ts')
const { preview } = require('../../../tests/e2e/helpers/glxLiveCanvas.ts')

async function measure(player, scheme, owner = player) {
  const page = player.page()
  await expect(player).toBeVisible()
  const details = await player.evaluate(async video => {
    video.muted = true
    await video.play()
    const events = video.dragEvents = []
    for (const name of ['seeking', 'seeked', 'playing']) {
      document.addEventListener(name, e => events.push({
        event: name, at: performance.now(), time: video.currentTime, trusted: e.isTrusted,
      }), true)
    }
    return { scheme: new URL(video.currentSrc).protocol, controls: video.controls, duration: video.duration,
      width: video.videoWidth, height: video.videoHeight }
  })
  assert.equal(details.scheme, scheme)
  assert.ok(details.controls)
  const rows = []
  // Hidden Electron windows can lay out the preview after the first geometry sample.
  await page.waitForTimeout(3300)
  for (const fraction of [.79, .21, .62]) {
    let box
    await expect.poll(async () => {
      const prev = box
      box = await owner.boundingBox()
      return !!prev && box.x === prev.x && box.width === prev.width
    }, { intervals: [700] }).toBe(true)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const start = await player.evaluate(video => {
      video.dragEvents.length = 0
      return video.currentTime
    })
    // The Chromium native timeline is 20 CSS pixels above the bottom of this
    // 640 x 360 block, with 16 px margins. Include the canvas / reader scale.
    const x = f => box.x + box.width * (16 + f * 608) / 640
    const y = box.y + box.height * 340 / 360
    await page.mouse.move(x(start / details.duration), y)
    const begin = performance.now()
    await page.mouse.down()
    await page.mouse.move(x(fraction), y, { steps: 5 })
    await page.mouse.up()
    const dragMs = performance.now() - begin
    const sample = () => player.evaluate(video => ({
      time: video.currentTime, paused: video.paused, seeking: video.seeking, ready: video.readyState,
      frames: video.getVideoPlaybackQuality().totalVideoFrames, events: video.dragEvents,
    }))
    await expect.poll(async () => {
      const v = await sample()
      return !v.paused && !v.seeking && v.ready >= 3 && Math.abs(v.time / details.duration - fraction) < .04
    }, { timeout: 5000 }).toBe(true).catch(async error => {
      console.error(box, await owner.boundingBox(), await sample())
      throw error
    })
    const at = await sample()
    await page.waitForTimeout(300)
    const after = await sample()
    const jumps = at.events.filter(e => e.event === 'seeking')
    const jump = jumps.at(-1)
    const seek = at.events.findLast(e => e.event === 'seeked')
    const playing = after.events.findLast(e => e.event === 'playing')
    assert.ok(jumps.length > 1 && jump.trusted && seek?.trusted && seek.at >= jump.at, JSON.stringify(at.events))
    assert.ok(playing?.trusted && playing.at >= seek.at)
    assert.ok(Math.abs(start - seek.time) > 20 && Math.abs(seek.time / details.duration - fraction) < .04)
    assert.ok(after.frames > at.frames && after.time > at.time && !after.paused)
    const row = { fraction, from: start, seeked: seek.time, dragMs, seekMs: seek.at - jump.at,
      playingMs: playing.at - jump.at, ready: at.ready, time: at.time, after300: after.time, frames: after.frames - at.frames }
    console.log(scheme, row)
    rows.push({ ...row, events: after.events })
  }
  return { ...details, rows }
}

async function main() {
  prepareElectronLaunchEnvironment()
  process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
  const directory = fs.mkdtempSync(path.join(process.env.AI_SCRATCH, 'media-drag-'))
  const outputPath = (...names) => path.join(directory, ...names)
  console.log(directory)
  fs.mkdirSync(outputPath('workspace'))
  fs.copyFileSync(process.argv[2], outputPath('workspace', '原件编辑.glx'))
  const report = {}
  const file = outputPath('reader.html')
  await desktop({ outputPath }, 'reopen', async (page, app) => {
    await preview(page)
    const owner = canvas(page).locator('.glx-surface-block iframe')
    report.preview = await measure(owner.contentFrame().locator('video'), 'glx-media:', owner)
    await preview(page, false)
    await deliver(page, app, file)
  })
  await offline(file, async page => {
    const video = page.locator('video')
    report.reader = await measure(video, 'file:')
    report.mediaBytes = fs.statSync(fileURLToPath(await video.evaluate(v => v.currentSrc))).size
    assert.ok(report.mediaBytes >= 150 * 1024 * 1024)
  })
  fs.writeFileSync(outputPath('drag.json'), JSON.stringify(report, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
