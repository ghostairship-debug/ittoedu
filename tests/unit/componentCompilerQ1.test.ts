// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { webModuleCompilationInput } from '../../src/shared/html/modules/moduleGraph'

async function graph(html: string, files: Record<string, string>) {
  const prepared = webModuleCompilationInput({ html, modules: files })
  if (!prepared) throw new Error('Expected a document with module entries')
  const result = await compileHtmlModules(prepared.input)
  if (result.status !== 'ready' || !result.artifact.modules) throw new Error('No modules returned')
  return { entries: prepared.entries, modules: result.artifact.modules, issues: result.artifact.diagnostics }
}

it('only compiles reachable HTML modules while keeping unfinished author files out of the reader', async () => {
  const html = '<script type="module" src="./main.js"></script>'
  const files = {
    'main.js': 'import { value } from "./shared.js"; document.title = String(value + 1);',
    'shared.js': 'export const value = 41;',
    'unused.js': 'import "./missing.js";',
    'draft.js': 'export const value = (',
  }
  const before = { ...files }
  const { modules, issues } = await graph(html, files)
  expect(Object.keys(modules).sort()).toEqual(['main.js', 'shared.js'])
  expect(issues).toEqual([])
  const project = modelToProjectData(createGlxModel({ title: 'Reachable modules', files: {
    'index.html': Buffer.from(html), ...Object.fromEntries(Object.entries(files).map(([path, source]) => [path, Buffer.from(source)])),
  } }))
  const reader = await compileDelivery(project)
  expect(reader.diagnostics).toEqual([])
  expect(reader.html).not.toMatch(/missing\.js|draft\.js/)
  expect(project.files).toMatchObject(before)
  expect(files).toEqual(before)
})

it('reports a missing import on the affected entry and retains a healthy sibling and both sources', async () => {
  const html = '<script type="module" src="./main.js"></script><script type="module" src="./healthy.js"></script>'
  const files = { 'main.js': 'import "./missing.js";', 'healthy.js': 'export const value = 42;' }
  const before = { ...files }
  const { issues, modules } = await graph(html, files)
  expect(issues).toEqual([expect.objectContaining({ severity: 'error', file: 'missing.js' })])
  expect(modules['healthy.js'].code).toContain('42')
  expect(files).toEqual(before)
  const closure = extractHtmlResources({ html, siblingFiles: new Map(Object.entries(files).map(([key, value]) => [key, Buffer.from(value)])) })
  await expect(preparePortableHtml({ filename: 'index.html', text: html, closure })).rejects.toThrow(/missing\.js/)
})

it('never starts stored drafts without an executable module entry', () => {
  const html = '<h1>Static content</h1><script type="application/json">{"src":"unused.js"}</script>'
  expect(webModuleCompilationInput({ html, modules: { 'unused.js': 'import "./missing.js";' } })).toBeUndefined()
})

it('prepares recursive srcdoc entries with their actual local base and CSS module resources', async () => {
  const encode = (value: string) => new TextEncoder().encode(value)
  const closure = extractHtmlResources({
    html: '<!doctype html><html><body><iframe src="child/page.html"></iframe><iframe srcdoc="&lt;base href=&quot;child/assets/&quot;&gt;&lt;script type=&quot;module&quot; src=&quot;main.js&quot;&gt;&lt;/script&gt;"></iframe></body></html>',
    siblingFiles: new Map([
      ['child/page.html', encode('<!doctype html><html><head><base href="assets/"></head><body><iframe srcdoc="&lt;script type=&quot;module&quot; src=&quot;main.js&quot;&gt;&lt;/script&gt;"></iframe><button id="count">0</button><script type="module" src="main.js"></script></body></html>')],
      ['child/assets/main.js', encode('import "./theme.css";document.querySelector("#count")?.addEventListener("click",()=>document.querySelector("#count").textContent="1")')],
      ['child/assets/theme.css', encode('@import "./nested.css";button{background:url(./pixel.png)}')],
      ['child/assets/nested.css', encode('button{color:green}')],
      ['child/assets/pixel.png', await readFile('tests/fixtures/g20M17/local-media.png')],
    ]),
  })
  expect(closure.diagnostics.filter(item => item.code === 'missing-relative-resource')).toEqual([])
  expect(closure.resources).toHaveLength(1)
  const compiled = await graph(closure.html, closure.modules!)
  expect(compiled.issues).toEqual([])
  expect(compiled.entries).toEqual({ '0:0': 'child/assets/main.js', '0/0:0': 'child/assets/main.js', '1:0': 'child/assets/main.js' })
  expect(compiled.modules['child/assets/main.js'].imports[0].path).toBe('child/assets/theme.css')
  expect(compiled.modules['child/assets/theme.css'].code).toContain('cw-resource:')
  expect(compiled.modules['child/assets/theme.css'].code).toContain('green')
})
