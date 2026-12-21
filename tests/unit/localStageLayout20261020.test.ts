// @vitest-environment node
import { expect, it } from 'vitest'
import { compileHtml } from '../../src/core/delivery/html'
import { htmlActionScript, type HtmlPageState } from '../../src/main/workbench/observation/HtmlActionPageScript'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { programSession } from '../helpers/glxProgramSession'

const markup = `<!doctype html><html><head><style>
  html,body { margin:0; height:100%; font:22px/1.3 Arial }
  #stage { display:flex; flex-direction:column; height:100%; box-sizing:border-box; padding:24px; gap:12px }
  #cards { display:grid; grid-template-columns:1fr 1fr; gap:12px; min-height:0; flex:1 }
  #reference { overflow:auto; min-height:0 }
  #feedback { max-height:100px; overflow:auto }
  p { margin:0 }
  button { font:inherit; padding:8px 12px }
  @media(max-width:700px) { #cards { grid-template-columns:1fr; grid-template-rows:auto 1fr } }
</style></head><body>
<section id="stage">
  <header>A local activity</header>
  <div id="cards"><p>Read the information and compare the two choices.</p>
    <aside id="reference">${'<p>Supporting original text remains available by scrolling.</p>'.repeat(18)}</aside>
  </div>
  <div id="feedback"></div><nav><button id="next">Continue</button></nav>
</section>
<script>document.getElementById("next").onclick = () => {
  document.getElementById("feedback").textContent = "The longest normal feedback. ".repeat(12)
}</script></body></html>`

it('keeps the authored responsive layout, long feedback and primary action usable in GLX source and offline HTML', async () => {
  const h = await programSession({ 'index.html': markup })
  const saved = (await h.save()).files['index.html']
  expect(saved).toBe(markup)
  const reader = await compileHtml(String(saved), 'index.html')
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const errors: string[] = [], requests: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
    await page.context().setOffline(true)
    for (const source of [String(saved), reader]) {
      await page.setViewportSize({ width: 1040, height: 570 })
      await page.setContent(source)
      await page.getByRole('button', { name: 'Continue' }).click()
      for (const width of [1040, 520]) {
        await page.setViewportSize({ width, height: 570 })
        const facts = await page.evaluate(() => {
          const cards = document.querySelector('#cards')!, feedback = document.querySelector('#feedback')!
          const reference = document.querySelector('#reference')!, button = document.querySelector('button')!
          return {
            columns: getComputedStyle(cards).gridTemplateColumns.split(' ').length,
            text: feedback.textContent, font: getComputedStyle(feedback).fontSize,
            scrolls: reference.scrollHeight > reference.clientHeight && reference.clientHeight > 0,
            bottom: button.getBoundingClientRect().bottom, height: document.documentElement.scrollHeight,
          }
        })
        expect(facts.columns).toBe(width > 700 ? 2 : 1)
        expect(facts.text).toContain('longest normal feedback')
        expect(facts.font).toBe('22px')
        expect(facts.scrolls).toBe(true)
        expect(facts.bottom).toBeLessThanOrEqual(570)
        expect(facts.height).toBe(570)
        const observed = await page.evaluate<HtmlPageState>(htmlActionScript({ type: 'observe' }))
        expect(observed.elements).toContainEqual(expect.objectContaining({ tag: 'button', label: 'Continue' }))
        expect(observed.observationIssues?.some(issue => issue.kind === 'clipped-control') ?? false).toBe(false)
      }
    }
    expect(errors).toEqual([])
    expect(requests).toEqual([])
    expect(h.snapshot().files['index.html']).toBe(markup)
  } finally { await browser.close() }
})

it('reports a visibly clipped action without rewriting its authored layout', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    for (const [height, target] of [[28, 'Continue'], [14, 'button'], [0, null]] as const) {
      await page.setContent(`<nav style="height:${height}px;overflow:hidden"><button style="height:48px">Continue</button></nav>`)
      const before = await page.content()
      const observed = await page.evaluate<HtmlPageState>(htmlActionScript({ type: 'observe' }))
      const issues = observed.observationIssues?.filter(issue => issue.kind === 'clipped-control') ?? []
      if (target === null) expect(issues).toEqual([])
      else expect(issues).toEqual([{ kind: 'clipped-control', target, visibleFraction: Math.round(100 * height / 48) / 100 }])
      if (height === 14) expect(observed.elements).toContainEqual(expect.objectContaining({ tag: 'button', label: '', text: '' }))
      expect(await page.content()).toBe(before)
    }
    for (const top of [-16, -4, 0]) {
      await page.setContent(`<nav style="height:80px;border:20px solid;overflow:hidden;position:relative;transform:scale(1.5);transform-origin:0 0">
        <button style="position:absolute;top:${top}px;left:20px;height:10px;padding:0;margin:0;font:10px/10px Arial">Continue</button></nav>`)
      const observed = await page.evaluate<HtmlPageState>(htmlActionScript({ type: 'observe' }))
      const button = observed.elements.find(element => element.tag === 'button')
      if (top === -16) expect(button).toBeUndefined()
      else expect(button?.rect.height).toBeCloseTo((10 + top) * 1.5)
      const issues = observed.observationIssues?.filter(issue => issue.kind === 'clipped-control') ?? []
      expect(issues).toEqual(top === -4 ? [{ kind: 'clipped-control', target: 'Continue', visibleFraction: 0.6 }] : [])
    }
  } finally { await browser.close() }
})
