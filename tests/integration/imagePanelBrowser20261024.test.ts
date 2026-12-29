// @vitest-environment node
import { build } from 'esbuild'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { Browser } from 'playwright'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import type { DocumentEvent } from '../../src/shared/workbench/document'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

// Emulate structured-clone binary values across the test's HTTP/Playwright transport.
const wire = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item) => item instanceof Uint8Array ? { __imageTestBytes: [...item] } : item?.type === 'Buffer' && Array.isArray(item.data) ? { __imageTestBytes: item.data } : item))
const revive = (value: unknown): any => {
  if (!value || typeof value !== 'object') return value
  if ('__imageTestBytes' in value) return Uint8Array.from((value as any).__imageTestBytes)
  return Array.isArray(value) ? value.map(revive) : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, revive(item)]))
}

let browser: Browser
let scripts: string, styles: string
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: 'import "./src/renderer/styles/variables.css";import "./src/renderer/styles/globals.css";export * from "./tests/helpers/imagePanelBrowserHarness"', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', format: 'iife', globalName: 'ImagePanelBrowser', write: false, outfile: 'editor.js',
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'worker-url', setup(builder) {
      builder.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, async args => ({ contents: await readFile(args.path), loader: 'dataurl' }))
    } }],
    loader: { '.css': 'css', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl' }, logLevel: 'silent' })
  styles = bundle.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n')
  scripts = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text
  browser = await launchTestChromium()
}, 60_000)
afterAll(async () => { await browser?.close() })

async function openEditor() {
  const directory = await mkdtemp(join(tmpdir(), 'glx-image-panel-'))
  const original = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#2797c5"/><circle cx="70" cy="70" r="45" fill="#fff"/><rect x="220" y="100" width="70" height="80" fill="#ef715e"/></svg>')).png().toBuffer()
  const replacementBytes = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="100"><rect width="500" height="100" fill="#e8a330"/><rect width="100" height="100" fill="#2797c5"/><circle cx="430" cy="50" r="30" fill="white"/></svg>')).png().toBuffer()
  const frame = { x: 240, y: 180, w: 320, h: 200, z: 2 }
  const panelBlock = { id: 'picture', pageId: 'start', path: 'files/original.png', shared: true, frame }
  const model = createGlxModel({ title: '图片简易编辑', files: {
    [panelBlock.path]: Uint8Array.from(original),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [panelBlock, { ...panelBlock, id: 'sibling', frame: { ...frame, x: 880 } }], cameras: [], states: [] })),
  } })
  const host = new DocumentHostService(join(directory, 'recovery'))
  const cold = new DocumentHostService(join(directory, 'cold'))
  const { documentId } = await host.createGlx(model)
  const read = () => host.internalAPI.read(documentId)
  const readPicture = async () => modelToProjectData((await read()).model).canvas.blocks[0]
  const replacement = { name: 'replacement.png', mimeType: 'image/png', bytes: Uint8Array.from(replacementBytes) }
  const events: DocumentEvent[] = [], off = host.subscribeEvents(event => events.push(event)), errors: string[] = []
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  onTestFinished(async () => {
    off()
    await page.close()
    await closeTestDocuments(cold)
    await closeTestDocuments(host)
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep)) throw new Error('Unexpected fixture directory')
    await rm(directory, { recursive: true, force: true })
    expect(errors).toEqual([])
  })
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('http://localhost/image-panel-browser', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><title>图片简易编辑验证</title><style>html,body,#editor{margin:0;width:100%;height:100%}</style><div id="editor"></div>' }))
  await page.goto('http://localhost/image-panel-browser')
  await page.exposeFunction('imageDocumentCall', async (name: string, rawArgs: unknown) => {
    const [arg] = revive(rawArgs)
    if (name === 'glx' && arg.type === 'preview') {
      const project = modelToProjectData((await read()).model)
      const target = arg.blockId ? project.canvas.blocks.find(b => b.id === arg.blockId)! : project.deck.pages[0]
      const html = await renderGlxSource(project, target.path, { ...arg, mediaUrl: () => '', renderOffice: async () => '' })
      return { result: 'data:text/html;base64,' + Buffer.from(html).toString('base64'), events: [] }
    }
    const result = name === 'glx' ? await operateGlx(host, {} as Electron.BrowserWindow, arg)
      : name === 'dispatch' ? await host.internalAPI.dispatch(arg) : await host.internalAPI.read(arg)
    return wire({ result, events: events.splice(0) })
  })
  await page.addStyleTag({ content: styles })
  await page.addScriptTag({ content: scripts })
  await page.evaluate(({ rawReplacement, documentId }) => {
    const encode = (value: any) => JSON.parse(JSON.stringify(value, (_key, item) => item instanceof Uint8Array ? { __imageTestBytes: [...item] } : item))
    const decode = (value: any): any => !value || typeof value !== 'object' ? value : value.__imageTestBytes ? Uint8Array.from(value.__imageTestBytes)
      : Array.isArray(value) ? value.map(decode) : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]))
    const listeners = new Set<(event: any) => void>()
    const call = (name: string) => async (...args: unknown[]) => {
      const packet = decode(await (window as any).imageDocumentCall(name, encode(args)))
      packet.events.forEach((event: any) => listeners.forEach(listener => listener(event)))
      return packet.result
    }
    const api = { read: call('read'), dispatch: call('dispatch'),
      subscribe: (listener: (event: any) => void) => { listeners.add(listener); return () => listeners.delete(listener) } }
    ;(window as any).imageHarness = (window as any).ImagePanelBrowser.mountImagePanelBrowserHarness(
      document.getElementById('editor'), documentId, api, call('glx'), decode(rawReplacement))
  }, { rawReplacement: wire(replacement), documentId })
  const block = page.locator('.glx-surface-block[data-block-id="picture"]')
  const image = block.frameLocator('iframe').locator('img')
  const panel = page.getByRole('dialog', { name: '图片简易编辑', exact: true })
  const openPanel = async () => {
    const box = await block.boundingBox()
    if (!box) throw new Error('Missing picture frame')
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
    await panel.waitFor()
    return box
  }
  const pickerCalls = () => page.evaluate(() => (window as any).imageHarness.pickerCalls)
  await image.waitFor()
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(320)
  const saveAndReopen = async () => {
    const path = join(directory, 'edited.glx')
    await host.saveGlx(documentId, path)
    const reopened = await cold.open(path)
    expect(reopened.dirty).toBe(false)
    const project = modelToProjectData(reopened.model)
    expect(project.canvas.blocks[1]).toMatchObject({ path: panelBlock.path, id: 'sibling' })
    expect(project.canvas.blocks[1].image).toBeUndefined()
    expect(project.files[panelBlock.path]).toEqual(Uint8Array.from(original))
    return project
  }
  return { page, read, readPicture, block, image, panel, openPanel, pickerCalls, saveAndReopen, panelBlock, replacement }
}

it('edits a GLX image, preserves the replacement layout and shows the same result in the offline reader', async () => {
  const { page, read, readPicture, block, image, panel, openPanel, pickerCalls, saveAndReopen, panelBlock, replacement } = await openEditor()
  await openPanel()
  expect(await pickerCalls()).toBe(0)
  expect((await read()).undoDepth).toBe(0)
  await panel.getByRole('button', { name: '向右旋转90°' }).click()
  await expect.poll(async () => (await readPicture()).image?.rotation).toBe(90)
  const rotated = await readPicture()
  expect(rotated.frame).toEqual({ x: 300, y: 120, w: 200, h: 320, z: 2 })
  await page.keyboard.press('Control+z')
  await expect.poll(readPicture).toEqual(panelBlock)
  await page.getByTitle('重做', { exact: true }).click()
  await expect.poll(readPicture).toEqual(rotated)
  await panel.getByRole('button', { name: '水平翻转' }).click()
  await expect.poll(async () => (await readPicture()).image?.flipX).toBe(true)
  await expect.poll(() => image.evaluate(el => el.style.transform)).toMatch(/scale\(-1,\s*1\)/)
  await panel.getByRole('combobox', { name: '图片显示方式' }).selectOption('cover')
  await expect.poll(async () => (await readPicture()).image?.fit).toBe('cover')
  await panel.getByText('调整', { exact: true }).click()
  const brightness = panel.getByRole('spinbutton', { name: '亮度（%）' })
  await brightness.fill('125')
  await brightness.press('Enter')
  await expect.poll(async () => (await readPicture()).image?.filters?.brightness).toBe(1.25)
  await expect.poll(() => image.evaluate(el => el.style.filter)).toContain('brightness(1.25)')
  const beforeReplace = await readPicture()
  await panel.getByRole('button', { name: '替换图片' }).click()
  await expect.poll(async () => (await readPicture()).path).not.toBe(panelBlock.path)
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(500)
  const replaced = await readPicture()
  expect(replaced.frame).toEqual(beforeReplace.frame)
  expect(replaced.image).toEqual(beforeReplace.image)
  expect(await pickerCalls()).toBe(1)
  expect((await read()).undoDepth).toBe(5)
  await panel.getByRole('button', { name: '完成' }).click()
  expect(await block.getAttribute('data-selected')).toBe('true')
  const box = (await block.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 45, box.y + box.height / 2 + 30, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await readPicture()).frame.x).not.toBe(replaced.frame.x)
  await openPanel()
  await page.keyboard.press('Escape')
  await expect.poll(() => panel.count()).toBe(0)
  expect(await block.getAttribute('data-selected')).toBe('true')
  const expectedStyles = await image.evaluate(el => [el.style.transform, el.style.objectFit, el.style.filter])
  const project = await saveAndReopen()
  expect(project.canvas.blocks[0]).toEqual(await readPicture())
  expect(project.files[replaced.path]).toEqual(replacement.bytes)
  await page.setContent((await compileDelivery(project)).html)
  const offline = page.locator('[data-block="picture"] img')
  await expect.poll(() => offline.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(500)
  expect(await offline.evaluate(el => [el.style.transform, el.style.objectFit, el.style.filter])).toEqual(expectedStyles)
}, 60_000)

it('crops at canvas zoom in one undo step and keeps the uncut original and selection', async () => {
  const { page, read, readPicture, block, image, panel, openPanel, pickerCalls, saveAndReopen, panelBlock } = await openEditor()
  await page.getByRole('button', { name: '放大', exact: true }).click()
  const box = await openPanel()
  await panel.getByRole('button', { name: '裁剪', exact: true }).click()
  const crop = page.getByRole('dialog', { name: '裁剪图片', exact: true })
  const right = crop.getByRole('slider', { name: '裁剪右边', exact: true })
  const edge = (await right.boundingBox())!
  const x = edge.x + edge.width / 2, y = edge.y + edge.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - box.width / 8, y, { steps: 4 })
  await page.mouse.up()
  await crop.getByRole('button', { name: '完成', exact: true }).click()
  await expect.poll(async () => (await read()).undoDepth).toBe(1)
  const cropped = await readPicture()
  expect(cropped.frame.w).toBeCloseTo(280, 3)
  expect(cropped.frame).toMatchObject({ x: 240, y: 180, h: 200 })
  expect(cropped.image?.crop?.right).toBeCloseTo(.125, 5)
  expect(cropped.path).toBe(panelBlock.path)
  await expect.poll(() => image.evaluate(el => el.parentElement!.style.overflow)).toBe('hidden')
  await panel.getByRole('button', { name: '向右旋转90°' }).click()
  await expect.poll(async () => (await readPicture()).image?.crop?.bottom).toBeCloseTo(.125, 5)
  await panel.getByRole('button', { name: '垂直翻转' }).click()
  await expect.poll(async () => (await readPicture()).image?.crop?.top).toBeCloseTo(.125, 5)
  await page.getByTitle('撤销', { exact: true }).click()
  await expect.poll(async () => (await read()).undoDepth).toBe(2)
  await page.getByTitle('撤销', { exact: true }).click()
  await expect.poll(readPicture).toEqual(cropped)
  await panel.getByRole('button', { name: '完成' }).click()
  expect((await saveAndReopen()).canvas.blocks[0]).toEqual(cropped)
  await page.getByTitle('撤销', { exact: true }).click()
  await expect.poll(readPicture).toEqual(panelBlock)
  expect((await read()).undoDepth).toBe(0)
  expect(await block.getAttribute('data-selected')).toBe('true')
  expect(await pickerCalls()).toBe(0)
}, 60_000)
