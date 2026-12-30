// @vitest-environment node
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { BrowserWindow, MessageBoxOptions } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import { runViteBuild, viteBuildCommand } from '../../src/main/workbench/htmlImport/localViteBuild'
import { pathToFileURL } from 'node:url'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { developmentResource } from '../../src/main/workbench/htmlPreview/developmentPreview'
import type { LocalDevelopment } from '../../src/main/workbench/htmlPreview/localDevelopment'
import { locateJsxText, type ViteJsxMaps } from '../../src/shared/html/modules/viteJsxText'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { injectEarlyPreviewAgent } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import type { HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'

const dialog = vi.hoisted(() => ({ showMessageBox: vi.fn(), showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))
vi.mock(import('../../src/main/workbench/htmlImport/localViteBuild'), async original => ({
  ...await original(), runViteBuild: vi.fn(),
}))
const build = vi.mocked(runViteBuild)
const source = '<!doctype html><main></main><script type="module" src="/src/main.ts"></script>'
const oldPage = '<h1>上周版本</h1>'

async function fixture(withDist = false, initial = source) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'vite 新建导出-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const entry = path.join(root, 'index.html'), dist = path.join(root, 'dist', 'index.html')
  const output = path.join(root, 'offline.html')
  const manifest = (script: string) => fs.writeFile(path.join(root, 'package.json'),
    JSON.stringify({ scripts: { dev: 'vite', build: script } }))
  await Promise.all([manifest('vite build'), fs.writeFile(entry, initial), fs.mkdir(path.join(root, 'src'))])
  await fs.writeFile(path.join(root, 'src/main.ts'), 'const current: string = "本周版本"')
  if (withDist) {
    await fs.mkdir(path.dirname(dist))
    await fs.writeFile(dist, oldPage)
  }
  const journal = await fs.mkdtemp(path.join(tmpdir(), 'vite-journal-'))
  onTestFinished(() => fs.rm(journal, { recursive: true, force: true, maxRetries: 3 }))
  const host = new DocumentHostService(journal)
  const { documentId, epoch, revision, binding } = await host.open(entry)
  const window = new EventEmitter() as BrowserWindow
  const publish = () => exportHtmlDocument(window, host, { type: 'html-document', documentId, epoch, revision,
    bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
  function choose(label: string, beforeReply?: () => Promise<unknown>) {
    dialog.showMessageBox.mockReset().mockImplementation(async (_window, options: MessageBoxOptions) => {
      const response = options.buttons!.indexOf(label)
      expect(response).toBeGreaterThanOrEqual(0)
      await beforeReply?.()
      return { response }
    })
  }
  choose('构建并导出')
  dialog.showSaveDialog.mockReset().mockResolvedValue({ canceled: false, filePath: output })
  build.mockReset().mockImplementation(async (_project, outDir) => {
    await fs.mkdir(path.join(outDir, 'assets'), { recursive: true })
    await Promise.all([
      fs.writeFile(path.join(outDir, 'index.html'), '<link rel="stylesheet" href="./assets/app.css"><h1>本周版本</h1>'),
      fs.writeFile(path.join(outDir, 'assets', 'app.css'), 'h1{color:teal}'),
    ])
  })
  return { root, dist, entry, output, host, documentId, epoch, revision, publish, manifest, choose }
}

it('builds only after confirming the exact command and exports its resources without creating a project dist', async () => {
  const { root, entry, output, publish } = await fixture()
  expect(await publish()).toMatchObject({ path: output, warning: expect.stringContaining('仅转译') })
  expect(build).toHaveBeenCalledOnce()
  const [project, outDir] = build.mock.calls[0]
  expect(project).not.toBe(root)
  await expect(fs.stat(project)).rejects.toMatchObject({ code: 'ENOENT' })
  const prompt = dialog.showMessageBox.mock.calls[0][1] as MessageBoxOptions
  expect(prompt.buttons).toEqual(['构建并导出', '取消'])
  expect(prompt.cancelId).toBe(1)
  expect(prompt.defaultId).toBe(prompt.cancelId)
  const details = [prompt.message, prompt.detail].join('\n')
  for (const value of [root, 'vite build', viteBuildCommand(outDir)]) expect(details).toContain(value)
  const [html, original] = await Promise.all([fs.readFile(output, 'utf8'), fs.readFile(entry, 'utf8')])
  expect(html).toContain('本周版本')
  expect(html).toContain('h1{color:teal}')
  expect(html).not.toContain('/src/main.ts')
  expect(original).toBe(source)
  await expect(fs.stat(outDir)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.stat(path.join(root, 'dist'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('distinguishes cancel from deliberately choosing the prior build, without executing scripts', async () => {
  const { publish, choose, output } = await fixture(true)
  choose('取消')
  expect(await publish()).toBeNull()
  expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  choose('使用已有构建')
  expect(await publish()).toMatchObject({ path: output, warning: expect.stringContaining('已有构建') })
  expect(await fs.readFile(output, 'utf8')).toContain(oldPage)
  expect(build).not.toHaveBeenCalled()
})

it('checks a project build only on request, reporting the chosen input and compiler location', async () => {
  const { root, publish, manifest, dist } = await fixture(true)
  const real = await vi.importActual<typeof import('../../src/main/workbench/htmlImport/localViteBuild')>(
    '../../src/main/workbench/htmlImport/localViteBuild')
  build.mockImplementation(real.runViteBuild)
  vi.stubEnv('PATH', [path.resolve('node_modules/.bin'), process.env.PATH].join(path.delimiter))
  onTestFinished(() => { vi.unstubAllEnvs() })
  await fs.mkdir(path.join(root, 'node_modules'))
  await fs.symlink(path.resolve('node_modules/vite'), path.join(root, 'node_modules/vite'), 'junction')
  await manifest('tsc -b && vite build')
  await fs.writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true, skipLibCheck: true } }))
  const file = path.join(root, 'src/main.ts')
  await fs.writeFile(file, '\nconst count: number = "3"; document.title = String(count)')
  expect(await publish()).toMatchObject({ warning: expect.stringContaining('仅转译') })
  expect(dialog.showMessageBox.mock.calls[0][1]).toMatchObject({ checkboxChecked: false, checkboxLabel: expect.stringContaining('tsc -b') })
  dialog.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: true })
  await expect(publish()).rejects.toThrow(/已存版.*TypeScript 检查失败.*main.ts\(2,7\).*TS2322/)
  expect(dialog.showSaveDialog).toHaveBeenCalledOnce()
  expect(await fs.readFile(dist, 'utf8')).toBe(oldPage)
  await fs.writeFile(file, 'const count: number = 3; document.title = String(count)')
  expect(await publish()).toMatchObject({ warning: expect.stringContaining('项目 tsc 命令通过（检查范围依项目配置）') })
  await manifest('vite build')
  await fs.writeFile(file, '\nconst x = ;')
  await expect(publish()).rejects.toThrow(/Vite 构建失败.*main.ts:2:11/)
}, 30_000)

it.each(['main.ts', 'main.tsx'])('exports a text edit from a live Vite %s offline, leaving the source and previous release unchanged', async name => {
  const jsx = name.endsWith('tsx')
  const html = source.replace('main.ts', name)
  const { host, choose, root, publish, dist, output, entry, documentId } = await fixture(true, html)
  const real = await vi.importActual<typeof import('../../src/main/workbench/htmlImport/localViteBuild')>(
    '../../src/main/workbench/htmlImport/localViteBuild')
  build.mockImplementation(real.runViteBuild)
  vi.stubEnv('PATH', [path.resolve('node_modules/.bin'), process.env.PATH].join(path.delimiter))
  onTestFinished(() => { vi.unstubAllEnvs() })
  const file = path.join(root, 'src', name)
  if (jsx) {
    await fs.mkdir(path.join(root, 'node_modules'))
    await Promise.all(['react', 'react-dom', 'scheduler'].map(pkg =>
      fs.symlink(path.resolve('node_modules', pkg), path.join(root, 'node_modules', pkg), 'junction')))
    vi.stubEnv('NODE_ENV', 'development')
  }
  const original = (jsx ? [
    "import React, { useState } from 'react'",
    "import { createRoot } from 'react-dom/client'",
    "function Note({children}) { return <h1>{children}</h1> }",
    "function View() { const [room, show] = useState('')",
    '  return <div><Note>本周活动</Note><Note>本周活动</Note>',
    '    <button onClick={() => show("三楼阅览室")}>查看地点</button><output>{room}</output></div> }',
    "createRoot(document.querySelector('main')!).render(<View/>)",
  ] : [
    "const meeting: { title: string, room: string } = { title: '本周活动', room: '三楼阅览室' }",
    "const heading = document.createElement('h1'), button = document.createElement('button'), answer = document.createElement('output')",
    "heading.id = 'heading'",
    "heading.textContent = meeting.title",
    "button.textContent = '查看地点'",
    "button.onclick = () => { answer.textContent = meeting.room }",
    "document.querySelector('main')!.replaceChildren(heading, button, answer)",
  ]).join('\n')
  await fs.writeFile(file, original)
  const { createServer } = await import('vite')
  const server = await createServer({ root, configFile: false, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    optimizeDeps: jsx ? { include: ['react', 'react-dom/client', 'react/jsx-dev-runtime'] } : { noDiscovery: true }, logLevel: 'error' })
  onTestFinished(() => server.close())
  await server.listen()
  const origin = server.resolvedUrls!.local[0]!, maps: ViteJsxMaps = new Map()
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const { build: bundle } = await import('esbuild')
  const [agent, editor] = await Promise.all(['src/shared/html/preview/htmlPreviewAgent.ts', 'tests/helpers/htmlShortcutBrowserHarness.tsx']
    .map(file => bundle({ entryPoints: [file], bundle: true, write: false, format: 'iife', platform: 'browser',
      globalName: 'HtmlFixture', target: 'es2022', outfile: 'harness.js', loader: { '.css': 'css' } })))
  const script = agent.outputFiles.find(file => file.path.endsWith('.js'))!.text.replace(/<\/script/gi, '<\\/script')
  const initial = await host.internalAPI.read(documentId)
  const lease = { loadId: 'load', leaseId: 'lease', documentId, epoch: initial.epoch, url: origin,
    bindingVersion: initial.binding.kind === 'file' ? initial.binding.bindingVersion : 0,
    revision: initial.revision, development: { running: true, origin } }
  const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id),
    execute: op => host.internalAPI.dispatch(op), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
  await page.exposeFunction('htmlShortcutCall', async (request: HtmlPreviewRequest) => {
    const context = { lease, tabId: 'shortcut-tab', snapshot: initial, bindingPath: entry, rootRealPath: root, entryRealPath: entry, jsxMaps: maps }
    const response = request.type === 'html-preview.resolve-target' ? await service.resolveTarget(request, context)
      : request.type === 'html-preview.jsx-text' ? await locateJsxText(root, maps, request) : undefined
    return { response, snapshot: initial }
  })
  await page.exposeFunction('readHtmlModule', (id: string) => host.internalAPI.read(id))
  await page.exposeFunction('editHtmlModule', host.internalAPI.dispatch)
  await page.exposeFunction('openHtmlModule', (name: string) => host.open(name))
  await page.route('http://localhost/author', route => route.fulfill({ contentType: 'text/html',
    body: '<style>html,body,#editor{margin:0;width:100%;height:100%}.html-preview-pane{height:100%}.html-preview-pane__body{height:550px}.html-preview-pane iframe{width:100%;height:100%}</style><div id="editor"></div>' }))
  await page.route(origin + '**', async route => {
    if (route.request().url() === origin) return route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: injectEarlyPreviewAgent(html, '<script>' + script + '</script>', false) })
    const url = new URL(route.request().url())
    const response = await developmentResource({ root, basePath: '/', status: { origin: new URL(origin).origin } } as LocalDevelopment,
      url.pathname + url.search, new Request(url), [], undefined, maps)
    await route.fulfill({ body: await response.text(), contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } })
  })
  await page.goto('http://localhost/author')
  for (const css of editor.outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: css.text })
  await page.addScriptTag({ content: editor.outputFiles.find(file => file.path.endsWith('.js'))!.text })
  await page.evaluate(({ initial, lease }) => {
    ;(window as any).HtmlFixture.mountHtmlShortcutHarness(document.getElementById('editor'), initial, lease)
  }, { initial, lease })
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await page.getByRole('button', { name: '完成编辑', exact: true }).waitFor()
  const heading = page.frameLocator('iframe[title="HTML 预览"]').locator('h1').last()
  await heading.dblclick({ position: { x: 20, y: 15 } })
  const input = page.getByRole('textbox', { name: '编辑此处文字' })
  await input.fill('周五读书会')
  await input.press('Escape')
  await expect.poll(() => heading.textContent()).toBe('周五读书会')
  const draft = jsx ? original.replace('</Note><Note>本周活动', '</Note><Note>周五读书会') : original.replace("'本周活动'", '"周五读书会"')
  expect(await host.open(file)).toMatchObject({ dirty: true, model: { source: draft } })
  choose('构建当前稿')
  expect(await publish()).toMatchObject({ path: output })
  const offline = await browser.newPage({ offline: true })
  await offline.goto(pathToFileURL(output).href)
  expect(await offline.locator('h1').last().textContent()).toBe('周五读书会')
  await offline.getByRole('button', { name: '查看地点' }).click()
  expect(await offline.locator('output').textContent()).toBe('三楼阅览室')
  if (jsx) {
    expect(await offline.locator('h1').allTextContents()).toEqual(['本周活动', '周五读书会'])
  }
  expect(await fs.readFile(file, 'utf8')).toBe(original)
  expect(await fs.readFile(dist, 'utf8')).toBe(oldPage)
  choose('使用已有构建')
  expect(await publish()).toMatchObject({ warning: expect.stringContaining('已有构建') })
  expect(await fs.readFile(output, 'utf8')).toContain(oldPage)
}, 45_000)

it('builds Vite-only JavaScript with the selected unsaved stylesheet and module, preserving both originals', async () => {
  const { root, host, choose, publish, output } = await fixture(false, source.replace('main.ts', 'main.js'))
  const original = {
    'main.js': 'import "./screen.css";document.querySelector("main").textContent="disk-message"+import.meta.env.MODE',
    'screen.css': 'main { color: #dabc39; }',
  }
  const drafts = new Map<string, string>()
  for (const [name, contents] of Object.entries(original)) {
    const file = path.join(root, 'src', name)
    await fs.writeFile(file, contents)
    const { documentId, epoch, revision } = await host.open(file)
    const text = contents.replace('disk-message', 'teacher-draft').replace('#dabc39', '#527bed')
    const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: name, actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: text } } })
    expect(result.status).toBe('applied')
    drafts.set(documentId, text)
  }
  choose('取消')
  expect(await publish()).toBeNull()
  expect(build).not.toHaveBeenCalled()
  expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  const real = await vi.importActual<typeof import('../../src/main/workbench/htmlImport/localViteBuild')>(
    '../../src/main/workbench/htmlImport/localViteBuild')
  build.mockImplementation(real.runViteBuild)
  vi.stubEnv('PATH', [path.resolve('node_modules/.bin'), process.env.PATH].join(path.delimiter))
  onTestFinished(() => { vi.unstubAllEnvs() })
  choose('构建当前稿')
  expect(await publish()).toMatchObject({ path: output, warning: expect.stringContaining('当前稿') })
  const html = await fs.readFile(output, 'utf8')
  expect(html).toContain('teacher-draft')
  expect(html).toContain('production')
  expect(html).toContain('527bed')
  expect(html).not.toContain('import.meta.env')
  for (const [name, contents] of Object.entries(original))
    expect(await fs.readFile(path.join(root, 'src', name), 'utf8')).toBe(contents)
  for (const [id, text] of drafts)
    expect(await host.internalAPI.read(id)).toMatchObject({ dirty: true, undoDepth: 1, model: { source: text } })
}, 30_000)

it('builds Vite HTML environment placeholders without a module only after confirmation', async () => {
  const { root, publish, choose, output } = await fixture(false,
    '<!doctype html><title>%VITE_TITLE%</title><main data-mode="%MODE%"></main>')
  await fs.writeFile(path.join(root, '.env.production'), 'VITE_TITLE=Lesson')
  choose('取消')
  expect(await publish()).toBeNull()
  expect(build).not.toHaveBeenCalled()
  const real = await vi.importActual<typeof import('../../src/main/workbench/htmlImport/localViteBuild')>(
    '../../src/main/workbench/htmlImport/localViteBuild')
  build.mockImplementation(real.runViteBuild)
  vi.stubEnv('PATH', [path.resolve('node_modules/.bin'), process.env.PATH].join(path.delimiter))
  onTestFinished(() => { vi.unstubAllEnvs() })
  choose('构建并导出')
  expect(await publish()).toMatchObject({ path: output })
  const html = await fs.readFile(output, 'utf8')
  expect(html).toContain('<title>Lesson</title>')
  expect(html).toMatch(/data-mode=["']?production/)
}, 30_000)

it('keeps ordinary HTML with percent placeholders portable without a Vite project', async () => {
  const { root, publish, output } = await fixture(false, '<!doctype html><main>%MODE%</main>')
  await fs.unlink(path.join(root, 'package.json'))
  expect(await publish()).toMatchObject({ path: output })
  expect(await fs.readFile(output, 'utf8')).toContain('%MODE%')
  expect(dialog.showMessageBox).not.toHaveBeenCalled()
  expect(build).not.toHaveBeenCalled()
})

it('does not request a Vite build for a literal example in a portable module', async () => {
  const { root, publish, output } = await fixture(false, source.replace('main.ts', 'main.js'))
  await fs.writeFile(path.join(root, 'src/main.js'), 'document.title = "import.meta.env.MODE"; // import.meta.glob("./*.js")')
  expect(await publish()).toMatchObject({ path: output })
  expect(dialog.showMessageBox).not.toHaveBeenCalled()
  expect(build).not.toHaveBeenCalled()
})

it('builds a chosen draft or disk version without saving modules or consuming later edits', async () => {
  const { host, choose, root, publish, output } = await fixture(true)
  const file = path.join(root, 'src/main.ts')
  const original = await fs.readFile(file, 'utf8')
  const { documentId, epoch } = await host.open(file)
  const change = async (value: string, baseRevision: number) => {
    const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision, actor: 'human', operationId: value,
      mutation: { type: 'command', command: { type: 'markdown.replace', source: value } } })
    expect(result.status).toBe('applied')
  }
  await change('当前稿', 0)
  const runs: string[] = []
  build.mockImplementation(async (input, outDir) => {
    runs.push(input)
    if (runs.length === 1) await change('更晚的修改', 1)
    const chosen = await fs.readFile(path.join(input, 'src/main.ts'), 'utf8')
    await fs.writeFile(path.join(outDir, 'index.html'), '<h1>' + chosen + '</h1>')
  })
  for (const [label, expected] of [['构建当前稿', '当前稿'], ['构建已存版', original]]) {
    choose(label)
    await publish()
    expect(await fs.readFile(output, 'utf8')).toContain('<h1>' + expected + '</h1>')
    expect(await fs.readFile(file, 'utf8')).toBe(original)
    expect(await host.internalAPI.read(documentId)).toMatchObject({ revision: 2, dirty: true, undoDepth: 2,
      model: { source: '更晚的修改' } })
    expect(runs.at(-1)).not.toBe(root)
    await expect(fs.stat(runs.at(-1)!)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it('does not run a different build script substituted while the prompt was open', async () => {
  const { publish, choose, manifest } = await fixture()
  choose('构建并导出', () => manifest('vite build --mode staging'))
  await expect(publish()).rejects.toThrow(/脚本|命令|确认/)
  expect(build).not.toHaveBeenCalled()
  expect(dialog.showSaveDialog).not.toHaveBeenCalled()
})

it('discards partial output on build failure without publishing a stale dist', async () => {
  const { publish, dist, output } = await fixture(true)
  build.mockImplementationOnce(async (_root, outDir) => {
    await fs.mkdir(outDir, { recursive: true })
    await fs.writeFile(path.join(outDir, 'index.html'), '未完成')
    throw new Error('构建失败，无法解析 main.ts')
  })
  await expect(publish()).rejects.toThrow(/构建失败|main\.ts/)
  expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  expect(await fs.readFile(dist, 'utf8')).toBe(oldPage)
  await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.stat(build.mock.calls[0][1])).rejects.toMatchObject({ code: 'ENOENT' })
})

it('never overwrites a page inside the existing dist when saving a new build', async () => {
  const { publish, dist } = await fixture(true)
  const other = path.join(path.dirname(dist), 'views', 'other.html')
  await fs.mkdir(path.dirname(other))
  await fs.writeFile(other, '原二级页面')
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: other })
  await expect(publish()).rejects.toThrow(/覆盖|构建目录/)
  const [index, detail] = await Promise.all([fs.readFile(dist, 'utf8'), fs.readFile(other, 'utf8')])
  expect(index).toBe(oldPage)
  expect(detail).toBe('原二级页面')
  await expect(fs.stat(build.mock.calls[0][1])).rejects.toMatchObject({ code: 'ENOENT' })
})

it('holds a clean project while a sibling is saved and the next entry draft is edited during compilation', async () => {
  const { host, documentId, epoch, revision, publish, entry, output, root, dist } = await fixture(true)
  const file = path.join(root, 'src/main.ts')
  const module = await host.open(file), original = await fs.readFile(file, 'utf8')
  const compile = build.getMockImplementation()!
  build.mockImplementationOnce(async (...args) => {
    const changed = await host.internalAPI.dispatch({ documentId: module.documentId, epoch: module.epoch, baseRevision: module.revision,
      actor: 'human', operationId: 'module-in-build', mutation: { type: 'command', command: { type: 'markdown.replace', source: '下一次投票' } } })
    expect(changed.status).toBe('applied')
    await host.internalAPI.save(module.documentId, file)
    expect(await fs.readFile(path.join(args[0], 'src/main.ts'), 'utf8')).toBe(original)
    await compile(...args)
    const edit = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
      operationId: 'edit-in-build', mutation: { type: 'command', command: { type: 'markdown.replace', source: '<main>新稿</main>' } } })
    expect(edit.status).toBe('applied')
  })
  expect((await publish())?.path).toBe(output)
  expect(await fs.readFile(output, 'utf8')).toContain('本周版本')
  expect(await fs.readFile(file, 'utf8')).toBe('下一次投票')
  expect(await fs.readFile(dist, 'utf8')).toBe(oldPage)
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: '<main>新稿</main>' } })
  expect(await fs.readFile(entry, 'utf8')).toBe(source)
  await expect(fs.stat(build.mock.calls[0][1])).rejects.toMatchObject({ code: 'ENOENT' })
})
