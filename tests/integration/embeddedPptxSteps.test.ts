// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openEditor } from '@web-ppt/editor'
import { disposeOpcPackage } from '@web-ppt/edit-core/opc'
import type { Page } from 'playwright'
import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { createCourseFromPptx } from '../../src/main/workbench/pptxImport/pptxCourseCreation'
import { serializePptxCanvas } from '../../src/renderer/documentFiles/office/serializePptxCanvas'
import { glxOfficeReader } from '../fixtures/glxOfficeReader'
import { launchTestChromium } from '../helpers/launchTestChromium'

async function slides() {
  const ppt = new PptxGenJS()
  const slide = ppt.addSlide()
  slide.addNotes('内部讲解顺序')
  slide.background = { color: 'F6F3E9' }
  const box = { x: 1, y: 2, w: 8, h: 1, fontSize: 31, color: '157163', bold: true }
  slide.addText('一刻钟有多少分钟？', box)
  slide.addText('一刻钟有 15 分钟', box)
  slide.addText('60 ÷ 4 = 15', { ...box, y: 3, fontSize: 25, color: '334155' })
  slide.addText('时间换算', { ...box, y: .6, fontSize: 18, color: '855037' })
  ppt.addSlide().addText('下一页保密', box)
  const original = await ppt.write({ outputType: 'uint8array' }) as Uint8Array
  const session = await openEditor(original)
  try {
    const editor = session.editor, [slideId, second] = editor.doc.slideOrder
    const [question, answer, calculation] = editor.doc.slides[slideId].children
    editor.exec({ type: 'SetLink', id: question, target: { kind: 'slide', slideId: second } })
    editor.exec({ type: 'SetAnimations', slideId, steps: [
      { target: question, kind: 'entrance', effect: 'fade', trigger: 'click', durationMs: 800, delayMs: 0 },
      { target: question, kind: 'exit', effect: 'fade', trigger: 'click', durationMs: 250, delayMs: 0 },
      { target: answer, kind: 'entrance', effect: 'wipe', dir: 'r', trigger: 'afterPrev', durationMs: 500, delayMs: 0 },
      { target: calculation, kind: 'entrance', effect: 'appear', trigger: 'withPrev', durationMs: 250, delayMs: 100 },
    ] })
    editor.exec({ type: 'MoveSlide', id: second, at: { after: null } })
    const result = await serializePptxCanvas(editor.doc)
    try { return result.bytes }
    finally { if (result.package !== editor.doc.package) disposeOpcPackage(result.package) }
  } finally { session.dispose() }
}

async function checkSteps(page: Page, screenshot: (name: string) => Promise<void>) {
  const bar = async () => (await Promise.all(page.frames().map(async frame =>
    await frame.getByRole('button', { name: '播放步骤' }).count() ? frame : undefined))).find(Boolean)
  await expect.poll(bar, { timeout: 8000 }).toBeTruthy()
  const frame = (await bar())!
  const button = (name: string) => frame.getByRole('button', { name, exact: true })
  const state = () => frame.locator('svg [data-el]').evaluateAll(nodes => nodes
    .filter(node => getComputedStyle(node).visibility === 'visible').map(node => node.textContent).join(''))
  const final = await state()
  expect(final).toContain('15 分钟')
  expect(final).not.toContain('多少')
  await button('播放步骤').click()
  const opacity = () => frame.locator('svg [data-el]').filter({ hasText: '多少' }).evaluate(node => Number(getComputedStyle(node).opacity))
  await expect.poll(async () => { const value = await opacity(); return value > 0 && value < 1 }).toBe(true)
  await expect.poll(opacity).toBe(1)
  expect(await state()).toContain('多少')
  expect(await state()).not.toContain('15 分钟')
  await screenshot('提问')
  await page.emulateMedia({ media: 'print' })
  expect(await state()).toBe(final)
  expect(await button('下一步').isVisible()).toBe(false)
  await page.emulateMedia({ media: 'screen' })
  await button('下一步').click()
  await expect.poll(state).toBe(final)
  await expect.poll(() => frame.locator('svg [data-el]').evaluateAll(nodes => nodes.flatMap(node => node.getAnimations()).length)).toBe(0)
  await screenshot('解答')
  await button('上一步').click()
  expect(await state()).toContain('多少')
  await button('上一步').click()
  expect(await state()).not.toMatch(/多少|15 分钟/)
  await button('下一步').click()
  await button('结束').click()
  expect(await state()).toBe(final)
  expect(await button('播放步骤').isVisible()).toBe(true)
}

it('plays an edited PPTX by shape on the selected page after reorder, save, reopen and offline publication', async ({ onTestFinished }) => {
  const evidence = process.env.GLX_PPTX_STEP_EVIDENCE
  const folder = evidence ?? await mkdtemp(join(tmpdir(), 'office-steps-'))
  if (evidence) await mkdir(folder, { recursive: true })
  else onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const { render, renderOffice } = await glxOfficeReader(browser)
  const bytes = await slides()
  const { model, suggestedName } = createCourseFromPptx(bytes, '时间换算.pptx', { width: 1280, height: 720 })
  const file = join(folder, suggestedName)
  await writeFile(file, await createGlxBytes(model))
  const project = modelToProjectData(await readGlxModel(file))
  const { path } = project.canvas.blocks[0]
  const before = await projectEmbeddedOffice({ id: path, format: 'pptx', bytes })
  if (before.inspection.format !== 'pptx') throw Error()
  const slidePart = before.inspection.slides[1].part
  const original = project.files[path] as Uint8Array
  const reread = await projectEmbeddedOffice({ id: path, format: 'pptx', bytes: original })
  expect(reread.inspection).toMatchObject({ slides: [{}, { part: slidePart, notes: expect.stringContaining('内部讲解顺序') }] })
  if (evidence) await writeFile(join(folder, '取出原件.pptx'), original)
  // A standalone projection only exposes the selected slide. The GLX reader publishes the complete deck.
  const single = await render(reread, { assetId: path, format: 'pptx', slidePart })
  expect(single).not.toMatch(/下一页保密|data-slide=/)
  const { html: reader } = await compileDelivery(project, { renderOffice })
  const pages = { 单页: single, 离线: reader }
  for (const [name, html] of Object.entries(pages)) {
    expect(html).not.toContain(path)
    expect(html).not.toMatch(/内部讲解顺序|officeView|officeVersion|ppt\/slides|blob:|application\/vnd.openxmlformats/)
    const file = join(folder, name + '.html')
    await writeFile(file, html)
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 720 } })
    const failures: string[] = []
    page.on('pageerror', e => failures.push(e.message))
    page.on('request', req => { if (/^https?:/.test(req.url())) failures.push(req.url()) })
    await page.goto(pathToFileURL(file).href)
    if (name === '离线') {
      const deck = page.frameLocator('[data-block="slides"] iframe')
      expect(await deck.frameLocator('#view-0').locator('svg').first().textContent()).toContain('下一页保密')
      await deck.getByRole('radio', { name: '第 2 页' }).click()
      expect(await deck.locator('#view-1').isVisible()).toBe(true)
    }
    await checkSteps(page, async state => { if (evidence) await page.screenshot({ path: join(folder, name + state + '.png') }) })
    expect(failures).toEqual([])
    await page.close()
  }
}, 45000)
