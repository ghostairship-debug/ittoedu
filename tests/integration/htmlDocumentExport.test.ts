// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow } from 'electron'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { buildHtmlDocumentDelivery } from '../../src/main/workbench/delivery/htmlDocumentDelivery'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { htmlDocumentExportSchema } from '../../src/shared/workbench/htmlDocumentExport'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn(), showMessageBox: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))
const parent = {} as BrowserWindow
let root: string, destination: string, host: DocumentHostService
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-document-export-'))
  host = new DocumentHostService(path.join(root, 'journal'))
  destination = path.join(root, 'copy.html')
  dialog.showSaveDialog.mockReset().mockResolvedValue({ canceled: false, filePath: destination })
})
afterEach(async () => {
  await closeTestDocuments(host)
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('html-document-export-'))
    await fs.rm(root, { force: true, recursive: true })
})

function request({ documentId, epoch, revision, binding }: DocumentSnapshot) {
  return htmlDocumentExportSchema.parse({ type: 'html-document', documentId, epoch, revision,
    bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
}
async function edit({ documentId, epoch, revision }: DocumentSnapshot, source: string) {
  const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
    operationId: 'change-' + documentId, mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  expect(result.status).toBe('applied')
  return host.internalAPI.read(documentId)
}

it.each([
  'const { MODE } = import.meta.env; export default MODE',
  'function start() { return import.meta.env.MODE } start()',
  'const start = () => import.meta.env.MODE; export default start()',
  'function start({ MODE } = import.meta.env) { return MODE } export default start()',
  'import.meta.env ??= globalThis.APP_ENV; export default import.meta.env.MODE',
  'const defaults = {}; function init(defaults) { import.meta.env ??= defaults; return import.meta.env.MODE } export default init()',
])('routes an unguarded single-file startup to Vite before delivery: %s', async code => {
  const url = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code)
  await expect(import(/* @vite-ignore */ url)).rejects.toThrow(/undefined/)
  const file = path.join(root, 'index.html')
  // One inline module's fallback cannot supply another module's import.meta.
  await fs.writeFile(file, `<script type="module">import.meta.env ??= { MODE: 'offline' }</script><script type="module">${code}</script>`)
  await expect(buildHtmlDocumentDelivery(host, await host.open(file))).rejects.toThrow(/Vite.*导出离线网页/)
})

it.each([
  'import.meta.env ??= { MODE: "offline" }',
  'const defaults = { MODE: "offline" }; import.meta.env ??= defaults',
  'function init() { const defaults = { MODE: "offline" }; import.meta.env ??= defaults } init()',
  'const defaults = { MODE: "offline" }; function init() { import.meta.env ??= defaults } init()',
  'if (!import.meta.env) import.meta.env = { MODE: "offline" }',
  'if (import.meta.env == null) import.meta.env = { MODE: "offline" }',
  'if (typeof import.meta.env === "undefined") import.meta.env = { MODE: "offline" }',
])('keeps a single-file startup portable with local defaults: %s', async fallback => {
  const file = path.join(root, 'index.html')
  const source = `<script type="module">
    function start() { return import.meta.env.MODE }
    ${fallback}
    const { MODE } = import.meta.env
    export default [MODE, import.meta.env.MODE, start()]
  </script>`
  await fs.writeFile(file, source)
  const result = await buildHtmlDocumentDelivery(host, await host.open(file))
  const html = new TextDecoder().decode(result.bytes)
  const code = /<script type="module">([\s\S]*?)<\/script>/.exec(html)![1]!
  const url = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code)
  expect((await import(/* @vite-ignore */ url)).default).toEqual(['offline', 'offline', 'offline'])
})

it('exports the current interactive document with retained media, current open CSS and newly referenced scripts, without saving', async () => {
  const filename = path.join(root, 'page.html'), stylesheet = path.join(root, 'page.css')
  const original = '<link rel="stylesheet" href="page.css"><img src="icon.png">'
  await Promise.all([fs.writeFile(filename, original), fs.writeFile(stylesheet, 'body {color: red}'),
    fs.writeFile(path.join(root, 'icon.png'), new Uint8Array([1, 2, 3])),
    fs.writeFile(path.join(root, 'run.js'), 'document.querySelector("button").onclick = e => e.target.textContent = "完成"')])
  const opened = await host.open(filename)
  await fs.unlink(path.join(root, 'icon.png'))
  await edit(await host.open(stylesheet), 'body {color: blue}')
  const current = await edit(opened, original + '<button>当前稿</button><script src="run.js"></script>')
  await expect(exportHtmlDocument(parent, host, request(opened))).rejects.toThrow('已变化')
  expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  expect(await exportHtmlDocument(parent, host, request(current))).toEqual({ path: destination })
  const { window } = new JSDOM(await fs.readFile(destination), { runScripts: 'dangerously' })
  try {
    const button = window.document.querySelector('button')!
    expect(button.textContent).toBe('当前稿')
    button.click()
    expect(button.textContent).toBe('完成')
    expect(window.document.querySelector('img')!.src).toBe('data:image/png;base64,AQID')
    expect(window.getComputedStyle(window.document.body).color).toBe('rgb(0, 0, 255)')
    expect(window.document.querySelector('[src="run.js"],link[rel=stylesheet]')).toBeNull()
  } finally { window.close() }
  expect(await fs.readFile(filename, 'utf8')).toBe(original)
  expect(await fs.readFile(stylesheet, 'utf8')).toContain('red')
  expect(await host.internalAPI.read(current.documentId)).toMatchObject({ binding: current.binding, dirty: true, revision: current.revision })
})

it('compiles enhanced copies with a visible fallback when the desktop browser is absent, leaving uncompressed output opt-in', async () => {
  const source = '<!--author comment--><div>原稿</div><script>window.demo = 1 + 2</script>'
  const draft = await host.internalAPI.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '例子.html')
  const input = request(draft)
  const result = await exportHtmlDocument(parent, host, { ...input, readerProfile: 'enhanced' })
  expect(result).toMatchObject({ warning: expect.stringContaining('已回退安全档') })
  const html = await fs.readFile(destination, 'utf8')
  expect(html).not.toContain('author comment')
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  try { expect(window.demo).toBe(3) } finally { window.close() }
  destination = path.join(root, 'uncompressed.html')
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: destination })
  await exportHtmlDocument(parent, host, { ...input, readerProfile: 'uncompressed' })
  expect(await fs.readFile(destination, 'utf8')).toContain(source)
  expect((await host.internalAPI.read(draft.documentId)).model).toMatchObject({ source })
})

it('loads native deferred scripts and a shared cyclic module graph in the root and nested offline documents', async () => {
  const files = {
    'index.html': '<!doctype html><head><script defer src="first.js"></script><script defer src="second.js"></script>' +
      '<script async src="async.js"></script><script type="module" src="start.js"></script>' +
      '<script type="module">import {view} from "./view.js";window.shared=view()</script></head>' +
      '<body><button>点击</button><iframe id="nested" src="nested.html"></iframe>' +
      '<iframe id="isolated" sandbox="allow-scripts" src="isolated.html"></iframe></body>',
    'first.js': 'window.first = !!document.querySelector("button")',
    'second.js': 'window.second = window.first',
    'async.js': 'window.loaded = true',
    'start.js': 'import {view} from "./view.js"; window.value = view(); document.querySelector("button").onclick=()=>import("./lazy.js").then(m=>document.title=m.title)',
    'view.js': 'window.count=(window.count||0)+1;import "./cycle.js";export const view=()=>47',
    'cycle.js': 'import "./view.js"',
    'lazy.js': 'export const title = "完成"',
    'nested.html': '<body><button onclick="this.textContent=parent.document.title">共享标题</button>' +
      '<script defer src="nested.js"></script><script type="module" src="frame.js"></script></body>',
    'isolated.html': '<script>try {document.title=parent.document.title} catch(e) {document.title=e.name}</script>',
    'nested.js': 'window.letter="A"',
    'frame.js': 'window.number = 7',
  }
  await Promise.all(Object.entries(files).map(([name, text]) => fs.writeFile(path.join(root, name), text)))
  const source = await host.open(path.join(root, 'index.html'))
  await exportHtmlDocument(parent, host, request(source))
  const html = await fs.readFile(destination, 'utf8')
  expect(html).not.toMatch(/guoling-parser-|installAuthoredDocumentPrograms|data-cw-(?:defer|async)|document\.write/)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    const failures: string[] = []
    page.on('pageerror', error => failures.push(error.message))
    page.on('request', request => {
      if (/^(?:file|https?):/.test(request.url()) && request.url() !== pathToFileURL(destination).href) failures.push(request.url())
    })
    await page.goto(pathToFileURL(destination).href)
    const read = await page.evaluate(() => {
      const main = window as unknown as Record<string, unknown>
      const child = window.frames[0] as unknown as Record<string, unknown>
      return [main.second, main.loaded, main.count, main.shared, main.value, child.letter, child.number]
    })
    expect(failures).toEqual([])
    expect(read).toEqual([true, true, 1, 47, 47, 'A', 7])
    await page.getByRole('button').click()
    await page.waitForFunction(() => document.title === '完成', undefined, { timeout: 3000 })
    const nested = page.frameLocator('#nested').getByRole('button')
    await nested.click({ timeout: 3000 })
    expect(await nested.textContent()).toBe('完成')
    expect(await page.frameLocator('#isolated').locator('html').evaluate(el => el.ownerDocument.title)).toBe('SecurityError')
    expect(failures).toEqual([])
  } finally { await browser.close() }
})

it('keeps classic dynamic imports and module buttons working after a cold reopen, edit and second export', async () => {
  const source = path.join(root, 'source')
  await fs.mkdir(path.join(source, 'ui'), { recursive: true })
  const files = {
    'event.html': `<button onclick="import('./lazy.js').then(m=>document.title=m.title)">单独</button>`,
    'mixed.html': '<button id="classic">普通</button><button id="module">模块</button>'
      + '<script src="ui/boot.js"></script><script type="module">'
      + 'document.querySelector("#module").onclick=()=>import("./lazy.js").then(m=>document.title=m.title)</script>',
    'ui/boot.js': 'document.querySelector("#classic").onclick=()=>import("./lazy.js?v=1").then(m=>document.title=m.title)',
    'ui/lazy.js': 'export const title="经典入口"',
    'lazy.js': 'import "./cue.js"; export const title="模块入口"',
    'cue.js': 'import "./lazy.js"',
  }
  await Promise.all(Object.entries(files).map(([name, text]) => fs.writeFile(path.join(source, name), text)))
  const single = path.join(root, 'single.html'), second = path.join(root, 'second.html')
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: single })
  await exportHtmlDocument(parent, host, request(await host.open(path.join(source, 'event.html'))))
  await exportHtmlDocument(parent, host, request(await host.open(path.join(source, 'mixed.html'))))
  await closeTestDocuments(host)
  host = new DocumentHostService(path.join(root, 'reopened'))
  const reopened = await host.open(destination)
  const original = (await fs.readFile(destination, 'utf8')).replace('>普通<', '>改后<')
  await fs.writeFile(path.join(root, 'new.json'), '{"label":"新数据"}')
  // New imports on either side of the original map must not shadow its buttons.
  const updated = await edit(reopened,
    `<button onclick="import('./new.json',{with:{type:'json'}}).then(m=>document.title=m.default.label)">新读</button>`
    + original + '<button id="extra">新写</button><script type="module">'
    + 'import data from "./new.json" with {type:"json"};'
    + 'document.querySelector("#extra").onclick=()=>document.title=data.label+"已读"</script>')
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: second })
  expect(await exportHtmlDocument(parent, host, request(updated))).toMatchObject({ path: second })
  await fs.unlink(path.join(root, 'new.json'))
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    const check = async (name: string, title: string) => {
      await page.getByRole('button', { name }).click({ timeout: 3000 })
      await page.waitForFunction(expected => document.title === expected, title, { timeout: 3000 })
    }
    await page.goto(pathToFileURL(single).href)
    await check('单独', '模块入口')
    await page.goto(pathToFileURL(second).href)
    await check('改后', '经典入口')
    await check('模块', '模块入口')
    await check('新读', '新数据')
    await check('新写', '新数据已读')
  } finally { await browser.close() }
})

it('keeps an untitled draft unbound and embeds its held media without requiring a source directory', async () => {
  const draft = await host.internalAPI.create({ kind: 'text', source: '<img src="a.png"><p>未命名</p>',
    resources: { assets: { 'a.png': new Uint8Array([2]) }, components: {} } }, '未命名.htm')
  await exportHtmlDocument(parent, host, request(draft))
  expect(dialog.showSaveDialog).toHaveBeenCalledWith(parent, expect.objectContaining({ defaultPath: '未命名 - 离线.html' }))
  expect(await fs.readFile(destination, 'utf8')).toContain('data:image/png;base64,Ag==')
  expect((await host.internalAPI.read(draft.documentId)).binding).toEqual(draft.binding)
})

it('embeds a dynamic image directory from an untitled document and preserves it on first save', async () => {
  const source = '<div id="target"></div><script>const P="assets/";function show(file){target.innerHTML=`<img src="${P+file}">`;}show("a.png")</script>'
  const draft = await host.internalAPI.create({ kind: 'text', source, resources: { assets: {
    'assets/a.png': Uint8Array.of(1), 'assets/b.png': Uint8Array.of(2), 'assets/unrelated.js': Uint8Array.of(3),
  }, components: {} } }, '动态图片.html')
  const result = await exportHtmlDocument(parent, host, request(draft))
  expect(result?.path).toBe(destination)
  const { window } = new JSDOM(await fs.readFile(destination), { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('img')!.src).toBe('data:image/png;base64,AQ==')
    window.show('b.png')
    expect(window.document.querySelector('img')!.src).toBe('data:image/png;base64,Ag==')
  } finally { window.close() }
  const filename = path.join(root, 'source.html')
  await host.saveToPath(draft.documentId, filename)
  expect(await fs.readFile(filename, 'utf8')).toBe(source)
  expect((await fs.readdir(path.join(root, 'assets'))).sort()).toEqual(['a.png', 'b.png'])
  const empty = await host.internalAPI.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '缺图.html')
  await expect(exportHtmlDocument(parent, host, request(empty))).rejects.toThrow('assets')
})

it('warns when the script computes an image path that cannot be resolved statically', async () => {
  const draft = await host.internalAPI.create({ kind: 'text', source: '<script>function show(url){document.querySelector("img").src=url}</script>',
    resources: { assets: {}, components: {} } }, 'dynamic.html')
  expect(await exportHtmlDocument(parent, host, request(draft))).toMatchObject({ path: destination, warning: expect.stringContaining('动态') })
})

it('rejects missing files and remote dependencies before offering a destination', async () => {
  const draft = await host.internalAPI.create({ kind: 'text', source: '<img src="missing.png"><script src="https://example.org/app.js"></script>',
    resources: { assets: {}, components: {} } }, 'page.html')
  await expect(exportHtmlDocument(parent, host, request(draft))).rejects.toThrow(/missing\.png.*example\.org/)
  expect(dialog.showSaveDialog).not.toHaveBeenCalled()
})

it('honors native cancel and prevents exporting over the source or embedded HTML', async () => {
  const source = path.join(root, 'page.htm'), nested = path.join(root, 'child.html')
  await Promise.all([fs.writeFile(source, '<iframe src="child.html"></iframe>'), fs.writeFile(nested, '<p>原件</p>')])
  const input = request(await host.open(source))
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: destination })
  expect(await exportHtmlDocument(parent, host, input)).toBeNull()
  await expect(fs.stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  for (const filePath of [source, nested]) {
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath })
    await expect(exportHtmlDocument(parent, host, input)).rejects.toThrow('不能覆盖')
  }
  expect(await fs.readFile(source, 'utf8')).toContain('child.html')
  expect(await fs.readFile(nested, 'utf8')).toBe('<p>原件</p>')
})

it('protects local navigation in srcdoc without blocking new files or unrelated replacements', async () => {
  const source = path.join(root, 'page.html'), old = path.join(root, 'old.html')
  const fresh = path.join(root, 'future.html')
  await fs.writeFile(old, '<p>First edition</p>')
  await fs.writeFile(destination, '<p>Replace me</p>')
  await fs.writeFile(source, `<iframe srcdoc='<a href="old.html#first">Previous</a>'></iframe>
    <a href="future.html">Next</a><a href="https://example.org/copy.html">Web</a>
    <form action="future.html"><button type="button" formaction="copy.html">Demo</button><input formaction="copy.html"></form>
    <script>const example = '<a href="copy.html">Demo</a>'</script>`)
  const input = request(await host.open(source))
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: old })
  await expect(exportHtmlDocument(parent, host, input)).rejects.toThrow('不能覆盖')
  expect(await fs.readFile(old, 'utf8')).toContain('First edition')
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: fresh })
  expect(await exportHtmlDocument(parent, host, input)).toMatchObject({ path: fresh })
  expect(await exportHtmlDocument(parent, host, input)).toMatchObject({ path: destination })
  expect(await fs.readFile(destination, 'utf8')).toContain('Previous')
})

it.each(['units', 'lessons'])('protects a Vite child referenced through %s as well as the selected build', async folder => {
  const units = path.join(root, 'units')
  await fs.mkdir(units)
  if (folder !== 'units') await fs.symlink(units, path.join(root, folder), 'junction')
  const source = path.join(root, 'index.html'), chapter = path.join(units, 'chapter.html')
  const built = path.join(root, 'dist', 'index.html')
  await fs.mkdir(path.dirname(built))
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))
  await fs.writeFile(source, '<title>%MODE%</title><iframe src="' + folder + '/chapter.html"></iframe>')
  await fs.writeFile(chapter, '<p>可编辑的分章原稿</p>')
  await fs.writeFile(built, '<p>已有构建的整课</p>')
  const input = request(await host.open(source))
  dialog.showMessageBox.mockResolvedValue({ response: 0 })
  for (const filePath of [chapter, built]) {
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath })
    await expect(exportHtmlDocument(parent, host, input)).rejects.toThrow('不能覆盖')
  }
  expect(await fs.readFile(chapter, 'utf8')).toBe('<p>可编辑的分章原稿</p>')
  expect(await exportHtmlDocument(parent, host, input)).toMatchObject({ path: destination })
  expect(await fs.readFile(destination, 'utf8')).toContain('已有构建的整课')
})
