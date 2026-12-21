// @vitest-environment node
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { patchHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../src/shared/html/htmlAuthoringRecords'
import { locateInlineFrame } from '../../src/shared/html/htmlSourceLocator'
import { htmlPreviewTargetReportSchema } from '../../src/shared/workbench/htmlPreview'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { loadAuditHtml, openAuditPreview } from '../helpers/nativePreviewAudit'

const quote = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
function html() {
  const child = `<!doctype html><style>body{margin:0;font:16px sans-serif}p{margin:8px}</style>
    <p id="title">Original title</p><button id="counter">Count 0</button><script>
    window.__boots=(window.__boots||0)+1;window.__realm=Math.random();let count=0;
    document.getElementById('counter').addEventListener('click',event=>event.currentTarget.textContent='Count '+ ++count);
    </script>`
  return `<iframe id="child" sandbox="allow-scripts" style="width:300px;height:150px;border:0" srcdoc="${quote(child)}"></iframe>`
}

it('keeps a running sandbox during preview, undo and re-edit and starts a new one on executable replacement', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    // A script inserts one extra element before the two equal inline frames.
    // Their live positions no longer match the source positions.
    const source = '<body><script>document.write("<span></span>")</script>' +
      html() + html().replace('id="child"', 'id="peer"') + '</body>'
    const { events, setEditing, send } = await openAuditPreview(page, source)
    const child = page.frameLocator('#child')
    const title = child.locator('#title'), counter = child.locator('#counter')
    const identity = () => counter.evaluate(element => ({
      counter: element.textContent, boots: Reflect.get(window, '__boots'), realm: Reflect.get(window, '__realm'),
    }))
    await counter.click()
    const initial = await identity()
    expect(initial).toMatchObject({ counter: 'Count 1', boots: 1, realm: expect.any(Number) })
    await setEditing(true)
    const markers = child.locator('[data-html-preview-edit-markers]')
    await markers.waitFor({ state: 'attached' })
    await title.dblclick({ position: { x: 10, y: 10 } })
    const target = () => events.find(e => e.intent === 'edit')?.targets?.[0]
    await expect.poll(target).toBeDefined()
    const { authorKey, record } = htmlPreviewTargetReportSchema.parse(target()).authoring!
    const revision = (text: string) => ({ [authorKey]: { ...record, overrides: { text } } })
    for (const change of ['First edit', undefined, 'Re-edit']) {
      await send({ type: 'html-preview.authoring-records', records: change ? revision(change) : {} })
      await expect.poll(() => title.textContent()).toBe(change ?? 'Original title')
      expect(await identity()).toEqual(initial)
    }
    await send({ type: 'html-preview.visibility', active: false })
    await markers.waitFor({ state: 'detached' })
    await send({ type: 'html-preview.visibility', active: true })
    await markers.waitFor({ state: 'attached' })
    await setEditing(false)
    await markers.waitFor({ state: 'detached' })
    expect(await title.textContent()).toBe('Re-edit')
    await counter.click()
    expect(await identity()).toEqual({ ...initial, counter: 'Count 2' })
    const edited = patchHtmlAuthoringRecords(source, revision('Re-edit'))
    const childHtml = (html: string) => locateInlineFrame(html, '/id:child')!.attribute.decodedValue!
    expect(childHtml(edited)).toBe(childHtml(source).replace('Original title', 'Re-edit'))
    expect(locateInlineFrame(edited, '/id:peer')!.attribute.decodedValue).toBe(childHtml(source))
    const changed = edited.replaceAll('Count ', 'Next ')
    await loadAuditHtml(page, (await compileDelivery(changed)).html, 'updated')
    expect(await title.textContent()).toBe('Re-edit')
    const fresh = await identity()
    expect(fresh).toMatchObject({ counter: 'Next 0', boots: 1, realm: expect.any(Number) })
    expect(fresh.realm).not.toBe(initial.realm)
    await counter.click()
    expect(await identity()).toEqual({ ...fresh, counter: 'Next 1' })
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30_000)

it('follows an anonymous inline source across an inserted iframe and refuses duplicated runtime copies', async () => {
  const anonymous = html().replace('id="child" ', '')
  const source = '<body><script>document.write("<iframe></iframe>")</script>' + anonymous + anonymous +
    '<script>document.body.append(document.querySelectorAll("iframe[sandbox]")[1].cloneNode(true))</script></body>'
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(5000)
    const { events, setEditing } = await openAuditPreview(page, source)
    await setEditing(true)
    const request = async (index: number) => {
      const frame = page.locator('iframe[sandbox]').nth(index).contentFrame()
      await frame.locator('[data-html-preview-edit-markers]').waitFor({ state: 'attached' })
      events.length = 0
      await frame.locator('#title').dblclick({ position: { x: 10, y: 10 } })
      const target = () => events.find(e => e.intent === 'edit')?.targets?.[0]
      await expect.poll(target).toBeDefined()
      const { authorKey, record } = htmlPreviewTargetReportSchema.parse(target()).authoring!
      return { [authorKey]: { ...record, overrides: { text: 'Changed only here' } } }
    }
    const edited = patchHtmlAuthoringRecords(source, await request(0))
    expect(locateInlineFrame(edited, '/srcdoc:0')!.attribute.decodedValue).toContain('Changed only here')
    expect(locateInlineFrame(edited, '/srcdoc:1')!.attribute.decodedValue).toContain('Original title')
    expect(edited).not.toContain('data-cw-frame-key')
    const clone = await request(2)
    expect(() => patchHtmlAuthoringRecords(source, clone)).toThrow(UnresolvedHtmlAuthoringEdit)
  } finally { await browser.close() }
}, 30_000)

it('uses a named accessible srcdoc over its fallback URL in the native preview', async () => {
  const frame = html().replace('id="child" sandbox="allow-scripts"', 'name="lesson" src="fallback.html"')
  const source = frame + frame.replace('lesson', 'peer')
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(5000)
    const { events, setEditing } = await openAuditPreview(page, source)
    await setEditing(true)
    await page.frameLocator('iframe[name="lesson"]').locator('#title').dblclick({ position: { x: 10, y: 10 } })
    const target = () => events.find(e => e.intent === 'edit')?.targets?.[0]
    await expect.poll(target).toBeDefined()
    const { authorKey, record } = htmlPreviewTargetReportSchema.parse(target()).authoring!
    expect(record.scope?.['html:frame']).toBe('/name:lesson')
    const saved = patchHtmlAuthoringRecords(source, { [authorKey]: { ...record, overrides: { text: 'Edited' } } })
    expect(locateInlineFrame(saved, '/name:lesson')!.attribute.decodedValue).toContain('Edited')
    expect(locateInlineFrame(saved, '/name:peer')!.attribute.decodedValue).toContain('Original title')
    expect(saved).toContain('src="fallback.html"')
  } finally { await browser.close() }
}, 30_000)
