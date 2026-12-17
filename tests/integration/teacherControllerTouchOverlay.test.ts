// @vitest-environment node
import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'

it('activates a scaled console button once after two-finger panning above a live iframe slider', async () => {
  const fixture = await build({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
    import { mount } from './src/components/teacher-controller/defaultController'
    import { defaultTeacherControllerConfig } from './src/shared/teacherControllerConfig'
    const frame = document.querySelector('iframe')
    const slider = '<input type="range" min="0" max="40" value="23" style="position:absolute;margin:0;top:558px;left:71px;width:280px;height:34px">'
    frame.src = URL.createObjectURL(new Blob([slider], {type:'text/html'}))
    const data = { ...defaultTeacherControllerConfig(), compact: true, collapsible: false, defaultCollapsed: false }
    data.buttons = data.buttons.filter(item => ['previous', 'next'].includes(item.id))
    const events = document.body.dataset
    const scope = { isActive: () => true, signal: new AbortController().signal, cleanup() {} }
    const host = {
      read: () => ({ interactive:true, zoom:3.5, scenes:[], muted:false, fullscreen:false }),
      canExecute: () => true, subscribe: () => () => {},
      async execute() { events.steps = String(Number(events.steps ?? 0) + 1); return true },
      moveBy(dx, dy) { events.dragged = 'true' },
      resetView() { events.reset = 'yes' },
    }
    mount({ root: document.querySelector('#controller'), instance: { id:'controls', data }, scope, teacherController:host })
  ` }, bundle: true, platform: 'browser', format: 'iife', target: 'es2022', write: false })
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined),
    args: ['--force-device-scale-factor=2'] })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, offline: true })
    await page.setContent(`<meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        body{margin:0}
        #stage{position:absolute;left:-49px;top:-32px;width:900px;height:810px;transform:scale(.948);transform-origin:0 0}
        iframe{width:100%;height:100%;border:0}
        #overlay{position:absolute;left:142.5px;top:509.75px;width:345px;height:64px;transform:scale(.3046875);transform-origin:0 0}
      </style>
      <div id="stage"><iframe sandbox="allow-scripts"></iframe></div>
      <div id="overlay"><div id="controller"></div></div>`)
    await page.addScriptTag({ content: fixture.outputFiles[0].text })
    const slider = page.frameLocator('iframe').locator('input')
    const button = (name: string) => page.locator(`button[data-control="${name}"]`)
    const cdp = await page.context().newCDPSession(page)
    const dispatch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...points: number[][]) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })) })
    expect(await slider.inputValue()).toBe('23')
    await dispatch('touchStart', [55, 740], [130, 740])
    await dispatch('touchMove', [120, 780], [195, 780])
    await dispatch('touchEnd')
    await button('zoom').tap()
    expect(await slider.inputValue()).toBe('23')
    expect(await button('reset-view').isVisible()).toBe(true)
    await button('reset-view').tap()
    expect(await page.locator('body').getAttribute('data-reset')).toBe('yes')
    await button('zoom').tap()
    expect(await button('reset-view').count()).toBe(0)

    const next = button('next'), box = (await next.boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await dispatch('touchStart', [x, y])
    await dispatch('touchMove', [x + 40, y + 16])
    await dispatch('touchEnd')
    expect(await page.locator('body').getAttribute('data-dragged')).toBe('true')
    await dispatch('touchStart', [x, y])
    await dispatch('touchCancel')
    expect(await page.locator('body').getAttribute('data-steps')).toBeNull()
    await next.tap()
    expect(await page.locator('body').getAttribute('data-steps')).toBe('1')
    await next.click()
    await next.press('Enter')
    expect(await page.locator('body').getAttribute('data-steps')).toBe('3')
    expect(await slider.inputValue()).toBe('23')
  } finally { await browser.close() }
}, 20000)
