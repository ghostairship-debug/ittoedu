import { expect, test, type Locator, type Page } from '@playwright/test'
import { join } from 'node:path'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { legacyGestureScript } from '../fixtures/glxGestureLegacy'
import { action, active, bar, filesFixture, save, withFiles } from './helpers/glxDesktopFiles'
import { openLiveCanvas, writeCanvas } from './helpers/glxLiveCanvas'
import { deliver, offline } from './helpers/glxOfficeDesktop'

test.use({ video: 'off', screenshot: 'off', trace: 'off' })

const picture = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 110">
  <rect width="220" height="110" fill="#cce5f5"/><path d="M0 70L65 20L150 80L190 30L220 50V110H0Z" fill="#168468"/>
  <path d="M0 90Q70 70 130 90T220 90V110H0Z" fill="#3367aa"/></svg>`).toString('base64')

// Only the drag recognizer belongs to this original. The author adds both the
// destination and the completion-driven animation to the unlinked image in the UI.
const home = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:30px;font:22px sans-serif;--pace:0.4s}h1,p{margin:8px 0}figure{margin:0}
  #choices{display:flex;gap:20px}#choices div{padding:22px;background:#eee;touch-action:none;user-select:none}
</style></head><body><h1>山间的两条河</h1>
<figure><img id="poster" src="data:image/svg+xml;base64,${picture}" width="220" height="110" alt="山谷河流">
<figcaption>图一 · 河流与山谷</figcaption></figure>
<p>群山之间有两条河。</p><p>北河流过松林。</p><p>南河流过草地。</p>
<div id="choices"><div id="tile">拖动水滴</div><div id="hill">山顶</div><div id="river">河床</div></div>
<output></output><script>
const tile = document.querySelector('#tile')
tile.onpointerdown = e => tile.setPointerCapture(e.pointerId)
tile.onpointerup = e => {
  const target = document.elementFromPoint(e.clientX, e.clientY)
  if (target?.id === 'river') document.querySelector('#poster').click()
  else document.querySelector('output').textContent = '落在山顶，请重试'
}
</script></body></html>`
const shared = `<!doctype html><meta charset="utf-8">
<button style="width:200px;height:72px" onclick="window.reader.outlet('topic')">沿河走</button>`
const destination = (title: string) =>
  `<!doctype html><meta charset="utf-8"><h1>${title}</h1><button data-jump="home">回山谷</button>`

async function makeProject(file: string) {
  const pages = [
    { id: 'home', title: '山谷', source: home },
    { id: 'north', title: '北河', source: destination('北河') },
    { id: 'south', title: '南河', source: destination('南河') },
  ]
  const deck = {
    pages: pages.map(({ id, title }) => ({ id, title, path: id + '.html', width: 1280, height: 720,
      chapter: id === 'home' ? '起点' : '支流' })),
    toc: [{ chapter: '起点', pageIds: ['home'] }, { chapter: '支流', pageIds: ['north', 'south'] }],
    navigation: 'authored', showControls: false, showToc: false,
  }
  await writeCanvas(file, pages, ['left', 'right'].map((id, i) => ({
    id, pageId: 'home', path: 'path.html', shared: true, outlets: [{ id: 'topic', pageId: 'north' }],
    frame: { x: 30 + 270 * i, y: 510, w: 230, h: 100, z: i + 1 },
  })), { 'path.html': Buffer.from(shared), '.guoling/deck.json': Buffer.from(JSON.stringify(deck)) })
}

function surface(page: Page, id: string, block?: string) {
  const blockPath = block ? ` > [data-block-id="${block}"]` : ''
  return active(page).locator(`.glx-surface-page[data-page-id="${id}"]${blockPath} > .glx-surface-original iframe.glx-frame`)
}

function reader(page: Page, id: string, block?: string) {
  const blockPath = block ? ` > [data-block="${block}"]` : ''
  return page.locator(`section[data-page="${id}"]:not([hidden])${blockPath} > iframe`)
}

// Click the physical point. In edit mode an authoring overlay receives the
// event, and during playback it reaches the same content through the iframe.
async function center(frame: Locator, selector: string) {
  const item = frame.contentFrame().locator(selector)
  await expect(item).toBeVisible()
  await expect(frame).not.toHaveAttribute('data-syncing', 'true')
  await frame.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const relative = await item.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight }
  })
  const box = (await frame.boundingBox())!
  return { x: box.x + box.width * relative.x, y: box.y + box.height * relative.y }
}

async function click(frame: Locator, selector: string) {
  const point = await center(frame, selector)
  // Hidden Electron can still route a pointer to the outer iframe after
  // inert clears. Wait for the actual child to receive hover before the one click.
  if (await frame.evaluate(el => !!el.closest('.glx-surface[data-preview=true]'))) {
    const item = frame.contentFrame().locator(selector)
    await expect.poll(async () => {
      await frame.page().mouse.move(point.x, point.y)
      return item.evaluate(el => el.matches(':hover'))
    }).toBe(true)
  }
  const begin = Date.now()
  await frame.page().mouse.click(point.x, point.y)
  return begin
}

async function drop(frame: Locator, target: string) {
  const start = await center(frame, '#tile'), end = await center(frame, target)
  const mouse = frame.page().mouse
  await mouse.move(start.x, start.y)
  await mouse.down()
  await mouse.move(end.x, end.y, { steps: 8 })
  await mouse.up()
}

const panel = (page: Page) => active(page).getByRole('region', { name: '互动与动画' })
const seconds = (page: Page) => panel(page).getByLabel('强调时长（秒）')
const jump = (page: Page) => panel(page).getByLabel('单击跳转到')

async function change(page: Page, operation: () => Promise<unknown>) {
  const before = await active(page).getAttribute('data-revision')
  await operation()
  await expect(active(page)).not.toHaveAttribute('data-revision', before!)
}

async function setTime(page: Page, value: string) {
  await seconds(page).fill(value)
  await change(page, () => seconds(page).press('Enter'))
  await expect(seconds(page)).toHaveValue(value)
}

async function editCss(page: Page, oldTime: RegExp, newTime: string) {
  await action(page, '编辑本页').click()
  const editor = page.getByRole('region', { name: '原件编辑' })
  const code = editor.getByLabel('原件源码')
  const source = await code.inputValue()
  expect(source).toMatch(oldTime)
  await code.fill(source.replace(oldTime, newTime))
  await editor.getByRole('button', { name: '返回画布' }).click()
  await expect(editor).toHaveCount(0)
  await click(surface(page, 'home'), '#poster')
}

async function exercise(page: Page, frame: typeof surface) {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const start = frame(page, 'home')
  const events: string[] = []
  const record = (entry: string) => { events.push(entry); console.log(frame === surface ? '试运行' : '离线', entry) }
  page.on('console', message => {
    if (message.text().startsWith('河流测试 ')) record(message.text().slice('河流测试 '.length))
  })
  // Observe visible navigation and the real CSS events, without dispatching
  // any synthetic events, calling reader APIs, or assuming a timer duration.
  await page.evaluate(desktop => {
    window.addEventListener('message', e => {
      if (typeof e.data?.riverAnimation === 'string') console.info('河流测试 ' + e.data.riverAnimation)
    })
    const host = document.querySelector(desktop ? '.glx-workspace[data-active="true"]' : 'main') ?? document.body
    const current = () => desktop ? host.getAttribute('data-active-page')
      : document.querySelector('section[data-page]:not([hidden])')?.getAttribute('data-page')
    let last = current()
    new MutationObserver(() => {
      const now = current()
      if (now && now !== last) console.info('河流测试 ' + (last = now))
    }).observe(host, { attributes: true, subtree: true, attributeFilter: [desktop ? 'data-active-page' : 'hidden'] })
  }, frame === surface)
  async function watch() {
    await start.contentFrame().locator('#poster').evaluate(el => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) throw new Error('当前预览要求减少动态效果')
      if (!el.getAttribute('onclick')?.includes('getAnimations')) throw new Error('画面尚未载入强调动作')
      // Inspect the browser's actual animation after the element listener. In
      // hidden Electron windows the first paint can come after animationend.
      const observe = (event: Event) => {
        if (event.target !== el) return
        document.removeEventListener('click', observe)
        const run = el.getAnimations().find(item => 'animationName' in item)
        const send = (riverAnimation: string) => parent.postMessage({ riverAnimation }, '*')
        if (!run) return send('no animation / ' + getComputedStyle(el).animation)
        send('start')
        const duration = run.effect?.getTiming().duration
        void run.finished.then(() => send('finish ' + duration), () => send('canceled'))
      }
      document.addEventListener('click', observe)
    })
  }
  async function arrive(id: 'north' | 'south', animated = false) {
    const target = frame(page, id)
    await expect(target.contentFrame().locator('h1')).toHaveText(id === 'north' ? '北河' : '南河')
    await expect(target).toBeVisible()
    await click(target, 'button')
    await expect(start).toBeVisible()
    // Navigation and the finish receipt are separate messages from the same microtask.
    // Observe the actual start, completion duration and time before the destination appears.
    await expect.poll(() => events.filter(e => !e.startsWith('finish '))).toEqual([...(animated ? ['start'] : []), id, 'home'])
    if (animated) await expect.poll(() => events.find(e => e.startsWith('finish '))).toBe('finish 800')
    events.length = 0
  }
  await watch()
  const begin = await click(start, '#poster')
  await expect(frame(page, 'north')).toBeVisible()
  expect(Date.now() - begin).toBeGreaterThanOrEqual(750)
  await arrive('north', true)
  await watch()
  await drop(start, '#hill')
  await expect(start.contentFrame().locator('output')).toHaveText('落在山顶，请重试')
  await drop(start, '#river')
  await arrive('north', true)
  await click(frame(page, 'home', 'left'), 'button')
  await arrive('north')
  await click(frame(page, 'home', 'right'), 'button')
  await arrive('south')
}

test('从真实图片加动效并改源码，冷开后两处出口和拖放在试运行与离线读者中一致', async ({}, info) => {
  test.setTimeout(210_000)
  const fixture = filesFixture(info), name = '河流.glx'
  const web = join(fixture.directory, '看河流.html')
  await makeProject(join(fixture.workspace, name))
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openLiveCanvas(desktop, fixture.workspace, name)
    await click(surface(page, 'home'), '#poster')
    await change(page, () => jump(page).selectOption('north'))
    await change(page, () => panel(page).getByRole('button', { name: '添加强调' }).click())
    await setTime(page, '0.65')
    await editCss(page, /0?\.65s\b|650ms\b/, '0.72s')
    await expect(seconds(page)).toHaveValue('0.72')
    await setTime(page, '0.9')
    await change(page, () => action(page, '撤销').click())
    await click(surface(page, 'home'), '#poster')
    await expect(seconds(page)).toHaveValue('0.72')
    await click(surface(page, 'home', 'right'), 'button')
    const outlet = panel(page).getByLabel('出口 topic 跳转到')
    await expect(outlet).toHaveValue('north')
    await change(page, () => outlet.selectOption('south'))
    await save(page)
  })
  await withFiles({ ...fixture, profile: info.outputPath('fresh-profile') }, async desktop => {
    const { page, app } = desktop
    await openLiveCanvas(desktop, fixture.workspace, name)
    await click(surface(page, 'home'), '#poster')
    await expect(jump(page)).toHaveValue('north')
    await expect(seconds(page)).toHaveValue('0.72')
    await seconds(page).fill('0.8')
    await change(page, () => seconds(page).press('Control+s'))
    await expect(action(page, '已保存')).toBeVisible()
    await expect(seconds(page)).toHaveValue('0.8')
    await bar(page).getByRole('button', { name: /^(试运行|继续运行)$/ }).click()
    await expect(active(page)).toHaveAttribute('data-preview', 'true')
    await exercise(page, surface)
    await action(page, '返回编辑').click()
    await deliver(page, app, web)
    await editCss(page, /0?\.8s\b|800ms\b/, 'var(--pace)')
    await expect(panel(page)).toContainText('时长由源码控制')
    await expect(seconds(page)).toHaveCount(0)
    await expect(jump(page)).toHaveValue('north')
  })
  await offline(web, async page => {
    await expect(page.locator('nav, button, details')).toHaveCount(0)
    await exercise(page, reader)
  })
})

// Start with one pre-pause script. The second click rule is made in the panel,
// then edited as normal JavaScript and retargeted in the panel again.
test('手势旧稿与新稿共存，格式化和手工计分后仍能改目标、冷开和离线执行', async ({}, info) => {
  test.setTimeout(140_000)
  const files = filesFixture(info), name = '同页两条手势.glx'
  const file = join(files.workspace, name), web = info.outputPath('两条手势.html')
  await writeCanvas(file, [
    { id: 'home', title: '入口', source: '<!doctype html><meta charset="utf-8"><style>button{margin:70px;width:220px;height:90px}</style>' +
      '<body><button id="卡片">旧卡片</button><button id="new">新卡片</button>' + legacyGestureScript + '</body>' },
    { id: 'next', title: '北河', source: destination('北河') },
    { id: 'south', title: '南河', source: destination('南河') },
  ])
  const choose = async (page: Page, selector: string) => {
    await click(surface(page, 'home'), selector)
    const form = panel(page).getByRole('region', { name: '手势与条件' })
    const open = form.getByRole('button', { name: /手势与条件/ })
    await expect(open).toBeVisible()
    if (await open.getAttribute('aria-expanded') !== 'true') await open.click()
    return form
  }
  await withFiles(files, async desktop => {
    const { page } = desktop
    await openLiveCanvas(desktop, files.workspace, name)
    const form = await choose(page, '#new')
    await form.getByLabel('添加触发').selectOption('click')
    await form.getByLabel('目标页', { exact: true }).selectOption('next')
    await change(page, () => form.getByRole('button', { name: '应用手势' }).click())
    await action(page, '编辑本页').click()
    const editor = page.getByRole('region', { name: '原件编辑' })
    const code = editor.getByLabel('原件源码')
    const input = await code.inputValue()
    expect(input).toContain('guoling.previewClock')
    const start = input.indexOf('const element = document.querySelector("#new")')
    expect(start).toBeGreaterThan(0)
    const formatted = input.slice(0, start) + input.slice(start)
      .replace('const element =', 'const element /* 新卡片 */ =\n  ')
      .replace('await Promise.all([', 'console.info("A3-记分");\n        await Promise.all([')
      .replace('go("next", event)', "go(\n   /* 目的地 */ 'next', event)")
    await code.fill(formatted)
    await editor.getByRole('button', { name: '返回画布' }).click()
    await expect(editor).toHaveCount(0)
    const again = await choose(page, '#new')
    const target = again.getByLabel('目标页', { exact: true })
    await expect(target).toHaveValue('next')
    await target.selectOption('south')
    await change(page, () => again.getByRole('button', { name: '应用手势' }).click())
    await save(page)
  })
  const saved = modelToProjectData(await readGlxModel(file)).files['home.html']
  expect(saved).toContain('/* 目的地 */ "south"')
  expect(saved).toContain('console.info("A3-记分")')
  const play = async (page: Page, frame: typeof surface) => {
    let tally = 0
    page.on('console', msg => { if (msg.text() === 'A3-记分') tally++ })
    await click(frame(page, 'home'), '#卡片')
    await expect(frame(page, 'next').contentFrame().locator('h1')).toHaveText('北河')
    expect(tally).toBe(0)
    await click(frame(page, 'next'), 'button')
    await click(frame(page, 'home'), '#new')
    await expect(frame(page, 'south').contentFrame().locator('h1')).toHaveText('南河')
    await expect.poll(() => tally).toBe(1)
  }
  await withFiles({ ...files, profile: info.outputPath('reopen') }, async desktop => {
    const { page, app } = desktop
    await openLiveCanvas(desktop, files.workspace, name)
    await expect((await choose(page, '#卡片')).getByLabel('目标页', { exact: true })).toHaveValue('next')
    await expect((await choose(page, '#new')).getByLabel('目标页', { exact: true })).toHaveValue('south')
    await bar(page).getByRole('button', { name: /^(试运行|继续运行)$/ }).click()
    await expect(active(page)).toHaveAttribute('data-preview', 'true')
    await play(page, surface)
    await action(page, '返回编辑').click()
    await deliver(page, app, web)
  })
  await offline(web, page => play(page, reader))
})

test('D1 编排树只改委托的计分分支，冷开和断网读者每次点按只计一次', async ({}, info) => {
  test.setTimeout(180_000)
  const files = filesFixture(info), name = '委托投票.glx'
  const file = join(files.workspace, name), web = info.outputPath('委托投票.html')
  const source = `<!doctype html><meta charset="utf-8"><style>button {margin:80px;padding:36px}</style>
    <main id="choices"><button id="vote" aria-label="投票"><span>确认选择</span></button></main>
    <script>let score = 0
    document.querySelector('#choices').addEventListener('click', event => {
      if (!event.target.closest('#vote')) return
      score++
      console.info('D1-计分', score)
      if (score >= 1) window.reader.go(/* 达标 */ 'north')
      else window.reader.go('retry')
    })</script>`
  await writeCanvas(file, [
    { id:'home', title:'入口', source },
    { id:'north', title:'北河', source:destination('北河') },
    { id:'south', title:'南河', source:destination('南河') },
    { id:'retry', title:'重试', source:destination('重试') },
  ])
  await withFiles(files, async desktop => {
    const { page } = desktop
    await openLiveCanvas(desktop, files.workspace, name)
    await page.getByRole('button', { name:'编排树', exact:true }).click()
    const graph = page.locator('.glx-flow')
    const line = graph.locator('.glx-flow-route[data-from="home"][data-to="north"]')
    await line.locator('.glx-flow-trigger').click()
    await expect(line.locator('[data-end="from"]')).toHaveAttribute('data-handle','false')
    await expect(line.locator('[data-end="to"]')).toHaveAttribute('data-handle','true')
    await expect(graph.getByRole('button', { name:'删除连接' })).toHaveCount(0)
    await expect(graph.getByLabel('触发对象').locator('option:checked')).toHaveText('投票')
    await expect(graph.getByLabel('条件阈值')).toHaveValue('1')
    await graph.getByLabel('目标页', { exact:true }).selectOption('south')
    await change(page, () => graph.getByRole('button', { name:'应用修改' }).click())
    await expect(graph.locator('.glx-flow-route[data-from="home"][data-to="south"]')).toHaveCount(1)
    await graph.getByRole('button', { name:'返回画布', exact:true }).click()
    await save(page)
  })
  const saved = modelToProjectData(await readGlxModel(file)).files['home.html']
  expect(saved).toBe(source.replace("'north'", '"south"'))
  const play = async (page: Page, frame: typeof surface) => {
    const scores: string[] = []
    page.on('console', message => { if (message.text().startsWith('D1-计分')) scores.push(message.text()) })
    await click(frame(page,'home'), '#vote span')
    await expect(frame(page,'south').contentFrame().locator('h1')).toHaveText('南河')
    expect(scores).toEqual(['D1-计分 1'])
  }
  await withFiles({ ...files, profile:info.outputPath('reopen-vote') }, async desktop => {
    const { page, app } = desktop
    await openLiveCanvas(desktop, files.workspace, name)
    await bar(page).getByRole('button', { name:/^(试运行|继续运行)$/ }).click()
    await expect(active(page)).toHaveAttribute('data-preview','true')
    await play(page, surface)
    await action(page, '返回编辑').click()
    await deliver(page, app, web)
  })
  await offline(web, page => play(page,reader))
})
