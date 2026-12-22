import { expect, test, type Locator } from '@playwright/test'
import { Workbook } from 'exceljs'
import { PDFDocument } from 'pdf-lib'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { action, active, filesFixture, openFile, withFiles, type Desktop } from './helpers/glxDesktopFiles'
import { canvasFrame, docState, editText, hit, preview, writeCanvas } from './helpers/glxLiveCanvas'
import { offline } from './helpers/glxOfficeDesktop'
import { visit } from './helpers/glxStructureStory'

test.use({ trace: 'off', video: 'off' })

const titles = ['开放日', '人数试算', '内部通知', '家庭入口']
const current = '家庭开放日 · 本周六'
const privateData = /PRIVATE-(?:ONE|THREE|CELL)|roster-private\.xlsx|B3\+C3|78321/

async function sample(file: string) {
  const book = new Workbook(), ref = { path: 'roster-private.xlsx', sheet: '报名' }
  const sheet = book.addWorksheet(ref.sheet)
  sheet.getCell('B3').value = 7
  sheet.getCell('C3').value = 2
  sheet.getCell('D3').value = { formula: 'B3+C3', result: 78321 }
  sheet.getCell('E3').value = 'PRIVATE-CELL'
  const bindings = {
    links: [],
    publicCells: [
      { ...ref, pages: ['p1.html'], cells: ['E3'] },
      { ...ref, pages: ['p2.html'], cells: ['C3', 'D3'] },
    ],
    trials: [{ ...ref, pages: ['p2.html'], id: 'people', input: 'C3', minimum: 0, maximum: 5, outputs: ['D3'] }],
  }
  const content = [
    '<p>PRIVATE-ONE</p>',
    `<p>已报名 <output id="actual"></output></p><button id="more">增加一位</button><output id="total"></output>
    <script>
      const book = workbook.sheet('报名'), total = document.querySelector('#total')
      let n = book.original
      document.querySelector('#actual').textContent = book.cell('D3')
      total.textContent = book.trial({ C3: n }).D3
      document.querySelector('#more').onclick = () => { total.textContent = book.trial({ C3: ++n }).D3 }
    </script>`,
    '<p>PRIVATE-THREE</p>',
    `<button id="count" onclick="this.nextElementSibling.textContent++">领取号码</button><output>0</output>
    <button id="signup" data-jump="p3">查看下一项</button>`,
  ]
  const html = '<!doctype html><meta charset="utf-8"><style>body{margin:80px;font:24px sans-serif}' +
    'h1{width:max-content}button{padding:18px;font:inherit}output{margin:16px}</style>'
  const pages = titles.map((title, index) => ({ id: 'p' + (index + 1), title, source: html + '<h1>' + title + '</h1>' + content[index] }))
  const deck = {
    pages: pages.map(({ id, title }) => ({ id, title, path: id + '.html', width: 1280, height: 720 })),
    toc: [{ pageIds: pages.map(p => p.id) }], navigation: 'authored', showControls: false, showToc: false,
  }
  await writeCanvas(file, pages, [], {
    '.guoling/deck.json': Buffer.from(JSON.stringify(deck)),
    '.guoling/bindings.json': Buffer.from(JSON.stringify(bindings)),
    [ref.path]: new Uint8Array(await book.xlsx.writeBuffer()),
    'tools/tally.html': Buffer.from('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="tally.css">' +
      '<button>计数</button><output>0</output><script src="tally.js"></script>'),
    'tools/tally.js': Buffer.from('document.querySelector("button").onclick=()=>document.querySelector("output").textContent++'),
    'tools/tally.css': Buffer.from('output{color:rgb(12,68,103)}'),
  })
}

async function delivery({ app, page }: Desktop, path: string) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, path)
  await action(page, '交付').click()
  const dialog = page.getByRole('dialog', { name: '交付中心' })
  await dialog.getByRole('radio', { name: '读者网页', exact: true }).check()
  return dialog
}

async function publish(dialog: Locator, path: string) {
  const name = path.endsWith('.pdf') ? '导出 PDF' : '导出网页'
  await dialog.getByRole('button', { name, exact: true }).click()
  await expect(dialog.locator('.glx-delivery__receipt')).toContainText(path, { timeout: 45_000 })
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

test('按 4、2 交付当前稿，断网互动、试算、PDF 和独立程序不改变作者顺序及暂停现场', async ({}, info) => {
  test.setTimeout(210_000)
  const files = filesFixture(info), file = join(files.workspace, '开放日.glx')
  const web = join(files.directory, '开放日.html'), pdf = join(files.directory, '开放日.pdf')
  const program = join(files.directory, '独立计数器.html')
  await sample(file)
  await withFiles(files, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    await visit(page, titles[3], 'p4')
    const owner = canvasFrame(page)
    await editText(owner, 'h1', titles[3], current)
    await preview(page)
    await hit(owner, '#count')
    await expect(owner.contentFrame().locator('output')).toHaveText('1')
    await preview(page, false)
    const before = await docState(page, file)
    expect(before.dirty).toBe(true)

    const selected = await delivery(desktop, web)
    await selected.getByRole('radio', { name: '指定页面' }).check()
    for (const index of [4, 2]) await selected.getByRole('checkbox', { name: '选择第 ' + index + ' 页' }).check()
    await expect(selected.getByLabel('交付入口')).toHaveValue('p4')
    // The author's link still leads to the private third page. Only this issue
    // of the handout should take that same button to the public trial.
    await selected.getByLabel('处理范围外目标 · 内部通知').selectOption('page:p2')
    await page.screenshot({ path: info.outputPath('selected.png'), scale: 'css' })
    await publish(selected, web)

    const print = await delivery(desktop, pdf)
    await expect(print.getByRole('radio', { name: '指定页面' })).toBeChecked()
    await print.getByRole('radio', { name: '打印 / PDF' }).check()
    await print.getByRole('combobox', { name: '纸型', exact: true }).selectOption('A4')
    await print.getByRole('combobox', { name: '方向', exact: true }).selectOption('landscape')
    await print.getByRole('combobox', { name: '适配方式', exact: true }).selectOption('contain')
    await print.getByRole('button', { name: '分页预览' }).click()
    await expect(print.getByLabel('PDF 第 1 页')).toBeVisible({ timeout: 45_000 })
    await print.getByRole('button', { name: '下一页', exact: true }).click()
    await expect(print.getByLabel('PDF 第 2 页')).toBeVisible()
    await page.screenshot({ path: info.outputPath('print.png'), scale: 'css' })
    await publish(print, pdf)

    const standalone = await delivery(desktop, program)
    await standalone.getByRole('radio', { name: '离线网页' }).check()
    await standalone.getByRole('radio', { name: '独立程序' }).check()
    await standalone.getByRole('combobox', { name: '选择程序', exact: true }).selectOption('tools/tally.html')
    await publish(standalone, program)
    expect(await docState(page, file)).toEqual(before)
    expect(await active(page).locator('.glx-rail-page').evaluateAll(rows => rows.map(r => r.getAttribute('title')))).toEqual(titles)
    await expect(owner.contentFrame().locator('h1')).toHaveText(current)
    await expect(owner.contentFrame().locator('output')).toHaveText('1')
    await preview(page)
    await hit(owner, '#signup')
    await expect(owner.contentFrame().locator('h1')).toHaveText(titles[2])
  })

  const original = modelToProjectData(await readGlxModel(file))
  expect(original.deck.pages.map(p => p.title)).toEqual(titles)
  expect(original.files['p4.html']).not.toContain(current)
  const paper = await PDFDocument.load(await readFile(pdf))
  expect(paper.getPageCount()).toBe(2)
  for (const sheet of paper.getPages()) {
    expect(Math.abs(sheet.getWidth() - 842)).toBeLessThan(3)
    expect(Math.abs(sheet.getHeight() - 595)).toBeLessThan(3)
  }
  for (const path of [web, program]) expect(await readFile(path, 'utf8')).not.toMatch(privateData)
  await offline(web, async page => {
    const pages = page.locator('section[data-page]')
    expect(await pages.evaluateAll(rows => rows.map(r => r.getAttribute('data-page')))).toEqual(['p4', 'p2'])
    const frame = page.locator('section[data-page]:not([hidden]) > iframe'), doc = frame.contentFrame()
    await expect(doc.locator('h1')).toHaveText(current)
    await expect(doc.locator('output')).toHaveText('0')
    await hit(frame, '#count')
    await expect(doc.locator('output')).toHaveText('1')
    await hit(frame, '#signup')
    await expect(doc.locator('h1')).toHaveText(titles[1])
    await expect(doc.locator('#total')).toHaveText('9')
    await hit(frame, '#more')
    await expect(doc.locator('#total')).toHaveText('10')
    await expect(doc.locator('#actual')).toHaveText('9')
  })
  await offline(program, async page => {
    await expect(page.locator('section[data-page], iframe')).toHaveCount(0)
    await page.getByRole('button', { name: '计数' }).click()
    await expect(page.locator('output')).toHaveText('1')
    await expect(page.locator('output')).toHaveCSS('color', 'rgb(12, 68, 103)')
  })
})
