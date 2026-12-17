import { chromium, expect, test, type ElectronApplication, type Frame, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Workbook } from 'exceljs'
import { launchM20, closeM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, center, docState, drag, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
const source = process.env.GLX_FILE
const evidence = process.env.GLX_RECEIPT
const handout = process.env.GLX_PROGRAM_OUTPUT
const save = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data, null, 2))

// Read the displayed result, not the author's binding data. A GLX edit can replace
// both frames, so always resolve current ones and ignore thumbnail runtimes.
async function readTrip(frame: Frame) {
  return frame.evaluate(() => {
    const label = (id: string) => document.getElementById(id)?.textContent?.trim() ?? ''
    const number = (id: string) => parseFloat(label(id))
    const input = (id: string) => (document.getElementById(id) as HTMLInputElement)?.value
    return { threshold: number('threshold'), required: Number(label('minimumText').match(/\d+/)?.[0]),
      actual: label('actualStatus'), trial: label('trialStatus'),
      actualTotal: number('actualTotal'), trialTotal: number('trialTotal'), actualRate: number('actualRate'),
      trialRate: number('trialRate'), actualB: number('actualB'), count: Number(input('numberInput')),
      slider: Number(input('slider')), note: input('note'), example: document.body.innerText.includes('去年按 70% 计算') }
  })
}
async function checkTrip(page: Page, threshold: number, count: number, note = '', required = 60 * threshold / 100, actualB = 23) {
  const status = (total: number) => total >= required ? '成行' : '暂缓'
  const rate = (b: number) => expect.closeTo(Number(((18 + b) / 60 * 100).toFixed(1)), 1)
  let latest!: Awaited<ReturnType<typeof readTrip>>
  await expect.poll(async () => {
    try {
      latest = await readTrip(await canvasFrame(page, '#actualStatus'))
      return latest
    } catch (error) {
      if (/detached|destroyed|navigation/i.test(String(error))) return null
      throw error
    }
  }, { timeout: 20_000 }).toEqual({ threshold, required, actual: status(18 + actualB), trial: status(18 + count),
    actualTotal: 18 + actualB, trialTotal: 18 + count, actualRate: rate(actualB),
    trialRate: rate(count), actualB, count, slider: count, note, example: true })
  return latest
}

async function chooseSavePath(app: ElectronApplication, path: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, path)
}

async function exportPage(app: ElectronApplication, page: Page, delivery: string) {
  const programOnly = !!handout
  await chooseSavePath(app, delivery)
  await page.getByTestId('export-menu-trigger').click()
  if (programOnly) {
    await page.getByTestId('export-settings').click()
    const settings = page.getByRole('dialog', { name: '导出设置' })
    await settings.getByLabel('导出格式').selectOption('single-html')
    await settings.getByRole('button', { name: '导出', exact: true }).click()
  } else await page.getByTestId('export-single-html').click()
  const preflight = page.getByRole('alertdialog', { name: '单 HTML 导出预检' })
  await expect.poll(async () => existsSync(delivery) || await preflight.isVisible(), { timeout: 45_000 }).toBe(true)
  if (await preflight.isVisible()) {
    await expect(preflight).toContainText('0 个错误')
    await preflight.getByRole('button', { name: '继续导出' }).click()
    await expect.poll(() => existsSync(delivery), { timeout: 45_000 }).toBe(true)
  }
}

test(handout ? 'export the selected responsive family handout from the adapted GLX'
  : 'embedded worksheet and HTML follow a single edit, undo and GLX-only cold open', async ({}, info) => {
  test.skip(!source || !evidence || !!process.env.GLX_READER)
  if (!source || !evidence) return
  test.setTimeout(240_000)
  mkdirSync(evidence, { recursive: true })
  const name = basename(source), saved = join(evidence, 'author-75.glx')
  const errors: string[] = [], steps: unknown[] = []
  const result: Record<string, unknown> = { source, steps, errors }
  const persist = () => save(join(evidence, 'desktop.json'), result)
  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const start = async (phase: string, glx: string) => {
    const directory = info.outputPath(phase), workspace = join(directory, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const copy = join(workspace, name)
    copyFileSync(glx, copy)
    const files = readdirSync(workspace)
    expect(files).toEqual([name])
    const desktop = await launchM20({ directory, workspace, profile: join(directory, 'profile') })
    app = desktop.app
    page = desktop.page
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1740, 1080))
    steps.push({ phase, files, pid: app.process().pid, offline: true })
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    return copy
  }
  const state = () => docState(page, id)
  const record = async (phase: string, threshold: number, depth: number, actualB = 23) => {
    result.phase = phase
    persist()
    await expect.poll(async () => (await state()).undoDepth, { timeout: 30_000 }).toBe(depth)
    const view = await checkTrip(page, threshold, actualB, '', undefined, actualB)
    const cell = '[data-cell="I1"]'
    const verdict = (await canvasFrame(page, cell)).locator(cell).first()
    await expect(verdict).toHaveText(view.actual)
    const { project: _, ...history } = await state()
    steps.push({ phase, view, verdict: await verdict.innerText(), ...history })
    persist()
  }
  const editor = () => page.getByTestId('embedded-workbook')
  const shell = () => page.locator('.course-editor-frame:visible').first()
  const view = () => shell().locator('[data-embedded-workbook-view]:visible').first()
  const undo = () => shell().getByRole('button', { name: '撤销', exact: true }).click()
  const finish = async () => {
    await editor().getByRole('button', { name: '完成编辑', exact: true }).click()
    await expect(editor()).toBeHidden()
  }
  const openCell = async (cell: string, expected: string) => {
    const selector = '[data-cell="' + cell + '"]'
    const at = center((await bounds(await canvasFrame(page, selector), { cell: selector })).cell!)
    await page.mouse.dblclick(at.x, at.y, { delay: 50 })
    const address = editor().getByLabel('转到单元格', { exact: true })
    await expect(address).toHaveValue(cell, { timeout: 20_000 })
    const field = editor().getByLabel('单元格内容或公式', { exact: true })
    await expect(field).toHaveValue(expected)
    return field
  }
  const edit = async (percent: number, depth: number) => {
    result.phase = 'F1 → ' + percent + '%'
    const field = await openCell('F1', '0.7')
    await field.fill(String(percent / 100))
    await field.press('Enter')
    await expect.poll(async () => (await state()).undoDepth, { timeout: 30_000 }).toBe(depth + 1)
    await expect(editor().locator('.office-sheet-editor')).toHaveAttribute('aria-busy', 'false')
    if (percent === 65) await screenshot(app!, page, evidence, 'editing')
    await finish()
    await record('F1=' + percent + '%', percent, depth + 1)
  }
  try {
    const copy = await start('initial', source)
    if (handout) {
      const view = await checkTrip(page, 75, 24)
      const before = await state()
      result.phase = 'export handout'
      await exportPage(app!, page, handout)
      expect((await state()).revision).toBe(before.revision)
      steps.push({ phase: 'parent handout', view, file: handout })
      expect(errors).toEqual([])
      result.phase = 'passed'
      return
    }
    const depth = (await state()).undoDepth
    await record('opened', 70, depth)
    result.phase = 'drag'
    // Let the hidden Electron compositor paint the first hit-test surface.
    await screenshot(app!, page, evidence, 'opened')
    const before = (await view().boundingBox())!
    await drag(page, center(before), -40, 0)
    await expect.poll(async () => (await state()).undoDepth).toBe(depth + 1)
    await expect(editor()).toBeHidden()
    const moved = (await view().boundingBox())!
    expect(moved.x).toBeLessThan(before.x - 20)
    await undo()
    await expect.poll(async () => (await state()).undoDepth).toBe(depth)
    await expect.poll(async () => (await view().boundingBox())?.x).toBeCloseTo(before.x, 0)
    steps.push({ phase: 'drag and undo', before, moved })
    await edit(65, depth)
    await screenshot(app!, page, evidence, 'changed-65')
    await undo()
    await record('undo', 70, depth)
    const actual = await openCell('C3', '23')
    await actual.fill('27')
    await actual.press('Enter')
    await expect.poll(async () => (await state()).undoDepth, { timeout: 30_000 }).toBe(depth + 1)
    await expect(editor().locator('.office-sheet-editor')).toHaveAttribute('aria-busy', 'false')
    await finish()
    await record('C3=27', 70, depth + 1, 27)
    await undo()
    await record('C3 undo', 70, depth)
    await edit(75, depth)
    await shell().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await state()).dirty).toBe(false)
    await closeM20(app!)
    app = undefined
    copyFileSync(copy, saved)

    await start('cold', saved)
    const coldDepth = (await state()).undoDepth
    await record('cold-open', 75, coldDepth)
    await screenshot(app!, page, evidence, 'reopened-75')
    result.phase = 'extract'
    await openCell('F1', '0.75')
    const workbook = join(evidence, 'extracted-75.xlsx')
    await chooseSavePath(app!, workbook)
    await editor().getByRole('button', { name: '取出工作簿', exact: true }).click()
    await expect.poll(() => existsSync(workbook)).toBe(true)
    const book = await new Workbook().xlsx.readFile(workbook)
    const sheet = book.getWorksheet('原表')!
    const values = Object.fromEntries(['F1', 'C3', 'I1', 'I4'].map(cell => [cell, sheet.getCell(cell).value]))
    expect(values).toMatchObject({ F1: 0.75, C3: 23, I1: { formula: 'IF(I4>=$F$1,"成行","暂缓")', result: '暂缓' },
      I4: { formula: 'SUM(C2:C3)/SUM(B2:B3)', result: expect.closeTo(41 / 60) } })
    steps.push({ phase: 'extract', values })
    await finish()
    // Keep the same threshold. A program comparing a copied percentage would
    // still accept the 45th passenger after the workbook requires 46.
    result.phase = 'strict formula'
    const formula = await openCell('I1', '=IF(I4>=$F$1,"成行","暂缓")')
    await formula.fill('=IF(I4>$F$1,"成行","暂缓")')
    await formula.press('Enter')
    await expect.poll(async () => (await state()).undoDepth, { timeout: 30_000 }).toBe(coldDepth + 1)
    await expect(editor().locator('.office-sheet-editor')).toHaveAttribute('aria-busy', 'false')
    await finish()
    steps.push({ phase: 'strict formula', view: await checkTrip(page, 75, 23, '', 46) })
    await undo()
    await record('formula undo', 75, coldDepth)
    result.phase = 'export'
    const delivery = join(evidence, 'delivery-75.html')
    const beforeExport = await state()
    await exportPage(app!, page, delivery)
    expect(await state()).toMatchObject({ dirty: beforeExport.dirty, revision: beforeExport.revision })
    expect(errors).toEqual([])
    result.phase = 'passed'
  } catch (error) {
    result.failure = String(error).slice(0, 1400)
    if (page && app) {
      result.currentProgram = await state().then(({ project }) => Object.values(project.instances).map(i => i.authoring?.workbookProgram)
        .filter(link => link).map(link => JSON.parse(link!.values).cells)).catch(() => undefined)
      result.visible = await Promise.all(page.frames().map(f => f.evaluate(() => document.body?.innerText.slice(0, 800)).catch(() => '')))
      await screenshot(app, page, evidence, 'failure').catch(() => {})
    }
    throw error
  } finally {
    if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
    persist()
    if (app) await closeM20(app)
  }
})

test('offline reader uses workbook verdicts and discards changes when reopened', async () => {
  test.skip(!evidence || !source && !process.env.GLX_READER)
  if (!evidence) return
  mkdirSync(evidence, { recursive: true })
  const file = process.env.GLX_READER ?? handout ?? join(evidence, 'delivery-75.html')
  const html = readFileSync(file, 'utf8')
  expect(/application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/i.test(html)).toBe(false)
  const opening = Number(process.env.GLX_OPENING ?? (handout ? 24 : 23))
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    for (const width of [1366, 390]) {
      const mobile = width === 390, steps: unknown[] = [], errors: string[] = []
      const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 768 }, offline: true, hasTouch: mobile, isMobile: mobile })
      page.setDefaultTimeout(6000)
      page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()) })
      page.on('pageerror', error => errors.push(error.message))
      const name = 'reader-' + width
      try {
        await page.goto(pathToFileURL(file).href)
        steps.push(await checkTrip(page, 75, opening))
        const resources = await page.evaluate(() => {
          const entry = document.getElementById('course-data')
          return entry ? JSON.parse(entry.textContent!).course?.assets : null
        })
        expect(/\.(xlsx|py)\b/i.test(JSON.stringify(resources))).toBe(false)
        const frame = await canvasFrame(page, '#numberInput')
        const input = frame.locator('#numberInput')
        const click = async (id: string) => {
          await frame.locator(id).scrollIntoViewIfNeeded()
          const point = center((await bounds(frame, { button: id })).button!)
          if (mobile) await page.touchscreen.tap(point.x, point.y)
          else await page.mouse.click(point.x, point.y)
        }
        await input.fill('26')
        await input.blur()
        steps.push(await checkTrip(page, 75, 26))
        await click('#plus')
        steps.push(await checkTrip(page, 75, 27))
        await frame.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
        await page.screenshot({ path: join(evidence, name + '.png') })
        await click('#minus')
        steps.push(await checkTrip(page, 75, 26))
        await click('#reset')
        steps.push(await checkTrip(page, 75, 23))
        const note = '我周四前确认'
        await frame.locator('#note').fill(note)
        await click('#plus')
        steps.push(await checkTrip(page, 75, 24, note))
        await page.reload()
        steps.push(await checkTrip(page, 75, opening))
        expect(errors).toEqual([])
      } catch (error) {
        await page.screenshot({ path: join(evidence, name + '-failure.png') }).catch(() => {})
        throw error
      } finally {
        save(join(evidence, name + '.json'), { file, width, mobile, browser: browser.version(), offline: true, steps, errors })
        await page.close()
      }
    }
  } finally { await browser.close() }
})
