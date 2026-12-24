import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { organizeFilm } from '../fixtures/glx-v2/film/organize'
import { copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { BACKGROUND_E2E_ENV } from '../../src/main/windowVisibility'
import { canvasFrame, editText, preview } from './helpers/glxLiveCanvas'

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

async function editPage(page: Page) {
  await page.getByRole('button', { name: '编辑本页', exact: true }).click()
  const editor = page.locator('.glx-source-editor')
  await expect(editor).toBeVisible()
  await expect(editor.getByLabel('选择程序内页')).toHaveCount(0)
  await expect(editor.getByLabel('移至内页位置')).toHaveCount(0)
  await expect(editor.getByRole('button', { name: '复制内页' })).toHaveCount(0)
  return editor
}

async function moveTo(page: Page, title: string, index: number) {
  const rail = page.locator('.glx-page-rail')
  await rail.getByTitle('页面总览').click()
  const target = rail.locator('.glx-rail-page').nth(index)
  const card = rail.getByTitle(title, { exact: true })
  await card.click()
  await expect(card).toHaveAttribute('aria-current', 'page')
  await card.dragTo(target, { targetPosition: { x: 12, y: 20 } })
  await expect(target).toHaveAttribute('title', title)
  await expect(target).toHaveAttribute('aria-current', 'page')
  await rail.getByTitle('返回页带').click()
}

async function makeCurrentPageEntry(page: Page) {
  const rail = page.locator('.glx-page-rail')
  await rail.getByTitle('页面总览').click()
  await rail.getByTitle('设为入口页').click()
  await expect(rail.locator('.glx-rail-page[aria-current="page"]').getByLabel('入口页')).toHaveCount(1)
  await rail.getByTitle('返回页带').click()
}

// Chromium hit testing inside a CSS-scaled sandbox needs the local point
// projected through the visible frame, including its scroll and scale.
async function editorClick(page: Page, selector: string, offset?: { x: number; y: number }, canvas = false) {
  const editor = page.locator('.glx-source-editor')
  const owner = canvas ? canvasFrame(page) : editor.locator('iframe')
  const item = owner.contentFrame().locator(selector)
  await expect(item).toBeVisible()
  if (!offset) await expect(editor.locator('.glx-source-pick')).toHaveCount(0)
  await owner.waitFor({ state: 'visible' })
  await item.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const pos = await item.evaluate((el, offset) => {
    const rect = el.getBoundingClientRect()
    return { x: (rect.x + (offset?.x ?? rect.width / 2)) / innerWidth,
      y: (rect.y + (offset?.y ?? rect.height / 2)) / innerHeight }
  }, offset)
  const frame = (await owner.boundingBox())!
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

test('连续 HTML 分节拆页可撤销，单项恢复保留分页及同名内容', async () => {
  test.setTimeout(90_000)
  const root = await mkdtemp(join(tmpdir(), 'glx-sections-'))
  const input = join(root, '风力.html'), output = join(root, '风力.glx')
  const source = '<!doctype html><meta charset="utf-8"><main><section><h2>天气</h2><p>晴天</p></section>' +
    '<section><h2>风力</h2><p>晴天</p></section></main>'
  await writeFile(input, source)
  const { app, page } = await launch(join(root, 'profile'), input, output)
  try {
    await menu(page, '用已有文件新建果铃工程')
    const frame = canvasFrame(page), live = frame.contentFrame()
    const project = page.locator('.glx-workspace')
    const rail = project.locator('.glx-page-rail')
    await expect(live.locator('p')).toHaveCount(2)
    await rail.getByTitle('页面选项').click()
    await rail.getByRole('button', { name: /按分节拆为 2 页/ }).click()
    await expect(rail.locator('.glx-rail-page')).toHaveCount(2)
    await expect(live.locator('p')).toHaveCount(1)
    await project.getByTitle('撤销', { exact: true }).click()
    await expect(live.locator('p')).toHaveCount(2)
    await expect(rail.locator('.glx-rail-page')).toHaveCount(1)
    await project.getByTitle('重做', { exact: true }).click()
    await expect(live.locator('p')).toHaveCount(1)
    await editText(frame, 'p', '晴天', '多云')
    await project.getByRole('button', { name: '本次修改', exact: true }).click()
    const changes = page.getByRole('dialog', { name: '本次修改' })
    await changes.getByRole('button', { name: '恢复原文' }).click()
    await expect(live.locator('p')).toHaveText('晴天')
    await changes.getByRole('button', { name: '关闭', exact: true }).click()
    await rail.getByTitle('风力', { exact: true }).click()
    await expect(live.locator('h2')).toHaveText('风力')
    await expect(live.locator('p')).toHaveText('晴天')
    await project.getByRole('button', { name: '保存', exact: true }).click()
    await expect(project.getByRole('button', { name: '已保存', exact: true })).toBeVisible()
    expect(await readFile(input, 'utf8')).toBe(source)
  } catch (error) {
    console.log((await page.locator('body').innerText()).slice(-700))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
    throw error
  } finally { await app.close() }
})

test('从原生页带进入第三方页面，原位改字、调序，保存冷开后仍能试算', async () => {
  test.setTimeout(90_000)
  const root = await mkdtemp(join(tmpdir(), 'glx-live-film-'))
  const input = join(root, '影展.html'), output = join(root, '影展.glx')
  await copyFile(resolve('tests/fixtures/glx-v2/film/independent.html'), input)
  const title = '下季亲子占多少？报个整数试试', updated = '下季亲子占比预测'
  for (const cold of [false, true]) {
    const { app, page } = await launch(join(root, cold ? 'cold' : 'author'), cold ? output : input, output)
    try {
      await menu(page, cold ? '打开文件' : '用已有文件新建果铃工程')
      const frame = canvasFrame(page), live = frame.contentFrame()
      const rail = page.locator('.glx-page-rail')
      const cards = rail.locator('.glx-rail-page')
      await expect(cards).toHaveCount(22)
      await expect(rail.getByText('管理内页')).toHaveCount(0)
      await expect(rail.locator('button[title^="按原程序翻页"]')).toHaveCount(0)
      await expect(live.locator('section.on')).toBeVisible()
      const target = cards.nth(cold ? 15 : 16)
      await expect(target).toHaveAttribute('title', cold ? updated : title)
      await target.click()
      await expect(target).toHaveAttribute('aria-current', 'page')
      await expect(live.locator('#lab.on')).toBeVisible()
      if (cold) {
        await expect(live.locator('#page')).toHaveText('16 / 22')
        await expect(live.locator('#lab h2')).toHaveText(updated)
        const list = page.locator('.glx-page-objects')
        await list.locator('summary').click()
        await list.getByRole('searchbox').fill('占比预测')
        await list.getByTitle(updated, { exact: true }).click()
        await page.getByRole('button', { name: '编辑文字', exact: true }).click()
        const field = page.getByLabel('原位编辑文字', { exact: true })
        await expect(field).toHaveValue(updated)
        await field.press('Escape')
        await preview(page)
        await expect(live.locator('#lab.on')).toBeVisible()
        await editorClick(page, '#plus', undefined, true)
        await expect(live.locator('#pct')).toHaveText('51%')
      } else {
        const list = page.locator('.glx-page-objects')
        await list.locator('summary').click()
        await expect(list.getByTitle(title, { exact: true })).toBeVisible()
        await editText(frame, '#lab h2', title, updated)
        await expect(list.getByTitle(updated, { exact: true })).toBeVisible()
        await expect(target).toHaveAttribute('title', updated)
        await rail.getByTitle('上移页面').click()
        await expect(cards.nth(15)).toHaveAttribute('title', updated)
        await expect(cards.nth(15)).toHaveAttribute('aria-current', 'page')
        await expect(live.locator('#lab.on')).toBeVisible()
        await expect(live.locator('#page')).toHaveText('16 / 22')
        const project = page.locator('.glx-workspace')
        await project.getByRole('button', { name: '保存', exact: true }).click()
        await expect(project.getByRole('button', { name: '已保存', exact: true })).toBeVisible()
      }
    } catch (error) {
      console.log((await page.locator('body').innerText()).slice(-700))
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
      throw error
    } finally { await app.close() }
  }
})

for (const prepared of [false, true]) test((prepared ? '一次整理后' : '原始') + '独立 22 页原件导入，改字、翻页、两次调序、撤销与冷开保留原交互', async () => {
  test.setTimeout(180_000)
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
    await menu(page, '用已有文件新建果铃工程')
    const cards = project.locator('.glx-rail-page')
    await expect(cards).toHaveCount(22)
    await expect(project.locator('.glx-rail-head')).toContainText('1 / 22')
    await expect(first.locator('section')).toHaveCount(22)
    await expect(first.locator('section.on h1')).toBeVisible()
    const editor = await editPage(page)
    await editorClick(page, 'section.on h1', { x: 28, y: 28 })
    const field = editor.getByLabel('选中文字')
    const source = editor.getByLabel('原件源码')
    await expect(field).toHaveValue('空椅子')
    await field.fill(title)
    await field.press('Enter')
    const live = editor.frameLocator('iframe')
    await expect(live.locator('section.on h1')).toContainText(title)
    const back = editor.getByRole('button', { name: '返回画布' })
    await back.click()
    if (prepared) {
      await cards.nth(6).click()
      await expect(first.locator('#page')).toHaveText('07 / 22')
      await editPage(page)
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
      await back.click()
    }
    await expect(cards.last()).toHaveAttribute('title', '下次亮灯，给你留把椅子。')
    await moveTo(page, '下次亮灯，给你留把椅子。', 0)
    await editPage(page)
    const paragraph = 'section.on .over p:last-child'
    await expect(live.locator(paragraph)).toHaveText('1月17日晚七点　梧桐小厅')
    for (const [from, to] of [['1月17日晚七点　梧桐小厅', '1月18日晚七点　梧桐小厅'], ['1月18日晚七点　梧桐小厅', time]]) {
      await editorClick(page, paragraph, { x: 58, y: 20 })
      await expect(field).toHaveValue(from)
      await field.fill(to)
      await field.press('Enter')
      await expect(live.locator(paragraph)).toHaveText(to)
    }
    await back.click()
    await expect(cards.nth(17)).toHaveAttribute('title', '下季亲子占多少？报个整数试试')
    await moveTo(page, '下季亲子占多少？报个整数试试', 0)
    await editPage(page)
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
    await expect(cards.first()).toHaveAttribute('title', '下季亲子占多少？报个整数试试')
    await project.getByTitle('撤销', { exact: true }).click()
    await expect(cards.first()).toHaveAttribute('title', '下次亮灯，给你留把椅子。')
    await cards.first().click()
    await expect(first.locator(paragraph)).toHaveText(time)
    await project.getByTitle('重做', { exact: true }).click()
    await expect(cards.first()).toHaveAttribute('title', '下季亲子占多少？报个整数试试')
    await cards.first().click()
    await expect(first.locator('#lab.on')).toBeVisible()
    await expect(cards.nth(2).getByLabel('入口页')).toHaveCount(1)
    await makeCurrentPageEntry(page)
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
    await menu(cold.page, '打开文件')
    const project = cold.page.locator('.glx-workspace')
    await expect(project.locator('.glx-rail-page')).toHaveCount(22)
    await expect(project.locator('.glx-rail-head')).toContainText('1 / 22')
    const editor = await editPage(cold.page)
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
  test.setTimeout(180_000)
  const root = await mkdtemp(join(tmpdir(), 'glx-stage3-external-'))
  const input = join(root, '脚本22幕.html'), output = join(root, '脚本作品.glx')
  await copyFile(resolve('tests/fixtures/glx-v2/film/internal.html'), input)
  const { app, page } = await launch(join(root, 'new'), input, output)
  const workspace = page.locator('.glx-workspace')
  const first = workspace.frameLocator('.glx-page-session:not([hidden]) .glx-surface-page > .glx-surface-original iframe.glx-frame')
  try {
    await menu(page, '新建 果铃工程')
    await workspace.getByRole('button', { name: '导入网页' }).click()
    const cards = workspace.locator('.glx-rail-page')
    await expect(cards).toHaveCount(23)
    await expect(first.locator('#film > section')).toHaveCount(22)
    console.log('22 幕原稿已经在画布载入。')
    await expect(first.locator('h1').first()).toBeVisible()
    const editor = await editPage(page)
    await editorClick(page, 'h1', { x: 22, y: 15 })
    const field = editor.getByLabel('选中文字')
    await expect(field).toHaveValue('空椅子')
    await field.fill('第一排的椅子')
    await field.press('Enter')
    const live = editor.frameLocator('iframe')
    await expect(live.locator('h1')).toContainText('第一排的椅子')
    expect(await editor.getByLabel('原件源码').inputValue()).toContain('<h1>第一排的椅子<br>')
    await editor.getByRole('button', { name: '返回画布' }).click()
    await expect(cards.nth(6)).toHaveAttribute('title', '现场押票')
    await moveTo(page, '现场押票', 1)
    await expect(first.locator('#part')).toHaveText('现场押票')
    await editPage(page)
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
    await editor.getByRole('button', { name: '返回画布' }).click()
    await expect(cards.nth(17)).toHaveAttribute('title', '现场试算')
    await moveTo(page, '现场试算', 1)
    await editPage(page)
    await expect(live.locator('#part')).toHaveText('现场试算')
    await editor.getByRole('button', { name: '运行交互' }).click()
    await editorClick(page, '#plus')
    await expect(live.locator('#p')).toHaveValue('51')
    await editor.getByRole('button', { name: '返回画布' }).click()
    await expect(cards.nth(1)).toHaveAttribute('title', '现场试算')
    await workspace.getByTitle('撤销', { exact: true }).click()
    await expect(cards.nth(1)).toHaveAttribute('title', '现场押票')
    await cards.nth(1).click()
    await expect(first.locator('#part')).toHaveText('现场押票')
    await workspace.getByTitle('重做', { exact: true }).click()
    await expect(cards.nth(1)).toHaveAttribute('title', '现场试算')
    await cards.nth(1).click()
    await expect(first.locator('#part')).toHaveText('现场试算')
    await workspace.getByTitle('上移页面').click()
    await expect(workspace.locator('.glx-rail-head')).toContainText('1 / 23')
    await expect(cards.first()).toHaveAttribute('title', '现场试算')
    await workspace.getByTitle('撤销', { exact: true }).click()
    await expect(workspace.locator('.glx-rail-head')).toContainText('2 / 23')
    await workspace.getByTitle('重做', { exact: true }).click()
    await expect(workspace.locator('.glx-rail-head')).toContainText('1 / 23')
    await makeCurrentPageEntry(page)
    await workspace.getByRole('button', { name: '保存', exact: true }).click()
    await expect(workspace.getByRole('button', { name: '已保存', exact: true })).toBeVisible()
  } catch (error) {
    console.log('编辑现场', (await page.locator('body').innerText()).slice(0, 820))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()))
    throw error
  } finally { await app.close() }
  const cold = await launch(join(root, 'cold'), output, output)
  try {
    await menu(cold.page, '打开文件')
    const project = cold.page.locator('.glx-workspace')
    const frame = project.frameLocator('.glx-page-session:not([hidden]) .glx-surface-page > .glx-surface-original iframe.glx-frame')
    await expect(project.locator('.glx-rail-head')).toContainText('1 / 23')
    await expect(project.locator('.glx-rail-page').nth(2)).toHaveAttribute('title', '现场押票')
    await expect(frame.locator('#film > section')).toHaveCount(22)
    await expect(frame.locator('#part')).toHaveText('现场试算')
    const editor = await editPage(cold.page)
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
