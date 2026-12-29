// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { applyVisualStyleEdits } from '../../src/shared/html/liveEdit'
import { descendantTarget, svgPaintChanges, svgPaintSchema, type SvgPaintPatch } from '../../src/shared/html/preview/svgPaint'

it('颜色跟随图元并保留透明热区、继承描边与其他实例，重开后可交互和恢复', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const script = await build({ entryPoints: ['src/shared/html/preview/svgPaint.ts'], write: false,
      format: 'iife', bundle: true, globalName: 'Paint' })
    const svg = `<svg width="100" height="100">
      <defs><path fill="red" d="M0 0h12v12Z"/></defs>
      <g stroke="red" stroke-width="2"><circle cx="50" cy="50" r="32" fill="rgba(255,0,0,.5)"/>
      <path fill="none" d="M0 0L20 12"/></g>
      <rect fill="transparent" width="100" height="100" onclick="this.setAttribute('data-hit','yes')"/></svg>`
    let source = '<!doctype html><body><div data-page-entry="7">' + svg + '</div>' + svg
    const target = { selector: 'div>svg:where([data-page-entry="7"] *)' }
    const read = async () => {
      await page.setContent(source)
      await page.addScriptTag({ content: script.outputFiles[0]!.text })
      return svgPaintSchema.parse(await page.locator('svg').first().evaluate(el => (window as any).Paint.readSvgPaint(el)))
    }
    const original = await read()
    expect(original).toHaveLength(2)
    const apply = async (change: SvgPaintPatch) => {
      const result = applyVisualStyleEdits(source, svgPaintChanges(original, change).map(({ suffix, patch }) =>
        ({ target: descendantTarget(target, suffix), patch })))
      if (!result.ok) throw Error(result.message)
      source = result.source
      return read()
    }
    const updated = await apply({ from: '#ff0000', color: '#0099ff', 'stroke-width': '4' })
    expect(updated[0]).toMatchObject({ fill: '#0099ff80', stroke: '#0099ff', width: 4 })
    expect(updated[1].fill).toBeUndefined()
    expect(await page.locator('circle').last().evaluate(el => getComputedStyle(el).stroke)).toEqual('rgb(255, 0, 0)')
    const hot = page.locator('rect').first()
    await hot.click()
    expect(await hot.getAttribute('data-hit')).toBe('yes')
    expect(await apply({ reset: true })).toEqual(original)
  } finally { await browser.close() }
}, 15000)
