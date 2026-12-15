import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, center, docState, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const headings = [
  ['#try-title', '试算一下乙班报名人数'],
  ['#why-title', '为什么不能把两个百分比直接平均？'],
  ['#rule-title', '成行线怎么判断？'],
] as const
const figure = 'figure[data-trial-input="C3"]'
const decision = figure + ' figcaption strong'

async function readView(page: Page) {
  const [body, trial] = await Promise.all([canvasFrame(page, '#try-title'), canvasFrame(page, figure)])
  const [report, chart] = await Promise.all([
    body.evaluate(() => ({
      headings: Array.from(document.querySelectorAll('main h2'), node => node.textContent?.trim()),
      baseline: document.querySelector('.baseline')?.textContent,
      numbers: Array.from(document.querySelectorAll('.num'), node => Array.from(node.children, el => el.textContent)),
      rule: document.querySelector('section[aria-labelledby="rule-title"]')?.textContent,
    })),
    trial.locator(figure).evaluate(node => {
      const table = document.getElementById(node.getAttribute('data-trial-table')!) as HTMLTableElement
      return {
        range: node.getAttribute('data-trial-range'),
        count: node.querySelector<HTMLInputElement>('[type=number]')!.valueAsNumber,
        slider: node.querySelector<HTMLInputElement>('[type=range]')!.valueAsNumber,
        decision: node.querySelector('figcaption strong')?.textContent,
        reading: node.querySelector('figcaption output')?.textContent?.replace(/\s+/g, ' '),
        notice: node.querySelector('[role=status]')?.textContent,
        rows: Array.from(table.tBodies[0]!.rows, row => Array.from(row.cells, cell => cell.innerText.trim())),
        bars: Array.from(node.querySelectorAll('[role=meter]'), meter => [
          meter.getAttribute('aria-label'), meter.getAttribute('aria-valuetext'),
          parseFloat((meter.firstElementChild as HTMLElement).style.width),
        ]),
      }
    }),
  ])
  return { report, chart }
}

async function checkView(page: Page, count: 23 | 24) {
  const rows = [['甲班', '90.0%'], ['乙班', count === 23 ? '57.5%' : '60.0%'], ['合计', count === 23 ? '68.3%' : '70.0%']]
  let result!: Awaited<ReturnType<typeof readView>>
  await expect.poll(async () => {
    try {
      result = await readView(page)
      return result.chart
    } catch (error) {
      // An edit remounts the iframe containing the Excel chart.
      if (/detached|destroyed|navigation/i.test(String(error))) return null
      throw error
    }
  }, { timeout: 15_000 }).toMatchObject({
    range: 'H1:I4', count, slider: count, decision: count === 23 ? '暂缓' : '成行',
    reading: rows[2]!.join(' '), notice: count === 23 ? '' : expect.stringContaining('假设 24'),
    rows, bars: rows.map(([name, rate]) => [name, rate, parseFloat(rate!)]),
  })
  expect(result.report.headings).toEqual(headings.map(([, title]) => title))
  expect(result.report.baseline).toContain('乙班 23 / 40')
  expect(result.report.numbers.at(-1)).toEqual(['合并实报', '41 / 60', '68.3%'])
  expect(result.report.rule).toContain('距离 42 人的成行线还差 1 人')
  return result
}

test('jump from chapters to the Excel trial, edit its opening value and reopen the saved GLX copy', async ({}, info) => {
  const file = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT
  test.skip(!file || !dir)
  if (!file || !dir) return
  test.setTimeout(150_000)
  const name = basename(file), workspace = join(dir, 'workspace'), copy = join(workspace, name)
  mkdirSync(workspace, { recursive: true })
  copyFileSync(file, copy, constants.COPYFILE_EXCL)
  const steps: unknown[] = []
  const record = (op: string, data: object = {}) => {
    steps.push({ op, ...data })
    writeFileSync(join(dir, 'result.json'), JSON.stringify({ file, copy, steps }, null, 2))
  }
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const state = () => docState(page, id)
  const directory = () => page.getByTestId('program-directory')
  const editor = () => page.locator('.course-editor-frame:visible')
  const shot = (name: string) => screenshot(app!, page, dir, name)
  const openDirectory = async () => {
    const toggle = editor().locator('[aria-controls="embedded-editor-structure"]')
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    await directory().getByRole('searchbox', { name: '搜索程序内容' }).clear()
    await expect(directory().locator('button[data-kind="section"]')).toHaveText(headings.map(([, title]) => title))
  }
  const start = async (profile: 'author' | 'cold') => {
    const desktop = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(profile) })
    app = desktop.app
    page = desktop.page
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await openDirectory()
    record(profile, { pid: app.process().pid, places: await directory().allInnerTexts() })
    return state()
  }
  const jump = async (row: Locator, selector: string, via: Locator = row) => {
    const before = await (await canvasFrame(page, '#try-title')).evaluate(() => scrollY)
    await via.click()
    await expect(row).toHaveAttribute('aria-current', 'location')
    await expect(directory()).toHaveAttribute('aria-busy', 'false')
    // Verify that the directory, without an extra manual scroll, reveals the target in the actual canvas.
    const target = (await canvasFrame(page, selector)).locator(selector)
    await expect(target).toBeInViewport({ ratio: 0.95 })
    const after = await (await canvasFrame(page, '#try-title')).evaluate(() => scrollY)
    record(via === row ? 'jump' : 'route-jump', { row: await row.innerText(), selector, before, after, rect: await target.boundingBox() })
    return after
  }
  const openTrial = async (query: '合计' | 'C3') => {
    await directory().getByRole('searchbox', { name: '搜索程序内容' }).fill(query)
    const trial = directory().locator('button[data-kind="trial"]')
    await expect(trial.locator('mark').first()).toHaveText(query)
    await expect(trial).toContainText(/C3.*原值 23/)
    if (query === '合计') {
      await expect(trial).toContainText(/合计\s*68\.3%/)
      await expect(trial).toContainText('H1:I4')
    } else await expect(trial).toContainText('开场 24')
    const scroll = await jump(trial, decision)
    await shot(query === '合计' ? '02-total' : '06-reopened')
    return scroll
  }
  const properties = async (value: number) => {
    const point = center((await bounds(await canvasFrame(page, decision), { decision })).decision!)
    await page.mouse.click(point.x, point.y)
    const tab = editor().getByRole('tab', { name: '属性', exact: true })
    if (await tab.getAttribute('aria-expanded') !== 'true') await tab.click()
    const panel = page.getByTestId('glx-trial-properties')
    const combo = panel.getByRole('combobox', { name: '试算输入 C3' })
    await expect(combo).toHaveValue(String(value))
    const source = await panel.getByTestId('glx-trial-source').innerText()
    expect(source).toContain('H1:I4')
    record('canvas-properties', { point, value, source })
    await shot(value === 23 ? '03-properties' : '07-reopened-properties')
    return combo
  }
  const section = (title: string) => directory().locator('button[data-kind="section"]').filter({ hasText: title })
  const trialRow = () => directory().locator('button[data-kind="trial"]')
  const menu = async (name: '程序位置' | '讲解路线') => {
    await page.getByRole('button', { name: '展开' + name }).click()
    return page.getByRole('menu', { name })
  }
  const route = async (action: string, titles: string[]) => {
    const popup = await menu(action === '加入讲解路线' ? '程序位置' : '讲解路线')
    await popup.getByRole('menuitem', { name: action }).click()
    if (action === '重命名讲解位置') {
      const input = page.getByRole('textbox', { name: '讲解位置名称' })
      await input.fill(titles.at(-1)!)
      await input.press('Enter')
    }
    const marks = async () => {
      const { project } = await state()
      return project.instances[project.rootIds[0]!]!.authoring?.programBookmarks ?? []
    }
    await expect.poll(async () => (await marks()).map(x => x.title)).toEqual(titles)
    record(action, { marks: await marks() })
  }
  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    const initial = await start('author')
    const original = await checkView(page, 23)
    record('original', original)
    let last = 0
    for (const [selector, title] of headings) {
      last = await jump(section(title), selector)
    }
    await shot('01-chapters')
    expect(await openTrial('合计')).toBeLessThan(last)
    const combo = await properties(23)
    const before = await state()
    expect(before.revision).toBe(initial.revision)
    expect(before.undoDepth).toBe(initial.undoDepth)
    expect(before.dirty).toBe(false)
    await combo.selectOption('24')
    await expect.poll(async () => (await state()).undoDepth).toBe(initial.undoDepth + 1)
    const changed = await checkView(page, 24)
    expect(changed.report).toEqual(original.report)
    record('changed', changed)
    await openDirectory()
    const [selector, rule] = headings[2], example = '再报一人会怎样？'
    await jump(section(rule), selector)
    await route('加入讲解路线', [rule])
    await jump(trialRow(), decision)
    await route('加入讲解路线', [rule, 'Excel 试算 · 乙班已报名人数'])
    await route('重命名讲解位置', [rule, example])
    await route('前移讲解位置', [example, rule])
    await shot('04-route')
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await state()).dirty).toBe(false)
    const saved = await state()
    expect(openCourseProjectV10Archive(readFileSync(copy)).project).toEqual(saved.project)
    record('saved', { revision: saved.revision, dirty: saved.dirty, undoDepth: saved.undoDepth })
    await closeM20(app!)
    app = undefined
    const cold = await start('cold')
    expect(cold.project).toEqual(saved.project)
    const reopened = await checkView(page, 24)
    expect(reopened.report).toEqual(original.report)
    const popup = await menu('讲解路线')
    await expect(popup.getByRole('menuitem', { name: '1 · ' + example })).toBeVisible()
    await shot('05-reopened-route')
    const ruleScroll = await jump(section(rule), selector, popup.getByRole('menuitem', { name: '2 · ' + rule }))
    const first = (await menu('讲解路线')).getByRole('menuitem', { name: '1 · ' + example })
    expect(await jump(trialRow(), decision, first)).toBeLessThan(ruleScroll)
    await openTrial('C3')
    await properties(24)
    record('passed', reopened)
  } catch (error) {
    record('failed', { error: String(error).slice(0, 1800), directory: page && await directory().allInnerTexts().catch(() => []) })
    if (app && page) await shot('failure').catch(() => {})
    throw error
  } finally {
    if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
    if (app) await closeM20(app)
  }
})
