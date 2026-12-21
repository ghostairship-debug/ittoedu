import { expect, test, type Locator } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { action } from './helpers/glxDesktopFiles'
import { preview } from './helpers/glxLiveCanvas'
import { canvas, deliver, desktop, insert, offline, save } from './helpers/glxOfficeDesktop'

async function playClip(video: Locator) {
  const clock = () => video.evaluate((el: HTMLVideoElement) => el.currentTime)
  await expect.poll(clock).toBeCloseTo(.4, 2)
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => {
    const cue = el.textTracks[0]?.activeCues?.[0] as VTTCue | undefined
    return cue && [cue.startTime, cue.text]
  })).toEqual([.3, '原片中段'])
  await video.evaluate((el: HTMLVideoElement) => { el.currentTime = .1 })
  await expect.poll(clock).toBeCloseTo(.4, 2)
  await video.evaluate((el: HTMLVideoElement) => el.play())
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true)
  expect(await clock()).toBeCloseTo(1.2, 2)
}

test('GLX 视频插入字幕和裁剪，撤销清除后保存冷开，预览和离线交付保留原始时间轴', async ({}, info) => {
  test.setTimeout(90_000)
  const file = info.outputPath('视频.html')
  await desktop(info, 'author', async (page, app) => {
    const captions = info.outputPath('解说.vtt')
    await writeFile(captions, 'WEBVTT\n\n00:00:00.300 --> 00:00:00.900\n原片中段\n')
    const panel = page.getByRole('group', { name: '画布检查器' })
    if (!await panel.isVisible()) await action(page, '原件与镜头').click()
    await insert(page, app, resolve('tests/fixtures/r18CommonTasks/materials/motion.webm'))
    await expect(panel.getByLabel('入点（秒）')).toHaveValue('0')
    await insert(page, app, captions)
    const frame = canvas(page).frameLocator('.glx-surface-block iframe')
    await expect(frame.locator('video track')).toHaveCount(1)
    await expect(panel.getByRole('button', { name: /motion\.webm/ })).toHaveAttribute('aria-pressed', 'true')
    await panel.getByLabel('入点（秒）').fill('0.4')
    await panel.getByLabel('出点（秒）').fill('1.2')
    await panel.getByRole('button', { name: '应用裁剪' }).click()
    await panel.getByRole('button', { name: '清除裁剪' }).click()
    await expect(panel.getByLabel('入点（秒）')).toHaveValue('0')
    await action(page, '撤销').click()
    await expect(panel.getByLabel('出点（秒）')).toHaveValue('1.2')
    await save(page)
  })
  await desktop(info, 'reopen', async (page, app) => {
    await preview(page)
    const video = canvas(page).frameLocator('.glx-surface-block iframe').locator('video')
    await expect(video).toHaveAttribute('src', /^glx-media:\/\/stream\//)
    await playClip(video)
    await preview(page, false)
    await deliver(page, app, file)
  })
  await offline(file, async page => {
    const video = page.locator('video')
    await expect(video).toHaveAttribute('src', /^media-.*\.webm$/)
    await playClip(video)
  })
})
