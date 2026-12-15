// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { htmlDocumentExportSchema } from '../../src/shared/workbench/htmlDocumentExport'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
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
    expect(window.document.querySelector('style')!.textContent).toContain('blue')
    expect(window.document.querySelector('[src="run.js"],link[rel=stylesheet]')).toBeNull()
  } finally { window.close() }
  expect(await fs.readFile(filename, 'utf8')).toBe(original)
  expect(await fs.readFile(stylesheet, 'utf8')).toContain('red')
  expect(await host.internalAPI.read(current.documentId)).toMatchObject({ binding: current.binding, dirty: true, revision: current.revision })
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
