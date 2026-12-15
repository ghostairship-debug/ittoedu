import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import { bounds, center, docState, drag, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const markers = [
  { key: 'moon', name: '月亮', title: '月亮｜雾上的灯' },
  { key: 'ship', name: '客船', title: '客船｜窗里的夜' },
  { key: 'bollard', name: '系缆桩', title: '系缆桩｜近岸的红' },
] as const
const replacement = '橙月'
const selectors = {
  image: '.art img', title: 'h1', moon: '[data-key="moon"]', number: '[data-key="moon"] [aria-hidden]',
  label: '[data-key="moon"] .tip', ship: '[data-key="ship"]', bollard: '[data-key="bollard"]',
  progress: '#progressText', note: '#noteTitle', reset: '#reset',
}
type Boxes = Awaited<ReturnType<typeof bounds>>
function displacement(start: Boxes, next: Boxes, dx: number, dy: number) {
  return Math.max(...Object.keys(selectors).map(key => {
    const a = center(start[key]!), b = center(next[key]!)
    const moving = ['moon', 'number', 'label'].includes(key)
    return Math.max(Math.abs(b.x - a.x - (moving ? dx : 0)), Math.abs(b.y - a.y - (moving ? dy : 0)))
  }))
}

test('locate, rename and drag a harbor marker through real GLX layers, history and a cold open', async ({}, info) => {
  const source = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT
  test.skip(!source || !dir)
  if (!source || !dir) return
  test.setTimeout(240_000)
  const name = basename(source), workspace = join(dir, 'workspace'), copy = join(workspace, name)
  mkdirSync(workspace, { recursive: true })
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const steps: unknown[] = []
  const log: Record<string, unknown> = { source, copy, started: Date.now(), steps }
  const persist = () => writeFileSync(join(dir, 'result.json'), JSON.stringify(log, null, 2))
  const record = (op: string, data: object = {}) => { steps.push({ op, ...data }); persist() }
  let app: ElectronApplication | undefined, page!: Page, id!: string
  // The directory probes use transient copies of the same document.
  const frame = async () => {
    const host = page.locator('[data-program-viewport] iframe[title="组件内容"]')
    await host.contentFrame().locator(selectors.moon).waitFor()
    const current = await (await host.elementHandle())?.contentFrame()
    if (!current) throw new Error('Harbor canvas detached')
    return current
  }
  const state = () => docState(page, id)
  const view = async () => bounds(await frame(), selectors)
  const layers = () => page.getByTestId('program-layers')
  const field = (name: string | RegExp) => layers().getByRole('button', { name, exact: true })
  const shot = (op: string) => screenshot(app!, page, dir, op)
  const toolbar = (name: string) => page.getByTestId('top-toolbar').getByRole('button', { name, exact: true })
  const launch = async (profile: string) => {
    const instance = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(profile) })
    app = instance.app
    page = instance.page
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1800, 1080))
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await page.getByRole('tab', { name: '图层', exact: true }).click()
    await expect(field('客船')).toBeVisible()
    await (await frame()).locator(selectors.image).evaluate(img => (img as HTMLImageElement).decode())
    record(profile, { pid: app.process().pid, layers: await layers().innerText() })
  }
  // The selection frame should enclose the actual button on the canvas. A
  // highlighted row alone cannot show which marker will be dragged.
  const checkSelection = async (name: string | RegExp, key: keyof typeof selectors, op: string) => {
    await expect(field(name)).toHaveAttribute('aria-pressed', 'true')
    const outline = page.locator('[data-program-viewport] > span[data-author-field-identity]')
    await expect(outline).toBeInViewport()
    const target = (await view())[key]!
    record(op, { target, outline: await outline.boundingBox(), row: await field(name).innerText() })
    await expect.poll(async () => {
      const box = await outline.boundingBox()
      if (!box) return Infinity
      const a = center(target), b = center(box)
      const size = markers.some(marker => marker.key === key)
        ? Math.max(Math.abs(box.width - target.width), Math.abs(box.height - target.height)) : 0
      return Math.max(size, Math.abs(b.x - a.x), Math.abs(b.y - a.y))
    }, { message: op + ' canvas selection' }).toBeLessThan(3)
    await shot(op)
  }
  const snapshot = async (op: string, depth: number, label: string, start?: Boxes, dx = 0, dy = 0) => {
    await expect.poll(async () => (await state()).undoDepth).toBe(depth)
    await expect(field(label)).toBeVisible()
    await expect.poll(async () => (await view()).label!.text).toBe(label)
    if (start) await expect.poll(async () => displacement(start, await view(), dx, dy),
      { message: op + ' button, number, label and unaffected surroundings' }).toBeLessThan(3)
    const [{ project, ...history }, boxes] = await Promise.all([state(), view()])
    record(op, { ...history, boxes })
    return { project, boxes, ...history }
  }
  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    await launch('first')
    const initial = await state()
    await shot('01-layers')
    const search = layers().getByRole('searchbox', { name: '搜索程序内容' })
    for (const { key, name } of markers) {
      await search.fill(name)
      await expect(field(key === 'moon' ? '客船' : '月亮')).toBeHidden()
      await field(name).click()
      await checkSelection(name, key, '02-search-' + key)
    }
    await search.fill('')
    await field(/^已读 0 \/ 3/).click()
    await checkSelection(/^已读 0 \/ 3/, 'progress', '03-progress')
    await field(/重新探索$/).click()
    await checkSelection(/重新探索$/, 'reset', '04-reset')
    const before = await snapshot('before', initial.undoDepth, '月亮')
    expect(before.dirty).toBe(false)
    expect(before.revision).toBe(initial.revision)

    const point = center(before.boxes.moon!)
    await page.mouse.click(point.x, point.y)
    await checkSelection('月亮', 'moon', '05-canvas-select')
    await layers().getByRole('button', { name: '编辑文字', exact: true }).click()
    const input = page.getByTestId('canvas-plain-text-editor').getByRole('textbox', { name: '编辑此处文字' })
    await input.fill(replacement)
    await input.press('Control+Enter')
    await expect(input).toBeHidden()
    const edited = await snapshot('edit', initial.undoDepth + 1, replacement, before.boxes)
    await shot('06-label')

    const dx = -Math.round(edited.boxes.image!.width * .14), dy = Math.round(edited.boxes.image!.height * .07)
    await drag(page, center(edited.boxes.moon!), dx, dy)
    await page.mouse.move(50, 60)
    const moved = await snapshot('drag', initial.undoDepth + 2, replacement, edited.boxes, dx, dy)
    expect(moved.dirty).toBe(true)
    await checkSelection(replacement, 'moon', '07-drag')
    for (const [action, index] of [['撤销', 1], ['撤销', 0], ['重做', 1], ['重做', 2]] as const) {
      await toolbar(action).click()
      await snapshot(action + index, initial.undoDepth + index, index ? replacement : '月亮', before.boxes,
        index === 2 ? dx : 0, index === 2 ? dy : 0)
    }
    await toolbar('保存').click()
    await expect.poll(async () => (await state()).dirty).toBe(false)
    const saved = (await state()).project
    expect(openCourseProjectV10Archive(readFileSync(copy)).project).toEqual(saved)
    expect(openCourseProjectV10Archive(readFileSync(source)).project).toEqual(initial.project)
    await closeM20(app!)
    app = undefined
    await launch('cold')
    const cold = await snapshot('reopened', 0, replacement, before.boxes, dx, dy)
    expect(cold.project).toEqual(saved)
    expect(cold.dirty).toBe(false)
    await field(replacement).click()
    await checkSelection(replacement, 'moon', '08-cold')

    await toolbar('页面').click()
    const directory = page.getByTestId('program-directory')
    const places = directory.locator('button[data-place-id]')
    await expect(places.getByText(markers[0].title, { exact: true })).toBeVisible()
    record('directory', { entries: await places.allInnerTexts() })
    const visit = async (title: string, count: number, op: string) => {
      const place = places.filter({ has: page.getByText(title, { exact: true }) })
      await place.click()
      await expect(place).toHaveAttribute('aria-current', 'location')
      await expect(directory).toHaveAttribute('aria-busy', 'false')
      await expect.poll(async () => (await view()).progress!.text).toContain('已读 ' + count + ' / 3')
      if (count === 1) await expect((await frame()).locator(selectors.note)).toHaveText(title)
      if (count === 3) await expect((await frame()).locator('#ending')).toBeVisible()
      const { progress, note } = await view()
      record(op, { title, progress, note })
      await shot(op)
    }
    const find = directory.getByRole('searchbox', { name: '搜索程序内容' })
    await find.fill('远山的轮廓')
    await expect(places).toHaveCount(1)
    await visit(markers[0].title, 1, '09-note-moon')
    await find.fill('')
    for (const { key, title } of markers.slice(1)) await visit(title, 1, '09-note-' + key)
    await visit('收束', 3, '10-all')
    await visit('开场', 0, '11-start')
    expect((await state()).dirty).toBe(false)

    await mode(page, '试运行')
    const live = await frame()
    await live.locator(selectors.image).evaluate(img => (img as HTMLImageElement).decode())
    // Request a paint for the new iframe's hit surface in offscreen Electron.
    await app!.evaluate(async ({ BrowserWindow }) => {
      await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    })
    const boxes = await view(), image = boxes.image!, first = before.boxes.image!
    const old = { x: image.x + (point.x - first.x) * image.width / first.width,
      y: image.y + (point.y - first.y) * image.height / first.height }
    await page.mouse.click(old.x, old.y)
    const progress = live.locator(selectors.progress)
    await expect(progress).toContainText('已读 0 / 3')
    for (const [index, marker] of markers.entries()) {
      const p = center(boxes[marker.key]!)
      await page.mouse.click(p.x, p.y)
      await expect(live.locator(selectors.note)).toHaveText(marker.title)
      await expect(progress).toContainText('已读 ' + (index + 1) + ' / 3')
      record('read', { point: p, title: marker.title, progress: await progress.innerText() })
    }
    await expect(live.locator('#ending')).toBeVisible()
    await shot('12-reader')
    await live.locator(selectors.reset).click()
    await expect(progress).toContainText('已读 0 / 3')
    await expect(live.locator('#ending')).toBeHidden()
    await shot('13-reset')
    const end = await state()
    expect(end.project).toEqual(saved)
    expect(end.dirty).toBe(false)
    record('reset', { old, dx, dy, progress: await progress.innerText(), undoDepth: end.undoDepth })
    log.ok = true
  } catch (error) {
    log.error = String(error).slice(0, 1600)
    if (app) {
      log.visible = await page.locator('[data-testid="program-layers"]:visible, [data-testid="program-directory"]:visible')
        .allInnerTexts().catch(() => [])
      await shot('error').catch(() => {})
    }
    throw error
  } finally {
    if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
    persist()
    if (app) await closeM20(app)
  }
})
