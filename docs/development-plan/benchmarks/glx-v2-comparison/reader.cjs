'use strict'
// Independent, offline reader. Only public DOM, keyboard, pointer and actual downloaded bytes are observed.
const { chromium } = require('playwright')
const { parseString } = require('@fast-csv/parse')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const [, , source, phase, output] = process.argv
assert(['r1', 'manual', 'r2', 'handoff'].includes(phase) && output, 'node reader.cjs <index.html> <r1|manual|r2|handoff> <new-output>')
const extended = phase === 'r2' || phase === 'handoff'
const owner = phase === 'r1' ? '溪桥戏社' : phase === 'handoff' ? '河岸工坊' : '雪岭剧坊'
const title = phase === 'handoff' ? '纸影夜航' : '纸影运景'
const root = path.resolve(output)
fs.mkdirSync(root)
const file = path.join(root, 'index.html')
fs.copyFileSync(source, file)
const seating = {
  首场: [['月轮', '左舱', 7], ['石狮', '右舱', 5], ['绸幕', '右舱', 3], ['纸船', '左舱', 1]],
  加场: [['月轮', '左舱', 6], ['石狮', '右舱', 4], ['纸船', '右舱', 4], ['绸幕', '左舱', 2]],
}

async function read(browser, touch) {
  const name = touch ? 'touch' : 'desktop', dir = path.join(root, name)
  fs.mkdirSync(dir)
  const viewport = touch ? { width: 390, height: 844 } : { width: 1366, height: 768 }
  const context = await browser.newContext({ viewport, offline: true, serviceWorkers: 'block',
    hasTouch: touch, isMobile: touch, acceptDownloads: true })
  const report = { name, phase, viewport, at: new Date().toISOString(), steps: [], errors: [], network: [] }
  const page = await context.newPage()
  page.setDefaultTimeout(3000)
  page.on('pageerror', error => report.errors.push(error.message))
  page.on('request', req => {
    if (/^https?:/.test(req.url())) report.network.push(req.resourceType())
  })
  page.on('dialog', async dialog => { report.steps.push({ dialog: dialog.message() }); await dialog.accept() })
  const shot = label => page.screenshot({ path: path.join(dir, label + '.png'), fullPage: true, timeout: 5000 })
  const body = () => page.locator('body').innerText()
  async function waitText(pattern) {
    const until = Date.now() + 5000
    do {
      if (pattern.test((await body()).replace(/\s+/g, ''))) return
      await page.waitForTimeout(100)
    } while (Date.now() < until)
    throw new Error('页面未显示 ' + pattern)
  }
  async function fresh() {
    await page.goto(pathToFileURL(file).href, { waitUntil: 'domcontentloaded' })
    await counts(0, 0)
  }
  async function click(label, keyboard = false) {
    let button = page.getByRole('button', { name: label, exact: true })
    if (!await button.count()) button = page.getByRole('button', { name: new RegExp(label) })
    report.steps.push({ action: label, via: touch ? 'tap' : keyboard ? 'Enter' : 'click' })
    if (touch) await button.tap()
    else if (keyboard) await button.press('Enter')
    else await button.click()
  }
  async function counts(left, right) {
    await waitText(new RegExp('左舱' + left + '[/／]8'))
    await waitText(new RegExp('右舱' + right + '[/／]8'))
    report.steps.push({ left, right })
  }
  async function move(item, target, keyboard = false) {
    await click(item, keyboard)
    await click(target === '库' ? '退回库' : '装' + target, keyboard)
  }
  async function check(label, action) {
    try {
      await action()
      report.steps.push({ label, ok: true })
    } catch (error) {
      report.steps.push({ label, ok: false, error: error.message.slice(0, 480) })
      await shot('failed-' + label).catch(() => {})
    }
  }
  async function shipment(scene) {
    let left = 0, right = 0
    for (const [item, cabin, weight] of seating[scene]) {
      await move(item, cabin)
      if (cabin === '左舱') left += weight
      else right += weight
      await counts(left, right)
      if (left && !right) await shot(scene + '-loaded')
    }
    await click('起运')
    await waitText(/已到站/)
    await shot(scene + '-arrived')
  }
  async function manifest(scene) {
    const [download] = await Promise.all([page.waitForEvent('download'), click('下载运单')])
    const dest = path.join(dir, scene + '.csv')
    await download.saveAs(dest)
    const data = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(dest))
    const rows = await new Promise((resolve, reject) => {
      const values = []
      parseString(data, { trim: true, ignoreEmpty: true }).on('error', reject)
        .on('data', row => values.push(row)).on('end', () => resolve(values))
    })
    assert.deepEqual(rows.shift(), ['场次', '舱位', '道具', '重量'])
    assert.deepEqual(rows.sort(), seating[scene].map(([item, cabin, weight]) => [scene, cabin, item, String(weight)]).sort())
  }
  try {
    await check('cold', async () => {
      await fresh()
      await shot('initial')
      await waitText(new RegExp(owner))
      await waitText(new RegExp(title))
      const shown = (await body()).replace(/\s+/g, '')
      if (phase !== 'r1') assert(!shown.includes('溪桥戏社'))
      if (phase === 'handoff') assert(!shown.includes('雪岭剧坊') && !shown.includes('纸影运景'))
      report.layout = await page.evaluate(() => ({ clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight }))
    })
    await check('overload', async () => {
      await fresh()
      await click('起运')
      await shot('empty-warning')
      assert(!(await body()).includes('已到站'))
      await move('月轮', '左舱')
      await counts(7, 0)
      await move('石狮', '左舱')
      await counts(7, 0)
      await shot('overload')
      await click('撤销')
      await counts(0, 0)
    })
    await check('transfer', async () => {
      await fresh()
      await move('纸船', '左舱', true)
      await counts(1, 0)
      await move('纸船', '右舱')
      await counts(0, 1)
      await move('纸船', '库')
      await counts(0, 0)
      await click('撤销')
      await counts(0, 1)
      await click('重置')
      await counts(0, 0)
    })
    if (extended) await check('isolation', async () => {
      await fresh()
      await move('月轮', '左舱')
      await click('加场')
      await counts(0, 0)
      await move('纸船', '右舱')
      await counts(0, 4)
      await click('首场')
      await counts(7, 0)
      await click('撤销')
      await counts(0, 0)
      await click('加场')
      await counts(0, 4)
      await click('撤销')
      await counts(0, 0)
    })
    await check('first', async () => {
      await fresh()
      await shipment('首场')
      if (extended) await check('csv-first', () => manifest('首场'))
    })
    if (extended) {
      await check('extra', async () => {
        await click('加场')
        await counts(0, 0)
        await shipment('加场')
        await check('csv-extra', () => manifest('加场'))
      })
      await check('retain', async () => {
        await click('重置')
        await counts(0, 0)
        await click('首场')
        await waitText(/已到站/)
      })
    }
  } finally {
    report.finished = new Date().toISOString()
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2))
    await context.close()
  }
  const failures = report.steps.filter(x => x.ok === false)
  console.log(name, '待核对', failures.map(x => x.label), '页面异常', report.errors.length, '网络请求', report.network.length)
  if (failures.length || report.errors.length) process.exitCode = 1
}

;(async () => {
  const browser = await chromium.launch({ headless: true, ...(fs.existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }) })
  try { for (const touch of [false, true]) await read(browser, touch) }
  finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 2 })
