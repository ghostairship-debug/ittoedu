// @vitest-environment node
import { expect, it } from 'vitest'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('keeps nested input, dialog and event state alive across real GLX frame navigation and honors cancelled actions', async () => {
  const child = `<input aria-label="子输入"><button id="publish">通知上级</button>
    <script>
      document.querySelector('button').onclick = () => parent.postMessage({count:1}, '*')
    </script>`
  const first = `<!doctype html><html><body>
    <input aria-label="主输入"><button data-jump="page-2" id="next">下一步</button>
    <button id="open">打开提示</button><dialog><form method="dialog"><button>关闭</button></form></dialog>
    <output>0</output><iframe title="嵌套" srcdoc="${child.replaceAll('"', '&quot;')}"></iframe>
    <script>
      window.runs = (window.runs||0) + 1
      let clicks = 0, events = 0
      document.querySelector('#open').onclick = () => document.querySelector('dialog').showModal()
      document.querySelector('#next').onclick = () => ++clicks > 1
      window.addEventListener('message', event => {
        if(event.source !== document.querySelector('iframe').contentWindow) return
        document.querySelector('output').textContent = events += event.data.count
      })
    </script></body></html>`
  const second = '<h1>第二页</h1><button id="back" onclick="window.reader.go(\'start\')">返回</button>'
  const f = await htmlGlxFixture(first)
  const saved = await f.reopen((await f.workflow({ slides: [first, second] })).documentId)
  const page = await f.offline(saved)
  const original = page.frameLocator('[data-page="start"] > iframe')
  const nested = original.frameLocator('iframe[title="嵌套"]')
  const next = page.frameLocator('[data-page="page-2"] > iframe')
  const mainField = original.getByLabel('主输入'), childField = nested.getByLabel('子输入')
  await mainField.fill('保留正文')
  await childField.fill('保留子输入')
  await nested.locator('#publish').click()
  await expect.poll(() => original.locator('output').innerText()).toBe('1')
  await original.locator('#open').click()
  expect(await original.getByRole('dialog').isVisible()).toBe(true)
  await original.getByRole('button', { name: '关闭' }).click()
  expect(await original.getByRole('dialog').isVisible()).toBe(false)
  await original.locator('#next').click()
  expect(await page.locator('[data-page="start"]').isVisible()).toBe(true)
  expect(await page.locator('[data-page="page-2"]').isVisible()).toBe(false)
  await original.locator('#next').click()
  expect(await next.locator('h1').innerText()).toBe('第二页')
  expect(await page.locator('[data-page="start"]').isVisible()).toBe(false)
  expect(await next.locator('body').evaluate(() => {
    try { Reflect.get(window, 'reader').go('missing'); return '' }
    catch (error) { return String(error) }
  })).toContain('未知页面')
  expect(await page.locator('[data-page="page-2"]').isVisible()).toBe(true)
  await next.locator('#back').click()
  expect(await mainField.inputValue()).toBe('保留正文')
  expect(await childField.inputValue()).toBe('保留子输入')
  expect(await original.locator('body').evaluate(() => Reflect.get(window, 'runs'))).toBe(1)
  await nested.locator('#publish').click()
  await expect.poll(() => original.locator('output').innerText()).toBe('2')
})
