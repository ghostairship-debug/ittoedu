// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyOfficeContent, inspectOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'

const harness = `
  import { createRoot } from 'react-dom/client'
  import { GlxBindingsDialog } from './src/renderer/glx/GlxBindingsDialog'
  const root = createRoot(document.getElementById('root'))
  async function change(request) {
    const { data, project } = await window.operate(request)
    show(project)
    return data
  }
  function show(project) {
    root.render(<GlxBindingsDialog project={project} onClose={()=>root.render(null)}
      inspect={input=>window.operate({type:'office',action:'office.inspect',input}).then(result=>result.data)}
      edit={(input,baseRevision)=>change({type:'office',action:'office.edit',input,baseRevision})}
      onBindings={(bindings,changeText)=>change({type:'bindings',bindings,change:changeText})}
      onEdit={operations=>change({type:'project',operations})} />)
  }
  window.show = show
`

it('binds visible fields and previews an Excel range, open cells and a trial in the live project dialog', async () => {
  const [book, word, deck] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: '报名', rows: [[18, 23, { formula: 'SUM(A1:B1)' }]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', text: '本场 40 人' }, { type: 'table', rows: [['甲', '乙']] },
    ] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: '简报' }] }),
  ])
  const bundle = await build({ stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const dir = await mkdtemp(join(tmpdir(), 'glx-links-'))
  const host = new DocumentHostService(join(dir, 'host'))
  const browser = await launchTestChromium()
  try {
    const { documentId, epoch } = await host.createGlx(createGlxModel({ title: '报名', files: {
      'data.xlsx': book.bytes, 'note.docx': word.bytes, 'screen.pptx': deck.bytes,
      'index.html': Buffer.from('<div id="total">待更新</div>'),
    } }))
    const owner = host.registry.get(documentId)
    const current = () => modelToProjectData(owner.read().model)
    const project = () => {
      const data = current()
      return { ...data, files: Object.fromEntries(Object.entries(data.files).map(([p, bytes]) => [p, typeof bytes === 'string' ? bytes : null])) }
    }
    const page = await browser.newPage({ offline: true, viewport: { width: 1140, height: 780 } })
    page.setDefaultTimeout(6000)
    const errors: string[] = []
    page.on('pageerror', cause => errors.push(cause.message))
    await page.exposeFunction('operate', async (request: { type: string; action?: string }) => {
      const data = await operateGlx(host, undefined!, { documentId, epoch, baseRevision: owner.readIdentity().revision, ...request })
      return { data: request.type === 'office' ? data : undefined, project: request.action === 'office.inspect' ? undefined : project() }
    })
    await page.setContent('<!doctype html><meta charset="utf-8"><div id="root"></div>')
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
    }
    await page.evaluate(data => Reflect.get(window, 'show')(data), project())
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
    const label = (text: string) => page.getByLabel(text, { exact: true })
    const apply = async (name: string) => {
      const before = owner.readIdentity().revision
      await button(name).click()
      await expect.poll(() => owner.readIdentity().revision, { timeout: 5000 }).toBe(before + 1)
      await page.getByRole('status').waitFor()
    }
    const address = label('来源单元格或区域')
    await label('目标原件').selectOption('note.docx')
    await address.fill('C1')
    await page.locator('.glx-bind-preview strong').filter({ hasText: /^41$/ }).waitFor()
    const box = page.locator('textarea')
    expect(await box.inputValue()).toBe('本场 40 人')
    // Drag across just the digits. Read-only caret keys and whether a double-
    // click includes the following space vary between operating systems.
    await box.scrollIntoViewIfNeeded()
    const range = await box.evaluate((el: HTMLTextAreaElement) => {
      const style = getComputedStyle(el), rect = el.getBoundingClientRect()
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.font = style.font
      const prefix = el.value.slice(0, el.value.indexOf('40'))
      const left = rect.left + el.clientLeft + parseFloat(style.paddingLeft)
      return { start: left + ctx.measureText(prefix).width, end: left + ctx.measureText(prefix + '40').width,
        y: rect.top + el.clientTop + parseFloat(style.paddingTop) + parseFloat(style.fontSize) / 2 }
    })
    await page.mouse.move(range.start, range.y)
    await page.mouse.down()
    await page.mouse.move(range.end, range.y, { steps: 5 })
    await page.mouse.up()
    expect(await box.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('40')
    await page.locator('.glx-bind-preview span').filter({ hasText: /^40$/ }).waitFor()
    await apply('建立联动')
    await address.fill('A1:B1')
    await button('预览区域').click()
    await page.locator('[aria-busy="false"]').waitFor()
    expect(await page.locator('body').innerText()).toContain('甲 → 18')
    await apply('建立联动')
    await label('来源原件').selectOption('note.docx')
    await label('来源文字').locator('option').first().waitFor({ state: 'attached' })
    await apply('建立联动')
    const slides = inspectOfficeContent(current().files['screen.pptx'] as Uint8Array, 'pptx')
    expect(slides.format === 'pptx' && slides.slides[0].shapes.some(s => s.text === '本场 41 人')).toBe(true)
    await label('目标原件').selectOption('index.html')
    await address.fill('C1')
    await apply('建立联动')
    expect(current().files['index.html']).toBe('<div id="total">41</div>')
    await button(/index\.html/).click()
    await address.fill('A1')
    await apply('保存修改')
    expect(current().files['index.html']).toBe('<div id="total">18</div>')
    await button(/index\.html/).click()
    await apply('断开并保留文字')
    expect(current().bindings.links).toHaveLength(4)
    expect(current().files['index.html']).toBe('<div id="total">18</div>')
    expect(current().bindings.publicCells).toBeUndefined()
    await button('公开单元格').click()
    await label('公开范围').fill('B1:C1')
    await apply('开放所选格')
    expect(current().bindings.publicCells).toEqual([{ path: 'data.xlsx', sheet: '报名', cells: ['B1', 'C1'] }])
    await button('离线试算').click()
    await label('数字输入格').fill('A1')
    await label('结果单元格').fill('C1')
    await label('试算值').fill('2')
    await button('试算一次').click()
    await page.getByText('41 → 25', { exact: false }).waitFor()
    await apply('保存试算')
    expect(current().bindings.trials?.[0]).toMatchObject({ path: 'data.xlsx', sheet: '报名', input: 'A1', outputs: ['C1'] })
    const original = inspectOfficeContent(current().files['data.xlsx'] as Uint8Array, 'xlsx')
    expect(original.format === 'xlsx' && original.sheets[0].cells.find(c => c.cell === 'A1')?.value).toBe(18)
    expect(errors).toEqual([])
  } finally {
    await browser.close()
    await closeTestDocuments(host)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 50000)
