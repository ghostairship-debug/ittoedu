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
  import { previewIssues } from './src/renderer/glx/glxPreviewIssues'
  import { useGlxRecentPage } from './src/renderer/glx/useGlxRecentPage'
  const root = createRoot(document.querySelector('main'))
  function View({away, ...data}) {
    const recent = useGlxRecentPage(away ? 'other' : 'p', data.playing, 'one')
    window.issues = () => previewIssues(document.querySelector('main'), data.project.files)
    return <section className="glx-live-host" data-path="index.html" hidden={away}>{(!away || recent === 'p') && <GlxLiveFrame path="index.html"
      pageId="p" active={!away} onError={console.error} {...data} />}</section>
  }
  window.show = data => {
    root.render(<View {...data} />)
    window.commit = ({revision, source, script}) => {
      const files = {...data.project.files, 'index.html': source}
      if (script) files['app.js'] = script
      root.render(<View {...data} committed={{revision, source, project:{...data.project,files}}} />)
    }
  }
  window.receipts = []
  addEventListener('message', e => {if (e.data?.type === 'glx.edit.result') window.receipts.push(e.data.revision)})
`
const source = `<!doctype html><style>
  .motion{animation:pulse 25s infinite} @keyframes pulse{50%{opacity:.5}}
  #still{animation-play-state:paused}
</style><script src="app.js"></script><body>
<script>window.visits=[];for(const type of ['glx.pageshow','glx.pagehide'])addEventListener(type,()=>visits.push(type))</script>
<button onclick="detail.style.display='block'; rows.prepend(rows.lastChild); this.textContent='已点'">打开</button>
<div id="detail" style="display:none" role="dialog"><input><h2 data-jump="p"><!--保留作者说明-->标题</h2></div>
<ol id="rows"><li data-key="a">同名</li><li data-key="b">同名</li></ol>
<span class="motion">活动</span><span class="motion" id="still">静止</span>
<div id="roller" style="height:32px;overflow:auto"><div style="height:150px">滚动内容</div></div>
<div style="position:relative"><span id="under">可编辑</span><span style="position:absolute;inset:0;opacity:0"></span></div>
<div id="caption"><em>图注</em><!--旁注-->选择片段改色</div>
<article><p>开头</p><p>结尾</p></article>
<picture><source srcset="first.svg 1x"><img id="photo" src="first.svg" srcset="first.svg 2x"></picture>
<template id="late"><img id="later" src="late.svg"></template>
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
  const commit = (revision: number, source: string, script?: string) =>
    page.evaluate(value => Reflect.get(window, 'commit')(value), { revision, source, script })
  const receipts = (revision: number) => page.evaluate(n =>
    Reflect.get(window, 'receipts').filter((value: number) => value === n).length, revision)
  const show = async (revision: number, html: string, playing = false, script = 'window.started=1', away = false, livePage = true) => {
    const project: ProjectData = {
      manifest: { schemaVersion: 2, projectId: 'test', title: '试运行', entry: 'index.html', exportPolicy: 'safe' },
      deck: { pages: [{ id: 'p', path: 'index.html', title: '首页', width: 600, height: 400 },
        { id: 'elsewhere', path: 'other.html', title: '另一页', width: 600, height: 400 }], toc: [] },
      canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] }, files: { 'index.html': html, 'app.js': script,
        'other.html': revision < 6 ? '<p>另一页</p>' : '<p>单独修改另一页</p>',
        'late.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="6"/>',
        'first.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="3"/>' },
    }
    const url = 'https://glx.invalid/' + revision
    if (!views.has(url)) views.set(url, glxPreviewHtmlResponse(await renderGlxSource(project, 'index.html', {
      pageId: 'p', editing: true, renderOffice: async () => '', mediaUrl: () => '',
    }), 'GET'))
    await page.evaluate(data => Reflect.get(window, 'show')(data), { revision, url, project, source: html, playing, away, livePage })
  }
  const states = () => frame.locator('.motion').evaluateAll(items => items.map(el => el.getAnimations()[0]?.playState))
  await show(1, source, true)
  await frame.getByText('打开').click()
  await frame.locator('input').fill('未提交')
  const issues = () => page.evaluate(() => Reflect.get(window, 'issues')().map((row: { value: string }) => row.value))
  await page.evaluate(() => window.postMessage({ type: 'glx.edit.previewIssue', message: '外部报错' }, '*'))
  await frame.locator('input').evaluate(() => {
    for (let i = 0; i < 2; i++) setTimeout(() => { throw new Error('当前预览绘制失败') }, 0)
  })
  await expect.poll(issues).toEqual([expect.stringContaining('当前预览绘制失败')])
  await show(1, source)
  await expect.poll(states).toEqual(['paused', 'paused'])
  const position = (selector: string) => frame.locator(selector).evaluate(el => {
    const box = el.getBoundingClientRect()
    return { x: (box.x + 7) / innerWidth, y: (box.y + 10) / innerHeight }
  })
  const point = await position('h2')
  const hit = (request: number, verify?: number, options = {}) => page.evaluate(message => new Promise(resolve => {
    const target = document.querySelector('iframe')!.contentWindow!
    function receive(event: MessageEvent) {
      if (event.source !== target || event.data?.request !== message.request) return
      window.removeEventListener('message', receive)
      resolve(event.data)
    }
    window.addEventListener('message', receive)
    target.postMessage(message, '*')
  }), { type: 'glx.edit.activate', ...point, request, verify, ...options })
  expect(await hit(1)).toMatchObject({ type: 'glx.edit.hit', text: '标题', modal: true, inline: { offset: expect.any(Number) } })
  const under = await position('#under')
  expect(await hit(11, undefined, { ...under, hover: true })).toMatchObject({ coverage: 'transparent', candidate: 1, text: '可编辑' })
  expect(await hit(12, undefined, { ...under, hover: true, candidate: 0 })).toMatchObject({ candidate: 0 })
  expect(await hit(2, 1)).toMatchObject({ type: 'glx.edit.hit', request: 2 })
  expect(await hit(13, undefined, { ...await position('#roller'), type: 'glx.edit.scroll', deltaX: 0, deltaY: 35 }))
    .toMatchObject({ type: 'glx.edit.scrolled', moved: true })
  const amended = source.replace('标题', '新稿').replace('25s', '12s').replace('display:none', 'display:none;translate:8px')
    .replace('data-jump="p"', 'data-jump="elsewhere"')
  const second = amended.replace('data-key="b">同名', 'data-key="b">第二条')
  // No revision-2 preview URL exists yet. The same frame must already be
  // showing the change, editable at the new revision, and safe to edit again.
  await commit(2, amended)
  await page.locator('iframe[data-edit-revision="2"]').waitFor()
  expect(await frame.locator('h2').textContent()).toBe('新稿')
  await commit(3, second)
  await page.locator('iframe[data-edit-revision="3"]').waitFor()
  expect(await frame.locator('li').first().textContent()).toBe('第二条')
  for (const [revision, html, title] of [[3, second, '新稿'], [4, source, '标题'], [5, second, '新稿']] as const) {
    await show(revision, html)
    await expect.poll(() => frame.locator('h2').textContent()).toBe(title)
    expect(await issues()).toEqual([])
    await expect.poll(() => frame.locator('li').allTextContents()).toEqual([html === second ? '第二条' : '同名', '同名'])
    await expect.poll(() => frame.locator('.motion').first().evaluate(el => getComputedStyle(el).animationDuration))
      .toBe(html === source ? '25s' : '12s')
  }
  expect(await receipts(3)).toBe(1)
  expect(await frame.locator('#detail').evaluate(el => getComputedStyle(el).translate)).toBe('8px')
  expect(await frame.locator('h2').getAttribute('data-jump')).toBe('elsewhere')
  expect(await hit(3, 1)).toMatchObject({ type: 'glx.edit.miss', request: 3 })
  await show(5, second, false, undefined, true)
  await page.locator('section[hidden] iframe').waitFor({ state: 'attached' })
  const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="29" height="5"/>').toString('base64')
  // Authored notes are removed by the reader compiler. Programs can insert
  // their own markers after loading, including next to the formatted text.
  await frame.locator('#caption em').evaluate(el => el.after(document.createComment('旁注')))
  const formatted = second.replace('选择片段改色', '选择<span style="font-style:italic;color:red">片段</span>改色')
    .replace('src="first.svg"', 'src="' + svg + '"').replace(/ srcset="first.svg [12]x"/g, '')
  for (const [revision, html] of [[6, formatted], [7, second], [8, formatted]] as const) {
    await show(revision, html)
    await expect.poll(() => frame.locator('#photo').evaluate(el => {
      const photo = el as HTMLImageElement
      return [photo.naturalWidth, photo.srcset.endsWith('2x'), photo.currentSrc === photo.src]
    })).toEqual([html === second ? 13 : 29, html === second, true])
    expect(await frame.locator('#caption span').count()).toBe(html === second ? 0 : 1)
    expect(await frame.locator('#caption').evaluate(el => el.childNodes[1]?.nodeValue)).toBe('旁注')
    expect(await frame.locator('#caption').textContent()).toBe('图注选择片段改色')
    expect(await frame.locator('#roller').evaluate(el => el.scrollTop)).toBe(35)
  }
  await show(8, formatted, true)
  await expect.poll(states).toEqual(['running', 'paused'])
  const visits = () => frame.locator('body').evaluate(() => Reflect.get(window, 'visits'))
  expect(await visits()).toEqual(['glx.pageshow'])
  await show(8, formatted, false, undefined, false, false)
  await expect.poll(visits).toEqual(['glx.pageshow', 'glx.pagehide'])
  await show(8, formatted, true)
  await expect.poll(visits).toEqual(['glx.pageshow', 'glx.pagehide', 'glx.pageshow'])
  expect(await frame.locator('input').inputValue()).toBe('未提交')
  expect(await frame.locator('#later').count()).toBe(0)
  await frame.getByText('显示图片').click()
  await expect.poll(() => frame.locator('#later').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(17)
  const first = await frame.locator('article p').first().elementHandle()
  const continued = formatted.replace('<p>结尾</p>', '\n<p>续写</p><p>结尾</p>')
  const moved = continued.replace('<p>开头</p>\n<p>续写</p>', '<p>续写</p>\n<p>开头</p>')
  const columns = moved.replace('<article>', '<article><div style="columns: 17em 2; column-gap: 2em;">')
    .replace('</article>', '</div></article>')
  for (const [revision, html] of [[9, continued], [10, moved], [11, columns], [12, moved], [13, formatted]] as const) {
    await show(revision, html)
    const expected = html === formatted ? ['开头', '结尾'] : html === continued ? ['开头', '续写', '结尾'] : ['续写', '开头', '结尾']
    await expect.poll(() => frame.locator('article p').allTextContents()).toEqual(expected)
    await expect.poll(() => frame.locator('article > div').count()).toBe(html === columns ? 1 : 0)
    expect(await first!.evaluate(node => node.isConnected && node.textContent === '开头')).toBe(true)
    expect(await frame.locator('input').inputValue()).toBe('未提交')
    expect(await frame.locator('#roller').evaluate(el => el.scrollTop)).toBe(35)
  }
  const math = continued.replace('续写', '续写<span role="math" aria-label="平方">\\(x^2\\)</span>')
  await show(14, math)
  await expect.poll(() => frame.locator('article math msup').count()).toBe(1)
  await show(15, math.replace('x^2', 'x^3').replace('平方', '立方'))
  await expect.poll(() => frame.locator('article [aria-label="立方"] math mn').textContent()).toBe('3')
  await show(16, formatted)
  await expect.poll(() => frame.locator('article p').count()).toBe(2)
  const linked = formatted.replace('新稿', '关联改稿')
  await commit(17, linked, 'window.started=2')
  await page.locator('iframe[data-syncing]:not([data-edit-revision])').waitFor()
  expect(await frame.locator('h2').textContent()).toBe('新稿')
  await show(17, linked, false, 'window.started=2')
  await page.locator('iframe[data-stale]').waitFor()
  const notice = page.getByRole('status')
  expect(await notice.innerText()).toContain('继续运行会保留旧画面')
  expect(await notice.innerText()).toContain('交付使用新稿')
  expect(await notice.innerText()).toContain('旧程序仍可能运行')
  expect(await frame.locator('input').inputValue()).toBe('未提交')
  await show(17, linked, true, 'window.started=2')
  await page.locator('iframe[data-stale]:not([inert])').waitFor()
  expect(await notice.innerText()).toContain('正在试玩旧画面')
  await frame.getByText('显示图片').click()
  await expect.poll(() => frame.locator('#later').count()).toBe(2)
  expect(await frame.locator('body').evaluate(() => Reflect.get(window, 'started'))).toBe(1)
  expect(await visits()).toEqual(['glx.pageshow', 'glx.pagehide', 'glx.pageshow'])
  await show(17, linked, false, 'window.started=2')
  await page.locator('iframe[data-stale][inert]').waitFor()
  await show(18, formatted)
  await page.locator('iframe:not([data-stale]):not([data-syncing])').waitFor()
  expect(await notice.count()).toBe(0)
  expect(await frame.locator('input').inputValue()).toBe('未提交')
  await frame.locator('h2').evaluate(el => { el.textContent = '程序改过' })
  await commit(19, formatted.replace('新稿', '更新'))
  await expect.poll(() => receipts(19)).toBe(1)
  expect(await notice.count()).toBe(0)
  await show(19, formatted.replace('新稿', '更新'))
  await page.locator('iframe[data-stale]').waitFor()
  expect(await notice.innerText()).toContain('画面更新尚未确认')
  expect(await receipts(19)).toBe(1)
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
