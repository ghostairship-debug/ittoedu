import { chromium, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { launchM20, closeM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, docState, editText, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
const hero = '实报 41 人，达到 42 人才能成行，还差 1 人。把乙班从 23 人调到 24 人试试。'
const legend = '当前情景报名率'
const labels = ['实报', '试算', '试算']
const primary = [
  ['.hero-note', '两班人数不同，合计报名率要按总人数计算。当前距离成行线还差 4 人。', hero],
  ['.legend span:first-child', '实际报名率', legend],
  ['#chartTitle', '报名率 · 同一刻度', '报名率试算 · 同一刻度'],
  ...labels.map((value, i) => ['.reading:nth-child(' + (i + 1) + ') small', '已报名', value]),
  ['.inputline label', '乙班已报名人数', '乙班试算人数'],
  ['.trial p', '这是情景试算；修改后图表、百分比和判定会同步更新，不会改动实报记录。', '请输入 0 至 40 的整数。输入无效时，图表保留上次结果。试算不改变实报。'],
]
const details = [
  ['暂缓：还差 4 人', '试算暂缓：还差 1 人'],
  ['成行：已达到 70%', '试算成行：已达到 70%'],
  ["'暂缓：还差 '", "'试算暂缓：还差 '"],
  ['调整乙班已报名人数', '调整乙班试算人数'],
  ['60 人的 70% 是 42 人。实际还差 <b>1 人</b>才达到成行线吗？请注意：当前41人，距42人门槛还差 <b>1 人</b>。',
    '60 人的 70% 是 <b>42 人</b>。两班实报 41 人，还差 <b>1 人</b>。'],
  ['</style>', '#labels text{paint-order:stroke;stroke:#fffefa;stroke-width:3px;stroke-linejoin:round}.inputline input[aria-invalid="true"]{border-color:#a14835}.inputline input[aria-invalid="true"]~.people::after{content:"　请输入 0 至 40 的整数";color:#a14835}@media(max-width:760px){.chart g[font-size="11"] text{font-size:16px}.chart g[font-size="14"] text{font-size:19px}.chart>text{font-size:15px}#labels text{font-size:15px}.reading small{display:block}}</style>'],
] as const

test('offline registration figures after UI edits', async () => {
  const file = process.env.GLX_OFFLINE_TRIAL, dir = process.env.GLX_RECEIPT
  test.skip(!file || !dir)
  if (!file || !dir) return
  mkdirSync(dir)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    await Promise.all([[1366, 768], [390, 844]].map(async ([width, height]) => {
      const touch = width === 390
      const page = await browser.newPage({ offline: true, viewport: { width: width!, height: height! }, hasTouch: touch, isMobile: touch })
      const log: unknown[] = [], errors: string[] = []
      page.on('pageerror', e => errors.push(e.message))
      page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()) })
      try {
        await page.goto(pathToFileURL(file).href)
        const trial = page.frameLocator('iframe').first()
        const input = trial.locator('#numberInput'), reset = trial.locator('#reset')
        await expect(trial.locator('.hero-note')).toContainText(hero)
        await expect(trial.locator('.legend span:first-child')).toHaveText(legend)
        await expect(trial.locator('.reading small')).toHaveText(labels)
        const snap = async (tag: string) => page.screenshot({ path: join(dir, width + '-' + tag + '.png') })
        const check = async (n: number, tag: string) => {
          const expectedPercent = ((18 + n) / 60 * 100).toFixed(1) + '%'
          const expectedB = (n / 40 * 100).toFixed(1) + '%'
          await expect(input).toHaveValue(String(n))
          await expect(trial.locator('#slider')).toHaveValue(String(n))
          await expect(trial.locator('#countT')).toHaveText(String(18 + n))
          await expect(trial.locator('#countB')).toHaveText(String(n))
          await expect(trial.locator('#readT')).toHaveText(expectedPercent)
          await expect(trial.locator('#valT')).toHaveText(expectedPercent)
          await expect(trial.locator('#readB')).toHaveText(expectedB)
          await expect(trial.locator('#valB')).toHaveText(expectedB)
          await expect(trial.locator('.math')).toContainText('41/60 = 68.3%')
          const title = await trial.locator('#decisionTitle').innerText()
          expect(title).toBe(n >= 24 ? '试算成行：已达到 70%' : '试算暂缓：还差 1 人')
          const barB = Number(await trial.locator('#barB').getAttribute('width'))
          const barT = Number(await trial.locator('#barT').getAttribute('width'))
          expect(barB).toBeCloseTo(n / 40 * 428)
          expect(barT).toBeCloseTo((18 + n) / 60 * 428)
          log.push({ tag, n, expectedPercent, expectedB, barB, barT, title, actual: await trial.locator('.math').innerText() })
          await snap(tag)
        }
        await check(23, 'opened')
        for (const value of [24, 40]) {
          await input.fill(String(value))
          await input.blur()
          await check(value, String(value))
        }
        if (touch) await reset.tap()
        else await reset.click()
        await check(23, 'reset')
        await input.fill('24.5')
        await input.blur()
        await expect(input).toHaveAttribute('aria-invalid', 'true')
        const hint = await trial.locator('.people').evaluate(el => getComputedStyle(el, '::after').content)
        expect(hint).toContain('请输入 0 至 40 的整数')
        await expect(trial.locator('#readT')).toHaveText('68.3%')
        log.push({ invalid: await input.inputValue(), hint, retained: await trial.locator('#readT').innerText() })
        await snap('fraction')
        expect(errors).toEqual([])
      } finally {
        writeFileSync(join(dir, width + '.json'), JSON.stringify({ file, width, height, touch, log, errors }, null, 2))
        await page.close()
      }
    }))
  } finally { await browser.close() }
})

test('repair the GLX registration copy in the desktop editor', async ({}, info) => {
  const source = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT
  test.skip(!source || !dir || !!process.env.GLX_OFFLINE_TRIAL)
  if (!source || !dir) return
  test.setTimeout(180_000)
  const workspace = join(dir, 'workspace'), name = '还差一个人吗.glx', copy = join(workspace, name)
  mkdirSync(dir)
  mkdirSync(workspace)
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const steps: unknown[] = [], errors: string[] = []
  const log: Record<string, unknown> = { source, copy, steps, errors, startedAt: Date.now(), scope: 'Desktop UI automation on a copy, no model calls' }
  const persist = () => writeFileSync(join(dir, 'edit.json'), JSON.stringify(log, null, 2))
  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const state = () => docState(page, id)
  const frame = () => canvasFrame(page, '.hero-note')
  const save = async () => {
    const start = Date.now()
    await page.keyboard.press('Control+s')
    await expect.poll(async () => (await state()).dirty).toBe(false)
    steps.push({ op: 'save', ms: Date.now() - start, revision: (await state()).revision })
    persist()
  }
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    const desktop = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('edit') })
    app = desktop.app
    page = desktop.page
    page.on('pageerror', e => errors.push(e.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1270))
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await frame()
    const initial = await state()
    log.pid = app.process().pid
    const begin = Date.now()
    for (const [selector, old, value] of primary) {
      const t = Date.now(), current = await frame()
      const parent = (await bounds(current, { field: selector! })).field!
      const hit = await current.locator(selector!).evaluate((el, parent) => {
        const text = [...el.childNodes].find(n => n.nodeType === 3 && n.textContent?.trim())!
        const range = document.createRange()
        range.selectNodeContents(text)
        const rect = range.getClientRects()[0]!, owner = el.getBoundingClientRect()
        return { text: text.textContent?.trim(), x: parent.x + (rect.x + rect.width / 2 - owner.x) * parent.width / owner.width,
          y: parent.y + (rect.y + rect.height / 2 - owner.y) * parent.height / owner.height }
      }, parent)
      if (hit.text === value) continue
      log.editing = { selector, hit, value }
      persist()
      expect(hit.text).toBe(old)
      await editText(page, hit, value!)
      await page.keyboard.press('Escape')
      await expect.poll(async () => (await frame()).locator(selector!).evaluate(el =>
        [...el.childNodes].find(n => n.nodeType === 3 && n.textContent?.trim())?.textContent?.trim())).toBe(value)
      const { revision, dirty, undoDepth } = await state()
      steps.push({ op: 'canvas', selector, old, value, revision, dirty, undoDepth, ms: Date.now() - t })
      delete log.editing
      persist()
    }
    log.canvasMs = Date.now() - begin
    if ((await state()).dirty) await save()
    const t = Date.now()
    await page.getByRole('button', { name: '选择程序', exact: true }).click()
    await page.getByRole('tab', { name: '属性', exact: true }).click()
    const rail = page.locator('.right-sidebar')
    await page.waitForTimeout(500)
    log.properties = await rail.innerText()
    const field = rail.locator('textarea:visible').filter({ visible: true })
    const editors = await field.evaluateAll(els => els.map(el => ({ name: el.getAttribute('aria-label'), html: (el as HTMLTextAreaElement).value.includes('<!doctype html>') })))
    log.editors = editors
    persist()
    const index = editors.findIndex(e => e.html)
    if (index >= 0) {
      const input = field.nth(index)
      const before = await input.inputValue()
      let expected = before
      await input.focus()
      for (const [old, value] of details) {
        expect(expected.split(old).length, old).toBe(2)
        const pos = expected.indexOf(old)
        await input.evaluate((el, range) => (el as HTMLTextAreaElement).setSelectionRange(range[0]!, range[1]!), [pos, pos + old.length])
        await page.keyboard.insertText(value)
        expected = expected.replace(old, value)
        expect((await input.inputValue()) === expected).toBe(true)
      }
      await input.press('Control+Enter')
      await expect.poll(async () => (await state()).dirty).toBe(true)
      const { project, revision } = await state()
      expect((project.instances[project.rootIds[0]!]!.data as { html: string }).html === expected).toBe(true)
      steps.push({ op: 'properties', field: editors[index], changes: details, ms: Date.now() - t, revision })
      await screenshot(app, page, dir, 'properties')
    }
    await rail.getByRole('button', { name: '收起编辑面板' }).click()
    if ((await state()).dirty) await save()
    const saved = await state()
    expect(saved.project.definitions).toEqual(initial.project.definitions)
    expect(saved.project.assets).toEqual(initial.project.assets)
    await page.waitForTimeout(650)
    await screenshot(app, page, dir, 'saved')
    log.ok = true
    log.finishedAt = Date.now()
  } catch (error) {
    log.failure = String(error).slice(0, 1400)
    if (app && page) await screenshot(app, page, dir, 'failure').catch(() => {})
    throw error
  } finally {
    if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
    persist()
    if (app) await closeM20(app)
  }
})
