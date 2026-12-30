// @vitest-environment node
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { htmlActionScript, type HtmlPageActionResult, type HtmlPageState, type HtmlScrollCandidate } from '../../src/main/workbench/observation/HtmlActionPageScript'

it('reveals a named choice clipped under a sticky header without replaying a click or moving the other answer', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true })
    await page.setContent(`<!doctype html><style>
      body { margin:0; height:1400px }
      header { position:sticky; top:0; height:66px; background:white; z-index:1 }
      section { margin-top:220px }
      button { height:44px }
    </style><header><div style="height:100%">材料</div></header>
    <section aria-label="第一句"><button onclick="this.textContent+='✓'">亲见</button></section>
    <section aria-label="第二句"><button aria-pressed="true">亲见</button></section>`)
    await page.evaluate(() => scrollTo(0, 300))
    const read = async () => await page.evaluate(htmlActionScript({ type: 'observe', scrollTargets: true })) as HtmlPageState
    const initial = await read()
    expect(initial.elements.filter(e => e.label === '亲见').map(e => e.within)).toEqual(['第二句'])
    expect(initial.scrollTargets).toContainEqual({ label: '亲见', role: 'button', within: '第一句' })
    expect(initial.observationIssues).toContainEqual(expect.objectContaining({ kind: 'control-center-covered', target: '亲见' }))
    const choices = await page.evaluate(htmlActionScript({ type: 'locate', action: 'click', label: '亲见' })) as HtmlScrollCandidate[]
    const { path, fingerprint } = choices.find(e => e.within === '第一句')!
    expect(await page.evaluate(htmlActionScript({ type: 'reveal', path, fingerprint }))).toEqual({ applied: true })
    expect((await read()).elements.find(e => e.within === '第一句')).toMatchObject({ path, fingerprint, text: '亲见' })
    const hit = await page.evaluate(htmlActionScript({ type: 'click', path, fingerprint })) as HtmlPageActionResult
    expect(hit.applied).toBe(true)
    await page.touchscreen.tap(hit.point!.x, hit.point!.y)
    expect(await page.locator('button').allTextContents()).toEqual(['亲见✓', '亲见'])
    expect(await page.locator('button').last().getAttribute('aria-pressed')).toBe('true')
  } finally { await browser.close() }
})
