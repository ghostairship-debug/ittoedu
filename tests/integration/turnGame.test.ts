// @vitest-environment node
import { expect, it } from 'vitest'
import { readTurn } from '../../src/main/workbench/execution/turnGame'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('keeps the opening action separate from the authored script', () => {
  expect(readTurn('{"click":"移动","text":"已走 1"}')).toBeUndefined()
  expect(readTurn('{"click":"移动","text":"已走 1"}\n```js\n```')).toBeUndefined()
  expect(readTurn('{"click":"移动"}\nconst game={}')).toBeUndefined()
  const authored = readTurn('{"click":"移动","text":"已走 1","path":"elsewhere"}\r\n```js\nconst s="</script>"\n```')!
  expect(authored.steps).toEqual([{ action: 'click', target: { label: '移动' }, expect: { text: '已走 1' } }])
  expect(authored.content).not.toContain('elsewhere')
  expect(authored.content.match(/<\/script>/gi)).toHaveLength(1)
})

it('button and key actions share one turn and both stay locked until restart', async () => {
  const { content } = readTurn(`{"click":"落子","text":"已走 1"}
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
    expect(await page.getByRole('button', { name: '重新开始' }).count()).toBe(1)
    await Promise.all([page.waitForEvent('load', { timeout: 3000 }), page.keyboard.press('r')])
    expect(await status()).toBe('已走 0')
    expect(await painted()).toEqual([255, 0, 0])
    await page.keyboard.press('Space')
    expect(await status()).toBe('已走 1')
    await page.getByRole('button', { name: '重新开始' }).focus()
    await Promise.all([page.waitForEvent('load', { timeout: 3000 }), page.keyboard.press('Space')])
    expect(await status()).toBe('已走 0')
  } finally { await browser.close() }
}, 15_000)
