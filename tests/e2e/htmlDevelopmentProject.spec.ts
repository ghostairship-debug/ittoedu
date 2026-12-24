import { chromium, expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import type { MessageBoxOptions } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { delimiter, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'
import { makeGlb } from '../integration/fixtures/makeGlb'
import { chooseM20Workspace, launchM20 } from './helpers/g20M20Harness'
import { closeM23, openM23Html } from './helpers/g20M23Harness'

const initial = '本周活动', edited = '本周活动安排'
const entry = 'index.html'
type Service = { pid: number; port: number; lifecycle: string }
type FixtureMain = typeof globalThis & { devPrompts: string[] }

function writeViteDevFixture(root: string) {
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src/双翼.glb'), makeGlb())
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'local-vite-check', private: true, scripts: { dev: 'vite' } }))
  writeFileSync(join(root, entry), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>活动</title></head>
<body style="margin:32px;font:20px sans-serif"><main id="root">等待项目启动</main>
<script type="module" src="/src/main.ts"></script></body></html>`)
  writeFileSync(join(root, 'src/main.ts'), `
const activity: { title: string, room: string } = { title: '${initial}', room: '二楼阅览室' }
const title = document.createElement('h1')
title.id = 'title'
title.textContent = activity.title
const button = document.createElement('button'), answer = document.createElement('output')
button.textContent = '查看地点'
button.onclick = () => { answer.textContent = activity.room }
document.getElementById('root')!.replaceChildren(title, button, answer)
if (import.meta.env.DEV) {
  // Only the running preview knows which file the author chose.
  const choose = document.createElement('button')
  choose.textContent = '读取模型'
  choose.onclick = async () => {
    const part = ['双翼', 'glb'].join('.')
    const bytes = await (await fetch('/src/' + part)).arrayBuffer()
    const size = new DataView(bytes).getUint32(12, true)
    const model = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, size)))
    answer.textContent = '右翼 X ' + model.nodes[1].translation[0]
  }
  document.getElementById('root')!.append(choose)
}
`)
  // Observe the real Vite listener chosen by the desktop app, without running a second server.
  writeFileSync(join(root, 'vite.config.mjs'), `
import { appendFileSync } from 'node:fs'
appendFileSync('.launches', process.pid + '\\n')
export default {
  cacheDir: '.vite-cache',
  server: { watch: null, hmr: false },
  plugins: [{ name: 'record-listener', configureServer({ httpServer }) {
    httpServer.once('listening', () => {
      const info = { pid: process.pid, port: httpServer.address().port, lifecycle: process.env.npm_lifecycle_event }
      appendFileSync('.listeners', JSON.stringify(info) + '\\n')
    })
  }}]
}
`)
}

async function answerProjectPrompts(app: ElectronApplication, output: string) {
  await app.evaluate(({ dialog }, filePath) => {
    const prompts: string[] = []
    ;(globalThis as FixtureMain).devPrompts = prompts
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    dialog.showMessageBox = async (...args: unknown[]) => {
      const { title, message, detail, buttons } = args.at(-1) as MessageBoxOptions
      const text = [title, message, detail].join('\n')
      if (title === '从已有构建导出离线网页' && buttons?.[0] === '使用已有构建') {
        prompts.push(text)
        return { response: 0, checkboxChecked: false }
      }
      if (!text.includes('npm run dev') || buttons?.[0] !== '取消' || buttons[1] !== '启动开发服务')
        throw new Error('Unexpected launch prompt: ' + text)
      prompts.push(text)
      return { response: prompts.length === 1 ? 0 : 1, checkboxChecked: false }
    }
  }, output)
}

function processAlive(pid: number) {
  try { process.kill(pid, 0); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error }
}

function portOpen(port: number) {
  return new Promise<boolean>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', error => {
      if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') resolve(false)
      else reject(error)
    })
  })
}

async function expectStopped(service: Service) {
  await expect.poll(async () => ({ process: processAlive(service.pid), port: await portOpen(service.port) }))
    .toEqual({ process: false, port: false })
}

async function checkProject(app: ElectronApplication, editor: Locator, expected: string) {
  const preview = editor.frameLocator('iframe[title="HTML 预览"]')
  await expect(preview.locator('#title')).toHaveText(expected, { timeout: 20_000 })
  await app.evaluate(async ({ BrowserWindow }) => {
    await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
  })
  await preview.getByRole('button', { name: '查看地点' }).click()
  await expect(preview.locator('output')).toHaveText('二楼阅览室')
  return preview
}

test('Vite saves an inline edit to its module, stops with its tab and distinguishes a previously built page', async ({}, info) => {
  test.setTimeout(150_000)
  const directory = info.outputDir, project = info.outputPath('project')
  writeViteDevFixture(project)
  // This fixture predates all edits. The app must use the existing build without running a build command.
  await build({ root: project, configFile: false, envFile: false, cacheDir: '.vite-cache',
    logLevel: 'error', build: { emptyOutDir: false } })
  const delivery = info.outputPath('delivery'), output = join(delivery, 'offline.html')
  mkdirSync(delivery)
  // npm run dev inherits the installed Vite binary; the disposable project needs no installation.
  const previous = process.env.PATH!
  process.env.PATH = resolve(__dirname, '../../node_modules/.bin') + delimiter + previous
  const { app, page } = await launchM20({ directory, workspace: project, profile: info.outputPath('author') })
    .finally(() => { process.env.PATH = previous })
  let activeService: Service | undefined
  try {
    await chooseM20Workspace(app, page, project)
    await answerProjectPrompts(app, output)
    let editor = await openM23Html(page, entry)
    const button = (label: string) => editor.getByRole('button', { name: label, exact: true })
    const closeTab = page.getByRole('button', { name: '关闭 index.html', exact: true })
    const prompts = () => app.evaluate(() => (globalThis as FixtureMain).devPrompts)
    const start = async (count: number, heading: string) => {
      await button('启动开发服务').click()
      await expect.poll(prompts).toHaveLength(count + 1)
      await expect(button('停止开发服务')).toBeEnabled({ timeout: 20_000 })
      const view = await checkProject(app, editor, heading)
      const runs = readFileSync(join(project, '.listeners'), 'utf8').trim().split('\n')
      expect(runs).toHaveLength(count)
      const service = JSON.parse(runs[count - 1]) as Service
      activeService = service
      expect(service.lifecycle).toBe('dev')
      expect((await prompts())[count]).toContain(`npm run dev -- --host 127.0.0.1 --port ${service.port} --strictPort`)
      expect(processAlive(service.pid)).toBe(true)
      expect(await portOpen(service.port)).toBe(true)
      return { service, view }
    }
    await button('启动开发服务').click()
    await expect.poll(prompts).toHaveLength(1)
    await expect(button('启动开发服务')).toBeEnabled()
    expect(existsSync(join(project, '.launches'))).toBe(false)

    const first = await start(1, initial)
    await button('编辑').click()
    await first.view.locator('#title').dblclick()
    const input = editor.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await input.fill(edited)
    await input.press('Escape')
    await expect(first.view.locator('#title')).toHaveText(edited)
    await button('完成编辑').click()
    await button('停止开发服务').click()
    await expectStopped(first.service)
    await expect(editor.locator('.lesson-document-status:visible')).toHaveText(/1 份脚本未存/)
    await button('保存网页和脚本').click()
    await expect(editor.locator('.lesson-document-status:visible')).toHaveText('已保存')
    expect(readFileSync(join(project, 'src/main.ts'), 'utf8')).toContain(edited)
    expect(readFileSync(join(project, entry), 'utf8')).not.toContain(edited)
    await closeTab.click()
    await expect(editor).toHaveCount(0)

    editor = await openM23Html(page, entry)
    await expect(button('启动开发服务')).toBeEnabled()
    expect(await prompts()).toHaveLength(2)
    const second = await start(2, edited)
    await editor.screenshot({ path: info.outputPath('development-reopened.png') })
    await expect(button('编辑模型')).toHaveCount(0)
    const readModel = second.view.getByRole('button', { name: '读取模型' })
    await readModel.click()
    await expect(second.view.locator('output')).toHaveText('右翼 X 3')
    await expect(button('编辑模型')).toBeVisible()
    // Discovering this file must not reload the page and lose its interactive state.
    await expect(second.view.locator('output')).toHaveText('右翼 X 3')
    await button('编辑模型').click()
    const model = page.locator('.media-file-editor:visible')
    await model.getByLabel('模型节点', { exact: true }).selectOption('1')
    const x = model.getByRole('spinbutton', { name: '位置 X' })
    await x.fill('1.75')
    await x.press('Control+s')
    await expect(model.locator('.media-file-editor__status')).toContainText('已保存')
    await page.locator('.workspace-document-tabs').getByRole('tab', { name: /^index\.html/ }).click()
    await editor.getByLabel('预览更多操作', { exact: true }).click()
    await button('重新加载预览').click()
    await expect(button('编辑模型')).toHaveCount(0)
    await expect(second.view.locator('output')).toBeEmpty()
    // Submit the new iframe's hit-test surface in the background Electron window.
    await checkProject(app, editor, edited)
    await readModel.click()
    await expect(second.view.locator('output')).toHaveText('右翼 X 1.75')
    await expect(second.view.locator('#title')).toHaveText(edited)
    await expect(button('编辑模型')).toBeVisible()
    expect(processAlive(second.service.pid)).toBe(true)
    await editor.screenshot({ path: info.outputPath('development-model.png') })
    await closeTab.click()
    await expect(editor).toHaveCount(0)
    await expectStopped(second.service)

    // Open the source entry, not dist/index.html. Offline delivery must work with the dev process gone.
    editor = await openM23Html(page, entry)
    await button('导出离线网页').click()
    await expect(editor.getByRole('status').filter({ hasText: 'offline.html' })).toBeVisible()
    expect((await prompts())[3]).toMatch(/dist[\\/]index\.html/)
    expect((await prompts())[3]).toContain('可能缺少后续源码修改')
    expect(readdirSync(delivery)).toEqual(['offline.html'])
    await info.attach('Vite launches', { body: JSON.stringify({ prompts: await prompts(), services: [first.service, second.service] }), contentType: 'application/json' })
  } catch (error) {
    await page.screenshot({ path: info.outputPath('development-failure.png') }).catch(() => {})
    const stop = page.getByRole('button', { name: '停止开发服务', exact: true })
    if (await stop.isVisible()) {
      await stop.click({ timeout: 3000 }).catch(() => {})
      if (activeService) await expectStopped(activeService).catch(() => {})
    }
    throw error
  } finally { await closeM23(app) }

  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const offline = await browser.newPage({ offline: true })
    await offline.goto(pathToFileURL(output).href)
    // An explicit previous build has its original script. This edit went
    // directly into main.ts, so no second entry overlay should shadow it.
    await expect(offline.locator('#title')).toHaveText(initial)
    await offline.getByRole('button', { name: '查看地点' }).click()
    await expect(offline.locator('output')).toHaveText('二楼阅览室')
    await offline.screenshot({ path: info.outputPath('development-offline.png') })
  } finally { await browser.close() }
})
