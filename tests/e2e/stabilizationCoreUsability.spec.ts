import { expect, test, type Locator, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises'
import { pptxCommonMappingFixture, pptxEditableChartsFixture, pptxEditablePathsFixture, pptxImportFixture, pptxInheritanceFixture } from '../fixtures/pptxImport'
import { pptxDiagramFixture } from '../fixtures/pptxDiagram'
import { pptxEquationFixture } from '../fixtures/pptxEquation'
import { actions, block, canvas, deliver, desktop, insert, offline, save } from './helpers/glxOfficeDesktop'

async function openSlide(page: Page, deck: Locator, y: number) {
  await expect(deck.contentFrame().frameLocator('#view-0').locator('svg').first()).toBeVisible()
  const box = (await deck.boundingBox())!
  await page.mouse.dblclick(box.x + box.width * .4, box.y + box.height * y)
  const editor = page.getByRole('region', { name: '原件编辑' })
  await expect(editor.locator('.glx-office-actions')).toBeVisible()
  return editor
}

async function finish(editor: Locator) {
  await editor.locator('.glx-office-actions').getByRole('button', { name: '完成', exact: true }).click()
  await expect(editor).toBeHidden()
}

test('GLX 原件 · 双击 PPTX 修改跨页文字和表格，撤销重做、冷开、取出及离线读者版保留母版和编辑', async ({}, info) => {
  test.setTimeout(180_000)
  const name = '母版与表格.pptx'
  const source = info.outputPath(name)
  const extracted = info.outputPath('提取.pptx')
  const reader = info.outputPath('作品.html')
  // PptxGenJS reuses shape ID 2 for the placeholder and the first table.
  // Editing both, in one revision, must preserve their distinct identities.
  const before = await pptxInheritanceFixture()
  const parts = unzipSync(before)
  const draft = '一半的含义'
  const meaning = '两份中的一份'
  const slide = (deck: Locator, index = 0) => deck.contentFrame().frameLocator('#view-' + index).locator('svg').first()

  await desktop(info, 'author', async (page, app) => {
    await writeFile(source, before)
    await insert(page, app, source)
    const deck = block(page, name)
    await expect(slide(deck)).toContainText('第1页标题')
    const editor = await openSlide(page, deck, .2)
    const text = editor.getByLabel('幻灯片文字', { exact: true })
    const quick = editor.getByRole('button', { name: '快速改字', exact: true })
    await expect(quick.or(text)).toBeVisible()
    if (await quick.isVisible()) await quick.click()
    const objects = editor.getByLabel('文字对象')
    await objects.selectOption({ index: 0 })
    await expect(text).toHaveValue('第1页标题')
    await text.fill(draft)
    await expect(text).toBeFocused()
    await objects.selectOption({ index: 2 })
    await editor.getByLabel('表格单元格').selectOption('1,1')
    const cell = editor.getByLabel('单元格 第 2 行，第 2 列')
    await expect(cell).toHaveValue('平均分成两份，取一份')
    await cell.fill(meaning)
    await editor.getByLabel('幻灯片', { exact: true }).selectOption('1')
    await expect(text).toHaveValue('第2页标题')
    await text.fill('分数练习')
    await finish(editor)
    await expect(slide(deck)).toContainText(draft)
    await expect(slide(deck)).toContainText(meaning)
    await actions(page).getByTitle('撤销', { exact: true }).click()
    await expect(slide(deck)).toContainText('平均分成两份，取一份')
    await expect(slide(deck)).toContainText('第1页标题')
    await actions(page).getByTitle('重做', { exact: true }).click()
    await expect(slide(deck)).toContainText(meaning)
    await save(page)
  })
  await rm(source)

  await desktop(info, 'reopen', async (page, app) => {
    const deck = block(page, name)
    await expect(slide(deck)).toContainText(draft)
    await expect(slide(deck, 1)).toContainText('分数练习')
    await deliver(page, app, extracted, name)
    await deliver(page, app, reader)
  })
  const files = unzipSync(await readFile(extracted))
  expect(strFromU8(files['ppt/slides/slide1.xml'])).toContain(meaning)
  expect(strFromU8(files['ppt/slides/slide2.xml'])).toContain('分数练习')
  for (const n of [1, 2]) {
    const path = 'ppt/slideMasters/slideMaster' + n + '.xml'
    expect(strFromU8(files[path])).toEqual(strFromU8(parts[path]))
  }
  await offline(reader, async page => {
    const deck = page.locator('[data-block] iframe')
    await expect(slide(deck)).toContainText(draft)
    await expect(slide(deck)).toContainText(meaning)
    for (const i of [1, 2, 3]) {
      await deck.contentFrame().getByRole('radio', { name: '第 ' + (i + 1) + ' 页' }).click()
      await expect(slide(deck, i)).toBeVisible()
      await expect(slide(deck, i)).toContainText(i === 1 ? '分数练习' : '第' + (i + 1) + '页标题')
    }
  })
})

test('GLX 原件 · 在画布的 PPTX 图表中修改一项原生数据，保存重开并取出图表', async ({}, info) => {
  test.setTimeout(180_000)
  const name = '阅读调查.pptx'
  const source = info.outputPath(name)
  const extracted = info.outputPath('改后图表.pptx')
  const reader = info.outputPath('图表.html')
  await desktop(info, 'author', async (page, app) => {
    await writeFile(source, await pptxEditableChartsFixture())
    await insert(page, app, source)
    const deck = block(page, name)
    const editor = await openSlide(page, deck, .5)
    await editor.getByRole('button', { name: '精细属性', exact: true }).click()
    const data = editor.getByRole('spinbutton', { name: '人数 · 乙班' })
    await expect(data).toHaveValue('18')
    await data.fill('36')
    await editor.getByRole('button', { name: '应用修改', exact: true }).click()
    await expect(editor.locator('.glx-office-actions')).not.toContainText('正在更新')
    await finish(editor)
    await save(page)
  })
  await rm(source)
  await desktop(info, 'reopen', async (page, app) => {
    const deck = block(page, name)
    const editor = await openSlide(page, deck, .5)
    await editor.getByRole('button', { name: '精细属性', exact: true }).click()
    await expect(editor.getByRole('spinbutton', { name: '人数 · 乙班' })).toHaveValue('36')
    await finish(editor)
    await deliver(page, app, extracted, name)
    await deliver(page, app, reader)
  })
  const chart = strFromU8(unzipSync(await readFile(extracted))['ppt/charts/chart1.xml'])
  expect(chart).toMatch(/<c:pt idx="1"><c:v>36<\/c:v>/)
  await offline(reader, async page => {
    const deck = page.frameLocator('[data-block] iframe')
    await expect(deck.frameLocator('#view-0').locator('svg').first()).toContainText('阅读调查')
    await expect(deck.getByRole('radio')).toHaveCount(4)
  })
})

test('GLX 原件 · 自由路径、SmartArt、OLE 公式、分组及图片可见，跨页交付后可取回原生文件', async ({}, info) => {
  test.setTimeout(240_000)
  const sources = [
    { name: '路径.pptx', bytes: pptxEditablePathsFixture(true) },
    { name: '图示.pptx', bytes: pptxDiagramFixture() },
    { name: '公式.pptx', bytes: pptxEquationFixture() },
    { name: '分组.pptx', bytes: pptxCommonMappingFixture() },
    { name: '图片.pptx', bytes: pptxImportFixture({ image: true, unsupported: true }) },
  ]
  async function check(frame: Locator, index: number) {
    const vector = frame.contentFrame().locator('body > svg')
    await expect(vector).toBeVisible()
    if (index === 0) {
      await expect(vector.locator('linearGradient stop')).toHaveCount(2)
      await expect(vector.locator('[data-el="30"] path').first()).toBeVisible()
    } else if (index === 1) {
      const group = vector.locator('[data-el="10"]')
      for (const label of ['开始', '观察', '解释']) await expect(group).toContainText(label)
      await expect(group.locator('path').first()).toBeVisible()
    } else if (index === 2) {
      const fraction = vector.locator('math[aria-label="二分之一"] mfrac')
      await expect(fraction).toBeVisible()
      await expect(fraction.locator('mn')).toHaveText(['1', '2'])
      expect(await fraction.evaluate(node => {
        const box = node.closest('foreignObject')!.getBoundingClientRect()
        const value = node.getBoundingClientRect()
        return value.top >= box.top && value.bottom <= box.bottom && value.left >= box.left && value.right <= box.right
      })).toBe(true)
    } else if (index === 3) {
      await expect(vector).toContainText('树状图A小尺寸')
      await expect(vector.locator('[data-el="15"] path').first()).toBeVisible()
    } else await expect(vector.locator('image')).toBeVisible()
  }
  const reader = info.outputPath('原生对象.html')
  await desktop(info, 'author', async (page, app) => {
    for (const [i, source] of sources.entries()) {
      if (i) {
        await page.getByRole('button', { name: '添加空白页', exact: true }).click()
        await expect(canvas(page).locator('[data-block-id]')).toHaveCount(0)
      }
      const file = info.outputPath(source.name)
      await writeFile(file, source.bytes)
      await insert(page, app, file)
      await check(block(page, source.name), i)
      await rm(file)
    }
    await save(page)
  })
  await desktop(info, 'reopen', async (page, app) => {
    for (const { name, bytes } of sources) {
      const file = info.outputPath('取出-' + name)
      await deliver(page, app, file, name)
      expect(Buffer.compare(await readFile(file), bytes)).toBe(0)
    }
    await deliver(page, app, reader)
  })
  await offline(reader, async page => {
    for (const [index] of sources.entries()) {
      if (index) await page.locator('#next').click()
      await check(page.locator('section[data-page]:not([hidden]) [data-block] iframe'), index)
    }
  })
})

test('GLX 网页 · 删除初始页后编辑带本地字体的互动原件，连续换行和答案在离线交付中保留', async ({}, info) => {
  test.setTimeout(150_000)
  const exercise = info.outputPath('exercise.html')
  const font = info.outputPath('caption.woff2')
  const reader = info.outputPath('练习.html')
  const question = 'A. 一半\n\nB. 三分之一\n\n\nC. 四分之一'
  const original = `<!doctype html><meta charset="utf-8"><style>
    @font-face{font-family:Caption;src:url("./caption.woff2")}pre{font:24px Caption}
    </style><pre>选择分数</pre>
    <button onclick="document.getElementById('answer').hidden=false">查看答案</button>
    <p id="answer" hidden>选 A</p>`
  const frame = (page: Page) => canvas(page).locator('iframe[title$="exercise.html"]')
  await desktop(info, 'author', async (page, app) => {
    await copyFile('node_modules/@fontsource-variable/noto-sans-sc/files/noto-sans-sc-latin-wght-normal.woff2', font)
    await writeFile(exercise, original)
    const rows = page.locator('.glx-rail-page')
    await page.getByRole('button', { name: '添加空白页', exact: true }).click()
    await expect(rows).toHaveCount(2)
    await rows.first().click()
    await page.getByRole('button', { name: '删除页面', exact: true }).click()
    await expect(rows).toHaveCount(1)
    await insert(page, app, exercise)
    const view = frame(page)
    await expect(view.contentFrame().locator('pre')).toHaveText('选择分数')
    const bounds = (await view.boundingBox())!
    await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    const input = page.getByLabel('原件源码')
    await expect(input).toHaveValue(original)
    await input.fill(original.replace('选择分数', question))
    await expect(input).toBeFocused()
    await page.getByRole('button', { name: '返回画布', exact: true }).click()
    await expect(view.contentFrame().locator('pre')).toHaveJSProperty('textContent', question)
    await save(page)
  })
  await Promise.all([rm(exercise), rm(font)])
  await desktop(info, 'reopen', async (page, app) => {
    await expect(frame(page).contentFrame().locator('pre')).toHaveJSProperty('textContent', question)
    await deliver(page, app, reader)
  })
  await offline(reader, async page => {
    const content = page.frameLocator('[data-block] iframe')
    await expect(content.locator('pre')).toHaveJSProperty('textContent', question)
    expect(await content.locator('pre').evaluate(async element =>
      (await element.ownerDocument.fonts.load('24px Caption', 'A')).map(font => font.status))).toEqual(['loaded'])
    await expect(content.locator('#answer')).toBeHidden()
    await content.getByRole('button', { name: '查看答案' }).click()
    await expect(content.locator('#answer')).toBeVisible()
    await expect(content.locator('#answer')).toHaveText('选 A')
  })
})
