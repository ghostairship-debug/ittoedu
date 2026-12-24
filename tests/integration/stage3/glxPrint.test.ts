// @vitest-environment node
import { expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { compileDelivery } from '../../../src/core/delivery'
import { projectDelivery } from '../../../src/core/v2/glxDeliveryScope'
import { parseProject } from '../../../src/core/v2/guolingProject'
import { glxPrintPlan, glxPrintScript } from '../../../src/main/workbench/glx/GlxPrint'
import { launchTestChromium } from '../../helpers/launchTestChromium'

it('paginates the actual isolated reader in selection order and prints a single camera without rasterizing text', async () => {
  const ids = ['one', 'two', 'three', 'four']
  const data = parseProject({
    manifest: { schemaVersion: 2, projectId: 'scope', entry: 'one.html', title: '印样', exportPolicy: 'safe' },
    deck: { pages: ids.map(id => ({ id, path: id + '.html', title: id, width: 1200, height: 600 })), toc: [{ pageIds: ids }] },
    canvas: { blocks: [], states: [], cameras: [{ id: 'close', pageId: 'two', name: '近景', initial: true, viewport: { x: 0, y: 0, w: 400, h: 300 } }] },
    bindings: { links: [] }, files: Object.fromEntries(ids.map(id => [id + '.html',
      '<h1></h1><script>let visits=0;addEventListener("glx.pageshow",()=>document.querySelector("h1").textContent=++visits+" Sheet ' +
      id + '");addEventListener("glx.pageshow",()=>reader.next?.())</script>' +
      (id === 'four' ? '<div style="height:1300px"></div>' : '<iframe loading="lazy" srcdoc="<b>Nested sheet</b>"></iframe>')])),
  })
  const browser = await launchTestChromium()
  try {
    const tab = await browser.newPage({ offline: true })
    const request = { type: 'print', output: 'preview', paper: 'A4', landscape: true, fit: 'contain' } as const
    for (const cameraId of [undefined, 'close']) {
      const pageIds = cameraId ? ['two'] : ['four', 'two']
      const project = projectDelivery(data, { pageIds }, { print: true })
      const { html } = await compileDelivery(project, { profile: 'safe', forceShell: true })
      const plan = glxPrintPlan(project, { ...request, cameraId, landscape: !cameraId })
      expect(plan.sheets.map(sheet => sheet.id)).toEqual(pageIds)
      const second = plan.sheets.find(sheet => sheet.id === 'two')!
      expect(second.w / second.h).toBeCloseTo(cameraId ? 4 / 3 : 2)
      expect(plan.sheets.some(sheet => sheet.cropped)).toBe(false)
      expect(glxPrintPlan(project, { ...request, fit: 'cover' }).sheets[0].cropped).toBe(true)
      await tab.setContent(html)
      expect(await tab.locator('iframe').count()).toBe(0)
      expect(await tab.evaluate(glxPrintScript(plan))).toEqual({ scrolled: cameraId ? '' : '1', missingImages: '' })
      expect(await tab.locator('article section[data-page]:not([hidden])').count()).toBe(0)
      expect(await tab.frameLocator('[data-page=two] > iframe').frameLocator('iframe').locator('b').textContent()).toBe('Nested sheet')
      const bytes = await tab.pdf({ printBackground: true, preferCSSPageSize: true })
      const pdf = await PDFDocument.load(bytes)
      expect(pdf.getPageCount()).toBe(pageIds.length)
      expect(pdf.getPage(0).getWidth()).toBeCloseTo((cameraId ? 210 : 297) * 72 / 25.4, -1)
      const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
      const loading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true })
      try {
        const doc = await loading.promise
        for (const [index, id] of pageIds.entries()) {
          const text = await (await doc.getPage(index + 1)).getTextContent()
          expect(text.items.map(item => 'str' in item ? item.str : '').join('')).toContain('1 Sheet ' + id)
        }
      } finally { await loading.destroy() }
    }
    expect(data.deck.pages.map(page => page.id)).toEqual(ids)
  } finally { await browser.close() }
}, 20000)
