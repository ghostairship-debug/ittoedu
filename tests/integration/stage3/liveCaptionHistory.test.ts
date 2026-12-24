// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { framePatches, rememberLiveCaption } from '../../../src/renderer/glx/glxLiveFramePatch'
import { liveField, writeLiveStyle } from '../../../src/shared/html/liveEdit'
import { liveReactRecord, liveTarget, type LiveTarget } from '../../../src/shared/html/liveTarget'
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
    const styled = writeLiveStyle(first, note, { color: 'red' })
    await send(first, styled)
    const second = await change(styled, await address('.help'), 'Second')
    expect(await state()).toEqual(['First', 'Second'])
    await switchTo('two')
    expect(await state()).toEqual(['More', 'Help'])
    await send(second, styled)
    await switchTo('one')
    expect(await state()).toEqual(['First', 'Help'])
    await send(styled, first)
    await send(first, html)
    expect(await state()).toEqual(['More', 'Help'])
    await send(html, first)
    expect(await state()).toEqual(['First', 'Help'])
    expect(await page.locator('input').inputValue()).toBe('draft')

    const preview = await openAuditPreview(page, running(first))
    await page.locator('input').fill('cold')
    await switchTo('two')
    expect(await state()).toEqual(['More', 'Help'])
    await switchTo('one')
    expect(await state()).toEqual(['First', 'Help'])
    await preview.send({ type: 'html-preview.patch', handle: 'text', kind: 'text', expected: 'First', value: 'More',
      live: { selector: note.selector, index: note.index, guard: note.guard, restore: true } })
    await expect.poll(state).toEqual(['More', 'Help'])
    await switchTo('two')
    await switchTo('one')
    expect(await state()).toEqual(['More', 'Help'])
    expect(await page.locator('input').inputValue()).toBe('cold')
    expect(preview.events.some(e => e.event === 'html-preview.patch-result' && !e.ok)).toBe(false)
  } finally { await browser.close() }
}, 15000)
