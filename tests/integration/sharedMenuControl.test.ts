// @vitest-environment node
import { readFile } from 'node:fs/promises'
import type { Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { sharedPageSource } from '../../src/core/v2/sharedPageSource'
import { applyCollectionPageEdit, inspectCollectionPages } from '../../src/shared/html/htmlCollectionPages'
import { sharedPageBridge } from '../../src/shared/html/v2/sharedPageBridge'
import type { sharedMenuControl } from '../../src/shared/html/v2/sharedMenuControl'
import { launchTestChromium } from '../helpers/launchTestChromium'

declare const control: ReturnType<typeof sharedMenuControl>
declare const turns: (number | null)[]

async function open(page: Page, source: string, keys?: string[] | Record<number,string>) {
  const bridge = sharedPageBridge(source, 'menu', keys)
  await page.addInitScript({ content: `
    ${bridge.script}
    window.control = globalThis[Symbol.for('guoling.pages')]
    window.turns = []
    addEventListener('message', e => {
      if (e.data?.type === 'glx.view.changed') turns.push(e.data.index ?? null)
    })
  ` })
  await page.route('https://menu.test/', route => route.fulfill({ contentType: 'text/html;charset=utf-8', body: bridge.source }))
  await page.goto('https://menu.test/')
}

it('keeps the opening screen, observes guarded menu turns and never guesses an action', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await open(page, `<main data-screen="start"></main><script>
    const root = document.querySelector('main')
    let calls = 0
    function navigate({screen, id}) {
      setTimeout(() => {
        root.dataset.screen = screen
        root.innerHTML = screen === 'start'
          ? '<button data-route-key="pick" data-id="b"><span>Forest</span></button>' +
            '<button data-route-key="pick" data-id="a">Shore</button>' +
            '<button data-route-key="pick" data-id="c" disabled>Night</button>' +
            '<button data-route-key="pick" data-id="d">Guarded</button>' +
            '<form><button data-route-key="pick" data-id="d">Submit</button></form>' +
            '<button data-route-key="pick" hidden data-id="a">Hidden</button>' +
            '<button data-route-key="erase" data-id="b">Delete</button>'
          : '<button data-route-key="erase">Delete</button><button data-route-key="back">Back</button>' + id
      }, 5)
    }
    navigate({screen:'start'})
    document.addEventListener('click', event => {
      const node = event.target.closest('button')
      const action = node.dataset.routeKey
      const id = node.dataset.id
      document.body.dataset.calls = ++calls
      if (action === 'pick' && id !== 'd') navigate({screen:'detail',id})
      if (action === 'back') navigate({screen:'start'})
      if (action === 'erase') { calls += 100; navigate({screen:'start'}) }
    })
  </script>`, {1:'a',3:'d'})
  await page.getByText('Forest').waitFor()
  const calls = () => page.locator('body').getAttribute('data-calls')
  const show = (i: number, key: string) => page.evaluate(([index, id]) => control.show(index, id), [i, key] as const)
  expect(await page.evaluate(() => control.current())).toBeUndefined()
  expect(await show(0, 'a')).toBe(false)
  expect(await show(2, 'c')).toBe(false)
  expect(await show(4, 'missing')).toBe(false)
  expect(await calls()).toBeNull()
  await page.getByText('Forest').click()
  await expect.poll(() => page.evaluate(() => turns)).toEqual([0])
  expect(await show(1, 'a')).toBe(true)
  expect(await show(1, 'a')).toBe(true)
  expect(await page.locator('main').innerText()).toContain('Backa')
  expect(await calls()).toBe('3')
  await page.getByText('Back').click()
  await expect.poll(() => page.evaluate(() => turns)).toEqual([0, null])
  expect(await show(3, 'd')).toBe(false)
  expect(await page.evaluate(() => control.current())).toBeUndefined()
  expect(await calls()).toBe('5')
})

it('checks a live menu lock before leaving the original detail screen', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await open(page, `<main data-page="root"></main><script>
    const root = document.querySelector('main')
    const app = {
      locked: false,
      navigate({ page, item }) {
        root.dataset.page = page
        root.innerHTML = page === 'root'
          ? '<button data-page="enter" data-item="red">Red</button><button data-page="enter" data-item="blue">Blue</button>'
          : '<button data-page="home">Home</button><button data-page="toggle">Toggle</button>' + item
      },
      route(node) {
        const action = node.dataset.page, blocked = this.locked
        if (action === 'home') this.navigate({ page: 'root' })
        if (action === 'enter' && !blocked) this.navigate({ page: 'room', item: node.dataset.item })
        if (action === 'toggle') this.locked = !this.locked
      },
    }
    app.navigate({ page: 'root' })
    document.addEventListener('click', event => app.route(event.target))
  </script>`)
  expect(await page.evaluate(() => control.show(0))).toBe(true)
  await page.getByText('Toggle').click()
  expect(await page.evaluate(() => control.show(1))).toBe(false)
  expect(await page.locator('main').textContent()).toContain('red')
  expect(await page.evaluate(() => control.current())).toBe(0)
  await page.getByText('Toggle').click()
  expect(await page.evaluate(() => control.show(1))).toBe(true)
  expect(await page.locator('main').textContent()).toContain('blue')
})

it.runIf(process.env.GUOLING_MENU_HTML)('navigates real menu records before and after duplication and reordering', async () => {
  const source = await readFile(process.env.GUOLING_MENU_HTML!, 'utf8')
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const duplicated = applyCollectionPageEdit(source, { kind: 'duplicate', id: '0' })!
  const ids = inspectCollectionPages(duplicated)!.pages.map(entry => entry.id).reverse()
  const reordered = applyCollectionPageEdit(duplicated, { kind: 'order', ids })!
  for (const html of [source, reordered]) {
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const { pages } = inspectCollectionPages(html)!
    const keys = sharedPageSource(html)!.pages.map(entry => entry.key!)
    expect(keys).toEqual(pages.map(entry => entry.id))
    await open(page, html, keys)
    const home = page.locator('[data-route=home]')
    const deck = page.locator('[data-route=deck]')
    await home.waitFor()
    const original = home.locator('button[data-do=deck] .ename')
    expect(await original.allTextContents()).toEqual(pages.map(entry => entry.title))
    await original.last().click()
    await expect.poll(() => page.evaluate(() => turns)).toEqual([pages.length - 1])
    await deck.locator('button[data-do=list]').first().click()
    await page.locator('[data-route=list]').waitFor()
    expect(await page.evaluate(() => control.current())).toBe(pages.length - 1)
    for (const [index, entry] of pages.entries()) {
      expect(await page.evaluate(args => control.show(args.index, args.key), { index, key: entry.id })).toBe(true)
      expect(await page.evaluate(() => control.current())).toBe(index)
      expect(await deck.locator('.cap .title').innerText()).toBe(entry.title)
    }
    await page.keyboard.press('Escape')
    await home.waitFor()
    await expect.poll(() => page.evaluate(() => turns)).toEqual([pages.length - 1, null])
    if (html === source) {
      expect(await page.evaluate(() => control.show(0))).toBe(true)
      await deck.locator('button[data-do=group]').first().click()
      await page.locator('button[data-do=roll]').first().click()
      const result = page.locator('[data-route=result] .dicelabel')
      const roll = await result.innerText()
      expect(await page.evaluate(() => control.show(1))).toBe(false)
      expect(await page.evaluate(() => control.current())).toBe(0)
      expect(await result.innerText()).toBe(roll)
    }
    expect(errors).toEqual([])
    await page.close()
  }
}, 15000)
