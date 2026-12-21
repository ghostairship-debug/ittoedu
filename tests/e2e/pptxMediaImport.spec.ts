import { expect, test } from '@playwright/test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pptxMediaFixture } from '../fixtures/pptxMedia'
import { actions, block, deliver, desktop, insert, offline, save } from './helpers/glxOfficeDesktop'

for (const kind of ['video', 'audio'] as const) test(`PPTX 内嵌 ${kind} · GLX 画布插入、撤销重做、关闭重开、断网播放、跨页暂停`, async ({}, info) => {
  test.setTimeout(160_000)
  const name = kind + '.pptx'
  const file = info.outputPath(name)
  const extracted = info.outputPath('extracted.pptx')
  const reader = info.outputPath('media.html')
  const media = kind === 'video' ? await readFile(resolve('tests/fixtures/r18CommonTasks/materials/motion.webm')) : wave()
  const bytes = pptxMediaFixture({ kind, secondPage: true, visibilityEffect: kind === 'video',
    extension: kind === 'video' ? 'webm' : 'wav', bytes: media })

  await desktop(info, 'author', async (page, app) => {
    await writeFile(file, bytes)
    await insert(page, app, file)
    const deck = block(page, name)
    await expect(deck).toBeVisible()
    await actions(page).getByTitle('撤销', { exact: true }).click()
    await expect(deck).toHaveCount(0)
    await actions(page).getByTitle('重做', { exact: true }).click()
    await expect(deck.contentFrame().frameLocator('#view-0').locator(kind)).toHaveCount(1)
    await save(page)
  })
  // The new desktop and the exported file have no access to the input PPTX.
  await rm(file)
  await desktop(info, 'reopen', async (page, app) => {
    await expect(block(page, name).contentFrame().frameLocator('#view-0').locator(kind)).toHaveCount(1)
    await deliver(page, app, extracted, name)
    await deliver(page, app, reader)
  })
  expect(Buffer.compare(await readFile(extracted), bytes)).toBe(0)

  await offline(reader, async page => {
    const deck = page.frameLocator('[data-block] iframe')
    const slide = deck.frameLocator('#view-0')
    const player = slide.locator(kind)
    const shape = slide.locator('[data-el="3"]')
    if (kind === 'video') {
      await expect(shape).toBeHidden()
      await slide.locator('[data-el="2"]').click()
      await expect(shape).toBeVisible()
      await expect(player).toBeVisible()
    }
    const play = async () => {
      if (kind === 'audio') await slide.getByRole('button', { name: '播放音频' }).click()
      else await player.evaluate(async (v: HTMLVideoElement) => { v.muted = true; await v.play() })
    }
    const clock = () => player.evaluate((v: HTMLMediaElement) => v.currentTime)
    const paused = () => player.evaluate((v: HTMLMediaElement) => v.paused)
    await play()
    await expect.poll(clock).toBeGreaterThan(0.1)
    expect(await player.evaluate((v: HTMLMediaElement) => v.duration)).toBeGreaterThan(0)
    if (kind === 'video') {
      expect(await player.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0)
      await player.evaluate((v: HTMLVideoElement) => v.pause())
      expect(await paused()).toBe(true)
      const stopped = await clock()
      await play()
      await expect.poll(clock).toBeGreaterThan(stopped + 0.05)
    }
    await deck.getByRole('radio', { name: '第 2 页' }).click()
    await expect(deck.frameLocator('#view-1').locator('svg').first()).toContainText('第二页')
    await expect.poll(paused).toBe(true)
    await deck.getByRole('radio', { name: '第 1 页' }).click()
    if (kind === 'video') await expect(shape).toBeVisible()
    await play()
    await expect.poll(() => player.evaluate((v: HTMLMediaElement) => !v.paused && v.currentTime > 0.1)).toBe(true)
    expect(await player.evaluate((v: HTMLMediaElement) => v.error?.message)).toBeUndefined()
  })
})

function wave(): Uint8Array {
  const count = 16000
  const bytes = new Uint8Array(44 + count * 2), view = new DataView(bytes.buffer)
  const chars = (offset: number, value: string) => [...value].forEach((char, index) => { bytes[offset + index] = char.charCodeAt(0) })
  chars(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); chars(8, 'WAVE'); chars(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  chars(36, 'data'); view.setUint32(40, count * 2, true)
  for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 440 * i / 8000) * 8000), true)
  return bytes
}
