import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createGlxBytes, createGlxModel, decodeGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { openGlx } from '../../src/core/glx/container'
import { BUNDLED_MATH_FONT_FAMILY, BUNDLED_TEXT_FONT_FAMILY } from '../../src/shared/fonts/bundledFontFamilies'
import { resolveBundledFontDescriptors } from '../../src/shared/fonts/bundledFontSources'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { closeM20, launchM20 } from './helpers/g20M20Harness'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const math = '∑∫√≤π∞'
const source = (example: string) => '<!doctype html><meta charset="utf-8"><title>公式</title>' +
  '<style>@font-face{font-family:"Sample";src:url("lesson.woff2") format("woff2")}h1{font:32px "Sample"}</style>' +
  '<h1>' + example + '</h1>'

// FontFaceSet.check also succeeds for a missing family that falls back to the
// system. Request actual characters and require matching, decoded CSS faces.
async function loadFamily(page: Page, family: string, sample: string) {
  const faces = await page.evaluate(async ({ family, sample }) => {
    const matched = await document.fonts.load('normal 400 32px "' + family + '"', sample)
    return matched.map(face => ({ family: face.family.replace(/^["']|["']$/g, ''), status: face.status }))
  }, { family, sample })
  expect(faces.length, family + ' · ' + sample).toBeGreaterThan(0)
  for (const face of faces) expect(face).toEqual({ family, status: 'loaded' })
}

test('编辑器内置中文和数学字体可加载，显式声明的本地字体随 GLX 原件保存并在离线读者网页中实际绘制', async ({}, info) => {
  test.setTimeout(120_000)
  const directory = info.outputPath('desktop'), workspace = info.outputPath('files')
  await mkdir(directory, { recursive: true })
  await mkdir(workspace, { recursive: true })
  const dependencies = resolve(__dirname, '../../node_modules')
  const descriptor = resolveBundledFontDescriptors(dependencies).find(item => item.family === BUNDLED_MATH_FONT_FAMILY)!
  const bytes = await readFile(join(dependencies, descriptor.faces[0].specifier))
  const filename = join(workspace, '公式.glx'), html = join(workspace, '公式.html')
  await writeFile(filename, await createGlxBytes(createGlxModel({ title: '公式', files: {
    'index.html': Buffer.from(source('π')), 'lesson.woff2': bytes,
  } })))
  const { app, page } = await launchM20({ directory, workspace, profile: join(directory, 'profile') },
    { runtimeRoot: process.env.GLX_TEST_APP || process.env.GUOLING_E2E_RUNTIME_ROOT })
  const errors: string[] = []
  const observe = (view: Page) => {
    view.on('pageerror', e => errors.push(e.message))
    view.on('console', message => {
      if (/Failed to decode downloaded font|OTS parsing error|内置字体.*失败/i.test(message.text())) errors.push(message.text())
    })
  }
  observe(page)
  try {
    // launchM20 resizes the hidden desktop. Windows can adjust its coordinates.
    if (!process.env.COURSEWARE_E2E_PACKAGED_EXECUTABLE) {
      const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
        .map(window => ({ visible: window.isVisible(), focused: window.isFocused() })))
      expect(windows.length).toBeGreaterThan(0)
      for (const window of windows) expect(window).toEqual({ visible: false, focused: false })
    }
    const open = page.getByRole('button', { name: '打开作品', exact: true })
    await expect(open).toBeVisible()
    await loadFamily(page, BUNDLED_TEXT_FONT_FAMILY, '果铃课堂')
    await loadFamily(page, BUNDLED_MATH_FONT_FAMILY, math)
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.filename] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.html })
    }, { filename, html })
    await open.click()
    await page.getByRole('button', { name: '选择本地文件', exact: true }).click()
    const bar = page.locator('.glx-workspace[data-active="true"] .glx-actions')
    const action = (name: string) => bar.getByRole('button', { name, exact: true })
    const heading = page.frameLocator('.glx-surface-page iframe.glx-frame').locator('h1')
    await expect(heading).toHaveText('π')
    await action('编辑本页').click()
    const editor = page.getByRole('region', { name: '原件编辑' })
    await editor.getByLabel('原件源码').fill(source(math))
    await editor.getByRole('button', { name: '返回画布' }).click()
    await expect(heading).toHaveText(math)
    await action('保存').click()
    await expect(action('已保存')).toBeVisible()
    await action('交付').click()
    const dialog = page.getByRole('dialog', { name: '交付中心' })
    await dialog.getByRole('radio', { name: '读者网页', exact: true }).check()
    await dialog.getByRole('button', { name: '导出网页', exact: true }).click()
    await expect(dialog.getByRole('status')).toContainText(html, { timeout: 30_000 })
    await dialog.getByRole('button', { name: '完成', exact: true }).click()
  } finally { await closeM20(app) }

  const saved = await openGlx(filename)
  try {
    const { resources } = await decodeGlxModel(saved)
    expect(Buffer.from(resources.assets['index.html']).toString()).toBe(source(math))
    expect(bytes.equals(resources.assets['lesson.woff2'])).toBe(true)
  } finally { await saved.close() }
  const output = await readFile(html, 'utf8')
  expect(output).toContain('data:font/woff2;base64,')
  expect(output).not.toContain('lesson.woff2')
  const browser = await launchTestChromium()
  try {
    const reader = await browser.newPage({ offline: true })
    observe(reader)
    const url = pathToFileURL(html).href
    reader.on('request', request => {
      if (request.url() !== url && /^(file|https?):/.test(request.url())) errors.push(request.url())
    })
    await reader.goto(url)
    await expect(reader.locator('h1')).toHaveText(math)
    await loadFamily(reader, 'Sample', math)
    const session = await reader.context().newCDPSession(reader)
    await session.send('DOM.enable')
    await session.send('CSS.enable')
    const { root } = await session.send('DOM.getDocument')
    const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'h1' })
    const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId })
    expect(fonts).toEqual([expect.objectContaining({ familyName: BUNDLED_MATH_FONT_FAMILY, isCustomFont: true, glyphCount: math.length })])
    expect(errors).toEqual([])
  } finally { await browser.close() }
})
