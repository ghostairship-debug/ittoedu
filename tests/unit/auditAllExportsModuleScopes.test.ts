// @vitest-environment node
import { expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { webModuleCompilationInput, projectWebModuleGraph, webModuleGraphForDocument, type WebRuntimeData } from '../../src/shared/html/modules/moduleGraph'
import { portablePrograms } from '../../src/shared/html/modules/portablePrograms'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'

it('CA037/216: the same authored module resolves each parser document import map independently through the real compiler and native ESM', async () => {
  const doc = (target: string) => `<script type="importmap">{"imports":{"lib":"./${target}.js"}}</script><script type="module" src="./shared.js"></script>`
  const child = doc('b'), data = { html: `<!doctype html><html><head>${doc('a')}</head><body><iframe sandbox="allow-scripts" srcdoc="${child.replaceAll('"', '&quot;')}"></iframe></body></html>`,
    modules: { 'shared.js': 'const workerUrl = new URL("./worker.js", import.meta.url); import { v } from "lib"; document.body.dataset.ownerValue = v;',
      'a.js': 'export const v="ROOT";', 'b.js': 'export const v="CHILD";', 'worker.js': 'postMessage(42);' } }
  data.modules['shared.js'] += 'document.body.dataset.workerUrl = workerUrl.href;'
  const prepared = webModuleCompilationInput(data)!
  expect(prepared.input.htmlModuleBindings).toBeUndefined()
  expect(prepared.input.htmlModuleDocuments!.map(doc => doc.bindings)).toEqual([{ lib: 'a.js' }, { lib: 'b.js' }])
  const projected = await projectWebModuleGraph({ data }, compileHtmlModules)
  const graph = (projected.data as WebRuntimeData).moduleGraph!
  expect(graph.modules['__guoling_parser_doc_0/shared.js']!.code).toContain('guoling-module-url:__guoling_parser_doc_0/worker.js')
  const root = webModuleGraphForDocument(graph)!, nested = webModuleGraphForDocument(graph, '0')!
  const rootEntry = root.modules[root.entries['1']!]!, childEntry = nested.modules[nested.entries['0:1']!]!
  expect(rootEntry.imports.map(imported => imported.path)).toEqual(['a.js'])
  expect(childEntry.imports.map(imported => imported.path)).toEqual(['__guoling_parser_doc_0/b.js'])
  expect(rootEntry.moduleUrls).toEqual(['worker.js'])
  expect(childEntry.moduleUrls).toEqual(['__guoling_parser_doc_0/worker.js'])
  expect(root.modules['worker.js']).toBeDefined()
  expect(nested.modules['__guoling_parser_doc_0/worker.js']).toBeDefined()
  expect(childEntry.code.slice(childEntry.imports[0]!.start, childEntry.imports[0]!.end)).toBe('"lib"')
  expect(Object.keys(root.modules)).not.toContain('b.js')
  expect(Object.keys(nested.modules)).not.toContain('a.js')
  const browser = await launchTestChromium()
  const directory = await mkdtemp(path.join(tmpdir(), 'offline-importmaps-'))
  try {
    const page = await browser.newPage()
    await page.context().setOffline(true)
    const output = await portablePrograms(data.html, data.modules, compileHtmlModules)
    expect(output).not.toContain('guoling-module-url:')
    const filename = path.join(directory, 'index.html')
    await writeFile(filename, output)
    await page.goto(pathToFileURL(filename).href)
    await page.waitForFunction(() => document.body.dataset.ownerValue === 'ROOT')
    const child = page.frames().find(frame => frame !== page.mainFrame())!
    await child.waitForFunction(() => document.body.dataset.ownerValue === 'CHILD')
    expect(await page.evaluate(() => document.body.dataset.ownerValue)).toBe('ROOT')
    expect(await child.evaluate(() => document.body.dataset.ownerValue)).toBe('CHILD')
    for (const frame of [page.mainFrame(), child]) {
      const workerUrl = await frame.evaluate(() => document.body.dataset.workerUrl!)
      expect(workerUrl).toMatch(/^data:text\/javascript/)
      expect(await (await fetch(workerUrl)).text()).toContain('postMessage(42)')
      const message = await frame.evaluate(url => new Promise(resolve => {
        const worker = new Worker(url)
        worker.onmessage = event => { worker.terminate(); resolve(event.data) }
      }), workerUrl)
      expect(message).toBe(42)
    }
  } finally {
    await browser.close()
    await rm(directory, { recursive: true, force: true })
  }
  expect(data.modules['shared.js']).toContain('from "lib"')
}, 20_000)
