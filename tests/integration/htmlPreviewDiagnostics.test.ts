// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

it('shows real preview errors without blocking interaction and retires repaired or scrollable button hints', async () => {
  const [editor, agent] = await Promise.all(['tests/helpers/htmlShortcutBrowserHarness.tsx', 'src/player/htmlPreview/htmlPreviewAgent.ts']
    .map((file, index) => build({ entryPoints: [file], bundle: true, format: 'iife', platform: 'browser',
      globalName: index ? undefined : 'Preview', target: 'es2022', write: false, outfile: 'fixture.js',
      loader: { '.css': 'css' }, logLevel: 'error' })))
  const source = `<script>throw new Error('计分表未初始化')</script>
    <style>main { position:relative;width:220px;height:60px;overflow:hidden }
      #start { position:absolute;left:10px;top:10px;width:120px;height:40px }
      #cover { position:absolute;inset:0;background:white }
      #cover span { position:absolute;left:50px;top:20px }</style>
    <main><button id="start">开始</button><div id="cover"><span>加载中</span></div></main>
    <button id="reset">重试</button><img id="photo" alt="合照" src="data:image/png,broken">
    <img alt="预留位置"><button hidden>未显示</button>
    <script>
      reset.onclick = () => {
        cover.style.width = '90px'
        photo.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
      }
      start.onclick = () => { start.style.top = '100px' }
    </script>`
  const initial = { documentId: 'page', epoch: 'one', revision: 1,
    binding: { kind: 'untitled', suggestedName: '活动.html' }, model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0 } satisfies DocumentSnapshot
  const lease = { leaseId: 'preview', loadId: 'load', documentId: initial.documentId, epoch: initial.epoch,
    revision: initial.revision, bindingVersion: 0, url: 'http://preview.test/frame' }
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(4000)
    await page.route('http://localhost/editor', route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><style>html,body,#editor,.html-preview-pane{margin:0;width:100%;height:100%}</style><div id="editor"></div>' }))
    await page.route(lease.url, route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><script>' + agent.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script') + '</script>' + source }))
    await page.goto('http://localhost/editor')
    for (const file of editor.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
      else await page.addScriptTag({ content: file.text })
    }
    await page.evaluate(({ initial, lease }) => {
      ;(window as any).Preview.mountHtmlShortcutHarness(document.getElementById('editor'), initial, lease)
    }, { initial, lease })
    const hint = page.getByRole('status').filter({ hasText: '预览提示' })
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    await hint.filter({ hasText: '计分表未初始化' }).waitFor()
    expect(await hint.innerText()).toMatch(/图片加载失败.*合照.*开始.*挡住/)
    await frame.getByText('重试').click()
    await expect.poll(() => hint.innerText()).toMatch(/计分表未初始化$/)
    await frame.getByText('开始').click({ position: { x: 110, y: 20 } })
    await hint.filter({ hasText: '被裁到可见范围外' }).waitFor()
    await frame.locator('main').evaluate(element => { element.style.overflow = 'auto' })
    await expect.poll(() => hint.innerText()).toMatch(/计分表未初始化$/)
    await page.getByRole('button', { name: '关闭预览提示' }).click()
    expect(await hint.count()).toBe(0)
  } finally { await browser.close() }
}, 20_000)
