// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openEditor } from '@web-ppt/editor'
import { disposeOpcPackage } from '@web-ppt/edit-core/opc'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { renderOffice } from '../../src/main/workbench/glx/GlxOffice'
import { writeGlxGesture } from '../../src/shared/html/v2/glxGesture'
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
  expect(await frame.locator('#ppt-steps output').innerText()).toBe('0 / 2')
  expect(await state()).not.toMatch(/多少|15 分钟/)
  expect(await button('上一步').isDisabled()).toBe(true)
  await button('下一步').click()
  const opacity = () => frame.locator('svg [data-el]').filter({ hasText: '多少' }).evaluate(node => Number(getComputedStyle(node).opacity))
  await expect.poll(async () => { const value = await opacity(); return value > 0 && value < 1 }).toBe(true)
  await expect.poll(opacity).toBe(1)
  expect(await state()).toContain('多少')
  expect(await state()).not.toContain('15 分钟')
  if (frame.parentFrame()?.parentFrame()) {
    const deck = frame.parentFrame()!
    await deck.getByRole('radio', { name: '第 1 页' }).click()
    await deck.getByRole('radio', { name: '第 2 页' }).click()
    expect(await frame.locator('#ppt-steps output').innerText()).toBe('1 / 2')
    expect(await state()).toContain('多少')
  }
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

it('plays a chosen slide from an HTML click sequence in trial and offline without taking over another placement', async ({ onTestFinished }) => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const { render } = await glxOfficeReader(browser)
  const bytes = await slides()
  const project = modelToProjectData(createCourseFromPptx(bytes, '计时.pptx', { width: 960, height: 540 }).model)
  const [page] = project.deck.pages, [slide] = project.canvas.blocks
  const projection = await projectEmbeddedOffice({ id: slide.path, format: 'pptx', bytes })
  if (projection.inspection.format !== 'pptx') throw Error()
  slide.officeView = { format: 'pptx', slidePart: projection.inspection.slides[1].part }
  slide.frame = { x: 0, y: 100, w: 420, h: 240, z: 1 }
  project.canvas.blocks.push({ ...slide, id: 'copy', frame: { ...slide.frame, x: 430, z: 2 } })
  project.files[page.path] = writeGlxGesture('<body><button id="go">报时</button><span id="note">说明</span></body>', {
    trigger: { kind: 'click' }, selector: '#go', branches: [{ actions: [
      { kind: 'pptStep', target: slide.id, step: 1 },
      { kind: 'pptStep', target: slide.id, step: 2, nextClick: true },
      { kind: 'show', target: '#note', reveal: true, nextClick: true },
    ] }],
  })
  const office = await renderOffice(slide.path, bytes, render, slide.officeView)
  const options = { renderOffice: async () => office, pageId: page.id, mediaUrl: (p: string) => p }
  const html = await renderGlxSource(project, page.path, { ...options, editing: true })
  const ppt = await renderGlxSource(project, slide.path, { ...options, blockId: slide.id })
  const { html: reader } = await compileDelivery(project, options)
  const host = await build({ bundle: true, write: false, platform: 'browser', stdin: { resolveDir: process.cwd(), contents: `
    import {createElement, useState, useLayoutEffect} from 'react'
    import {createRoot} from 'react-dom/client'
    import {useGlxTrial} from './src/renderer/glx/useGlxTrial'
    const root = {current:document.body}
    function Trial() {
      const [active,toggle] = useState(false)
      useGlxTrial({root,active,project:window.project,pageId:window.project.deck.pages[0].id})
      useLayoutEffect(()=>{
        document.querySelector('iframe').contentWindow.postMessage({type:'glx.edit.control',playing:active,editable:!active},'*')
      },[active])
      return createElement('button',{onClick:()=>toggle(!active)},'试运行')
    }
    createRoot(document.querySelector('main')).render(createElement(Trial))
  ` } })
  for (const preview of [true, false]) {
    const view = await browser.newPage({ offline: true, reducedMotion: 'no-preference' })
    view.setDefaultTimeout(4000)
    const errors: string[] = []
    view.on('pageerror', e => errors.push(e.message))
    const trial = () => view.locator('main button').click()
    const trigger = view.frameLocator('iframe').first()
    const target = view.frameLocator('iframe').nth(1)
    const bar = target.locator('#ppt-steps')
    const count = () => bar.locator('output').textContent()
    if (preview) {
      await view.route('https://trial.test/', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
      await view.goto('https://trial.test/')
      await view.evaluate(({ project, html, ppt }) => {
        Reflect.set(window, 'project', project)
        const [page] = project.deck.pages
        for (const block of [undefined, ...project.canvas.blocks]) {
          const holder = document.body.appendChild(document.createElement('div'))
          if (block) holder.dataset.blockId = block.id
          const frame = document.createElement('iframe')
          frame.sandbox.add('allow-scripts')
          frame.className = 'glx-frame'
          frame.title = block?.path ?? page.path
          frame.srcdoc = block ? ppt : html
          holder.append(frame)
        }
      }, { project, html, ppt })
      await bar.waitFor()
      const description = await view.locator('iframe').nth(1).evaluate(frame => new Promise(resolve => {
        const { port1, port2 } = new MessageChannel()
        port1.onmessage = event => resolve(event.data)
        ;(frame as HTMLIFrameElement).contentWindow!.postMessage({ type: 'glx.ppt.describe' }, '*', [port2])
      }))
      expect(description).toMatchObject({ steps: [{ step: 1, label: expect.stringContaining('多少') }, { step: 2 }] })
      await view.addScriptTag({ content: host.outputFiles[0].text })
      await trial()
    } else {
      const folder = await mkdtemp(join(tmpdir(), 'ppt-steps-'))
      onTestFinished(() => rm(folder, { recursive: true, force: true }))
      const file = join(folder, 'reader.html')
      await writeFile(file, reader)
      await view.goto(pathToFileURL(file).href)
    }
    await expect.poll(count).toBe('0 / 2')
    expect(await bar.isVisible()).toBe(false)
    const tap = () => trigger.locator('#go').click()
    const text = () => target.locator('svg [data-el]').evaluateAll(nodes => nodes
      .filter(node => getComputedStyle(node).visibility === 'visible').map(node => node.textContent).join(''))
    expect(await text()).not.toMatch(/多少|15 分钟/)
    await tap()
    await expect.poll(count).toBe('1 / 2')
    await expect.poll(() => target.locator('svg').first().evaluate(svg => svg.getAnimations({ subtree: true }).length)).toBe(0)
    expect(await text()).toContain('多少')
    if (preview) {
      await trial()
      await bar.waitFor()
      expect(await text()).toContain('15 分钟')
      await trial()
      await expect.poll(text).toContain('多少')
    }
    await tap()
    await expect.poll(count).toBe('2 / 2')
    expect(await trigger.locator('#note').isVisible()).toBe(false)
    await tap()
    await trigger.locator('#note').waitFor()
    expect(await text()).toContain('15 分钟')
    expect(await text()).not.toContain('多少')
    expect(await view.frameLocator('iframe').nth(2).getByText('播放步骤').isVisible()).toBe(true)
    expect(errors).toEqual([])
    await view.close()
  }
}, 30000)
