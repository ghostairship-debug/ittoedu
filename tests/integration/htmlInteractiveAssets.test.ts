// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow } from 'electron'
import type { Page } from 'playwright'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { expect, it, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { captureHtmlClosure, readHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { makeGlb } from './fixtures/makeGlb'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))

const entry = (prefix: string) => `<!doctype html><meta charset="utf-8">
  <link rel="stylesheet" href="${prefix}styles/view.css"><main></main><output></output>
  <iframe src="${prefix}frames/legend.html" title="图例"></iframe><script type="module" src="${prefix}scripts/view.js"></script>`
const marker = '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="8"><rect width="7" height="8" fill="blue"/></svg>'
const showMarker = (prefix: string) => `
const marker = new Image()
marker.src = new URL('${prefix}images/marker.svg', import.meta.url)
document.querySelector('main').append(marker)
`
const view = `
const output = document.querySelector('output')
Promise.all([
  fetch('/data/items.json').then(r => r.json()),
  fetch('./models/part.glb').then(r => r.arrayBuffer())
]).then(([items, bytes]) => {
  const header = new DataView(bytes)
  const model = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, header.getUint32(12, true))))
  output.dataset.binary = btoa(String.fromCharCode(...new Uint8Array(bytes)))
  for (const item of items) {
    const node = model.nodes[item.index]
    const button = document.createElement('button')
    button.textContent = item.label
    button.onclick = () => { output.textContent = caption(node.name, node.translation.join(',')) }
    document.querySelector('main').append(button)
  }
  output.textContent = '已加载'
}).catch(error => { output.textContent = String(error) })
`

async function checkItems(page: Page, glb: Buffer) {
  const output = page.locator('output')
  await expect.poll(() => output.textContent()).toBe('已加载')
  expect(await output.getAttribute('data-binary')).toBe(glb.toString('base64'))
  await page.getByRole('button', { name: '选择甲' }).click()
  expect(await output.textContent()).toBe('右翼 · 3,1.25,0')
  await page.getByRole('button', { name: '选择乙' }).click()
  expect(await output.textContent()).toBe('左翼 · -2.5,0,1')
}

async function checkStyles(page: Page) {
  expect(await page.locator('main').evaluate(async element => {
    const style = getComputedStyle(element)
    const image = new Image()
    image.src = style.backgroundImage.slice(5, -2)
    await image.decode()
    return { width: image.naturalWidth, color: style.color }
  })).toEqual({ width: 12, color: 'rgb(25, 53, 77)' })
}

async function checkMarker(page: Page) {
  expect(await page.locator('main img').evaluate(async element => {
    const image = element as HTMLImageElement
    await image.decode()
    return image.naturalWidth
  })).toBe(7)
}

async function checkLegend(page: Page) {
  const frame = page.frameLocator('iframe[title="图例"]')
  await frame.getByRole('button', { name: '查看图例' }).click()
  await expect.poll(() => frame.locator('output').textContent()).toBe('图例 · 港口')
  expect(await frame.locator('main').evaluate(element => getComputedStyle(element).color)).toBe('rgb(25, 53, 77)')
}

it('keeps child import maps relative to their own pages across module entries in offline HTML', { timeout: 30_000 }, async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-frame-maps-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const text = `<!doctype html><meta charset="utf-8"><output></output>
    <script type="importmap">{"imports":{"bay":"./reading.js"}}</script>
    <script type="module">import {value} from "bay"; document.querySelector("output").textContent = value</script>
    <iframe title="北湾" src="/cards/north/count.html"></iframe>
    <iframe title="南湾" src="./cards/south/count.html"></iframe>`
  const card = `<!doctype html><meta charset="utf-8"><button></button><output></output>
    <script type="importmap">{"imports":{"region":"/reading.js","bay":"./reading.js"}}</script>
    <script type="module" src="/label.js"></script>
    <script type="module">
      import {value as region} from "region"
      import {value as bay} from "bay"
      import {value as direct} from "./reading.js"
      document.querySelector("button").onclick = () => document.querySelector("output").textContent = [region, bay, direct].join(" / ")
    </script>`
  const htmlPath = path.join(root, 'index.html')
  await fs.writeFile(htmlPath, text)
  await fs.writeFile(path.join(root, 'reading.js'), 'export const value="全区 82"')
  await fs.writeFile(path.join(root, 'label.js'), 'import {value} from "bay"; document.querySelector("button").textContent = value')
  const bays = { north: '北湾 37', south: '南湾 45' }
  for (const [name, value] of Object.entries(bays)) {
    const dir = path.join(root, 'cards', name)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'count.html'), card)
    await fs.writeFile(path.join(dir, 'reading.js'), `export const value="${value}"`)
  }
  const closure = await readHtmlClosure({ htmlPath, rootDir: root, portableData: true })
  const output = path.join(root, 'delivery', 'offline.html')
  await fs.mkdir(path.dirname(output))
  await fs.writeFile(output, await preparePortableHtml({ filename: 'index.html', text, closure }))
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  await page.goto(pathToFileURL(output).href)
  await expect.poll(() => page.locator('output').textContent()).toBe('全区 82')
  for (const [title, value] of [['北湾', bays.north], ['南湾', bays.south]]) {
    const frame = page.frameLocator(`iframe[title="${title}"]`)
    await expect.poll(() => frame.locator('button').textContent()).toBe(value)
    await frame.getByRole('button').click()
    expect(await frame.locator('output').textContent()).toBe(`全区 82 / ${value} / ${value}`)
  }
})

it.for(['fetch', 'alias'])('captures the %s dependency of a shared module in each frame', { timeout: 30_000 }, async (mode, { onTestFinished }) => {
  const text = '<iframe src="/north/page.html"></iframe><iframe src="./south/page.html"></iframe>'
  const map = mode === 'alias' ? '<script type="importmap">{"imports":{"bay":"./reading.js"}}</script>' : ''
  const card = `<output></output>${map}<script type="module" src="/scripts/label.js"></script>`
  const read = mode === 'alias' ? 'import { value } from "bay"' : 'const { value } = await fetch("./reading.json").then(r => r.json())'
  const files = new Map<string, Uint8Array>([
    ['north/page.html', Buffer.from(card)], ['south/page.html', Buffer.from(card)],
    ['scripts/label.js', Buffer.from('import { value } from "./read.js"; document.querySelector("output").textContent = value')],
    ['scripts/read.js', Buffer.from(read + '\nexport { value }')],
  ])
  for (const [name, value] of [['north', 37], ['south', 45]] as const) {
    if (mode === 'alias') files.set(`${name}/reading.js`, Buffer.from(`export const value = ${value}`))
    else files.set(`${name}/reading.json`, Buffer.from(JSON.stringify({ value })))
  }
  const closure = await captureHtmlClosure({ html: text, portableData: true, readRelative: async name => files.get(name) })
  const bytes = await preparePortableHtml({ filename: 'index.html', text, closure })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  await page.setContent(new TextDecoder().decode(bytes))
  await expect.poll(() => page.frameLocator('iframe').nth(0).locator('output').textContent()).toBe('37')
  await expect.poll(() => page.frameLocator('iframe').nth(1).locator('output').textContent()).toBe('45')
})

it.for(['relative', 'site-root'])('runs %s local links through preview and fully offline delivery', { timeout: 30_000 }, async (paths, { onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-interactive-assets-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const site = path.join(root, 'site'), delivery = path.join(root, 'delivery'), glb = makeGlb()
  const siteRoot = paths === 'site-root'
  const parent = siteRoot ? '/' : '../'
  const shared = `import { caption } from '${parent}shared/caption.js?edition=1'\n`
  await Promise.all(['scripts', 'data', 'models', 'styles', 'shared', 'images', 'frames'].map(dir => fs.mkdir(path.join(site, dir), { recursive: true })))
  await Promise.all([
    fs.writeFile(path.join(site, 'index.html'), entry(siteRoot ? '/' : './')),
    fs.writeFile(path.join(site, 'scripts', 'view.js'), shared + showMarker(parent) + view),
    fs.writeFile(path.join(site, 'scripts', 'legend.js'), shared + `document.querySelector('button').onclick = () => { document.querySelector('output').textContent = caption('图例', '港口') }`),
    fs.writeFile(path.join(site, 'shared', 'caption.js'), 'export const caption = (text, value) => text + " · " + value'),
    fs.writeFile(path.join(site, 'frames', 'legend.html'), `<!doctype html><meta charset="utf-8">
      <link rel="stylesheet" href="${parent}shared/theme.css"><main><button>查看图例</button><output></output></main>
      <script type="module" src="${parent}scripts/legend.js"></script>`),
    fs.writeFile(path.join(site, 'data', 'items.json'), JSON.stringify([{ label: '选择甲', index: 1 }, { label: '选择乙', index: 0 }])),
    fs.writeFile(path.join(site, 'models', 'part.glb'), glb),
    fs.writeFile(path.join(site, 'styles', 'view.css'), '@import "/shared/theme.css"; main { background-image: url("/images/map.svg"); }'),
    fs.writeFile(path.join(site, 'shared', 'theme.css'), 'main { color: rgb(25, 53, 77); }'),
    fs.writeFile(path.join(site, 'images', 'map.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="blue"/></svg>'),
    fs.writeFile(path.join(site, 'images', 'marker.svg'), marker),
    fs.mkdir(delivery),
  ])
  const host = new DocumentHostService(path.join(root, 'journal'))
  const { documentId, epoch, revision, binding } = await host.open(path.join(site, 'index.html'))
  if (binding.kind !== 'file') throw new Error('Expected an HTML file')
  const owner = { processId: 1, frameToken: 'main', documentToken: 'active' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const preview = new HtmlPreviewService({
    readDocument: id => host.registry.get(id).drain(),
    readDocumentIdentity: id => host.registry.get(id).drainIdentity(),
    readOpenedSource: filename => host.readOpenedSource(filename),
    readCapturedHtmlPreviewSources: (id, html, directory) => host.readCapturedHtmlPreviewSources(id, html, directory),
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 1 }),
    registerFrameEntry: () => () => {},
  })
  onTestFinished(() => preview.dispose())
  const lease = await preview.open({ type: 'html-preview.open', documentId, epoch, expectedBindingVersion: binding.bindingVersion, tabId: 'tab' })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  const url = lease.url.replace(/^courseware-preview:/, 'https:'), origin = new URL(url).origin
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  // Stock Chromium has no Electron protocol. Translate only the scheme and keep
  // the paths chosen by Chromium, including the leading slash in the JSON URL.
  await page.route('**/*', async route => {
    const request = route.request()
    if (new URL(request.url()).origin !== origin) { errors.push(request.url()); return route.abort() }
    const response = await preview.handleProtocolRequest(new Request(request.url().replace(/^https:/, 'courseware-preview:'), {
      method: request.method(), headers: await request.allHeaders(),
    }))
    if (!response.ok) errors.push(`${response.status} ${request.url()}`)
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
  })
  await page.goto(url)
  await checkItems(page, glb)
  expect(errors).toEqual([])
  await checkStyles(page)
  await checkMarker(page)
  await checkLegend(page)
  await page.close()

  const destination = path.join(delivery, 'offline.html')
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: destination })
  const result = await exportHtmlDocument({} as BrowserWindow, host, { type: 'html-document', documentId, epoch,
    revision, bindingVersion: binding.bindingVersion })
  expect(result?.path).toBe(destination)
  expect(await fs.readdir(delivery)).toEqual(['offline.html'])
  const offline = await browser.newPage({ offline: true })
  const file = pathToFileURL(destination).href
  offline.on('pageerror', error => errors.push(error.message))
  offline.on('request', request => {
    if (request.url() !== file && /^(file|https?):/.test(request.url())) errors.push(request.url())
  })
  await offline.goto(file)
  expect(await offline.evaluate(() => navigator.onLine)).toBe(false)
  await checkItems(offline, glb)
  await checkStyles(offline)
  await checkMarker(offline)
  await checkLegend(offline)
  expect(errors).toEqual([])
})

it('cold-opens the imported site in GLX with distinct root and frame modules', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-site-root-'))
  const site = path.join(root, 'incoming')
  await Promise.all(['images', 'scripts', 'frames'].map(dir => fs.mkdir(path.join(site, dir), { recursive: true })))
  const entry = path.join(site, 'index.html')
  const original = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><main><button>看港口</button><output></output></main><iframe src="/frames/legend.html" title="图例"></iframe><script type="module" src="/scripts/start.js"></script>'
  await Promise.all([
    fs.writeFile(entry, original),
    fs.writeFile(path.join(site, 'style.css'), 'main { color: rgb(25, 53, 77); }'),
    fs.writeFile(path.join(site, 'images', 'marker.svg'), marker),
    fs.writeFile(path.join(site, 'scripts', 'start.js'), `import { port } from '/label.js'\n${showMarker('/')}
      document.querySelector('button').onclick = () => { document.querySelector('output').textContent = port }`),
    fs.writeFile(path.join(site, 'label.js'), 'export const port = "北港"'),
    fs.writeFile(path.join(site, 'frames', 'label.js'), 'export const port = "子页"'),
    fs.writeFile(path.join(site, 'frames', 'legend.html'), `<!doctype html><meta charset="utf-8">
      <button>查看来源</button><output></output>
      <script type="importmap">{"imports":{"caption":"/label.js","localCaption":"./label.js"}}</script>
      <script type="module">
        import { port as root } from 'caption';
        import { port as local } from 'localCaption';
        document.querySelector('button').onclick = () => { document.querySelector('output').textContent = root + ' / ' + local; };
      </script>`),
  ])
  const host = new DocumentHostService(path.join(root, 'profile'))
  const cold = new DocumentHostService(path.join(root, 'cold-profile'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const imported = await importGlxOriginal(host, { path: entry }, async filename => filename, true)
  const saved = path.join(root, '作者.glx')
  await host.saveGlx(imported.documentId, saved)
  await host.operate({ type: 'close', documentId: imported.documentId })
  await fs.rename(site, path.join(root, 'source-moved'))
  const reopened = await cold.open(saved)
  const project = modelToProjectData(reopened.model)
  expect(project.files[project.manifest.entry]).toBe(original)
  const preview = await renderGlxSource(project, project.manifest.entry, { mediaUrl: () => '', renderOffice: async () => '' })
  const reader = await compileDelivery(project)
  const delivery = path.join(root, 'delivery')
  const readerFile = path.join(delivery, 'offline.html')
  await fs.mkdir(delivery)
  await fs.writeFile(readerFile, reader.html)
  const readerUrl = pathToFileURL(readerFile).href
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const loadPreview = (page: Page) => page.setContent(preview)
  const loadReader = (page: Page) => page.goto(readerUrl)
  for (const load of [loadPreview, loadReader]) {
    const page = await browser.newPage({ offline: true })
    const external: string[] = []
    page.on('request', request => {
      const url = request.url()
      if (url !== readerUrl && /^(file|https?):/.test(url)) external.push(url)
    })
    await load(page)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    await page.getByRole('button', { name: '看港口' }).click()
    await expect.poll(() => page.locator('output').textContent()).toBe('北港')
    expect(await page.locator('main').evaluate(element => getComputedStyle(element).color)).toBe('rgb(25, 53, 77)')
    await checkMarker(page)
    const legend = page.frameLocator('iframe[title="图例"]')
    await legend.getByRole('button', { name: '查看来源' }).click()
    await expect.poll(() => legend.locator('output').textContent()).toBe('北港 / 子页')
    expect(external).toEqual([])
    await page.close()
  }
}, 30_000)
