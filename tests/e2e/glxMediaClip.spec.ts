import { expect, test, type Locator } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { action, active, filesFixture, openFile, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, hit, preview, writeCanvas } from './helpers/glxLiveCanvas'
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
  await video.evaluate((el: HTMLVideoElement) => {
    el.dataset.ends = '0'
    el.addEventListener('ended', () => { el.dataset.ends = String(Number(el.dataset.ends) + 1) })
    return el.play()
  })
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true)
  expect(await clock()).toBeCloseTo(1.2, 2)
  await expect(video).toHaveAttribute('data-ends', '1')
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
    const track = panel.getByRole('group', { name: '音视频与音轨', exact: true })
    await expect(track.getByRole('button', { name: 'motion.webm', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await frame.locator('video').evaluate((v: HTMLVideoElement) => new Promise<void>(resolve => {
      v.addEventListener('seeked', () => resolve(), { once: true })
      v.currentTime = .7
    }))
    await hit(canvas(page).locator('.glx-surface-block iframe'), 'video', true)
    const editor = page.getByRole('region', { name: '视频片段编辑' })
    const original = editor.frameLocator('iframe').locator('video')
    await expect(original).toHaveAttribute('src', /^glx-media:\/\/stream\//)
    await expect(editor.getByLabel('原片播放头')).toBeEnabled()
    await editor.getByLabel('入点（秒）').fill('0.4')
    await editor.getByLabel('出点（秒）').fill('1.2')
    await editor.getByRole('button', { name: 'AI 修改', exact: true }).click()
    const proposal = page.getByRole('dialog', { name: '音视频片段 AI 修改' })
    await expect(proposal.getByLabel('AI 修改要求')).toBeVisible()
    await proposal.getByRole('button', { name: '关闭 AI 卡' }).click()
    await editor.getByRole('button', { name: '加入对话' }).click()
    await expect(page.locator('.execution-assistant__reference-summary')).toContainText('0:00.400')
    await expect(editor.getByRole('button', { name: '应用到工程' })).toBeEnabled()
    await page.screenshot({ path: info.outputPath('video-reference.png') })
    await expect(page.getByRole('button', { name: '展开对话', exact: true })).toBeVisible()
    await editor.getByRole('button', { name: '预览片段', exact: true }).click()
    await expect.poll(() => original.evaluate((v: HTMLVideoElement) => v.paused ? v.currentTime : -1)).toBeCloseTo(1.2, 2)
    await editor.getByRole('button', { name: '完成', exact: true }).click()
    await expect(panel.getByLabel('出点（秒）')).toHaveValue('1.2')
    await expect(frame.locator('video')).toHaveAttribute('data-clip-start', '0.4')
    await expect.poll(() => frame.locator('video').evaluate((v: HTMLVideoElement) => v.paused ? v.currentTime : -1)).toBeCloseTo(.7, 2)
    await panel.getByRole('button', { name: '清除裁剪', exact: true }).click()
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

test('共享音频双击裁剪，分离字幕、单步撤销和保存冷开互不串轨', async ({}, info) => {
  test.setTimeout(100_000)
  const files = filesFixture(info), project = resolve(files.workspace, '片段.glx')
  // One second of mono 8 kHz PCM silence. The first and second players use the same original.
  const audio = Buffer.alloc(16044)
  audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34)
  audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40)
  const captions = 'WEBVTT\n\n00:00.100 --> 00:00.900\n推开窗\n'
  await writeCanvas(project, [{ id: 'p', title: '声音', source: '<p>两处共用</p>' }],
    ['first', 'second'].map((id, i) => ({ id, shared: true, pageId: 'p', path: 'clip.wav', captions: 'words.vtt',
      frame: { x: 300, y: 170 + i * 240, w: 620, h: 140, z: i + 1 } })),
    { 'clip.wav': audio, 'words.vtt': Buffer.from(captions) })
  const disk = async () => modelToProjectData(await readGlxModel(project))
  await withFiles(files, async desktop => {
    const { page } = desktop
    await openFile(desktop, project)
    const world = active(page).locator('.glx-surface-world')
    const first = canvasFrame(page, 'first'), other = canvasFrame(page, 'second').contentFrame().locator('audio')
    await expect(first).toBeVisible()
    await active(page).getByRole('button', { name: '放大', exact: true }).click()
    const zoom = await world.getAttribute('data-zoom')
    await hit(first, 'audio', true)
    const editor = page.getByRole('region', { name: '音频片段编辑' })
    await expect(editor.getByLabel('原片播放头')).toBeEnabled()
    await editor.getByLabel('入点（秒）').fill('0.2')
    await editor.getByLabel('出点（秒）').fill('0.8')
    await editor.getByLabel('播放倍速').selectOption('2')
    await editor.getByRole('button', { name: '完成' }).click()
    await expect(world).toHaveAttribute('data-zoom', zoom!)
    await expect(first.contentFrame().locator('audio')).toHaveAttribute('data-clip-start', '0.2')
    await expect(other).not.toHaveAttribute('data-clip-start')
    await expect(other).not.toHaveAttribute('data-rate')
    await hit(first, 'audio', true)
    const body = editor.getByLabel('第 1 条字幕')
    await body.fill('推开门')
    await expect(editor.getByRole('group', { name: '当前字幕操作' })).toBeVisible()
    await editor.screenshot({ path: info.outputPath('audio-cue.png') })
    await editor.getByRole('button', { name: '删除此句' }).click()
    await expect(body).toHaveCount(0)
    await editor.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(body).toHaveValue('推开门')
    await editor.getByRole('button', { name: '应用到工程' }).click()
    await page.getByRole('button', { name: '只改此处' }).click()
    await expect(editor.getByLabel('字幕文件')).toHaveValue('words-copy.vtt')
    await editor.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(editor.getByLabel('字幕文件')).toHaveValue('words.vtt')
    await expect(body).toHaveValue('推开窗')
    await expect(editor.getByLabel('字幕文件').locator('option')).toHaveCount(2)
    await expect(editor.getByLabel('播放倍速')).toHaveValue('2')
    expect((await disk()).canvas.blocks[0].clip).toBeUndefined()
    await editor.getByRole('button', { name: '重做', exact: true }).click()
    await expect(body).toHaveValue('推开门')
    await editor.getByRole('button', { name: '完成' }).click()
    await save(page)
  })
  const saved = await disk()
  expect(saved.canvas.blocks.map(b => [b.path, b.captions, b.clip, b.media?.playbackRate])).toEqual([
    ['clip.wav', 'words-copy.vtt', { start: .2, end: .8 }, 2], ['clip.wav', 'words.vtt', undefined, undefined],
  ])
  expect(saved.files['words.vtt']).toBe(captions)
  expect(saved.files['words-copy.vtt']).toBe(captions.replace('窗', '门'))
  expect([...Object.keys(saved.files), ...saved.manifest.media ?? []].filter(f => f.endsWith('.wav'))).toEqual(['clip.wav'])
  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    await openFile(desktop, project)
    await hit(canvasFrame(desktop.page, 'first'), 'audio', true)
    const editor = desktop.page.getByRole('region', { name: '音频片段编辑' })
    await expect(editor.getByLabel('第 1 条字幕')).toHaveValue('推开门')
    await expect(editor.getByLabel('播放倍速')).toHaveValue('2')
  })
})
