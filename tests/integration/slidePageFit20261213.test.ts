// @vitest-environment node
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { cssUsesViewport } from '../../src/components/web/measuredFragmentBox'
import { measuredHtmlKind, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import { captureHtmlDesignViewport } from '../../src/main/workbench/contentApply/measurement/browserCapture'
import { measuredSlideTextDiagnostics } from '../../src/main/workbench/contentApply/measurement/measuredSlideTextDiagnostics'
import { prepareMeasurementDocument, retainedMeasurementScopeHtml } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'

it('fits opted-in flowing slides before freezing editable frames and preserves the fitted type in detached cells', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 800, height: 440 } })
    const measure = async (html: string, slide = true) => {
      await page.setContent(prepareMeasurementDocument({ html }).html)
      const capture: HtmlDesignCapture = await page.evaluate(`(${captureHtmlDesignViewport.toString()})(200,
        (${cssUsesViewport.toString()}),(${measuredHtmlKind.toString()}),${slide ? '(' + measuredSlideTextDiagnostics.toString() + ')' : 'undefined'})`)
      const find = (tag: string) => capture.elements.find(el => el.tagName === tag)!
      const footer = find('button').frame!
      return { find, bottom: footer.transform[5] + footer.height, warnings: capture.diagnostics.map(d => d.code) }
    }
    const cells = Array.from({ length: 10 }, (_, i) => `<span>${i}</span>`).join('')
    const source = `<style>
      h1{font:50px/1.2 sans-serif;margin:0 0 16px}p{font:36px/1.2 sans-serif;margin:0 0 16px}
      article{display:flex;flex-wrap:wrap;gap:5px}
      span{display:grid;place-items:center;font:clamp(30px,5vw,45px)/1.2 sans-serif;min-width:2em;min-height:2em}
      guoling-native{display:block;min-height:120px}aside+div{min-height:150px}button{height:32px}
    </style><main data-guoling-fit="page"><h1>标题</h1><p>正文</p><article>${cells}</article>
    <aside><guoling-native></guoling-native></aside><div></div><button data-guoling-nav="step.next">下一页</button></main>`
    const original = await measure(source.replace('data-guoling-fit="page"', ''))
    expect(original.warnings).toContain('html-navigation-outside-viewport')
    expect((await measure(source, false)).bottom).toBe(original.bottom)
    expect((await measure(source.replace('<main ', '<main style="position:absolute;width:100%" '))).bottom).toBe(original.bottom)
    const fitted = await measure(source)
    expect(fitted.warnings).toEqual([])
    expect(fitted.bottom).toBeLessThanOrEqual(440)
    expect(fitted.find('guoling-native').frame?.height).toBe(120)
    expect(fitted.find('h1').style['font-size']).toBe('50px')
    const cell = fitted.find('span')
    expect(fitted.find('article').frame?.height).toBe(cell.frame?.height)
    expect(parseFloat(cell.style['font-size']!)).toBeGreaterThanOrEqual(20)
    expect(parseFloat(cell.style['font-size']!)).toBeLessThan(40)

    const tight = await measure(source.replace('min-height:120px', 'min-height:240px'))
    const heading = parseFloat(tight.find('h1').style['font-size']!), body = parseFloat(tight.find('p').style['font-size']!)
    expect(tight.bottom).toBeLessThanOrEqual(440)
    expect(heading).toBeLessThan(50)
    expect(heading).toBeGreaterThan(body)
    expect(body).toBeGreaterThanOrEqual(20)
    const unsolved = await measure(source.replace('min-height:120px', 'min-height:560px'))
    expect(unsolved.warnings).toContain('html-navigation-outside-viewport')
    expect(unsolved.find('span').style['font-size']).toBe('40px')
    expect(unsolved.find('h1').style['font-size']).toBe('50px')

    await page.setViewportSize({ width: Math.ceil(cell.frame!.width), height: Math.ceil(cell.frame!.height) })
    await page.setContent('<!doctype html>' + retainedMeasurementScopeHtml({ html: source }, cell.sourcePath,
      { measuredBlockFontSize: cell.style['font-size'] }))
    expect(await page.locator('span').evaluate(node => [getComputedStyle(node).display, getComputedStyle(node).fontSize]))
      .toEqual(['grid', cell.style['font-size']])
  } finally { await browser.close() }
})
