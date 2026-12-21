// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const transforms = vi.hoisted(() => [] as Array<{ file?: string; minify?: boolean }>)
vi.mock('../../src/core/delivery/esbuildRuntime', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/core/delivery/esbuildRuntime')>()
  return { ...actual, loadRuntimeEsbuild: async () => {
    const native = await actual.loadRuntimeEsbuild()
    return { ...native, transform: (...args: Parameters<typeof native.transform>) => {
      transforms.push({ file: args[1]?.sourcefile, minify: args[1]?.minify })
      return native.transform(...args)
    } }
  } }
})

it('compiles each live module once per export and shares its native identity across script tags, including after current edits', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-web-modules-'))
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  const browser = await launchTestChromium()
  try {
    const file = (name: string) => path.join(directory, name)
    await Promise.all([
      fs.writeFile(file('index.html'), '<button>0</button><script type="module" src="./a.js"></script><script type="module" src="./b.js"></script>'),
      fs.writeFile(file('a.js'), 'import { state } from "./shared.js"; state.value += 1;'),
      fs.writeFile(file('b.js'), 'import { state } from "./shared.js"; const b=document.querySelector("button"); b.onclick=()=>b.textContent=String(state.value);'),
      fs.writeFile(file('shared.js'), 'export const state = { value: 1 };'),
    ])
    const { documentId, epoch, revision, binding } = await host.open(file('index.html'))
    if (binding.kind !== 'file') throw new Error('Expected open HTML')
    const page = await browser.newPage()
    await page.context().setOffline(true)
    const exportPage = async (readerProfile: 'safe' | 'uncompressed', value: string) => {
      const captured = await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision, bindingVersion: binding.bindingVersion })
      transforms.length = 0
      const bytes = await preparePortableHtml(captured, [], { readerProfile })
      const scripts = transforms.filter(item => item.file)
      expect(scripts.map(item => item.file).sort()).toEqual(['a.js', 'b.js', 'shared.js'])
      expect(scripts.every(item => item.minify === (readerProfile === 'safe'))).toBe(true)
      const artifact = file(readerProfile + '.html')
      await fs.writeFile(artifact, bytes)
      await page.goto(pathToFileURL(artifact).href)
      const button = page.getByRole('button')
      await button.click()
      expect(await button.textContent()).toBe(value)
    }
    await exportPage('uncompressed', '2')
    const shared = await host.open(file('shared.js'))
    expect(await host.internalAPI.dispatch({ documentId: shared.documentId, epoch: shared.epoch, actor: 'human',
      operationId: 'edit-module', baseRevision: shared.revision, mutation: { type: 'command',
        command: { type: 'markdown.replace', source: 'export const state = { value: 41 };' } } })).toMatchObject({ status: 'applied' })
    await exportPage('safe', '42')
    expect(await fs.readFile(file('shared.js'), 'utf8')).toContain('value: 1')
  } finally {
    await browser.close()
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true })
  }
})

it('keeps source-specific syntax diagnostics and healthy sibling entries in native TSX/JSX graphs', async () => {
  const files = {
    'invalid.js': 'export const =;',
    'view.tsx': 'const n: number = 42; export const view = <button>{n}</button>',
    'header.jsx': 'export const title = <h1>内容</h1>',
    'unused.js': 'export const =;',
  }
  const result = await compileHtmlModules({ entry: 'invalid.js', moduleEntries: ['invalid.js', 'view.tsx', 'header.jsx'], files })
  if (result.status !== 'ready') throw new Error('Valid sibling entries were lost')
  expect(result.artifact.diagnostics).toEqual([expect.objectContaining({ file: 'invalid.js', severity: 'error' })])
  expect(result.artifact.modules!['view.tsx'].code).toContain('createElement("button"')
  expect(result.artifact.modules!['header.jsx'].code).toContain('createElement("h1"')
  expect(result.artifact.modules!['unused.js']).toBeUndefined()
})
