// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Browser } from 'playwright'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { expect, it, vi } from 'vitest'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { HtmlDevelopmentStatus, HtmlPreviewLease } from '../../src/shared/workbench/htmlPreview'
import { makeGlb } from './fixtures/makeGlb'

it('recognises a late Vite manifest on the existing HTML lease without requesting or running a script', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-recognition-'))
  const filename = path.join(root, 'index.html'), manifest = path.join(root, 'package.json')
  const owner = { processId: 1, frameToken: 'main', documentToken: 'late-manifest' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const source = '<main>当前网页</main><script type="module" src="/app/entry.ts"></script>'
  const snapshot: DocumentSnapshot = { documentId: 'doc', epoch: 'e', revision: 1, dirty: false, saving: false,
    recoverable: true, undoDepth: 0, redoDepth: 0, binding: { kind: 'file', path: filename, version: null, bindingVersion: 1 },
    model: { kind: 'text', source, resources: { assets: {}, components: {} } } }
  const confirmDevelopment = vi.fn(async () => false)
  const preview = new HtmlPreviewService({ readDocument: async () => snapshot, confirmDevelopment,
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 1 }) })
  try {
    await fs.writeFile(filename, source)
    const lease = await preview.open({ type: 'html-preview.open', documentId: 'doc', epoch: 'e', expectedBindingVersion: 1, tabId: 'tab' })
    expect(lease.development).toBeUndefined()
    const status = (tabId = 'tab') => preview.development({ type: 'html-preview.development', leaseId: lease.leaseId, tabId, action: 'status' })
    await fs.writeFile(manifest, JSON.stringify({ scripts: { dev: 'other-tool' } }))
    expect(await status()).toEqual({ running: false, recognized: false })
    await fs.writeFile(manifest, JSON.stringify({ scripts: { dev: 'vite --mode local' } }))
    expect((await status('another-tab')).issue).toBeTruthy()
    expect(await status()).toEqual({ running: false, recognized: true })
    const context = await preview.automationContext(lease.leaseId, lease.loadId, lease.revision)
    expect(context.lease.development?.running).toBe(false)
    expect(context.lease.url).toBe(lease.url)
    expect(confirmDevelopment).not.toHaveBeenCalled()
    expect((await fs.readdir(root)).sort()).toEqual(['index.html', 'package.json'])
  } finally {
    preview.dispose()
    await fs.rm(manifest, { force: true })
    await fs.rm(filename, { force: true })
    await fs.rmdir(root)
  }
})

it('keeps the current preview entry and modules together until an explicit draft refresh', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-draft-'))
  const filename = path.join(root, 'index.html'), owner = { processId: 1, frameToken: 'main', documentToken: 'draft' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const state = (n: number): DocumentSnapshot => ({
    documentId: 'doc', epoch: 'e', revision: n, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0,
    binding: { kind: 'file', path: filename, version: null, bindingVersion: 1 },
    model: { kind: 'text', source: `<main>稿件${n}</main><script type="module" src="/step.ts"></script>`,
      resources: { assets: {}, components: {} } },
  })
  let step = 5
  let color = 'red'
  let accent = '#63325a'
  // The spelling used by @import may differ from the open editor's filename on Windows.
  const palette = process.platform === 'win32' ? 'Palette.css' : 'palette.css'
  let allowReload = true
  const snapshot = () => state(step)
  const preview = new HtmlPreviewService({
    readDocument: async () => snapshot(), confirmDevelopment: async () => allowReload,
    captureProjectSources: async () => {
      const { model } = snapshot()
      if (model.kind !== 'text') throw new Error('expected text')
      return [{ documentId: 'doc', epoch: 'e', name: 'index.html', source: model.source, revision: step, dirty: true },
        { documentId: 'theme.css', epoch: 'e', name: 'theme.css', source: '@import "./' + palette + '";body{color:' + color + '}', revision: step, dirty: true },
        { documentId: 'palette.css', epoch: 'e', name: 'palette.css', source: ':root{--probe-accent:' + accent + '}', revision: step, dirty: true },
        { documentId: 'step.ts', epoch: 'e', name: 'step.ts', source: `export const step: number = ${step}`, revision: step, dirty: true }]
    },
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 1 }),
  })
  const open = () => preview.open({ type: 'html-preview.open', documentId: 'doc', epoch: 'e', expectedBindingVersion: 1, tabId: 'tab' })
  let lease: HtmlPreviewLease | undefined
  const refresh = async () => {
    const status = await preview.development({ type: 'html-preview.development', tabId: 'tab', leaseId: lease!.leaseId, action: 'current' })
    expect(status.currentDraft, status.issue).toBe(true)
    lease = await open()
  }
  const read = async (target: string) => (await preview.handleProtocolRequest(new Request(new URL(target, lease!.url)))).text()
  try {
    await fs.mkdir(path.join(root, 'node_modules'))
    await Promise.all(['.bin', 'vite'].map(name =>
      fs.symlink(path.resolve('node_modules', name), path.join(root, 'node_modules', name), 'junction')))
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ private: true, scripts: { dev: 'vite' } }))
    await fs.writeFile(filename, '<main>稿件3</main>')
    await fs.writeFile(path.join(root, 'theme.css'), 'body{color:black}')
    await fs.writeFile(path.join(root, 'palette.css'), ':root{--probe-accent:#63325a}')
    await fs.writeFile(path.join(root, 'step.ts'), 'export const step: number = 3')
    lease = await open()
    await refresh()
    expect(await read('/theme.css')).toContain('red')
    const styles = () => preview.development({ type: 'html-preview.development', tabId: 'tab', leaseId: lease!.leaseId, action: 'styles' })
    for (color of ['blue', 'red', 'blue']) {
      const changed = await styles()
      expect(changed.origin).toBe(lease.development?.origin)
      expect(changed.styles, changed.issue).toEqual([{ id: expect.stringMatching(/\/theme\.css$/), css: expect.stringContaining(color) }])
    }
    for (accent of ['#108573', '#63325a']) {
      const changed = await styles()
      expect(changed.styles, changed.issue).toEqual([{ id: expect.stringMatching(/\/theme\.css$/), css: expect.stringContaining(accent) }])
    }
    const unchanged = await styles()
    expect(unchanged.styles).toEqual([])
    expect(unchanged.styleInputs).toEqual(['theme.css', 'palette.css'].map(documentId => ({ documentId, epoch: 'e', revision: step })))
    expect(await fs.readFile(path.join(root, 'palette.css'), 'utf8')).toContain('#63325a')
    expect(await fs.readFile(path.join(root, 'theme.css'), 'utf8')).toContain('black')
    step = 7
    allowReload = false
    const kept = await preview.development({ type: 'html-preview.development', tabId: 'tab', leaseId: lease!.leaseId, action: 'current' })
    expect(kept.origin).toBe(lease.development?.origin)
    allowReload = true
    expect(await read('index.html')).toContain('稿件5')
    expect(await read('/step.ts')).toMatch(/step\s*=\s*5/)
    await expect(open()).rejects.toThrow('刷新当前稿')
    await refresh()
    expect(await read('index.html')).toContain('稿件7')
    expect(await read('/step.ts')).toMatch(/step\s*=\s*7/)
    expect(await fs.readFile(filename, 'utf8')).toContain('稿件3')
  } finally {
    if (lease) await preview.development({ type: 'html-preview.development', tabId: 'tab', leaseId: lease.leaseId, action: 'stop' })
    preview.dispose()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60_000)

const entry = '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>'
const main = `
import { createRoot } from 'react-dom/client'
import { Counter } from './Counter'
import './style.css'
createRoot(document.getElementById('root')!).render(<Counter />)
`
const counter = (step: number) => `
import { useState } from 'react'
export function Counter() {
  const [count, setCount] = useState<number>(0)
  const [part, show] = useState('')
  async function loadModel() {
    const response = await fetch(import.meta.env.BASE_URL + '双翼.glb?v=1')
    const data = await response.arrayBuffer()
    const json = new Uint8Array(data, 20, new DataView(data).getUint32(12, true))
    show(JSON.parse(new TextDecoder().decode(json)).nodes[0].name)
  }
  const step: number = ${step}
  return <><button onClick={() => setCount(n => n + step)}>票数 {count}</button>
    <button onClick={loadModel}>读取模型</button><output>{part}</output></>
}
`

it('reloads Vite React code and reports only GLB files actually served to the active preview lease', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-dev-react-'))
  const filename = path.join(root, 'index.html'), component = path.join(root, 'src', 'Counter.tsx')
  const snapshot: DocumentSnapshot = {
    documentId: 'doc', epoch: 'epoch', revision: 1,
    binding: { kind: 'file', path: filename, version: null, bindingVersion: 1 },
    model: { kind: 'text', source: entry, resources: { assets: {}, components: {} } },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
  }
  const owner = { processId: 1, frameToken: 'main', documentToken: 'active' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const preview = new HtmlPreviewService({
    readDocument: async () => snapshot, confirmDevelopment: async () => true,
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 1 }),
  })
  const tabId = 'tab'
  const open = () => preview.open({ type: 'html-preview.open', documentId: snapshot.documentId, epoch: snapshot.epoch, expectedBindingVersion: 1, tabId })
  const currentModels = async (leaseId: string) => {
    const state: HtmlDevelopmentStatus = await preview.development({ type: 'html-preview.development', tabId, leaseId, action: 'status' })
    expect(state.running, state.issue).toBe(true)
    return state.localModels ?? []
  }
  let lease: HtmlPreviewLease | undefined, browser: Browser | undefined
  try {
    // Keep Vite's optimizer and temporary config in this fixture. Reuse only
    // the installed packages and CLI, without installing or downloading anything.
    await Promise.all(['node_modules', 'src', 'public'].map(folder => fs.mkdir(path.join(root, folder))))
    // Vite serves public/ before the same URL at the project root.
    const publicModel = path.join(root, 'public', '双翼.glb')
    const other = makeGlb()
    other.write('旧件', other.indexOf('左翼'))
    await Promise.all([
      ...['.bin', 'vite', '@vitejs', 'react', 'react-dom', 'scheduler'].map(name =>
        fs.symlink(path.resolve('node_modules', name), path.join(root, 'node_modules', name), 'junction')),
      fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ private: true, type: 'module', scripts: { dev: 'vite' } })),
      fs.writeFile(path.join(root, 'vite.config.mjs'), "import react from '@vitejs/plugin-react'; export default { base: '/lesson/', plugins: [react()], cacheDir: '.vite-cache' }"),
      fs.writeFile(filename, entry), fs.writeFile(path.join(root, 'src', 'main.tsx'), main),
      fs.writeFile(publicModel, makeGlb()), fs.writeFile(path.join(root, '双翼.glb'), other),
      fs.writeFile(path.join(root, 'public', '未使用.glb'), makeGlb()),
      fs.writeFile(component, counter(1)), fs.writeFile(path.join(root, 'src', 'style.css'), 'button { color: rgb(27, 66, 108) }'),
    ])
    lease = await open()
    const status = await preview.development({ type: 'html-preview.development', tabId, leaseId: lease.leaseId, action: 'start' })
    expect(status.running, status.issue).toBe(true)
    lease = await open()
    const url = lease.url.replace(/^courseware-preview:/, 'https:')
    let origin = new URL(url).origin
    browser = await launchTestChromium()
    const page = await browser.newPage()
    page.setDefaultTimeout(8_000)
    const errors: string[] = [], paths = new Set<string>()
    page.on('pageerror', error => errors.push(error.message))
    // Chromium has no Electron protocol handler. Translate just the scheme,
    // preserving the lease host, module paths, query strings and response CSP.
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', async route => {
      const request = route.request(), resource = new URL(request.url())
      if (resource.origin !== origin) { errors.push(request.url()); return route.abort() }
      paths.add(resource.pathname)
      const response = await preview.handleProtocolRequest(new Request(request.url().replace(/^https:/, 'courseware-preview:'), {
        method: request.method(), headers: await request.allHeaders(),
      }))
      if (!response.ok) errors.push(`${response.status} ${resource.pathname}`)
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
    })
    await page.goto(url)
    expect(errors).toEqual([])
    expect(paths.has('/lesson/@react-refresh')).toBe(true)
    const button = page.getByRole('button', { name: /^票数/ })
    expect(await button.evaluate(node => getComputedStyle(node).color)).toBe('rgb(27, 66, 108)')
    await button.click()
    expect(await button.textContent()).toBe('票数 1')

    // The running React component keeps the call site of its JSX element.
    // The first child is literal text; the adjacent live count must not
    // turn into a source replacement even when the displayed value matches.
    const site = await button.evaluate(element => {
      const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'))!
      const stack = Reflect.get(element, key)._debugStack.stack as string
      const [, url, line, column] = /(https:\/\/\S+Counter\.tsx(?:\?\S*)?):(\d+):(\d+)/.exec(stack)!
      return { url: url!.replace(/^https:/, 'courseware-preview:'), line: Number(line), column: Number(column), count: element.childNodes.length }
    })
    const lookup = (child: number, value: string) => preview.jsxText({ type: 'html-preview.jsx-text',
      leaseId: lease!.leaseId, loadId: lease!.loadId, call: { ...site, child }, tag: 'button', value })
    const text = await lookup(0, '票数 ')
    expect(text?.path).toBe(await fs.realpath(component))
    expect(text?.source.slice(text.from, text.to)).toBe('票数 ')
    expect(await lookup(1, '1')).toBeNull()

    await fs.writeFile(component, counter(3))
    await expect.poll(async () => {
      await page.reload()
      await button.click()
      return button.textContent()
    }, { timeout: 8_000 }).toBe('票数 3')
    expect(await currentModels(lease.leaseId)).toEqual([])
    await page.getByRole('button', { name: '读取模型' }).click()
    await expect.poll(() => page.locator('output').textContent()).toBe('左翼')
    expect(paths.has('/lesson/' + encodeURIComponent('双翼.glb'))).toBe(true)
    expect(await currentModels(lease.leaseId)).toEqual([{ name: expect.stringMatching(/双翼\.glb$/), path: await fs.realpath(publicModel) }])

    // The editor reloads the same tab by renewing the lease, keeping the server.
    lease = await open()
    const next = lease.url.replace(/^courseware-preview:/, 'https:')
    origin = new URL(next).origin
    await page.goto(next)
    await button.waitFor()
    expect(await lookup(0, '票数 ')).toBeNull()
    expect(await currentModels(lease.leaseId)).toEqual([])
    expect(errors).toEqual([])
    await fs.rename(filename, path.join(root, 'moved.html'))
    const stopped = await preview.development({ type: 'html-preview.development', tabId, leaseId: lease.leaseId, action: 'status' })
    expect(stopped.running).toBe(false)
    await expect(fetch(status.origin!)).rejects.toThrow()
    lease = undefined
  } finally {
    try {
      if (lease) await preview.development({ type: 'html-preview.development', tabId, leaseId: lease.leaseId, action: 'stop' })
    } finally {
      preview.dispose()
      await browser?.close()
      await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}, 60_000)
