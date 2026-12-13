import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { chromium } from 'playwright'

// 导出件单独放置。每份开新进程和断网配置，只给页面发送鼠标和键盘输入。
export async function play(file, route) {
  const out = await mkdtemp(resolve('output/q14/glxcheck/play-'))
  console.log('PLAY', out)
  const alone = join(out, 'alone'), html = join(alone, 'index.html')
  await mkdir(alone)
  await copyFile(file, html)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const viewport = { width: 1440, height: 810 }
  const page = await browser.newPage({ viewport, offline: true })
  page.setDefaultTimeout(5000)
  const report = { start: new Date().toISOString(), viewport, chrome: browser.version(),
    playwright: createRequire(import.meta.url)('playwright/package.json').version,
    offline: true, errors: [], external: [], steps: [] }
  const trace = request => {
    if (/^(?:https?|wss?):/i.test(request.url())) report.external.push(new URL(request.url()).origin)
  }
  page.on('request', trace)
  page.on('websocket', trace)
  page.on('pageerror', error => report.errors.push(error.message.slice(0, 200)))
  page.on('console', line => { if (line.type() === 'error') report.errors.push(line.text().slice(0, 200)) })
  const wait = ms => page.waitForTimeout(ms)
  const find = async (selector, n = 0, optional = false) => {
    for (let retry = 0; retry < (optional ? 1 : 40); retry++) {
      for (const frame of page.frames()) {
        const item = frame.locator(selector).filter({ visible: true }).nth(n)
        if (await item.isVisible().catch(() => false)) {
          if (frame !== page.mainFrame() && !await frame.frameElement().then(el => el.isVisible()).catch(() => false)) continue
          return item
        }
      }
      await wait(120)
    }
    if (!optional) throw Error('未找到 ' + selector + ' #' + n)
  }
  const photo = name => page.screenshot({ path: join(out, name + '.jpg'), type: 'jpeg', quality: 92,
    timeout: name === '3-arrival' ? 45000 : 5000 })
  const record = async (name, data) => {
    await photo(name)
    report.steps.push({ frame: name, ...data })
  }
  const key = async key => {
    report.steps.push({ key })
    await page.keyboard.press(key)
    await wait(520)
  }
  const wheel = async (x, y, amount) => {
    report.steps.push({ wheel: amount, point: [x, y] })
    await page.mouse.move(x, y)
    await page.mouse.wheel(0, amount)
    await wait(420)
  }
  const capture = async (name, locate, inspect) => {
    const anchor = await find(locate)
    await wait(360)
    const state = await anchor.evaluate(inspect)
    await record(name, state)
    return state
  }
  const center = async item => {
    const frame = await (await item.elementHandle()).ownerFrame()
    if (frame === page.mainFrame()) {
      const r = await item.boundingBox()
      return [r.x + r.width / 2, r.y + r.height / 2]
    }
    // 讲演画布缩放后，按 iframe 实际尺寸换算内部坐标。
    const outer = await (await frame.frameElement()).boundingBox()
    const [x, y] = await item.evaluate(el => {
      const r = el.getBoundingClientRect()
      return [(r.x + r.width / 2) / innerWidth, (r.y + r.height / 2) / innerHeight]
    })
    return [outer.x + outer.width * x, outer.y + outer.height * y]
  }
  const press = async (text, x, y) => {
    report.steps.push({ click: text, point: [Math.round(x), Math.round(y)] })
    await page.mouse.click(x, y)
    await wait(280)
  }
  const click = async (selector, n = 0) => {
    const item = await find(selector, n)
    const text = (await item.innerText()).trim()
    let [x, y] = await center(item)
    for (let i = 0; i < 3 && (y < 0 || y >= viewport.height); i++) {
      const scroll = y < 0 ? -360 : 360
      await page.mouse.move(720, 405)
      await page.mouse.wheel(0, scroll)
      await wait(400)
      const frame = 'scroll-' + report.steps.length
      await photo(frame)
      report.steps.push({ scroll, frame })
      ;[x, y] = await center(item)
    }
    if (x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) throw Error('点击目标在屏外 ' + text)
    await press(text, x, y)
  }
  try {
    await page.goto(pathToFileURL(html).href)
    await route({ capture, find, click, wait, key, wheel, record, photo, press, center })
  } catch (error) {
    report.failure = error.message
    await photo('stop').catch(() => {})
    throw error
  } finally {
    report.end = new Date().toISOString()
    await writeFile(join(out, 'play.json'), JSON.stringify(report, null, 2) + '\n')
    await browser.close()
    console.log(report.steps.length, '步', report.errors, report.external)
  }
}
