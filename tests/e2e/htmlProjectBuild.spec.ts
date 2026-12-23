import { chromium, expect, test, type ElectronApplication } from '@playwright/test'
import type { MessageBoxOptions } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chooseM20Workspace, launchM20 } from './helpers/g20M20Harness'
import { closeM23, openM23Html } from './helpers/g20M23Harness'

type Prompts = typeof globalThis & { buildChoices: string[] }
const edited = '周五读书会'

function writeViteBuildFixture(root: string) {
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'dist'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    private: true, scripts: { dev: 'vite', build: 'vite build' },
  }))
  // The cached release deliberately disagrees with the source and with the editor.
  writeFileSync(join(root, 'dist/index.html'), `<h1 id="heading">上周活动</h1>
    <button onclick="document.querySelector('output').textContent='一楼礼堂'">查看地点</button><output></output>`)
  writeFileSync(join(root, 'index.html'), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <style>
      body{font:18px/1.55 sans-serif;color:#123f39;margin:48px;background:#f4f7f6}
      h1{font-size:34px} button{font:inherit;color:white;background:#146b58;border:none;padding:7px 16px;border-radius:7px}
      output{margin-left:18px}
    </style></head><body><main>等待项目启动</main><script type="module" src="/src/main.ts"></script></body></html>`)
  writeFileSync(join(root, 'src/main.ts'), `
    const meeting: { title: string, room: string } = { title: '本周活动', room: '三楼阅览室' }
    const heading = document.createElement('h1'), button = document.createElement('button'), answer = document.createElement('output')
    heading.id = 'heading'
    heading.textContent = meeting.title
    button.textContent = '查看地点'
    button.onclick = () => { answer.textContent = meeting.room }
    document.querySelector('main')!.replaceChildren(heading, button, answer)
  `)
  writeFileSync(join(root, 'vite.config.mjs'), `
    import { appendFileSync, existsSync } from 'node:fs'
    import { resolve } from 'node:path'
    // Builds run from separate disposable copies. Observe all starts in the
    // fixture directory so cancellation and the next run share one probe.
    const probe = ${JSON.stringify(root)}
    appendFileSync(resolve(probe, '.starts'), process.env.npm_lifecycle_event + '\\n')
    export default {
      cacheDir: '.vite-cache', server: { watch: null, hmr: false },
      plugins: [{ name: 'observe-output', apply: 'build', configResolved(config) {
        const log = resolve(probe, '.builds')
        const firstBuild = !existsSync(log)
        appendFileSync(log, JSON.stringify({ pid: process.pid, outDir: resolve(config.root, config.build.outDir) }) + '\\n')
        // Hold the first real invocation until the user aborts it. The next build runs normally.
        if (firstBuild) return new Promise(resolve => setTimeout(resolve, 45000))
      } }]
    }
  `)
}

async function answerDialogs(app: ElectronApplication, output: string) {
  await app.evaluate(({ dialog }, filePath) => {
    const choices: string[] = []
    ;(globalThis as Prompts).buildChoices = choices
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    dialog.showMessageBox = async (...args: unknown[]) => {
      const { title, message, detail, buttons = [], cancelId, defaultId } = args.at(-1) as MessageBoxOptions
      const prompt = [title, message, detail].join('\n')
      if (prompt.includes('npm run dev') && buttons.includes('启动开发服务'))
        return { response: buttons.indexOf('启动开发服务'), checkboxChecked: false }
      const action = choices.length === 0 ? '构建并导出' : '构建当前稿'
      if (title !== '构建并导出离线网页' || !buttons.includes(action) || !buttons.includes('使用已有构建')
        || cancelId === undefined || buttons[cancelId] !== '取消' || defaultId !== cancelId) throw new Error('意外的构建对话框 ' + prompt)
      choices.push(prompt)
      return { response: choices.length === 1 ? cancelId : buttons.indexOf(action), checkboxChecked: false }
    }
  }, output)
}

test('confirmed Vite build exports current code with an unsaved visual edit and preserves the old release', async ({}, info) => {
  test.setTimeout(150_000)
  const workspace = info.outputPath('项目 副本'), delivery = info.outputPath('delivery'), output = join(delivery, 'offline.html')
  writeViteBuildFixture(workspace)
  mkdirSync(delivery)
  const previous = process.env.PATH!
  process.env.PATH = resolve(__dirname, '../../node_modules/.bin') + delimiter + previous
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
    .finally(() => { process.env.PATH = previous })
  const read = (file: string) => readFileSync(join(workspace, file), 'utf8')
  const builds = () => read('.builds').trim().split(/\r?\n/).map(row => JSON.parse(row) as { pid: number; outDir: string })
  try {
    await chooseM20Workspace(app, page, workspace)
    await answerDialogs(app, output)
    const editor = await openM23Html(page, 'index.html')
    const button = (name: string) => editor.getByRole('button', { name, exact: true })
    const prompts = () => app.evaluate(() => (globalThis as Prompts).buildChoices)

    await button('导出离线网页').click()
    await expect.poll(prompts).toHaveLength(1)
    await expect(button('导出离线网页')).toBeEnabled()
    expect(existsSync(join(workspace, '.starts'))).toBe(false)
    expect(readdirSync(delivery)).toEqual([])

    await button('启动开发服务').click()
    const view = editor.frameLocator('iframe[title="HTML 预览"]')
    await expect(view.locator('#heading')).toHaveText('本周活动', { timeout: 20_000 })
    await app.evaluate(async ({ BrowserWindow }) => {
      await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    })
    await button('编辑').click()
    await view.locator('#heading').dblclick()
    const input = editor.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await input.fill(edited)
    await input.press('Escape')
    await expect(view.locator('#heading')).toHaveText(edited)
    await button('完成编辑').click()
    await button('停止开发服务').click()
    await expect(button('启动开发服务')).toBeEnabled()
    await button('导出离线网页').click()
    await expect.poll(prompts).toHaveLength(2)
    await expect.poll(() => existsSync(join(workspace, '.builds')), { timeout: 20_000 }).toBe(true)
    const interrupted = builds()[0]!
    process.kill(interrupted.pid, 0)
    await button('取消构建').click()
    await expect.poll(() => {
      try { process.kill(interrupted.pid, 0); return false }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true; throw error }
    }).toBe(true)
    await expect(button('导出离线网页')).toBeEnabled()
    await expect(editor.locator('.toast[role="alert"]')).toHaveCount(0)
    expect(readdirSync(delivery)).toEqual([])
    expect(read('dist/index.html')).toContain('上周活动')

    await button('导出离线网页').click()
    await expect.poll(prompts).toHaveLength(3)
    await expect(editor.getByRole('status').filter({ hasText: 'offline.html' })).toBeVisible({ timeout: 40_000 })
    expect(read('.starts').trim().split(/\r?\n/)).toEqual(['dev', 'build', 'build'])
    const { outDir } = builds()[1]!
    expect(outDir).not.toBe(join(workspace, 'dist'))
    const confirmation = (await prompts())[2]!
    expect(confirmation).toContain(workspace)
    expect(confirmation).toMatch(/src[\\/]main\.ts/)
    expect(confirmation).toContain('vite build')
    expect(confirmation).toContain(`npm run build -- --outDir "${outDir}" --base ./`)
    expect(readdirSync(delivery)).toEqual(['offline.html'])
    expect(read('index.html')).toContain('src="/src/main.ts"')
    expect(read('index.html')).not.toContain(edited)
    expect(read('src/main.ts')).toContain("title: '本周活动', room: '三楼阅览室'")
    expect(readdirSync(join(workspace, 'dist'))).toEqual(['index.html'])
    expect(read('dist/index.html')).toContain('上周活动')
    expect(read('dist/index.html')).toContain('一楼礼堂')
  } catch (error) {
    await page.screenshot({ path: info.outputPath('build-failure.png') }).catch(() => {})
    const stop = page.getByRole('button', { name: '停止开发服务', exact: true })
    if (await stop.isVisible()) await stop.click({ timeout: 3000 }).catch(() => {})
    throw error
  } finally { await closeM23(app) }

  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const offline = await browser.newPage({ offline: true, viewport: { width: 620, height: 270 } })
    const url = pathToFileURL(output).href, errors: string[] = []
    offline.on('pageerror', error => errors.push(error.message))
    offline.on('request', request => {
      if (request.url() !== url && /^(file|https?):/.test(request.url())) errors.push(request.url())
    })
    await offline.goto(url)
    await expect(offline.locator('#heading')).toHaveText(edited)
    await offline.getByRole('button', { name: '查看地点' }).click()
    await expect(offline.locator('output')).toHaveText('三楼阅览室')
    expect(errors).toEqual([])
    await offline.screenshot({ path: info.outputPath('build-offline.png') })
  } finally { await browser.close() }
})
