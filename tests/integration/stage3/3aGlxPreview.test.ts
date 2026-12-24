// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { ReaderSources } from '../../../src/core/delivery/html'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { isAllowedHtmlPreviewFrameUrl } from '../../../src/main/security'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { createGlxPreview, renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { glxPreviewResponse } from '../../../src/main/workbench/glx/GlxPreviewProtocol'
import { createGlxProjectSession, modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const entry = 'pages/start.html'
function draft() {
  const pages = [entry, 'end.html'].map((path, i) => ({ path, id: String(i), title: path, width: 800, height: 500 }))
  return createGlxModel({ title: '交互预览', entry, files: {
    [entry]: Buffer.from('<!doctype html><link rel="stylesheet" href="style.css"><script src="./setup.js"></script>' +
      '<body><span id="slot"></span><script>const show = () => \'<button data-state="open">展开</button>\';' +
      'document.getElementById("slot").innerHTML = show()</script><button onclick="reader.camera(\'close\')">聚焦</button>' +
      '<a href="../end.html">结束</a><button onclick="reader.next()">下一页</button>' +
      '<a href="start.html#here">本页</a><p id="here">\\(x^2\\)</p><img src="../icon.svg">'),
    'pages/setup.js': Buffer.from('window.answer = 42'),
    'pages/style.css': Buffer.from('body { color: #246; background-image: url(../icon.svg) }'),
    'icon.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="14" height="8"/>'),
    'end.html': Buffer.from('完成'),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages, toc: [{ pageIds: ['0', '1'] }] })),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({
      blocks: [],
      cameras: [{ id: 'copy-close', name: '镜头', pageId: '0', sourceIds: ['close'], viewport: { x: 0, y: 0, w: 50, h: 50 } }],
      states: [{ id: 'copy-open', name: '展开', pageId: '0', sourceIds: ['open'] }],
    })),
  } })
}

it('当前稿的沙盒预览允许本地交互、相对资源、公式和选区测量，改稿与关闭后旧地址失效', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-preview-'))
  const host = new DocumentHostService(root)
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  })
  const snapshot = await host.createGlx(draft())
  const session = host.registry.get(snapshot.documentId)
  const options = { pageId: '0', webContentsId: 17, renderOffice: async () => '' }
  const url = await createGlxPreview(session, snapshot, { ...options, editing: true })
  const reading = await createGlxPreview(session, snapshot, options)
  expect(reading).not.toBe(url)
  expect(await glxPreviewResponse(new Request(reading))!.text()).not.toMatch(/glx\.edit|cw-(?:text|sink)/)
  expect(isAllowedHtmlPreviewFrameUrl(url, 17)).toBe(true)
  expect(isAllowedHtmlPreviewFrameUrl(url, 18)).toBe(false)
  const response = glxPreviewResponse(new Request(url))!
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const body = await response.text()
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3500)
  // Intercept this single URL locally to exercise the actual response CSP.
  await page.route('https://glx.invalid/view', route => route.fulfill({ body, headers: Object.fromEntries(response.headers) }))
  await page.setContent('<script>window.messages=[];onmessage=e=>messages.push(e.data)</script>' +
    '<iframe sandbox="allow-scripts" width="800" height="500" src="https://glx.invalid/view"></iframe>')
  const frame = page.frameLocator('iframe')
  expect(await frame.locator('math').count()).toBe(1)
  expect(await frame.getByText('本页').getAttribute('href')).toBe('#here')
  expect(await frame.locator('img').evaluate(img => [
    (img as HTMLImageElement).naturalWidth, getComputedStyle(document.body).color, Reflect.get(window, 'answer'), origin,
  ])).toEqual([14, 'rgb(34, 68, 102)', 42, 'null'])
  for (const label of ['展开', '聚焦', '结束', '下一页']) await frame.getByText(label).click()
  await page.evaluate(() => document.querySelector('iframe')!.contentWindow!.postMessage({
    type: 'glx.edit.activate', request: 'point', x: 22 / 800, y: 18 / 500,
  }, '*'))
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'messages'))).toMatchObject([
    { type: 'glx.navigate', stateId: 'copy-open' }, { type: 'glx.navigate', cameraId: 'copy-close' },
    { type: 'glx.navigate', pageId: '1' }, { type: 'glx.navigate', step: 1 },
    { type: 'glx.edit.hit', request: 'point', text: '展开', origin: expect.stringMatching(/^t\d+-/) },
  ])
  const port = createGlxProjectSession(session, { actor: 'human' })
  const data = port.snapshot()
  expect((await compileDelivery(data)).html).not.toContain('glx.edit.activate')
  data.files[entry] = '<h1>未保存的新稿</h1>'
  await port.commit(data, snapshot.revision)
  expect(glxPreviewResponse(new Request(url))).toBeUndefined()
  await expect(createGlxPreview(session, snapshot, options)).rejects.toThrow('工程已改变')
  const updated = await createGlxPreview(session, session.read(), options)
  expect(await glxPreviewResponse(new Request(updated))!.text()).toContain('未保存的新稿')
  await closeTestDocuments(host)
  expect(isAllowedHtmlPreviewFrameUrl(updated, 17)).toBe(false)
  expect(glxPreviewResponse(new Request(updated))).toBeUndefined()
}, 20_000)

it('切页和改布局复用原件，修改真实依赖后重新生成并撤销旧预览', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-preview-reuse-'))
  const host = new DocumentHostService(root)
  const read = vi.spyOn(ReaderSources.prototype, 'text')
  onTestFinished(async () => {
    read.mockRestore()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  })
  const snapshot = await host.createGlx(draft())
  const session = host.registry.get(snapshot.documentId)
  const port = createGlxProjectSession(session, { actor: 'human' })
  const display = (pageId: string) => createGlxPreview(session, session.read(), {
    pageId, webContentsId: 25, editing: true, renderOffice: async () => '',
  })
  const first = await display('0')
  await display('1')
  read.mockClear()
  expect(await display('0')).toBe(first)
  const next = port.snapshot()
  next.canvas.cameras[0].viewport!.x = 8
  next.files['end.html'] = '修改另一页'
  await port.commit(next, port.revision)
  expect(glxPreviewResponse(new Request(first))).toBeUndefined()
  expect(await display('0')).toBe(first)
  expect(read).not.toHaveBeenCalledWith(entry)
  const change = port.snapshot()
  change.files['pages/setup.js'] = 'window.answer = 98'
  await port.commit(change, port.revision)
  const revised = await display('0')
  expect(revised).not.toBe(first)
  expect(glxPreviewResponse(new Request(first))).toBeUndefined()
  expect(await glxPreviewResponse(new Request(revised))!.text()).toContain('window.answer%3D98')
  expect(read).toHaveBeenCalledWith(entry)
})

it('Office 原件以渲染结果显示，视频块与 HTML 内引用都取受控地址', async () => {
  const project = modelToProjectData(draft())
  project.files['example.xlsx'] = Buffer.from('Office 原件')
  project.files[entry] = '<video src="../clip.mp4"></video>'
  project.manifest.media = ['clip.mp4']
  const options = { renderOffice: async (path: string, source: Uint8Array) => {
    expect(path).toBe('example.xlsx')
    expect(source).toBe(project.files[path])
    return '<table><tr><td>47</td></tr></table>'
  }, mediaUrl: (path: string) => 'glx-media://stream/' + path }
  const office = await renderGlxSource(project, 'example.xlsx', options)
  expect(office).toContain('<td>47</td>')
  expect(office).not.toContain('Office 原件')
  for (const path of [entry, 'clip.mp4']) {
    expect(await renderGlxSource(project, path, options)).toContain('src="glx-media://stream/clip.mp4"')
  }
})
