// @vitest-environment node
import { expect, it } from 'vitest'
import { htmlPreviewTargetReportSchema } from '../../src/shared/workbench/htmlPreview'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { openAuditPreview } from '../helpers/nativePreviewAudit'

const pageStyle = 'body{margin:0;background:white} main{width:100%;height:360px} p{font:20px/24px sans-serif}'
const source = '<!doctype html><style id="theme">' + pageStyle + '</style>' +
  '<body style="color:red;padding:12px"><main style="color:red"><p id="title">正文</p></main><script>' +
  'document.body.style.color="blue";document.body.style.setProperty("--program-state","running");' +
  'document.querySelector("main").style.color="navy";' +
  'document.getElementById("theme").sheet.insertRule("body{outline:1px solid green}");' +
  '</script></body>'

it('CA176 preserves live document and fragment styles, CSSOM and responsive layout across a real text patch', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 640, height: 480 } })
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const { events, setEditing, send } = await openAuditPreview(page, source)
    const main = await page.locator('main').elementHandle()
    const styles = () => main!.evaluate(el => ({
      connected: el.isConnected,
      width: el.getBoundingClientRect().width,
      local: (el as HTMLElement).style.color,
      color: document.body.style.color,
      state: document.body.style.getPropertyValue('--program-state'),
      rules: (document.getElementById('theme') as HTMLStyleElement).sheet!.cssRules.length,
      outline: getComputedStyle(document.body).outlineColor,
    }))
    const before = await styles()
    expect(before).toEqual({ connected: true, width: 616, local: 'navy', color: 'blue', state: 'running', rules: 4, outline: 'rgb(0, 128, 0)' })
    await setEditing(true)
    await page.locator('#title').dblclick({ position: { x: 8, y: 12 } })
    const target = () => events.find(e => e.intent === 'edit')?.targets?.[0]
    await expect.poll(target).toBeDefined()
    const { handle, rawText } = htmlPreviewTargetReportSchema.parse(target())
    expect(rawText).toBe('正文')
    await send({ type: 'html-preview.patch', kind: 'text', handle, expected: rawText, value: '改字' })
    await expect.poll(() => page.locator('#title').textContent()).toBe('改字')
    expect(await styles()).toEqual(before)
    await send({ type: 'html-preview.authoring-records', records: {} })
    await setEditing(false)
    await page.setViewportSize({ width: 800, height: 480 })
    expect(await styles()).toEqual({ ...before, width: 776 })
    expect(await page.locator('#title').textContent()).toBe('改字')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30_000)
