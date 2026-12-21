// @vitest-environment node
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { createGlxModel, createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { readHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { launchTestChromium } from '../helpers/launchTestChromium'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

it('retains recursive editable HTML modules through archive, same-writer edits and runtime publication', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'html-local-modules-')); roots.push(root)
  const files = {
    'lesson.html': '<!doctype html><html class="dark" dir="rtl"><body data-body-clicks="0"><script type="module" src="./scripts/first.js"></script><script type="module" src="./scripts/second.js"></script></body></html>',
    'scripts/first.js': 'import {count} from "./shared/state.js";import "./cycle/a.js";window.first=count;import {increment} from "./shared/state.js";increment();',
    'scripts/second.js': 'import {count} from "./shared/state.js";window.second=count;document.body.addEventListener("click",async()=>{document.body.dataset.bodyClicks=(await import("./lazy.js")).loaded});',
    'scripts/shared/state.js': 'export let count = 0;export function increment(){count+=1;}',
    'scripts/cycle/a.js': 'import {b} from "./b.js";export function a(){return b;}',
    'scripts/cycle/b.js': 'import {a} from "./a.js";export function b(){return a;}',
    'scripts/lazy.js': 'export const loaded="lazy";',
  }
  for (const [name, content] of Object.entries(files)) {
    const filename = path.join(root, name)
    await mkdir(path.dirname(filename), { recursive: true }); await writeFile(filename, content)
  }
  const closure = await readHtmlClosure({ htmlPath: path.join(root, 'lesson.html') })
  expect(closure.diagnostics.filter(item => item.code === 'missing-relative-resource' || item.level === 'error')).toEqual([])
  expect(closure.html).toContain('src="./scripts/first.js"')
  expect(closure.html).toContain('class="dark"')
  expect(closure.html).toContain('dir="rtl"')
  expect(closure.html).toContain('data-body-clicks="0"')
  expect(closure.modules).toHaveProperty(['scripts/shared/state.js'])
  expect(closure.modules).toHaveProperty(['scripts/cycle/b.js'])
  expect(closure.modules).toHaveProperty(['scripts/lazy.js'])
  const modules = Object.fromEntries(Object.entries(closure.modules!).map(([name, source]) => [name, Buffer.from(source)]))
  const model = createGlxModel({ title: '本地模块', entry: 'lesson.html', files: { 'lesson.html': Buffer.from(closure.html), ...modules } })
  const reopened = await readGlxModel(await createGlxBytes(model))
  const session = new ProjectEditSession(modelToProjectData(reopened))
  const input = { source: 'project', path: 'scripts/shared/state.js', oldText: 'let count = 0', newText: 'let count = 10' }
  expect(await executeGlxSourceTool(session, { name: 'file.patch', input })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(session.undoDepth).toBe(1)
  const updated = projectDataToGlxModel(session.snapshot(), reopened)
  const cold = modelToProjectData(await readGlxModel(await createGlxBytes(updated)))
  expect(cold.files['lesson.html']).toBe(closure.html)
  expect(cold.files['scripts/shared/state.js']).toContain('let count = 10')
  const siblingFiles = new Map(Object.keys(modules).map(name => [name, Buffer.from(cold.files[name]!)]))
  const revised = extractHtmlResources({ html: closure.html, siblingFiles, portableData: true })
  const output = await preparePortableHtml({ filename: 'lesson.html', text: closure.html, closure: revised }, [],
    { readerProfile: 'uncompressed' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.setContent(new TextDecoder().decode(output))
    expect(await page.evaluate(() => [Reflect.get(window, 'first'), Reflect.get(window, 'second')])).toEqual([10, 11])
    await page.evaluate(() => document.body.click())
    await expect.poll(() => page.locator('body').getAttribute('data-body-clicks')).toBe('lazy')
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl')
    expect(await page.locator('html').getAttribute('class')).toBe('dark')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30_000)
