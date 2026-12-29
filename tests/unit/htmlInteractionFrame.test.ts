// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('keeps local hotspots over the picture during drag and scale without moving unrelated controls', async () => {
  const bundle = await build({ stdin: { contents: `
    export { interactionFrame } from './src/shared/html/preview/interactionFrame'
    export { createDomAuthoring } from './src/shared/html/preview/authoringDom'
  `, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', globalName: 'Lab' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(`<style>
      .frame { position:relative; width:360px; height:160px; overflow:hidden }
      img { display:block; width:100%; height:100%; pointer-events:none }
      .area { position:absolute; left:60%; width:20%; top:20%; height:50%; background:none; border:none }
      .mask { position:absolute; inset:0; pointer-events:none }
      .pulse { position:relative; display:inline-block; color:transparent }
      canvas { position:absolute; inset:-30px; width:calc(100% + 60px); height:calc(100% + 60px); pointer-events:none }
    </style>
    <div class="frame" id="diagram"><picture><img alt="map" src="map.png"></picture>
      <div class="mask"></div><button class="area" onclick="this.textContent='OK'"></button></div>
    <div class="frame" id="card"><img alt="card" src="other.png"><button>Next</button></div>
    <div role="button" class="pulse">Label<canvas aria-hidden="true"></canvas></div>
    <svg width="120" height="120"><g role="button"><rect width="50" height="50"/></g></svg>`)
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    const result = await page.evaluate(() => {
      const { interactionFrame, createDomAuthoring } = (window as any).Lab
      const author = createDomAuthoring(document.body, { records: () => ({}), inlineGraphics: 'frame', interactionFrame })
      const image = document.querySelector('#diagram img')!
      const area = document.querySelector('.area')!
      const card = document.querySelector('#card img')!
      const svg = document.querySelector('svg')!
      const { authorKey } = author.describe(image)
      const before = image.getBoundingClientRect()
      const unrelated = card.getBoundingClientRect()
      author.previewGeometry(authorKey, { translateX: 80, translateY: 42 })
      const drag = image.getBoundingClientRect()
      author.previewGeometry(authorKey, { translateX: 80, translateY: 42, scaleX: .75, scaleY: .75 })
      const box = image.getBoundingClientRect(), button = area.getBoundingClientRect()
      const at = document.elementFromPoint(box.x + .7 * box.width, box.y + .45 * box.height)
      const hit = at === area
      author.previewGeometry(authorKey, null)
      const pulse = document.querySelector('.pulse')!
      const p = pulse.getBoundingClientRect()
      const effect = author.hit(p.x + p.width / 2, p.y + p.height / 2)
      const values = [interactionFrame(image).id, interactionFrame(card) === card, interactionFrame(svg) === svg,
        interactionFrame(document.querySelector('canvas')).className, drag.x - before.x, drag.y - before.y,
        box.width / before.width, (button.left - box.left) / box.width, hit, card.getBoundingClientRect().x === unrelated.x,
        image.getBoundingClientRect().x === before.x, area.getBoundingClientRect().width,
        effect?.node === pulse, author.targets(pulse).filter((node: Node) => author.visible(node)).map((node: Node) => node.nodeName)]
      author.dispose()
      return values
    })
    expect(result).toEqual(['diagram', true, true, 'pulse', 80, 42, .75, .6, true, true, true, 72, true, ['DIV']])
  } finally { await browser.close() }
})

it('maps image-relative AI rectangles to the original answer controls across save and resize', async () => {
  const bundle = await build({ stdin: { contents: `
    export { pictureHotspots } from './src/shared/html/preview/visualSelection'
    export { hotspotStyleEdits } from './src/renderer/documentFiles/html/htmlVisualEdits'
    export { applyVisualStyleEdits } from './src/shared/html/liveEdit'
  `, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', globalName: 'Lab' })
  const source = `<!doctype html><meta charset="utf-8"><style>
    .quiz { position:relative; width:60vw; translate:15px 0; scale:.8 }
    img { width:100%; height:200px }
    .answer { position:absolute; left:25%; top:20%; width:15%; height:40%; opacity:0;
      translate:-10% 4px; transform:translateX(-50%) }
  </style><div class="quiz">
    <img src="map.png"><button aria-label="first" class="answer" onclick="this.classList.add('tried')"></button>
  </div><button id="unrelated">Next</button>
  <svg width="540" height="180" viewBox="0 0 900 300" style="scale:.86">
    <g transform="translate(150 80) rotate(15)">
      <g role="button" aria-label="second" onclick="this.setAttribute('aria-pressed','true')">
        <rect x="20" y="10" width="150" height="90"/>
      </g>
    </g>
  </svg>`
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(source)
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    const edited = await page.evaluate(source => {
      const { pictureHotspots, hotspotStyleEdits, applyVisualStyleEdits } = (window as any).Lab
      const answer = document.querySelector<HTMLButtonElement>('.answer')!
      const initial = new WeakMap([[answer, answer.className]])
      answer.click()
      const labels = [], refused = []
      for (const tag of ['img', 'svg']) {
        const image = document.querySelector(tag)!
        const report = { rect: image.getBoundingClientRect(), hotspots: pictureHotspots(image, initial) }
        labels.push(report.hotspots.map((h: { label: string }) => h.label))
        const rect = { id: report.hotspots[0].id, x: .55, y: .22, width: .24, height: .5 }
        for (const moves of [[{ ...rect, id: 'unknown' }], [rect, rect], [{ ...rect, x: 1 }], [{ ...rect, width: 0 }]]) {
          try { hotspotStyleEdits(report, moves); refused.push(false) } catch { refused.push(true) }
        }
        const edits = hotspotStyleEdits(report, [{ ...rect, selector: '#unrelated', patch: { display: 'none' } }])
        source = applyVisualStyleEdits(source, edits).source
      }
      return { source, labels, refused }
    }, source)
    expect(edited.labels).toEqual([['first'], ['second']])
    expect(edited.refused).toEqual(Array(8).fill(true))
    await page.setContent(edited.source)
    await page.setViewportSize({ width: 940, height: 720 })
    for (const [tag, control] of [['img', '.answer'], ['svg', 'g[role]']]) {
      const image = (await page.locator(tag).boundingBox())!
      const area = (await page.locator(control).boundingBox())!
      expect((area.x - image.x) / image.width).toBeCloseTo(.55, 3)
      expect((area.y - image.y) / image.height).toBeCloseTo(.22, 3)
      expect(area.width / image.width).toBeCloseTo(.24, 3)
      expect(area.height / image.height).toBeCloseTo(.5, 3)
      await page.mouse.click(image.x + .67 * image.width, image.y + .47 * image.height)
    }
    expect(await page.locator('.answer.tried').count()).toBe(1)
    expect(await page.locator('g[role]').getAttribute('aria-pressed')).toBe('true')
    expect(await page.locator('#unrelated').isVisible()).toBe(true)
  } finally { await browser.close() }
})
