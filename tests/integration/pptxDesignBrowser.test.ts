// @vitest-environment node
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { expect, it } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { openEditor } from '@web-ppt/editor'
import { queryElementLink, querySlideAnimations, querySlideNotes, querySlideTransition } from '@web-ppt/edit-core'

async function mountPptx(page: Page, deck: PptxGenJS) {
  const bytes = await deck.write({ outputType: 'base64' }) as string
  const bundle = await build({ stdin: { contents: `
    import { createRoot } from 'react-dom/client'
    import './src/renderer/styles/variables.css'
    import './src/renderer/styles/editorChrome.css'
    import './src/renderer/documentFiles/office/officeLeafEditor.css'
    import { PptxFileEditor } from './src/renderer/documentFiles/office/PptxFileEditor'
    const snapshot = { binding: {path: '/demo.pptx', bindingVersion: 1, fileVersion: 'one'},
      bytes: Uint8Array.from(atob('${bytes}'), c => c.charCodeAt(0)) }
    let draft
    createRoot(document.getElementById('app')).render(<PptxFileEditor name="四季与节气.pptx" snapshot={snapshot}
      onDirtyChange={() => {}} onUndo={async () => {}} onRedo={async () => {}} onReload={async () => {}}
      onEdit={async () => {}} onSaveAs={async () => {}} onAutoSaveChange={() => {}}
      onCommit={async (binding, bytes) => { draft = bytes; return { binding, bytes } }}
      onImportGlx={() => { window.converted = Array.from(draft) }} />)
  `, resolveDir: process.cwd(), loader: 'tsx' }, jsx: 'automatic', bundle: true, format: 'iife', platform: 'browser',
    target: 'es2022', write: false, outfile: 'deck.js', loader: { '.css': 'css' }, logLevel: 'silent' })
  const errors: string[] = []
  page.setDefaultTimeout(14000)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('http://localhost/deck', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><style>body{font:14px sans-serif}body,html,#app{margin:0;height:100%}*{box-sizing:border-box}</style><div id="app"></div>' }))
  await page.goto('http://localhost/deck')
  for (const asset of bundle.outputFiles.filter(f => f.path.endsWith('.css'))) await page.addStyleTag({ content: asset.text })
  await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
  await page.locator('.pptx-editor__surface [data-edit-id]').first().waitFor()
  await page.locator('.pptx-page-label img').first().waitFor()
  return errors
}

it('keeps lower text editable when fit to window enlarges a small PPTX slide', async () => {
  const deck = new PptxGenJS()
  deck.defineLayout({ name: 'CARD', width: 4, height: 1.6 })
  deck.layout = 'CARD'
  deck.addSlide().addText('18', { x: 0.7, y: 1.2, w: 1, h: 0.4, fontSize: 12, align: 'center' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 1410, height: 655 } })
    const errors = await mountPptx(page, deck)
    const box = (await page.locator('.pptx-editor__surface').boundingBox())!
    expect(box.height).toBeGreaterThan(1.6 * 96 * 2)
    await page.mouse.dblclick(box.x + box.width * .3, box.y + box.height * .875)
    await expect.poll(() => page.locator('[data-ppt-text-editor]').allTextContents()).toEqual(['18'])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30000)

it('edits a real PPTX canvas in Chromium and flushes all pending changes before GLX import', async () => {
  const deck = new PptxGenJS()
  deck.layout = 'LAYOUT_WIDE'
  const intro = deck.addSlide()
  intro.background = { color: 'F7F2E8' }
  intro.addText('四季与节气', { x: 1, y: 1, w: 6, h: 1, fontSize: 36, color: '18443E', bold: true, objectName: '标题' })
  intro.addShape('ellipse', { x: 8, y: 1, w: 4, h: 4, fill: { color: 'E7B854' }, line: { transparency: 100 }, objectName: '太阳' })
  deck.addSlide().addText('节气', { x: 2, y: 2, w: 6, h: 1, fontSize: 32 })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 1160, height: 740 } })
    const errors = await mountPptx(page, deck)
    await page.getByLabel('幻灯片缩放').selectOption('0.5')
    await expect.poll(async () => (await page.locator('.pptx-editor__surface').boundingBox())?.width).toBeCloseTo(640, 0)
    await page.getByLabel('幻灯片缩放').selectOption('0')
    const box = (await page.locator('.pptx-editor__surface').boundingBox())!
    await page.mouse.click(box.x + box.width * .75, box.y + box.height * .4)
    const screenshot = process.env.GUOLING_PPTX_SCREENSHOT
    if (screenshot) await page.screenshot({ path: screenshot.replace(/\.png$/, '-home.png') })
    await page.setViewportSize({ width: 570, height: 680 })
    async function checkTab(name: string) {
      await page.getByRole('tab', { name, exact: true }).click()
      const panel = page.getByRole('tabpanel', { name, exact: true })
      await panel.waitFor()
      await expect.poll(() => page.locator('.pptx-editor__head .fit-row:visible').evaluateAll(rows =>
        rows.every(row => !row.hasAttribute('data-scroll') && row.scrollWidth <= row.clientWidth + 1))).toBe(true)
      if (screenshot) await page.screenshot({ path: screenshot.replace(/\.png$/, '-' + name + '-570.png') })
    }
    await checkTab('开始')
    const canvas = await page.locator('.pptx-editor__surface').boundingBox()
    await checkTab('形状')
    expect(await page.getByLabel('形状填充颜色', { exact: true }).inputValue()).toBe('#e7b854')
    await checkTab('插入')
    expect(await page.locator('.pptx-editor__surface').boundingBox()).toEqual(canvas)
    await checkTab('设计')
    await page.getByLabel('点击对象跳转到幻灯片').selectOption({ label: '第 2 页' })
    await page.getByLabel('演讲者备注', { exact: true }).fill('留给学生的第一个问题')
    await page.mouse.dblclick(canvas!.x + canvas!.width * .18, canvas!.y + canvas!.height * .2)
    const field = page.locator('[data-ppt-text-editor]')
    await field.waitFor()
    await field.press('Control+a')
    await page.keyboard.insertText('春分')
    await checkTab('放映')
    const animate = page.getByLabel('为选中对象添加动画')
    expect(await animate.isEnabled()).toBe(true)
    await animate.selectOption('entrance:fade')
    expect(await field.count()).toBe(0)
    await page.getByLabel('幻灯片切换效果').selectOption('fade')
    await page.getByLabel('为选中对象添加动画').selectOption('exit:appear')
    await page.getByLabel('为选中对象添加动画').selectOption('entrance:appear')
    await page.getByRole('button', { name: '动画顺序和计时' }).click()
    expect(await page.locator('.pptx-design__step span').first().innerText()).toContain('春分')
    expect(await page.locator('[data-selection-quick-bar]:visible').count()).toBe(0)
    await page.getByLabel('动画时长 1').selectOption('1000')
    const popup = (await page.getByRole('dialog', { name: '动画顺序和计时' }).boundingBox())!
    expect(popup.x + popup.width).toBeLessThanOrEqual(570)
    expect(popup.y + popup.height).toBeLessThanOrEqual(680)
    if (screenshot) await page.screenshot({ path: screenshot })
    await page.getByRole('button', { name: '从原件创建工程' }).click()
    await page.waitForFunction(() => Boolean(Reflect.get(window, 'converted')))
    const saved = await page.evaluate(() => Reflect.get(window, 'converted') as number[])
    expect(errors).toEqual([])
    const reopened = await openEditor(Uint8Array.from(saved))
    try {
      const doc = reopened.editor.doc, [first, second] = doc.slideOrder
      expect(querySlideNotes(doc, [first]).value).toBe('留给学生的第一个问题')
      expect(querySlideTransition(doc, [first]).value?.type).toBe('fade')
      expect(querySlideAnimations(doc, [first]).value).toMatchObject([
        { target: doc.slides[first].children[0], effect: 'fade', durationMs: 1000 },
        { kind: 'exit', effect: 'appear' }, { kind: 'entrance', effect: 'appear' },
      ])
      expect(doc.elements[doc.slides[first].children[0]].src.name).toBe('标题')
      expect(queryElementLink(doc, [doc.slides[first].children[1]]).value).toEqual({ kind: 'slide', slideId: second })
    } finally { reopened.dispose() }
    await page.setViewportSize({ width: 1160, height: 740 })
    await page.getByRole('button', { name: '从当前页播放' }).click()
    const stage = page.locator('.pptx-file-preview__surface')
    const title = stage.locator('[data-el]').filter({ hasText: '春分' })
    await page.getByText('本页动画 0 / 3').waitFor()
    await title.waitFor({ state: 'attached' })
    expect(await title.isVisible()).toBe(false)
    for (const [i, visible] of [true, false, true].entries()) {
      await page.getByRole('button', { name: '下一步', exact: true }).click()
      await page.getByText('本页动画 ' + (i + 1) + ' / 3').waitFor()
      await stage.evaluate(node => Promise.allSettled(node.getAnimations({ subtree: true }).map(effect => effect.finished)).then(() => {}))
      await expect.poll(() => title.isVisible()).toBe(visible)
      if (screenshot) await page.screenshot({ path: screenshot.replace(/\.png$/, '-step-' + (i + 1) + '.png') })
    }
    await page.getByRole('button', { name: '返回编辑' }).click()
    await page.setViewportSize({ width: 570, height: 680 })
    await page.getByRole('tab', { name: '插入' }).click()
    await page.getByRole('button', { name: '插入表格' }).click()
    await checkTab('表格')
    await page.getByRole('button', { name: '表格添加行' }).click()
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 60000)
