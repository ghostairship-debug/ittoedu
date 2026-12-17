import { chromium, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Workbook } from 'exceljs'
import { closeM20, launchM20, m20Row } from './helpers/g20M20Harness'
import { bounds, canvasFrame, center, docState, editText, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
const note = '去年按 70%。试算不会改变报名表，点“恢复原值”就能回到实报。'
const frame = (page: Page) => canvasFrame(page, '#trial-number')
const outer = (page: Page) => canvasFrame(page, '.status b')
const compact = (s: string) => s.replace(/\s/g, '')

async function read(page: Page) {
  const [body, chart] = await Promise.all([outer(page), frame(page)])
  const [sheet, trial] = await Promise.all([
    body.evaluate(() => ({
      status: document.querySelector<HTMLElement>('.status')!.innerText,
      rows: [...document.querySelectorAll('table tbody tr')].map(row =>
        [...row.querySelectorAll('td')].map(cell => cell.innerText.replace(/\s/g, ''))),
      note: document.querySelector<HTMLElement>('.rule p')!.innerText,
    })),
    chart.evaluate(() => {
      const text = (id: string) => document.getElementById('trial-' + id)!.innerText
      return { threshold: text('threshold'), input: document.querySelector<HTMLInputElement>('#trial-number')!.valueAsNumber,
        result: text('result'), ratio: text('ratio'), gap: text('gap'), actual: text('facts') }
    }),
  ])
  return { ...sheet, ...trial }
}

async function verify(page: Page, percent: number, actual: number, input: number) {
  const required = 60 * percent / 100
  const decision = (n: number) => n + 18 >= required ? '成行' : '暂缓'
  const rate = (n: number, base: number) => (n * 100 / base).toFixed(1) + '%'
  let view!: Awaited<ReturnType<typeof read>>
  await expect.poll(async () => {
    try { view = await read(page) }
    catch (error) {
      if (/detached|destroyed|navigation/i.test(String(error))) return null
      throw error
    }
    return { status: compact(view.status), rows: view.rows, note: view.note, input: view.input,
      threshold: compact(view.threshold), actual: compact(view.actual), result: view.result, ratio: compact(view.ratio) }
  }).toEqual({
    status: decision(actual) + '两班实报' + (actual + 18) + '人',
    rows: [['18/20', '90.0%'], [actual + '/40', rate(actual, 40)], [(actual + 18) + '/60', rate(actual + 18, 60)]],
    note, input, threshold: '成行线' + percent + '%',
    actual: expect.stringContaining('实报' + actual + (actual + 18) + '/60·' + rate(actual + 18, 60) + '·' + decision(actual)),
    result: decision(input), ratio: (input + 18) + '/60',
  })
  return { required, ...view }
}

const resume = process.env.GLXR_LEGACY_SAVED
test(resume ? '从已保存的旧报名副本接续冷开、手改装饰与断网试算' : '旧报名稿在属性内建立关联，后续刷新、撤销和离线试算保持实报与开场分离', async ({}, info) => {
  const source = process.env.GLXR_LEGACY_SOURCE
  test.skip(!source, 'Provide the retained glx-change directory containing before.glx and 报名.xlsx')
  if (!source) return
  test.setTimeout(180_000)
  const base = resolve('output/glx-recursive-1217/legacy')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'run-'))
  const workspace = resume || join(dir, '工作副本'), isolated = join(dir, '单工程'), reader = join(dir, '读者')
  for (const path of [isolated, reader]) mkdirSync(path)
  const name = '春游报名.glx', saved = join(workspace, name)
  if (!resume) {
    mkdirSync(workspace)
    copyFileSync(join(source, 'before.glx'), saved)
    copyFileSync(join(source, '报名.xlsx'), join(workspace, '报名.xlsx'))
  }
  const steps: unknown[] = [], errors: string[] = []
  const facts: Record<string, unknown> = { source, resume, steps, errors, started: new Date(), scope: 'Isolated Electron and offline browser UI automation' }
  const log = (event: string, data?: unknown) => {
    steps.push({ event, data, at: new Date() })
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(facts, null, 2))
  }
  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const editor = () => page.locator('.course-editor-frame:visible').first()
  const panel = () => page.getByTestId('glx-trial-properties')
  const state = () => docState(page, id)
  const launch = async (folder: string, profile: string) => {
    const desktop = await launchM20({ directory: info.outputDir, workspace: folder, profile: info.outputPath(profile) })
    app = desktop.app
    page = desktop.page
    page.on('pageerror', e => errors.push(e.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1720, 1140))
    id = await openLiveCanvas(app, page, folder, name)
    const hide = page.getByRole('button', { name: '收起对话', exact: true })
    if (await hide.isVisible()) await hide.click()
    await mode(page, '编辑')
    await frame(page)
    log(profile, { pid: app.process().pid, name })
    return app.process().pid
  }
  const properties = async () => {
    const f = await frame(page)
    await f.locator('#trial-result').scrollIntoViewIfNeeded()
    const point = center((await bounds(f, { decision: '#trial-result' })).decision!)
    await page.mouse.click(point.x, point.y)
    const tab = editor().getByRole('tab', { name: '属性', exact: true })
    if (await tab.getAttribute('aria-expanded') !== 'true') await tab.click()
    await expect(panel()).toBeVisible()
  }
  const refresh = async (ref: string, value: string, shown: string) => {
    const tab = page.getByRole('tab').filter({ hasText: '报名.xlsx' })
    if (await tab.isVisible()) await tab.click()
    else await m20Row(page, '报名.xlsx').dblclick()
    const grid = page.locator('.office-sheet-editor')
    const cell = (address: string) => grid.getByRole('textbox', { name: '原表!' + address, exact: true })
    await cell(ref).dblclick()
    await cell(ref).fill(value)
    await cell(ref).press('Enter')
    await expect(grid).toHaveAttribute('aria-busy', 'false')
    await expect(cell(ref)).toHaveValue(new RegExp(shown))
    await cell('H1').click()
    await cell('I4').click({ modifiers: ['Shift'] })
    await expect(grid.locator('.office-xlsx-selection-status')).toHaveAttribute('title', 'H1:I4')
    await page.getByRole('tab').filter({ hasText: name }).first().click()
    await mode(page, '编辑')
    await properties()
    const depth = (await state()).undoDepth
    await panel().getByRole('button', { name: /从.*刷新/ }).click()
    await expect.poll(async () => (await state()).undoDepth, { timeout: 30_000 }).toBe(depth + 1)
    const review = await panel().getByTestId('glx-trial-refresh').innerText()
    log('刷新 ' + ref, { value, review, depth: depth + 1 })
    return review
  }
  const deliver = async (title: string, percent: number, actual: number) => {
    const out = join(reader, title + '.html')
    await app!.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, out)
    await editor().getByTestId('export-menu-trigger').click()
    await editor().getByTestId('export-single-html').click()
    const preflight = page.getByRole('alertdialog', { name: /单 HTML 导出预检/ })
    await expect.poll(async () => existsSync(out) || await preflight.isVisible(), { timeout: 25_000 }).toBe(true)
    if (await preflight.isVisible()) await preflight.getByRole('button', { name: '继续导出', exact: true }).click()
    await expect.poll(() => existsSync(out) && statSync(out).size > 0, { timeout: 25_000 }).toBe(true)
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
    try {
      const offline = await browser.newPage({ viewport: { width: 1366, height: 920 }, offline: true })
      offline.on('pageerror', e => errors.push(e.message))
      offline.on('request', r => { if (/^https?:/.test(r.url())) errors.push(r.url()) })
      await offline.goto(pathToFileURL(out).href)
      log(title + '断网开场', await verify(offline, percent, actual, 24))
      const f = await frame(offline)
      for (const input of [60 * percent / 100 - 19, 60 * percent / 100 - 18]) {
        await f.locator('#trial-number').fill(String(input))
        await f.locator('#trial-number').blur()
        log(title + '断网临界', await verify(offline, percent, actual, input))
      }
      await f.locator('#trial-reset').click()
      log(title + '断网恢复实报', await verify(offline, percent, actual, actual))
      await offline.screenshot({ path: join(dir, title + '.png') })
    } finally { await browser.close() }
  }
  const edit = async () => {
    const pid = await launch(workspace, 'author')
    log('旧稿', await read(page))
    const body = await outer(page)
    await body.locator('.rule p').scrollIntoViewIfNeeded()
    const box = (await bounds(body, { note: '.rule p' })).note!
    await editText(page, { x: box.x + 35, y: box.y + 9 }, note)
    await page.keyboard.press('Escape')
    await properties()
    await panel().getByLabel('试算输入 C3').selectOption('24')
    await expect.poll(async () => (await read(page)).input).toBe(24)
    expect((await state()).dirty).toBe(true)
    const review = await refresh('F1', '0.65', '65')
    expect(review).toContain('暂缓')
    const unbound = await read(page)
    expect(unbound.status).toContain('尚未成行')
    expect(unbound.note).toBe(note)
    log('未关联', unbound)
    await screenshot(app!, page, dir, '提示')
    const links = panel().getByTestId('glx-trial-bindings')
    await links.locator('summary').click()
    for (const [label, field, count] of [['暂缓', 'result', 1], ['41', 'numerator', 2], ['23', 'original', 1],
      ['57.5%', 'I3', 1], ['68.3%', 'I4', 1]] as const) {
      const choices = links.getByLabel('关联 ' + label, { exact: true })
      await expect(choices).toHaveCount(count)
      for (const choice of await choices.all()) await choice.selectOption(field)
    }
    await links.getByLabel('文字 人，尚未成行', { exact: true }).fill(' 人')
    await links.getByRole('button', { name: '应用页内修改' }).click()
    log('关联后', await verify(page, 65, 23, 24))
    await deliver('65%', 65, 23)
    await refresh('F1', '0.7', '70')
    log('恢复门槛', await verify(page, 70, 23, 24))
    await refresh('C3', '27', '27')
    log('乙班27人', await verify(page, 70, 27, 24))
    await editor().getByRole('button', { name: '撤销', exact: true }).click()
    log('撤销刷新', await verify(page, 70, 23, 24))
    await editor().getByRole('button', { name: '重做', exact: true }).click()
    log('重做刷新', await verify(page, 70, 27, 24))
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await state()).dirty).toBe(false)
    await page.getByRole('tab').filter({ hasText: '报名.xlsx' }).click()
    await expect(page.getByRole('textbox', { name: '原表!C3', exact: true })).toHaveValue('27')
    await page.keyboard.press('Control+s')
    return pid
  }
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    const pid = resume ? undefined : await edit()
    await expect.poll(async () => {
      const book = await new Workbook().xlsx.readFile(join(workspace, '报名.xlsx'))
      const sheet = book.getWorksheet('原表')!
      return [sheet.getCell('C3').value, sheet.getCell('F1').value, sheet.getCell('I1').result]
    }).toEqual([27, 0.7, '成行'])
    log('已保存报名副本', { C3: 27, F1: 0.7, I1: '成行' })
    if (app) await closeM20(app)
    app = undefined
    copyFileSync(saved, join(isolated, name))
    expect(await launch(isolated, 'recipient')).not.toBe(pid)
    log('单工程冷开', await verify(page, 70, 27, 24))
    await screenshot(app!, page, dir, '冷开')
    // This old author drew a pause glyph with CSS. Its meaning is not a workbook fact.
    await page.getByRole('button', { name: '选择程序', exact: true }).click()
    const tab = editor().getByRole('tab', { name: '属性', exact: true })
    if (await tab.getAttribute('aria-expanded') !== 'true') await tab.click()
    const fields = page.locator('.right-sidebar textarea:visible')
    await expect(fields.first()).toBeVisible()
    const index = await fields.evaluateAll(nodes => nodes.findIndex(n => (n as HTMLTextAreaElement).value.includes('<!doctype html>')))
    expect(index).toBeGreaterThanOrEqual(0)
    const field = fields.nth(index)
    await field.focus()
    await field.evaluate(el => {
      const area = el as HTMLTextAreaElement
      const icon = '<i aria-hidden="true"></i>'
      const from = area.value.indexOf('<span class="pause">' + icon)
      if (from < 0) throw Error('旧暂停装饰已变化')
      const start = area.value.indexOf(icon, from)
      area.setSelectionRange(start, start + icon.length)
    })
    await field.press('Backspace')
    await field.press('Control+Enter')
    await expect.poll(async () => (await outer(page)).locator('.status .pause i').count()).toBe(0)
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await state()).dirty).toBe(false)
    log('作者手动删除独立暂停装饰', await verify(page, 70, 27, 24))
    await deliver('27人', 70, 27)
    expect(errors).toEqual([])
    log('通过')
  } catch (error) {
    log('失败', { error: String(error).slice(0, 1600), panel: page && await panel().allInnerTexts().catch(() => []) })
    if (app && page) await screenshot(app, page, dir, 'failure').catch(() => {})
    throw error
  } finally {
    if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
    if (app) await closeM20(app)
  }
})
