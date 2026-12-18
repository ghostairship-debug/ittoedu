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

const dialog = vi.hoisted(() => ({ showMessageBox: vi.fn(), showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))
vi.mock(import('../../src/main/workbench/htmlImport/localViteBuild'), async original => ({
  ...await original(), runViteBuild: vi.fn(),
}))
const build = vi.mocked(runViteBuild)
const source = '<!doctype html><main></main><script type="module" src="/src/main.ts"></script>'
const oldPage = '<h1>上周版本</h1>'

async function fixture(withDist = false) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'vite 新建导出-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const entry = path.join(root, 'index.html'), dist = path.join(root, 'dist', 'index.html')
  const output = path.join(root, 'offline.html')
  const manifest = (script: string) => fs.writeFile(path.join(root, 'package.json'),
    JSON.stringify({ scripts: { dev: 'vite', build: script } }))
  await Promise.all([manifest('vite build'), fs.writeFile(entry, source), fs.mkdir(path.join(root, 'src'))])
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
