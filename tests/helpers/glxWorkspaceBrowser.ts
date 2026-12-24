import { build } from 'esbuild'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { glxPreviewResponse } from '../../src/main/workbench/glx/GlxPreviewProtocol'
import { uiDocumentSnapshot } from '../../src/main/workbench/uiDocumentSnapshot'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { GlxDesktopRequest } from '../../src/shared/workbench/glxDesktop'
import { closeTestDocuments } from './closeTestDocuments'
import { launchTestChromium } from './launchTestChromium'

// Replace only Electron IPC, the file picker and the protocol transport.
// Keep inactive tabs mounted, just as the desktop does.
const harness = `
  import { createRoot } from 'react-dom/client'
  import { useState } from 'react'
  import './src/renderer/styles/variables.css'
  import './src/renderer/styles/editorChrome.css'
  import { GlxWorkspace } from './src/renderer/glx/GlxWorkspace'
  const listeners = new Set()
  window.receive = event => listeners.forEach(fn => fn(event))
  window.desktopAPI = { glx: window.hostGlx }
  const api = { read: window.read, dispatch: window.dispatch, saveWithDialog: window.save,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } }
  const root = createRoot(document.querySelector('main'))
  function Tabs({ids}) {
    const [active, activate] = useState(ids[0])
    return <><nav>{ids.map((id, i) => <button key={id} onClick={() => activate(id)}>文档{1+i}</button>)}</nav>
      {ids.map(id => <div key={id} hidden={active !== id} style={{height:'calc(100vh - 32px)'}}>
        <GlxWorkspace api={api} documentId={id} active={id === active} onDirtyChange={() => {}} />
      </div>)}</>
  }
  window.mount = ids => root.render(ids.length ? <Tabs ids={ids} /> : null)
`

export async function glxWorkspaceBrowser(models: DocumentModel[]) {
  const bundle = await build({ stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic', logLevel: 'silent',
    plugins: [{ name: 'workspace-url', setup(builder) {
      builder.onLoad({ filter:/\.worker\.min\.mjs$/ }, async args => args.suffix === '?url'
        ? { contents:await readFile(args.path), loader:'dataurl' } : undefined)
    } }],
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'dataurl' } })
  const browser = await launchTestChromium()
  const dir = await mkdtemp(join(tmpdir(), 'workspace-browser-'))
  const host = new DocumentHostService(join(dir, 'host'))
  let unsubscribe: (() => void) | undefined
  onTestFinished(async () => {
    unsubscribe?.()
    await browser.close()
    await closeTestDocuments(host)
    await rm(dir, { recursive: true, force: true })
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1320, height: 800 } })
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const controls: { before?(input: GlxDesktopRequest): Promise<void> } = {}
  const previews = new Map<string, { revision: number; url: string }>()
  const origin = 'https://workspace.test/'
  const ids: string[] = []
  for (const model of models) ids.push((await host.createGlx(model)).documentId)
  const file = (id: string) => join(dir, id + '.glx')
  await page.exposeFunction('read', async (id: string) => uiDocumentSnapshot(await host.internalAPI.read(id)))
  await page.exposeFunction('save', async (id: string) => uiDocumentSnapshot(await host.saveGlx(id, file(id))))
  await page.exposeFunction('dispatch', host.internalAPI.dispatch)
  await page.exposeFunction('hostGlx', async (input: GlxDesktopRequest) => {
    await controls.before?.(input)
    const result = await operateGlx(host, { webContents: { id: 17 } } as Electron.BrowserWindow, input)
    if (input.type !== 'preview' || typeof result !== 'string') return result
    if (input.blockId && !input.editing) previews.set(input.blockId, { revision: input.baseRevision, url: result })
    return origin + encodeURIComponent(result)
  })
  await page.route(origin + '**', async route => {
    const url = route.request().url()
    if (url === origin) return route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><style>body{margin:0}main{height:100vh}*{box-sizing:border-box}</style><main></main>' })
    const response = glxPreviewResponse(new Request(decodeURIComponent(url.slice(origin.length))))
    if (!response) return route.fulfill({ status: 410 })
    return route.fulfill({ body: Buffer.from(await response.arrayBuffer()), headers: Object.fromEntries(response.headers) })
  })
  await page.goto(origin)
  for (const asset of bundle.outputFiles) {
    if (asset.path.endsWith('.css')) await page.addStyleTag({ content: asset.text })
    if (asset.path.endsWith('.js')) await page.addScriptTag({ content: asset.text })
  }
  const active = page.locator('.glx-workspace[data-active="true"]')
  const mount = async (ids: string[]) => {
    await page.evaluate(ids => Reflect.get(window, 'mount')(ids), ids)
    if (!ids.length) return active.waitFor({ state: 'detached' })
    await expect.poll(() => active.getAttribute('data-document-id')).toBe(ids[0])
  }
  await mount(ids)
  unsubscribe = host.subscribeEvents(event => {
    const view = event.type === 'changed' ? { type: event.type, snapshot: uiDocumentSnapshot(event.snapshot) } : event
    void page.evaluate(message => Reflect.get(window, 'receive')(message), view).catch(e => errors.push(String(e)))
  })
  const source = active.getByLabel('原件源码')
  const open = async () => {
    await active.getByRole('button', { name: '编辑本页' }).click()
    await source.waitFor()
    await source.focus()
  }
  const reopen = async (id: string) => {
    await active.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => host.registry.get(id).read().dirty).toBe(false)
    await mount([])
    await host.operate({ type: 'close', documentId: id })
    const fresh = await host.open(file(id))
    expect(fresh.documentId).not.toBe(id)
    await mount([fresh.documentId])
    return fresh
  }
  return { ids, host, page, controls, active, source, open, reopen, previews, errors }
}
