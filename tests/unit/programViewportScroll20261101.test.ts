// @vitest-environment node
import { expect, it } from 'vitest'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('lets the program document own scrolling without an inline iframe baseline creating a second scrollbar', async () => {
  const html = '<!doctype html><html><head><style>body{margin:0;font:16px sans-serif}main{height:1200px}button{margin-top:1100px}</style></head><body><main><button id="end" onclick="this.textContent=\'reached\'">End of document</button></main></body></html>'
  const f = await htmlGlxFixture(html)
  const published = await f.reopen((await f.workflow({ slides: [html, '<h1>Second</h1>'] })).documentId)
  const page = await f.offline(published)
  await page.setViewportSize({ width: 1000, height: 750 })
  const owner = page.locator('[data-page="start"]')
  const frame = owner.locator('iframe')
  const end = frame.contentFrame().locator('#end')
  await end.waitFor()
  const geometry = await owner.evaluate(element => {
    const iframe = element.querySelector('iframe')!
    return {
      extraWidth: element.scrollWidth - element.clientWidth,
      extraHeight: element.scrollHeight - element.clientHeight,
      frameWidth: iframe.offsetWidth - element.clientWidth,
      frameHeight: iframe.offsetHeight - element.clientHeight,
    }
  })
  expect(geometry).toEqual({ extraWidth: 0, extraHeight: 0, frameWidth: 0, frameHeight: 0 })
  await end.click()
  expect(await end.textContent()).toBe('reached')
  expect(await frame.contentFrame().locator('body').evaluate(() => document.scrollingElement!.scrollTop)).toBeGreaterThan(0)
  expect(await owner.evaluate(element => element.scrollTop)).toBe(0)
})
