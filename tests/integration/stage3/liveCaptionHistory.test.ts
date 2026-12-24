// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { compileHtml } from '../../../src/core/delivery/html'
import { framePatches, rememberLiveCaption } from '../../../src/renderer/glx/glxLiveFramePatch'
import { getLiveCss, liveField, removeHtmlTextOverride, readHtmlTextOverrides, writeHtmlTextOverrides, writeLiveStyle } from '../../../src/shared/html/liveEdit'
import { liveReactRecord, liveTarget, type LiveTarget } from '../../../src/shared/html/liveTarget'
import { entryStyleChanges } from '../../../src/shared/html/developmentEntryStyles'
import { glxEditorBridgeScript } from '../../../src/shared/html/v2/glxEditorBridge'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { loadAuditHtml, openAuditPreview } from '../../helpers/nativePreviewAudit'

it('同一组件换记录、相邻文字连改与撤销不会串写，冷开 HTML 后改回原文不丢用户输入', async () => {
  const browser = await launchTestChromium()
  try {
    const runtime = await build({ stdin: { resolveDir: process.cwd(), contents:
      "import React from 'react';import {createRoot} from 'react-dom/client';Object.assign(window,{React,createRoot})" },
      bundle: true, platform: 'browser', write: false, define: { 'process.env.NODE_ENV': '"production"' } })
    const html = `<!doctype html><head></head><body><input><main></main><script>
      const root = createRoot(document.querySelector('main'))
      function Panel({entry}) {
        return React.createElement('article', null, React.createElement('em', null, entry.id),
          React.createElement('p', {className:'note'}, 'More'),
          React.createElement('p', {className:'help'}, 'Help'))
      }
      window.openItem = id => root.render(React.createElement(Panel, {entry:{id}}))
      openItem('one')
    </script></body>`
    const running = (source: string) => source.replace('<head>', () => '<head><script>' + runtime.outputFiles[0]!.text + '</script>')
    const page = await browser.newPage()
    page.setDefaultTimeout(3500)
    await loadAuditHtml(page, running(html) + '<script>' + glxEditorBridgeScript() + '</script>', 'glx')
    await page.addScriptTag({ content: `const __name=f=>f;window.address=el=>(${liveTarget.toString()})(el,el.firstChild,(${liveReactRecord.toString()}))` })
    await page.locator('input').fill('draft')
    const address = (selector: string): Promise<LiveTarget> =>
      page.locator(selector).evaluate(el => Reflect.get(window, 'address')(el))
    const state = () => page.evaluate(() => Array.from(document.querySelectorAll('p'), el => el.cloneNode(true).textContent))
    const switchTo = async (id: string) => {
      await page.evaluate(value => Reflect.get(window, 'openItem')(value), id)
      await page.waitForFunction(value => document.querySelector('em')?.cloneNode(true).textContent === value, id)
    }
    const frame = {} as HTMLIFrameElement
    let sequence = 0
    const send = async (before: string, after: string) => {
      const patches = framePatches(before, after, {} as ProjectData, 'main.html', frame)
      expect(patches).toBeDefined()
      expect(framePatches(before, after, {} as ProjectData, 'main.html', frame)).toEqual(patches)
      const ok = await page.evaluate(({ patches, request }) => new Promise<boolean>(resolve => {
        function receive(e: MessageEvent) {
          if (e.data?.type !== 'glx.edit.result' || e.data.request !== request) return
          window.removeEventListener('message', receive)
          resolve(e.data.ok)
        }
        window.addEventListener('message', receive)
        window.postMessage({ type: 'glx.edit.patch', request, revision: request, patches }, '*')
      }), { patches, request: ++sequence })
      expect(ok).toBe(true)
    }
    async function change(before: string, target: LiveTarget, value: string) {
      const field = liveField(before, target)!
      expect(field.override).toBe(true)
      const after = field.replace(value)
      rememberLiveCaption(frame, before, after, target, value, after)
      await send(before, after)
      return after
    }
    const note = await address('.note')
    const first = await change(html, note, 'First')
    // Removing a display override in the source panel has no live hit.
    // The existing frame still owns the unsaved input and current record.
    const removed = removeHtmlTextOverride(first, readHtmlTextOverrides(first)[0]!.id)
    expect(removed).toBe(html)
    const detached = writeHtmlTextOverrides(first, readHtmlTextOverrides(first).map(row => ({ ...row, detached: true })))
    expect(framePatches(first, detached, {} as ProjectData, 'main.html')).toMatchObject([{kind:'caption',before:'First',after:'More'}])
    expect(framePatches(detached, removed, {} as ProjectData, 'main.html')).toEqual([])
    expect(framePatches(first, removed.replace("openItem('one')", "openItem('two')"), {} as ProjectData, 'main.html')).toBeUndefined()
    expect(framePatches(first, removed, {} as ProjectData, 'main.html')).toMatchObject([{kind:'caption',before:'First',after:'More'}])
    const panel = {} as HTMLIFrameElement
    expect(framePatches(first, removed, {} as ProjectData, 'main.html', panel)).toMatchObject([{kind:'caption',before:'First',after:'More'}])
    expect(framePatches(removed, first, {} as ProjectData, 'main.html', panel)).toMatchObject([{kind:'caption',before:'More',after:'First'}])
    // Playwright's locator preview reads textContent, which a real program can
    // use as data. Read only the computed geometry in this interaction.
    const geometry = () => page.evaluate(() => {
      const css = getComputedStyle(document.querySelector('.note')!)
      return [css.translate, css.rotate]
    })
    const styled = writeLiveStyle(first, note, { color: 'red', translate: '11px 7px', rotate: '17deg' })
    await send(first, styled)
    expect(await geometry()).toEqual(['11px 7px', '17deg'])
    const second = await change(styled, await address('.help'), 'Second')
    expect(await state()).toEqual(['First', 'Second'])
    await switchTo('two')
    expect(await state()).toEqual(['More', 'Help'])
    expect(await geometry()).toEqual(['none', 'none'])
    await send(second, styled)
    await switchTo('one')
    expect(await state()).toEqual(['First', 'Help'])
    expect(await geometry()).toEqual(['11px 7px', '17deg'])
    await send(styled, first)
    expect(await geometry()).toEqual(['none', 'none'])
    await send(first, html)
    expect(await state()).toEqual(['More', 'Help'])
    await send(html, first)
    expect(await state()).toEqual(['First', 'Help'])
    expect(await page.locator('input').inputValue()).toBe('draft')

    const preview = await openAuditPreview(page, running(styled))
    await page.locator('input').fill('cold')
    expect(await geometry()).toEqual(['11px 7px', '17deg'])
    await switchTo('two')
    expect(await state()).toEqual(['More', 'Help'])
    expect(await geometry()).toEqual(['none', 'none'])
    await switchTo('one')
    expect(await state()).toEqual(['First', 'Help'])
    await preview.send({ type: 'html-preview.patch', handle: 'text', kind: 'text', expected: 'First', value: 'More',
      live: { selector: note.selector, index: note.index, guard: note.guard, restore: true } })
    await expect.poll(state).toEqual(['More', 'Help'])
    expect(await geometry()).toEqual(['11px 7px', '17deg'])
    await switchTo('two')
    await switchTo('one')
    expect(await state()).toEqual(['More', 'Help'])
    expect(await page.locator('input').inputValue()).toBe('cold')
    expect(preview.events.some(e => e.event === 'html-preview.patch-result' && !e.ok)).toBe(false)
  } finally { await browser.close() }
}, 15000)

it('在同一 DOM 的不同页分别位移旋转，改相邻文字或恢复其中一页不影响另一页', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const html = '<!doctype html><head></head><body><main><article><b>Intro</b><p>Same</p><p>Same</p></article>' +
      '<article><b>Outro</b></article></main><footer><span id="position">1 / 2</span></footer></body>'
    const preview = await openAuditPreview(page, html)
    await page.addScriptTag({ content: `const __name=f=>f;window.box=el=>(${liveTarget.toString()})(el,null,()=>undefined)` })
    const box = page.locator('p').first()
    const target = (): Promise<LiveTarget> => box.evaluate(el => Reflect.get(window, 'box')(el))
    const show = (n: number) => page.locator('#position').evaluate((el, n) => { el.textContent = n + ' / 2' }, n)
    const geometry = () => page.locator('p').evaluateAll(es => es.map(el => [getComputedStyle(el).translate, getComputedStyle(el).rotate]))
    const change = (a: string, b: string) => preview.send({ type: 'html-preview.styles', styles: [], inline: entryStyleChanges(a, b) })
    const one = await target()
    expect(one.guard).toEqual({ view: { selector: '#position', text: '1 / 2' } })
    const first = writeLiveStyle(html, one, { translate: '7px 3px' })
    await change(html, first)
    const none = ['none', 'none']
    await expect.poll(geometry).toEqual([['7px 3px', 'none'], none])
    await page.locator('b').first().evaluate(el => { el.textContent = 'Edited' })
    expect(await geometry()).toEqual([['7px 3px', 'none'], none])
    await show(2)
    expect(await geometry()).toEqual([none, none])
    const two = await target()
    const both = writeLiveStyle(first, two, { rotate: '-18deg' })
    await change(first, both)
    await expect.poll(geometry).toEqual([['none', '-18deg'], none])
    await loadAuditHtml(page, await compileHtml(both), 'cold-moves')
    expect(await geometry()).toEqual([['7px 3px', 'none'], none])
    await show(2)
    expect(await geometry()).toEqual([['none', '-18deg'], none])
    expect(writeLiveStyle(both, two, { rotate: null })).toBe(first)
    expect(writeLiveStyle(first, one, { translate: null })).toBe(html)
  } finally { await browser.close() }
}, 15000)

it('在运行中的子文档连续移动和旋转，保留现场，子文档重挂后撤销仍只影响该子文档', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const child = '<head></head><body><input><h2>Same</h2><footer><span id="n">2 / 5</span></footer></body>'
    const preview = await openAuditPreview(page, '<!doctype html><body><h2>Same</h2><iframe id="slide" srcdoc="' +
      child.replaceAll('"', '&quot;') + '"></iframe></body>')
    const sheet = page.frameLocator('#slide')
    const address = { selector: 'h2', guard: { view: { selector: '#n', text: '2 / 5' } } }
    const moved = writeLiveStyle(child, address, { translate: '16px 9px' })
    const rotated = writeLiveStyle(moved, address, { rotate: '30deg' })
    const send = (a: string, b: string) => preview.send({ type: 'html-preview.patch',
      kind: 'text', handle: 'item', expected: 'Same', value: 'Same',
      liveStyle: { frame: '/id:slide', expected: getLiveCss(a), css: getLiveCss(b) } })
    const state = () => sheet.locator('h2').evaluate(el => [getComputedStyle(el).translate, getComputedStyle(el).rotate])
    await sheet.locator('input').fill('still here')
    await send(child, moved)
    await send(moved, rotated)
    await expect.poll(state).toEqual(['16px 9px', '30deg'])
    expect(await sheet.locator('input').inputValue()).toEqual('still here')
    expect(await page.locator('h2').evaluate(el => getComputedStyle(el).translate)).toBe('none')
    await page.locator('#slide').evaluate(el => { const frame = el as HTMLIFrameElement; frame.srcdoc = frame.srcdoc })
    await expect.poll(() => sheet.locator('input').inputValue()).toBe('')
    await expect.poll(state).toEqual(['16px 9px', '30deg'])
    await send(rotated, moved)
    await expect.poll(state).toEqual(['16px 9px', 'none'])
    await send(moved, child)
    await expect.poll(state).toEqual(['none', 'none'])
  } finally { await browser.close() }
}, 15000)
