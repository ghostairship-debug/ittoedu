// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { prepareGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { patchHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../src/shared/html/htmlAuthoringRecords'
import { decorateHtmlFrameAuthoring, type HtmlFrameAuthoringBridge, type HtmlFrameTargetEvent } from '../../src/shared/html/htmlFrameAuthoring'
import { anchorOwnedDocumentAuthoring, ownedDocumentExecutionSource } from '../../src/shared/html/ownedDocumentIdentity'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

const childHtml = `<!doctype html><!-- <head data-fake="wrong"> --><html><head data-blob-head="kept" data-quote="a>b"><style>body{margin:10px;font:18px Arial}h2{display:inline-block;margin:0;font-size:22px}</style></head><body data-boots="0" data-clicks="0"><h2 id="nested-title">Nested Blob title</h2><button id="nested-button">Nested counter</button><script>document.body.dataset.boots=String(Number(document.body.dataset.boots)+1);document.getElementById('nested-button').onclick=()=>document.body.dataset.clicks=String(Number(document.body.dataset.clicks)+1);<\/script></body></html>`
const original = `<!doctype html><html><head></head><body><iframe id="known" sandbox="allow-scripts" style="width:620px;height:130px;transform:scale(.75);transform-origin:0 0"></iframe><script>window.__rootBoots=(window.__rootBoots||0)+1;const source=${JSON.stringify(childHtml).replace(/</g, '\\u003c')};document.getElementById('known').src=URL.createObjectURL(new Blob([source],{type:'text/html'}));<\/script></body></html>`

it('anchors only the source-known non-srcdoc leaf and retains static srcdoc identity semantics', () => {
  const anchored = anchorOwnedDocumentAuthoring(original, 'pending:0:frame-key')
  expect(anchored.documentPath).toBe('key:frame-key')
  expect(ownedDocumentExecutionSource(anchored.html)).toBe(original)
  expect(anchored.html).toContain('data-cw-author-key="frame-key"')
  expect(() => anchorOwnedDocumentAuthoring(original, 'pending:0:frame-key/pending:0:inner')).toThrow('源码已不存在')
  const staticSource = `<iframe srcdoc="&lt;p&gt;Static title&lt;/p&gt;"></iframe>`
  const staticAnchor = anchorOwnedDocumentAuthoring(staticSource, 'pending:0:static-key')
  expect(ownedDocumentExecutionSource(staticAnchor.html)).toBe(ownedDocumentExecutionSource(staticSource))
})

type Preview = Window & typeof globalThis & {
  __cwHtmlFrameAuthoring: HtmlFrameAuthoringBridge
  events: HtmlFrameTargetEvent[]
  __rootBoots: number
}

// The sandbox is scaled by its parent. Use actual screen positions instead of
// assuming that child CSS pixels match the main frame's pointer coordinates.
async function clickCounter(page: Page) {
  const button = page.frameLocator('#known').locator('#nested-button')
  const point = await button.evaluate(node => {
    const box = node.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })
  const screen = await page.locator('#known').evaluate((frame, point) => {
    const box = frame.getBoundingClientRect()
    return {
      x: box.x + (point.x + frame.clientLeft) * box.width / (frame as HTMLElement).offsetWidth,
      y: box.y + (point.y + frame.clientTop) * box.height / (frame as HTMLElement).offsetHeight,
    }
  }, point)
  // Wait for the freshly navigated child to reach the compositor before sending native input.
  await button.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await page.mouse.move(screen.x, screen.y)
  await page.mouse.click(screen.x, screen.y)
}

async function preview() {
  const buildResult = await build({ entryPoints: ['src/shared/html/htmlFrameAuthoring.ts'], bundle: true,
    platform: 'browser', format: 'iife', globalName: 'Frame', target: 'es2022', write: false })
  const bootstrap: string = new Function(buildResult.outputFiles[0]!.text + ';return Frame.htmlFrameAuthoringBootstrapSource()')()
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.context().setOffline(true)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setContent(decorateHtmlFrameAuthoring(original, bootstrap))
  await page.evaluate(() => {
    const host = window as Preview
    const bridge = host.__cwHtmlFrameAuthoring
    host.events = []
    bridge.onTargets(event => {
      host.events.push(event)
      if (event.event === 'edit-targets') bridge.confirm(event.targets.map(item => item.handle))
    })
    bridge.setEditMode(true)
    bridge.refresh()
  })
  const child = page.frameLocator('#known')
  await child.locator('#nested-title').waitFor()
  const events = () => page.evaluate(() => (window as Preview).events)
  const title = async () => (await events()).flatMap(event => event.event === 'edit-targets' ? event.targets : [])
    .find(target => target.rawText === 'Nested Blob title')
  await expect.poll(title, { timeout: 5000 }).toBeDefined()
  return { page, child, title, errors, events }
}

it('observes an opaque HTML Blob with a real edit bridge, suppresses business clicks only in edit mode and preserves the authored head', async () => {
  const { page, child, title, errors, events } = await preview()
  const report = (await title())!
  expect(report.authoring?.record.scope?.['html:frame']).toMatch(/iframe:0$/)
  expect(report.authoring?.record.binding.path.at(-1)?.attributes?.id).toBe('nested-title')
  await clickCounter(page)
  await expect.poll(async () => (await events()).some(event =>
    event.event === 'targets' && event.intent === 'select' && event.targets.some(item => item.rawText === 'Nested counter'))).toBe(true)
  const body = child.locator('body')
  expect(await body.getAttribute('data-clicks')).toBe('0')
  const author = report.authoring!
  // A generated Blob has no srcdoc. The hit must never be written to the outer frame by mistake.
  expect(() => patchHtmlAuthoringRecords(original, { [author.authorKey]: { ...author.record, overrides: { text: 'Nested after' } } }))
    .toThrow(UnresolvedHtmlAuthoringEdit)
  await page.evaluate(() => (window as Preview).__cwHtmlFrameAuthoring.setEditMode(false))
  await expect.poll(() => body.evaluate(() => (window as Preview).__cwHtmlFrameAuthoring.controlState?.().editMode)).toBe(false)
  await clickCounter(page)
  await expect.poll(() => body.getAttribute('data-clicks')).toBe('1')
  expect(await body.getAttribute('data-boots')).toBe('1')
  expect(await child.locator('head').getAttribute('data-blob-head')).toBe('kept')
  expect(await child.locator('head').getAttribute('data-quote')).toBe('a>b')
  expect(await page.evaluate(() => (window as Preview).__rootBoots)).toBe(1)
  expect(errors).toEqual([])
}, 30_000)

it('does not replay an earlier pending Blob after the iframe has navigated elsewhere', async () => {
  const { page, child, errors } = await preview()
  await page.evaluate(async html => {
    const frame = document.querySelector('iframe')!
    const delayed = new Blob([html], { type: 'text/html' })
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const read = delayed.text.bind(delayed)
    delayed.text = async () => { await blocked; return read() }
    const url = URL.createObjectURL(delayed)
    frame.src = url
    const navigated = new Promise<void>(resolve => frame.addEventListener('load', () => resolve(), { once: true }))
    frame.src = 'about:blank'
    await navigated
    release()
    await delayed.text()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    URL.revokeObjectURL(url)
  }, childHtml)
  expect(await child.locator('body').textContent()).toBe('')
  expect(await page.locator('#known').getAttribute('src')).toBe('about:blank')
  expect(errors).toEqual([])
}, 30_000)

it('changes the actual Blob source through GLX, supports undo and redo, and runs the cold reader once without a preview bridge', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-nested-'))
  const host = new DocumentHostService(join(root, 'session')), cold = new DocumentHostService(join(root, 'cold'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const path = 'index.html'
  const { documentId, epoch } = await host.createGlx(createGlxModel({ title: '子文档', files: { [path]: Buffer.from(original) } }))
  const session = host.registry.get(documentId), port = createGlxProjectSession(session, { actor: 'human' })
  const changed = original.replace('Nested Blob title', 'Nested after')
  const result = await executeGlxSourceTool(port, { name: 'file.patch',
    input: { source: 'project', path, oldText: 'Nested Blob title', newText: 'Nested after' } })
  expect(result).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(port.snapshot().files[path]).toBe(changed)
  expect(session.read().undoDepth).toBe(1)
  for (const type of ['undo', 'redo'] as const) {
    expect(await session.execute({ documentId, epoch, operationId: type, actor: 'human',
      baseRevision: port.revision, mutation: { type } })).toMatchObject({ status: 'applied' })
    expect(port.snapshot().files[path]).toBe(type === 'undo' ? original : changed)
  }
  const filename = join(root, 'Blob.glx')
  await host.saveGlx(documentId, filename)
  await closeTestDocuments(host)
  const snapshot = await cold.open(filename)
  expect(modelToProjectData(snapshot.model).files[path]).toBe(changed)
  const reader = await prepareGlxReader(cold.registry.get(snapshot.documentId), snapshot, { profile: 'safe' })
  expect(new TextDecoder().decode(reader.bytes)).not.toMatch(/cw-html-frame-bootstrap|cw-html-authoring-records/)
  const output = join(root, '读者.html')
  await writeFile(output, reader.bytes)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.context().setOffline(true)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(pathToFileURL(output).href)
  const child = page.frameLocator('#known')
  expect(await child.locator('#nested-title').textContent()).toBe('Nested after')
  expect(errors).toEqual([])
  expect(await child.locator('body').getAttribute('data-boots')).toBe('1')
  for (const value of ['1', '2']) {
    await clickCounter(page)
    await expect.poll(() => child.locator('body').getAttribute('data-clicks')).toBe(value)
  }
  expect(await child.locator('body').getAttribute('data-boots')).toBe('1')
  expect(await page.evaluate(() => (window as Preview).__rootBoots)).toBe(1)
  expect(errors).toEqual([])
}, 30_000)
