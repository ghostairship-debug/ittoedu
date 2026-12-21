import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { Workbook } from 'exceljs'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { projectXlsxCalculation } from '../../src/main/workbench/office/xlsxContent'
import { calculateXlsxHeadless } from '../../src/main/workbench/office/xlsxHeadlessCalculation'
import { launchTestChromium } from '../helpers/launchTestChromium'

// All verdicts and totals, including the threshold transition at 27, come
// from Excel. The reader can change only the trial inputs.
const handout = `<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:18px sans-serif}button,input{font:inherit;padding:10px;margin:4px}input{max-width:10em}</style>
<h1>周末参观</h1>
<p>实际报名 <output id="actual"></output></p>
<p><label>乙班人数<input type="number" id="count" min="0" max="40"></label></p>
<p><button id="less">减少</button><button id="more">增加</button><button id="reset">恢复实报</button></p>
<p>试算 <output id="result"></output></p>
<label>备注<input id="note" autocomplete="off"></label>
<script>
const byId = id => document.getElementById(id)
const book = window.workbook.sheet('报名')
const count = byId('count')
function update(n) {
  const data = book.trial({C3:n})
  count.value = n
  byId('result').textContent = data.D1 + '人 ' + data.E1
}
byId('actual').textContent = book.cell('D1') + '人 ' + book.cell('E1')
count.oninput = () => update(Number(count.value))
byId('more').onclick = () => update(Math.min(40, Number(count.value)+1))
byId('less').onclick = () => update(Math.max(0, Number(count.value)-1))
byId('reset').onclick = () => update(book.original)
update(book.original)
</script></html>`

test('reopened GLX delivers unplaced Excel readings for desktop and mobile, with temporary local trials', async ({}, info) => {
  test.setTimeout(90000)
  const book = new Workbook(), sheet = '报名', path = '原件/内部统计.xlsx'
  const source = book.addWorksheet(sheet)
  source.addRows([['班级', '人数', '报名'], ['甲班', 20, 18], ['乙班', 40, 23]])
  source.getCell('D1').value = { formula: 'SUM(C2:C3)', result: 99999 }
  source.getCell('E1').value = { formula: 'IF(D1/SUM(B2:B3)>=F1,"成行","暂缓")', result: '过期判断' }
  source.getCell('F1').value = 0.75
  source.getCell('G1').value = '仅供内部查看'
  const model = createGlxModel({ title: '家长试算', files: {
    'index.html': Buffer.from(handout), [path]: new Uint8Array(await book.xlsx.writeBuffer()),
    '.guoling/bindings.json': Buffer.from(JSON.stringify({
      links: [], publicCells: [{ path, sheet, cells: ['C3', 'D1', 'E1'] }],
      trials: [{ id: '试算', path, sheet, input: 'C3', minimum: 0, maximum: 40, outputs: ['D1', 'E1'] }],
    })),
  } })
  const archive = info.outputPath('参观.glx'), file = info.outputPath('参观.html')
  writeFileSync(archive, await createGlxBytes(model))
  const project = modelToProjectData(await readGlxModel(archive))
  expect(project.canvas.blocks).toHaveLength(0)
  const { html } = await compileDelivery(project, {
    workbook: { project: value => projectXlsxCalculation(new OfficePackage(value)), calculate: calculateXlsxHeadless },
  })
  expect(html).not.toMatch(/内部统计|仅供内部查看|过期判断|99999|SUM\(C2:C3\)|openxmlformats-officedocument/i)
  writeFileSync(file, html)
  const browser = await launchTestChromium()
  try {
    for (const width of [1366, 390]) {
      const mobile = width === 390, errors: string[] = []
      const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 768 },
        offline: true, hasTouch: mobile, isMobile: mobile })
      page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()) })
      page.on('pageerror', error => errors.push(error.message))
      const click = (name: string) => {
        const button = page.getByRole('button', { name })
        return mobile ? button.tap() : button.click()
      }
      const input = page.getByLabel('乙班人数'), note = page.getByLabel('备注')
      const check = async (n: number) => {
        await expect(input).toHaveValue(String(n))
        await expect(page.locator('#actual')).toHaveText('41人 暂缓')
        await expect(page.locator('#result')).toHaveText((n + 18) + '人 ' + (n >= 27 ? '成行' : '暂缓'))
      }
      await page.goto(pathToFileURL(file).href)
      await check(23)
      await input.fill('26')
      await check(26)
      await click('增加')
      await check(27)
      await click('减少')
      await check(26)
      await click('恢复实报')
      await check(23)
      await note.fill('周四确认')
      await click('增加')
      await check(24)
      await expect(note).toHaveValue('周四确认')
      await page.reload()
      await check(23)
      await expect(note).toHaveValue('')
      expect(errors).toEqual([])
      await page.close()
    }
  } finally { await browser.close() }
})
