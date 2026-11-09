// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from '@playwright/test'
import { JSDOM } from 'jsdom'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setRootContainers } from '../helpers/glxWorkFixture'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { buildPublishedCourseV3 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { compileCoursePlayback } from '../../src/core/publish/componentPlatform/compileCoursePlayback'
import { buildCompiledSingleHtml } from '../../src/core/publish/componentPlatform/buildSingleHtml'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { mountCompiledCourse } from '../../src/player/componentPlatform/compiledPlayer'

type Player = Awaited<ReturnType<typeof mountCompiledCourse>>
const chromeSelector = '[data-playback-chrome="navigation"]'
const output = resolve('output/navigation-repair-20261109/export-browser', new Date().toISOString().replace(/[:.]/g, '-'))
const titles = ['发现问题', '比较证据', '作出选择']
let browser: Browser, bundle: string

// These are synthetic engineering fixtures, not the real model-authored work.
// Both payload and HTML use the production publisher/compiler/export template.
const pageSource = `export function mount({root,instance}) {
  const title=document.createElement('h1');title.textContent=instance.data.title;
  const text=document.createElement('p');text.textContent='离线导航连续性验收 · '+instance.data.title;
  root.style.cssText='padding:48px;color:#173e4f;font:24px system-ui';root.append(title,text);
  return {update(){},dispose(){root.replaceChildren()}};
}`
const navigationSource = `export function mount({root,instance,teacherController:nav}) {
  let location, timer, releases=[],disposed=false;
  const clear=()=>{clearTimeout(timer);for(const off of releases)off();releases=[];root.replaceChildren();};
  const sync=()=>{
    const state=nav.read();if(location===state.locationId)return;location=state.locationId;clear();
    if(!instance.data.pages.includes(location))return;
    timer=setTimeout(()=>{
      if(disposed)return;
      root.style.cssText='display:flex;gap:24px;padding:20px;background:#173e4f;border-radius:18px';
      const previous=document.createElement('button'),next=document.createElement('button');
      previous.textContent='回看证据';next.textContent='继续讨论';
      for(const button of [previous,next])button.style.cssText='padding:16px 24px;font:22px system-ui;cursor:pointer';
      previous.disabled=!nav.canExecute({type:'scene.previous'});next.disabled=!nav.canExecute({type:'scene.next'});
      root.append(previous,next);
      releases=[nav.bindControl(previous,{type:'scene.previous'}),nav.bindControl(next,{type:'scene.next'})];
    },instance.data.delayMs);
  };
  const off=nav.subscribe(sync);sync();
  return {update(){sync()},dispose(){disposed=true;off();clear()}};
}`

async function exportFixture(name: string, authored: number[], hidden = false): Promise<string> {
  const project = createBlankCourseProjectV10(name)
  setRootContainers(project, titles.map((title, index) => ({ id: `page-${index + 1}`, kind: 'slide' as const,
    title, childIds: [`content-${index + 1}`], designSize: { width: 1280, height: 720 } })))
  project.definitions.content = { id: 'content', role: 'content', implementation: { kind: 'source', language: 'javascript', source: pageSource } }
  for (const [index, title] of titles.entries()) {
    const id = `content-${index + 1}`
    project.instances[id] = { id, definitionId: 'content', data: { title }, frame: { width: 1100, height: 400, transform: [1, 0, 0, 1, 40, 40] } }
  }
  if (authored.length) {
    project.definitions.navigation = { id: 'navigation', role: 'content', implementation: { kind: 'source', language: 'javascript', source: navigationSource } }
    project.instances.navigation = { id: 'navigation', definitionId: 'navigation', data: { pages: authored.map(index => `page-${index}`), delayMs: 300 },
      frame: { width: 650, height: 100, transform: [1, 0, 0, 1, 100, 540] } }
    project.global.overlay.push('navigation')
  }
  if (hidden) project.playback = { ...project.playback!, hostNavigation: 'intentionally-hidden' }
  const published = await buildPublishedCourseV3({ project, assetBytes: {} }, { compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()) })
  const dom = new JSDOM('<!doctype html>')
  try {
    const artifact = await compileCoursePlayback(published.payload, { document: dom.window.document,
      renderBuiltin: async () => { throw new Error('Unexpected native fixture content') } })
    expect(artifact.diagnostics).toEqual([])
    const filename = join(output, `${name}.html`)
    await writeFile(filename, buildCompiledSingleHtml(artifact, bundle))
    return filename
  } finally { dom.window.close() }
}

beforeAll(async () => {
  await mkdir(output, { recursive: true })
  const compiled = await build({ entryPoints: ['src/player/componentPlatform/compiledEntry.ts'], bundle: true, write: false,
    format: 'iife', globalName: 'CoursewareCompiledPlayer', platform: 'browser', target: 'es2022', plugins: [{ name: 'raw', setup(plugin) {
      plugin.onResolve({ filter: /\?raw$/ }, input => ({ path: resolve(input.resolveDir, input.path.slice(0, -4)), namespace: 'raw' }))
      plugin.onLoad({ filter: /.*/, namespace: 'raw' }, async input => ({ contents: await readFile(input.path, 'utf8'), loader: 'text', resolveDir: dirname(input.path) }))
    } }] })
  bundle = compiled.outputFiles[0].text
  const installedChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  browser = await chromium.launch({ headless: true, ...(existsSync(installedChrome) ? { executablePath: installedChrome } : {}) })
}, 60000)
afterAll(async () => { await browser?.close() })

async function open(filename: string) {
  const context = await browser.newContext({ offline: true, viewport: { width: 1280, height: 720 } }), page = await context.newPage()
  const errors: string[] = [], externalRequests: string[] = [], diagnostics: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error' || message.text().startsWith('课件诊断：')) diagnostics.push(message.text()) })
  page.on('request', request => { if (/^https?:/.test(request.url())) externalRequests.push(request.url()) })
  await page.goto(pathToFileURL(filename).href)
  await page.evaluate(async () => { await Reflect.get(window, 'coursePlayerReady') })
  return { context, page, errors, externalRequests, diagnostics }
}
async function location(page: Page) {
  return page.evaluate(() => (Reflect.get(window, 'coursePlayer') as Player).navigation.read().locationId)
}
async function startWitness(page: Page, requireExisting: boolean) {
  await page.evaluate(({ selector, requireExisting }) => {
    const element = document.querySelector<HTMLElement>(selector)
    if (requireExisting && !element) throw new Error('Fallback must exist before observing continuity')
    const witness = { element, additions: 0, removals: 0, absentFrames: 0, collapsedFrames: 0, frames: 0, running: true,
      observer: new MutationObserver(records => {
        for (const record of records) {
          for (const added of record.addedNodes) if (added instanceof Element && (added.matches(selector) || added.querySelector(selector))) witness.additions++
          for (const removed of record.removedNodes) if (element && (removed === element || removed instanceof Element && removed.contains(element))) witness.removals++
        }
      }) }
    witness.observer.observe(document.body, { childList: true, subtree: true })
    const tick = () => {
      if (!witness.running) return
      witness.frames++
      if (requireExisting) {
        const current = document.querySelector<HTMLElement>(selector)
        if (!current || current !== element || !element?.isConnected || getComputedStyle(current).display === 'none') witness.absentFrames++
        if (current?.querySelector('[data-control="collapse"]')?.getAttribute('aria-expanded') !== 'true') witness.collapsedFrames++
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick);Reflect.set(window, '__navigationContinuityWitness', witness)
  }, { selector: chromeSelector, requireExisting })
}
async function finishWitness(page: Page) {
  return page.evaluate(selector => {
    const witness = Reflect.get(window, '__navigationContinuityWitness')
    witness.running = false;witness.observer.disconnect()
    return { additions: witness.additions as number, removals: witness.removals as number,
      absentFrames: witness.absentFrames as number, collapsedFrames: witness.collapsedFrames as number, frames: witness.frames as number,
      sameElement: witness.element === document.querySelector(selector) }
  }, chromeSelector)
}
async function dispose(page: Page) {
  await page.evaluate(async () => { await (Reflect.get(window, 'coursePlayer') as Player).dispose() })
  expect(await page.locator(chromeSelector).count()).toBe(0)
}

it('keeps the same expanded and dragged fallback through repeated real offline HTML page changes', async () => {
  const filename = await exportFixture('fallback-continuity', []), opened = await open(filename), { page } = opened
  const facts: Record<string, unknown> = { filename, errors: opened.errors, externalRequests: opened.externalRequests, diagnostics: opened.diagnostics }
  try {
    const fallback = page.locator(chromeSelector)
    await expect.poll(() => fallback.isVisible(), { timeout: 5000 }).toBe(true)
    await fallback.getByRole('button', { name: '展开全局控制台', exact: true }).click()
    const handle = await fallback.locator('.identity').boundingBox()
    if (!handle) throw new Error('Missing console drag handle')
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down();await page.mouse.move(handle.x + handle.width / 2 - 100, handle.y + handle.height / 2 - 180, { steps: 8 });await page.mouse.up()
    const position = await fallback.evaluate(node => ({ left: (node as HTMLElement).style.left, top: (node as HTMLElement).style.top }))
    facts.draggedPosition = position
    expect(await fallback.getByRole('button', { name: '上一步', exact: true }).isDisabled()).toBe(true)
    await startWitness(page, true)
    const moves: { button: string; index: number }[] = [
      { button: '下一步', index: 2 }, { button: '下一步', index: 3 }, { button: '上一步', index: 2 },
      { button: '上一步', index: 1 }, { button: '下一步', index: 2 },
    ]
    facts.route = []
    for (const move of moves) {
      await fallback.getByRole('button', { name: move.button, exact: true }).click()
      await expect.poll(() => location(page)).toBe(`page-${move.index}`)
      await expect.poll(() => page.locator(`[data-compiled-runtime-root="content-${move.index}"]`).frameLocator('iframe').getByRole('heading', { name: titles[move.index - 1], exact: true }).isVisible(), { timeout: 5000 }).toBe(true)
      expect(await fallback.getByRole('button', { name: '收起全局控制台', exact: true }).isVisible()).toBe(true)
      expect(await fallback.evaluate(node => ({ left: (node as HTMLElement).style.left, top: (node as HTMLElement).style.top }))).toEqual(position)
      await expect.poll(() => fallback.locator('.progress').textContent()).toBe(`${move.index} / 3 页 · 1 / 1 步`)
      expect(await fallback.getByRole('button', { name: '上一步', exact: true }).isDisabled()).toBe(move.index === 1)
      expect(await fallback.getByRole('button', { name: '下一步', exact: true }).isDisabled()).toBe(move.index === 3)
      ;(facts.route as unknown[]).push({ location: await location(page), progress: await fallback.locator('.progress').textContent() })
    }
    // Observe beyond the old 2 s rebuild delay; a delayed collapse is a regression too.
    await page.waitForTimeout(2200)
    facts.witness = await finishWitness(page)
    expect(facts.witness).toMatchObject({ additions: 0, removals: 0, absentFrames: 0, collapsedFrames: 0, sameElement: true })
    await fallback.getByRole('button', { name: '场景目录', exact: true }).click()
    expect(await fallback.locator('.scene-row[aria-current="page"]').textContent()).toContain('比较证据')
    await page.screenshot({ path: join(output, 'fallback-dragged-page-2.png') })
    await dispose(page)
    expect(opened.errors).toEqual([]);expect(opened.externalRequests).toEqual([]);expect(opened.diagnostics).toEqual([])
    facts.status = 'passed'
  } catch (error) { facts.status = 'failed';facts.failure = String(error);await page.screenshot({ path: join(output, 'fallback-failure.png') });throw error }
  finally { await writeFile(join(output, 'fallback-evidence.json'), JSON.stringify(facts, null, 2));await opened.context.close() }
}, 60000)

it('yields to actual authored bindings and does not flash while the next page registers them asynchronously', async () => {
  const filename = await exportFixture('authored-navigation', [1, 2, 3]), opened = await open(filename), { page } = opened
  const facts: Record<string, unknown> = { filename, errors: opened.errors, externalRequests: opened.externalRequests, diagnostics: opened.diagnostics }
  try {
    const navigation = page.locator('[data-compiled-runtime-root="navigation"]').frameLocator('iframe')
    await expect.poll(() => navigation.getByRole('button', { name: '继续讨论', exact: true }).isVisible(), { timeout: 5000 }).toBe(true)
    await page.waitForTimeout(2200)
    expect(await page.locator(chromeSelector).count()).toBe(0)
    await startWitness(page, false)
    for (const [button, id] of [['继续讨论', 'page-2'], ['继续讨论', 'page-3'], ['回看证据', 'page-2'], ['回看证据', 'page-1']] as const) {
      await navigation.getByRole('button', { name: button, exact: true }).click()
      await expect.poll(() => location(page)).toBe(id)
      await expect.poll(() => navigation.getByRole('button', { name: '继续讨论', exact: true }).isVisible(), { timeout: 5000 }).toBe(true)
      expect(await page.locator(chromeSelector).count()).toBe(0)
    }
    await page.waitForTimeout(2200)
    facts.witness = await finishWitness(page)
    expect(facts.witness).toMatchObject({ additions: 0, removals: 0 })
    await page.screenshot({ path: join(output, 'authored-entry-without-fallback.png') })
    await dispose(page)
    expect(opened.errors).toEqual([]);expect(opened.externalRequests).toEqual([]);expect(opened.diagnostics).toEqual([])
    facts.status = 'passed'
  } catch (error) { facts.status = 'failed';facts.failure = String(error);await page.screenshot({ path: join(output, 'authored-failure.png') });throw error }
  finally { await writeFile(join(output, 'authored-evidence.json'), JSON.stringify(facts, null, 2));await opened.context.close() }
}, 60000)

it('removes fallback when authored coverage arrives and preserves explicit hiding and disposal cleanup', async () => {
  const filename = await exportFixture('mixed-navigation', [2, 3]), opened = await open(filename), { page } = opened
  const facts: Record<string, unknown> = { filename, errors: opened.errors, externalRequests: opened.externalRequests, diagnostics: opened.diagnostics }
  try {
    const fallback = page.locator(chromeSelector), navigation = page.locator('[data-compiled-runtime-root="navigation"]').frameLocator('iframe')
    await expect.poll(() => fallback.isVisible(), { timeout: 5000 }).toBe(true)
    await fallback.getByRole('button', { name: '展开全局控制台', exact: true }).click()
    await fallback.getByRole('button', { name: '下一步', exact: true }).click()
    await expect.poll(() => location(page)).toBe('page-2')
    await expect.poll(() => navigation.getByRole('button', { name: '回看证据', exact: true }).isVisible(), { timeout: 5000 }).toBe(true)
    await expect.poll(() => fallback.count()).toBe(0)
    await navigation.getByRole('button', { name: '回看证据', exact: true }).click()
    await expect.poll(() => location(page)).toBe('page-1')
    await expect.poll(() => fallback.isVisible(), { timeout: 5000 }).toBe(true)
    await dispose(page)
    await page.waitForTimeout(2200)
    expect(await fallback.count()).toBe(0)
    const hiddenFilename = await exportFixture('explicitly-hidden', [], true)
    await page.goto(pathToFileURL(hiddenFilename).href)
    await page.evaluate(async () => { await Reflect.get(window, 'coursePlayerReady') })
    await page.waitForTimeout(2200)
    expect(await page.locator(chromeSelector).count()).toBe(0)
    await page.screenshot({ path: join(output, 'explicit-hidden.png') })
    await dispose(page)
    expect(opened.errors).toEqual([]);expect(opened.externalRequests).toEqual([]);expect(opened.diagnostics).toEqual([])
    facts.hiddenFilename = hiddenFilename;facts.status = 'passed'
  } catch (error) { facts.status = 'failed';facts.failure = String(error);await page.screenshot({ path: join(output, 'mixed-failure.png') });throw error }
  finally { await writeFile(join(output, 'mixed-evidence.json'), JSON.stringify(facts, null, 2));await opened.context.close() }
}, 60000)
