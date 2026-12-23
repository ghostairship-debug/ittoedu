// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { FormulaSources } from '../../../src/renderer/glx/GlxBindingsObservation'
import { officePreviewPage, pptxReadingField } from '../../../src/renderer/glx/glxOfficeReading'
import type { Worksheet } from '../../../src/shared/workbench/xlsxProductivity'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { publicReadings } from '../../../src/core/delivery/workbook'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyOfficeContent, inspectOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { glxOfficeSession, roster } from '../../helpers/glxOfficeSession'

const harness = `
  import { createRoot } from 'react-dom/client'
  import { GlxBindingsDialog } from './src/renderer/glx/GlxBindingsDialog'
  import { searchIndex } from './src/renderer/glx/glxSearchIndex'
  const root = createRoot(document.getElementById('root'))
  let seed, sequence = 0
  async function change(request) {
    const { data, project } = await window.operate(request)
    show(project)
    return data
  }
  function show(project) {
    root.render(<GlxBindingsDialog key={sequence} project={project} seed={seed} onClose={()=>root.render(null)}
      onLocate={(path,point)=>window.located={path,point}}
      inspect={input=>window.operate({type:'office',action:'office.inspect',input}).then(result=>result.data)}
      edit={(input,baseRevision)=>change({type:'office',action:'office.edit',input,baseRevision})}
      onBindings={(bindings,changeText)=>change({type:'bindings',bindings,change:changeText})}
      onEdit={operations=>change({type:'project',operations})} />)
  }
  window.show = (project,selection)=>{seed=selection; sequence++; show(project)}
  window.findFixed = project => searchIndex(project, false, [], 0).entries.find(entry=>entry.binding?.mode==='publicCells')
`

it('keeps a visible blank formula and its precedent available, without showing hidden rows', () => {
  const sheet = { name: '报名', cells: [{ cell: 'A1', value: 0 },
    { cell: 'B2', display: '', formula: 'IF(A1=0,"",A1)' }] } as Worksheet
  const render = () => renderToStaticMarkup(createElement(FormulaSources, { sheet, sheets: [sheet], address: 'B2' }))
  expect(render()).toContain('公式 =IF(A1=0')
  expect(render()).toContain('报名!A1')
  sheet.hiddenRows = [2]
  expect(render()).toBe('')
})

it('requires the identified table cell and slide before opening a PPT reading', async () => {
  const path = 'screen.pptx'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'pptx',
    slides: [{ title: '第一页', table: { rows: [['42', '待填']] } }, { title: '第二页' }] })
  const scope = await glxOfficeSession({ [path]: bytes, 'book.xlsx': await roster() })
  const bound = await scope.bind(path, '待填', { path: 'book.xlsx', sheet: '原表', cell: 'B2', mode: 'live' })
  const { inspection } = await scope.read(path)
  const links = await scope.links(path)
  if (inspection?.format !== 'pptx') throw Error('简报原件未加载')
  const slide = inspection.slides[0]
  const hit = { x: 0, y: 0, part: slide.part, shapeId: slide.shapes.find(s => s.kind === 'table')!.shapeId }
  expect(pptxReadingField(inspection, links, hit)).toBeUndefined()
  expect(pptxReadingField(inspection, links, { ...hit, cell: 'A1' })).toBeUndefined()
  expect(pptxReadingField(inspection, links, { ...hit, cell: 'B1', part: inspection.slides[1].part })).toBeUndefined()
  expect(pptxReadingField(inspection, links, { ...hit, cell: 'B1' })).toBe(bound.id)
  const reading = { ...hit, cell: 'B1', part: undefined }
  for (const raw of [undefined, '', ' ']) {
    expect(pptxReadingField(inspection, links, { ...reading, page: officePreviewPage(raw) })).toBeUndefined()
  }
  expect(pptxReadingField(inspection, links, { ...reading, page: officePreviewPage('0') })).toBe(bound.id)
  expect(pptxReadingField({ ...inspection, slides: [slide] }, links, reading)).toBe(bound.id)
})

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
      'result.html': Buffer.from('<p>同一位置</p><b>同一位置</b>'),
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
    const inspected: string[] = []
    await page.exposeFunction('operate', async (request: { type: string; action?: string; input?: { path: string } }) => {
      if (request.action === 'office.inspect' && request.input) inspected.push(request.input.path)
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
    const inputs = page.getByLabel('公式引用的单元格')
    expect(await inputs.locator('button').allInnerTexts()).toEqual([expect.stringContaining('A1'), expect.stringContaining('B1')])
    await inputs.locator('button').last().click()
    expect(await page.evaluate(() => Reflect.get(window, 'located'))).toEqual({
      path: 'data.xlsx', point: { x: 0, y: 0, sheet: '报名', cell: 'B1' },
    })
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
    if (slides.format !== 'pptx') throw Error('简报原件未加载')
    const slide = slides.slides[0]
    const shapeId = slide.shapes.find(s => s.text === '本场 41 人')!.shapeId
    const showTarget = async (shapeId?: string) => page.evaluate(([data, seed]) => Reflect.get(window, 'show')(data, seed),
      [project(), { targetPath: 'screen.pptx', officePoint: shapeId && { x: 0, y: 0, part: slide.part, shapeId } }])
    await showTarget()
    await button('显示全部联动').waitFor()
    expect(await page.locator('aside button').allInnerTexts()).toEqual([
      '新建联动', expect.stringContaining('screen.pptx'), '显示全部联动',
    ])
    await showTarget(shapeId)
    await label('来源文字').locator('option').first().waitFor({ state: 'attached' })
    expect(await label('来源原件').inputValue()).toBe('note.docx')
    await button('新建联动').click()
    expect(await label('目标原件').inputValue()).toBe('screen.pptx')
    await label('目标原件').selectOption('index.html')
    await address.fill('C1')
    await apply('建立联动')
    expect(current().files['index.html']).toBe('<div id="total">41</div>')
    await page.evaluate(data => Reflect.get(window, 'show')(data, { targetPath: 'index.html', targetField: 'total' }), project())
    await button('定位原格').click()
    expect(await page.evaluate(() => Reflect.get(window, 'located'))).toEqual({
      path: 'data.xlsx', point: { x: 0, y: 0, sheet: '报名', cell: 'C1' },
    })
    await button(/经 note\.docx → screen\.pptx/).waitFor()
    await address.fill('A1')
    await label('前缀').fill('本场 ')
    await label('后缀或单位').fill(' 人')
    await apply('保存修改')
    expect(current().files['index.html']).toBe('<div id="total">本场 18 人</div>')
    await page.evaluate(data => Reflect.get(window, 'show')(data, { sourcePath: 'data.xlsx', sheet: '报名', range: 'A1' }), project())
    await button('A1 → index.html · total').click()
    expect(await label('前缀').inputValue()).toBe('本场 ')
    await apply('断开并保留文字')
    expect(current().bindings.links).toHaveLength(4)
    expect(current().files['index.html']).toBe('<div id="total">本场 18 人</div>')
    expect(current().bindings.publicCells).toBeUndefined()
    await button('公开单元格').click()
    await label('公开范围').fill('B1:C1')
    await apply('开放所选格')
    expect(current().bindings.publicCells).toEqual([{ path: 'data.xlsx', sheet: '报名', cells: ['B1', 'C1'] }])
    await button('离线试算').click()
    await label('数字输入格').fill('A1')
    await label('结果单元格').fill('C1')
    await label('最小整数').fill('0')
    await label('最大整数').fill('2')
    await label('开场值').fill('0')
    await label('哪些网页可以读取').selectOption('some')
    await page.getByRole('checkbox', { name: 'index.html' }).check()
    await label('试算值').fill('2')
    await button('试算一次').click()
    await page.getByText('41 → 25', { exact: false }).waitFor()
    await label('试算值').fill('')
    expect(await page.getByText('41 → 25', { exact: false }).count()).toBe(0)
    await button('试算一次').click()
    await page.getByText('试算值须为区间内的整数。').waitFor()
    await label('试算值').fill('0')
    await button('试算一次').click()
    await page.getByText('41 → 23', { exact: false }).waitFor()
    await button('恢复实报').click()
    await page.getByText('实报 · A1 = 18').waitFor()
    await apply('保存试算')
    expect(current().bindings.trials?.[0]).toMatchObject({ path: 'data.xlsx', sheet: '报名', input: 'A1',
      initial: 0, pages: ['index.html'], outputs: ['C1'] })
    await button(/A1 → C1/).click()
    await apply('断开并保留试算序列')
    expect(current().bindings.trials?.[0].frozen?.columns.C1).toEqual([23, 24, 25])
    await button(/A1 → C1/).click()
    await apply('重新跟随原表')
    expect(current().bindings.trials?.[0].frozen).toBeUndefined()
    await page.evaluate(data => Reflect.get(window, 'show')(data, { sourcePath: 'data.xlsx', sheet: '报名', range: 'B1' }), project())
    await label('目标原件').selectOption('result.html')
    await label('目标字段').selectOption({ index: 1 })
    await apply('建立联动')
    expect(current().files['result.html']).toMatch(/^<p>同一位置<\/p><b id="reading-[^"]+">23<\/b>$/)
    const copy = { path: 'copied/data.xlsx', sheet: '原表', pages: ['index.html'] }
    await operateGlx(host, undefined!, { type: 'bindings', documentId, epoch, baseRevision: owner.readIdentity().revision,
      bindings: { links: current().bindings.links, publicCells: [
        { ...copy, cells: ['B4'], aliases: { B4: 'A7' }, frozen: { B4: 0 } },
        { ...copy, cells: ['D4'], frozen: { D4: false } },
      ], trials: [{ ...copy, id: 'fixed-trial', input: 'D4', minimum: 0, maximum: 1, outputs: ['E4'],
        frozen: { cells: {}, columns: { E4: [1, 2] } } }] } })
    const fixed = await page.evaluate(data => Reflect.get(window, 'findFixed')(data), project())
    expect(fixed.value).toContain('A7 = 0')
    expect(fixed.uses[0].pageId).toBe('start')
    await page.evaluate(([data, seed]) => Reflect.get(window, 'show')(data, seed), [project(), fixed.binding])
    await page.getByText('A7 = 0', { exact: true }).waitFor()
    expect(await page.getByRole('alert').count()).toBe(0)
    await button('连接工作簿').click()
    await label('公开范围').fill('A1')
    await apply('确认连接')
    expect(current().bindings.publicCells?.[0]).toMatchObject({
      path: 'data.xlsx', sheet: '报名', cells: ['A1'], sheetAlias: '原表', aliases: { A1: 'A7' }, pages: ['index.html'],
    })
    expect(current().bindings.publicCells?.[0].frozen).toBeUndefined()
    const [readings, split] = publicReadings(current(), 'index.html')
    expect(split).toBeUndefined()
    expect(readings.trial?.frozen?.columns.E4).toEqual([1, 2])
    await button(/已固定.*D4/).click()
    await page.getByText('D4 = false', { exact: true }).waitFor()
    await apply('移除固定读数')
    expect(current().bindings.publicCells).toHaveLength(1)
    expect(inspected).not.toContain(copy.path)
    const original = inspectOfficeContent(current().files['data.xlsx'] as Uint8Array, 'xlsx')
    expect(original.format === 'xlsx' && original.sheets[0].cells.find(c => c.cell === 'A1')?.value).toBe(18)
    expect(errors).toEqual([])
  } finally {
    await browser.close()
    await closeTestDocuments(host)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 50000)
