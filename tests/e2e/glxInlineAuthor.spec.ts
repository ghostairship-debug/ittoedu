import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { action, active, filesFixture, openFile, save, showAssistant, withFiles } from './helpers/glxDesktopFiles'
import { docState, hit } from './helpers/glxLiveCanvas'
import { visit } from './helpers/glxStructureStory'

test.use({ trace: 'off', video: 'off' })

const shell = (name: string) => `<!doctype html><html lang="zh"><meta charset="utf-8">
<style>body{margin:40px;font:24px sans-serif}h1,h2{width:max-content;margin:12px 0}
button,input{font:inherit;padding:10px}#start{position:absolute;left:80px;top:170px;width:160px;height:60px}
#detail{position:absolute;left:90px;top:130px;width:475px;padding:24px;background:#efefef}
#notes{height:120px;overflow:auto;margin-top:15px}#notes p{height:400px}</style>
<body><h1>经营概览</h1><p id="name">${name}</p>`

const interactive = shell('乙页') + `
<button id="start">查看明细</button>
<video id="running" hidden loop muted src="motion.webm"></video>
<video id="idle" hidden loop muted src="motion.webm"></video>
<h2 id="first" style="position:absolute;left:660px;top:40px">渠道明细</h2>
<div id="detail" hidden>
  <h2 id="second">渠道明细</h2>
  <input aria-label="临时备注"><button id="vote">投票</button><output>0</output>
  <div id="notes"><p>明细第一段</p>明细末尾</div>
</div>
<script>
  const find = s => document.querySelector(s)
  find('#start').onclick = () => { find('#detail').hidden = false; void find('#running').play() }
  let count = 0
  find('#vote').onclick = () => { find('output').textContent = String(++count) }
</script></body></html>`

async function sample(file: string) {
  const pages = ['A', 'B'].map(id => ({ id, title: id, path: id + '.html', width: 960, height: 720 }))
  const blocks = pages.map(p => ({ id: 'card-' + p.id, pageId: p.id, path: 'card.html', shared: true,
    frame: { x: 480, y: 595, w: 255, h: 86, z: 1 } }))
  const model = createGlxModel({ title: '原位再编', entry: 'A.html', files: {
    'A.html': Buffer.from(shell('甲页') + '</body></html>'),
    'B.html': Buffer.from(interactive),
    'motion.webm': await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm'),
    'C.html': Buffer.from(shell('未放置') + '</body></html>'),
    'card.html': Buffer.from('<!doctype html><meta charset="utf-8"><p>共享卡片</p>'),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages, toc: [{ pageIds: ['A', 'B'] }] })),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] })),
  } })
  await writeFile(file, await createGlxBytes(model))
}

const owner = (page: Page, id: string) => active(page)
  .locator(`.glx-surface-page[data-page-id="${id}"] > .glx-surface-original iframe.glx-frame`)
const original = (page: Page) => active(page).locator('iframe[title="原件画面"]')
const inspector = (page: Page) => active(page).getByRole('group', { name: '画布检查器' })

async function checkViewport(frame: Locator) {
  await expect.poll(() => frame.contentFrame().locator('body').evaluate(() => [innerWidth, innerHeight])).toEqual([960, 720])
}

// Use the author's pointer over the displayed frame. Edit mode intercepts native iframe input.
async function point(frame: Locator, selector: string) {
  const item = frame.contentFrame().locator(selector)
  await expect(item).toBeVisible()
  const local = await item.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: innerWidth, h: innerHeight }
  })
  const box = (await frame.boundingBox())!
  const sx = box.width / local.w, sy = box.height / local.h
  return { x: box.x + local.x * sx, y: box.y + local.y * sy, sx, sy }
}

async function originals(page: Page) {
  const editor = active(page).getByRole('region', { name: '原件编辑' })
  for (const [path, marker] of [['B.html', '乙页'], ['C.html', '未放置']]) {
    await inspector(page).getByLabel('工程原件', { exact: true }).selectOption(path)
    await inspector(page).getByRole('button', { name: '打开原件' }).click()
    const frame = original(page)
    await expect(frame.contentFrame().locator('#name')).toHaveText(marker)
    await expect(editor.getByLabel('原件源码')).toHaveValue(new RegExp(marker))
    if (path === 'B.html') {
      await checkViewport(frame)
      const at = await point(frame, 'h1')
      await page.mouse.click(at.x, at.y)
      const field = editor.getByRole('textbox', { name: '选中文字', exact: true })
      await expect(field).toHaveValue('经营概览')
      await field.fill('六月概览')
      await field.press('Enter')
      await expect(frame.contentFrame().locator('h1')).toHaveText('六月概览')
    }
    await editor.getByRole('button', { name: '返回画布' }).click()
    await expect(owner(page, 'A').contentFrame().locator('h1')).toHaveText('经营概览')
  }
}

async function geometry(page: Page, file: string) {
  await inspector(page).locator('button[title="card.html"]').click()
  const width = inspector(page).getByLabel('对象宽', { exact: true })
  await expect(width).toHaveValue('255')
  await width.fill('410')
  await width.press('Control+s')
  await expect(action(page, '已保存')).toBeVisible()
  const saved = modelToProjectData(await readGlxModel(file))
  expect(saved.files['A.html']).toContain('经营概览')
  expect(saved.files['B.html']).toContain('六月概览')
  expect(saved.files['C.html']).toContain('经营概览')
  expect(saved.canvas.blocks.map(b => [b.id, b.frame.w])).toEqual([['card-A', 410], ['card-B', 255]])
  await action(page, '撤销').click()
  await expect(width).toHaveValue('255')
  await action(page, '撤销').click()
  await expect.poll(async () => (await docState(page, file)).undoDepth).toBe(0)
  await action(page, '重做').click()
  await expect.poll(async () => (await docState(page, file)).undoDepth).toBe(1)
  await action(page, '重做').click()
  await expect(width).toHaveValue('410')
  await width.focus()
  await width.press('Control+a')
  await width.press('-')
  await width.press('Control+s')
  await expect(width).toHaveValue('-')
  await expect(action(page, '已保存')).toHaveCount(0)
  await expect(active(page).locator('[data-block-id="card-A"]')).toHaveCSS('width', '410px')
  await width.fill('410')
  await width.press('Control+s')
  await expect(action(page, '已保存')).toBeVisible()
}

async function inlineTitle(page: Page, oldText: string, text: string) {
  const frame = owner(page, 'B')
  await hit(frame, '#second', true)
  const field = active(page).getByLabel('原位编辑文字', { exact: true })
  await expect(field).toHaveValue(oldText)
  await field.fill(text)
  await field.press('Enter')
  await expect(field).toBeHidden()
  await expect(frame.contentFrame().locator('#second')).toHaveText(text)
  await expect(frame.contentFrame().locator('#first')).toHaveText('渠道明细')
}

test('GLX 原件与画幅一致，保存当前放置，外层首拖、运行原位改字及冷开复改', async ({}, info) => {
  test.setTimeout(240_000)
  const files = filesFixture(info), file = join(files.workspace, '原位再编.glx')
  await sample(file)
  await withFiles(files, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    await originals(page)
    await geometry(page, file)
    await visit(page, 'B', 'B')
    const frame = owner(page, 'B'), view = frame.contentFrame()
    await expect(view.locator('h1')).toHaveText('六月概览')
    await checkViewport(frame)
    await action(page, '编辑本页').click()
    await checkViewport(original(page))
    await active(page).getByRole('button', { name: '返回画布' }).click()

    const at = await point(frame, '#start')
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.mouse.move(at.x + 265 * at.sx, at.y + 85 * at.sy, { steps: 12 })
    await page.mouse.up()
    await expect.poll(() => view.locator('#start').evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThan(310)
    await expect(view.locator('#detail')).toBeHidden()
    await action(page, '试运行').click()
    await hit(frame, '#start')
    await expect(view.locator('#detail')).toBeVisible()
    const boot = () => view.locator('body').evaluate(() => performance.timeOrigin)
    const paused = () => view.locator('video').evaluateAll(nodes => nodes.map(el => (el as HTMLVideoElement).paused))
    await expect.poll(paused).toEqual([false, true])
    const started = await boot()
    await hit(frame, 'input')
    await page.keyboard.insertText('只留在本次运行')
    await hit(frame, '#vote')
    await expect(view.locator('output')).toHaveText('1')
    const notes = await point(frame, '#notes')
    await page.mouse.move(notes.x, notes.y)
    await page.mouse.wheel(0, 135)
    const scroll = () => view.locator('#notes').evaluate(el => el.scrollTop)
    await expect.poll(scroll).toBeGreaterThan(0)
    const position = await scroll()
    await action(page, '返回编辑').click()
    await expect.poll(paused).toEqual([true, true])
    await showAssistant(page)
    await page.getByRole('button', { name: '选区', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'AI 选区' })
    await expect(picker).toBeVisible()
    const title = await point(frame, '#second')
    await page.mouse.move(title.x - 4, title.y - 4)
    await page.mouse.down()
    await page.mouse.move(title.x + 4, title.y + 4)
    await page.mouse.up()
    await picker.getByRole('button', { name: '引用截图' }).click()
    await expect(page.locator('.region-draft__thumb')).toContainText('渠道明细')
    await page.getByRole('button', { name: '清空选区' }).click()
    expect(await scroll()).toBe(position)
    await expect(view.locator('input')).toHaveValue('只留在本次运行')
    await inlineTitle(page, '渠道明细', '线上渠道明细')
    await action(page, '撤销').click()
    await expect(view.locator('#second')).toHaveText('渠道明细')
    await action(page, '重做').click()
    await expect(view.locator('#second')).toHaveText('线上渠道明细')
    await visit(page, 'A', 'A')
    await expect(owner(page, 'A').contentFrame().locator('#name')).toHaveText('甲页')
    await visit(page, 'B', 'B')
    await action(page, '继续运行').click()
    await expect.poll(paused).toEqual([false, true])
    await expect(view.locator('#detail')).toBeVisible()
    expect(await boot()).toBe(started)
    expect(await scroll()).toBe(position)
    await expect(view.locator('input')).toHaveValue('只留在本次运行')
    await hit(frame, '#vote')
    await expect(view.locator('output')).toHaveText('2')
    await action(page, '重新运行').click()
    await expect.poll(boot).not.toBe(started)
    await expect(view.locator('#detail')).toBeHidden()
    await hit(frame, '#start')
    await expect(view.locator('#second')).toHaveText('线上渠道明细')
    await expect(view.locator('input')).toHaveValue('')
    await expect(view.locator('output')).toHaveText('0')
    expect(await scroll()).toBe(0)
    await action(page, '返回编辑').click()
    await save(page)
  })
  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    await expect(active(page).locator('[data-block-id="card-A"]')).toHaveCSS('width', '410px')
    await visit(page, 'B', 'B')
    const frame = owner(page, 'B'), view = frame.contentFrame()
    await expect(view.locator('h1')).toHaveText('六月概览')
    await action(page, '试运行').click()
    expect(await view.locator('#start').evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThan(310)
    // Off-screen Electron can present the outer frame before its new child hit region.
    const at = await point(frame, '#start')
    await expect.poll(async () => {
      await page.mouse.move(at.x, at.y)
      return view.locator('#start').evaluate(el => el.matches(':hover'))
    }).toBe(true)
    await hit(frame, '#start')
    await expect(view.locator('#detail')).toBeVisible()
    await expect(view.locator('input')).toHaveValue('')
    await action(page, '返回编辑').click()
    await inlineTitle(page, '线上渠道明细', '渠道复盘')
    await save(page)
  })
  const project = modelToProjectData(await readGlxModel(file))
  expect(project.files['B.html']).toContain('渠道复盘')
  expect(project.files['B.html']).not.toContain('只留在本次运行')
})
