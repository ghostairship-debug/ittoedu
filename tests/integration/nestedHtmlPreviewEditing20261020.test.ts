// @vitest-environment node
import { build } from 'esbuild'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { expect, it } from 'vitest'
import { patchHtmlAuthoringRecords, patchHtmlChildSource, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { htmlPreviewTargetReportSchema } from '../../src/shared/workbench/htmlPreview'

it('reports iframe text and images through the outer editor without confusing their source paths', async () => {
  const agent = await build({ entryPoints: ['src/shared/html/preview/htmlPreviewAgent.ts'], bundle: true, write: false, format: 'iife' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    const base = 'http://preview.test/'
    const source = '<!doctype html><p>same</p><iframe id="lesson" src="nested/page.html"></iframe>'
    let pageHtml = '<!doctype html><p>same</p><img src="old.png">'
    await page.route(base + '**', route => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith('.png')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40"/></svg>' })
      return route.fulfill({ contentType: 'text/html', body: path === '/' ? source : pageHtml })
    })
    await page.goto(base)
    type Report = { event: string; intent?: string; targets?: unknown[] }
    const reports: Report[] = []
    await page.exposeFunction('reportPreview', (data: Report) => reports.push(data))
    await page.evaluate(() => {
      const host = window as Window & { reportPreview?(message: unknown): void }
      window.addEventListener('message', event => {
        if (event.data?.event === 'targets' || event.data?.event === 'edit-mode-ready') host.reportPreview?.(event.data)
      })
    })
    await page.addScriptTag({ content: agent.outputFiles[0].text })
    const command = (message: object) => page.evaluate(data => window.postMessage({ loadId: 'load', ...data }, '*'), message)
    await command({ type: 'html-preview.init', leaseId: 'lease' })
    await command({ type: 'html-preview.edit-mode', requestId: 'mode', enabled: true })
    await expect.poll(() => reports.some(m => m.event === 'edit-mode-ready')).toBe(true)
    const next = async (intent: 'select' | 'edit') => {
      const find = () => reports.find(m => m.intent === intent)
      await expect.poll(find).toBeDefined()
      const report = htmlPreviewTargetReportSchema.parse(find()?.targets?.[0])
      reports.length = 0
      return report
    }
    const child = page.frameLocator('#lesson')
    await child.locator('p').dblclick({ position: { x: 10, y: 9 } })
    const text = await next('edit')
    expect(text).toMatchObject({ kind: 'text', rawText: 'same', scriptCreated: true, bindingStatus: 'bound' })
    expect(text.authoring?.record.scope?.['html:frame']).toContain('id:lesson')
    expect(text.rect.x).toBeCloseTo((await child.locator('p').boundingBox())!.x, 0)
    await child.locator('img').click()
    const image = await next('select')
    expect(image).toMatchObject({ kind: 'image', rawText: 'old.png', scriptCreated: true, bindingStatus: 'bound' })
    const records = { [image.authoring!.authorKey]: { ...image.authoring!.record, overrides: { src: 'entry.assets/new.png' } } }
    await command({ type: 'html-preview.patch', handle: image.handle, kind: 'image', expected: 'old.png', value: 'entry.assets/new.png', authoringRecords: records })
    await command({ type: 'html-preview.authoring-records', records })
    await expect.poll(() => child.locator('img').evaluate(el => (el as HTMLImageElement).src)).toBe(base + 'entry.assets/new.png')
    await child.locator('img').click()
    expect((await next('select')).bindingStatus).toBe('bound')
    expect(() => patchHtmlAuthoringRecords(source, records)).toThrow(/源码/)
    const { authorKey, record } = image.authoring!
    const frame = { html: pageHtml, base: 'nested/page.html' }
    expect(record.binding.baseline).toBe('nested/old.png')
    expect(() => patchHtmlChildSource({ ...frame, base: 'elsewhere/page.html' }, authorKey, records[authorKey]!)).toThrow(/源码/)
    pageHtml = patchHtmlChildSource(frame, authorKey, { ...record, overrides: { src: '../entry.assets/new.png' } })
    expect(pageHtml).toBe('<!doctype html><p>same</p><img src="../entry.assets/new.png">')
    const saved = patchHtmlAuthoringRecords(source, {})
    expect(saved).toBe(source)
    await page.route(base + 'saved.html', route => route.fulfill({ contentType: 'text/html', body: saved }))
    await page.goto(base + 'saved.html')
    await expect.poll(() => child.locator('img').evaluate(el => (el as HTMLImageElement).src)).toBe(base + 'entry.assets/new.png')
    expect(await page.locator('p').textContent()).toBe('same')
  } finally { await browser.close() }
}, 20000)

it('materializes a legacy edit once and removes the software consumer without affecting authored markup', async () => {
  const records = { title: { kind: 'text' as const,
    binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: 'same' },
    overrides: { text: 'edited' } } }
  const source = '<!doctype html><html><body><p>same</p><script id="cw-html-authoring-records" type="application/json">'
    + JSON.stringify({ version: 1, records }) + '</script><script id="cw-html-authoring-consumer">/* older-single-document */</script></body></html>'
  const updated = patchHtmlAuthoringRecords(source, records)
  expect(readHtmlAuthoringRecords(updated)).toEqual({})
  expect(updated).toBe('<!doctype html><html><body><p>edited</p></body></html>')
  expect(updated).not.toContain('older-single-document')
  expect(updated).not.toContain('cw-html-authoring-consumer')
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(updated)
    expect(await page.locator('p').textContent()).toBe('edited')
  } finally { await browser.close() }
})
