// @vitest-environment node
import { build } from 'esbuild'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { glxPreviewResponse } from '../../../src/main/workbench/glx/GlxPreviewProtocol'
import { createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { uiDocumentSnapshot } from '../../../src/main/workbench/uiDocumentSnapshot'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { launchTestChromium } from '../../helpers/launchTestChromium'

it('空白处右键插入直接输入，右键同一对象继续改字、隐藏并从画布找回', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-context-'))
  const host = new DocumentHostService(root)
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const { documentId } = await host.createGlx(createGlxModel({ title: '右键操作', files: {
    'index.html': Buffer.from('<!doctype html><body style="margin:0;height:100vh"><header>开场</header>'),
  } }))
  const session = host.registry.get(documentId), project = createGlxProjectSession(session, { actor: 'human' })
  const bundle = await build({ stdin: { contents: `
    import {createRoot} from 'react-dom/client'
    import {GlxWorkspace} from './src/renderer/glx/GlxWorkspace'
    import './src/renderer/styles/variables.css'
    window.desktopAPI = { glx:window.glx }
    const api = { read: window.read, subscribe: () => () => {} }
    createRoot(document.querySelector('main')).render(<GlxWorkspace active api={api} documentId={window.documentId} onDirtyChange={()=>{}} />)
  `, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, outdir: 'in-memory', write: false, jsx: 'automatic',
    plugins: [{ name: 'workspace-url', setup(builder) {
      builder.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, async args => ({ contents: await readFile(args.path), loader: 'dataurl' }))
    } }],
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' } })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1320, height: 800 } })
  const errors: string[] = [], views = new Map<string, Response>()
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e.message))
  await page.exposeFunction('read', () => uiDocumentSnapshot(session.read()))
  await page.exposeFunction('glx', async (input: { type: string }) => {
    const value = await operateGlx(host, { webContents: { id: 7 } } as never, input)
    if (input.type !== 'preview') return value
    const url = 'https://context.test/preview/' + views.size
    views.set(url, glxPreviewResponse(new Request(String(value)))!)
    return url
  })
  await page.route('https://context.test/**', async route => {
    const preview = views.get(route.request().url())
    return preview ? route.fulfill({ body: await preview.text(), headers: Object.fromEntries(preview.headers) })
      : route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>body{margin:0}main{height:100vh}</style><main></main>' })
  })
  await page.goto('https://context.test/')
  await page.evaluate(documentId => { Object.assign(window, { documentId }) }, documentId)
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
    else await page.addScriptTag({ content: file.text })
  }
  const canvas = page.locator('.glx-surface-page > .glx-surface-original iframe[data-edit-revision]')
  const box = (await canvas.boundingBox())!
  const right = (x: number, y: number) => page.mouse.click(x, y, { button: 'right' })
  const insert = page.locator('.glx-insert-menu')
  const more = page.getByRole('group', { name: '对象快捷操作' })
  await right(box.x + box.width / 2, box.y + box.height / 2)
  await insert.getByRole('button', { name: '文字', exact: true }).click()
  const field = page.getByLabel('原位编辑文字')
  expect(await field.evaluate(node => {
    const input = node as HTMLTextAreaElement
    return document.activeElement === input && input.value.slice(input.selectionStart, input.selectionEnd)
  })).toBe('双击输入文字')
  const text = () => project.snapshot().files['文字-1.html'] as string
  await page.keyboard.insertText('第一版')
  await page.keyboard.press('Enter')
  await expect.poll(text).toContain('>第一版</p>')
  const block = page.locator('.glx-surface-block iframe[data-edit-revision]')
  async function menu() {
    const r = (await block.boundingBox())!
    await right(r.x + r.width * .15, r.y + r.height * .35)
  }
  await menu()
  await more.getByRole('button', { name: '原位改字' }).click()
  await field.fill('第二版')
  await field.press('Enter')
  await expect.poll(text).toContain('>第二版</p>')
  await menu()
  await more.getByRole('button', { name: '编辑时隐藏' }).click()
  await block.waitFor({ state: 'hidden' })
  await right(box.x + box.width * .8, box.y + box.height * .8)
  await insert.getByRole('button', { name: '找回 文字 1' }).click()
  await block.waitFor()
  expect(project.snapshot().canvas.blocks).toHaveLength(1)
  expect(text()).toContain('>第二版</p>')
  // A full-page original can cover every pixel. Keep insertion reachable
  // from a resolved page item, at the original click rather than the menu.
  const base = (await canvas.boundingBox())!
  await right(base.x + 5, base.y + 5)
  await more.getByRole('button', { name: '在此插入' }).click()
  await insert.getByRole('button', { name: '矩形', exact: true }).click()
  await expect.poll(() => project.snapshot().canvas.blocks.length).toBe(2)
  const { canvas: placements, deck } = project.snapshot()
  const rect = placements.blocks.find(b => b.path.endsWith('.svg'))!.frame
  expect(Math.abs((rect.x + rect.w / 2) * base.width / deck.pages[0].width - 5)).toBeLessThan(2)
  expect(Math.abs((rect.y + rect.h / 2) * base.height / deck.pages[0].height - 5)).toBeLessThan(2)
  expect(errors).toEqual([])
}, 30_000)
