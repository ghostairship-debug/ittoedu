// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'

let browser: Awaited<ReturnType<typeof launchTestChromium>>
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => { await browser?.close() })

async function open(session: ProjectEditSession, mobile = false) {
  const { html } = await compileDelivery(session.snapshot())
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-reader-'))
  onTestFinished(() => fs.rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, '读者.html')
  await fs.writeFile(file, html)
  const page = await browser.newPage({ offline: true, isMobile: mobile, hasTouch: mobile,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 } })
  page.setDefaultTimeout(4000)
  await page.goto(pathToFileURL(file).href)
  return page
}

it('fits a wide offline canvas in a phone viewport and accepts a tap at screen center', async () => {
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '互动', entry: 'page.html', files: {
    'page.html': Buffer.from('<h1>选择场次</h1>'),
    'card.html': Buffer.from('<button style="width:90vw;height:90vh" onclick="this.textContent=\'已选\'">晚场</button>'),
  } })))
  session.edit({ expectedRevision: 0, operationId: 'card', operations: [
    { op: 'block.place', block: { id: 'card', pageId: 'start', path: 'card.html', frame: { x: 320, y: 180, w: 640, h: 360, z: 1 } } },
  ] })
  const page = await open(session, true)
  try {
    expect((await page.locator('[data-page=start]').boundingBox())?.width).toBeCloseTo(390)
    await page.touchscreen.tap(195, 422)
    await page.frameLocator('[data-block=card] iframe').getByRole('button', { name: '已选' }).waitFor()
  } finally { await page.close() }
})

it('reveals and toggles a hidden answer, follows a relative link and resets on a fresh reader load', async () => {
  const entry = 'slides/01-导入.html'
  const source = `<!doctype html><html><body>
    <script>let changes=0; addEventListener('hashchange',()=>document.body.dataset.changes=String(++changes))</script>
    <a href="#answer" onclick="document.getElementById('answer').hidden=false"><span>显示答案</span></a>
    <a href="#ignored" onclick="event.preventDefault()">保持当前位置</a>
    <button aria-controls="answer" onclick="document.getElementById('answer').toggleAttribute('hidden')">切换答案</button>
    <div id="answer" hidden>地轴倾斜</div>
    <details><summary>下一步</summary><p>公转过程中地轴倾斜方向保持不变</p></details>
    <a href="../slides/02-观察.html"><span>继续观察</span></a>
  </body></html>`
  const target = 'slides/02-观察.html'
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '地轴', entry, files: {
    [entry]: Buffer.from(source), [target]: Buffer.from('<h1>第二页观察</h1><button data-jump="start">回到导入</button>'),
  } })))
  session.edit({ expectedRevision: 0, operationId: 'lesson', operations: [
    { op: 'page.add', page: { id: 'observation', title: '观察', path: target, width: 1280, height: 720 } },
  ] })
  const page = await open(session)
  try {
    const frame = page.frameLocator('[data-page=start] > iframe')
    const answer = frame.locator('#answer')
    await answer.waitFor({ state: 'attached' })
    expect(await answer.isVisible()).toBe(false)
    await frame.getByRole('link', { name: '显示答案' }).click()
    expect(await answer.isVisible()).toBe(true)
    expect(await answer.evaluate(el => el.matches(':target'))).toBe(true)
    await expect.poll(() => frame.locator('body').getAttribute('data-changes')).toBe('1')
    await frame.getByRole('link', { name: '保持当前位置' }).click()
    expect(await answer.evaluate(el => el.matches(':target'))).toBe(true)
    await frame.locator('summary').click()
    expect(await frame.locator('details p').isVisible()).toBe(true)
    for (const visible of [false, true]) {
      await frame.getByRole('button', { name: '切换答案' }).click()
      expect(await answer.isVisible()).toBe(visible)
    }
    await frame.getByText('继续观察').click()
    const second = page.frameLocator('[data-page=observation] > iframe')
    await second.getByRole('heading', { name: '第二页观察' }).waitFor()
    expect(await page.locator('[data-page=start]').isVisible()).toBe(false)
    await second.getByRole('button', { name: '回到导入' }).click()
    expect(await page.locator('[data-page=start]').isVisible()).toBe(true)
    await answer.waitFor({ state: 'visible' })
    await page.reload()
    await answer.waitFor({ state: 'attached' })
    expect(await answer.isVisible()).toBe(false)
    expect(await frame.locator('details p').isVisible()).toBe(false)
  } finally { await page.close() }
})

it('advances cameras from a link inside a card, keeping the first card’s live disclosure when returning', async () => {
  const model = createGlxModel({ title: '空间', entry: 'map.html', files: {
    'map.html': Buffer.from('<h1>旅程</h1>'),
    'a.html': Buffer.from('<details><summary>切换答案</summary>甲卡答案</details><a href="#stop-b" data-camera="stop-b"><span>前往乙卡</span></a>'),
    'b.html': Buffer.from('<h2>乙卡</h2><button data-camera="stop-a">回到甲卡</button>'),
  } })
  const session = new ProjectEditSession(modelToProjectData(model))
  session.edit({ operationId: 'stops', expectedRevision: 0, operations: ['a', 'b'].flatMap((id, index) => [
    { op: 'block.place' as const, block: { id, pageId: 'start', path: id + '.html', frame: { x: index * 1400, y: 80, w: 600, h: 380, z: 1 } } },
    { op: 'camera.add' as const, camera: { id: 'stop-' + id, pageId: 'start', name: id, blockId: id } },
  ]) })
  const page = await open(session)
  try {
    const active = page.locator('section[data-page=start]')
    const card = (id: string) => page.frameLocator('[data-block=' + id + '] iframe')
    await page.locator('#nextCamera').click()
    expect(await active.getAttribute('data-camera')).toBe('stop-a')
    await card('a').locator('summary').click()
    await card('a').getByText('前往乙卡').click()
    expect(await active.getAttribute('data-camera')).toBe('stop-b')
    expect(await card('b').getByRole('heading').textContent()).toBe('乙卡')
    await card('b').getByRole('button').click()
    expect(await active.getAttribute('data-camera')).toBe('stop-a')
    expect(await card('a').locator('details').evaluate(el => el.hasAttribute('open'))).toBe(true)
  } finally { await page.close() }
})
