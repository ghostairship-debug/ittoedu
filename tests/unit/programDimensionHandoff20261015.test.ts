// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import type { Page } from 'playwright'
import type { ProjectEditInput } from '../../src/core/v2/projectEdit'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

type Operations = ProjectEditInput['operations']
type Frame = { x: number; y: number; w: number; h: number; z: number }
const heading = '<!doctype html><style>body,h1{margin:0}h1{height:165px}</style><h1>保持在实验上方</h1>'
const nextPaint = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
const responsive = () => readFile('tests/fixtures/contentLocalRegion20261019.html', 'utf8')
const box = ({ x, y, w, h }: Frame) => ({ x, y, width: w, height: h })
const place = (id: string, frame: Frame, path = id + '.html') =>
  ({ op: 'block.place' as const, block: { id, pageId: 'start', path, frame } })

async function layout() {
  const f = await htmlGlxFixture(heading)
  const { documentId } = await f.desktop()
  const session = f.host.registry.get(documentId)
  const edit = await f.edit(documentId)
  const revision = () => session.readIdentity().revision
  const write = async (path: string, content: string) => {
    expect(await edit('file.write', { path, content, mode: 'create' })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  }
  async function apply(operations: Operations) {
    const input = { operationId: randomUUID(), expectedRevision: revision(), operations }
    const result = await f.host.tools.execute(f.runId, randomUUID(), { name: 'project.edit', input })
    expect(result).toMatchObject({ kind: 'read', data: { status: 'applied', revision: input.expectedRevision + 1 } })
    if (result.kind !== 'read') throw new Error('Expected a project.edit receipt')
    return result.data
  }
  async function open() {
    const project = await f.reopen(documentId)
    expect(project.files[project.manifest.entry]).toBe(heading)
    const page = await f.offline(project)
    await page.setViewportSize({ width: 1280, height: 720 })
    return { project, page }
  }
  return { edit, write, apply, session, revision, open }
}

it('preserves a manually moved and resized block through a later source patch, cold open and scaled playback', async () => {
  const { edit, write, apply, session, revision, open } = await layout()
  const path = 'experiment.html'
  const source = (await responsive()).replace('</body>', `<template id="data"><span>记录</span></template>
    <script>document.body.dataset.label=document.querySelector('#data').content.textContent</script></body>`)
  await write(path, source)
  const file = await edit('file.read', { path })
  if (file.kind !== 'read') throw new Error('Missing experiment')
  const { version } = file.data as { version: string }
  const original = { x: 300, y: 180, w: 800, h: 450, z: 1 }
  await apply([place('experiment', original)])
  const frame = { x: 71, y: 210, w: 640, h: 360, z: 1 }
  const before = session.read()
  await applyProjectEditToSession(session, { operationId: randomUUID(), expectedRevision: revision(), operations: [
    { op: 'block.move', blockId: 'experiment', x: frame.x, y: frame.y },
    { op: 'block.resize', blockId: 'experiment', w: frame.w, h: frame.h },
  ] }, { actor: 'human' })
  expect(session.read().undoDepth).toBe(before.undoDepth + 1)
  const canvas = { blocks: [{ id: 'experiment', path, frame }] }
  expect(await edit('file.read', { section: 'canvas' })).toMatchObject({ kind: 'read', data: { content: canvas } })
  expect(await edit('file.patch', { path, oldText: '等待运行', newText: '请运行实验', expectedVersion: version }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(modelToProjectData(session.read().model).canvas).toMatchObject(canvas)
  const { project, page } = await open()
  expect(project.files[path]).toBe(source.replace('等待运行', '请运行实验'))
  expect(project.canvas).toMatchObject(canvas)
  expect(await page.frameLocator('[data-page=start] > iframe').locator('h1').boundingBox()).toMatchObject({ y: 0, height: 165 })
  const experiment = page.frameLocator('[data-block=experiment] iframe')
  expect(await experiment.locator('#stage').boundingBox()).toEqual(box(frame))
  expect(await experiment.locator('#vw').boundingBox()).toMatchObject({ width: 320, height: 72 })
  expect(await experiment.locator('body').getAttribute('data-label')).toBe('记录')
  const feedback = experiment.locator('#feedback')
  expect(await feedback.textContent()).toBe('请运行实验')
  await page.setViewportSize({ width: 960, height: 540 })
  await nextPaint(page)
  expect(await experiment.locator('#stage').boundingBox()).toMatchObject({ width: 480, height: 270 })
  await experiment.getByRole('button', { name: '运行' }).click()
  expect(await feedback.textContent()).toBe('运行完成，反馈可见')
  expect(await feedback.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { width: innerWidth, height: innerHeight, visible: r.bottom <= innerHeight && r.top >= 0 }
  })).toEqual({ width: 640, height: 360, visible: true })
}, 30_000)

it('preserves an explicitly sized stage and its authored clipping beside the existing heading', async () => {
  const { write, apply, open } = await layout()
  const original = await readFile('tests/fixtures/programDimensionHandoff20261015.html', 'utf8')
  const source = '<!doctype html><style>html,body{margin:0;overflow:hidden}</style>' + original +
    `<script>document.getElementById('clue').onclick=()=>document.getElementById('result').textContent='发现水印'</script>`
  await write('harbor.html', source)
  const frame = { x: 56, y: 170, w: 1168, h: 490, z: 1 }
  expect(await apply([place('harbor', frame)])).toMatchObject({ overlaps: [], outOfBounds: [] })
  const { project, page } = await open()
  expect(project.files['harbor.html']).toBe(source)
  const harbor = page.frameLocator('[data-block=harbor] iframe')
  const stage = harbor.locator('#harbor')
  expect(await stage.boundingBox()).toEqual(box(frame))
  expect(await stage.getAttribute('data-ready')).toBe('true')
  expect(await stage.evaluate(el => ({
    clipped: getComputedStyle(el).overflow, shell: getComputedStyle(document.documentElement).overflow,
    right: el.contains(document.elementFromPoint(innerWidth - 8, innerHeight - 8)),
  }))).toEqual({ clipped: 'hidden', shell: 'hidden', right: true })
  await harbor.locator('#clue').click()
  expect(await harbor.locator('#result').textContent()).toBe('发现水印')
  await page.mouse.wheel(120, 120)
  await stage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await stage.evaluate(() => [scrollX, scrollY])).toEqual([0, 0])
}, 30_000)

it('resolves fixed margins, centering, viewport CSS and media rules against the allocated original in each named state', async () => {
  const { write, apply, open } = await layout()
  const fixed = '<!doctype html><style>body{margin:0;display:flow-root}#stage{width:480px;height:280px;margin:20px 0 0 30px}</style><section id="stage">固定页面</section>'
  const shared = `<!doctype html><style>body{margin:0}#scene{width:480px;height:100vh;margin:0 auto}
    @media(max-width:1000px){#scene{width:600px}}</style>
    <style media="(max-width:1000px)">#scene{font-size:50px}</style>
    <main id="scene">局部视口</main><button style="position:fixed;left:5px;top:5px" onclick="this.textContent=innerWidth">查看宽度</button>`
  await write('fixed.html', fixed)
  await write('shared.html', shared)
  await apply([
    place('fixed', { x: 14, y: 180, w: 510, h: 300, z: 1 }),
    place('small', { x: 600, y: 190, w: 640, h: 360, z: 2 }, 'shared.html'),
    place('large', { x: 40, y: 170, w: 1200, h: 400, z: 3 }, 'shared.html'),
    { op: 'state.add', state: { id: 'compare', name: '并排', pageId: 'start', initial: true, visibleBlockIds: ['fixed', 'small'] } },
    { op: 'state.add', state: { id: 'full', name: '通栏', pageId: 'start', visibleBlockIds: ['large'] } },
  ])
  const { page } = await open()
  const block = (id: string) => page.locator('[data-block=' + id + ']')
  const view = (id: string) => block(id).locator('iframe').contentFrame()
  const innerBox = (id: string, selector: string) => view(id).locator(selector).evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return { x, y, width, height, font: getComputedStyle(el).fontSize }
  })
  expect(await innerBox('fixed', '#stage')).toMatchObject({ x: 30, y: 20, width: 480, height: 280 })
  expect(await innerBox('small', '#scene')).toEqual({ x: 20, y: 0, width: 600, height: 360, font: '50px' })
  expect(await block('large').isVisible()).toBe(false)
  await view('small').getByRole('button').click()
  expect(await view('small').locator('button').textContent()).toBe('640')
  await page.locator('#states summary').click()
  await page.getByRole('button', { name: '通栏' }).click()
  expect(await block('small').isVisible()).toBe(false)
  expect(await block('fixed').isVisible()).toBe(false)
  expect(await innerBox('large', '#scene')).toMatchObject({ x: 360, y: 0, width: 480, height: 400, font: '16px' })
  await view('large').getByRole('button').click()
  expect(await view('large').locator('button').textContent()).toBe('1200')
}, 30_000)

async function pixel(page: Page, x: number, y: number) {
  const image = await page.screenshot({ clip: { x, y, width: 1, height: 1 } })
  return sharp(image).removeAlpha().raw().toBuffer().then(bytes => [...bytes])
}

it('reports actual overlap and overflow, keeps both positions and clips the upper layer to the page at playback', async () => {
  const { write, apply, open } = await layout()
  const panel = (color: string) => `<!doctype html><style>body{margin:0}button{position:fixed;inset:0;width:100%;height:100%;padding:0;border:0;background:${color}}</style>
    <button onclick="this.dataset.hit='yes'"></button>`
  await write('neighbor.html', panel('#243d48'))
  await write('wide.html', panel('#e7b66a'))
  const neighbor = { x: 10, y: 20, w: 300, h: 100, z: 1 }
  const wide = { x: 100, y: 50, w: 1250, h: 690, z: 2 }
  await apply([place('neighbor', neighbor)])
  expect(await apply([place('wide', wide)])).toMatchObject({
    overlaps: [{ pageId: 'start', blockId: 'wide', otherBlockId: 'neighbor', rect: { x: 100, y: 50, w: 210, h: 70 }, area: 14700 }],
    outOfBounds: [{ pageId: 'start', blockId: 'wide', left: 0, top: 0, right: 70, bottom: 20 }],
  })
  const { project, page } = await open()
  expect(project.canvas.blocks).toMatchObject([{ id: 'neighbor', frame: neighbor }, { id: 'wide', frame: wide }])
  await page.setViewportSize({ width: 1440, height: 720 })
  await nextPaint(page)
  expect(await page.locator('[data-page=start]').boundingBox()).toEqual({ x: 80, y: 0, width: 1280, height: 720 })
  expect(await pixel(page, 140, 80)).toEqual([36, 61, 72])
  expect(await pixel(page, 280, 80)).toEqual([231, 182, 106])
  expect(await pixel(page, 1390, 80)).toEqual([255, 255, 255])
  const hit = (id: string) => page.frameLocator('[data-block=' + id + '] iframe').locator('button').getAttribute('data-hit')
  await page.mouse.click(1390, 80)
  expect(await hit('wide')).toBeNull()
  await page.mouse.click(280, 80)
  expect(await hit('wide')).toBe('yes')
  expect(await hit('neighbor')).toBeNull()
  await page.mouse.click(140, 80)
  expect(await hit('neighbor')).toBe('yes')
}, 30_000)

it('keeps authored absolute positions and clipping for the seven frozen classroom pages after GLX handoff', async () => {
  type Sample = { id?: string; selector?: string; html: string; frame: { width: number; height: number; transform: number[] } }
  const samples: Record<string, Sample> = JSON.parse(await readFile('tests/fixtures/programPlacement20261016.inputs.json', 'utf8'))
  const names = ['evidence', 'advice', 'route', 'run2-sim', 'run2-evidence', 'run2-design', 'run2-proposal']
  const slides = names.map(name => '<!doctype html><style>html,body{margin:0;overflow:hidden}</style>' + samples[name].html)
  const f = await htmlGlxFixture(slides[0])
  const project = await f.reopen((await f.workflow({ slides })).documentId)
  expect(project.deck.pages.map(p => project.files[p.path])).toEqual(slides)
  const page = await f.offline(project)
  await page.setViewportSize({ width: 1280, height: 800 })
  await nextPaint(page)
  for (const [index, name] of names.entries()) {
    const { id, selector, frame: { width, height, transform } } = samples[name]
    const section = page.locator('[data-page]:not([hidden])')
    expect(await section.getAttribute('data-page')).toBe(project.deck.pages[index].id)
    const view = section.locator('iframe').contentFrame()
    const actual = await view.locator(selector ?? '#' + id).evaluate(el => {
      const { x, y, width, height, right, bottom } = el.getBoundingClientRect()
      return {
        x, y, width, height, overflow: getComputedStyle(document.documentElement).overflow,
        rightEdge: el.contains(document.elementFromPoint(right - 30, bottom - 20)),
        viewport: [innerWidth, innerHeight],
      }
    })
    expect(actual, name).toEqual({
      x: transform[4], y: transform[5], width, height, overflow: 'hidden', rightEdge: true, viewport: [1280, 720],
    })
    if (name === 'route') {
      const first = view.locator('button[data-go="0"]')
      await first.click()
      expect(await first.evaluate(el => el === document.activeElement)).toBe(true)
    }
    if (index + 1 < names.length) await page.locator('#next').click()
  }
}, 30_000)
