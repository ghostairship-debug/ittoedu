// @vitest-environment node
import { build } from 'esbuild'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { importGlxMedia } from '../../../src/main/workbench/glx/GlxInsert'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { glxPreviewHtmlResponse } from '../../../src/main/workbench/glx/GlxPreviewProtocol'
import { createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { desktopGlxMedia } from '../../../src/main/workbench/media/GlxMediaRangeProtocol'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { launchTestChromium } from '../../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {} }))

const host = `
  import { createRoot } from 'react-dom/client'
  import { GlxLiveFrame } from './src/renderer/glx/GlxLiveFrame'
  const root = createRoot(document.querySelector('main'))
  window.show = data => root.render(<GlxLiveFrame path="index.html" pageId="p" active
    playing={false} onError={console.error} {...data} />)
`
const source = `<!doctype html><style>
  .motion{animation:pulse 25s infinite} @keyframes pulse{50%{opacity:.5}}
  #still{animation-play-state:paused}
</style><script src="app.js"></script><body>
<button onclick="detail.style.display='block'; rows.prepend(rows.lastChild); this.textContent='已点'">打开</button>
<div id="detail" style="display:none" role="dialog"><input><h2 data-jump="p"><!--保留作者说明-->标题</h2></div>
<ol id="rows"><li data-key="a">同名</li><li data-key="b">同名</li></ol>
<span class="motion">活动</span><span class="motion" id="still">静止</span>
<template id="late"><img src="late.svg"></template>
<button onclick="this.after(late.content.cloneNode(true))">显示图片</button></body>`

it('preserves the actual running frame through text, geometry, timing, undo and redo, and surfaces stale edits', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3000)
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'in-memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic' })
  const views = new Map<string, Response>()
  let loads = 0
  await page.route('https://glx.invalid/**', async route => {
    loads++
    const response = views.get(route.request().url())!
    await route.fulfill({ body: await response.text(), headers: Object.fromEntries(response.headers) })
  })
  await page.setContent('<main style="position:relative"></main><style>iframe{width:600px;height:400px}</style>')
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
  const frame = page.frameLocator('iframe')
  const show = async (revision: number, html: string, playing = false, script = 'window.started=1') => {
    const project: ProjectData = {
      manifest: { schemaVersion: 2, projectId: 'test', title: '试运行', entry: 'index.html', exportPolicy: 'safe' },
      deck: { pages: [{ id: 'p', path: 'index.html', title: '首页', width: 600, height: 400 }], toc: [] },
      canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] }, files: { 'index.html': html, 'app.js': script,
        'late.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="6"/>' },
    }
    const url = 'https://glx.invalid/' + revision
    if (!views.has(url)) views.set(url, glxPreviewHtmlResponse(await renderGlxSource(project, 'index.html', {
      pageId: 'p', editing: true, renderOffice: async () => '', mediaUrl: () => '',
    }), 'GET'))
    await page.evaluate(data => Reflect.get(window, 'show')(data), { revision, url, project, source: html, playing })
  }
  const states = () => frame.locator('.motion').evaluateAll(items => items.map(el => el.getAnimations()[0]?.playState))
  await show(1, source, true)
  await frame.getByText('打开').click()
  await frame.locator('input').fill('未提交')
  await show(1, source)
  await expect.poll(states).toEqual(['paused', 'paused'])
  const point = await frame.locator('h2').evaluate(el => {
    const box = el.getBoundingClientRect()
    return { x: (box.x + 7) / innerWidth, y: (box.y + 10) / innerHeight }
  })
  const hit = (request: number, verify?: number) => page.evaluate(message => new Promise(resolve => {
    const target = document.querySelector('iframe')!.contentWindow!
    function receive(event: MessageEvent) {
      if (event.source !== target || event.data?.request !== message.request) return
      window.removeEventListener('message', receive)
      resolve(event.data)
    }
    window.addEventListener('message', receive)
    target.postMessage(message, '*')
  }), { type: 'glx.edit.activate', ...point, request, verify })
  expect(await hit(1)).toMatchObject({ type: 'glx.edit.hit', text: '标题', modal: true, inline: { offset: expect.any(Number) } })
  expect(await hit(2, 1)).toMatchObject({ type: 'glx.edit.hit', request: 2 })
  const amended = source.replace('标题', '新稿').replace('25s', '12s').replace('display:none', 'display:none;translate:8px')
    .replace('data-jump="p"', 'data-jump="elsewhere"')
  const second = amended.replace('data-key="b">同名', 'data-key="b">第二条')
  for (const [revision, html, title] of [[2, amended, '新稿'], [3, second, '新稿'], [4, source, '标题'], [5, second, '新稿']] as const) {
    await show(revision, html)
    await expect.poll(() => frame.locator('h2').textContent()).toBe(title)
    await expect.poll(() => frame.locator('li').allTextContents()).toEqual([html === second ? '第二条' : '同名', '同名'])
    await expect.poll(() => frame.locator('.motion').first().evaluate(el => getComputedStyle(el).animationDuration))
      .toBe(html === source ? '25s' : '12s')
  }
  expect(await frame.locator('#detail').evaluate(el => getComputedStyle(el).translate)).toBe('8px')
  expect(await frame.locator('h2').getAttribute('data-jump')).toBe('elsewhere')
  expect(await hit(3, 1)).toMatchObject({ type: 'glx.edit.miss', request: 3 })
  await show(5, second, true)
  await expect.poll(states).toEqual(['running', 'paused'])
  expect(await frame.locator('input').inputValue()).toBe('未提交')
  expect(await frame.locator('img').count()).toBe(0)
  await frame.getByText('显示图片').click()
  await expect.poll(() => frame.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(17)
  await show(6, second, false, 'window.started=2')
  await page.locator('iframe[data-stale]').waitFor()
  await show(7, second)
  await page.locator('iframe:not([data-stale]):not([data-syncing])').waitFor()
  await frame.locator('h2').evaluate(el => { el.textContent = '程序改过' })
  await show(8, second.replace('新稿', '更新'))
  await page.locator('iframe[data-stale]').waitFor()
  expect(await frame.locator('h2').textContent()).toBe('程序改过')
  expect(loads).toBe(1)
  await page.getByRole('button', { name: '重载此处' }).click()
  await expect.poll(() => frame.locator('h2').textContent()).toBe('更新')
  expect(await frame.locator('input').inputValue()).toBe('')
  expect(loads).toBe(2)
}, 20000)

it('keeps the same media range available across two text revisions and revokes it on close', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-live-'))
  const service = new DocumentHostService(root)
  onTestFinished(async () => {
    await closeTestDocuments(service)
    await rm(root, { recursive: true, force: true })
  })
  const file = join(root, '媒体.glx')
  await writeFile(file, await createGlxBytes(createGlxModel({ title: '媒体', files: { 'index.html': Buffer.from('<p>原文</p>') } })))
  const opened = await service.open(file)
  const session = service.registry.get(opened.documentId)
  await importGlxMedia(session, resolve('tests/fixtures/r18CommonTasks/materials/motion.webm'),
    { epoch: opened.epoch, baseRevision: opened.revision, pageId: 'start' })
  const port = createGlxProjectSession(session, { actor: 'human' })
  const url = desktopGlxMedia.previewUrl(session, port.snapshot().canvas.blocks[0].path)
  const read = (range: string) => desktopGlxMedia.handle(new Request(url, { headers: { Range: 'bytes=' + range } }))
  expect((await (await read('0-9')).arrayBuffer()).byteLength).toBe(10)
  for (const text of ['一次', '两次']) {
    const next = port.snapshot()
    next.files['index.html'] = '<p>' + text + '</p>'
    await port.commit(next, session.readIdentity().revision)
  }
  const later = await read('10-99')
  expect(later.status).toBe(206)
  expect((await later.arrayBuffer()).byteLength).toBe(90)
  await closeTestDocuments(service)
  expect((await read('10-99')).status).toBe(403)
})
