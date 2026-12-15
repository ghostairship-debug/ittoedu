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
  const host = new DocumentHostService(path.join(root, 'journal'))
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
  expect((await publish())?.path).toBe(output)
  expect(build).toHaveBeenCalledOnce()
  const [project, outDir] = build.mock.calls[0]
  expect(project).toBe(root)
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
  expect((await publish())?.path).toBe(output)
  expect(await fs.readFile(output, 'utf8')).toContain(oldPage)
  expect(build).not.toHaveBeenCalled()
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

it('keeps a newer human draft when the entry changes during compilation', async () => {
  const { host, documentId, epoch, revision, publish, entry } = await fixture()
  const compile = build.getMockImplementation()!
  build.mockImplementationOnce(async (...args) => {
    await compile(...args)
    const edit = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
      operationId: 'edit-in-build', mutation: { type: 'command', command: { type: 'markdown.replace', source: '<main>新稿</main>' } } })
    expect(edit.status).toBe('applied')
  })
  await expect(publish()).rejects.toThrow(/变化|重新导出/)
  expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: '<main>新稿</main>' } })
  expect(await fs.readFile(entry, 'utf8')).toBe(source)
  await expect(fs.stat(build.mock.calls[0][1])).rejects.toMatchObject({ code: 'ENOENT' })
})
