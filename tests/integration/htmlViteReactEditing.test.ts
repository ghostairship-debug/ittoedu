// @vitest-environment node
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow } from 'electron'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { type Page } from 'playwright'
import { build, createServer, type InlineConfig } from 'vite'
import { expect, it, vi } from 'vitest'
import { domAuthoringFactorySource, type createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import type { HtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { bindListItem } from '../../src/shared/html/v2/listItemBinding'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))

// Same keyed, repeated title and wrapping redraw as webAuthoringDom.test.ts.
// Only React knows whether a button is item a or b. Clicking reveals that key.
const app = `
import React, { createElement as h, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import { Labels } from './labels.jsx'
function View() {
  const labels = Labels().props.children
  const [reverse, sort] = useState(false)
  const [last, pick] = useState('')
  return h('div', null,
    h('button', { onClick: () => sort(!reverse) }, 'Sort'),
    ['primary', 'secondary'].map(region =>
      h('section', { 'data-key': region, key: region }, (reverse ? ['b', 'a'] : ['a', 'b']).map(id => {
        const label = region === 'primary' ? labels.find(label => label.key === id) : h('strong', null, 'same')
        return h('button', { key: id, onClick: () => pick(region + '/' + id) },
          reverse ? h('span', null, label) : label)
      }))),
    h('output', null, last))
}
createRoot(document.getElementById('root')).render(h(View))
`

const labelsModule = `import React from 'react'
const primary = [{ id: 'a', title: 'same', color: 'rgb(12, 34, 56)' }, { id: 'b', title: 'same', color: 'rgb(12, 34, 56)' }]
export function Labels() {
  return <>{primary.map(row => <strong key={row.id} style={{color:row.color}}>{row.title}</strong>)}</>
}
`

async function verifyEditAndSort(page: Page) {
  const labels = page.locator('strong')
  await expect.poll(() => labels.allTextContents()).toEqual(['changed', 'same', 'same', 'same'])
  await page.getByRole('button', { name: 'Sort' }).click()
  await expect.poll(() => labels.allTextContents()).toEqual(['same', 'changed', 'same', 'same'])
  expect(await labels.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color)))
    .toEqual(['rgb(12, 34, 56)', 'rgb(120, 20, 90)', 'rgb(12, 34, 56)', 'rgb(12, 34, 56)'])
  await page.getByRole('button', { name: 'changed' }).click()
  await expect.poll(() => page.locator('output').textContent()).toBe('primary/a')
}

async function verifyPreviewAssets(page: Page, host: DocumentHostService, documentId: string, epoch: string, bindingVersion: number) {
  const owner = { processId: 1, frameToken: 'frame', documentToken: 'document' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const preview = new HtmlPreviewService({
    readDocument: id => host.registry.get(id).drain(),
    readDocumentIdentity: id => host.registry.get(id).drainIdentity(),
    readOpenedSource: filename => host.readOpenedSource(filename),
    readCapturedHtmlPreviewSources: (id, source, root) => host.readCapturedHtmlPreviewSources(id, source, root),
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 1 }),
    registerFrameEntry: () => () => {},
  })
  try {
    const { url } = await preview.open({ type: 'html-preview.open', tabId: 'tab', documentId, epoch, expectedBindingVersion: bindingVersion })
    const entry = await preview.handleProtocolRequest(new Request(url))
    expect(entry.status).toBe(200)
    // Resolve the projected document's actual attributes in Chromium. Never
    // synthesize the file paths from the build output or the fixture's base.
    const requests = await page.evaluate(({ html, url }) => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      const base = new URL(doc.querySelector('base[href]')?.getAttribute('href') ?? '', url)
      const script = doc.querySelector('script[type="module"][src]')!.getAttribute('src')!
      const style = doc.querySelector('link[rel="stylesheet"][href]')!.getAttribute('href')!
      return [new URL(script, base).href, new URL(style, base).href]
    }, { html: await entry.text(), url })
    const assets = await Promise.all(requests.map(url => preview.handleProtocolRequest(new Request(url))))
    expect(assets.map(response => response.status)).toEqual([200, 200])
    expect(assets.map(response => response.headers.get('content-type')?.split(';')[0])).toEqual(['text/javascript', 'text/css'])
  } finally { preview.dispose() }
}

const builds = [{ name: 'relative', base: './' }, { name: 'default root', base: '/' }]
it.each(builds)('carries one edit from Vite dev through the $name base React build, preview and offline export', async ({ base }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-vite-react-'))
  const resolve = createRequire(import.meta.url).resolve
  const config: InlineConfig = {
    root, oxc: { jsx: { runtime: 'classic' } }, configFile: false, envFile: false, cacheDir: path.join(root, '.vite'), logLevel: 'error',
    resolve: { alias: { react: resolve('react'), 'react-dom/client': resolve('react-dom/client') } },
  }
  const browser = await launchTestChromium()
  let passed = false
  try {
    await Promise.all([
      fs.writeFile(path.join(root, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./main.jsx"></script></body></html>'),
      fs.writeFile(path.join(root, 'main.jsx'), app),
      fs.writeFile(path.join(root, 'labels.jsx'), labelsModule),
      fs.writeFile(path.join(root, 'style.css'), 'section strong { color: rgb(12, 34, 56) }'),
    ])
    vi.stubEnv('NODE_ENV', 'development')
    const server = await createServer({ ...config, mode: 'development',
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      optimizeDeps: { include: ['react', 'react-dom/client'] } })
    let records: HtmlAuthoringRecords
    try {
      await server.listen()
      const url = server.resolvedUrls!.local[0]!
      const page = await browser.newPage()
      await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort())
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('response', response => { if (response.status() >= 400) errors.push(response.url() + ' ' + response.status()) })
      await page.goto(url)
      expect(errors).toEqual([])
      await expect.poll(() => page.locator('strong').allTextContents()).toEqual(['same', 'same', 'same', 'same'])
      records = await page.locator('strong').first().evaluate((label, source) => {
        const create = new Function('return ' + source)() as typeof createDomAuthoring
        const records: HtmlAuthoringRecords = {}
        const adapter = create(document.documentElement, { records: () => records })
        const selected = adapter.describe(label.firstChild!)
        if (selected?.bindingStatus !== 'bound') throw new Error('Expected an individually editable React title')
        records[selected.authorKey] = { ...selected.record, overrides: { text: 'changed', style: { color: 'rgb(120, 20, 90)' } } }
        adapter.refresh()
        return records
      }, domAuthoringFactorySource())
      expect(Object.values(records)[0]!.scope).toMatchObject({ 'react:key:0': 'primary', 'react:key:1': 'a' })
      await verifyEditAndSort(page)
      await page.close()
    } finally { await server.close() }

    // Transfer the proven list selection to the original JSX data. Rebuilding
    // does not install a DOM record or change the generated HTML entry.
    const selected = Object.values(records)[0]!
    const owner = { kind: 'jsx' as const, version: 1, id: 'labels.jsx', source: labelsModule }
    const list = bindListItem(owner, { array: selected.scope!['react:key:0']!, key: selected.scope!['react:key:1']! }, {
      text: { from: selected.binding.baseline, to: selected.overrides.text! },
      style: { color: { from: 'rgb(12, 34, 56)', to: selected.overrides.style!.color! } },
    })
    if (list.status !== 'bound') throw new Error(list.reason)
    const written = list.apply(owner)
    if (written.status !== 'applied') throw new Error(written.reason)
    await fs.writeFile(path.join(root, owner.id), written.source)
    vi.stubEnv('NODE_ENV', 'production')
    await build({ ...config, mode: 'production', ...(base === '/' ? {} : { base }) })
    vi.unstubAllEnvs()
    const host = new DocumentHostService(path.join(root, 'journal'))
    const { model, documentId, epoch, revision, binding } = await host.open(path.join(root, 'dist', 'index.html'))
    if (model.kind !== 'text' || binding.kind !== 'file') throw new Error('Expected the built HTML entry')
    expect(model.source).toContain(`src="${base}assets/`)
    expect(model.source).not.toContain('cw-html-authoring-')
    const offline = await browser.newPage({ offline: true })
    await verifyPreviewAssets(offline, host, documentId, epoch, binding.bindingVersion)
    const destination = path.join(root, 'delivery', 'offline.html')
    await fs.mkdir(path.dirname(destination))
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: destination })
    const result = await exportHtmlDocument({} as BrowserWindow, host, { type: 'html-document', documentId, epoch,
      revision, bindingVersion: binding.bindingVersion })
    expect(result?.path).toBe(destination)
    const errors: string[] = []
    const entry = pathToFileURL(destination).href
    offline.on('pageerror', error => errors.push(error.message))
    offline.on('request', request => {
      if (request.url() !== entry && /^(file|https?):/.test(request.url())) errors.push(request.url())
    })
    await offline.goto(entry)
    expect(await offline.evaluate(() => navigator.onLine)).toBe(false)
    await verifyEditAndSort(offline)
    expect(errors).toEqual([])
    passed = true
  } finally {
    vi.unstubAllEnvs()
    await browser.close()
    if (!passed && process.env.AI_SCRATCH) console.warn('Vite React fixture retained at', root)
    else await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60_000)
