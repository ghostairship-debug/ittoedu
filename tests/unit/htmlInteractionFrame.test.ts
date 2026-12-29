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
