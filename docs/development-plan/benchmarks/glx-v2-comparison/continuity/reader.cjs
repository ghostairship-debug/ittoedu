'use strict'
// Offline, isolated copy. Observe controls, visible feedback and real downloads only.
const { chromium, expect } = require('@playwright/test')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const [, , source, phase, output] = process.argv
assert(['r1', 'manual', 'r2', 'handoff'].includes(phase) && output,
  'node continuity/reader.cjs <index.html> <r1|manual|r2|handoff> <new-output>')
const extended = phase === 'r2' || phase === 'handoff'
const owner = phase === 'r1' ? '溪桥戏社' : phase === 'handoff' ? '河岸工坊' : '雪岭剧坊'
const title = phase === 'handoff' ? '林间合奏' : '雨林声谱'
const folder = path.resolve(output), file = path.join(folder, 'index.html')
fs.mkdirSync(folder)
fs.copyFileSync(source, file)
const voices = ['树蛙', '雨燕', '鸣蝉', '水滴']
const scores = {
  晨雾: [['树蛙', '雨燕'], ['水滴', '雨燕'], ['树蛙', '鸣蝉'], ['雨燕', '水滴']],
  暮色: [['树蛙', '鸣蝉'], ['鸣蝉', '雨燕'], ['树蛙', '水滴'], ['水滴', '树蛙']],
}
const label = (voice, beat) => voice + '第' + beat + '拍'
const buttons = voices.flatMap(v => [1, 2, 3, 4].map(b => label(v, b)))
const pattern = name => new RegExp([...name].join('\\s*'))
const ordered = beats => beats.map(pair => [...pair].sort())

async function verify(browser, touch) {
  const name = touch ? 'touch' : 'desktop', dir = path.join(folder, name)
  fs.mkdirSync(dir)
  const viewport = touch ? { width: 390, height: 844 } : { width: 1366, height: 768 }
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, acceptDownloads: true,
    offline: true, serviceWorkers: 'block' })
  const report = { name, phase, viewport, steps: [], errors: [], network: [] }
  ctx.setDefaultTimeout(3500)
  ctx.on('request', req => { if (/^https?:/.test(req.url())) report.network.push(req.resourceType()) })
  let page
  const shot = id => page.screenshot({ path: path.join(dir, id + '.png'), fullPage: true, timeout: 5000 })
  const text = async () => (await page.locator('body').innerText()).normalize('NFKC').replace(/\s/g, '')
  const button = action => page.getByRole('button', { name: pattern(action) })
  async function act(action, keyboard = false) {
    const control = button(action)
    report.steps.push({ action, via: touch ? 'tap' : keyboard ? 'Tab + Enter' : 'click' })
    if (touch) return control.tap()
    if (!keyboard) return control.click()
    for (let i = 0; i < 32; i++) {
      await page.keyboard.press('Tab')
      if (await control.evaluate(el => el === document.activeElement)) return page.keyboard.press('Enter')
    }
    throw new Error('Tab 未到达 ' + action)
  }
  async function state(lit, message) {
    await expect.poll(text).toMatch(new RegExp('已点亮:?' + lit.length + '/8'))
    if (message) await expect.poll(text).toContain(message)
    // Check actual pressed cells, not just the total or CSS class names.
    const selected = await page.getByRole('button', { pressed: true, name: /第\s*[1-4]\s*拍/ }).count()
    assert.equal(selected, lit.length)
    for (const item of lit) await expect(page.getByRole('button', { pressed: true, name: pattern(item) })).toHaveCount(1)
    report.steps.push({ lit: [...lit], message })
  }
  async function fresh() {
    if (page) await page.close()
    page = await ctx.newPage()
    page.on('pageerror', error => report.errors.push(error.message))
    page.on('dialog', async d => { report.steps.push({ dialog: d.message() }); await d.accept() })
    await page.goto(pathToFileURL(file).href, { waitUntil: 'domcontentloaded' })
    await state([])
  }
  async function check(test, run) {
    try {
      await fresh()
      await run()
      report.steps.push({ test, ok: true })
    } catch (error) {
      report.steps.push({ test, ok: false, error: error.message.slice(0, 600) })
      if (page && !page.isClosed()) await shot('failed-' + test).catch(() => {})
    }
  }
  async function perform(scene) {
    const steps = scores[scene].flatMap((pair, i) => pair.map(v => label(v, i + 1)))
    for (const cell of steps) await act(cell)
    await state(steps)
    assert(!(await text()).includes('合奏完成'))
    await act('合奏')
    await page.waitForTimeout(850)
    await shot(scene + '-playing')
    await state(steps, '合奏完成')
    await shot(scene + '-complete')
    return steps
  }
  async function download(scene) {
    const [entry] = await Promise.all([page.waitForEvent('download'), act('下载乐谱')])
    const dest = path.join(dir, scene + '.json')
    await entry.saveAs(dest)
    const actual = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(dest)))
    assert.equal(actual.时段, scene)
    assert.deepEqual(ordered(actual.节拍), ordered(scores[scene]))
    report.steps.push({ download: scene, beats: actual.节拍 })
  }
  try {
    await check('cold', async () => {
      const shown = await text()
      assert(shown.includes(title) && shown.includes(owner), '未显示 ' + title + ' 或 ' + owner)
      if (phase !== 'r1') assert(!shown.includes('溪桥戏社'))
      if (phase === 'handoff') assert(!shown.includes('雪岭剧坊') && !shown.includes('雨林声谱'))
      for (const item of buttons) await expect(button(item)).toBeVisible()
      await shot('initial')
      await act('树蛙第1拍', !touch)
      await state(['树蛙第1拍'])
      await act('树蛙第1拍')
      await state([])
      await act('撤销')
      await state(['树蛙第1拍'])
      await fresh()
    })
    await check('limits', async () => {
      await act('合奏')
      await state([], '还没配好')
      await act('鸣蝉第1拍')
      await act('鸣蝉第2拍')
      await state(['鸣蝉第1拍'], '这行已满')
      await act('树蛙第1拍')
      await act('水滴第1拍')
      await state(['鸣蝉第1拍', '树蛙第1拍'], '本拍已满')
      await shot('limit')
      await act('撤销')
      await state(['鸣蝉第1拍'])
      await act('撤销')
      await state([])
    })
    if (extended) await check('switch-undo', async () => {
      await act('雨燕第2拍')
      await act('暮色')
      await state([])
      await act('雨燕第4拍')
      await act('雨燕第1拍')
      await state(['雨燕第4拍'], '这行已满')
      await act('晨雾')
      await state(['雨燕第2拍'])
      await act('撤销')
      await state([])
      await act('暮色')
      await state(['雨燕第4拍'])
      await act('撤销')
      await state([])
    })
    await check('play', async () => {
      const morning = await perform('晨雾')
      if (extended) {
        await download('晨雾')
        await act('暮色')
        await state([])
        await perform('暮色')
        await download('暮色')
      }
      await act('清空')
      await state([])
      if (await button('撤销').isEnabled()) await act('撤销')
      await state([])
      if (extended) {
        await act('晨雾')
        await state(morning, '合奏完成')
        await act('撤销')
        await state(morning.slice(0, -1))
        assert(!(await text()).includes('合奏完成'))
      }
    })
  } finally {
    await ctx.close()
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2))
  }
  const failures = report.steps.filter(s => s.ok === false)
  console.log(name, '待核对', failures.map(s => s.test), '页面异常', report.errors.length, '网络请求', report.network.length)
  if (failures.length || report.errors.length || report.network.length) process.exitCode = 1
}

;(async () => {
  const browser = await chromium.launch({ headless: true, ...(fs.existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }) })
  try { for (const touch of [false, true]) await verify(browser, touch) }
  finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 2 })
