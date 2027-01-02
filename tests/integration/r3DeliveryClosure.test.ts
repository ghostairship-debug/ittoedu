// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { buildHtmlDocumentDelivery } from '../../src/main/workbench/delivery/htmlDocumentDelivery'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { packageHtmlModules } from '../../src/main/workbench/htmlImport/packagedModules'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { resolveExportDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { launchTestChromium } from '../helpers/launchTestChromium'

function deliveryHost(root: string, workspaceRoot: string) {
  const host = new DocumentHostService(path.join(root, 'documents'))
  const gateway = host.tools
  const access = (runId: string) => gateway.runFileAccess(runId)
  const fileAccess = { permission: 'workspace' as const, workspaceRoot }
  const service = new DocumentDeliveryService({
    documents: {
      read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())),
    },
    operations: new DocumentDeliveryOperationStore(path.join(root, 'receipts')),
    authorize: async () => {},
    resolveSaveDestination: async () => { throw new Error('No save was requested') },
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, access),
    assertExportTarget: async filename => {
      const open = host.registry.findOpenFile(filename)
      if (open) await open.drain()
    },
    buildHtml: (runId, snapshot, options) => buildHtmlDocumentDelivery(host, snapshot, { runId, ...fileAccess }, options),
    writer: workbenchExportWriter,
  })
  gateway.configureHostServices({ deliveries: service })
  return { host, gateway, fileAccess }
}

it('D1: default guoling/film animation HTML plays offline via file:// with 1 player bar, stays cleanly editable on reopen, and strips derived paths from author input', async () => {
  const animationHtml = `<!doctype html>
<meta charset="utf-8">
<main id="stage" data-video-stage>尚未绘制</main>
<script type="module">
import { film } from 'guoling/film'
film(4, (t) => {
  document.getElementById('stage').textContent = 'frame=' + t.toFixed(2)
})
</script>`

  // Case A: default animation creation WITHOUT offline path -> saved index.html plays offline + patches cleanly in Turn 2
  let turn = 0
  const f = await creationWorkspace((_n, req) => {
    turn++
    if (turn === 1) return { name: 'produce', input: { action: 'create', mode: 'animation', workflow: 'create', to: 'index.html', offline: 'index-offline.html' } }
    if (turn === 2) {
      // Author prompt must NOT leak the derived offline destination path!
      expect(JSON.stringify(req.messages)).not.toContain('index-offline.html')
      return { name: 'write', input: { to: 'index.html', text: animationHtml, done: true } }
    }
    if (turn === 3) return { name: 'produce', input: { action: 'edit', mode: 'animation', workflow: 'create', to: 'index.html' } }
    if (turn === 4) {
      // Author view must strip host runtime importmap so author sees clean source and patches cleanly
      expect(JSON.stringify(req.messages)).not.toContain('data-guoling-runtime')
      return { name: 'patch', input: { to: 'index.html', changes: [{ old: 'frame=', text: 'v2=' }], done: true } }
    }
    return '完成'
  }, undefined, true, undefined, true)

  const r1 = await f.send('做一个 4 秒代码动画并导出离线版', [], [], [], [], undefined, undefined, { vision: 'supported' })
  expect(r1.status, JSON.stringify(r1.remainingGoal)).toBe('completed')
  const indexPath = path.join(f.workspaceRoot, 'index.html')
  const offlinePath = path.join(f.workspaceRoot, 'index-offline.html')
  const saved1 = await readFile(indexPath, 'utf8')
  const offline1 = await readFile(offlinePath, 'utf8')
  expect(saved1).toContain('data-guoling-runtime="importmap"')
  expect(saved1).toContain('"guoling/film":"data:text/javascript;base64,')
  expect(offline1).toContain('"guoling/film":"data:text/javascript;base64,')

  // Verify default saved index.html ACTUALLY plays offline via file:// in real headless Edge/Chromium with 1 player bar
  const browser = await launchTestChromium({ channel: 'msedge' })
  try {
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(pathToFileURL(indexPath).href)
    await page.waitForTimeout(300)
    const state = await page.evaluate(() => ({
      text: document.getElementById('stage')?.textContent ?? '',
      players: document.querySelectorAll('[data-guoling-player]').length,
    }))
    expect(errors).toEqual([])
    expect(state.players).toBe(1)
    expect(state.text).toMatch(/^frame=\d+\.\d+$/)
  } finally {
    await browser.close()
  }

  // Turn 2: follow-up edit patches cleanly and keeps runtime importmap
  const r2 = await f.send('把前缀改成 v2=', [indexPath], [], [], [], undefined, undefined, { vision: 'supported' })
  expect(r2.status, JSON.stringify(r2.remainingGoal)).toBe('completed')
  const saved2 = await readFile(indexPath, 'utf8')
  expect(saved2).toContain('v2=')
  expect(saved2).toContain('data-guoling-runtime="importmap"')
}, 30_000)

it('D1: rejects author attempts to write directly into a host-reserved derived destination path', async () => {
  let step = 0
  const f = await creationWorkspace(() => {
    step++
    if (step === 1) return { name: 'produce', input: { action: 'create', mode: 'html', workflow: 'create', to: 'index.html', offline: 'dist-offline.html' } }
    if (step === 2) return [
      { name: 'write', input: { to: 'index.html', text: '<!doctype html><p>原稿</p>' } },
      { name: 'write', input: { to: 'dist-offline.html', text: '<!doctype html><p>重复拷贝</p>', done: true } },
    ]
    return { name: 'patch', input: { to: 'index.html', changes: [{ old: '原稿', text: '原稿已定' }], done: true } }
  }, undefined, true, undefined, true)
  const run = await f.send('做页面并导出离线版', [], [], [], [], undefined, undefined, { vision: 'supported' })
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const rejected = run.tools.find(t => t.call.name === 'write' && (t.call.input as { to?: string })?.to === 'dist-offline.html')
  expect(rejected?.result?.kind).toBe('error')
  expect(await readFile(path.join(f.workspaceRoot, 'dist-offline.html'), 'utf8')).toContain('原稿已定')
})

it('D2 & D3: web-package resolves worker URL base, subpage CORS launcher, subpage guoling/film imports, and static navigation/download links', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'r3-web-pkg-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const workspaceRoot = path.join(root, 'workspace')
  await mkdir(path.join(workspaceRoot, 'workers'), { recursive: true })
  await mkdir(path.join(workspaceRoot, 'files'), { recursive: true })
  const { host, gateway, fileAccess } = deliveryHost(root, workspaceRoot)

  const fixtures: Record<string, string> = {
    'next.html': '<p>NEXT</p><link rel="stylesheet" href="page.css">',
    'page.css': 'p{color:red}',
    'files/list.csv': 'abc',
    'workers/main.js': 'fetch("./data.json").then(r=>r.json()).then(postMessage)',
    'workers/data.json': '[123]',
    'data.json': '[456]',
    'part.html': '<script type="module" src="m.js"></script>',
    'm.js': 'document.body.innerText="interactive section";',
    'bare.html': '<script type="module" src="app.js"></script>',
    'app.js': 'import "guoling/film";document.title="ok";',
    'api.html': '<script>fetch("data.json").then(r=>r.json()).then(v=>document.body.innerText=v)</script>',
  }
  for (const [name, code] of Object.entries(fixtures)) await writeFile(path.join(workspaceRoot, name), code)

  async function pack(runId: string, html: string) {
    const source = 'parent-' + runId + '.html'
    await writeFile(path.join(workspaceRoot, source), html)
    await gateway.beginRun({ runId, actor: 'agent', documents: [], fileAccess })
    try {
      const file = await host.agentFiles.execute({ runId, ...fileAccess }, 'file.open', { path: source }, 'open')
      const { target } = await gateway.completeOpenedDocument(runId, file.opened!, { selection: 'select' })
      const destination = runId + '.zip'
      const res = await gateway.execute(runId, 'zip', { name: 'document.export', input: { target, destination, format: 'web-package' } })
      expect(res.kind, JSON.stringify(res)).toBe('read')
      const zip = unzipSync(await readFile(path.join(workspaceRoot, destination)))
      return { entries: Object.keys(zip).sort(), zip }
    } finally {
      await gateway.stop(runId)
    }
  }

  // Worker relative fetch resolves against workers/data.json ([123]), NOT root data.json ([456])
  const workerPkg = await pack('worker', '<script>new Worker("workers/main.js")</script>')
  expect(workerPkg.entries).toEqual(['index.html', 'workers/data.json', 'workers/main.js', '启动预览.cmd'].sort())
  expect(Buffer.from(workerPkg.zip['workers/data.json']).toString()).toBe('[123]')

  // Local navigation link packs next.html + its page.css without needing a server
  const navPkg = await pack('navigation', '<a href="next.html">下一关</a>')
  expect(navPkg.entries).toEqual(['index.html', 'next.html', 'page.css'].sort())

  // Local download link packs files/list.csv
  const dlPkg = await pack('download', '<a download href="files/list.csv">下载</a>')
  expect(dlPkg.entries).toEqual(['files/list.csv', 'index.html'].sort())

  // iframe with module script gets launcher
  const partPkg = await pack('part', '<iframe src="part.html"></iframe>')
  expect(partPkg.entries).toEqual(['index.html', 'm.js', 'part.html', '启动预览.cmd'].sort())

  // iframe with fetch gets launcher and data.json
  const apiPkg = await pack('api', '<iframe src="api.html"></iframe>')
  expect(apiPkg.entries).toEqual(['api.html', 'data.json', 'index.html', '启动预览.cmd'].sort())

  // iframe with guoling/film succeeds and embeds film importmap inside bare.html + launcher
  const barePkg = await pack('bare', '<iframe src="bare.html"></iframe>')
  expect(barePkg.entries).toEqual(['app.js', 'bare.html', 'index.html', '启动预览.cmd'].sort())
  expect(Buffer.from(barePkg.zip['bare.html']).toString()).toContain('"guoling/film":"data:text/javascript;base64,')
}, 25_000)

it('D4: pins three@version across addons and preserves repeated images under CSP script-src none in real browser', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'r3-d4-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const dir = path.join(root, 'node_modules', 'three')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'three', version: '0.170.0', main: 'index.js' }))
  await writeFile(path.join(dir, 'index.js'), 'export const REVISION="170"')
  await writeFile(path.join(dir, 'add.js'), 'import {REVISION} from "three"; export const addonRevision=REVISION;')
  const entry = path.join(root, 'demo.html')
  const code = '<!doctype html><body><div id="title">waiting</div><script type="module">import {REVISION} from "three@0.170.0";import {addonRevision} from "three@0.170.0/add.js";document.body.innerText="core="+REVISION+", addon sees="+addonRevision</script>'
  const assembled = await packageHtmlModules(code, undefined, entry, { allowRemote: false })

  const pic = await sharp({ create: { width: 5, height: 6, channels: 3, background: 'green' } }).png().toBuffer()
  const src = 'data:image/png;base64,' + pic.toString('base64')
  const cspHtml = `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src 'none'"><body><img src="${src}"><img src="${src}">`
  const closure = await captureHtmlClosure({ html: cspHtml, portableData: true })
  const cspExport = await preparePortableHtml({ filename: 'csp.html', text: cspHtml, closure }, [], { readerProfile: 'uncompressed' })

  const browser = await launchTestChromium({ channel: 'msedge' })
  try {
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))

    const threePath = path.join(root, 'three-out.html')
    await writeFile(threePath, assembled)
    await page.goto(pathToFileURL(threePath).href)
    await page.waitForTimeout(300)
    expect(await page.evaluate(() => document.body.innerText.trim())).toBe('core=170, addon sees=170')
    expect(errors).toEqual([])

    const cspPath = path.join(root, 'csp-out.html')
    await writeFile(cspPath, cspExport)
    await page.goto(pathToFileURL(cspPath).href)
    await page.waitForTimeout(200)
    expect(await page.evaluate(() => [...document.images].map(i => i.naturalWidth))).toEqual([5, 5])
    expect(errors).toEqual([])
  } finally {
    await browser.close()
  }
}, 30_000)
