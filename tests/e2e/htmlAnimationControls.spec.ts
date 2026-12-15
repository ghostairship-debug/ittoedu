import { chromium, expect, test, type FrameLocator, type Page } from '@playwright/test'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chooseM20Workspace, launchM20 } from './helpers/g20M20Harness'
import { closeM23, openM23Html } from './helpers/g20M23Harness'

const name = '匀速运动.html'
const source = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>匀速运动</title>
<style>
body{margin:32px;font:18px/1.6 sans-serif;color:#243844}
#track{width:264px;background:#e2eaf1;border-radius:12px}
#dot{width:24px;height:24px;background:#086b60;border-radius:50%;animation:move 12s linear forwards}
@keyframes move{from{transform:translateX(0)}to{transform:translateX(240px)}}
button{font:inherit;padding:4px 16px}output{margin-left:12px}
</style></head><body>
<h1>匀速运动</h1><div id="track"><div id="dot"></div></div>
<p>圆点最初向哪个方向运动？</p><button id="answer">向右</button><output id="result">未作答</output>
<script>document.getElementById('answer').onclick = () => { document.getElementById('result').textContent = '回答正确' }</script>
</body></html>`

const controls = (view: FrameLocator | Page) => view.getByRole('group', { name: '过场播放', exact: true })

async function exercisePlayback(view: FrameLocator | Page) {
  const group = controls(view)
  const button = (name: string) => group.getByRole('button', { name, exact: true })
  const progress = group.getByRole('slider', { name: '过场进度', exact: true })
  const dot = view.locator('#dot')
  // Measure the original page's painted displacement, independently of the controls' readout.
  const position = () => dot.evaluate(node => node.getBoundingClientRect().left - node.parentElement!.getBoundingClientRect().left)
  const result = view.locator('#result')
  await expect(result).toHaveText('未作答')
  await view.getByRole('button', { name: '向右', exact: true }).click()
  await expect(result).toHaveText('回答正确')

  await button('回到起点').click()
  await expect.poll(position).toBeCloseTo(0, 0)
  await progress.fill('6')
  await expect.poll(position).toBeCloseTo(120, 0)
  await button('继续').click()
  await expect.poll(position).toBeGreaterThan(124)
  await button('暂停').click()
  await expect(button('继续')).toBeVisible()
  const paused = await position()
  await dot.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  expect(await position()).toBeCloseTo(paused, 1)
  await button('倒放').click()
  await expect.poll(position).toBeLessThan(paused - 4)
  await button('回到起点').click()
  await expect.poll(position).toBeCloseTo(0, 0)
  await expect(progress).toHaveValue('0')
  await expect(result).toHaveText('回答正确')
}

test('an optional playback bar controls ordinary CSS motion without resetting an answer in preview and offline HTML', async ({}, info) => {
  test.setTimeout(90_000)
  const workspace = info.outputPath('workspace'), delivery = info.outputPath('delivery')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(delivery)
  writeFileSync(join(workspace, name), source)
  const exported = join(delivery, name)
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
  try {
    await chooseM20Workspace(app, page, workspace)
    const editor = await openM23Html(page, name), preview = editor.frameLocator('iframe[title="HTML 预览"]')
    const button = (label: string) => editor.getByRole('button', { name: label, exact: true })
    await expect(controls(preview)).toHaveCount(0)
    await button('添加播放条').click()
    await expect(controls(preview)).toBeVisible()
    await button('移除播放条').click()
    await expect(button('添加播放条')).toBeVisible()
    await expect(controls(preview)).toHaveCount(0)
    await button('撤销').click()
    await expect(button('移除播放条')).toBeVisible()
    await expect(controls(preview)).toBeVisible()
    // Submit the hidden Electron iframe's hit-test surface before using the mouse.
    await app.evaluate(async ({ BrowserWindow }) => {
      await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    })
    await exercisePlayback(preview)
    await editor.screenshot({ path: info.outputPath('animation-preview.png'), scale: 'css' })
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, exported)
    await button('导出离线网页').click()
    await expect(editor.getByRole('status').filter({ hasText: name })).toBeVisible()
    expect(readdirSync(delivery)).toEqual([name])
  } finally { await closeM23(app) }

  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const offline = await browser.newPage({ offline: true })
    await offline.goto(pathToFileURL(exported).href)
    await exercisePlayback(offline)
    await offline.screenshot({ path: info.outputPath('animation-offline.png') })
  } finally { await browser.close() }
})
