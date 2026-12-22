import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { organizeFilm } from '../fixtures/glx-v2/film/organize'
import { copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { BACKGROUND_E2E_ENV } from '../../src/main/windowVisibility'

const cwd = process.env.GLX_TEST_APP || resolve('.')
async function launch(profile: string, selected: string, save: string) {
  const app = await electron.launch({ cwd, args: ['.', '--user-data-dir=' + profile],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', [BACKGROUND_E2E_ENV]: '1' } })
  const page = await app.firstWindow()
  page.setDefaultTimeout(6500)
  await app.evaluate(({ BrowserWindow, dialog }, files) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(1650, 1020)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.selected] })
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: files.save })
  }, { selected, save })
  page.on('pageerror', e => console.log('Renderer:', e.message.slice(0, 260)))
  return { app, page }
}

async function menu(page: Page, item: string) {
  const button = page.getByRole('button', { name: item, exact: true })
  await page.getByLabel('新建标签页').first().waitFor({ state: 'attached' })
  if (!(await button.first().isVisible())) await page.getByLabel('新建标签页').first().click()
  await button.first().click()
}

// Chromium hit testing inside a CSS-scaled sandbox needs the local point
// projected through the visible frame, including its scroll and scale.
async function editorClick(page: Page, selector: string, offset?: { x: number; y: number }) {
  const editor = page.locator('.glx-source-editor')
  const item = editor.frameLocator('iframe').locator(selector)
  await expect(item).toBeVisible()
  if (!offset) await expect(editor.locator('.glx-source-pick')).toHaveCount(0)
  await editor.locator('iframe').waitFor({ state: 'visible' })
  await item.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const pos = await item.evaluate((el, offset) => {
    const rect = el.getBoundingClientRect()
    return { x: (rect.x + (offset?.x ?? rect.width / 2)) / innerWidth,
      y: (rect.y + (offset?.y ?? rect.height / 2)) / innerHeight }
  }, offset)
  const frame = (await editor.locator('iframe').boundingBox())!
  if (offset) return editor.locator('.glx-source-pick').click({ position: { x: pos.x * frame.width, y: pos.y * frame.height } })
  const xy = { x: frame.x + pos.x * frame.width, y: frame.y + pos.y * frame.height }
  // Wait for Chromium's compositor to transfer real pointer hits from the
  // picking overlay to the child process before sending the single click.
  await expect.poll(async () => {
    await page.mouse.move(xy.x - 2, xy.y)
    await page.mouse.move(xy.x, xy.y)
    return item.evaluate(el => el.matches(':hover'))
  }, { timeout: 4500 }).toBe(true)
  await page.mouse.down()
  await page.mouse.up()
}

for (const prepared of [false, true]) test((prepared ? '一次整理后' : '原始') + '独立 22 页原件单页导入，改字、翻页、两次调序、撤销与冷开保留原交互', async () => {
  test.setTimeout(120_000)
  const root = await mkdtemp(join(tmpdir(), 'glx-stage3-independent-'))
  const input = join(root, '开场放映.html'), output = join(root, '放映.glx')
  await copyFile(resolve('tests/fixtures/glx-v2/film/independent.html'), input)
  if (prepared) await writeFile(input, organizeFilm(await readFile(input, 'utf8')))
  const original = await readFile(input, 'utf8')
  const { app, page } = await launch(join(root, 'new'), input, output)
  const project = page.locator('.glx-workspace')
  const first = project.frameLocator('.glx-page-session:not([hidden]) .glx-surface-page > .glx-surface-original iframe.glx-frame')
  const title = '空椅子的故事', time = '1月19日晚八点　梧桐小厅'
  try {
    await menu(page, '导入原件与资料')
    await page.getByRole('button', { name: '从原件创建工程' }).click()
    await expect(project.locator('.glx-rail-head')).toContainText('1 / 1')
    await expect(first.locator('section')).toHaveCount(22)
    await expect(first.locator('section.on h1')).toBeVisible()
    await project.getByRole('button', { name: '编辑本页' }).click()
    await editorClick(page, 'section.on h1', { x: 28, y: 28 })
    const editor = page.locator('.glx-source-editor')
    const field = editor.getByLabel('选中文字')
    const source = editor.getByLabel('原件源码')
    await expect(field).toHaveValue('空椅子')
    await field.fill(title)
    await field.press('Enter')
    const live = editor.frameLocator('iframe')
    await expect(live.locator('section.on h1')).toContainText(title)
    const rows = editor.getByLabel('选择程序内页')
    await expect(rows.locator('option')).toHaveCount(22)
    if (prepared) {
      await rows.selectOption({ index: 6 })
      await expect(live.locator('#page')).toHaveText('07 / 22')
      for (const [from, to] of [['单号 / 场次', '场次与单号'], ['场次与单号', '票号与场次']]) {
        const selector = '#rawA th:first-child'
        await expect(live.locator(selector)).toBeVisible()
        await editorClick(page, selector, { x: 25, y: 18 })
        await expect(field).toHaveValue(from)
        await field.fill(to)
        await field.press('Enter')
        await expect(live.locator(selector)).toHaveText(to)
        await expect(live.locator('#rawB th:first-child')).toHaveText('单号 / 场次')
      }
    }
    await rows.selectOption({ label: '22 · 下次亮灯，给你留把椅子。' })
    await editor.getByLabel('移至内页位置').selectOption('0')
    const paragraph = 'section.on .over p:last-child'
    await expect(live.locator(paragraph)).toHaveText('1月17日晚七点　梧桐小厅')
    for (const [from, to] of [['1月17日晚七点　梧桐小厅', '1月18日晚七点　梧桐小厅'], ['1月18日晚七点　梧桐小厅', time]]) {
      await editorClick(page, paragraph, { x: 58, y: 20 })
      await expect(field).toHaveValue(from)
      await field.fill(to)
      await field.press('Enter')
      await expect(live.locator(paragraph)).toHaveText(to)
    }
    await rows.selectOption({ label: '18 · 下季亲子占多少？报个整数试试' })
    await editor.getByLabel('移至内页位置').selectOption('0')
    await expect(live.locator('#lab.on')).toBeVisible()
    const updated = await source.inputValue()
    expect(updated).toContain('<h1>' + title + '<br>')
    expect(updated).toContain('>' + time + '</p>')
    expect(updated).not.toMatch(/cw-text:|cw-html-authoring|glx\.edit|domTextOverrides/)
    console.log('独立稿原始与连续编辑源码字节', Buffer.byteLength(original), Buffer.byteLength(updated))
    await editor.getByRole('button', { name: '运行交互' }).click()
    await editorClick(page, '#plus')
    await expect(live.locator('#pct')).toHaveText('51%')
    await editor.getByRole('button', { name: '返回画布' }).click()
    await project.getByTitle('撤销', { exact: true }).click()
    await expect(first.locator(paragraph)).toHaveText(time)
    await project.getByTitle('重做', { exact: true }).click()
    await expect(first.locator('#lab.on')).toBeVisible()
    await project.getByRole('button', { name: '保存', exact: true }).click()
    await expect(project.getByRole('button', { name: '已保存', exact: true })).toBeVisible()
  } catch (error) {
    console.log('编辑现场', (await page.locator('body').innerText()).slice(0, 700))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
    throw error
  } finally { await app.close() }
  expect(await readFile(input, 'utf8')).toBe(original)
  const cold = await launch(join(root, 'cold'), output, output)
  try {
    await menu(cold.page, '打开作品')
    await cold.page.getByRole('button', { name: '选择本地文件' }).click()
    const project = cold.page.locator('.glx-workspace')
    await expect(project.locator('.glx-rail-head')).toContainText('1 / 1')
    await project.getByRole('button', { name: '编辑本页' }).click()
    const editor = project.locator('.glx-source-editor')
    const live = editor.frameLocator('iframe')
    await expect(live.locator('section')).toHaveCount(22)
    await expect(live.locator('#lab.on')).toBeVisible()
    await editor.getByRole('button', { name: '运行交互' }).click()
    if (prepared) {
      await expect(live.locator('#rawA th:first-child')).toHaveText('票号与场次')
      await expect(live.locator('#rawB th:first-child')).toHaveText('单号 / 场次')
      await expect(live.locator('#rawB tbody tr').first()).toBeAttached()
    }
    await editorClick(cold.page, '#minus')
    await expect(live.locator('#pct')).toHaveText('49%')
    await editorClick(cold.page, '#next')
    await expect(live.locator('section.on .over p:last-child')).toHaveText(time)
    await editorClick(cold.page, '#next')
    await expect(live.locator('section.on h1')).toContainText(title)
    await expect(live.locator('#page')).toHaveText('03 / 22')
  } finally { await cold.app.close() }
})

test('内置 22 幕脚本原稿经整壳点选改字、调序、撤销与跨进程冷开', async () => {
  test.setTimeout(120_000)
  const root = await mkdtemp(join(tmpdir(), 'glx-stage3-external-'))
  const input = join(root, '脚本22幕.html'), output = join(root, '脚本作品.glx')
  await copyFile(resolve('tests/fixtures/glx-v2/film/internal.html'), input)
  const { app, page } = await launch(join(root, 'new'), input, output)
  const workspace = page.locator('.glx-workspace')
  const first = workspace.frameLocator('.glx-page-session:not([hidden]) .glx-surface-page > .glx-surface-original iframe.glx-frame')
  try {
    await menu(page, '自然语言创作')
    await page.getByRole('button', { name: '新建 果铃工程' }).click()
    await workspace.getByRole('button', { name: '导入网页' }).click()
    await expect(first.locator('#film > section')).toHaveCount(22)
    console.log('22 幕原稿已经在画布载入。')
    await expect(first.locator('h1').first()).toBeVisible()
    await workspace.getByRole('button', { name: '编辑本页' }).click()
    await editorClick(page, 'h1', { x: 22, y: 15 })
    const editor = page.locator('.glx-source-editor')
    const field = editor.getByLabel('选中文字')
    await expect(field).toHaveValue('空椅子')
    await field.fill('第一排的椅子')
    await field.press('Enter')
    const live = editor.frameLocator('iframe')
    await expect(live.locator('h1')).toContainText('第一排的椅子')
    expect(await editor.getByLabel('原件源码').inputValue()).toContain('<h1>第一排的椅子<br>')
    const rows = editor.getByLabel('选择程序内页')
    await expect(rows.locator('option')).toHaveCount(22)
    await rows.selectOption({ label: '6 · 现场押票' })
    await expect(live.locator('#part')).toHaveText('现场押票')
    await editor.getByLabel('移至内页位置').selectOption('0')
    await expect(live.locator('#part')).toHaveText('现场押票')
    await editor.getByRole('button', { name: '运行交互' }).click()
    await editorClick(page, '[data-bet="A"]')
    await expect(live.locator('#pick')).toHaveText('多数押 A')
    await editorClick(page, '#next')
    await expect(live.locator('#part')).toHaveText('特别放映')
    await editor.getByRole('button', { name: '点选编辑' }).click()
    await editorClick(page, 'h1', { x: 24, y: 20 })
    await expect(field).toHaveValue('第一排的椅子')
    await field.fill('第一排还有空座吗')
    await field.press('Enter')
    await expect(editor.getByLabel('原件源码')).toHaveValue(/<h1>第一排还有空座吗<br>/)
    await rows.selectOption({ label: '17 · 现场试算' })
    await editor.getByLabel('移至内页位置').selectOption('0')
    await expect(live.locator('#part')).toHaveText('现场试算')
    await editor.getByRole('button', { name: '运行交互' }).click()
    await editorClick(page, '#plus')
    await expect(live.locator('#p')).toHaveValue('51')
    await editor.getByRole('button', { name: '返回画布' }).click()
    await workspace.getByTitle('撤销', { exact: true }).click()
    await expect(first.locator('#part')).toHaveText('现场押票')
    await workspace.getByTitle('重做', { exact: true }).click()
    await expect(first.locator('#part')).toHaveText('现场试算')
    await workspace.getByTitle('上移页面').click()
    await expect(workspace.locator('.glx-rail-head')).toContainText('1 / 2')
    await workspace.getByTitle('撤销', { exact: true }).click()
    await expect(workspace.locator('.glx-rail-head')).toContainText('2 / 2')
    await workspace.getByTitle('重做', { exact: true }).click()
    await expect(workspace.locator('.glx-rail-head')).toContainText('1 / 2')
    await workspace.getByRole('button', { name: '保存', exact: true }).click()
    await expect(workspace.getByRole('button', { name: '已保存', exact: true })).toBeVisible()
  } catch (error) {
    console.log('编辑现场', (await page.locator('body').innerText()).slice(0, 820))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
    throw error
  } finally { await app.close() }
  const cold = await launch(join(root, 'cold'), output, output)
  try {
    await menu(cold.page, '打开作品')
    await cold.page.getByRole('button', { name: '选择本地文件' }).click()
    const project = cold.page.locator('.glx-workspace')
    const frame = project.frameLocator('.glx-page-session:not([hidden]) .glx-surface-page > .glx-surface-original iframe.glx-frame')
    await expect(project.locator('.glx-rail-head')).toContainText('1 / 2')
    await expect(frame.locator('#film > section')).toHaveCount(22)
    await expect(frame.locator('#part')).toHaveText('现场试算')
    await project.getByRole('button', { name: '编辑本页' }).click()
    const editor = project.locator('.glx-source-editor')
    const live = editor.frameLocator('iframe')
    await editor.getByRole('button', { name: '运行交互' }).click()
    await editorClick(cold.page, '#minus')
    await expect(live.locator('#p')).toHaveValue('49')
    await editorClick(cold.page, '#next')
    await expect(live.locator('#part')).toHaveText('现场押票')
    await editorClick(cold.page, '[data-bet="B"]')
    await expect(live.locator('#pick')).toHaveText('多数押 B')
    await editorClick(cold.page, '#next')
    await expect(live.locator('h1')).toContainText('第一排还有空座吗')
    const text = await project.getByLabel('原件源码').inputValue()
    expect(text).toContain('<h1>第一排还有空座吗<br>')
    expect(text).not.toMatch(/cw-text:|cw-html-authoring|glx\.edit|domTextOverrides/)
  } finally { await cold.app.close() }
})
