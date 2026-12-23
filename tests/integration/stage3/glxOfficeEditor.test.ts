// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import type { ProjectSessionPort } from '../../../src/core/v2/guolingProject'
import { executeGlxOffice } from '../../../src/main/workbench/glx/GlxOffice'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyOfficeContent, inspectOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const harness = `
  import { createRoot } from 'react-dom/client'
  import { GlxOfficeEditor } from './src/renderer/glx/GlxOfficeEditor'
  import { GlxAiDocument } from './src/renderer/glx/useGlxAiFocus'
  import { workbenchSelection } from './src/renderer/workbench/SelectionContextController'
  const root = createRoot(document.getElementById('root'))
  window.currentReference = () => workbenchSelection.getGlxFocus('activity')
  window.show = (path, revision, point, bytes) => {
    const render = () => root.render(<GlxAiDocument.Provider value="activity"><GlxOfficeEditor key={path} path={path} revision={revision} point={point} bytes={bytes}
      onClose={() => root.render(null)} inspect={window.read} onSelectionChange={focus => window.focusTarget = focus}
      edit={async (...args) => {
        const updated = await window.write(...args)
        revision = updated.revision
        bytes = Uint8Array.from(updated.bytes)
        render()
        return updated
      }} /></GlxAiDocument.Provider>)
    window.externalChange = () => { revision++; render() }
    render()
  }
`

it('edits the double-clicked Excel cell, Word paragraph and PowerPoint shape in the GLX session, retaining conflicting input', async () => {
  const [book, doc, deck] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '报名', rows: [
      ['日期', '人数'], ['周五', 41], ...Array.from({ length: 28 }, (_, i) => ['场次', i]),
    ] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', text: '活动简报' }, { type: 'paragraph', text: '现场报名' },
    ] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [
      { title: '报名情况', labels: [{ x: 600, y: 420, w: 300, h: 70, text: '现场入场' }] },
    ] }),
  ])
  const xlsx = '原件/报名.xlsx', docx = '原件/简报.docx', pptx = '原件/活动.pptx'
  let project = modelToProjectData(createGlxModel({ title: '活动', files: {
    [xlsx]: book.bytes, [docx]: doc.bytes, [pptx]: deck.bytes,
  } }))
  let revision = 3
  const session: ProjectSessionPort = {
    get revision() { return revision },
    snapshot: () => project,
    commit(next, expected) {
      if (expected !== revision) throw new Error('工程版本冲突')
      project = next
      return ++revision
    },
  }
  const bundle = await build({ stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'dataurl' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(6000)
    const bytes = (path: string) => project.files[path] as Uint8Array
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.exposeFunction('read', async (input: unknown) => (await executeGlxOffice(session, 'office.inspect', input)).data)
    await page.exposeFunction('write', async (input: unknown, expectedRevision: number) => {
      const { data } = await executeGlxOffice(session, 'office.edit', input, { expectedRevision })
      return { ...data, bytes: [...bytes(data.path)] }
    })
    await page.route('http://localhost/editor', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><meta charset="utf-8"><div id="root" style="width:1100px;height:680px"></div>' }))
    await page.goto('http://localhost/editor')
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
    }
    const show = (path: string, x: number, y: number, width = 640, height = 360) => page.evaluate(
      data => Reflect.get(window, 'show')(data.path, data.revision, data.point, Uint8Array.from(data.bytes)),
      { path, revision, point: { x, y, width, height }, bytes: [...bytes(path)] })
    const done = page.getByRole('button', { name: '完成', exact: true })
    async function finish() {
      await done.click()
      await done.waitFor({ state: 'hidden' })
      expect(errors).toEqual([])
    }
    // The sheet is taller than the viewport. The second visible row is not the 12th percentile of the workbook.
    await show(xlsx, .75, .12)
    const formula = page.getByLabel('单元格内容或公式')
    expect(await formula.inputValue()).toBe('41')
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-cell') === 'B2')
    const reference = () => page.evaluate(() => Reflect.get(window, 'currentReference')())
    expect(await reference()).toMatchObject({ kind: 'cell', sourcePath: xlsx, sheet: '报名', range: 'B2' })
    await page.getByLabel('报名!B3', { exact: true }).click({ modifiers: ['Shift'] })
    await page.waitForFunction(() => Reflect.get(window, 'currentReference')()?.range === 'B2:B3')
    expect(await reference()).toMatchObject({ kind: 'cell', sourcePath: xlsx, sheet: '报名', range: 'B2:B3' })
    await page.getByLabel('报名!B2', { exact: true }).click()
    await formula.fill('43')
    await finish()
    expect(inspectOfficeContent(bytes(xlsx), 'xlsx')).toMatchObject({
      sheets: [{ cells: expect.arrayContaining([expect.objectContaining({ cell: 'B2', value: 43 })]) }],
    })
    await show(docx, .1, 72 / 360)
    await page.getByRole('textbox', { name: '第 2 段' }).waitFor()
    expect(await page.evaluate(() => Reflect.get(window, 'focusTarget'))).toMatchObject({ paragraph: 1 })
    expect(await reference()).toMatchObject({ kind: 'office', sourcePath: docx, range: '第 2 段' })
    await page.keyboard.press('End')
    await page.keyboard.insertText(' 43 人')
    await finish()
    expect(inspectOfficeContent(bytes(docx), 'docx')).toMatchObject({ paragraphs: [{ text: '活动简报' }, { text: '现场报名 43 人' }] })
    await show(pptx, 750 / 960, 455 / 540)
    const canvas = page.getByTestId('pptx-edit-surface')
    await canvas.waitFor()
    await page.waitForFunction(() => Reflect.get(window, 'focusTarget')?.shapeIds?.length === 1)
    const inspected = inspectOfficeContent(bytes(pptx), 'pptx')
    if (inspected.format !== 'pptx') throw new Error('未读到演示文稿')
    expect(await page.evaluate(() => Reflect.get(window, 'focusTarget'))).toMatchObject({
      slide: 0, shapeId: inspected.slides[0].shapes.find(item => item.text === '现场入场')!.shapeId,
    })
    expect(await page.getByLabel('幻灯片文字').count()).toBe(0)
    await page.waitForFunction(() => document.activeElement?.getAttribute('contenteditable') === 'true'
      && window.getSelection()?.toString().trim() === '现场入场')
    expect(await reference()).toMatchObject({ kind: 'office', sourcePath: pptx, range: expect.stringContaining('第 1 页 · 对象') })
    await page.getByRole('button', { name: 'AI 修改', exact: true }).click()
    expect(errors).toEqual([])
    const card = page.getByRole('dialog', { name: /AI 修改/ })
    await card.waitFor()
    await page.keyboard.press('Escape')
    await card.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '精细属性', exact: true }).click()
    expect(await page.getByLabel('对象文字', { exact: true }).inputValue()).toBe('现场入场')
    await page.getByRole('button', { name: '快速改字' }).click()
    const text = page.getByRole('textbox', { name: '幻灯片文字' })
    expect(await text.inputValue()).toBe('现场入场')
    await page.frameLocator('[title="原件幻灯片"]').locator('svg').first().waitFor()
    await text.fill('凭票入场')
    await page.getByRole('button', { name: '应用到工程' }).click()
    await page.getByText('修改写入当前工程，保存工程后落盘').waitFor()
    expect(inspectOfficeContent(bytes(pptx), 'pptx')).toMatchObject({
      slides: [{ shapes: expect.arrayContaining([expect.objectContaining({ text: '报名情况' }), expect.objectContaining({ text: '凭票入场' })]) }],
    })
    expect(revision).toBe(6)
    await text.fill('待核对的人工输入')
    await text.dispatchEvent('compositionstart')
    await done.click()
    expect(await text.inputValue()).toBe('待核对的人工输入')
    expect(revision).toBe(6)
    await text.dispatchEvent('compositionend')
    revision++
    await page.evaluate(() => Reflect.get(window, 'externalChange')())
    await done.click()
    await page.getByText(/工程已更新，当前输入已保留/).waitFor()
    expect(await text.inputValue()).toBe('待核对的人工输入')
    expect(revision).toBe(7)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 40000)
