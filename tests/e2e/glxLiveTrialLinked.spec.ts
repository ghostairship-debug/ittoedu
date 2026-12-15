import { chromium, expect, test, type ElectronApplication, type Frame, type Page } from '@playwright/test'
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Workbook } from 'exceljs'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { launchM20, closeM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, center, docState, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
const input = 'figure[data-trial-input="C3"] input[type="number"]'
const colors = ['#315ea8', '#b24c1e']
const rgb = (hex: string) => 'rgb(' + [1, 3, 5].map(n => parseInt(hex.slice(n, n + 2), 16)).join(', ') + ')'
const trialFrame = (page: Page) => canvasFrame(page, input)
// Offscreen Electron does not submit the remounted iframe's hit-test surface
// until it paints. Request a compositor frame without interacting with the work.
async function readerWindow(app: ElectronApplication) {
  return app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!
    if (!w.isVisible()) await w.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    return { bounds: w.getBounds(), visible: w.isVisible() }
  })
}
async function workbook(file: string) {
  const book = new Workbook()
  await book.xlsx.readFile(file)
  const sheet = book.getWorksheet('原表')!
  const values = Object.fromEntries(['B2','B3','C2','C3','F1','H1','I1','I2','I3','I4'].map(id => [id, sheet.getCell(id).value]))
  expect(values.C3).toBe(23)
  return { file, values }
}

// Inspect the live data table, its linked graph and reading. GLX authoring may
// replace the nested frame after a transaction, so find the current one each time.
async function readTrial(frame: Frame) {
  return frame.locator('figure[data-trial-input="C3"]').evaluate(figure => {
    const tableId = figure.getAttribute('data-trial-table')!
    const table = document.getElementById(tableId) as HTMLTableElement
    const meters = Array.from(figure.querySelectorAll('[role=meter]'), n => {
      const bar = n.firstElementChild as HTMLElement
      return { label: n.getAttribute('aria-label'), text: n.getAttribute('aria-valuetext'), width: bar.style.width,
        color: getComputedStyle(bar).backgroundColor }
    })
    return { input: figure.getAttribute('data-trial-input'), range: figure.getAttribute('data-trial-range'), tableId,
      n: figure.querySelector<HTMLInputElement>('input[type=number]')!.valueAsNumber,
      slider: figure.querySelector<HTMLInputElement>('input[type=range]')!.valueAsNumber,
      decision: figure.querySelector('figcaption strong')!.textContent?.trim(),
      reading: figure.querySelector('figcaption output')!.textContent?.trim(),
      notice: figure.querySelector('[role=status]')?.textContent,
      rows: Array.from(table.tBodies[0]!.rows, row => Array.from(row.cells, cell => cell.innerText.trim())),
      meters, overflow: document.documentElement.scrollWidth > innerWidth + 1 }
  })
}

async function check(page: Page, n: number, palette?: string[]) {
  const percent = ((18 + n) / 60 * 100).toFixed(1) + '%', classRate = (n / 40 * 100).toFixed(1) + '%'
  const rates = ['90.0%', classRate, percent]
  const decision = n < 24 ? '暂缓' : '成行'
  let view!: Awaited<ReturnType<typeof readTrial>>
  await expect.poll(async () => {
    try {
      view = await readTrial(await trialFrame(page))
      return { n: view.n, slider: view.slider, decision: view.decision, rates: view.meters.map(m => m.text),
        rows: view.rows.map(row => row.at(-1)), ...(palette ? { colors: view.meters.map(m => m.color) } : {}) }
    } catch (error) {
      if (/detached|destroyed|navigation/i.test(String(error))) return null
      throw error
    }
  }, { timeout: 15_000 }).toEqual({ n, slider: n, decision, rates, rows: rates,
    ...(palette ? { colors: [palette[0]!, palette[0]!, palette[1]!].map(rgb) } : {}) })
  expect(view.range).toBe('H1:I4')
  expect(view.reading).toContain(percent)
  for (const [i, m] of view.meters.entries()) expect(parseFloat(m.width)).toBeCloseTo(parseFloat(rates[i]!), 1)
  return view
}

test('desktop authoring of a live linked spreadsheet attachment', async ({}, info) => {
  const file = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT, book = process.env.GLX_WORKBOOK
  test.skip(!file || !dir || !book || !!process.env.GLX_LINKED_EXPORT)
  if (!file || !dir || !book) return
  test.setTimeout(240_000)
  mkdirSync(dir)
  const workspace = join(dir, 'workspace'), name = '还差一个人吗-试算改色.glx', copy = join(workspace, name)
  mkdirSync(workspace)
  copyFileSync(file, copy, constants.COPYFILE_EXCL)
  const books = [...new Set([book, join(dirname(file), '报名.xlsx')].filter(f => existsSync(f)))]
  const beforeBooks = await Promise.all(books.map(workbook))
  const steps: unknown[] = [], errors: string[] = []
  const facts: Record<string, unknown> = { file, copy, startedAt: Date.now(), beforeBooks, steps, errors,
    scope: 'Desktop UI automation on a real GLX copy. The workbooks are read only. No model calls.' }
  const persist = () => writeFileSync(join(dir, 'edit.json'), JSON.stringify(facts, null, 2))
  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const state = () => docState(page, id)
  const panel = () => page.getByTestId('glx-trial-properties')
  const combo = () => panel().getByRole('combobox', { name: /试算输入 C3/ })
  const editor = () => page.locator('.course-editor-frame:visible')
  const program = () => page.getByRole('button', { name: '选择程序', exact: true })
  const openProperties = async () => {
    const tab = editor().getByRole('tab', { name: '属性', exact: true })
    if (await tab.getAttribute('aria-expanded') !== 'true') await tab.click()
  }
  const ensurePanel = async () => {
    if (!await panel().isVisible()) {
      await program().click()
      await openProperties()
    }
    await expect(combo()).toBeVisible()
    const source = await panel().getByTestId('glx-trial-source').innerText()
    expect(source).toContain('H1:I4')
    return source
  }
  const launch = async (profile: string) => {
    const t = Date.now()
    const desktop = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(profile) },
      { visible: process.env.GLX_VISIBLE === '1' })
    app = desktop.app
    page = desktop.page
    page.on('pageerror', error => errors.push(error.message.slice(0, 350)))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1680, 1160))
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await trialFrame(page)
    const pid = app.process().pid
    steps.push({ profile, pid, ms: Date.now() - t })
    persist()
    return pid
  }
  const capture = async (op: string, n: number, expected: number, palette: string[], t: number) => {
    facts.current = op
    persist()
    await expect.poll(async () => (await state()).undoDepth).toBe(expected)
    const view = await check(page, n, palette)
    const { project, ...history } = await state()
    steps.push({ op, ms: Date.now() - t, view, ...history })
    delete facts.current
    persist()
    return project
  }
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    if (process.env.GLX_LINKED_COLD_COPY) {
      await launch('cold-reader')
      const cold = await state()
      await check(page, 24, colors)
      if (process.env.GLX_LINKED_COLD_COPY === 'panel-only') await ensurePanel()
      if (process.env.GLX_LINKED_COLD_COPY === 'after-reset') {
        await ensurePanel()
        await panel().getByRole('button', { name: '恢复原值 23' }).click()
        await capture('authorReset', 23, cold.undoDepth + 1, colors, Date.now())
        await editor().getByRole('button', { name: '撤销', exact: true }).click()
        await capture('returnToSaved', 24, cold.undoDepth, colors, Date.now())
      }
      await mode(page, '试运行')
      await page.waitForTimeout(750)
      const reader = await trialFrame(page)
      const author = await state()
      const button = reader.getByRole('button', { name: '恢复原值', exact: true })
      await button.scrollIntoViewIfNeeded()
      facts.window = await readerWindow(app!)
      const rect = await bounds(reader, { reset: 'figure button' })
      const point = center(rect.reset!)
      const events: string[] = []
      page.on('console', msg => { if (msg.text().startsWith('observed-')) events.push(msg.text()) })
      for (const f of page.frames()) await f.evaluate(() => {
        for (const type of ['pointerdown', 'pointerup', 'click', 'input']) addEventListener(type, e => {
          const el = e.target as HTMLElement
          console.log('observed-' + JSON.stringify({ type, tag: el.tagName, content: el.textContent?.slice(0, 24), x: (e as MouseEvent).clientX, y: (e as MouseEvent).clientY, trusted: e.isTrusted, top: window === window.top }))
        }, true)
      })
      const chain = []
      let mouse = point
      for (const f of [page.mainFrame(), reader.parentFrame()!, reader]) {
        const observations = await f.evaluate(({ x, y }) => document.elementsFromPoint(x, y).slice(0, 4).map(el => {
          const rect = el.getBoundingClientRect()
          return { tag: el.tagName, x: rect.x, y: rect.y, css: getComputedStyle(el).pointerEvents, title: el.getAttribute('title'), id: el.id }
        }), mouse)
        chain.push(observations)
        mouse = { x: mouse.x - observations[0]!.x, y: mouse.y - observations[0]!.y }
      }
      facts.reader = { point, play: await button.boundingBox(), events, chain }
      await page.mouse.click(point.x, point.y)
      await page.waitForTimeout(550)
      steps.push({ op: 'immediate-result', remounted: reader.isDetached(), value: await readTrial(await trialFrame(page)) })
      persist()
      expect((await readTrial(reader)).n).toBe(23)
      const restored = await check(page, 23, colors)
      await screenshot(app!, page, dir, 'restored')
      await (await trialFrame(page)).locator(input).fill('24')
      const reader24 = await check(page, 24, colors)
      expect(await state()).toEqual(author)
      expect(openCourseProjectV10Archive(readFileSync(copy)).project).toEqual(cold.project)
      steps.push({ op: 'reader-only', restored, reader24, revision: author.revision, dirty: author.dirty })
      expect(errors).toEqual([])
      facts.ok = true
      return
    }
    const pid = await launch('author')
    const original = await state(), depth = original.undoDepth
    const view = await check(page, 23)
    const f = await trialFrame(page)
    const selector = 'figure[data-trial-input="C3"] figcaption strong'
    await f.locator(selector).scrollIntoViewIfNeeded()
    const point = center((await bounds(f, { decision: selector })).decision!)
    await page.mouse.click(point.x, point.y)
    await openProperties()
    await page.waitForTimeout(450)
    facts.selection = { point, locatedFromField: await panel().isVisible() }
    const source = await ensurePanel()
    await expect(combo()).toHaveValue('23')
    const color = () => panel().locator('#glx-trial-color-text')
    const accent = () => panel().locator('#glx-trial-accent-text')
    const prior = await Promise.all([color().inputValue(), accent().inputValue()])
    steps.push({ op: 'opened', depth, source, view, prior })
    persist()
    await screenshot(app!, page, dir, 'original')
    const start = Date.now()
    await combo().selectOption('24')
    const changed = await capture('trial24', 24, depth + 1, prior, start)
    const palette = [colors[0]!, prior[1]!]
    const paint = async (which: 'bar' | 'accent', value: string) => {
      await ensurePanel()
      const field = which === 'bar' ? color() : accent()
      const t = Date.now()
      await field.fill(value)
      await field.press('Enter')
      await field.blur()
      return capture(which, 24, depth + (which === 'bar' ? 2 : 3), which === 'bar' ? palette : colors, t)
    }
    const bars = await paint('bar', colors[0]!)
    const final = await paint('accent', colors[1]!)
    expect(final.definitions).toEqual(original.project.definitions)
    expect(final.assets).toEqual(original.project.assets)
    const states = [original.project, changed, bars, final]
    for (const [label, i] of [['撤销', 2], ['撤销', 1], ['撤销', 0], ['重做', 1], ['重做', 2], ['重做', 3]] as const) {
      const t = Date.now()
      await editor().getByRole('button', { name: label, exact: true }).click()
      const project = await capture(label + i, i ? 24 : 23, depth + i, i === 3 ? colors : i === 2 ? palette : prior, t)
      expect(project.instances).toEqual(states[i]!.instances)
    }
    const saving = Date.now()
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await state()).dirty).toBe(false)
    facts.saveMs = Date.now() - saving
    const saved = await state()
    const archive = () => openCourseProjectV10Archive(readFileSync(copy)).project
    expect(archive()).toEqual(saved.project)
    await closeM20(app!)
    app = undefined
    expect(await launch('cold')).not.toBe(pid)
    const cold = await state()
    expect(cold.project).toEqual(saved.project)
    const coldSource = await ensurePanel()
    await expect(combo()).toHaveValue('24')
    const coldTrial = await check(page, 24, colors)
    expect(coldTrial.tableId).toBe(view.tableId)
    steps.push({ op: 'cold', coldSource, coldTrial })
    await page.waitForTimeout(600)
    await screenshot(app!, page, dir, 'cold')
    const reset = Date.now()
    await panel().getByRole('button', { name: '恢复原值 23' }).click()
    await capture('authorReset', 23, cold.undoDepth + 1, colors, reset)
    await editor().getByRole('button', { name: '撤销', exact: true }).click()
    await capture('returnToSaved', 24, cold.undoDepth, colors, Date.now())
    await mode(page, '试运行')
    const reader = await trialFrame(page)
    const author = await state()
    facts.window = await readerWindow(app!)
    await reader.getByRole('button', { name: '恢复原值', exact: true }).click()
    const restored = await check(page, 23, colors)
    await reader.locator(input).fill('24')
    const reader24 = await check(page, 24, colors)
    expect(await state()).toEqual(author)
    expect(archive()).toEqual(saved.project)
    steps.push({ op: 'reader-only', restored, reader24, revision: author.revision })
    expect(errors).toEqual([])
    facts.ok = true
  } catch (error) {
    facts.failure = String(error).slice(0, 1500)
    if (page && app) {
      facts.panel = await panel().allInnerTexts().catch(() => [])
      facts.observed = await Promise.all(page.frames().map(f => f.evaluate(() => document.body?.innerText.slice(0, 750)).catch(() => '')))
      await screenshot(app, page, dir, 'failure').catch(() => {})
    }
    throw error
  } finally {
    if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
    if (app) await closeM20(app)
    facts.afterBooks = await Promise.all(books.map(workbook))
    facts.finishedAt = Date.now()
    persist()
    expect(facts.afterBooks).toEqual(beforeBooks)
  }
})

test('offline reader uses the saved author palette and restores the workbook original', async () => {
  const file = process.env.GLX_LINKED_EXPORT, dir = process.env.GLX_RECEIPT
  test.skip(!file || !dir)
  if (!file || !dir) return
  test.setTimeout(70_000)
  mkdirSync(dir)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    await Promise.all([[1366, 768], [390, 844]].map(async ([width, height]) => {
      const mobile = width === 390, steps: unknown[] = [], errors: string[] = []
      const page = await browser.newPage({ viewport: { width: width!, height: height! }, offline: true, isMobile: mobile, hasTouch: mobile })
      page.on('pageerror', e => errors.push(e.message))
      page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()) })
      try {
        await page.goto(pathToFileURL(file).href)
        steps.push(await check(page, 24, colors))
        const f = await trialFrame(page)
        const restore = f.getByRole('button', { name: '恢复原值', exact: true })
        if (mobile) await restore.tap()
        else await restore.click()
        steps.push(await check(page, 23, colors))
        await page.screenshot({ path: join(dir, width + '-original.png') })
        await f.locator(input).fill('24')
        steps.push(await check(page, 24, colors))
        await page.screenshot({ path: join(dir, width + '-trial.png') })
        expect(errors).toEqual([])
      } finally {
        writeFileSync(join(dir, width + '.json'), JSON.stringify({ file, width, height, mobile, steps, errors }, null, 2))
        await page.close()
      }
    }))
  } finally { await browser.close() }
})
