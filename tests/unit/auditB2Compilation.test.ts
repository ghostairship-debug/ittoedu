// @vitest-environment node
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { compileDelivery } from '../../src/core/delivery'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { webModuleCompilationInput } from '../../src/shared/html/modules/moduleGraph'
import { launchTestChromium } from '../helpers/launchTestChromium'

const script = '<script type="module" src="main.js"></script>'

async function deliver(files: Record<string, string | Uint8Array>) {
  const project = modelToProjectData(createGlxModel({ title: '网页', entry: 'index.html',
    files: Object.fromEntries(Object.entries(files).map(([name, source]) =>
      [name, typeof source === 'string' ? Buffer.from(source) : source])),
  }))
  return (await compileDelivery(project)).html
}

it('CA-006 delivers the root PNG and an imported font from the GLX files through real module CSS imports', async () => {
  const html = await deliver({
    'index.html': '<script type="importmap">{"imports":{"helper":"./dep/helper.js"}}</script>' + script,
    'main.js': 'import "./theme.css"; import { answer } from "helper"; document.body.textContent = answer;',
    'theme.css': '.root{background:url(./photo.png)}',
    'photo.png': Uint8Array.of(137, 80, 78, 71, 255),
    'dep/helper.js': 'import "./font.css"; export const answer = 42;',
    'dep/font.css': '@font-face{font-family:lesson;src:url(./lesson.woff2)}',
    'dep/lesson.woff2': Uint8Array.of(0, 255, 128, 1),
  })
  const code = decodeURIComponent(html)
  expect(code).toContain('data:image/png;base64,iVBOR/8=')
  expect(code).toContain('data:font/woff2;base64,AP+AAQ==')
})

it('CA-039 selects uppercase JavaScript, TypeScript, JSON and CSS loaders and runs their combined result offline', async () => {
  const html = await deliver({
    'index.html': script,
    'main.js': 'import { answer } from "./helper.JS"; import { count } from "./value.TS"; import data from "./data.JSON"; import "./theme.CSS"; document.body.textContent = answer + count + data.amount;',
    'helper.JS': 'export const answer = 40;', 'value.TS': 'export const count: number = 1;',
    'data.JSON': '{"amount":1}', 'theme.CSS': 'body{color:green}',
  })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.context().setOffline(true)
    await page.setContent(html)
    expect(await page.evaluate(() => [document.body.textContent, getComputedStyle(document.body).color])).toEqual(['42', 'rgb(0, 128, 0)'])
  } finally { await browser.close() }
})

it('CA-380 resolves an exact loader spelling using its HTML import map and diagnoses a missing binding', async () => {
  const files = { 'main.js': 'import { answer } from "lesson?raw"; export { answer };',
    'helper.js': 'export const answer = "already supplied implementation";' }
  const html = '<script type="importmap">{"imports":{"lesson?raw":"./helper.js"}}</script>' + script
  const { input } = webModuleCompilationInput({ html, modules: files })!
  const compiled = await compileHtmlModules(input)
  if (compiled.status !== 'ready') throw new Error('Expected local import')
  expect(compiled.artifact.modules!['main.js'].imports[0].path).toBe('helper.js')
  expect(compiled.artifact.diagnostics).toEqual([])
  const absent = await compileHtmlModules({ ...input, files: { 'main.js': files['main.js'] } })
  expect(absent).toMatchObject({ artifact: { diagnostics: [expect.objectContaining({ file: 'helper.js', severity: 'error' })] } })
  const unbound = await compileHtmlModules({ ...input, htmlModuleBindings: undefined })
  expect(unbound).toMatchObject({ artifact: { diagnostics: [expect.objectContaining({
    message: expect.stringContaining('lesson?raw'), severity: 'error',
  })] } })
})

it('shares one live module across external, repeated, inline and dynamic imports in the same saved GLX page', async () => {
  const f = await htmlGlxFixture('<button>0</button><script type="module" src="./start.js"></script>'
    + '<script type="module" src="./start.js"></script>'
    + '<script type="module">import {state} from "./shared.js";'
    + 'document.querySelector("button").onclick = async event => {const ref=await import("./shared.js");'
    + 'event.target.textContent = ref.state===state ? String(state.value) : "not shared"}</script>')
  await fs.writeFile(f.file('shared.js'), 'window.runs=(window.runs||0)+1;export const state={value:1}')
  await fs.writeFile(f.file('start.js'), 'import {state} from "./shared.js";import "./style.css";state.value++')
  await fs.writeFile(f.file('style.css'), 'button{color:rgb(6,7,8)}')
  const project = await f.reopen((await f.workflow({ from: 'entry.html' })).documentId)
  const page = await f.offline(project)
  const button = page.locator('button')
  await button.click()
  await expect.poll(() => button.innerText()).toBe('2')
  expect(await page.evaluate(() => Reflect.get(window, 'runs'))).toBe(1)
  expect(await button.evaluate(node => getComputedStyle(node).color)).toBe('rgb(6, 7, 8)')
})
