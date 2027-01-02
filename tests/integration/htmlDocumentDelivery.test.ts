// @vitest-environment node
import { unzipSync } from 'fflate'
import { webPackageRequirements } from '../../src/main/workbench/delivery/htmlWebPackage'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { launchTestChromium } from '../helpers/launchTestChromium'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { buildHtmlDocumentDelivery } from '../../src/main/workbench/delivery/htmlDocumentDelivery'
import { resolveExportDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'

function deliveryHost(root: string, workspaceRoot: string) {
  const host = new DocumentHostService(path.join(root, 'documents'))
  const gateway = host.tools, access = (runId: string) => gateway.runFileAccess(runId)
  const service = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(root, 'receipts')),
    authorize: async () => {}, resolveSaveDestination: async () => { throw new Error('No save was requested') },
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, access),
    assertExportTarget: async filename => {
      const open = host.registry.findOpenFile(filename)
      if (open) await open.drain()
    },
    buildHtml: (runId, snapshot, options) => buildHtmlDocumentDelivery(host, snapshot, { runId, ...fileAccess }, options), writer: workbenchExportWriter,
  })
  gateway.configureHostServices({ deliveries: service })
  const fileAccess = { permission: 'workspace' as const, workspaceRoot }
  return { host, gateway, fileAccess }
}

it.each([
  ['versions', 'iframe'], ['alias', 'iframe'], ['versions', 'download'], ['alias', 'child link'],
  ['versions', 'form action'], ['alias', 'button formaction'], ['versions', 'input formaction'],
  ['versions', 'literal ampersand'], ['versions', 'template base'], ['versions', 'empty href'],
  ['versions', 'inherited base'], ['\u3000versions', 'wide download'], ['versions', 'meta refresh'],
])('keeps an earlier export through %s as a %s after reopening the source', async (folder, usage) => {
  const root = await mkdtemp(path.join(tmpdir(), 'html-reused-export-'))
  const workspaceRoot = path.join(root, 'workspace')
  const directory = folder === 'alias' ? 'versions' : folder
  const versions = path.join(workspaceRoot, directory)
  const entry = path.join(workspaceRoot, 'index.html')
  const filename = usage === 'literal ampersand' ? 'report&note.html' : 'show.html'
  const output = path.join(versions, filename)
  const { host, gateway, fileAccess } = deliveryHost(root, workspaceRoot)
  async function open(runId: string) {
    await gateway.beginRun({ runId, actor: 'agent', documents: [], fileAccess })
    const file = await host.agentFiles.execute({ runId, ...fileAccess }, 'file.open', { path: 'index.html' }, 'open')
    return gateway.completeOpenedDocument(runId, file.opened!, { selection: 'select' })
  }
  const publish = (runId: string, target: string, destination = directory + '/' + filename) =>
    gateway.execute(runId, destination, { name: 'document.export', input: { target, destination } })
  try {
    await mkdir(versions, { recursive: true })
    if (folder !== directory) await symlink(versions, path.join(workspaceRoot, folder), 'junction')
    await writeFile(entry, '<!doctype html><h1>First edition</h1>')
    const first = await open('first')
    expect(await publish('first', first.target)).toMatchObject({ kind: 'read', data: { status: 'written' } })
    await gateway.stop('first')
    await host.operate({ type: 'close', documentId: first.documentId })

    let link = `<iframe src="${folder}/show.html"></iframe>`
    if (usage === 'download') link = '<a href="versions/show.html" download>Download previous edition</a>'
    if (usage === 'wide download') link = '<a href="&#x3000;versions/show.html" download>Previous edition</a>'
    if (usage === 'meta refresh') link = '<meta http-equiv="refresh" content="0;url=versions/show.html"><p>Previous edition</p>'
    if (usage === 'form action') link = '<form action="versions/show.html"><button>Previous edition</button></form>'
    if (usage === 'button formaction') link = '<form><button formaction="alias/show.html#first">Previous edition</button></form>'
    if (usage === 'input formaction') link = '<form><input type="submit" formaction="versions/show.html" value="Previous edition"></form>'
    if (usage === 'literal ampersand') link = '<a href="versions/report&note.html" download>Previous edition</a>'
    if (usage === 'template base') link = '<template><base href="archive/"></template><a href="versions/show.html">Previous edition</a>'
    if (usage === 'inherited base') link = `<base href="versions/show.html"><iframe srcdoc="<a href download>Previous edition</a>"></iframe>`
    if (usage === 'empty href') link = '<base href="versions/show.html"><a href="" download="old.html">Previous edition</a>'
    if (usage === 'child link') {
      await mkdir(path.join(workspaceRoot, 'pages'))
      await writeFile(path.join(workspaceRoot, 'pages', 'menu.html'),
        `<a href="sh%6fw.html?v=1#intro">Previous edition</a><base href="../${folder}/">`)
      link = '<iframe src="pages/menu.html"></iframe>'
    }
    await writeFile(entry, '<!doctype html><h1>Second edition</h1>' + link)
    const current = await open('current')
    expect(current.documentId).not.toBe(first.documentId)
    expect(await publish('current', current.target)).toMatchObject({
      kind: 'error', code: 'delivery-rejected', data: { destinationConflict: true },
    })
    const child = await readFile(output, 'utf8')
    expect(child).toContain('First edition')
    expect(child).not.toContain('Second edition')
    expect(await publish('current', current.target, 'new.html')).toMatchObject({ kind: 'read', data: { status: 'written' } })
    const copy = await readFile(path.join(workspaceRoot, 'new.html'), 'utf8')
    if (usage === 'iframe') expect(copy).toContain('First edition')
    else {
      expect(copy).not.toContain('First edition')
      expect(copy).toMatch(/previous edition/i)
    }
    expect(copy).toContain('Second edition')
    if (usage === 'download') {
      await gateway.stop('current')
      await host.operate({ type: 'close', documentId: current.documentId })
      // The same spelling under a remote base no longer points to our local export.
      await writeFile(entry, '<h1>Third edition</h1><base href="https://example.org/"><a href="versions/show.html">Online</a>')
      const removed = await open('removed')
      expect(await publish('removed', removed.target)).toMatchObject({ kind: 'read', data: { status: 'written' } })
      expect(await readFile(output, 'utf8')).toContain('Third edition')
    }
  } finally {
    await gateway.stop('current')
    if (usage === 'download') await gateway.stop('removed')
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 25_000)

it.each([
  '<script type="module" src="./app.js"></script>',
  '<script>import("./app.js")</script>',
])('directs Vite transforms from %s to the interactive exporter before document.export writes an unusable page', async script => {
  const root = await mkdtemp(path.join(tmpdir(), 'vite-delivery-'))
  const workspaceRoot = path.join(root, 'workspace')
  await mkdir(workspaceRoot)
  const { host, gateway, fileAccess } = deliveryHost(root, workspaceRoot)
  const runId = 'vite-export'
  try {
    await writeFile(path.join(workspaceRoot, 'package.json'), JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' } }))
    await writeFile(path.join(workspaceRoot, 'index.html'), '<main></main>' + script)
    await writeFile(path.join(workspaceRoot, 'app.js'), 'document.querySelector("main").textContent = import.meta.env.MODE')
    await gateway.beginRun({ runId, actor: 'agent', documents: [], fileAccess })
    const file = await host.agentFiles.execute({ runId, ...fileAccess }, 'file.open', { path: 'index.html' }, 'open')
    const { target } = await gateway.completeOpenedDocument(runId, file.opened!, { selection: 'select' })
    const call = { name: 'document.export', input: { target, destination: 'reader.html' } }
    expect(await gateway.execute(runId, 'publish', call)).toMatchObject({
      kind: 'error', code: 'delivery-rejected', message: expect.stringMatching(/Vite.*导出离线网页/),
    })
    await expect(readFile(path.join(workspaceRoot, 'reader.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await gateway.stop(runId)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 25_000)

it('detects a required Vite runtime with only a single-file grant and keeps ordinary fallback code portable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vite-single-file-'))
  const workspaceRoot = path.join(root, 'workspace')
  const filename = path.join(root, 'index.html')
  const access = { runId: 'single-page', permission: 'workspace' as const, workspaceRoot, boundPaths: [filename] }
  try {
    await mkdir(workspaceRoot)
    await writeFile(filename, '<main></main><script type="module">document.querySelector("main").textContent=import.meta.env.MODE</script>')
    const host = new DocumentHostService(path.join(root, 'documents'))
    const { documentId, epoch } = await host.open(filename)
    const current = () => host.internalAPI.read(documentId)
    const edit = async (operationId: string, source: string) => {
      const result = await host.internalAPI.dispatch({ actor: 'human', documentId, epoch, operationId, baseRevision: (await current()).revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
      expect(result.status).toBe('applied')
    }
    await expect(buildHtmlDocumentDelivery(host, await current(), access)).rejects.toThrow(/Vite.*导出离线网页/)
    await edit('immediate', '<script type="module">(() => { document.title=import.meta.env.MODE })()</script>')
    await expect(buildHtmlDocumentDelivery(host, await current(), access)).rejects.toThrow(/Vite.*导出离线网页/)
    const source = `<main>%MODE%</main><script type="module">
      const whenBuilt = () => import.meta.env.MODE
      export default [
        import.meta.env?.MODE ?? "import.meta.env.MODE",
        (import.meta.env && import.meta.env.MODE) || "portable",
        import.meta.env ? import.meta.env.VITE_NAME : "offline",
        typeof import.meta.env !== "undefined" ? import.meta.env.MODE : "offline",
        import.meta.env != null ? import.meta.env.MODE : "offline",
        "env" in import.meta ? import.meta.env.MODE : "offline",
        import.meta.env ? whenBuilt() : "offline",
        (() => { if (!import.meta.env) return "early"; return import.meta.env.MODE })()
      ]
    </script>`
    await edit('fallback', source)
    const result = await buildHtmlDocumentDelivery(host, await current(), access)
    const html = new TextDecoder().decode(result.bytes)
    expect(html).toContain('%MODE%')
    const code = /<script type="module">([\s\S]*?)<\/script>/.exec(html)![1]!
    const url = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code)
    expect((await import(/* @vite-ignore */ url)).default).toEqual([
      'import.meta.env.MODE', 'portable', 'offline', 'offline', 'offline', 'offline', 'offline', 'early',
    ])
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

it('exports an opened HTML draft with its picture through the ordinary document target, preserving the source', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'html-delivery-'))
  const workspaceRoot = path.join(root, 'workspace')
  await mkdir(workspaceRoot)
  const { host, gateway, fileAccess } = deliveryHost(root, workspaceRoot)
  const filename = path.join(workspaceRoot, '活动.html')
  const source = '<img src="toy.png"><button onclick="this.textContent=42">查看</button>' +
    '<input><output></output><script>document.querySelector("output").innerHTML=document.querySelector("input").value</script>'
  try {
    await writeFile(filename, source)
    const picture = await sharp({ create: { width: 23, height: 19, channels: 3, background: 'red' } }).png().toBuffer()
    await writeFile(path.join(workspaceRoot, 'toy.png'), picture)
    const runId = 'opening'
    await gateway.beginRun({ runId, actor: 'agent', documents: [], fileAccess })
    const file = await host.agentFiles.execute({ runId, ...fileAccess }, 'file.open', { path: '活动.html' }, 'open')
    const opened = await gateway.completeOpenedDocument(runId, file.opened!, { selection: 'select' })
    expect(gateway.ordinaryTools().map(t => t.name)).toContain('document.export')
    const { documentId, target } = opened, { epoch, revision } = await host.internalAPI.read(documentId)
    await host.internalAPI.dispatch({ actor: 'human', documentId, epoch, operationId: 'change', baseRevision: revision,
      mutation: { type: 'command', command: { type: 'markdown.replace', source: source.replace('查看', '看余座') } } })
    const call = { name: 'document.export', input: { target, destination: '家长.html' } }
    const rejected = await gateway.execute(runId, 'same-name', { ...call, input: { target, destination: '活动.html' } })
    expect(rejected).toMatchObject({ kind: 'error', code: 'delivery-rejected', message: expect.stringContaining('不能覆盖当前原稿') })
    expect(rejected).not.toHaveProperty('data.offlineHtml')
    const delivery = await gateway.execute(runId, 'publish', call)
    const destination = path.join(workspaceRoot, '家长.html')
    expect(delivery).toMatchObject({ kind: 'read', data: { status: 'written', path: destination, exportedRevision: revision + 1 } })
    expect(modelToolResult('document.export', delivery)).toMatchObject({ kind: 'read', data: {
      exportedRevision: revision + 1,
      offlineHtml: expect.stringContaining('已内嵌 1 个本地依赖（toy.png）'),
      warnings: expect.arrayContaining([expect.stringContaining('innerHTML')]),
    } })
    expect(await gateway.execute(runId, 'publish', call)).toEqual(delivery)
    expect(await readFile(filename, 'utf8')).toBe(source)
    expect((await host.internalAPI.read(documentId)).dirty).toBe(true)
    const portable = path.join(root, 'reader.html')
    await writeFile(portable, await readFile(destination))
    const browser = await launchTestChromium()
    try {
      const page = await browser.newPage({ offline: true })
      await page.goto(pathToFileURL(portable).href)
      expect(await page.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(23)
      await page.getByRole('button', { name: '看余座' }).click({ timeout: 3000 })
      expect(await page.locator('button').innerText()).toBe('42')
    } finally { await browser.close() }
    const current = await host.internalAPI.read(documentId)
    const external = { runId, permission: 'workspace' as const, workspaceRoot: path.join(root, 'documents') }
    await expect(buildHtmlDocumentDelivery(host, current, { ...external, boundPaths: [filename] })).rejects.toThrow(/toy.png/)
    const authorized = await buildHtmlDocumentDelivery(host, current, { ...external, boundPaths: [filename, path.join(workspaceRoot, 'toy.png')] })
    expect(new TextDecoder().decode(authorized.bytes)).toContain('data:image/png;base64,')
    expect(await gateway.execute(runId, 'pptx', { name: 'document.export', input: { target, format: 'pptx' } }))
      .toMatchObject({ kind: 'error', code: 'invalid-input' })
  } finally {
    await gateway.stop('opening')
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 25000)

it.each([
  ['fetch("file.json")', 'file.json'],
  ['const xhr = new XMLHttpRequest();xhr.open("GET","./list.csv")', 'list.csv'],
  ['const im=new Image();im.src="local.png";ctx.drawImage(im,0,0)', 'local.png'],
  ['gl.texImage2D(0,0,1,1,0,document.getElementById("photo"))', 'photo.png'],
  ['new Worker("./calc.js")', 'calc.js'],
  ['ctx.audioWorklet.addModule("gain.js")', 'gain.js'],
])('identifies a local server requirement in %s', (source, file) => {
  const html = '<img id="photo" src="photo.png"><script>' + source + '</script>'
  expect(webPackageRequirements(html, new Map())).toEqual({ server: true, paths: new Set([file]) })
})

it('ignores examples, unused images, non-local URLs and unrelated methods', () => {
  const html = '<canvas></canvas><img src="pic.png"><script type="application/json">fetch("x")</script>'
    + '<template><script type="module" src="x.js"></script></template><script>/* new Worker("x") */'
    + 'const img=new Image;img.src="data:image/gif;base64,Rw==";ctx.drawImage(img,0,0);'
    + 'fetch("https://example.org");other.open("GET","a");other.addModule("b");new Worker("blob:123")</script>'
  expect(webPackageRequirements(html, new Map()).server).toBe(false)
})

it.each([true, false])('publishes just the reachable web package and startup files through document.export (server=%s)', async server => {
  const root = await mkdtemp(path.join(tmpdir(), 'web-package-'))
  const workspaceRoot = path.join(root, 'workspace')
  await mkdir(workspaceRoot)
  const { host, gateway, fileAccess } = deliveryHost(root, workspaceRoot)
  const runId = 'package'
  try {
    const html = '<img src="pic.png"><script ' + (server ? 'type="module" ' : '') + 'src="app.js"></script>'
    await writeFile(path.join(workspaceRoot, 'source.html'), html)
    await writeFile(path.join(workspaceRoot, 'app.js'), server
      ? 'import {film} from "guoling/film"; new Worker("job.js"); const x=new XMLHttpRequest();x.open("GET","data.txt")'
      : 'document.title="standalone"')
    for (const file of ['pic.png', 'data.txt', 'job.js', 'private.txt']) await writeFile(path.join(workspaceRoot, file), file)
    await gateway.beginRun({ runId, actor: 'agent', documents: [], fileAccess })
    const file = await host.agentFiles.execute({ runId, ...fileAccess }, 'file.open', { path: 'source.html' }, 'open')
    const { target } = await gateway.completeOpenedDocument(runId, file.opened!, { selection: 'select' })
    const result = await gateway.execute(runId, 'zip', { name: 'document.export',
      input: { target, destination: 'site.zip', format: 'web-package' } })
    expect(result).toMatchObject({ kind: 'read', data: { status: 'written', format: 'web-package' } })
    const files = unzipSync(await readFile(path.join(workspaceRoot, 'site.zip')))
    expect(Object.keys(files).sort()).toEqual(['index.html', 'app.js', 'pic.png', ...(server ? ['启动预览.cmd', 'job.js', 'data.txt'] : [])].sort())
    const entry = new TextDecoder().decode(files['index.html'])
    expect(entry).toContain('src="pic.png"')
    if (server) expect(entry).toContain('"guoling/film":"data:text/javascript;base64,')
    expect(await readFile(path.join(workspaceRoot, 'source.html'), 'utf8')).toBe(html)
  } finally {
    await gateway.stop(runId)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
