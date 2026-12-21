// @vitest-environment node
import { build } from 'esbuild'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { expect, it } from 'vitest'
import type { componentPaintStack } from '../../src/shared/html/preview/paintHit'
import type { probeHtmlElements } from '../../src/shared/html/preview/probeHtmlElements'

it('picks only visible SVG ink above a button without intercepting its clicks', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<style>button,svg{position:absolute;inset:0;width:240px;height:160px}svg{pointer-events:none}</style>
      <button id="control" value="0" onclick="this.value++">Advance</button>
      <svg viewBox="0 0 120 80" aria-hidden="true"><g transform="translate(10 5)" stroke-width="4">
        <circle id="ring" cx="50" cy="35" r="24" fill="transparent" stroke="blue"/>
        <line id="guide" x1="40" y1="35" x2="60" y2="35" stroke="transparent" style="pointer-events:none!important"/>
      </g></svg>`)
    const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
      export { componentPaintStack } from './src/shared/html/preview/paintHit'
      export { probeHtmlElements } from './src/shared/html/preview/probeHtmlElements'
    ` }, bundle: true, write: false, format: 'iife', globalName: 'svgProbe' })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const read = () => page.evaluate(() => {
      const { componentPaintStack: paint, probeHtmlElements: probe } = (window as typeof window & {
        svgProbe: { componentPaintStack: typeof componentPaintStack; probeHtmlElements: typeof probeHtmlElements }
      }).svgProbe
      const picks = probe(document, [{ x: 120, y: 80 }], true, () => false,
        (x, y) => paint(document.documentElement, x, y)[0])
        .map(hit => [hit.path.at(-1)?.id || hit.path.at(-1)?.name, !!hit.receiver])
      const scope = { prepared: new Map(), restore: [] as Array<() => void>, paint: new Map(), shown: new Map() }
      try {
        const stacks = [120, 168].map(x => paint(document.documentElement, x, 80, '', undefined, scope).map(element => element.id))
        return { picks, stacks }
      } finally { for (const restore of scope.restore.reverse()) restore() }
    })
    const hollow = await read()
    await page.mouse.click(120, 80)
    await page.locator('#guide').evaluate(line => line.setAttribute('stroke', 'red'))
    const drawn = await read()
    await page.mouse.click(120, 80)
    await page.mouse.click(168, 80)
    expect(await page.locator('#control').getAttribute('value')).toBe('3')
    expect(await page.locator('#guide').getAttribute('style')).toBe('pointer-events:none!important')
    expect({ hollow, drawn }).toEqual({
      hollow: { picks: [['control', true]], stacks: [['control'], ['ring', 'control']] },
      drawn: {
        picks: [['guide', false], ['control', true], ['g', false], ['svg', false]],
        stacks: [['guide', 'control'], ['ring', 'control']],
      },
    })
  } finally { await browser.close() }
}, 30_000)
