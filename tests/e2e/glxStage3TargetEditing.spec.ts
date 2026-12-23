import { expect, test, type FrameLocator, type Locator, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { join } from 'node:path'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { action, filesFixture, openFile, save as saveCurrent, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, editText, hit, preview, writeCanvas } from './helpers/glxLiveCanvas'
import { deliver, desktop, offline, save } from './helpers/glxOfficeDesktop'

test.use({ video: 'off', screenshot: 'off', trace: 'off' })

const row = 'li[data-id="b"] span'
const template = '`<li data-id="${item.id}" style="color: ${item.ink};"><span>${item.title}</span></li>`'
const picture = (width: number, background: string) => sharp({ create: {
  width, height: width / 2, channels: 4, background,
} }).png().toBuffer()
const pngUrl = async (width: number, color: string) => 'data:image/png;base64,' + (await picture(width, color)).toString('base64')
const source = async () => `<!doctype html><html lang="zh"><meta charset="utf-8"><style>
  body{margin:60px;font:32px sans-serif}li{line-height:2}button{font-size:22px}
  #gallery{position:absolute;left:720px;top:420px;display:flex;gap:16px}
  #gallery img{width:152px;height:76px}
</style><body><h1>同名</h1><ul id="list"></ul>
<picture style="position:absolute;left:720px;top:70px">
  <source media="(max-width: 1800px)" srcset="${await pngUrl(48, '#0a5896')} 1x">
  <img id="photo" width="180" height="90" alt="站点海报" style="object-fit: cover" src="${await pngUrl(24, '#969696')}">
</picture>
<div id="gallery">
  <img src="${await pngUrl(60, '#177749')}">
  <img src="${await pngUrl(70, '#7942ae')}">
</div>
<button id="scale-me" style="position:absolute;left:720px;top:260px;width:180px;height:72px;transform:rotate(4deg)">投一票</button>
<output id="votes">0</output>
<script>
  const gallery = document.querySelector('#gallery')
  gallery.prepend(gallery.lastElementChild)
  const temporary = document.createElement('img')
  temporary.id = 'runtime-only'
  temporary.src = gallery.firstElementChild.src
  temporary.style.cssText = 'position:absolute;left:720px;top:540px'
  document.body.append(temporary)
  const unrelated = '同名'
  const items = [
    { id: 'a', title: '同名', ink: 'red', rank: 3 },
    { id: 'b', title: '同名', /* 保留 */ ink: 'red', rank: 1 },
    { id: 'c', title: '丙', ink: 'green', rank: 2 }
  ]
  document.querySelector('#list').innerHTML = items.map(item => ${template}).join('')
  const votes = document.querySelector('#votes')
  document.querySelector('#scale-me').onclick = () => { votes.textContent = String(Number(votes.textContent) + 1) }
</script></body></html>`

async function checkPicture(view: Page | FrameLocator, width: number) {
  const photo = view.locator('picture #photo')
  await expect(photo).toBeVisible()
  await expect(photo).toHaveJSProperty('naturalWidth', width)
  await expect(photo).toHaveJSProperty('naturalHeight', width / 2)
  await expect(photo).toHaveAttribute('width', '180')
  await expect(photo).toHaveAttribute('height', '90')
  await expect(photo).toHaveAttribute('alt', '站点海报')
}

async function checkGallery(view: Page | FrameLocator, firstWidth: number) {
  // The first rendered image is the second tag in the HTML. Neither image has a key.
  const images = view.locator('#gallery > img')
  await expect(images).toHaveCount(2)
  await expect(images.first()).toBeVisible()
  await expect(images.first()).toHaveJSProperty('naturalWidth', firstWidth)
  await expect(images.last()).toBeVisible()
  await expect(images.last()).toHaveJSProperty('naturalWidth', 60)
}

async function checkList(view: Page | FrameLocator, text: string, blue: boolean, first: boolean) {
  const a = ['a', '同名', 'rgb(255, 0, 0)']
  const b = ['b', text, blue ? 'rgb(0, 0, 255)' : 'rgb(255, 0, 0)']
  await expect(view.locator('h1')).toHaveText('同名')
  const list = view.locator('#list > li')
  const expected = [...(first ? [b, a] : [a, b]), ['c', '丙', 'rgb(0, 128, 0)']]
  await expect(list).toHaveText(expected.map(item => item[1]))
  for (const [index, [id, , color]] of expected.entries()) {
    await expect(list.nth(index)).toHaveAttribute('data-id', id)
    await expect(list.nth(index)).toHaveCSS('color', color)
  }
}

async function bounds(item: Locator) {
  return item.evaluate(node => {
    const { left, top, width, height, right } = node.getBoundingClientRect()
    return { left, top, width, height, right, viewportWidth: innerWidth, viewportHeight: innerHeight }
  })
}
type Bounds = Awaited<ReturnType<typeof bounds>>

// Hit the actual editor overlay at the point displayed in the scaled HTML preview.
async function pick(editor: Locator, selector: string) {
  const item = editor.frameLocator('iframe').locator(selector)
  await expect(item).toBeVisible()
  const rect = await bounds(item)
  const overlay = editor.getByTestId('glx-source-pick')
  const box = (await overlay.boundingBox())!
  await overlay.click({ position: {
    x: (rect.left + rect.width / 2) * box.width / rect.viewportWidth,
    y: (rect.top + rect.height / 2) * box.height / rect.viewportHeight,
  } })
  return rect
}

async function changeTitle(editor: Locator, before: string, after: string) {
  await pick(editor, row)
  const input = editor.getByRole('textbox', { name: '选中文字', exact: true })
  await expect(input).toHaveValue(before)
  await input.fill(after)
  await input.press('Enter')
  await expect(editor.frameLocator('iframe').locator(row)).toHaveText(after)
}

async function enlarge(editor: Locator) {
  const original = await pick(editor, '#scale-me')
  const handle = editor.getByRole('button', { name: '等比缩放所选元素', exact: true })
  await expect(handle).toBeVisible()
  const box = (await handle.boundingBox())!
  const outline = (await editor.locator('.glx-source-outline').boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const mouse = editor.page().mouse
  await mouse.move(x, y)
  await mouse.down()
  await mouse.move(x + outline.width * .3, y + outline.height * .3, { steps: 12 })
  await mouse.up()
  const button = editor.frameLocator('iframe').locator('#scale-me')
  await expect(button).toHaveCSS('scale', /^\d/)
  const enlarged = await bounds(button)
  expect(enlarged.width).toBeGreaterThan(original.width * 1.4)
  expect(enlarged.width / original.width).toBeCloseTo(enlarged.height / original.height, 2)
  return original
}

// Click inside the enlarged right edge, beyond the old bounding box, with a real pointer.
async function exercise(page: Page, original: Bounds, frame?: Locator) {
  const view = frame?.contentFrame() ?? page
  await checkList(view, '第一站', true, true)
  await checkPicture(view, 100)
  await checkGallery(view, 100)
  const button = view.locator('#scale-me')
  await expect(view.locator('#votes')).toHaveText('0')
  const rect = await bounds(button)
  const x = rect.right - rect.width * .14, y = rect.top + rect.height / 2
  expect(rect.width).toBeGreaterThan(original.width * 1.4)
  expect(x).toBeGreaterThan(original.right)
  await expect.poll(async () => {
    const box = await frame?.boundingBox()
    if (frame && !box) return false
    const px = box ? box.x + x * box.width / rect.viewportWidth : x
    const py = box ? box.y + y * box.height / rect.viewportHeight : y
    await page.mouse.move(px - 2, py)
    await page.mouse.move(px, py)
    return button.evaluate(node => node.matches(':hover'))
  }).toBe(true)
  await page.mouse.down()
  await page.mouse.up()
  await expect(view.locator('#votes')).toHaveText('1')
}

test('同名列表调序后继续改同一项，图片替换与按钮放大的新增热区在冷开和离线网页中保留', async ({}, info) => {
  test.setTimeout(120_000)
  const reader = info.outputPath('投票.html')
  let original!: Bounds
  await desktop(info, 'author', async (page, app) => {
    await action(page, '编辑本页').click()
    const editor = page.locator('.glx-source-editor')
    const code = editor.getByLabel('原件源码')
    await code.fill(await source())
    await editor.getByRole('button', { name: '应用修改', exact: true }).click()
    const view = editor.frameLocator('iframe')
    await checkList(view, '同名', false, false)
    await changeTitle(editor, '同名', '第二站')
    await checkList(view, '第二站', false, false)
    await pick(editor, row)
    await editor.getByLabel('列表项样式', { exact: true }).selectOption('color')
    const color = editor.getByRole('textbox', { name: '列表项 · color', exact: true })
    await expect(color).toHaveValue('red')
    await color.fill('blue')
    await color.press('Control+Enter')
    await checkList(view, '第二站', true, false)
    await pick(editor, row)
    await editor.getByRole('button', { name: '上移列表项', exact: true }).click()
    await checkList(view, '第二站', true, true)
    await changeTitle(editor, '第二站', '第一站')
    await checkList(view, '第一站', true, true)
    await checkPicture(view, 48)
    await pick(editor, '#runtime-only')
    await expect(editor.getByText(/没有唯一的原图位置/)).toBeVisible()
    await expect(editor.getByRole('button', { name: '替换图片', exact: true })).toHaveCount(0)
    await expect(editor.getByRole('button', { name: '等比缩放所选元素' })).toHaveCount(0)
    await pick(editor, '#photo')
    const replacement = info.outputPath('新海报.png')
    await writeFile(replacement, await picture(100, '#e4812c'))
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, replacement)
    await editor.getByRole('button', { name: '换当前图源', exact: true }).click()
    await checkPicture(view, 100)
    await checkGallery(view, 70)
    await pick(editor, '#gallery > img:first-child')
    await editor.getByRole('button', { name: '替换图片', exact: true }).click()
    await checkGallery(view, 100)
    original = await enlarge(editor)
    await editor.getByRole('button', { name: '返回画布' }).click()
    await preview(page)
    await exercise(page, original, canvasFrame(page))
    await preview(page, false)
    await save(page)
  })
  await desktop(info, 'reopen', async (page, app) => {
    await action(page, '编辑本页').click()
    const editor = page.locator('.glx-source-editor')
    const code = editor.getByLabel('原件源码')
    await expect(code).toHaveValue(/const unrelated = '同名'/)
    await expect(code).toHaveValue(/\/\* 保留 \*\//)
    await expect(code).toHaveValue(/transform:\s*rotate\(4deg\)/)
    await expect(code).toHaveValue(/scale:\s*\d/)
    await expect(code).not.toHaveValue(/domTextOverrides|glx\.edit|data-guoling-source-image/)
    await editor.getByRole('button', { name: '返回画布' }).click()
    await preview(page)
    await exercise(page, original, canvasFrame(page))
    await preview(page, false)
    await deliver(page, app, reader)
  })
  expect(await readFile(reader, 'utf8')).not.toContain('data-guoling-source-image')
  await offline(reader, async page => {
    await exercise(page, original)
    await page.setViewportSize({ width: 1900, height: 900 })
    await checkPicture(page, 24)
    await page.setViewportSize({ width: 680, height: 720 })
    await checkPicture(page, 100)
    await expect(page.locator('#photo')).toHaveCSS('object-fit', 'cover')
  })
})

test('double-click follows the external record across redraw, undo, cold reopen and another edit', async ({}, info) => {
  const fixture = filesFixture(info), file = join(fixture.workspace, '同名站点.glx')
  const html = '<!doctype html><style>body{font:28px sans-serif;margin:72px}h1,h2,button{width:max-content}</style>' +
    '<body><h1 id="title">东门</h1><h2 id="empty"></h2><button>调序</button><script src="./main.js"></script>'
  const js = `const rows=[{id:'a',title:'东门'},{id:'b',title:'东门'}]
    const unused=()=>'<h1>东门</h1>'
    function show(){
      const item=rows.find(row=>row.id==='b')
      document.getElementById('title').textContent=item.title
      document.getElementById('empty').textContent=item.title
    }
    document.querySelector('button').onclick=()=>{ rows.reverse(); show() }
    show()`
  await writeCanvas(file, [{ id: 'index', title: '同名站点', source: html }], [], { 'main.js': Buffer.from(js) })
  async function checkSaved(value: string) {
    const project = modelToProjectData(await readGlxModel(file))
    expect(project.files['index.html']).toBe(html)
    expect(project.files['main.js']).toBe(js.replace("id:'b',title:'东门'", "id:'b',title:" + JSON.stringify(value)))
  }
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    const owner = canvasFrame(page), view = owner.contentFrame()
    await expect(view.locator('#empty')).toHaveText('东门')
    await editText(owner, '#title', '东门', '西门')
    await expect(view.locator('#empty')).toHaveText('西门')
    await expect(page.locator('.glx-inline-outline')).toBeVisible()
    await action(page, '撤销').click()
    await expect(view.locator('#empty')).toHaveText('东门')
    await action(page, '重做').click()
    await expect(view.locator('#title')).toHaveText('西门')
    await saveCurrent(page)
  })
  await checkSaved('西门')
  await withFiles({ ...fixture, profile: info.outputPath('cold') }, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    const owner = canvasFrame(page), view = owner.contentFrame()
    await expect(view.locator('#title')).toHaveText('西门')
    await editText(owner, '#empty', '西门', '北门')
    await expect(view.locator('#title')).toHaveText('北门')
    await preview(page)
    await hit(owner, 'button')
    await expect(view.locator('#title')).toHaveText('北门')
    await preview(page, false)
    await saveCurrent(page)
  })
  await checkSaved('北门')
})
