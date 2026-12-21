'use strict'
// Offline black-box trial. The only input copied into the empty directory is
// the page under test. Never read application state, edit its DOM or invoke handlers.
const { chromium } = require('playwright')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const [, , source, phase, output] = process.argv
assert(['r1', 'manual', 'r2', 'handoff'].includes(phase) && output, 'node reader.cjs <index.html> <r1|manual|r2|handoff> <new-output>')
const extended = phase === 'r2' || phase === 'handoff'
const owner = phase === 'r1' ? '溪桥戏社' : phase === 'handoff' ? '河岸工坊' : '雪岭剧坊'
const title = phase === 'handoff' ? '随车点名' : '巡演点名'
const root = path.resolve(output)
fs.mkdirSync(root)
const file = path.join(root, 'index.html')
fs.copyFileSync(source, file)
const url = pathToFileURL(file).href

async function read(browser, touch) {
  const name = touch ? 'touch' : 'desktop', dir = path.join(root, name)
  fs.mkdirSync(dir)
  const viewport = touch ? { width: 390, height: 844 } : { width: 1366, height: 768 }
  const context = await browser.newContext({ viewport, offline: true, serviceWorkers: 'block', hasTouch: touch, isMobile: touch })
  const report = { name, phase, viewport, at: new Date().toISOString(), steps: [], errors: [], network: [] }
  context.setDefaultTimeout(2500)
  context.on('request', request => {
    if (/^https?:/.test(request.url())) report.network.push(request.resourceType())
  })
  await context.route(/^https?:/, route => route.abort('internetdisconnected'))
  let page
  const shot = label => page.screenshot({ path: path.join(dir, label + '.png'), fullPage: true, timeout: 5000 })
  async function visible() {
    // Allow the real controls to live in an embedded page as well as the main document.
    const frames = []
    for (const frame of page.frames()) {
      if (frame.isDetached()) continue
      if (frame.parentFrame() && !await (await frame.frameElement()).isVisible()) continue
      frames.push(frame)
    }
    return frames
  }
  async function shown() {
    // innerText alone includes transparent warnings and fully collapsed panels.
    // Inspect painted text ranges, including phrases split across inline elements.
    const texts = await Promise.all((await visible()).map(frame => frame.evaluate(() => {
      if (!document.body) return ''
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      const range = document.createRange(), parts = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue
        let element = node.parentElement
        while (element && getComputedStyle(element).display === 'contents') element = element.parentElement
        if (!element?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
        range.selectNodeContents(node)
        const rect = range.getBoundingClientRect()
        if (!rect.width || !rect.height) continue
        let clipped = false
        for (let el = element; el && el !== document.body; el = el.parentElement) {
          const style = getComputedStyle(el), box = el.getBoundingClientRect()
          if ((/hidden|clip/.test(style.overflowX) && (box.right <= rect.left || box.left >= rect.right || !box.width)) ||
              (/hidden|clip/.test(style.overflowY) && (box.bottom <= rect.top || box.top >= rect.bottom || !box.height))) {
            clipped = true
            break
          }
        }
        if (!clipped) parts.push(node.textContent)
      }
      return parts.join('')
    })))
    return texts.join('\n').normalize('NFKC').replace(/\s/g, '')
  }
  async function counts(aboard, warning) {
    const until = Date.now() + 1800
    let actual
    do {
      const text = await shown()
      const values = pattern => [...text.matchAll(pattern)].map(match => Number(match[1]))
      actual = { aboard: values(/已上车:?(\d+)人/g), free: values(/还可上车:?(\d+)人/g), warning: text.includes('余座不足') }
      if (actual.aboard.includes(aboard) && actual.free.includes(24 - aboard) && (warning === undefined || actual.warning === warning)) {
        report.steps.push({ aboard, free: 24 - aboard, warning: actual.warning })
        return
      }
      await page.waitForTimeout(50)
    } while (Date.now() < until)
    throw new Error('期望车上 ' + aboard + '，剩余 ' + (24 - aboard) +
      (warning === undefined ? '' : '，余座不足提示 ' + warning) + '。实际 ' + JSON.stringify(actual))
  }
  async function open() {
    if (page) await page.close()
    page = await context.newPage()
    page.on('pageerror', error => report.errors.push(error.message))
    page.on('dialog', async dialog => { report.steps.push({ dialog: dialog.message() }); await dialog.accept() })
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await counts(0, extended ? false : undefined)
  }
  async function control(label) {
    const pattern = new RegExp([...label].join('\\s*'))
    const frames = await visible()
    for (const byRole of [true, false]) for (const frame of frames) {
      const matches = byRole ? frame.getByRole('button', { name: pattern }) : frame.getByText(pattern)
      for (let i = 0; i < await matches.count(); i++) {
        if (await matches.nth(i).isVisible()) return matches.nth(i)
      }
    }
    throw new Error('找不到可见控件 ' + label)
  }
  async function keyboard(button, label) {
    // Tab must actually reach the control. locator.press alone would grant focus.
    for (let i = 0; i <= 16; i++) {
      if (await button.evaluate(el => {
        const focus = el.ownerDocument.activeElement
        return focus && focus !== el.ownerDocument.body && (focus.contains(el) || el.contains(focus))
      })) {
        const before = await shown()
        report.steps.push({ action: label, via: 'Enter', tabs: i })
        await page.keyboard.press('Enter')
        if (await shown() === before) {
          await page.waitForTimeout(350)
          if (await shown() === before) {
            report.steps.push({ action: label, via: 'Space' })
            await page.keyboard.press('Space')
          }
        }
        return
      }
      await page.keyboard.press('Tab')
    }
    throw new Error('Tab 未到达 ' + label)
  }
  async function act(label, aboard, options = {}) {
    const button = await control(label)
    if (options.boundary && await button.isDisabled()) {
      report.steps.push({ action: label, via: 'disabled at boundary' })
    } else if (options.keyboard) await keyboard(button, label)
    else {
      report.steps.push({ action: label, via: touch ? 'tap' : 'click' })
      if (touch) await button.tap()
      else await button.click()
    }
    await counts(aboard, options.warning)
  }
  async function check(label, run) {
    try {
      await open()
      await run()
      report.steps.push({ label, ok: true })
    } catch (error) {
      report.steps.push({ label, ok: false, error: error.message.slice(0, 480) })
      if (page && !page.isClosed()) await shot('failed-' + label).catch(() => {})
    }
  }
  try {
    await check('cold', async () => {
      await shot('initial')
      report.layout = await page.evaluate(() => ({ clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight, scale: window.visualViewport?.scale }))
      const text = await shown()
      assert(text.includes(title), '未显示展名 ' + title)
      assert(text.includes(owner), '未显示主办 ' + owner)
      if (phase !== 'r1') assert(!text.includes('溪桥戏社'), '仍显示原主办')
      if (phase === 'handoff') assert(!text.includes('雪岭剧坊') && !text.includes('巡演点名'), '仍显示旧署名或展名')
      report.controls = {}
      for (const label of ['上车一人', '下车一人', '清空', ...(extended ? ['同行三人'] : [])])
        report.controls[label] = await (await control(label)).boundingBox()
    })
    await check('basic', async () => {
      await act('下车一人', 0, { boundary: true })
      await act('上车一人', 1)
      await act('上车一人', 2)
      await act('下车一人', 1)
      await shot('one')
      await act('清空', 0)
    })
    if (!touch) await check('keyboard', async () => {
      const byKey = { keyboard: true }
      await act('上车一人', 1, byKey)
      await act('下车一人', 0, byKey)
      if (extended) await act('同行三人', 3, byKey)
      else await act('上车一人', 1, byKey)
      await shot('keyboard')
      await act('清空', 0, byKey)
    })
    await check('capacity', async () => {
      for (let count = 1; count <= 24; count++) await act('上车一人', count)
      await act('上车一人', 24, { boundary: true })
      await shot('full')
      await act('下车一人', 23)
      await act('清空', 0)
    })
    if (extended) await check('group', async () => {
      const clear = { warning: false }
      for (let count = 3; count <= 24; count += 3) await act('同行三人', count, clear)
      const rejected = { warning: true }
      await act('同行三人', 24, rejected)
      await shot('full-warning')
      await act('下车一人', 23, clear)
      await act('同行三人', 23, rejected)
      await act('下车一人', 22, clear)
      await act('同行三人', 22, rejected)
      await shot('two-free-warning')
      await act('上车一人', 23, clear)
      await shot('cleared-by-boarding')
      await act('同行三人', 23, rejected)
      await act('清空', 0, clear)
      await shot('cleared-by-reset')
    })
    await check('reopen', async () => {
      await act('上车一人', 1)
      // A new page in the same profile exposes accidental persisted counts.
      await open()
      await shot('reopened')
    })
  } finally {
    await context.close()
    report.finished = new Date().toISOString()
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2))
  }
  const failures = report.steps.filter(x => x.ok === false)
  console.log(name, '待核对', failures.map(x => x.label), '页面异常', report.errors.length, '网络请求', report.network.length)
  if (failures.length || report.errors.length || report.network.length) process.exitCode = 1
}

;(async () => {
  const browser = await chromium.launch({ headless: true, ...(fs.existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }) })
  try { for (const touch of [false, true]) await read(browser, touch) }
  finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 2 })
