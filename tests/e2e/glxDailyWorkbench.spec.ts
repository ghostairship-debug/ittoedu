import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import sharp from 'sharp'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { action, active, filesFixture, heading, openFile, save, withFiles, type Desktop } from './helpers/glxDesktopFiles'
import { canvasFrame, docState, editText, hit, writeCanvas } from './helpers/glxLiveCanvas'
import { visit } from './helpers/glxStructureStory'

test.use({ trace: 'off', video: 'off' })

async function openSmall(desktop: Desktop, file: string) {
  const { app, page } = desktop
  page.on('pageerror', e => console.log('工作台异常', e.message))
  page.on('console', entry => { if (entry.type() === 'error') console.log(entry.text().slice(0, 300)) })
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1100, 740) })
  // Native non-client insets and display scaling can add a few CSS pixels.
  await expect.poll(() => page.evaluate(() => Math.max(Math.abs(innerWidth - 1100), Math.abs(innerHeight - 740)))).toBeLessThan(20)
  await openFile(desktop, file)
  await expect(active(page)).toHaveAttribute('data-active-page', 'A')
  await expect(page.getByLabel('搜索与替换', { exact: true })).toBeInViewport()
  await expect(action(page, '已保存')).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath('daily.png'), scale: 'css' })
}

async function replaceTwo(page: Page) {
  await page.getByLabel('搜索与替换', { exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '工程查找与检查' })
  await dialog.getByLabel('查找工程内容').fill('季度复盘')
  await dialog.getByRole('button', { name: '正文', exact: true }).click()
  await expect(dialog.getByRole('checkbox', { name: /^选择 card\.html / })).toBeDisabled()
  await dialog.getByRole('checkbox', { name: /^选择 A\.html / }).check()
  await dialog.getByRole('checkbox', { name: /^选择 B\.html / }).check()
  await expect(dialog.getByRole('checkbox', { name: /^选择 C\.html / })).not.toBeChecked()
  await dialog.getByLabel('替换为').fill('六月复盘')
  await dialog.getByRole('button', { name: '替换所选' }).click()
  await page.screenshot({ path: test.info().outputPath('search.png'), scale: 'css' })
  await expect(dialog.getByLabel('查找工程内容')).toHaveValue('季度复盘')
  await expect(dialog.getByRole('checkbox', { name: /^选择 [AB]\.html / })).toHaveCount(0)
  await dialog.getByRole('button', { name: '关闭查找' }).click()
}

async function arrange(page: Page) {
  const rail = active(page).getByRole('group', { name: '页面管理' })
  await rail.getByRole('button', { name: '上移页面' }).click()
  await expect(rail.locator('.glx-rail-page').first()).toHaveAttribute('title', 'B')
  await expect(rail.locator('.glx-rail-page[title="A"] svg[aria-label="入口页"]')).toBeVisible()
  await visit(page, 'A', 'A')
  const inspector = active(page).getByRole('group', { name: '画布检查器' })
  const card = inspector.locator('.glx-layer[data-layer-id="card"]')
  const select = card.locator('button[title="card.html"]')
  await select.click()
  await card.locator('button[title^="重命名图层"]').click()
  await inspector.getByLabel('图层名称').fill('摘要卡')
  await inspector.getByRole('button', { name: '确定', exact: true }).click()
  await expect(select).toContainText('摘要卡')
  await inspector.getByTitle('上移一层', { exact: true }).click()
  await expect(inspector.locator('.glx-layer[data-layer-id]').first()).toHaveAttribute('data-layer-id', 'card')
  await card.locator('button[title^="锁定图层"]').click()
  await expect(card.locator('button[title^="解锁图层"]')).toBeVisible()
}

test('小窗跨原件替换可一次撤销重做，页序和图层保存后冷开仍能原位改字', async ({}, info) => {
  test.setTimeout(180_000)
  const files = filesFixture(info), file = join(files.workspace, '经营复盘.glx')
  const sheet = '<!doctype html><meta charset="utf-8"><style>body{margin:52px;font:26px sans-serif}h1{width:max-content}</style>'
  const frame = { x: 75, y: 300, w: 380, h: 125, z: 1 }
  await writeCanvas(file, ['A', 'B', 'C'].map(id => ({ id, title: id, source: sheet + '<h1>季度复盘 · ' + id + '</h1>' })), [
    { id: 'card', pageId: 'A', path: 'card.html', shared: true, frame },
    { id: 'label', pageId: 'A', path: 'label.html', shared: true, frame: { ...frame, x: 400, z: 2 } },
    { id: 'repeat', pageId: 'B', path: 'card.html', shared: true, frame },
  ], { 'card.html': Buffer.from('<p>季度复盘</p>'), 'label.html': Buffer.from('<p>渠道分布</p>') })

  await withFiles(files, async desktop => {
    const { page } = desktop
    await openSmall(desktop, file)
    await expect(heading(page)).toHaveText('季度复盘 · A')
    await replaceTwo(page)
    await expect.poll(async () => (await docState(page, file)).undoDepth).toBe(1)
    await expect(heading(page)).toHaveText('六月复盘 · A')
    await visit(page, 'B', 'B')
    await expect(heading(page)).toHaveText('六月复盘 · B')
    await expect(canvasFrame(page, 'repeat').contentFrame().locator('p')).toHaveText('季度复盘')
    await action(page, '撤销').click()
    await expect(heading(page)).toHaveText('季度复盘 · B')
    await visit(page, 'A', 'A')
    await expect(heading(page)).toHaveText('季度复盘 · A')
    await action(page, '重做').click()
    await expect(heading(page)).toHaveText('六月复盘 · A')
    await visit(page, 'B', 'B')
    await expect(heading(page)).toHaveText('六月复盘 · B')
    await arrange(page)
    await active(page).getByTitle('修改工程显示标题').click()
    const rename = page.getByRole('dialog', { name: '修改工程显示标题' })
    await rename.getByLabel('工程显示标题').fill('门店回顾')
    await rename.getByRole('button', { name: '确定' }).click()
    await expect(active(page).getByTitle('修改工程显示标题')).toHaveText('门店回顾')
    await action(page, '插入').click()
    await page.locator('.glx-insert-menu').getByRole('button', { name: '文字', exact: true }).click()
    await expect(active(page).locator('.glx-layer').filter({ hasText: '文字 1' })).toHaveCount(1)
    await active(page).getByTitle('让 AI 修改选区').click()
    const card = page.locator('[data-element-card-key]:visible').first()
    await expect(card.getByLabel('本次仅修改此选区')).not.toBeChecked()
    await card.getByLabel('本次仅修改此选区').check()
    await card.locator('textarea').fill('仅修改这里')
    await card.getByRole('button', { name: /关闭 AI 卡|收起 AI 卡/ }).click()
    await action(page, '插入').click()
    await page.locator('.glx-insert-menu').getByRole('button', { name: '圆形', exact: true }).click()
    await active(page).getByTitle('动画', { exact: true }).click()
    const placement = active(page).getByRole('region', { name: '放置互动与动画' })
    await placement.getByRole('button', { name: '单击时强调' }).click()
    await placement.getByLabel('单击放置跳转到').selectOption('B')
    await expect(placement.getByLabel('单击放置跳转到')).toHaveValue('B')
    await placement.getByRole('button', { name: '试一次', exact: true }).click()
    await expect(active(page)).toHaveAttribute('data-active-page', 'A')
    await save(page)
  })

  const saved = modelToProjectData(await readGlxModel(file))
  expect(saved.deck.pages.map(p => p.id)).toEqual(['B', 'A', 'C'])
  expect(saved.manifest.entry).toBe('A.html')
  expect(saved.manifest.title).toBe('门店回顾')
  expect(saved.files['文字-1.html']).toContain('双击输入文字')
  const circle = saved.canvas.blocks.find(b => b.path === '圆形-1.svg')!
  expect(circle.onClick).toEqual({ pageId: 'B', emphasis: { seconds: .4 } })
  expect(saved.files['C.html']).toContain('季度复盘 · C')
  expect(saved.files['card.html']).toContain('季度复盘')
  const block = (id: string) => saved.canvas.blocks.find(b => b.id === id)!
  expect(block('card')).toMatchObject({ name: '摘要卡', locked: true })
  expect(block('card').frame.z).toBeGreaterThan(block('label').frame.z)
  expect(block('repeat').locked).toBeFalsy()
  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    const { page } = desktop
    await openSmall(desktop, file)
    await expect(heading(page)).toHaveText('六月复盘 · A')
    await expect(active(page).locator('.glx-layer[data-layer-id="card"] button[title^="解锁图层"]')).toBeVisible()
    await action(page, '试运行').click()
    await hit(canvasFrame(page, circle.id), 'img')
    await expect(active(page)).toHaveAttribute('data-active-page', 'B')
    await action(page, '返回编辑').click()
    await editText(canvasFrame(page), 'h1', '六月复盘 · B', '渠道回顾 · B')
    await save(page)
  })
  const again = modelToProjectData(await readGlxModel(file))
  expect(again.files['A.html']).toContain('六月复盘 · A')
  expect(again.files['B.html']).toContain('渠道回顾 · B')
})

test('同图两处仅调亮旋转裁切后的笔画，撤销还原引用，重开仍能点图跳页和编辑 SVG 节点', async ({}, info) => {
  test.setTimeout(150_000)
  const files = filesFixture(info), file = join(files.workspace, '图片局部编辑.glx')
  const png = await sharp({ create: { width: 160, height: 160, channels: 3, background: '#606060' } }).png().toBuffer()
  const original = 'photo.png'
  const first = { id: 'first', path: original, pageId: 'A', shared: true, onClick: { pageId: 'B' },
    frame: { x: 135, y: 185, w: 360, h: 360, z: 1 },
    image: { fit: 'stretch' as const, rotation: 90, flipX: true, crop: { left: .25, top: .125, right: 0, bottom: .125 } } }
  const second = { id: 'second', path: original, pageId: 'A', shared: true,
    frame: { x: 690, y: 185, w: 360, h: 360, z: 2 },
    image: { crop: { left: 0, top: 0, right: .25, bottom: .25 } } }
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M 10 10 L 90 10 L 90 90 L 10 90 Z" fill="#428188"/></svg>'
  await writeCanvas(file, ['A', 'B'].map(id => ({ id, title: id, source: '<h1>' + id + '</h1>' })), [
    first, second, { id: 'drawing', path: 'drawing.svg', pageId: 'B', shared: true, frame: first.frame },
  ], { [original]: png, 'drawing.svg': Buffer.from(drawing) })

  await withFiles(files, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    await hit(canvasFrame(page, first.id), 'img', true)
    const editor = active(page).getByRole('region', { name: '图片查看与编辑' })
    await editor.getByRole('button', { name: '放大画布', exact: true }).click()
    await editor.getByRole('button', { name: '局部调亮', exact: true }).click()
    const gesture = editor.locator('svg[aria-label="拖动选择编辑区域"]')
    await expect(gesture).toBeVisible()
    const box = (await editor.locator('.media-file-editor__page').boundingBox())!
    // Clockwise 90° followed by flip X swaps the axes. The middle of this stroke
    // at (.25, .75) in the crop maps to (.6875, .4375) in the original.
    await page.mouse.move(box.x + box.width * .2, box.y + box.height * .75)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * .3, box.y + box.height * .75, { steps: 8 })
    await page.mouse.up()
    await page.getByRole('dialog', { name: '选择修改范围' }).getByRole('button', { name: '只改此处' }).click()
    await active(page).getByRole('button', { name: '返回画布', exact: true }).click()
    await expect(editor).toHaveCount(0)
    const block = active(page).locator('.glx-surface-block[data-block-id="first"]')
    await expect(block).not.toHaveAttribute('data-source-path', original)
    const copy = await block.getAttribute('data-source-path')
    expect(copy).toBeTruthy()
    await expect.poll(async () => (await docState(page, file)).undoDepth).toBe(1)
    await action(page, '撤销').click()
    await expect(block).toHaveAttribute('data-source-path', original)
    const pictures = await page.evaluate(async path => {
      const doc = (await window.desktopAPI.documents!.list()).find(d => d.binding.kind === 'file' && d.binding.path === path)
      return doc?.model.kind === 'text' && Object.keys(doc.model.resources.assets).filter(name => name.endsWith('.png'))
    }, file)
    expect(pictures).toEqual([original])
    await action(page, '重做').click()
    await expect(block).toHaveAttribute('data-source-path', copy!)
    await save(page)
  })

  const saved = modelToProjectData(await readGlxModel(file))
  const changed = saved.canvas.blocks.find(item => item.id === first.id)!
  expect(changed.path).not.toBe(original)
  expect(changed).toMatchObject({ image: first.image, frame: first.frame, onClick: first.onClick })
  expect(saved.canvas.blocks.find(item => item.id === second.id)).toMatchObject(second)
  const pixels = async (path: string) => {
    const { data, info } = await sharp(saved.files[path] as Uint8Array).greyscale().raw().toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual([160, 160])
    return (x: number, y: number) => data[y * info.width + x]
  }
  const before = await pixels(original), after = await pixels(changed.path)
  expect(before(110, 70)).toBe(96)
  expect(after(110, 70)).toBeGreaterThan(before(110, 70))
  // The transposed, untransformed and clipped-out positions must all stay untouched.
  for (const [x, y] of [[70, 110], [40, 120], [10, 10]]) expect(after(x, y)).toBe(before(x, y))

  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    await action(page, '试运行').click()
    await hit(canvasFrame(page, first.id), 'img')
    await expect(active(page)).toHaveAttribute('data-active-page', 'B')
    await action(page, '返回编辑').click()
    await hit(canvasFrame(page, 'drawing'), 'img', true)
    const svg = page.getByRole('dialog', { name: '编辑图形' })
    await svg.getByRole('button', { name: '图形节点 2' }).press('ArrowDown')
    await svg.getByRole('button', { name: '更新原件' }).click()
    await expect(svg).toHaveCount(0)
    await save(page)
  })
  const updated = modelToProjectData(await readGlxModel(file))
  expect(updated.files['drawing.svg']).toMatch(/<path[^>]*\bd="[^"]*L\s*90[\s,]+11\b/)
})
