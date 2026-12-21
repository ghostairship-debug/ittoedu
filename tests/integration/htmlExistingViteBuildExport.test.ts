// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import { legacyHtml } from '../helpers/legacyHtml'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

const dialog = vi.hoisted(() => ({ showMessageBox: vi.fn(), showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))
const window = {} as BrowserWindow
const source = '<!doctype html><html><head></head><body><main id="app"></main><script type="module" src="/src/main.tsx"></script></body></html>'
const built = '<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head>'
  + '<body><main id="app"></main><script src="/assets/app.js"></script></body></html>'

function input({ documentId, epoch, revision, binding }: DocumentSnapshot) {
  return { type: 'html-document' as const, documentId, epoch, revision, bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null }
}

async function fixture(initial = source) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'vite-existing-build-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  const host = new DocumentHostService(path.join(root, 'journal'))
  const entry = path.join(root, 'index.html'), dist = path.join(root, 'dist', 'index.html'), output = path.join(root, 'offline.html')
  dialog.showMessageBox.mockReset().mockResolvedValue({ response: 0 })
  dialog.showSaveDialog.mockReset().mockResolvedValue({ canceled: false, filePath: output })
  await Promise.all([
    fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } })),
    fs.writeFile(entry, initial), fs.mkdir(path.join(root, 'dist', 'assets'), { recursive: true }),
  ])
  const opened = await host.open(entry)
  const publish = (snapshot = opened) => exportHtmlDocument(window, host, input(snapshot))
  return { root, entry, dist, output, host, opened, publish }
}

it('asks before using dist and carries only current authoring records into the offline copy', async () => {
  const heading = '<h1 id="title">原稿</h1>'
  const initial = source.replace('<main id="app"></main>', '<main id="app">' + heading + '</main>')
  const { root, entry, dist, output, host, opened, publish } = await fixture(initial)
  const outputPage = built.replace('<main id="app"></main>', '<main id="app">' + heading + '</main>')
  await Promise.all([fs.writeFile(dist, outputPage),
    fs.writeFile(path.join(root, 'dist/assets/app.css'), 'main{color:blue}'),
    fs.writeFile(path.join(root, 'dist/assets/app.js'), 'document.getElementById("app").onclick=()=>{document.title="ok"}'),
  ])
  const edited = legacyHtml(initial.replace('<main', '<p>源码独有改动</p><main'), {
    title: { kind: 'text', binding: { kind: 'dom', path: [
      { tag: 'body', index: 1 }, { tag: 'main', index: 0, attributes: { id: 'app' } }, { tag: 'h1', index: 0, attributes: { id: 'title' } },
    ], textIndex: 0, baseline: '原稿' }, overrides: { text: '教师修订', style: { color: 'teal' } } },
  })
  const { documentId, epoch, revision } = opened
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: 'edit',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: edited } } })
  const current = await host.internalAPI.read(documentId)
  const result = await publish(current)
  expect(result?.path).toBe(output)
  expect(result).not.toMatchObject({ warning: expect.stringContaining('无法定位') })
  expect(dialog.showMessageBox).toHaveBeenCalledWith(window, expect.objectContaining({
    message: expect.stringContaining('dist/index.html'), detail: expect.stringContaining(dist), defaultId: 1, cancelId: 1,
  }))
  const html = await fs.readFile(output, 'utf8')
  expect(html).not.toMatch(/src\/main\.tsx|源码独有改动/)
  expect(html).not.toContain('cw-html-authoring-consumer')
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true })
  try {
    expect(dom.window.getComputedStyle(dom.window.document.querySelector('main')!).color).toBe('rgb(0, 0, 255)')
    const title = dom.window.document.querySelector('h1')!
    expect(title.textContent).toBe('教师修订')
    expect(title.style.color).toBe('teal')
    title.click()
    expect(dom.window.document.title).toBe('ok')
    expect(html).not.toContain('cw-html-authoring-')
  } finally { dom.window.close() }
  expect(await fs.readFile(entry, 'utf8')).toBe(initial)
  expect(await fs.readFile(dist, 'utf8')).toBe(outputPage)
  expect((await host.internalAPI.read(documentId)).dirty).toBe(true)
})

it('rebinds a banner moved after the build by its unique id and flags an absent target without moving a lookalike', async () => {
  const banner = '<h1 id="banner">活动</h1>'
  const initial = source.replace('<main', banner + '<main')
  const { dist, output, host, opened, publish } = await fixture(initial)
  const build = '<!doctype html><html><head></head><body>' + banner + '<main id="app"></main></body></html>'
  await fs.writeFile(dist, build)
  const edited = legacyHtml(initial.replace('id="banner"', 'id="banner" data-cw-author-key="move"'), {
    move: { kind: 'text', binding: { kind: 'dom', path: [
      { tag: 'body', index: 1 }, { tag: 'h1', index: 0, attributes: { 'data-cw-author-key': 'move' } },
    ], textIndex: 0, baseline: '活动' }, overrides: { geometry: { translateX: 42, translateY: 8 } } },
  })
  const { documentId, epoch, revision } = opened
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: 'drag',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: edited } } })
  const current = await host.internalAPI.read(documentId)
  const positions = async () => {
    const dom = new JSDOM(await fs.readFile(output, 'utf8'), { runScripts: 'dangerously', pretendToBeVisual: true })
    try { return Array.from(dom.window.document.querySelectorAll('h1'), node => node.style.translate) }
    finally { dom.window.close() }
  }
  expect(await publish(current)).toMatchObject({ path: output, warning: expect.stringContaining('已有构建') })
  expect(await positions()).toEqual([expect.stringMatching(/42px.*8px/)])
  expect(await fs.readFile(dist, 'utf8')).toBe(build)
  await fs.writeFile(dist, build.replace(banner, '<h1>活动</h1><h1>活动</h1>'))
  const previous = await fs.readFile(output, 'utf8')
  await expect(publish(current)).rejects.toThrow(/无法安全转接|核对源码/)
  expect(await fs.readFile(output, 'utf8')).toBe(previous)
  expect(await fs.readFile(dist, 'utf8')).toBe(build.replace(banner, '<h1>活动</h1><h1>活动</h1>'))
})

it('cancels before reading the build and never delivers a missing or unbuilt entry as an offline page', async () => {
  const { dist, host, publish } = await fixture()
  await expect(publish()).rejects.toThrow(/dist[\\/]index\.html/)
  expect(dialog.showMessageBox).not.toHaveBeenCalled()
  await fs.writeFile(dist, source)
  const capture = vi.spyOn(host, 'captureHtmlExport')
  dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
  expect(await publish()).toBeNull()
  expect(capture.mock.calls.map(([, build]) => build)).toEqual([undefined])
  await expect(publish()).rejects.toThrow('/src/main.tsx')
  expect(dialog.showSaveDialog).not.toHaveBeenCalled()
})

it('protects source and built files and keeps direct dist exports on the ordinary path', async () => {
  const { root, entry, dist, output, host, publish } = await fixture()
  const child = path.join(root, 'dist/part.html')
  await Promise.all([fs.writeFile(dist, '<iframe src="part.html"></iframe>'), fs.writeFile(child, '<p>构建页</p>')])
  for (const filePath of [entry, dist, child]) {
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath })
    await expect(publish()).rejects.toThrow('不能覆盖')
  }
  dialog.showMessageBox.mockClear()
  expect((await publish(await host.open(dist)))?.path).toBe(output)
  expect(dialog.showMessageBox).not.toHaveBeenCalled()
})

it('exports an ordinary page beside a Vite manifest even without a build', async () => {
  const { root, output, publish } = await fixture('<h1>普通网页</h1><script src="./assets/main.js"></script>')
  await fs.mkdir(path.join(root, 'assets'))
  await fs.writeFile(path.join(root, 'assets/main.js'), 'document.title = "普通脚本"')
  expect((await publish())?.path).toBe(output)
  expect(await fs.readFile(output, 'utf8')).toMatch(/普通网页.*普通脚本/)
  expect(dialog.showMessageBox).not.toHaveBeenCalled()
})
