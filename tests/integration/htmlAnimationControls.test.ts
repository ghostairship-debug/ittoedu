// @vitest-environment node
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { hasAnimationControls, setAnimationControls } from '../../src/renderer/documentFiles/html/htmlAnimationControls'

it('adds only one local script and removes only the owned source span', () => {
  const source = '<html>\r\n<body><p data-cw-animation-controls="css-v1">Keep</p>' +
    '<script data-cw-animation-controls="css-v1">window.userScript = true</script>' +
    '<script>const marker = \'<script data-cw-animation-controls="css-v1">\'; const text = "</body>"</script>' +
    '<!-- <script data-cw-animation-controls="css-v1"></script> -->\r\n</body></html>'
  expect(hasAnimationControls(source)).toBe(false)
  expect(setAnimationControls(source, false)).toBe(source)
  for (const input of [source, '<div>Fragment</div>']) {
    const enabled = setAnimationControls(input, true)
    expect(hasAnimationControls(enabled)).toBe(true)
    expect(setAnimationControls(enabled, true)).toBe(enabled)
    expect(setAnimationControls(enabled, false)).toBe(input)
  }
})

it('picks up DOMContentLoaded and onload openings once without taking over later answer effects', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(2500)
    const style = '<style>@keyframes a{to{opacity:0}}.go{animation:a 8s linear}</style>'
    const bar = page.getByRole('group', { name: '过场播放' })
    for (const opening of [
      '<body onload="document.body.classList.add(\'go\')">开场</body>',
      '<body>开场<script>document.addEventListener("DOMContentLoaded", () => document.body.classList.add("go"))</script></body>',
    ]) {
      await page.setContent(setAnimationControls(style + opening, true))
      await bar.getByRole('slider').fill('3')
      expect(await page.locator('body').evaluate(node => Number(getComputedStyle(node).opacity))).toBeCloseTo(.625)
      expect(await bar.count()).toBe(1)
    }
    const host = page.locator('div[data-cw-animation-controls]')
    expect(await host.evaluate(node => getComputedStyle(node).bottom)).toBe('12px')
    await page.evaluate(() => document.documentElement.style.setProperty('--cw-playback-bottom', '70px'))
    expect(await host.evaluate(node => getComputedStyle(node).bottom)).toBe('70px')
    const frames = () => page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await page.setContent(setAnimationControls(style + '<button onclick="this.classList.add(\'go\')">答题</button>', true))
    await frames()
    await page.getByText('答题').click()
    await frames()
    expect(await page.locator('button').evaluate(node => node.getAnimations()[0]?.playState)).toBe('running')
    expect(await bar.count()).toBe(0)
  } finally { await browser.close() }
}, 20000)

it('scrubs finite CSS effects offline on one clock, preserving game inputs and independent animation clocks', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 760, height: 500 } })
    page.setDefaultTimeout(3000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const source = `<!doctype html><style>
      @keyframes move {from{transform:translateX(0)} to{transform:translateX(80px)}}
      #fast{animation:move 4s linear}
      #slow{animation:move 8s linear forwards}
      #delay{animation:move 2s 2s linear both}
      #loop{animation:move 3s infinite}
      #parked{animation:move 30s paused}
      .correct{animation:move 12s}
      #piece{width:64px;height:40px;background:teal}
    </style><body>
    <div id="fast">Fast</div><div id="slow">Slow</div><div id="delay">Delay</div>
    <div id="loop">Loop</div><div id="parked">Paused</div><div id="js">Script</div>
    <button id="answer">答题</button><div id="piece"></div>
    <script>
      const piece = document.querySelector('#piece')
      piece.onpointerdown = e => piece.setPointerCapture(e.pointerId)
      piece.onpointermove = e => { if (piece.hasPointerCapture(e.pointerId)) piece.style.translate = '50px' }
      document.querySelector('#answer').onclick = e => e.currentTarget.classList.add('correct')
      document.querySelector('#js').animate({ opacity: [0.1,1] }, 20000)
      window.ticks = 0
      setInterval(() => window.ticks++, 40)
    </script></body>`
    await page.setContent(setAnimationControls(source, true))
    const bar = page.getByRole('group', { name: '过场播放' })
    const press = (name: string) => bar.getByRole('button', { name, exact: true }).click()
    const slider = bar.getByRole('slider', { name: '过场进度' })
    const seek = (seconds: number) => slider.evaluate((node, value) => {
      ;(node as HTMLInputElement).valueAsNumber = value
      node.dispatchEvent(new Event('input', { bubbles: true }))
    }, seconds)
    const positions = () => page.evaluate(() => ['fast', 'slow', 'delay'].map(id =>
      Math.round(new DOMMatrixReadOnly(getComputedStyle(document.getElementById(id)!).transform.replace('none', '') || undefined).m41)))
    await press('暂停')
    expect(await slider.getAttribute('max')).toBe('8')
    expect(await page.locator('[data-html-preview-edit-markers]').count()).toBe(1)
    for (const [seconds, expected] of [[3, [60, 30, 40]], [7, [0, 70, 80]], [3, [60, 30, 40]], [1, [20, 10, 0]]] as const) {
      await seek(seconds)
      expect(await positions()).toEqual(expected)
    }
    await seek(4.2)
    await press('倒放')
    await expect.poll(async () => (await positions())[0]).toBeGreaterThan(15)
    await press('暂停')
    expect((await positions())[1]).toBeLessThan(42)
    await press('回到起点')
    expect(await positions()).toEqual([0, 0, 0])
    await press('继续')
    await expect.poll(async () => (await positions())[1]).toBeGreaterThan(0)
    const track = (await slider.boundingBox())!
    await page.mouse.move(track.x + track.width / 3, track.y + track.height / 2)
    await page.mouse.down()
    await page.mouse.move(track.x + track.width * .75, track.y + track.height / 2, { steps: 3 })
    await page.mouse.up()
    expect((await positions())[1]).toBeGreaterThan(50)
    const stopped = await positions()
    const ticks = () => page.evaluate(() => (window as Window & { ticks?: number }).ticks!)
    const before = await ticks()
    await press('收起播放条')
    expect(await slider.isVisible()).toBe(false)
    await page.getByText('答题').click()
    const piece = page.locator('#piece'), box = (await piece.boundingBox())!
    await page.mouse.move(box.x + 6, box.y + 5)
    await page.mouse.down()
    await page.mouse.move(box.x + 56, box.y + 5)
    await page.mouse.up()
    expect((await piece.boundingBox())!.x - box.x).toBe(50)
    await press('展开播放条')
    expect(await slider.isVisible()).toBe(true)
    await expect.poll(ticks).toBeGreaterThan(before)
    expect(await positions()).toEqual(stopped)
    expect(await page.evaluate(() => ['loop', 'parked', 'js', 'answer'].map(id =>
      document.getElementById(id)!.getAnimations()[0]?.playState))).toEqual(['running', 'paused', 'running', 'running'])
    await page.setContent(setAnimationControls('<body><button>Quiz</button></body>', true))
    expect(await bar.count()).toBe(0)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20000)
