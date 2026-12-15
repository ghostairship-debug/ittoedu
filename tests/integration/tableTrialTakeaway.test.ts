// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow } from 'electron'
import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))

function trial(body: string, takeaway?: boolean) {
  const source = new HtmlSourceAnalysis('<!doctype html><meta charset="utf-8"><body>' + body + '</body>')
  return insertTableFigure(source, {
    label: 'D:\\资料\\报名.xlsx · 名单!H1:I4', headers: 1,
    rows: [['班级', '暂缓'], ['甲班', '90.0%'], ['乙班', '57.5%'], ['合计', '68.3%']],
    coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
  }, { category: 0, value: 1, headers: 1, reading: 3, takeaway, readerInputLabel: takeaway ? '乙班人数' : undefined }, 'rates', {
    input: 'C3', minimum: 23, maximum: 24, original: 23, cells: [
      { cell: 'I1', values: ['暂缓', '成行'] },
      { cell: 'I2', values: ['90.0%', '90.0%'] },
      { cell: 'I3', values: ['57.5%', '60.0%'] },
      { cell: 'I4', values: ['68.3%', '70.0%'] },
    ],
  })
}

it('downloads only the requested current trial from an offline srcdoc and refuses invalid or conflicted results', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'trial-takeaway-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const entry = path.join(root, 'index.html'), output = path.join(root, 'delivery', 'offline.html')
  await Promise.all([
    fs.mkdir(path.dirname(output)),
    fs.writeFile(entry, trial('<iframe src="./trial.html" width="680" height="520"></iframe>')),
    fs.writeFile(path.join(root, 'trial.html'), trial('<p hidden>IF(I4&gt;=$F$1,"成行","暂缓")</p>', true)),
  ])
  const host = new DocumentHostService(path.join(root, 'journal'))
  const { documentId, epoch, revision, binding } = await host.open(entry)
  if (binding.kind !== 'file') throw new Error('Expected HTML file')
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: output })
  const result = await exportHtmlDocument({} as BrowserWindow, host, {
    type: 'html-document', documentId, epoch, revision, bindingVersion: binding.bindingVersion,
  })
  expect(result?.path).toBe(output)

  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true, acceptDownloads: true })
  page.setDefaultTimeout(5000)
  const file = pathToFileURL(output).href, errors: string[] = [], downloads: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (request.url() !== file && /^(file|https?):/.test(request.url())) errors.push(request.url())
  })
  page.on('download', download => downloads.push(download.suggestedFilename()))
  await page.goto(file)
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  expect(await page.locator('a[download]').count()).toBe(0)
  const frame = page.frameLocator('iframe[srcdoc]')
  const input = frame.getByRole('spinbutton', { name: '乙班人数' })
  const slider = frame.getByRole('slider', { name: '调整乙班人数' })
  expect(await frame.getByRole('columnheader', { name: '百分比' }).count()).toBe(1)
  await slider.press('End')
  expect(await input.inputValue()).toBe('24')
  expect(await frame.locator('figcaption strong').textContent()).toBe('成行')
  await slider.press('Home')
  expect(await input.inputValue()).toBe('23')
  const link = frame.getByRole('link', { name: '带走试算结果' })
  const copy = frame.getByRole('textbox', { name: '本次试算结果' })
  await input.fill('25')
  await link.click()
  expect(await frame.locator('[role=status]').textContent()).toContain('输入值为 23')
  expect(await copy.count()).toBe(0)
  await input.fill('24')
  await input.fill('25')
  expect(await frame.locator('[role=status]').textContent()).toContain('输入值为 24')
  expect(await slider.inputValue()).toBe('24')
  await input.fill('24')
  expect(downloads).toEqual([])
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
  const text = (await fs.readFile(await download.path(), 'utf8')).replace(/^\uFEFF/, '')
  expect(text).toBe('本次试算结果\n原值 23\n乙班人数　24\n\n班级\t百分比\n甲班\t90.0%\n乙班\t60.0%\n合计\t70.0%')
  expect(await copy.inputValue()).toBe(text)
  await frame.getByRole('button', { name: '恢复原值' }).click()
  expect(await input.inputValue()).toBe('23')
  expect(await slider.inputValue()).toBe('23')
  expect(await copy.count()).toBe(0)
  const last = frame.locator('tbody td').last()
  expect(await last.textContent()).toBe('68.3%')
  await last.evaluate(cell => { cell.textContent = '手工改动' })
  await link.click()
  expect(await frame.locator('[role=status]').textContent()).toContain('表格已经修改')
  expect(await copy.count()).toBe(0)
  expect(downloads).toEqual(['试算结果.txt'])
  expect(errors).toEqual([])
}, 30_000)
