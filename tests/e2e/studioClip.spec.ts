import { expect, test, type ElectronApplication, type Locator, type TestInfo } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'
import { studioProposalModel } from './helpers/studioProposalModel'

test.use({ trace: 'off', video: 'off' })

function silentWav() {
  const bytes = Buffer.alloc(44 + 3 * 16000)
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40)
  return bytes
}

const vtt = `WEBVTT

00:00:00.250 --> 00:00:00.900
开场

00:00:01.100 --> 00:00:01.950
收尾

00:00:02.100 --> 00:00:02.300
区间外

`
const samples = [
  { name: '广播.wav', mimeType: 'audio/wav', buffer: silentWav, start: '0.5', end: '1.6', offset: '0.2',
    firstEnd: '600', secondStart: '800', videoWidth: 0 },
  { name: '演示.webm', mimeType: 'video/webm', buffer: () => readFileSync(resolve('tests/fixtures/r18CommonTasks/materials/motion.webm')),
    start: '0.4', end: '1.5', offset: '-0.1', firstEnd: '400', secondStart: '600', videoWidth: 320 },
]
type Sample = typeof samples[number]

type Model = Awaited<ReturnType<typeof studioProposalModel>>
async function desktop(info: TestInfo, step: string, body: (app: ElectronApplication, clip: Locator, model?: Model) => Promise<void>) {
  const directory = info.outputPath(step), workspace = info.outputPath('workspace')
  for (const folder of [directory, workspace]) mkdirSync(folder, { recursive: true })
  if (step === 'launch-0') writeFileSync(join(workspace, '解说.vtt'), vtt)
  const { app, page } = await launchM20({ directory, workspace, profile: info.outputPath('profile') },
    { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  const errors: string[] = []
  let model: Model | undefined
  page.on('pageerror', error => errors.push(error.message))
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    if (step === 'launch-0') model = await studioProposalModel(page)
    await page.context().setOffline(true)
    await chooseM20Workspace(app, page, workspace)
    await page.getByLabel('新建标签页', { exact: true }).click()
    const menu = page.locator('.lesson-new-tab-popover')
    await menu.getByRole('button', { name: '分镜剪辑' }).click()
    const studio = page.getByRole('region', { name: '视频分镜' })
    await studio.getByRole('button', { name: '更多', exact: true }).click()
    await studio.getByRole('button', { name: '单片段裁剪' }).click()
    const clip = page.getByRole('dialog', { name: '单片段裁剪' })
    await expect(clip.getByLabel('选择原片')).toBeEnabled()
    await body(app, clip, model)
    await clip.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(clip).toHaveCount(0)
    expect(errors).toEqual([])
  } finally { await model?.close(); await closeM20(app) }
}

async function applyClipProposal(clip: Locator, model: Model, request: string, patch: Record<string, string | number>) {
  model.reply({ changes: [{ id: 1, patch }] })
  await clip.getByRole('button', { name: 'AI 修改', exact: true }).click()
  const card = clip.page().locator('.studio-object-ai')
  await card.getByLabel('AI 修改要求').fill(request)
  await card.getByRole('button', { name: '发送', exact: true }).click()
  await card.getByRole('button', { name: '应用修改' }).click()
  await card.getByRole('button', { name: '关闭 AI 卡' }).click()
  const prompt = JSON.stringify(model.requests.at(-1)?.messages)
  expect(prompt).toContain(request)
  expect(prompt).not.toContain('data:audio/')
  return prompt
}

async function checkClip(clip: Locator, sample: Sample) {
  await expect(clip.getByText(sample.name, { exact: true })).toBeVisible()
  await expect(clip.getByLabel('入点（秒）')).toHaveValue(sample.start)
  await expect(clip.getByLabel('出点（秒）')).toHaveValue(sample.end)
  await expect(clip.getByLabel('字幕偏移（秒）')).toHaveValue(sample.offset)
  const player = clip.locator('video')
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) =>
    node.readyState >= 1 && node.duration > 2 ? node.videoWidth : -1)).toBe(sample.videoWidth)
  await player.evaluate((node: HTMLVideoElement) => {
    const output = node.parentElement!.querySelector('output')!
    const cues: string[] = []
    const observer = new MutationObserver(() => {
      if (output.textContent) cues.push(output.textContent)
    })
    observer.observe(output, { childList: true, subtree: true, characterData: true })
    node.addEventListener('playing', () => {
      if (output.textContent) cues.push(output.textContent)
      node.dataset.started = String(node.currentTime)
    }, { once: true })
    node.addEventListener('pause', () => {
      observer.disconnect()
      node.dataset.cues = [...new Set(cues)].join(' · ')
      node.dataset.ended = String(node.currentTime)
    }, { once: true })
  })
  await clip.getByRole('button', { name: '预览片段' }).click()
  await expect(player).toHaveAttribute('data-cues', '开场 · 收尾')
  const started = Number(await player.getAttribute('data-started')), ended = Number(await player.getAttribute('data-ended'))
  expect(Math.abs(started - Number(sample.start))).toBeLessThan(0.08)
  expect(Math.abs(ended - Number(sample.end)), 'Playback stopped at ' + ended + 's for end point ' + sample.end + 's').toBeLessThan(0.08)
}

async function exportTrack(app: ElectronApplication, clip: Locator, sample: Sample, file: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
  await clip.getByRole('button', { name: '导出对轴字幕' }).click()
  await expect.poll(() => existsSync(file)).toBe(true)
  expect(readFileSync(file, 'utf8').trim()).toBe(
    'WEBVTT\n\n00:00:00.000 --> 00:00:00.' + sample.firstEnd + '\n开场\n\n00:00:00.' +
    sample.secondStart + ' --> 00:00:01.100\n收尾')
}

test('workspace single clip keeps editable audio, video and source-clock VTT across cold starts', async ({}, info) => {
  test.setTimeout(180000)
  // File objects only. After each process exit, the workspace owns the sole available copy.
  for (let step = 0; step <= samples.length; step++) {
    await desktop(info, 'launch-' + step, async (app, clip, model) => {
      if (step) {
        const previous = samples[step - 1]
        await checkClip(clip, previous)
        await exportTrack(app, clip, previous, info.outputPath('cold-' + step + '.vtt'))
      }
      const sample = samples[step]
      if (!sample) return
      await clip.getByLabel('选择原片').setInputFiles({ name: sample.name, mimeType: sample.mimeType, buffer: sample.buffer() })
      await expect(clip.getByLabel('出点（秒）')).not.toHaveValue('0')
      await clip.getByLabel('入点（秒）').fill(sample.start)
      const end = clip.getByLabel('出点（秒）')
      await end.fill('8')
      const save = clip.getByRole('button', { name: step ? '更新已存片段' : '保存片段' })
      await save.click()
      await expect(clip.getByRole('alert')).toContainText('裁剪区间须在原片时长内')
      await clip.getByRole('button', { name: '关闭提示' }).click()
      await expect(clip.getByRole('alert')).toHaveCount(0)
      await expect(end).toHaveValue('8')
      await end.fill(sample.end)
      await clip.getByLabel('WebVTT 字幕').setInputFiles(info.outputPath('workspace', '解说.vtt'))
      await clip.getByLabel('字幕偏移（秒）').fill(sample.offset)
      await expect(clip.getByText('已载入 3 条字幕')).toBeVisible()
      if (model) {
        const undo = clip.getByRole('button', { name: '撤销', exact: true })
        const range = await applyClipProposal(clip, model, '把出点设为 1.7 秒', { end: 1.7 })
        expect(range).toContain(sample.name)
        await expect(end).toHaveValue('1.7')
        await undo.click()
        await expect(end).toHaveValue(sample.end)
        const first = clip.getByLabel('第 1 条字幕')
        await first.fill('开场手改')
        const cue = await applyClipProposal(clip, model, '把当前字幕改为序章', { caption: '序章' })
        expect(cue).toContain('开场手改')
        await expect(first).toHaveValue('序章')
        await expect(clip.getByLabel('第 2 条字幕')).toHaveValue('收尾')
        await clip.screenshot({ path: info.outputPath('clip-actions.png') })
        await clip.getByRole('button', { name: '删除此句' }).click()
        await expect(first).toHaveValue('收尾')
        await undo.click()
        await expect(first).toHaveValue('序章')
        await undo.click()
        await expect(first).toHaveValue('开场手改')
        await undo.click()
        await expect(first).toHaveValue('开场')
        await first.focus()
        await clip.getByRole('button', { name: '加入对话' }).click()
        const page = clip.page(), studio = page.getByRole('region', { name: '视频分镜' })
        await expect(clip).toHaveCount(0)
        await expect(page.locator('.execution-assistant__reference-summary')).toContainText('第 1 条字幕')
        await expect(page.getByRole('button', { name: '展开对话', exact: true })).toBeVisible()
        await studio.getByRole('button', { name: '更多', exact: true }).click()
        await studio.getByRole('button', { name: '单片段裁剪' }).click()
        await expect(first).toHaveValue('开场')
      }
      await checkClip(clip, sample)
      await exportTrack(app, clip, sample, info.outputPath('before-' + step + '.vtt'))
      await save.click()
      await expect(clip.getByText('片段已保存到本工作区。')).toBeVisible()
    })
  }
})
