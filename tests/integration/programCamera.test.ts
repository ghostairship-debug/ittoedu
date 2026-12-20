// @vitest-environment node
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { domAuthoringFactorySource } from '../../src/components/web/authoringDom'
import { mountProgramCamera } from '../../src/components/web/programCamera'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { programCameraEdits, programCameraOrder } from '../../src/renderer/course/programCameras'
import type { ComponentAuthorSpot } from '../../src/shared/contracts/component-platform/runtime'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

it('visits repeated talk stops by saved destination, keeps manual input and restores the original scroll', async () => {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined) })
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent('<!doctype html><h1>开场</h1><input><div style="height:1400px"></div>' +
      '<div style="height:100px;overflow:hidden"><aside><h2 id="b">选场</h2></aside></div>' +
      '<h2>同名</h2><h2>同名</h2><button onclick="document.body.remove()">开场</button>')
    await page.locator('input').fill('3')
    const controls = await page.evaluateHandle(source => {
      const mount: typeof mountProgramCamera = (0, eval)('(' + source + ')')
      let cameras = false
      const session = mount(document.body, () => cameras ? [{ kind: 'overview', title: '全景', zoom: 1, id: 'wide' }] : undefined, () => undefined, undefined, () => [
        { id: 'heading:开场', title: '开场' }, { id: 'id:b', title: '开场' },
        { id: 'heading:开场', title: '回到开场' }, { id: 'heading:同名', title: '选场' },
        { id: 'heading:开场', title: '原同名站', unresolved: true },
      ])
      window.scrollTo(0, 400)
      return { addCamera() { cameras = true; session.refresh() } }
    }, mountProgramCamera.toString())
    const next = page.getByRole('button', { name: '下一个讲解位置' })
    const choice = page.getByLabel('选择讲解位置')
    const active = () => page.locator('h1,h2').evaluateAll(nodes => nodes.filter(n => getComputedStyle(n).outlineStyle === 'solid').map(n => n.textContent))
    await page.getByRole('button', { name: '展开或收起讲解' }).click()
    await next.click()
    await expect.poll(active).toEqual(['开场'])
    await next.click()
    await expect.poll(active).toEqual(['选场'])
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(400)
    // An enclosing branch can disappear without resizing the document or touching its heading.
    const branch = page.locator('aside')
    const hint = page.locator('[data-program-camera] [role="status"]')
    await branch.evaluate(el => { el.setAttribute('hidden', ''); el.style.display = 'none' })
    await expect.poll(active).toEqual([])
    expect(await hint.textContent()).toContain('找不到唯一')
    expect(await choice.inputValue()).toBe('id:b')
    await branch.evaluate(el => { el.removeAttribute('hidden'); el.style.removeProperty('display') })
    await expect.poll(active).toEqual(['选场'])
    expect(await hint.textContent()).toBe('')
    expect(await choice.inputValue()).toBe('id:b')
    await next.click()
    await expect.poll(active).toEqual(['开场'])
    expect(await choice.evaluate(el => (el as HTMLSelectElement).selectedIndex)).toBe(3)
    await next.click()
    await page.getByText('当前画面找不到唯一的讲解位置').waitFor()
    expect(await active()).toEqual([])
    await next.click()
    expect(await choice.evaluate(el => (el as HTMLSelectElement).selectedIndex)).toBe(5)
    expect(await hint.textContent()).toContain('找不到唯一')
    expect(await active()).toEqual([])
    await page.getByRole('button', { name: '退出讲解' }).click()
    expect(await page.evaluate(() => scrollY)).toBe(400)
    expect(await page.locator('input').inputValue()).toBe('3')
    await controls.evaluate(owner => owner.addCamera())
    await page.getByRole('button', { name: '展开或收起镜头' }).click()
    expect(await page.locator('[data-program-camera]').count()).toBe(1)
    await choice.selectOption('wide')
    expect(await choice.inputValue()).toBe('wide')
    await choice.selectOption('id:b')
    await expect.poll(active).toEqual(['选场'])
    await next.click()
    await expect.poll(active).toEqual(['开场'])
  } finally { await browser.close() }
}, 15000)

it('hands off a talk to a peer without falling back to a same-id local heading or changing the trial', async () => {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined) })
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent('<main><section><h1 id="start">开始</h1></section></main>' +
      '<aside><article><div><h2 id="start">开始</h2></div><input value="4"></article></aside>')
    const bridge = await page.evaluateHandle(source => {
      const mount: typeof mountProgramCamera = (0, eval)('(' + source + ')')
      const mark = { id: 'id:start', title: '开始' }
      let peer: ReturnType<typeof mount> | undefined
      const owner = mount(document.querySelector('section')!, () => [], () => undefined, undefined,
        () => [mark, { ...mark, instanceId: 'peer' }, mark], index => {
          if (index === null) peer?.follow(null)
          else if (!peer) owner.result(index, false)
          else peer.follow(mark.id, visible => owner.result(index, visible))
        })
      return { connect() { peer = mount(document.querySelector('article')!, () => [], () => undefined) } }
    }, mountProgramCamera.toString())
    const active = () => page.locator('h1,h2').evaluateAll(nodes => nodes.filter(n => getComputedStyle(n).outlineStyle === 'solid').map(n => n.tagName))
    const next = page.getByRole('button', { name: '下一个讲解位置' })
    const hint = page.locator('[data-program-camera] [role="status"]')
    await page.getByRole('button', { name: '展开或收起讲解' }).click()
    await next.click()
    await expect.poll(active).toEqual(['H1'])
    await next.click()
    await expect.poll(active).toEqual([])
    expect(await hint.textContent()).toContain('无法定位')
    await next.click()
    await bridge.evaluate(b => b.connect())
    await page.getByRole('button', { name: '上一个讲解位置' }).click()
    await expect.poll(active).toEqual(['H2'])
    const branch = page.locator('article div')
    await branch.evaluate(el => el.setAttribute('hidden', ''))
    await expect.poll(() => hint.textContent()).toContain('无法定位')
    await branch.evaluate(el => el.removeAttribute('hidden'))
    await expect.poll(() => hint.textContent()).toBe('')
    await expect.poll(active).toEqual(['H2'])
    await next.click()
    await expect.poll(active).toEqual(['H1'])
    expect(await page.locator('input').inputValue()).toBe('4')
  } finally { await browser.close() }
}, 15000)

it('plays heading, live shot and return in one talk without changing standalone camera order', async () => {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined) })
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 980, height: 640 } })
    await page.setContent('<!doctype html><h1>开场</h1><div style="height:800px"></div><input value="6"><div style="height:1100px"></div>')
    const controls = await page.evaluateHandle(source => {
      const mount: typeof mountProgramCamera = (0, eval)('(' + source + ')')
      const heading = { id: 'heading:开场', title: '开场' }, recap = { ...heading, title: '返回' }
      const shot = { id: 'close', title: '近景', kind: 'camera' as const }
      const overview = { id: 'wide', title: '近景', kind: 'overview' as const, zoom: 1 as const }
      const close = { id: 'close', title: '输入框', kind: 'follow' as const, zoom: 2, authorKey: 'quantity' }
      let frames = [overview, close], marks = [heading, recap]
      let actual: string | null = null
      const session = mount(document.body, () => frames, key => key === 'quantity' ? document.querySelector('input')! : undefined,
        undefined, () => marks, undefined, undefined, id => { actual = id })
      return {
        mix() { marks = [heading, shot, recap]; session.refresh() },
        remove() { frames = [overview]; session.refresh() },
        read() { return { actual, scale: getComputedStyle(document.body).scale, y: scrollY,
          heading: getComputedStyle(document.querySelector('h1')!).outlineStyle === 'solid' } },
      }
    }, mountProgramCamera.toString())
    const state = () => controls.evaluate(c => c.read())
    const next = page.getByRole('button', { name: '下一个讲解位置' })
    const back = page.getByRole('button', { name: '上一个讲解位置' })
    const toggle = page.getByRole('button', { name: '展开或收起镜头' })
    const exit = page.getByRole('button', { name: '退出镜头' })
    const choice = page.getByLabel('选择讲解位置')
    const message = page.locator('[data-program-camera] [role="status"]')
    const selected = () => choice.evaluate(el => (el as HTMLSelectElement).selectedOptions[0].text)
    await page.evaluate(() => window.scrollTo(0, 490))
    await toggle.click()
    await next.click()
    expect((await state()).actual).toBe('wide')
    await exit.click()
    await controls.evaluate(c => c.mix())
    await toggle.click()
    await next.click()
    await expect.poll(state).toMatchObject({ actual: null, heading: true })
    expect(await page.locator('h1').evaluate(el => {
      const bounds = el.getBoundingClientRect()
      return bounds.top >= 0 && bounds.bottom <= innerHeight
    })).toBe(true)
    await next.click()
    await expect.poll(state).toMatchObject({ actual: 'close', heading: false, scale: '2', y: 490 })
    expect(await selected()).toBe('2 · 镜头 · 输入框')
    await page.locator('input').fill('8')
    await next.click()
    expect(await selected()).toBe('3 · 返回')
    await expect.poll(state).toMatchObject({ actual: null, heading: true })
    await back.click()
    await expect.poll(state).toMatchObject({ actual: 'close', heading: false })
    await page.locator('input').evaluate(el => el.setAttribute('hidden', ''))
    await expect.poll(() => message.textContent()).toContain('找不到唯一的跟随对象')
    expect((await state()).actual).toBeNull()
    await page.locator('input').evaluate(el => el.removeAttribute('hidden'))
    await expect.poll(state).toMatchObject({ actual: 'close', scale: '2' })
    await controls.evaluate(c => c.remove())
    expect(await message.textContent()).toContain('原镜头已无法定位')
    expect(await state()).toMatchObject({ actual: null, heading: false, scale: 'none' })
    await next.click()
    expect(await selected()).toBe('3 · 返回')
    await exit.click()
    expect(await state()).toEqual({ actual: null, heading: false, scale: 'none', y: 490 })
    expect(await page.locator('input').inputValue()).toBe('8')
  } finally { await browser.close() }
}, 15000)

it('keeps phone controls reachable after scrolling and resumes a paused shot only in the same program', async () => {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined) })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>body{margin:0;height:200vh}button{position:absolute;right:30px;top:885px;height:44px}</style>' +
      '<button onclick="this.textContent=\'已换摆\'">换摆</button>')
    const camera = await page.evaluateHandle(source => {
      const mount: typeof mountProgramCamera = (0, eval)('(' + source + ')')
      const shots = [{ id: 'near', kind: 'follow', title: '近景', authorKey: 'item', zoom: 2 }] as const
      let playing = true, enabled = true
      const displayed: Array<string | null> = []
      const start = () => mount(document.body, () => enabled ? shots : undefined,
        () => document.querySelector('button') ?? undefined, () => playing, undefined, undefined, undefined,
        id => displayed.push(id))
      let session = start()
      return {
        takeChanges() { return displayed.splice(0) },
        play(value: boolean) { playing = value; session.refresh() },
        visit(id: string) { return session.visit(id) },
        setShot(value: boolean) { enabled = value; session.refresh() },
        replay() { session.dispose(); session = start() },
      }
    }, mountProgramCamera.toString())
    const target = page.locator('body button')
    const toggle = page.getByRole('button', { name: '展开或收起镜头' })
    await toggle.waitFor()
    await page.evaluate(() => window.scrollTo(0, 500))
    const covered = () => target.evaluate(async el => {
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      const rect = el.getBoundingClientRect()
      const camera = document.querySelector('[data-program-camera]')!.getBoundingClientRect()
      return rect.left < camera.right && rect.right > camera.left && rect.top < camera.bottom && rect.bottom > camera.top
    })
    expect(await covered()).toBe(false)
    await target.tap()
    expect(await target.innerText()).toBe('已换摆')
    const next = page.getByRole('button', { name: '下一个镜头' })
    const choice = page.locator('[data-program-camera] select')
    const center = () => target.evaluate(el => { const b = el.getBoundingClientRect(); return b.x + b.width / 2 })
    const original = await center()
    await toggle.tap()
    await next.tap()
    await expect.poll(center).toBeCloseTo(195, 0)
    await camera.evaluate(owner => owner.play(false))
    expect(await page.locator('[data-program-camera]').count()).toBe(0)
    expect(await center()).toBeCloseTo(original, 0)
    expect(await page.evaluate(() => window.scrollY)).toBe(500)
    await camera.evaluate(owner => owner.play(true))
    expect(await choice.inputValue()).toBe('near')
    await expect.poll(center).toBeCloseTo(195, 0)
    await toggle.tap()
    await page.getByRole('button', { name: '退出镜头' }).tap()
    expect(await covered()).toBe(false)
    expect(await page.evaluate(() => window.scrollY)).toBe(500)
    await camera.evaluate(owner => { owner.play(false); owner.play(true) })
    expect(await choice.inputValue()).toBe('')
    await toggle.tap()
    await next.tap()
    await camera.evaluate(owner => { owner.play(false); owner.setShot(false); owner.setShot(true); owner.play(true) })
    expect(await choice.inputValue()).toBe('')
    await toggle.tap()
    await next.tap()
    await camera.evaluate(owner => owner.replay())
    expect(await choice.inputValue()).toBe('')
    await camera.evaluate(owner => owner.takeChanges())
    // An explicit directory trial uses this instance's saved id. It must not
    // move the editor or choose a similarly named shot from another program.
    await camera.evaluate(owner => owner.play(false))
    expect(await camera.evaluate(owner => owner.visit('near'))).toBe(true)
    expect(await center()).toBeCloseTo(original, 0)
    await camera.evaluate(owner => owner.play(true))
    expect(await choice.inputValue()).toBe('near')
    expect(await camera.evaluate(owner => owner.visit('missing'))).toBe(false)
    expect(await choice.inputValue()).toBe('near')
    await expect.poll(center).toBeCloseTo(195, 0)
    // A shot requested outside the toolbar must explain a missing target
    // even when the user has not expanded the in-program controls.
    await target.evaluate(button => { button.setAttribute('hidden', '') })
    const warning = page.locator('[data-program-camera] [role="status"]')
    await warning.waitFor({ state: 'visible', timeout: 2200 })
    expect(await warning.textContent()).toContain('找不到唯一的跟随对象')
    expect(await toggle.getAttribute('aria-expanded')).toBe('false')
    await target.evaluate(button => { button.removeAttribute('hidden') })
    await warning.waitFor({ state: 'hidden', timeout: 2200 })
    await expect.poll(center).toBeCloseTo(195, 0)
    await camera.evaluate(owner => owner.play(false))
    expect(await center()).toBeCloseTo(original, 0)
    expect(await target.innerText()).toBe('已换摆')
    // The camera id remains selected while its target disappears. Only
    // actual presentations, including a return to overview, are reported.
    expect(await camera.evaluate(owner => owner.takeChanges())).toEqual(['near', null, 'near', null])
  } finally { await browser.close() }
}, 15000)

it('stores fixed and tracked stops in GLX and resolves only the moved object during playback', async () => {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined) })
  try {
    await loadBuiltinComponentSource('guoling.html-program')
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    const project = createBlankProgramProject(), id = project.rootIds[0]
    const html = '<!doctype html><style>body{margin:0;height:100vh;overflow:hidden}button{position:absolute;left:20%;top:40%}</style>' +
      '<input id="shared"><button id="target" onclick="this.dataset.count=Number(this.dataset.count||0)+1">Keep</button>'
    project.instances[id].data = { html }
    const host = await createV10StoreHost(project)
    const { bridge, first } = host
    const content = () => host.model().project
    try {
      await page.setContent(html)
      const spot: ComponentAuthorSpot = await page.evaluate(({ source, id }) => {
        const create = (0, eval)(source)
        const dom = create(document.documentElement, { records: () => ({}) })
        const node = document.getElementById('target')!.firstChild!
        const { authorKey, record, bindingStatus } = dom.describe(node)
        const range = document.createRange()
        range.selectNodeContents(node)
        const { x, y, width, height } = range.getBoundingClientRect()
        dom.dispose()
        return { id: 'text', instanceId: id, mountGeneration: 1, authorKey, bindingStatus,
          kind: 'text' as const, binding: record.binding, scope: record.scope, initialValue: node.textContent,
          localBounds: { width, height, transform: [1, 0, 0, 1, x, y] as [number, number, number, number, number, number] } }
      }, { source: domAuthoringFactorySource(), id })
      await bridge.edit(programCameraEdits(content(), id, 'overview'))
      await bridge.edit(programCameraEdits(content(), id, 'fixed', spot, { width: 800, height: 600 }))
      await bridge.edit(programCameraEdits(content(), id, 'follow', spot))
      expect(first.read().undoDepth).toBe(3)
      const stops = content().instances[id].authoring!.programCameras!
      await bridge.edit([programCameraOrder(id, [stops[0], stops[2], stops[1]])])
      await bridge.undo(first.documentId)
      expect(content().instances[id].authoring!.programCameras).toEqual(stops)
      await bridge.redo(first.documentId)
      await bridge.edit([{ type: 'authoring.set', instanceId: id, path: ['records', spot.authorKey!, 'overrides', 'geometry'],
        value: { control: true, translateX: 70 } }])
      await bridge.save(false, undefined, first.documentId)
      await bridge.close(first.documentId)
      const { model } = await host.api.open('saved.glx')
      if (model.kind !== 'course-v10') throw Error('Expected saved GLX')
      const instance = model.project.instances[id]
      expect(instance.data).toEqual({ html })
      await page.setContent(html)
      await page.evaluate(({ source, camera, authoring }) => {
        const create = (0, eval)(source), mount = (0, eval)('(' + camera + ')')
        const dom = create(document.documentElement, { records: () => authoring.records })
        mount(document.body, () => authoring.programCameras, dom.boundTarget)
      }, { source: domAuthoringFactorySource(), camera: mountProgramCamera.toString(), authoring: instance.authoring! })
      await page.locator('#shared').fill('retained')
      const button = page.locator('#target')
      const center = () => button.evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element.firstChild!)
        const rect = range.getBoundingClientRect()
        return rect.x + rect.width / 2
      })
      const start = await center()
      await page.getByRole('button', { name: '展开或收起镜头' }).click()
      const next = page.getByRole('button', { name: '下一个镜头' })
      await next.click()
      expect(await center()).toBeCloseTo(start, 0)
      await next.click()
      expect(await center()).toBeCloseTo(400, 0)
      expect(await button.getAttribute('data-count')).toBeNull()
      await button.click()
      await next.click()
      expect(await center()).toBeCloseTo(540, 0)
      await page.getByRole('button', { name: '上一个镜头' }).click()
      await page.setViewportSize({ width: 460, height: 600 })
      await expect.poll(center).toBeCloseTo(230, 0)
      expect(await button.getAttribute('data-count')).toBe('1')
      expect(await page.locator('#shared').inputValue()).toBe('retained')
      await button.evaluate(node => node.remove())
      await page.getByText('当前画面找不到唯一的跟随对象', { exact: false }).waitFor({ timeout: 2000 })
      expect(await page.evaluate(() => document.body.getAnimations().length)).toBe(0)
    } finally { bridge.dispose() }
  } finally { await browser.close() }
}, 20000)
