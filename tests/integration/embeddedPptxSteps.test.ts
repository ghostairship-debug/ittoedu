// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openEditor } from '@web-ppt/editor'
import { disposeOpcPackage } from '@web-ppt/edit-core/opc'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { chromium, type Page } from 'playwright'
import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedOfficeSource, planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { buildComponentSingleHtml, buildCompiledSingleHtml } from '../../src/core/publish/componentPlatform/buildSingleHtml'
import { compileCoursePlayback } from '../../src/core/publish/componentPlatform/compileCoursePlayback'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { serializePptxCanvas } from '../../src/renderer/documentFiles/office/serializePptxCanvas'
import { renderCompiledBuiltin } from '../../src/renderer/export/componentPlatform/renderCompiledBuiltin'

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

async function bundle(contents: string, globalName: string) {
  const result = await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true, format: 'iife',
    globalName, write: false, platform: 'browser', loader: { '.css': 'empty' }, logLevel: 'silent' })
  return result.outputFiles[0]!.text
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
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  onTestFinished(() => browser.close())
  const preview = await browser.newPage({ offline: true })
  await preview.addScriptTag({ content: await bundle('export { buildEmbeddedOfficeHtml } from "./src/renderer/composition/officePreview"', 'office') })
  const render: OfficeRenderer = (snapshot, view) => preview.evaluate(async ({ bytes, inspection, view }) =>
    Reflect.get(window, 'office').buildEmbeddedOfficeHtml({ bytes: Uint8Array.from(bytes), inspection }, view),
  { bytes: [...snapshot.bytes], inspection: snapshot.inspection, view })
  const bytes = await slides()
  const snapshot = await projectEmbeddedOffice({ id: 'deck', format: 'pptx', bytes })
  if (snapshot.inspection.format !== 'pptx') throw Error()
  const slide = snapshot.inspection.slides[1]
  const blank = { kind: 'course-v10' as const, project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } }
  const { edits, instanceId } = await planOfficeInsertion(blank, blank.project.rootIds[0],
    { range: { format: 'pptx', slidePart: slide.part }, width: 1000 }, snapshot, render)
  const driver = new CourseV10Driver()
  const saved = driver.serialize(driver.apply(blank, captureComponentOperation(blank.project, edits)))
  const course = driver.load(saved)
  if (course.kind !== 'course-v10') throw Error()
  const original = embeddedOfficeSource(course, instanceId)
  const reread = await projectEmbeddedOffice(original)
  expect(reread.inspection).toMatchObject({ slides: [{}, { part: slide.part, notes: expect.stringContaining('内部讲解顺序') }] })
  const { payload } = await buildPublishedCourseV4({ project: course.project, assetBytes: course.resources.assets }, { singleHtmlMode: 'offline-portable' })
  expect(payload.assets).toEqual({})
  expect(JSON.stringify(payload)).not.toMatch(/内部讲解顺序|下一页保密|officeView|officeVersion|ppt\/slides|blob:|data-slide=/)
  const dom = new JSDOM('<!doctype html><body></body>')
  onTestFinished(() => dom.window.close())
  const document = dom.window.document
  const artifact = await compileCoursePlayback(payload, { document, renderBuiltin: (instance, key, project) =>
    renderCompiledBuiltin(instance, key, project, document) })
  const pages = {
    内嵌: buildComponentSingleHtml(payload, await bundle('export * from "./src/player/componentPlatform/entry"', 'CoursewarePlayer')),
    离线: buildCompiledSingleHtml(artifact, await bundle('export {mountCompiledCourse} from "./src/player/componentPlatform/compiledPlayer"', 'CoursewareCompiledPlayer')),
  }
  if (evidence) {
    await writeFile(join(folder, '时间换算.glx'), saved)
    await writeFile(join(folder, '取出原件.pptx'), original.bytes)
  }
  for (const [name, html] of Object.entries(pages)) {
    const file = join(folder, name + '.html')
    await writeFile(file, html)
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 720 } })
    const failures: string[] = []
    page.on('pageerror', e => failures.push(e.message))
    page.on('request', req => { if (/^https?:/.test(req.url())) failures.push(req.url()) })
    await page.goto(pathToFileURL(file).href)
    await checkSteps(page, async state => { if (evidence) await page.screenshot({ path: join(folder, name + state + '.png') }) })
    expect(failures).toEqual([])
    await page.close()
  }
}, 45000)
