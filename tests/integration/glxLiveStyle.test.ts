// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { writeLiveStyle } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { compileDelivery } from '../../src/core/delivery'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('程序生成的当前记录在排序与离线交付后保留自由位移，原有点击和相邻记录不变', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const source = `<!doctype html><head><style>
    @layer components { #groups .sample{translate:10px !important; rotate:8deg !important} }
    article{padding:30px}
  </style></head><body><main id="groups"></main><script>
    function paint(order) {
      document.querySelector('main').innerHTML = order.map((id, i) =>
        '<article data-region-id="zone/'+id+'" data-index="'+i+'"><button class="sample">Label</button></article>').join('')
    }
    paint(['north'])
    document.addEventListener('click',e=>document.title=e.target.closest('article').dataset.regionId)
  </script></body>`
  await page.setContent(source)
  const hit = await page.locator('button').evaluate(liveTarget as (el: Element) => ReturnType<typeof liveTarget>)
  expect(hit?.selector).toContain('[data-region-id="zone/north"]')
  expect(hit?.selector).not.toContain('data-index')
  const edited = writeLiveStyle(source, hit!, { translate: '25px -13px', rotate: '28deg' })
  const { html } = await compileDelivery(edited)
  await page.setContent(html)
  await page.evaluate('paint(["south","north"])')
  const buttons = page.locator('button')
  expect(await buttons.evaluateAll(nodes => nodes.map(n => [getComputedStyle(n).translate, getComputedStyle(n).rotate])))
    .toEqual([['10px', '8deg'], ['25px -13px', '28deg']])
  await buttons.nth(1).click()
  expect(await page.title()).toBe('zone/north')
})
