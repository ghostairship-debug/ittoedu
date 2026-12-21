import { expect, type Page } from '@playwright/test'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { glxEditor, titleBlock } from './glxEfficiency'

export const sourceRows = [
  { site: '图书馆', before: 1200, after: 960, saved: 240, rate: 20 },
  { site: '食堂', before: 2400, after: 1920, saved: 480, rate: 20 },
  { site: '教学楼', before: 1800, after: 1620, saved: 180, rate: 10 },
  { site: '宿舍', before: 3600, after: 3240, saved: 360, rate: 10 },
]
export const csv = '\uFEFF场所,行动前用水量（升）,行动后用水量（升）\r\n' + sourceRows.map(row => [row.site, row.before, row.after].join(',')).join('\r\n') + '\r\n'
const numeric = (value: string) => Number(value.replace(/[,，\s]/g, '').replace(/(?:升|L)$/i, ''))
const strip = (value: string) => value.replace(/[,，\s]/g, '')
export function assertTable(rows: string[][]) {
  const header = rows.find(row => row.some(cell => /行动前/.test(cell)) && row.some(cell => /行动后/.test(cell)) && row.some(cell => /节水率/.test(cell)))
  expect(header, 'labeled data table').toBeDefined()
  const columns = { before: header!.findIndex(value => /行动前/.test(value)), after: header!.findIndex(value => /行动后/.test(value)),
    saved: header!.findIndex(value => /节水量/.test(value)), rate: header!.findIndex(value => /节水率/.test(value)) }
  for (const value of Object.values(columns)) expect(value).toBeGreaterThanOrEqual(0)
  for (const expected of [...sourceRows, { site: '总计', before: 9000, after: 7740, saved: 1260, rate: 14 }]) {
    const row = rows.find(row => row.some(cell => expected.site === '总计' ? /^(总计|合计|总体|整体)$/.test(cell) : cell === expected.site))
    expect(row, expected.site).toBeDefined()
    for (const key of ['before', 'after', 'saved'] as const) expect(numeric(row![columns[key]]), expected.site + '/' + key).toBe(expected[key])
    expect(strip(row![columns.rate])).toMatch(new RegExp('^' + expected.rate + '(?:\\.0+)?[%％]$'))
  }
}

// The chart and title are part of the brief so a successful measurement
// includes a real owner-editable source, accessible data and a movable title.
export const waterTask = '使用正式 GLX v2 工程，三页各自有独立可编辑的 HTML 页面原件。每页包含可见的 h1 或 h2 标题和正文。首页主标题“校园节水行动”单独作为可移动、可编辑的 HTML 画布块，文字保持为一个文本节点。第二页用可编辑的 HTML 表格和分组柱状图，每根柱形自身用 aria-label 标明场所、行动前或行动后和数值。不得用图片代替图表或表格。'

export function waterProject(project: ProjectData, title = '校园节水行动') {
  const pages = project.deck.pages
  expect(pages).toHaveLength(3)
  expect(new Set(pages.map(item => item.path)).size).toBe(3)
  for (const item of pages) expect(typeof project.files[item.path]).toBe('string')
  return { pages, title: titleBlock(project, title), schemaVersion: project.manifest.schemaVersion }
}

async function visibleContent(page: Page) {
  const frames = await glxEditor(page).locator('.glx-surface-page iframe.glx-frame:visible').elementHandles()
  return Promise.all(frames.map(async handle => {
    const frame = await handle.contentFrame()
    if (!frame) throw new Error('Page frame detached')
    await frame.waitForLoadState('domcontentloaded')
    return frame.evaluate(() => {
      const visible = (el: Element) => el.getClientRects().length && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      const headings = Array.from(document.querySelectorAll('h1,h2')).filter(visible).map(el => el.textContent?.trim() ?? '')
      const tables = Array.from(document.querySelectorAll('table')).filter(visible).map(table =>
        Array.from(table.rows).filter(visible).map(row => Array.from(row.cells).filter(visible).map(cell => cell.innerText.trim())))
      const bars = Array.from(document.querySelectorAll('[aria-label]')).filter(visible).map(el => {
        const rect = el.getBoundingClientRect()
        return { label: el.getAttribute('aria-label')!, width: rect.width, height: rect.height }
      }).filter(item => /行动[前后]/.test(item.label) && item.width > 0 && item.height > 0)
      return { headings, tables, bars, text: document.body.innerText }
    })
  }))
}

export async function observeWaterPage(page: Page, index: number) {
  const startedAt = Date.now()
  const inspect = async () => {
    const frames = await visibleContent(page)
    const headings = frames.flatMap(value => value.headings).filter(Boolean)
    expect(headings.length).toBeGreaterThan(0)
    const text = frames.map(value => value.text).join('\n')
    expect(strip(text).length).toBeGreaterThan(strip(headings.join('')).length)
    const bars = frames.flatMap(value => value.bars)
    const tables = frames.flatMap(value => value.tables)
    if (index === 0) for (const value of ['9000', '7740', '1260', '14%']) expect(strip(text)).toContain(value)
    if (index === 1) {
      const table = tables.find(rows => sourceRows.every(row => rows.some(cells => cells.includes(row.site))))
      expect(table).toBeDefined()
      assertTable(table!)
      for (const row of sourceRows) for (const key of ['行动前', '行动后'] as const) {
        const values = bars.filter(bar => bar.label.includes(row.site) && bar.label.includes(key))
        expect(values, row.site + ' ' + key).toHaveLength(1)
        expect(strip(values[0].label).match(/\d+(?:\.\d+)?/g)?.map(Number)).toEqual([key === '行动前' ? row.before : row.after])
      }
    }
    if (index === 2) expect(text).toMatch(/行动|排查|记录|节水/)
    return { index, headings, tables, bars, text, readyMs: Date.now() - startedAt }
  }
  let result: Awaited<ReturnType<typeof inspect>> | undefined
  await expect(async () => { result = await inspect() }).toPass({ timeout: 15_000 })
  return result!
}

export function assertSourceLabel(pages: Awaited<ReturnType<typeof observeWaterPage>>[]) {
  expect(strip(pages.map(item => item.text).join('\n'))).toMatch(/(?:虚构|虚拟).*样例|样例.*(?:虚构|虚拟)/)
}
