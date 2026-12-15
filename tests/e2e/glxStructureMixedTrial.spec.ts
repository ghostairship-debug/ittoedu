import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import { canvasFrame, docState, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
const figure = 'figure[data-trial-input="C3"]'
const renamed = '报名试算副本'

// The test fixture inserts a real spreadsheet program between slides 2 and 3 of the rain lesson.
test('navigate, edit, duplicate and present a live spreadsheet program between authored slides', async ({}, info) => {
  const source = process.env.GLX_MIXED_INPUT, dir = process.env.GLX_RECEIPT
  test.skip(!source || !dir)
  if (!source || !dir) return
  test.setTimeout(240_000)
  const name = basename(source), workspace = join(dir, 'workspace'), copy = join(workspace, name)
  mkdirSync(workspace, { recursive: true })
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const original = openCourseProjectV10Archive(readFileSync(copy)).project
  const roots = original.rootIds
  const [intro, diagram, trial, quiz, field] = roots
  const steps: unknown[] = [], errors: string[] = []
  const record = (op: string, facts: object = {}) => {
    steps.push({ op, ...facts })
    writeFileSync(join(dir, 'result.json'), JSON.stringify({ source, copy, steps, errors }, null, 2))
  }
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const read = () => docState(page, id)
  const editor = () => page.locator('.course-editor-frame:visible')
  const toolbar = (name: string) => editor().getByTestId('top-toolbar').getByRole('button', { name, exact: true })
  const shot = (op: string) => screenshot(app!, page, dir, op)
  const directory = () => editor().getByTestId('program-directory')
  const card = (key: string) => editor().locator('.bottom-scene-card[data-testid$="' + key + '"]')
  const main = (key: string) => card(key).locator('.bottom-scene-card__main')
  const go = async (key: string, marker: string) => {
    await main(key).click()
    await expect(main(key)).toHaveAttribute('aria-current', 'page')
    await canvasFrame(page, marker)
    record('edit-root', { key, title: await main(key).getAttribute('title'), marker })
  }
  const command = async (key: string, name: string) => {
    await main(key).click({ button: 'right' })
    await page.getByRole('menu', { name: '程序操作' }).getByRole('menuitem', { name, exact: true }).click()
  }
  const order = async (op: string, expected: string[]) => {
    await expect.poll(async () => (await read()).project.rootIds).toEqual(expected)
    const cards = editor().locator('.bottom-scene-card')
    await expect.poll(() => cards.evaluateAll(items => items.map(node => node.getAttribute('data-testid'))))
      .toEqual(expected.map(key => (original.instances[key]?.container ? 'bottom-scene-' : 'bottom-program-') + key))
    const { project, ...history } = await read()
    record(op, { ...history, roots: expected, names: expected.map(key => project.instances[key].name) })
    return project
  }
  const checkTrial = async () => {
    await expect.poll(async () => {
      const frame = await canvasFrame(page, figure)
      return frame.locator(figure).evaluate(node => ({
        count: node.querySelector<HTMLInputElement>('[type=number]')!.valueAsNumber,
        decision: node.querySelector('figcaption strong')?.textContent,
        total: node.querySelector('[role=meter][aria-label="合计"]')?.getAttribute('aria-valuetext'),
      })).catch(() => null)
    }).toEqual({ count: 24, decision: '成行', total: '70.0%' })
  }
  const edit = async () => {
    await go(diagram, '.steps')
    await go(trial, figure)
    const toggle = editor().locator('[aria-controls="embedded-editor-structure"]')
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    await directory().getByRole('searchbox', { name: '搜索程序内容' }).fill('合计')
    const row = directory().locator('button[data-kind="trial"]')
    await expect(row).toContainText(/合计\s*68\.3%/)
    await row.click()
    await expect(row).toHaveAttribute('aria-current', 'location')
    const output = (await canvasFrame(page, figure)).locator(figure + ' output')
    await expect(output).toBeInViewport()
    await expect(output).toHaveText('合计 68.3%')
    record('directory', { location: await row.innerText(), reading: await output.innerText() })
    await shot('01-search')
    await editor().getByRole('tab', { name: '图层', exact: true }).click()
    const layers = editor().getByTestId('program-layers')
    const header = layers.getByRole('button', { name: '班级', exact: true })
    await expect(header).toHaveAttribute('aria-pressed', 'false')
    const selected = await layers.locator('button[aria-pressed="true"]').allInnerTexts()
    record('selection', { selected, fields: await layers.locator('.program-layer-field').allInnerTexts() })
    expect(selected).toEqual(['合计 68.3%'])
    await shot('02-layers')
    await layers.getByRole('searchbox', { name: '搜索程序内容' }).fill('恢复原值')
    const field = layers.getByRole('button', { name: '恢复原值', exact: true })
    await field.click()
    await expect(field).toHaveAttribute('aria-pressed', 'true')
    await layers.getByRole('button', { name: '查看属性' }).click()
    const panel = editor().getByTestId('glx-trial-properties')
    await expect(panel.getByTestId('glx-trial-source')).toContainText('H1:I4')
    const combo = panel.getByRole('combobox', { name: '试算输入 C3' })
    await expect(combo).toHaveValue('23')
    const before = await read()
    expect(before.dirty).toBe(false)
    await combo.selectOption('24')
    await expect.poll(async () => (await read()).undoDepth).toBe(before.undoDepth + 1)
    await checkTrial()
    await shot('03-trial')
    await go(quiz, '#feedback')
    await expect(panel).toBeHidden()
    await go(trial, figure)
    await checkTrial()
    return order('trial-edited', roots)
  }
  const present = async () => {
    await toolbar('整课预览').click()
    const host = page.getByTestId('course-preview-host')
    for (const [i, marker] of ['.question', '.steps', '#try-title', '#feedback', '.maptitle'].entries()) {
      if (i) await page.getByTestId('course-preview-next').click()
      const key = roots[i], attr = key === trial ? 'data-component-program-root' : 'data-component-surface'
      const root = host.locator('[' + attr + '="' + key + '"]')
      await expect(root).toBeVisible()
      await expect(page.getByTestId('course-preview-feedback')).toBeHidden()
      // Restrict assertions to the preview. The editor behind the dialog may retain another live frame.
      const web = root.frameLocator('iframe').first()
      await expect(web.locator(marker)).toBeVisible()
      record('preview', { page: i + 1, key, marker, text: (await web.locator(marker).innerText()).slice(0, 140) })
      if (key === trial) {
        const chart = web.frameLocator('iframe[data-guoling-source]').locator(figure)
        await expect(chart.locator('[type=number]')).toHaveValue('24')
        await expect(chart.locator('figcaption strong')).toHaveText('成行')
        await expect(chart.locator('output')).toHaveText('合计 70.0%')
        await chart.locator('[type=number]').fill('23')
        await expect(chart.locator('figcaption strong')).toHaveText('暂缓')
        await expect(chart.locator('output')).toHaveText('合计 68.3%')
        record('preview-trial', { initial: 24, changed: 23, reading: await chart.locator('output').innerText() })
      }
      if (i >= 1 && i <= 3) await shot('preview-' + (i + 1))
    }
    await page.getByRole('button', { name: '关闭预览', exact: true }).click()
    await expect(host).toBeHidden()
  }
  const offline = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    const desktop = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
    app = desktop.app
    page = desktop.page
    page.on('pageerror', error => errors.push(error.message))
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await order('original', roots)
    const edited = await edit()
    await command(trial, '创建副本')
    await expect.poll(async () => (await read()).project.rootIds.length).toBe(6)
    const duplicate = (await read()).project.rootIds[3]
    const created = [intro, diagram, trial, duplicate, quiz, field], moved = [intro, diagram, trial, quiz, duplicate, field]
    const copied = await order('duplicate', created)
    expect(copied.instances[duplicate].data).toEqual(edited.instances[trial].data)
    await command(duplicate, '后移')
    await order('move', moved)
    await toolbar('撤销').click()
    await order('undo-move', created)
    await toolbar('重做').click()
    await order('redo-move', moved)
    await command(duplicate, '重命名')
    const title = card(duplicate).getByRole('textbox', { name: '程序名称' })
    await title.fill(renamed)
    await title.press('Enter')
    await expect(main(duplicate)).toHaveAttribute('title', renamed)
    await go(duplicate, figure)
    await checkTrial()
    await shot('04-renamed')
    await command(duplicate, '删除程序')
    const modal = page.getByRole('alertdialog')
    await expect(modal).toContainText(renamed)
    await modal.getByRole('button', { name: '删除程序' }).click()
    await order('delete', roots)
    await toolbar('撤销').click()
    const restored = await order('undo-delete', moved)
    expect(restored.instances[duplicate].name).toBe(renamed)
    await toolbar('重做').click()
    const final = await order('redo-delete', roots)
    expect(final.instances).toEqual(edited.instances)
    await toolbar('保存').click()
    await expect.poll(async () => (await read()).dirty).toBe(false)
    const saved = await read()
    expect(openCourseProjectV10Archive(readFileSync(copy)).project).toEqual(saved.project)
    await go(intro, '.question')
    await present()
    expect(await read()).toEqual(saved)
    expect(errors).toEqual([])
    record('passed', { revision: saved.revision, dirty: saved.dirty })
  } catch (error) {
    if (app && page) await shot('failure').catch(() => {})
    record('failed', { error: String(error).slice(0, 1400) })
    throw error
  } finally {
    if (offline === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = offline
    if (app) await closeM20(app)
  }
})
