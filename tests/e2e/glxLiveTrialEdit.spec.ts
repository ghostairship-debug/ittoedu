import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Workbook } from 'exceljs'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { action, filesFixture, save, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, docState, editText, hit, openLiveCanvas, preview, writeCanvas } from './helpers/glxLiveCanvas'

const note = '实报 41 人，还差 1 人。试算不会改变报名表。'
const source = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:15px}p{width:fit-content}input,button{font-size:18px;padding:10px}</style>
<p>报名情况</p><strong id="actual"></strong>
<div><label>乙班试算人数<input type="number" id="n" min="0" max="40"></label>
<button type="button" id="add">增加一人</button><button type="button" id="reset">恢复原值</button></div>
<div id="hint"></div><output></output><progress max="60"></progress>
<script>
  const sheet=workbook.sheet('原表'), n=document.querySelector('#n'), get=id=>document.getElementById(id)
  const shown=value=>value+' 人 · '+(100*value/60).toFixed(1)+'%'
  get('actual').textContent='实报 '+shown(sheet.cell('D3'))
  function trial(value) {
    n.value=value
    try {
      const total=sheet.trial({C3:value}).D3
      n.setAttribute('aria-invalid','false')
      get('hint').textContent=''
      document.querySelector('output').textContent='试算 '+shown(total)+(total>=42?' 成行':' 暂缓')
      document.querySelector('progress').value=total
    } catch {
      n.setAttribute('aria-invalid','true')
      get('hint').textContent='请输入 0 至 40 的整数'
    }
  }
  n.onchange=()=>trial(n.valueAsNumber)
  get('add').onclick=()=>trial(n.valueAsNumber+1)
  get('reset').onclick=()=>trial(sheet.original)
  trial(sheet.original)
</script>`

async function reader(page: Page, file: string, touch: boolean) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()) })
  await page.goto(pathToFileURL(file).href)
  const actual = page.locator('#actual'), n = page.getByLabel('乙班试算人数'), result = page.locator('output')
  await expect(page.locator('p')).toHaveText(note)
  const check = async (value: number) => {
    const total = 18 + value
    await expect(n).toHaveValue(String(value))
    await expect(actual).toHaveText('实报 41 人 · 68.3%')
    await expect(result).toHaveText('试算 ' + total + ' 人 · ' + (100 * total / 60).toFixed(1) + (total >= 42 ? '% 成行' : '% 暂缓'))
    await expect(page.locator('progress')).toHaveJSProperty('value', total)
  }
  await check(23)
  for (const value of [24, 40]) {
    await n.fill(String(value))
    await n.blur()
    await check(value)
  }
  const reset = page.getByRole('button', { name: '恢复原值' })
  if (touch) await reset.tap()
  else await reset.click()
  await check(23)
  for (const invalid of ['24.5', '41', '-1']) {
    await n.fill(invalid)
    await n.blur()
    await expect(n).toHaveAttribute('aria-invalid', 'true')
    await expect(page.locator('#hint')).toHaveText('请输入 0 至 40 的整数')
    await expect(result).toHaveText('试算 41 人 · 68.3% 暂缓')
  }
  expect(errors).toEqual([])
}

test('报名稿画布改字和撤销，冷开后实报与临时试算分离，桌面与触屏断网试算可复原', async ({}, info) => {
  test.setTimeout(210_000)
  const fixture = filesFixture(info), name = '报名.glx', file = join(fixture.workspace, name), html = join(fixture.directory, '报名.html')
  const book = new Workbook(), sheet = book.addWorksheet('原表')
  sheet.getCell('B3').value = 18
  sheet.getCell('C3').value = 23
  sheet.getCell('D3').value = { formula: 'B3+C3', result: 13245 }
  sheet.getCell('E3').value = '未公开的报名人姓名'
  const ref = { path: '报名.xlsx', sheet: '原表' }
  await writeCanvas(file, [{ id: 'signup', title: '报名', source }], [], {
    [ref.path]: new Uint8Array(await book.xlsx.writeBuffer()),
    '.guoling/bindings.json': Buffer.from(JSON.stringify({ links: [], publicCells: [{ ...ref, cells: ['C3', 'D3'] }],
      trials: [{ ...ref, id: 'count', input: 'C3', minimum: 0, maximum: 40, outputs: ['D3'] }] })),
  })
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openLiveCanvas(desktop, fixture.workspace, name)
    const owner = canvasFrame(page), text = owner.contentFrame().locator('p')
    await editText(owner, 'p', '报名情况', note)
    await action(page, '撤销').click()
    await expect(text).toHaveText('报名情况')
    await action(page, '重做').click()
    await expect(text).toHaveText(note)
    await action(page, '数据联动').click()
    const bindings = page.getByRole('dialog', { name: '原件联动' })
    await bindings.getByRole('button', { name: '离线试算' }).click()
    const trial = bindings.locator('aside').getByRole('button', { name: /C3 → D3/ })
    await trial.click()
    await bindings.getByRole('button', { name: '整本固定读数与试算' }).click()
    await expect(trial).toContainText('已固定')
    await trial.click()
    await bindings.getByRole('button', { name: '整本恢复跟随' }).click()
    await expect(bindings.getByRole('status')).toContainText('已恢复')
    await expect(trial).toContainText(ref.path)
    await bindings.getByLabel('关闭原件联动').click()
    await save(page)
  })
  await withFiles(fixture, async desktop => {
    const { page, app } = desktop
    await openLiveCanvas(desktop, fixture.workspace, name)
    const before = await docState(page, file)
    await preview(page)
    const owner = canvasFrame(page), shown = owner.contentFrame()
    await expect(shown.locator('p')).toHaveText(note)
    // The preview container is visible before its live frame accepts pointer input.
    await expect(owner).toHaveJSProperty('inert', false)
    await expect(shown.locator('output')).toHaveText('试算 41 人 · 68.3% 暂缓')
    // Capture the painted canvas before projecting a click onto the scaled frame.
    await info.attach('试算起始画面', { body: await owner.screenshot(), contentType: 'image/png' })
    await hit(owner, '#add')
    await expect(shown.locator('output')).toHaveText('试算 42 人 · 70.0% 成行')
    await expect(shown.locator('#actual')).toHaveText('实报 41 人 · 68.3%')
    expect(await docState(page, file)).toEqual(before)
    await preview(page, false)
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, html)
    await action(page, '交付').click()
    const dialog = page.getByRole('dialog', { name: '交付中心' })
    await dialog.getByRole('button', { name: '导出网页' }).click()
    await expect(dialog.getByRole('status')).toContainText(html, { timeout: 40_000 })
    await dialog.getByRole('button', { name: '完成' }).click()
    expect(await docState(page, file)).toEqual(before)
  })
  const original = new Workbook()
  await original.xlsx.load(Uint8Array.from((await readGlxModel(file)).resources.assets[ref.path]).buffer)
  expect(original.getWorksheet('原表')!.getCell('C3').value).toBe(23)
  expect(readFileSync(html, 'utf8')).not.toMatch(/未公开的报名人姓名|B3\+C3|13245/)
  const browser = await launchTestChromium()
  try {
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      const touch = width === 390
      const page = await browser.newPage({ offline: true, viewport: { width, height }, isMobile: touch, hasTouch: touch })
      await reader(page, html, touch)
      await page.close()
    }
  } finally { await browser.close() }
})
