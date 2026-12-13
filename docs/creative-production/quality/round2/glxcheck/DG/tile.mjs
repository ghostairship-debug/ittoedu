// 原件只读。单独核对同一块砖在原始 grid 规则和提取后的网页对象中的尺寸。
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { chromium } from 'playwright'
const zip = unzipSync(await readFile(new URL('./original.glx', import.meta.url)))
const { instances } = JSON.parse(Buffer.from(zip['project.json']).toString())
const tile = Object.values(instances).find(i => i.data.html?.includes('<i class="tile"'))
const { width, height } = tile.frame
const fragment = tile.data.html
// 使用交接稿中保存的作者样式和第一格 i 元素，保留承载用的祖先结构，去掉抽离时加的样式。
const authored = fragment.replace(/<style>html,body\{margin:0!important[\s\S]*?<\/style>/, '')
  .replace(/ data-guoling-source-(ancestor|scope)=""/g, '')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const measure = async (markup, viewport) => {
  const page = await browser.newPage({ viewport, offline: true })
  await page.setContent('<!doctype html>' + markup)
  return page.locator('.tile').evaluate(el => {
    const rect = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return { parent: getComputedStyle(el.parentElement).display, display: style.display,
      width: rect.width, height: rect.height, border: style.borderWidth, background: style.backgroundColor }
  })
}
try {
  const [grid, isolated] = await Promise.all([
    measure(authored, { width: 1280, height: 720 }), measure(fragment, { width, height })
  ])
  console.log(JSON.stringify({ chrome: browser.version(), frame: { width, height }, grid, isolated }, null, 2))
} finally {
  await browser.close()
}
