// @vitest-environment node
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { compileDelivery } from '../../../src/core/delivery'
import { buildToc, parseProject } from '../../../src/core/v2/guolingProject'
import { exerciseHtml, newExercise } from '../../../src/shared/html/v2/glxExercise'

function readerProject() {
  const pages = ['home', 'quiz'].map(id => ({ id, path: id + '.html', title: id, width: 960, height: 640 }))
  const unit = newExercise()
  unit.kind = 'range'
  unit.prompt = '气温多少度？'
  Object.assign(unit.range, { lower: '20', upper: '25' })
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'test-reading', title: '气温', entry: 'home.html' },
    deck: { pages, toc: buildToc(pages) },
    canvas: { blocks: [], states: [{ id: 'practice', pageId: 'quiz', name: '开始练习' }],
      cameras: [{ id: 'zoom', pageId: 'quiz', name: '局部', viewport: { x: 0, y: 0, w: 800, h: 600 } }] },
    bindings: { links: [] },
    files: { 'home.html': '<h1>气温</h1>', 'quiz.html': exerciseHtml(unit) +
      '<script>addEventListener("answer",()=>document.body.dataset.submitted="yes")</script>' },
  })
}

it('展开单张网页时保留输入，换到有叠层的画布时不拆开投影', async () => {
  const project = readerProject()
  project.deck.navigation = 'linear'
  project.deck.showControls = false
  project.files['home.html'] = '<style>@media(max-width:480px){input{display:block}}</style><input value="等候">'
  project.files['tag.html'] = '<p>图例</p>'
  project.canvas.blocks.push({ id: 'label', path: 'tag.html', pageId: 'quiz', shared: true, frame: { x: 30, y: 40, w: 120, h: 80, z: 1 } })
  const { html } = await compileDelivery(project)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
    await page.setContent(html)
    const original = page.frameLocator('section[data-page=home] iframe').locator('input')
    const width = () => original.evaluate(() => innerWidth)
    expect(await width()).toBe(960)
    await page.getByText('展开网页').tap()
    expect(await width()).toBe(390)
    expect(await original.evaluate(node => getComputedStyle(node).display)).toBe('block')
    await original.fill('纸鸢')
    await page.locator('#next').tap()
    expect(await page.locator('#reflow').isVisible()).toBe(false)
    expect(await page.locator('[data-page=quiz][data-reflow]').count()).toBe(0)
    await page.locator('#back').tap()
    expect(await width()).toBe(390)
    await page.getByText('还原画幅').tap()
    expect(await width()).toBe(960)
    expect(await original.inputValue()).toBe('纸鸢')
  } finally { await browser.close() }
})

it('触屏横向翻页后为换行的工具栏保留空间，进度菜单仍能点按', async () => {
  const project = readerProject()
  project.deck.showToc = true
  const { html } = await compileDelivery(project, { readerProgress: true, presentation: true })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, hasTouch: true, isMobile: true, viewport: { width: 480, height: 320 } })
    await page.setContent(html)
    await page.locator('#next').tap()
    const frame = await page.locator('section[data-page=quiz] iframe:visible').first().boundingBox()
    const bar = await page.locator('nav').boundingBox()
    expect(frame!.y + frame!.height).toBeLessThanOrEqual(bar!.y)
    await page.locator('#progress summary').tap()
    const menu = await page.locator('#progress div').boundingBox()
    expect(menu!.y).toBeGreaterThanOrEqual(0)
    expect(menu!.y + menu!.height).toBeLessThanOrEqual(bar!.y)
    const targets = await page.locator('#next, #progress summary, #progress button').evaluateAll(elements =>
      elements.map(element => {
        const { width, height } = element.getBoundingClientRect()
        return Math.min(width, height)
      }))
    expect(Math.min(...targets)).toBeGreaterThanOrEqual(44)
  } finally { await browser.close() }
}, 15000)

it('读者明确保存页面、状态、镜头和作答，冷开恢复不重放，拒绝其他窗口覆盖或复活已清除的进度', async () => {
  const project = readerProject()
  expect((await compileDelivery(project)).html).not.toContain('indexedDB')
  const { html } = await compileDelivery(project, { readerProgress: true })
  const browser = await launchTestChromium()
  const directory = await mkdtemp(join(tmpdir(), 'reader-progress-'))
  const file = join(directory, 'offline.html')
  try {
    await writeFile(file, html)
    const context = await browser.newContext({ offline: true })
    context.setDefaultTimeout(3600)
    const open = async () => {
      const page = await context.newPage()
      await page.goto(pathToFileURL(file).href)
      await page.waitForSelector('#progress button:enabled', { state: 'attached' })
      return page
    }
    const [first, stale] = await Promise.all([open(), open()])
    await first.getByText('下一页').click()
    await first.getByText('状态', { exact: true }).click()
    await first.getByText('开始练习').click()
    await first.getByText('镜头', { exact: true }).click()
    await first.getByText('局部').click()
    const exercise = first.frameLocator('section[data-page=quiz] iframe')
    await exercise.getByRole('slider').press('ArrowRight')
    await first.getByText('进度', { exact: true }).click()
    await first.getByRole('button', { name: '保存进度' }).click()
    await first.getByText('已保存到本机。').waitFor()
    await first.close()
    await stale.getByText('进度', { exact: true }).click()
    await stale.getByRole('button', { name: '保存进度' }).click()
    await stale.getByText('其他窗口已更改进度', { exact: false }).waitFor()
    const second = await open()
    expect(await second.locator('section:not([hidden])').getAttribute('data-page')).toBe('home')
    await second.getByText('进度', { exact: true }).click()
    await second.getByRole('button', { name: '恢复进度' }).click()
    await second.locator('section[data-page=quiz][data-state=practice][data-camera=zoom]:not([hidden])').waitFor()
    const restored = second.frameLocator('section[data-page=quiz] iframe')
    expect(await restored.getByRole('slider').inputValue()).toBe('1')
    expect(await restored.locator('output.reading').textContent()).toBe('1')
    expect(await restored.locator('body').getAttribute('data-submitted')).toBeNull()
    await stale.getByRole('button', { name: '恢复进度' }).click()
    await stale.locator('section[data-page=quiz]:not([hidden])').waitFor()
    await second.getByText('进度', { exact: true }).click()
    second.once('dialog', dialog => { void dialog.accept() })
    await second.getByRole('button', { name: '清除进度' }).click()
    await second.getByText('已清除本机进度', { exact: false }).waitFor()
    await stale.getByText('进度', { exact: true }).click()
    await stale.getByRole('button', { name: '保存进度' }).click()
    await stale.getByText('其他窗口已更改进度', { exact: false }).waitFor()
    await stale.getByRole('button', { name: '恢复进度' }).click()
    await stale.getByText('本机还没有保存进度', { exact: false }).waitFor()
  } finally {
    await browser.close()
    await unlink(file)
    await rmdir(directory)
  }
}, 30000)
