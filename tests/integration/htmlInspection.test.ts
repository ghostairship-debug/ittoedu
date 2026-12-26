// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { injectEarlyPreviewAgent } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { htmlActionScript, type HtmlPageInspect, type HtmlPageState } from '../../src/main/workbench/observation/HtmlActionPageScript'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'

it('inspects the native hit stack and current draft without dispatching, disclosing private handles or guessing canvas contents', async () => {
  const source = `<!doctype html><style>
    button,#cover {position:absolute;left:20px;top:20px;width:120px;height:60px}
    #cover {z-index:3;background:gold} canvas {position:absolute;top:100px;left:20px}
    </style><main id="stage"><button id="back">继续</button><div id="cover">提示</div><canvas></canvas></main>
    <script>
    document.querySelector('#back').addEventListener('click', () => document.title = 'back')
    document.querySelector('#cover').onclick = function () { document.title = 'cover'; this.style.pointerEvents = 'none' }
    </script>`
  const agent = (await build({ entryPoints: ['src/shared/html/preview/htmlPreviewAgent.ts'],
    bundle: true, minify: true, platform: 'browser', write: false })).outputFiles[0].text
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, offline: true })
    await page.route('https://edit.test/**', route => route.fulfill(route.request().url().endsWith('/agent.js')
      ? { contentType: 'text/javascript', body: agent }
      : { contentType: 'text/html; charset=utf-8', body: injectEarlyPreviewAgent(source, '<script src="/agent.js"></script>', true) }))
    await page.goto('https://edit.test/')
    const lease = { documentId: 'page', epoch: 'draft', revision: 7, bindingVersion: 1, loadId: 'load', leaseId: 'lease', url: page.url() }
    const context = { lease, tabId: 'tab', webContentsId: 1, bindingPath: 'index.html', inspectionSource: () => ({ source, dirty: true }) }
    const observe = async (inspect?: HtmlPageInspect) => await page.evaluate(htmlActionScript({ type: 'observe', inspect })) as HtmlPageState
    const service = new HtmlActionService({ images: new ObservationImageStore(),
      preview: { automationContext: async () => context, automationContextForDocument: async () => context },
      frames: { frameToken: async () => 'frame', observe: (_context, _frame, _signal, inspect) => observe(inspect),
        observeAndCapture: async (_context, _frame, _signal, _clip, inspect) => ({
          state: await observe(inspect), capture: { png: await page.screenshot(), width: 390, height: 844 },
        }),
        capture: async () => { throw new Error('unexpected separate screenshot') },
        act: async () => { throw new Error('inspection must not click') },
        navigate: async () => {}, onDiagnostic: () => () => {} } })
    try {
      await service.beginRun('r', lease)
      const initial = await service.observe('r', { detail: 'state' })
      expect(initial.inspection).toBeUndefined()
      const handle = initial.elements.find(e => e.label === '继续')!.handle
      const result = await service.observe('r', { inspect: { handle } })
      const { point, hits } = result.inspection!
      expect(point).toEqual({ x: 80, y: 50 })
      expect(hits[0]).toMatchObject({ id: 'cover', parent: 'main#stage', previousSibling: 'button#back',
        computed: { 'pointer-events': 'auto', 'z-index': '3' }, eventProperties: ['click'],
        source: { revision: 7, dirty: true, element: { text: '<div id="cover">提示</div>' } } })
      expect(hits[1]).toMatchObject({ id: 'back', selected: true, registeredEvents: ['click'],
        handle: result.elements.find(e => e.label === '继续')!.handle })
      expect(hits[1]!.source!.linked).toContainEqual(expect.objectContaining({ text: "() => document.title = 'back'" }))
      expect(JSON.stringify(result.inspection)).not.toMatch(/"nodeId"|"probe"|"handlers"|"fingerprint"/)
      expect(await page.title()).toBe('')
      await page.mouse.click(point.x, point.y)
      expect(await page.title()).toBe('cover')
      await expect(service.observe('r', { inspect: { handle } })).rejects.toThrow('句柄已失效')
      const after = await service.observe('r', { detail: 'state', inspect: { handle: hits[0]!.handle! } })
      expect(after.inspection).toMatchObject({ point, selectedOutsideHits: { id: 'cover', computed: { 'pointer-events': 'none' } } })
      expect(after.inspection!.hits[0]!.id).toBe('back')
      await page.mouse.click(point.x, point.y)
      expect(await page.title()).toBe('back')
      const canvas = await service.observe('r', { detail: 'state', inspect: { x: 60, y: 120 } })
      expect(canvas.inspection!.hits[0]!.tag).toBe('canvas')
      expect(canvas.inspection!.limitations!.join('')).toContain('Canvas')
    } finally { service.dispose() }
  } finally { await browser.close() }
})
