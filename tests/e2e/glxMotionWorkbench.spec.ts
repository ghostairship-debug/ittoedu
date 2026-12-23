import { expect, test, type Locator, type Page } from '@playwright/test'
import { join } from 'node:path'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { active, filesFixture, openFile, save, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, hit, preview, writeCanvas } from './helpers/glxLiveCanvas'
import { visit } from './helpers/glxStructureStory'
import { deliver, offline } from './helpers/glxOfficeDesktop'

test.use({ trace: 'off', video: 'off' })

test('点亮后修改生效的外部花灯动画，冷开与离线都只在完成后跳转一次', async ({}, info) => {
  test.setTimeout(150_000)
  const files = filesFixture(info), file = join(files.workspace, '花灯.glx'), web = info.outputPath('花灯.html')
  const html = `<!doctype html><html><head><meta charset="utf-8">
    <style>body{margin:65px;font:22px sans-serif}button,#lamp{width:220px;height:92px;font:inherit}
    .lit #lamp{animation:glow 1s both}@keyframes glow{from{opacity:.1}to{opacity:.3}}</style>
    <link rel="stylesheet" href="styles/light.css"></head><body><button id="light">点亮</button>
    <div id="lamp">花灯</div><output>等待点亮</output>
    <script>
    const lamp = document.querySelector('#lamp')
    document.querySelector('#light').onclick = () => {
      document.body.classList.add('lit')
      setTimeout(() => document.querySelector('output').textContent = '计分完成', 80)
    }
    lamp.addEventListener('animationend', event => {
      if (event.animationName !== 'glow') return
      console.info('花灯到达 ' + event.elapsedTime)
      window.reader.go('B', event)
    })
    </script></body></html>`
  const css = `@media (min-width: 800px) {
    .lit #lamp { animation: glow var(--pace) linear both }
    .lit { --pace: /* 花灯 */ 3500ms }
    @keyframes glow { from {opacity:.4} to {opacity:1} }
  }`
  await writeCanvas(file, [{ id: 'A', title: '花灯', source: html },
    { id: 'B', title: '完成', source: '<!doctype html><meta charset="utf-8"><h1>已到达</h1>' }], [],
    { 'styles/light.css': Buffer.from(css) })
  const observe = (page: Page) => {
    const events: string[] = []
    page.on('console', e => { if (e.text().startsWith('花灯到达 ')) events.push(e.text()) })
    return events
  }
  async function light(owner: Locator, seconds: string) {
    await hit(owner, '#light')
    await expect(owner.contentFrame().locator('output')).toHaveText('计分完成')
    await expect(owner.contentFrame().locator('#lamp')).toHaveCSS('animation-duration', seconds)
  }
  await withFiles(files, async desktop => {
    const { page } = desktop
    const events = observe(page)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openFile(desktop, file)
    await preview(page)
    await light(canvasFrame(page), '3.5s')
    await preview(page, false)
    const owner = canvasFrame(page)
    await expect.poll(() => owner.contentFrame().locator('#lamp').evaluate(el => el.getAnimations()[0]?.playState)).toBe('paused')
    // Hidden Electron can still route the first pointer to the old iframe
    // after pause. Wait for the real editor outline before clicking once.
    const pos = await point(owner, '#lamp')
    await expect.poll(async () => {
      await page.mouse.move(pos.x, pos.y)
      return active(page).locator('.glx-inline-hover').isVisible()
    }).toBe(true)
    const panel = await select(page, '#lamp')
    await panel.getByRole('button', { name: '动画时间轴' }).click()
    const timeline = active(page).getByRole('region', { name: '动画时间轴' })
    await expect(timeline).toContainText('styles/light.css')
    const time = timeline.getByLabel('时长', { exact: true })
    await expect(time).toHaveValue('3.5')
    await timeline.getByRole('button', { name: '预演动画' }).click()
    await expect(timeline.locator('output')).toHaveText('3.50 s', { timeout: 10_000 })
    await expect(active(page)).toHaveAttribute('data-active-page', 'A')
    expect(events).toEqual([])
    await time.fill('5')
    await change(page, () => time.press('Enter'))
    await expect(time).toHaveValue('5')
    await timeline.getByRole('button', { name: '关闭时间轴' }).click()
    await save(page)
  })
  const saved = modelToProjectData(await readGlxModel(file)).files
  expect(saved['styles/light.css']).toBe(css.replace('3500ms', '5000ms'))
  expect(saved['A.html']).toBe(html)
  async function play(page: Page, owner: Locator, destination: Locator) {
    const events = observe(page)
    await light(owner, '5s')
    expect(events).toEqual([])
    await expect(destination).toHaveText('已到达', { timeout: 12_000 })
    expect(events).toEqual(['花灯到达 5'])
  }
  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    const { page, app } = desktop
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openFile(desktop, file)
    await preview(page)
    await play(page, canvasFrame(page), canvasFrame(page).contentFrame().locator('h1'))
    await preview(page, false)
    await deliver(page, app, web)
  })
  await offline(web, async page => {
    const owner = page.locator('section[data-page]:not([hidden]) > iframe')
    await play(page, owner, owner.contentFrame().locator('h1'))
  })
})

async function sample(file: string) {
  const sheet = (id: string, title: string, content: string) => ({
    id, title, source: '<!doctype html><html><head><meta charset="utf-8"><style>' +
      'body{margin:80px;font:26px sans-serif}button{font:inherit;width:320px;height:110px;user-select:none}' +
      'input{width:28px;height:28px}</style></head><body><h1>' + title + '</h1>' + content + '</body></html>',
  })
  await writeCanvas(file, [
    sheet('A', '开始', '<button id="pulse">查看须知</button>'),
    sheet('B', '须知', '<label><input type="checkbox" id="read">已阅读</label>' +
      '<p><button id="swipe">向左滑动确认</button></p><p id="hint" hidden>请先勾选已阅读</p>'),
    sheet('C', '已确认', '<img id="tips" width="110" height="86" alt="提示图" ' +
      'src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E%3Ccircle cx=%2244%22 cy=%2240%22 r=%2236%22 fill=%22teal%22/%3E%3C/svg%3E">' +
      '<article><p>登记完成</p><p>请按时到达</p><p>请带好证件</p></article>'),
  ])
}

// In edit mode the iframe is inert. Project the HTML point through the canvas
// scale so the real host overlay receives the click, just as it does by hand.
async function point(owner: Locator, selector: string) {
  const node = owner.contentFrame().locator(selector)
  await expect(node).toBeVisible()
  await expect(owner).not.toHaveAttribute('data-syncing', 'true')
  const at = await node.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { x: (r.x + r.width / 2) / innerWidth, y: (r.y + r.height / 2) / innerHeight, width: r.width / innerWidth }
  })
  const box = (await owner.boundingBox())!
  return { x: box.x + at.x * box.width, y: box.y + at.y * box.height, width: at.width * box.width }
}

async function select(page: Page, selector: string) {
  const { x, y } = await point(canvasFrame(page), selector)
  await page.mouse.click(x, y)
  return active(page).getByRole('region', { name: '互动与动画' })
}

async function change(page: Page, edit: () => Promise<unknown>) {
  const revision = await active(page).getAttribute('data-revision')
  await edit()
  await expect(active(page)).not.toHaveAttribute('data-revision', revision!)
  await expect(canvasFrame(page)).not.toHaveAttribute('data-syncing', 'true')
}

async function motion(page: Page) {
  const panel = await select(page, '#pulse')
  await change(page, () => panel.getByLabel('单击跳转到').selectOption('B'))
  await change(page, () => panel.getByRole('button', { name: '添加强调' }).click())
  await panel.getByRole('button', { name: '动画时间轴' }).click()
  const timeline = active(page).getByRole('region', { name: '动画时间轴' })
  const edit = async (name: string, value: string) => {
    const field = timeline.getByLabel(name, { exact: true })
    await field.fill(value)
    await change(page, () => field.press('Enter'))
    await expect(field).toHaveValue(value)
  }
  await edit('时长', '0.9')
  const middle = timeline.getByRole('button', { name: /关键帧 50%$/ })
  await middle.click()
  await expect(timeline.getByLabel('关键帧属性')).toHaveValue('scale')
  await edit('属性值', '1.16')
  await middle.click()
  const pulse = canvasFrame(page).contentFrame().locator('#pulse')
  await expect.poll(() => pulse.evaluate(el => parseFloat(getComputedStyle(el).scale))).toBeCloseTo(1.16)
  await page.screenshot({ path: test.info().outputPath('timeline.png'), scale: 'css' })
  await timeline.getByRole('button', { name: '复位预演' }).click()
  await timeline.getByRole('button', { name: '预演动画' }).click()
  await expect(timeline.locator('output')).toHaveText('0.90 s')
  await expect(active(page)).toHaveAttribute('data-active-page', 'A')
  await expect(active(page)).toHaveAttribute('data-preview', 'false')
  await timeline.getByRole('button', { name: '关闭时间轴' }).click()
}

async function gesture(page: Page) {
  const panel = await select(page, '#swipe')
  const form = panel.getByRole('region', { name: '手势与条件' })
  await form.getByRole('button', { name: '手势与条件' }).click()
  const set = (name: string, value: string) => form.getByLabel(name, { exact: true }).selectOption(value)
  await set('添加触发', 'swipe')
  await expect(form.getByLabel('滑动方向')).toHaveValue('left')
  await set('目标页', 'C')
  await form.getByRole('button', { name: '添加条件' }).click()
  await set('条件来源', 'checked')
  await set('条件对象', '#read')
  await form.getByRole('button', { name: '否则反馈' }).click()
  await set('动作对象', '#hint')
  await change(page, () => form.getByRole('button', { name: '应用手势' }).click())
  await expect(form.getByRole('button', { name: /向左滑动.*2 个分支/ })).toBeVisible()
}

async function swipe(owner: Locator) {
  // Project both ends after Electron has committed the new page's scale.
  await owner.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const { x, y, width } = await point(owner, '#swipe')
  expect(await owner.evaluate((frame, at) => document.elementFromPoint(at.x, at.y) === frame, { x: x + width / 3, y })).toBe(true)
  const mouse = owner.page().mouse
  await mouse.move(x + width / 3, y)
  await mouse.down()
  await mouse.move(x - width / 3, y, { steps: 10 })
  await mouse.up()
}

test('无脚本原件添加动画和条件手势，时间轴仅预演，冷开后真实单击与滑动可重试', async ({}, info) => {
  test.setTimeout(150_000)
  const files = filesFixture(info), file = join(files.workspace, '确认流程.glx')
  await sample(file)
  await withFiles(files, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    await motion(page)
    await visit(page, '须知', 'B')
    await gesture(page)
    await visit(page, '已确认', 'C')
    const reveal = await select(page, 'article p:first-child')
    await page.getByRole('button', { name: /选择段落对象/ }).click()
    await reveal.getByRole('button', { name: '点触发物' }).click()
    await change(page, () => select(page, '#tips'))
    await expect(reveal.getByLabel('逐次揭示触发物')).toHaveValue('#tips')
    await expect(page.getByRole('button', { name: /查看引用与附件.*登记完成.*提示图.*逐次揭示 3 段/ })).toBeVisible()
    await page.screenshot({ path: info.outputPath('reveal.png'), scale: 'css' })
    await save(page)
  })
  const saved = modelToProjectData(await readGlxModel(file))
  expect(saved.files['A.html']).toMatch(/animation:\s*\S+\s+0?\.9s\b/)
  expect(saved.files['A.html']).toMatch(/@keyframes\s+\S+\s*\{\s*50%\s*\{\s*scale:\s*1\.16\b/)
  expect(saved.files['B.html']).toContain('addEventListener("pointerup"')
  expect(saved.files['B.html']).toContain('document.querySelector("#read")?.checked')

  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    const { page } = desktop
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openFile(desktop, file)
    const panel = await select(page, '#pulse')
    await expect(panel.getByLabel('单击跳转到')).toHaveValue('B')
    await expect(panel.getByLabel('强调时长（秒）')).toHaveValue('0.9')
    await preview(page)
    const owner = canvasFrame(page), doc = owner.contentFrame()
    await expect(owner).not.toHaveAttribute('inert', '')
    await hit(owner, '#pulse')
    await expect(doc.locator('h1')).toHaveText('须知')
    await expect(owner).not.toHaveAttribute('inert', '')
    await expect(doc.locator('#hint')).toBeHidden()
    await swipe(owner)
    await expect(doc.locator('#hint')).toBeVisible()
    await hit(owner, '#read')
    await expect(doc.locator('#read')).toBeChecked()
    await swipe(owner)
    await expect(doc.locator('h1')).toHaveText('已确认')
    const shown = doc.locator('article p:visible')
    await expect(shown).toHaveCount(0)
    for (const count of [1, 2, 3]) {
      await hit(owner, '#tips')
      await expect(shown).toHaveCount(count)
    }
  })
})
