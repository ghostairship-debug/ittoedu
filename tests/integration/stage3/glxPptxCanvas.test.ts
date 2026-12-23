// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { queryElementLink, querySlideNotes } from '@web-ppt/edit-core'
import { openEditor } from '@web-ppt/editor'
import { build } from 'esbuild'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession, modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { executeGlxOffice } from '../../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContent, inspectOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { validateOfficeCandidate } from '../../../src/main/workbench/office/officeCandidate'
import { createCourseFromPptx } from '../../../src/main/workbench/pptxImport/pptxCourseCreation'
import { pptxInheritanceFixture } from '../../fixtures/pptxImport'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { launchTestChromium } from '../../helpers/launchTestChromium'

// The page preview and Electron transport are outside this test. The workspace
// owns the real editor's save and undo callbacks, including the flush order.
const harness = `
  import { createRoot } from 'react-dom/client'
  import './src/renderer/styles/variables.css'
  import './src/renderer/styles/editorChrome.css'
  import { GlxWorkspace } from './src/renderer/glx/GlxWorkspace'
  window.desktopAPI = { glx: async ({type, action, input, baseRevision}) => {
    if (type === 'preview') return 'about:blank'
    return window.office(action, input, baseRevision)
  } }
  const api = { read: window.read, dispatch: window.dispatch, saveWithDialog: window.save, subscribe: listener => {
    window.notify = async () => listener({ type: 'changed', snapshot: await window.read() })
    return () => { delete window.notify }
  } }
  createRoot(document.querySelector('main')).render(<GlxWorkspace api={api} documentId={window.documentId}
    active onDirtyChange={() => {}} />)
`

it('keeps ambiguous text objects unchanged when their slide, shape ID and type are all identical', async () => {
  const parts = unzipSync(await pptxInheritanceFixture()), slide = 'ppt/slides/slide1.xml'
  parts[slide] = strToU8(strFromU8(parts[slide]).replace('id="3" name="Text 1"', 'id="2" name="Text 1"'))
  await expect(applyOfficeContent(zipSync(parts), { operation: 'edit', format: 'pptx',
    edits: [{ slide: 0, shapeId: '2', text: '不应写入' }] })).rejects.toThrow('须唯一')
})

it('accepts equivalent repeated declarations while rejecting missing or conflicting content types', async () => {
  const source = await pptxInheritanceFixture(), parts = unzipSync(source)
  const types = '[Content_Types].xml', xml = strFromU8(parts[types])
  const declaration = /(<Override PartName="\/ppt\/slideMasters\/slideMaster2.xml" ContentType=")[^"]+/
  for (const value of ['', 'image/png']) {
    parts[types] = strToU8(xml.replace(declaration, '$1' + value))
    expect(() => validateOfficeCandidate(source, zipSync(parts), 'pptx')).toThrow('内容类型缺失或冲突')
  }
})

it('distinguishes a PPT title and table sharing an ID across quick edits, canvas handoff, undo and cold reopen', async () => {
  const bytes = await pptxInheritanceFixture()
  const checkSlide = (source: Uint8Array) => {
    const deck = inspectOfficeContent(source, 'pptx')
    if (deck.format !== 'pptx') throw new Error('PPT inspection expected')
    expect(deck.slides[0].shapes).toMatchObject([
      { shapeId: '2', text: '进入活动' }, { text: '局部正文1' },
      { shapeId: '2', cells: [['分数', '含义'], ['1/2', '两份中的一份']] },
    ])
  }
  const { model } = createCourseFromPptx(bytes, '活动.pptx', { width: 1280, height: 720 })
  const bundle = await build({ stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic', logLevel: 'silent',
    plugins: [{ name: 'workspace-url', setup(builder) {
      builder.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, async args => ({ contents: await readFile(args.path), loader: 'dataurl' }))
    } }],
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' } })
  const browser = await launchTestChromium()
  const dir = await mkdtemp(join(tmpdir(), 'glx-pptx-'))
  const file = join(dir, '活动.glx')
  const host = new DocumentHostService(join(dir, 'host')), cold = new DocumentHostService(join(dir, 'cold'))
  try {
    const { documentId } = await host.createGlx(model)
    const session = host.registry.get(documentId)
    const project = createGlxProjectSession(session, { actor: 'human' })
    const path = project.snapshot().canvas.blocks[0].path
    const page = await browser.newPage({ offline: true, viewport: { width: 1320, height: 800 } })
    page.setDefaultTimeout(7000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const read = () => {
      const snapshot = session.read()
      const { resources } = snapshot.model
      const assets = Object.fromEntries(Object.entries(resources.assets).map(([key, bytes]) => [key, Uint8Array.from(bytes)]))
      return { ...snapshot, model: { ...snapshot.model, resources: { ...resources, assets } } }
    }
    await page.exposeFunction('read', read)
    await page.exposeFunction('save', async () => { await host.saveGlx(documentId, file); return read() })
    await page.exposeFunction('dispatch', host.internalAPI.dispatch)
    await page.exposeFunction('office', async (action: 'office.inspect' | 'office.edit', input: unknown, expectedRevision: number) =>
      (await executeGlxOffice(project, action, input, { expectedRevision, nativeEditor: true })).data)
    await page.route('http://localhost/glx', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><style>body{margin:0}main{height:100vh}*{box-sizing:border-box}</style><main></main>' }))
    await page.goto('http://localhost/glx')
    await page.evaluate(documentId => { Object.assign(window, { documentId }) }, documentId)
    for (const asset of bundle.outputFiles) {
      if (asset.path.endsWith('.css')) await page.addStyleTag({ content: asset.text })
      if (asset.path.endsWith('.js')) await page.addScriptTag({ content: asset.text })
    }
    const block = page.locator('.glx-surface-block').first()
    await block.waitFor()
    const box = (await block.boundingBox())!
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height * .2)
    await page.getByTestId('pptx-edit-surface').waitFor()
    await page.getByRole('button', { name: '快速改字' }).click()
    await page.getByLabel('幻灯片文字').fill('进入活动')
    await page.getByLabel('文字对象').selectOption({ index: 2 })
    await page.getByLabel('表格单元格').selectOption('1,1')
    const cell = page.getByLabel('单元格 第 2 行，第 2 列')
    expect(await cell.inputValue()).toBe('平均分成两份，取一份')
    await cell.fill('两份中的一份')
    await page.getByRole('button', { name: '完整编辑' }).click()
    const canvas = page.locator('.pptx-editor')
    await canvas.getByText(/已选 1 个对象/).waitFor()
    expect(session.read().undoDepth).toBe(1)
    // Keep the presentation open while the agent edits a different shape in the project draft.
    const runId = randomUUID()
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { permission: 'workspace', workspaceRoot: dir } })
    try {
      const source = 'project:' + path
      const current = inspectOfficeContent(project.snapshot().files[path] as Uint8Array, 'pptx')
      if (current.format !== 'pptx') throw new Error('演示文稿丢失')
      const shapeId = current.slides[0].shapes.find(shape => shape.text === '局部正文1')!.shapeId
      expect(await host.tools.execute(runId, randomUUID(), { name: 'office.inspect', input: { path: source } }))
        .toMatchObject({ kind: 'read' })
      expect(await host.tools.execute(runId, randomUUID(), { name: 'office.edit', input: { path: source,
        content: { format: 'pptx', edits: [{ slide: 0, shapeId, text: '更新的正文' }] } } }))
        .toMatchObject({ kind: 'read', data: { applied: true } })
      await page.evaluate(() => Reflect.get(window, 'notify')())
      const surface = canvas.getByTestId('pptx-edit-surface')
      const displayed = async () => (await surface.locator('[data-edit-id]').allTextContents()).join('')
      await expect.poll(displayed, { timeout: 6500 }).toContain('更新的正文')
      await canvas.getByRole('button', { name: '撤销', exact: true }).click()
      await expect.poll(displayed, { timeout: 6500 }).toContain('局部正文1')
      expect(await displayed()).toContain('进入活动')
      expect(session.read()).toMatchObject({ dirty: true, undoDepth: 1, redoDepth: 1 })
      checkSlide(project.snapshot().files[path] as Uint8Array)
    } finally { await host.tools.stop(runId) }
    await canvas.getByRole('button', { name: '精细属性' }).click()
    expect(await canvas.getByLabel('第 2 行第 2 列').inputValue()).toBe('两份中的一份')
    await page.getByRole('button', { name: '快速改字' }).click()
    expect(await cell.inputValue()).toBe('两份中的一份')
    await page.getByLabel('文字对象').selectOption({ index: 0 })
    expect(await page.getByLabel('幻灯片文字').inputValue()).toBe('进入活动')
    // The SDK locks duplicate origins for its own structural commands. The
    // unique body shape remains editable in the very same deck.
    await page.getByLabel('文字对象').selectOption({ index: 1 })
    await page.getByRole('button', { name: '完整编辑' }).click()
    await canvas.getByText(/已选 1 个对象/).waitFor()
    await canvas.getByRole('tab', { name: '设计', exact: true }).click()
    await canvas.getByLabel('点击对象跳转到幻灯片').selectOption({ label: '第 2 页' })
    const notes = canvas.getByLabel('演讲者备注', { exact: true })
    await notes.fill('点击正文进入详情')
    await notes.press('Control+s')
    const alerts = page.getByRole('alert')
    await canvas.getByText('已保存', { exact: true }).or(alerts).first().waitFor()
    expect(await alerts.allTextContents()).toEqual([])
    expect(session.read()).toMatchObject({ dirty: false, undoDepth: 2 })
    await canvas.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(() => notes.inputValue()).not.toBe('点击正文进入详情')
    expect(session.read()).toMatchObject({ undoDepth: 1, redoDepth: 1 })
    checkSlide(project.snapshot().files[path] as Uint8Array)
    await canvas.getByRole('button', { name: '重做', exact: true }).click()
    await expect.poll(() => notes.inputValue()).toBe('点击正文进入详情')
    expect(errors).toEqual([])
    await page.close()
    await closeTestDocuments(host)
    const reopened = modelToProjectData((await cold.open(file)).model)
    checkSlide(reopened.files[path] as Uint8Array)
    const original = await openEditor(reopened.files[path] as Uint8Array)
    try {
      const doc = original.editor.doc, [intro, detail] = doc.slideOrder
      expect(queryElementLink(doc, [doc.slides[intro].children[1]]).value).toEqual({ kind: 'slide', slideId: detail })
      expect(querySlideNotes(doc, [intro]).value).toBe('点击正文进入详情')
    } finally { original.dispose() }
  } finally {
    await browser.close()
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 45000)
