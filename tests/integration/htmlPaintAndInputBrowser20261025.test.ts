// @vitest-environment node
import { beforeAll, afterAll, expect, it } from 'vitest'
import { build } from 'esbuild'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { type Browser, type Page } from 'playwright'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { locateHtmlSourceTarget } from '../../src/main/workbench/htmlPreview/htmlSourceLocator'

let browser: Browser, agent: string, frameBootstrap: string
const output = resolve(process.env.AI_SCRATCH || 'output', 'test-runs/html-paint-input-20261025')
beforeAll(async () => {
  await mkdir(output, { recursive: true })
  const bundle = await build({ entryPoints: [resolve('src/shared/html/preview/htmlPreviewAgent.ts')], bundle: true,
    platform: 'browser', format: 'iife', target: 'es2022', write: false })
  agent = bundle.outputFiles[0]!.text
  const frame = await build({ entryPoints: [resolve('src/shared/html/htmlFrameAuthoring.ts')], bundle: true,
    platform: 'browser', format: 'iife', globalName: 'FrameFixture', target: 'es2022', write: false })
  frameBootstrap = new Function(frame.outputFiles[0]!.text + ';return FrameFixture.htmlFrameAuthoringBootstrapSource()')()
  browser = await launchTestChromium()
})
afterAll(async () => { await browser?.close() })

async function mount(html: string, automatic = true): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 800, height: 650 }, offline: true })
  // Give opaque srcdoc descendants a committed top-level site.
  const url = 'https://paint.test/'
  await page.route(url, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }))
  await page.goto(url)
  await page.evaluate(automatic => {
    const events: any[] = []; (window as any).htmlPaintEvents = events
    window.addEventListener('message', event => {
      const value = event.data
      if (value?.protocol !== 1) return
      events.push(value)
      if (value.event === 'html-preview.hello') window.postMessage({ type: 'html-preview.init', leaseId: 'paint-test', loadId: 'paint-test' }, '*')
      if (!automatic) return
      if (value.event === 'ready') window.postMessage({ type: 'html-preview.edit-mode', loadId: 'paint-test', requestId: 'edit', enabled: true }, '*')
      if (value.event === 'edit-targets') window.postMessage({ type: 'html-preview.confirm-targets', loadId: 'paint-test',
        scanId: value.scanId, handles: value.targets.map((target: any) => target.handle) }, '*')
    })
  }, automatic)
  await page.addScriptTag({ content: agent })
  await page.waitForFunction(automatic => (window as any).htmlPaintEvents.some((event: any) => automatic
    ? event.event === 'edit-mode-ready' && event.enabled : event.event === 'ready'), automatic)
  return page
}

async function setEditing(page: Page, enabled: boolean) {
  await page.evaluate(enabled => window.postMessage({ type: 'html-preview.edit-mode', loadId: 'paint-test',
    requestId: enabled ? 'on' : 'off', enabled }, '*'), enabled)
  await page.waitForFunction(enabled => (window as any).htmlPaintEvents.some((event: any) =>
    event.event === 'edit-mode-ready' && event.enabled === enabled), enabled)
}

it('keeps author clicks working in preview and intercepts button labels only during editing', async () => {
  const page = await mount(`<button id="preview">页面动作</button><button id="edit">编辑标题</button><input type="checkbox">
    <script>
      window.counts = {preview: 0, edit: 0, delegated: 0}
      document.getElementById('preview').onclick = () => counts.preview++
      document.getElementById('edit').onclick = e => { counts.edit++; e.target.textContent = '页面操作已触发' }
      document.addEventListener('click', () => counts.delegated++, true)
    </script>`, false)
  const counts = () => page.evaluate(() => (window as any).counts)
  try {
    await page.locator('#preview').click()
    expect(await counts()).toEqual({ preview: 1, edit: 0, delegated: 1 })
    await setEditing(page, true)
    await page.locator('#edit').dblclick()
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((value: any) => value.event === 'targets' && value.intent === 'edit'))
    expect(await counts()).toEqual({ preview: 1, edit: 0, delegated: 1 })
    expect(await page.locator('#edit').textContent()).toBe('编辑标题')
    const reports = await page.evaluate(() => (window as any).htmlPaintEvents.filter((value: any) => value.event === 'targets'))
    expect(reports).toEqual(['select', 'select', 'edit'].map(intent => expect.objectContaining({ intent,
      targets: [expect.objectContaining({ rawText: '编辑标题', scriptCreated: false })] })))
    await page.locator('input').click()
    expect(await page.locator('input').isChecked()).toBe(false)
    expect(await counts()).toEqual({ preview: 1, edit: 0, delegated: 1 })
    await setEditing(page, false)
    await page.locator('input').click()
    expect(await page.locator('input').isChecked()).toBe(true)
    await page.locator('#edit').click()
    expect(await counts()).toEqual({ preview: 1, edit: 1, delegated: 3 })
    expect(await page.locator('#edit').textContent()).toBe('页面操作已触发')
  } finally { await page.close() }
})

it('shows selectable fields before source confirmation, hands selection to the host and clears markers on exit', async () => {
  const source = '<html><head></head><body><button id="label">页面动作</button><p id="dynamic">计数 0</p></body></html>'
  const page = await mount(source, false)
  try {
    await page.evaluate(() => {
      document.getElementById('label')!.onclick = () => { document.body.dataset.clicked = 'yes' }
      document.getElementById('dynamic')!.textContent = '计数 1'
    })
    await setEditing(page, true)
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((value: any) => value.event === 'edit-targets'))
    const discovery: { scanId: string; targets: Parameters<typeof locateHtmlSourceTarget>[1][] } = await page.evaluate(() =>
      (window as any).htmlPaintEvents.filter((message: any) => message.event === 'edit-targets').at(-1))
    const resolved = discovery.targets.map(report => locateHtmlSourceTarget(source, report,
      { documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1 }))
    expect(resolved).toEqual([expect.objectContaining({ status: 'editable' }), expect.objectContaining({ status: 'not-editable', reason: 'script-created' })])
    // Both source text and script-created text are selectable. Confirmation
    // of the source address must not duplicate or remove their outlines.
    const marker = page.locator(`[data-html-preview-edit-target="${discovery.targets[0]!.handle}"]`)
    expect(await page.locator('[data-html-preview-edit-target]').count()).toBe(2)
    const confirm = () => page.evaluate(data => window.postMessage(data, '*'), { type: 'html-preview.confirm-targets',
      loadId: 'paint-test', scanId: discovery.scanId, handles: resolved.filter(item => item.status === 'editable').map(item => item.handle) })
    await confirm()
    await marker.waitFor()
    expect(await page.locator('[data-html-preview-edit-target]').count()).toBe(2)
    expect(await marker.evaluate(el => getComputedStyle(el).borderStyle)).toBe('dashed')
    await page.locator('#label').hover()
    await page.locator('[data-state="hovered"]').waitFor()
    await page.locator('#label').click()
    expect(await page.locator('body').getAttribute('data-clicked')).toBeNull()
    // The host owns the selection overlay. The agent must retire its hover marker.
    expect(await marker.count()).toBe(0)
    await page.locator('#dynamic').click({ position: { x: 12, y: 8 } })
    const targets = () => page.evaluate(() => (window as any).htmlPaintEvents.filter((value: any) => value.event === 'targets')
      .map((value: any) => value.targets[0]?.rawText))
    await expect.poll(targets).toEqual(['页面动作', '计数 1'])
    await setEditing(page, false)
    await confirm()
    await page.locator('#label').click()
    expect(await page.locator('body').getAttribute('data-clicked')).toBe('yes')
    expect(await page.locator('[data-html-preview-edit-markers]').count()).toBe(0)
  } finally { await page.close() }
})

it('draws hints only for exposed content and leaves transparent paragraph padding outside the text hit', async () => {
  const image = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="150" height="50"><rect width="150" height="50" fill="red"/></svg>')
  const page = await mount(`<style>html,body{margin:0}p{margin:0;font:20px/30px monospace;position:absolute;left:20px}
    #covered{top:30px}#cover{position:absolute;inset:0 auto auto 0;width:600px;height:110px;background:white;z-index:3}
    #partial{top:140px}#partial-cover{position:absolute;left:20px;top:140px;width:130px;height:35px;background:white;z-index:3}
    #under-image{top:240px}#body-hit{top:350px;width:400px;height:50px;background:transparent}
    img{position:absolute;left:20px;top:235px;width:150px;height:50px;z-index:3;pointer-events:none}</style>
    <p id="covered">Hidden behind cover</p><div id="cover"><span>Front cover</span></div>
    <p id="partial">Partly exposed text</p><div id="partial-cover"></div>
    <p id="under-image">Behind image</p><img src="${image}"><p id="body-hit">Paragraph</p>`)
  try {
    await writeFile(resolve(output, 'paint-start.json'), JSON.stringify(await page.evaluate(() => ({
      events: (window as any).htmlPaintEvents.map((event: any) => ({ event: event.event, targets: event.targets?.map((target: any) => ({ text: target.rawText, handle: target.handle })) })),
      content: ['covered', 'partial', 'under-image', 'body-hit'].map(id => { const element = document.getElementById(id)!; return {
        id, rect: element.getBoundingClientRect().toJSON(), painted: (window as any).__cwHtmlAuthoringConsumer.painted(element.firstChild) } }),
    })), null, 2))
    await page.waitForFunction(() => {
      const reports = (window as any).htmlPaintEvents.filter((event: any) => event.event === 'edit-targets').flatMap((event: any) => event.targets)
      const partial = reports.find((target: any) => target.rawText === 'Partly exposed text')
      return partial && document.querySelector('[data-html-preview-edit-markers]')?.shadowRoot?.querySelector(`[data-html-preview-edit-target="${partial.handle}"]`)
    })
    const facts = await page.evaluate(() => {
      const reports = (window as any).htmlPaintEvents.filter((event: any) => event.event === 'edit-targets').flatMap((event: any) => event.targets)
      const layer = document.querySelector('[data-html-preview-edit-markers]')?.shadowRoot
      const has = (text: string) => { const target = reports.find((value: any) => value.rawText === text); return Boolean(target && layer?.querySelector(`[data-html-preview-edit-target="${target.handle}"]`)) }
      return { covered: has('Hidden behind cover'), underImage: has('Behind image'), partial: has('Partly exposed text') }
    })
    expect(facts).toEqual({ covered: false, underImage: false, partial: true })
    await page.mouse.dblclick(70, 250)
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((event: any) => event.event === 'targets' && event.intent === 'edit' && event.targets[0]?.kind === 'image'))
    await page.mouse.move(380, 365)
    expect(await page.locator('#body-hit').evaluate(el => getComputedStyle(el).cursor)).toBe('default')
    await page.mouse.dblclick(380, 365)
    await page.mouse.click(65, 365)
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((event: any) => event.event === 'targets' && event.intent === 'select' && event.targets[0]?.rawText === 'Paragraph'))
    expect(await page.evaluate(() => (window as any).htmlPaintEvents.filter((event: any) =>
      event.event === 'targets' && event.targets[0]?.rawText === 'Paragraph').map((event: any) => event.intent))).toEqual(['select'])
    const partialBox = await page.locator('#partial').boundingBox()
    if (!partialBox) throw new Error('Missing partial text layout')
    await page.mouse.move(partialBox.x + partialBox.width - 5, partialBox.y + partialBox.height / 2)
    await page.waitForFunction(() => document.querySelector('[data-html-preview-edit-markers]')?.shadowRoot?.querySelector('[data-state="hovered"]'))
    const hints = await page.evaluate(() => (window as any).__cwHtmlAuthoringConsumer.targets().filter((node: Node) => /点此编辑|点此选中/.test(node.textContent ?? '')).length)
    expect(hints).toBe(0)
    const batching = await page.evaluate(() => {
      const consumer = (window as any).__cwHtmlAuthoringConsumer
      const sheets = [...document.adoptedStyleSheets], image = document.querySelector('img')!
      image.style.setProperty('pointer-events', 'none', 'important')
      const authoredStyle = image.getAttribute('style')
      const original = CSSStyleSheet.prototype.replaceSync
      let installations = 0
      CSSStyleSheet.prototype.replaceSync = function(...args) { installations++; return original.apply(this, args) }
      let threw = false
      try {
        consumer.withReadScope(() => {
          consumer.painted(document.getElementById('partial')!.firstChild)
          consumer.withReadScope(() => consumer.painted(image))
          consumer.hit(70, 250)
          throw new Error('stop this read')
        })
      } catch (error) { threw = (error as Error).message === 'stop this read' }
      finally { CSSStyleSheet.prototype.replaceSync = original }
      return { installations, threw, restoredInline: image.getAttribute('style') === authoredStyle,
        restoredSheets: sheets.length === document.adoptedStyleSheets.length && sheets.every((sheet, i) => document.adoptedStyleSheets[i] === sheet) }
    })
    expect(batching).toEqual({ installations: 1, threw: true, restoredInline: true, restoredSheets: true })
    const settledReports = await page.evaluate(async () => {
      const reports = () => (window as any).htmlPaintEvents.filter((event: any) => event.event === 'edit-targets').length
      for (let i = 0; i < 4; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const before = reports()
      for (let i = 0; i < 6; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      return { before, after: reports() }
    })
    expect(settledReports.after).toBe(settledReports.before)
    await page.screenshot({ path: resolve(output, 'painted-hints.png') })
    await writeFile(resolve(output, 'painted-facts.json'), JSON.stringify(facts, null, 2))
  } finally { await page.close() }
})

it('does not edit a styled first word from paragraph padding or from the empty tail of a wrapped line', async () => {
  const page = await mount(`<style>body{margin:0}p{margin:0;width:310px;height:130px;background:#eee;font:20px/30px monospace}</style>
    <p><b>First</b> a longer example with a short tail</p>`)
  try {
    const points = await page.locator('p').evaluate(p => {
      const range = document.createRange(); range.selectNodeContents(p.lastChild!)
      const last = [...range.getClientRects()].at(-1)!
      return { tail: last.right + 45, y: last.top + last.height / 2 }
    })
    expect(points.tail).toBeLessThan(310)
    await page.mouse.dblclick(25, 110)
    await page.mouse.dblclick(points.tail, points.y)
    expect(await page.locator('p').evaluate(p => getComputedStyle(p).cursor)).toBe('default')
    await page.mouse.dblclick(25, 15)
    const edits = () => page.evaluate(() => (window as any).htmlPaintEvents
      .filter((event: any) => event.event === 'targets' && event.intent === 'edit')
      .map((event: any) => event.targets[0]?.rawText))
    await expect.poll(edits).toEqual(['First'])
  } finally { await page.close() }
})

it('selects a button from its padding but edits only its painted caption or icon', async () => {
  const page = await mount(`<style>body{margin:0}button{display:flex;align-items:center;gap:12px;width:400px;height:80px}</style>
    <button><svg width="24" height="24"><rect width="24" height="24" fill="teal"/></svg><b>Play</b></button>`)
  try {
    const reports = () => page.evaluate(() => (window as any).htmlPaintEvents
      .filter((event: any) => event.event === 'targets')
      .map((event: any) => [event.intent, event.targets[0]?.kind, event.targets[0]?.rawText]))
    await page.mouse.dblclick(370, 40)
    await expect.poll(reports).toEqual([['select', 'text', 'Play'], ['select', 'text', 'Play']])
    await page.locator('b').dblclick()
    await page.locator('rect').dblclick()
    await expect.poll(async () => (await reports()).filter(([intent]: string[]) => intent === 'edit'))
      .toEqual([['edit', 'text', 'Play'], ['edit', 'image', '']])
  } finally { await page.close() }
})

it('does not discover again from its own opaque-frame hints and still observes an authored text change', async () => {
  const child = `<script>${frameBootstrap}</script><style>body{margin:0}p{margin:0;font:18px/24px monospace}</style><p id="title">Opaque title</p>${Array.from({ length: 12 }, (_, i) => `<p>Row ${i}</p>`).join('')}`
  const page = await mount(`<style>iframe{width:700px;height:500px}</style><iframe sandbox="allow-scripts" srcdoc="${child.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`)
  try {
    const frame = page.frames().find(frame => frame !== page.mainFrame())!
    await frame.waitForSelector('[data-html-preview-edit-markers]')
    const frames = async (count: number) => page.evaluate(async count => {
      for (let i = 0; i < count; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    }, count)
    await frames(4)
    const reports = () => page.evaluate(() => (window as any).htmlPaintEvents.filter((event: any) => event.event === 'edit-targets').length)
    const before = await reports()
    expect(before).toBeGreaterThan(0)
    await frames(6)
    expect(await reports()).toBe(before)
    await frame.locator('#title').evaluate(element => { element.textContent = 'Changed opaque title' })
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((event: any) => event.event === 'edit-targets'
      && event.targets.some((target: any) => target.rawText === 'Changed opaque title')))
    const afterText = await reports()
    await frame.locator('#title').evaluate(element => { (element as HTMLElement).style.fontSize = '24px' })
    await page.waitForFunction(count => (window as any).htmlPaintEvents.filter((event: any) => event.event === 'edit-targets').length > count, afterText)
    await page.screenshot({ path: resolve(output, 'opaque-stable-hints.png') })
  } finally { await page.close() }
})

it('keeps a nested preview responsive after hovering its empty painted viewport and then double-clicking text', async () => {
  const child = `<style>html,body{margin:0}body{background:#152b29}main{position:fixed;left:100px;top:260px;width:500px;height:250px;background:white}h1{margin:40px}</style><main><h1>Nested text</h1></main>`
  const page = await mount(`<style>html,body{margin:0}iframe{position:fixed;inset:0;width:800px;height:650px;border:0}</style><iframe srcdoc="${child.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`)
  try {
    await page.mouse.move(600, 100)
    await page.mouse.dblclick(240, 320)
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((event: any) => event.event === 'targets' && event.intent === 'edit' && event.targets[0]?.rawText === 'Nested text'))
    expect(await page.evaluate(() => 1)).toBe(1)
    await page.screenshot({ path: resolve(output, 'nested-after-empty-hit.png') })
    await writeFile(resolve(output, 'nested-events.json'), JSON.stringify(await page.evaluate(() => (window as any).htmlPaintEvents.filter((event: any) => event.event === 'targets')), null, 2))
  } finally { await page.close() }
})

it('never rewrites a responsive source that moved to a different picture between edits', async () => {
  const page = await mount(`<picture><source srcset="a.webp 1x, b.webp 2x"><img src="a.png" width="100" height="80">
    <source id="unused" srcset="unused.png"></picture><picture id="other"><img src="other.png"></picture>`)
  try {
    const handle = await page.waitForFunction(() => (window as any).htmlPaintEvents.flatMap((e: any) => e.targets ?? [])
      .find((target: any) => target.rawText === 'a.png')?.handle)
    const replace = (expected: string, value: string) => page.evaluate(({ handle, expected, value }) =>
      window.postMessage({ type: 'html-preview.patch', loadId: 'paint-test', kind: 'image', handle, expected, value }, '*'), { handle, expected, value })
    await replace('a.png', 'u.png')
    await page.waitForFunction(() => document.querySelector('source')!.srcset === 'u.png 1x, u.png 2x')
    expect(await page.locator('#unused').getAttribute('srcset')).toBe('unused.png')
    await page.evaluate(() => {
      const source = document.querySelector('source')!
      source.before(source.cloneNode(true)) // Same attributes and candidate count, different owner.
      document.getElementById('other')!.prepend(source)
    })
    await replace('u.png', 'v.png')
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((e: any) => e.event === 'html-preview.patch-result' && !e.ok))
    expect(await page.locator('#other source').getAttribute('srcset')).toBe('u.png 1x, u.png 2x')
    expect(await page.locator('img').first().getAttribute('src')).toBe('u.png')
  } finally { await page.close() }
})

it('accepts a text receipt already projected by canonical state and still rejects a different live value', async () => {
  const page = await mount('<p id="text">Before</p>')
  try {
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((event: any) => event.event === 'edit-targets' && event.targets.some((target: any) => target.rawText === 'Before')))
    const handle = await page.evaluate(() => (window as any).htmlPaintEvents.find((event: any) => event.event === 'edit-targets').targets.find((target: any) => target.rawText === 'Before').handle)
    await page.evaluate(handle => {
      const text = document.getElementById('text')!.firstChild!
      text.nodeValue = 'Canonical after'
      ;(window as any).idempotentTextWrites = 0
      new MutationObserver(records => { (window as any).idempotentTextWrites += records.length }).observe(text, { characterData: true })
      window.postMessage({ type: 'html-preview.patch', loadId: 'paint-test', handle, kind: 'text', expected: 'Before', value: 'Canonical after' }, '*')
      window.postMessage({ type: 'html-preview.edit-mode', loadId: 'paint-test', requestId: 'text-receipt-barrier', enabled: true }, '*')
    }, handle)
    await page.waitForFunction(() => (window as any).htmlPaintEvents.some((event: any) => event.event === 'edit-mode-ready' && event.requestId === 'text-receipt-barrier'))
    expect(await page.evaluate(handle => (window as any).htmlPaintEvents.some((event: any) => event.event === 'html-preview.patch-result' && event.handle === handle && !event.ok), handle)).toBe(false)
    expect(await page.evaluate(() => (window as any).idempotentTextWrites)).toBe(0)
    await page.evaluate(handle => {
      document.getElementById('text')!.firstChild!.nodeValue = 'Another live edit'
      window.postMessage({ type: 'html-preview.patch', loadId: 'paint-test', handle, kind: 'text', expected: 'Before', value: 'Canonical after' }, '*')
    }, handle)
    await page.waitForFunction(handle => (window as any).htmlPaintEvents.some((event: any) => event.event === 'html-preview.patch-result' && event.handle === handle && !event.ok), handle)
    expect(await page.locator('#text').textContent()).toBe('Another live edit')
  } finally { await page.close() }
})
