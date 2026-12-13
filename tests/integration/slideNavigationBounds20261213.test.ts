// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type { HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import type { captureHtmlDesignViewport } from '../../src/main/workbench/contentApply/measurement/browserCapture'
import type { measuredSlideTextDiagnostics } from '../../src/main/workbench/contentApply/measurement/measuredSlideTextDiagnostics'

it('locates navigation beyond the slide even when the author shell grows with its content', async () => {
  const bundle = await build({ stdin: { contents: `
    export {captureHtmlDesignViewport} from './src/main/workbench/contentApply/measurement/browserCapture'
    export {measuredSlideTextDiagnostics} from './src/main/workbench/contentApply/measurement/measuredSlideTextDiagnostics'
  `, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'Measure', target: 'es2022' })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 720 } })
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    const measure = async (html: string, slide = true) => {
      await page.setContent(`<!doctype html><style>body{margin:0}button{height:55px}nav{display:flex}</style>${html}`)
      const capture: HtmlDesignCapture = await page.evaluate(check => {
        const api = (window as unknown as { Measure: { captureHtmlDesignViewport: typeof captureHtmlDesignViewport
          measuredSlideTextDiagnostics: typeof measuredSlideTextDiagnostics } }).Measure
        return api.captureHtmlDesignViewport(200, undefined, undefined, check ? api.measuredSlideTextDiagnostics : undefined)
      }, slide)
      return capture.diagnostics.filter(item => item.code === 'html-navigation-outside-viewport')
    }
    const nav = '<nav><button data-guoling-nav="step.next"><span>继续看发现</span></button></nav>'
    const pageDraft = `<main><div style="height:748px"></div>${nav}</main>`
    expect(await measure(pageDraft)).toEqual([expect.objectContaining({
      level: 'warning', sourcePath: [0, 1, 0], message: expect.stringMatching(/继续看发现.*1280×720.*y=748–803/),
    })])
    expect(await measure(pageDraft, false)).toEqual([])
    expect(await measure(`<main style="height:720px;overflow:auto">${pageDraft}</main>`)).toEqual([])
    expect(await measure(`<main>${nav}<div style="height:800px"></div><div hidden>${nav}</div></main>`)).toEqual([])

    const folded = `<main style="max-width:1100px;margin:auto"><details><summary style="height:32px">平纸</summary>
      <div style="height:640px">2 枚</div></details>${nav}</main>`
    expect(await measure(folded)).toEqual([expect.objectContaining({ message: expect.stringMatching(/展开.*继续看发现.*y=672–727/) })])
    expect(await page.locator('details').evaluate(node => node.hasAttribute('open'))).toBe(false)
  } finally { await browser.close() }
})
