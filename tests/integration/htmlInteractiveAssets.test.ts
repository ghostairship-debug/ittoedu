// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow } from 'electron'
import { chromium, type Page } from 'playwright'
import { expect, it, vi } from 'vitest'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { makeGlb } from './fixtures/makeGlb'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))

const entry = '<!doctype html><meta charset="utf-8"><main></main><output></output><script type="module" src="./scripts/view.js"></script>'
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
    button.onclick = () => { output.textContent = node.name + ' · ' + node.translation.join(',') }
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

it('runs a nested module fetching site-root JSON and document-relative GLB in preview and a standalone offline file', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-interactive-assets-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const site = path.join(root, 'site'), delivery = path.join(root, 'delivery'), glb = makeGlb()
  await Promise.all(['scripts', 'data', 'models'].map(dir => fs.mkdir(path.join(site, dir), { recursive: true })))
  await Promise.all([
    fs.writeFile(path.join(site, 'index.html'), entry),
    fs.writeFile(path.join(site, 'scripts', 'view.js'), view),
    fs.writeFile(path.join(site, 'data', 'items.json'), JSON.stringify([{ label: '选择甲', index: 1 }, { label: '选择乙', index: 0 }])),
    fs.writeFile(path.join(site, 'models', 'part.glb'), glb),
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
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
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
  expect(errors).toEqual([])
}, 30_000)
