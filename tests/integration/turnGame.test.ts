// @vitest-environment node
import { expect, it } from 'vitest'
import { readTurn } from '../../src/main/workbench/execution/turnGame'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('keeps the opening action separate from the authored script', () => {
  expect(readTurn('{"click":"移动","text":"已走 1"}')).toBeUndefined()
  expect(readTurn('{"click":"移动","text":"已走 1"}\n```js\n```')).toBeUndefined()
  expect(readTurn('{"click":"移动"}\nconst game={}')).toEqual(readTurn('const game={}'))
  const authored = readTurn('{"click":"移动","text":"已走 1","path":"elsewhere"}\r\n```js\nconst s="</script>"\n```')!
  expect(authored.steps).toEqual([{ action: 'click', target: { label: '移动' }, expect: { text: '已走 1' } }])
  expect(authored.content).not.toContain('elsewhere')
  expect(authored.content.match(/<\/script>/gi)).toHaveLength(1)
})

it('passes standalone HTML through without adding the turn shell', () => {
  const html = '<!doctype html><canvas></canvas><script>let game = true</script>'
  expect(readTurn(html)?.content).toBe(html)
  expect(readTurn('```html\n' + html + '\n```')?.content).toBe(html)
})

it('button and key actions share one turn without a check header and stay locked until restart', async () => {
  const { content, steps } = readTurn(`
    const game={title:'两次落子',keys:{'落子':'Space','重新开始':'KeyR'},help:'第二次结束',color:'#ff8532'}
    let n=0
    function play(a){
      if(a==='落子')n++
      return [['已走 '+n,'余下 '+(2-n)],n>=2?'通关':'']
    }
    function paint(ctx){
      ctx.rect(n*100,0,100,100)
      ctx.fill()
    }`)!
  expect(steps).toBeUndefined()
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 640 }, hasTouch: true })
    await page.route('https://board.test/', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: content }))
    await page.goto('https://board.test/')
    const move = page.getByRole('button', { name: '落子', exact: true })
    const status = () => page.locator('output').first().textContent()
    await move.tap()
    expect(await page.locator('output').allTextContents()).toEqual(['已走 1', '余下 1'])
    expect(await status()).toBe('已走 1')
    const painted = () => page.locator('canvas').evaluate(el =>
      [20, 120, 220].map(x => (el as HTMLCanvasElement).getContext('2d')!.getImageData(x, 20, 1, 1).data[3]))
    expect(await painted()).toEqual([0, 255, 0])
    await page.keyboard.press('Space')
    expect(await status()).toBe('已走 2')
    expect(await page.getByText('通关', { exact: true }).isVisible()).toBe(true)
    expect(await move.isDisabled()).toBe(true)
    expect(await painted()).toEqual([0, 0, 255])
    await page.keyboard.press('Space')
    expect(await status()).toBe('已走 2')
    expect(await page.getByText('通关', { exact: true }).isVisible()).toBe(true)
    expect(await page.getByRole('button', { name: '重新载入' }).count()).toBe(1)
    await Promise.all([page.waitForEvent('load', { timeout: 3000 }), page.keyboard.press('r')])
    expect(await status()).toBe('已走 0')
    expect(await painted()).toEqual([255, 0, 0])
    await page.keyboard.press('Space')
    expect(await status()).toBe('已走 1')
    await page.getByRole('button', { name: '重新载入' }).focus()
    await Promise.all([page.waitForEvent('load', { timeout: 3000 }), page.keyboard.press('Space')])
    expect(await status()).toBe('已走 0')
  } finally { await browser.close() }
}, 15_000)

it('uses the authored restart turn for saved games, including after the ending', async () => {
  const { content } = readTurn(`{"click":"前进","text":"剩余 1"}
    const game={title:'雪路',keys:{'前进':'ArrowUp','从头玩':'KeyR'},restart:'从头玩'}
    let n=Number(localStorage.getItem('steps')??2)
    function play(a){
      if(a==='从头玩')n=2
      if(a==='前进')n--
      localStorage.setItem('steps',String(n))
      return [['剩余 '+n],n===0?'已到家':'']
    }
    function paint(){}`)!
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ hasTouch: true })
    await page.route('https://board.test/', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: content }))
    await page.goto('https://board.test/')
    await page.evaluate(() => localStorage.setItem('other', 'keep'))
    const advance = page.getByRole('button', { name: '前进' })
    const restart = page.getByRole('button', { name: '从头玩', exact: true })
    const status = () => page.locator('output').textContent()
    expect(await page.getByRole('button').count()).toBe(2)
    expect(await page.locator('header button').textContent()).toBe('从头玩')
    await advance.tap()
    await page.reload()
    expect(await status()).toBe('剩余 1')
    await advance.tap()
    expect(await advance.isDisabled()).toBe(true)
    await restart.tap()
    expect(await status()).toBe('剩余 2')
    expect(await advance.isEnabled()).toBe(true)
    expect(await page.locator('strong').textContent()).toBe('')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    expect(await advance.isDisabled()).toBe(true)
    await page.keyboard.press('r')
    expect(await advance.isEnabled()).toBe(true)
    await page.reload()
    expect(await status()).toBe('剩余 2')
    expect(await page.evaluate(() => localStorage.getItem('other'))).toBe('keep')
  } finally { await browser.close() }
}, 15_000)

it('places four arrow actions by key code on phones while keeping their authored names', async () => {
  const { content } = readTurn(`{"click":"向西","text":"向西"}
    const game={title:'风向',keys:{'向东':'ArrowRight','撤销':'','向南':'ArrowDown','向北':'ArrowUp','向西':'ArrowLeft'}}
    function play(a){return [[a || '出发'],'']}
    function paint(){}`)!
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true })
    await page.setContent(content)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const center = (name: string) => button(name).evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x: x + width / 2, y: y + height / 2 }
    })
    const [up, left, right, down] = await Promise.all([center('向北'), center('向西'), center('向东'), center('向南')])
    expect(up.x).toBeCloseTo(down.x)
    expect(left.y).toBeCloseTo(right.y)
    expect(up.y).toBeLessThan(left.y)
    expect(down.y).toBeGreaterThan(left.y)
    expect(left.x).toBeLessThan(up.x)
    expect(right.x).toBeGreaterThan(up.x)
    await page.touchscreen.tap(left.x, left.y)
    expect(await page.locator('output').textContent()).toBe('向西')
    await page.keyboard.press('ArrowRight')
    expect(await page.locator('output').textContent()).toBe('向东')
    await button('撤销').tap()
    expect(await page.locator('output').textContent()).toBe('撤销')
  } finally { await browser.close() }
}, 15_000)

it('animates without replaying a turn and keeps the ending action playable', async () => {
  const { content } = readTurn(`{"click":"走","text":"步数 1"}
    const game={title:'风车',height:720,keys:{'走':'KeyW','下一关':'Enter'}}
    let step=0
    function play(a){
      if(a==='走')step++
      if(a==='下一关')step=0
      return [['步数 '+step],step===2?'到站':'',{ms:a==='走'?400:0,primary:'下一关'}]
    }
    function paint(ctx,t){ctx.fillRect((step-1+t)*100,700,12,12)}`)!
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'no-preference' })
    const now = Date.UTC(2026, 11, 25)
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 1000)
    await page.setContent(content)
    const ink = (x: number) => page.locator('canvas').evaluate((el, x) =>
      (el as HTMLCanvasElement).getContext('2d')!.getImageData(x, 704, 1, 1).data[3], x)
    await page.keyboard.press('w')
    await page.clock.runFor(200)
    expect(await ink(55)).toBe(255)
    await page.keyboard.press('w')
    await page.clock.runFor(450)
    expect(await ink(205)).toBe(255)
    expect(await page.locator('output').textContent()).toBe('步数 2')
    expect(await page.locator('.ending button').textContent()).toContain('下一关')
    await page.keyboard.press('Enter')
    expect(await page.locator('output').textContent()).toBe('步数 0')
    expect(await page.locator('nav button').count()).toBe(2)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.keyboard.press('w')
    expect(await ink(105)).toBe(255)
  } finally { await browser.close() }
}, 15_000)
