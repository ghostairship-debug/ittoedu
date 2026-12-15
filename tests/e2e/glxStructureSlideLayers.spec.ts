import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { launchM20, closeM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, center, docState, drag, editText, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

const original = '一场雨去了哪里？'
const replacement = '雨后的水去了哪里？'
const option = 'B　蒸发后，水就不存在了'
const originalOption = 'B　消失了，变成了不存在的东西'
const initial = '选择 A、B 或 C，看看你的理由是否正确。'
const b = '.choices button:nth-child(2)'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test('select nested web and program fields on different slides, edit on the canvas, then reopen and use the quiz', async ({}, info) => {
  const source = process.env.GLX_DECK_INPUT, dir = process.env.GLX_RECEIPT
  test.skip(!source || !dir)
  if (!source || !dir) return
  test.setTimeout(175_000)
  const workspace = join(dir, 'workspace'), name = '雨后-演示页图层.glx', copy = join(workspace, name)
  mkdirSync(dir)
  mkdirSync(workspace)
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const disk = () => openCourseProjectV10Archive(readFileSync(copy)).project
  const seed = disk()
  const [intro, , quiz] = seed.rootIds
  const child = (key: string) => seed.instances[key].childIds![0]
  expect(seed.instances[child(intro)].definitionId).toBe('guoling.web')
  expect(seed.instances[child(quiz)].definitionId).toBe('guoling.html-program')
  const steps: unknown[] = [], errors: string[] = []
  const record = (op: string, data: object = {}) => {
    steps.push({ op, ...data })
    writeFileSync(join(dir, 'layers.json'), JSON.stringify({ source, copy, steps, errors }, null, 2))
  }
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const editor = () => page.locator('.course-editor-frame:visible')
  const tab = () => editor().getByRole('tab', { name: '图层', exact: true })
  const layers = () => editor().locator('[data-testid="program-layers"].program-layers--nested')
  const field = (text: string) => layers().getByRole('button', { name: text, exact: true })
  const search = () => layers().getByRole('searchbox')
  const read = () => docState(page, id)
  const shot = (op: string) => screenshot(app!, page, dir, op)
  const heading = async () => bounds(await canvasFrame(page, '.question'), { title: '.title', sub: '.sub', sun: '.sun' })
  const openLayers = async () => {
    if (await tab().getAttribute('aria-expanded') !== 'true') await tab().click()
    await expect(layers().locator('.program-layers-toggle')).toHaveAttribute('aria-expanded', 'true')
  }
  const goQuiz = async () => {
    const button = editor().getByTestId('bottom-scene-' + quiz).locator('.bottom-scene-card__main')
    await button.click()
    await expect(button).toHaveAttribute('aria-current', 'page')
    return canvasFrame(page, '#feedback')
  }
  const launch = async (phase: 'first' | 'cold') => {
    const opened = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(phase) })
    app = opened.app
    page = opened.page
    page.on('pageerror', error => errors.push(error.message))
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await openLayers()
    await expect(field(phase === 'first' ? original : replacement)).toBeVisible()
    const { project, ...history } = await read()
    expect(project).toEqual(disk())
    record(phase, { ...history, pid: app.process().pid, layers: await layers().innerText() })
    return project
  }
  const thumbnails = async (label: string) => {
    const images = editor().locator('.bottom-scene-card .scene-thumbnail img')
    await expect(images).toHaveCount(4)
    const thumbs = await images.evaluateAll(async nodes => Promise.all(nodes.map(async el => {
      const img = el as HTMLImageElement
      await img.decode()
      const xml = new DOMParser().parseFromString(decodeURIComponent(img.src.slice(img.src.indexOf(',') + 1)), 'image/svg+xml')
      return { width: img.naturalWidth, height: img.naturalHeight, title: xml.querySelector('.title')?.textContent,
        option: xml.querySelector('.choices button:nth-child(2)')?.textContent, style: xml.querySelector('.title')?.getAttribute('style') }
    })))
    record(label, { thumbs })
    return thumbs
  }
  const selected = async (key: string, name: string, selector: string, label: string) => {
    await expect(field(name)).toHaveAttribute('aria-pressed', 'true')
    const outline = editor().locator('[data-internal-selection] polygon:not([data-handle])')
    await expect(outline).toBeInViewport()
    const frame = await canvasFrame(page, selector)
    const actual = (await bounds(frame, { item: selector })).item
    const probe = { x: actual.x + 50, y: actual.y + actual.height / 2 }
    record(label, { key, name, actual, outline: await outline.boundingBox() })
    await shot(label)
    await expect.poll(async () => {
      const rect = await outline.boundingBox()
      return !!rect && probe.x >= rect.x && probe.x <= rect.x + rect.width && probe.y >= rect.y && probe.y <= rect.y + rect.height
        && rect.height < actual.height + 8
    }, { message: 'The canvas selection should contain the selected words, without enclosing the whole slide' }).toBe(true)
    return probe
  }
  const prior = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    await launch('first')
    const firstThumbs = await thumbnails('before')
    await shot('01-layers')
    expect(firstThumbs[0].title).toBe(original)
    expect(firstThumbs[2].option).toBe(originalOption)
    await search().fill('一场雨')
    await expect(layers().locator('.program-layer-field')).toHaveCount(1)
    await field(original).click()
    const point = await selected(intro, original, '.title', '02-title')
    expect((await read()).dirty).toBe(false)
    await search().fill('')
    await editText(page, point, replacement)
    await expect.poll(async () => (await heading()).title.text).toBe(replacement)
    await openLayers()
    await expect(field(replacement)).toBeVisible()
    const before = await heading()
    const dx = 40
    await drag(page, { x: before.title.x + 56, y: center(before.title).y }, dx, 0)
    await page.mouse.move(45, 55)
    await expect.poll(async () => Math.abs((await heading()).title.x - before.title.x - dx)).toBeLessThan(3)
    const moved = await heading()
    for (const key of ['title', 'sub', 'sun']) {
      expect(Math.abs(moved[key].x - before[key].x - (key === 'title' ? dx : 0))).toBeLessThan(3)
      expect(Math.abs(moved[key].y - before[key].y)).toBeLessThan(3)
    }
    record('drag', { dx, before, moved })
    await shot('03-dragged')
    await goQuiz()
    await openLayers()
    await expect(field(replacement)).toBeHidden()
    await search().fill('消失了')
    await expect(layers().locator('.program-layer-field')).toHaveCount(1)
    await field(originalOption).click()
    await selected(quiz, originalOption, b, '04-option')
    await field('编辑文字').click()
    const input = page.getByTestId('canvas-plain-text-editor').getByRole('textbox', { name: '编辑此处文字' })
    await input.fill(option)
    await input.press('Control+Enter')
    await expect(input).toBeHidden()
    await openLayers()
    await expect(field(option)).toBeVisible()
    // Editing the inline program source remounts its frame.
    const exercise = await canvasFrame(page, '#feedback')
    await expect(exercise.locator(b)).toHaveText(option)
    await expect(exercise.locator('#feedback')).toHaveText(initial)
    const a = center((await bounds(exercise, { a: '.choices button:first-child' })).a)
    await page.mouse.click(a.x, a.y)
    await openLayers()
    await selected(quiz, 'A 被太阳加热，蒸发成水蒸气进入空气', '.choices button:first-child', '05-canvas')
    await expect(exercise.locator('#feedback')).toHaveText(initial)
    const edited = await thumbnails('after edits')
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await read()).dirty).toBe(false)
    const saved = await read()
    expect(disk()).toEqual(saved.project)
    record('saved', { revision: saved.revision, undoDepth: saved.undoDepth })
    await closeM20(app!)
    app = undefined
    const cold = await launch('cold')
    expect(cold).toEqual(saved.project)
    await expect.poll(async () => Math.abs((await heading()).title.x - moved.title.x)).toBeLessThan(3)
    const reopened = await thumbnails('cold thumbnails')
    await shot('06-cold')
    await goQuiz()
    await expect(field(option)).toBeVisible()
    await mode(page, '试运行')
    const live = await canvasFrame(page, '#feedback')
    await expect(live.locator(b)).toHaveText(option)
    const answer = async (selector: string, feedback: string, label: string) => {
      const button = (await bounds(live, { button: selector })).button
      const p = center(button)
      await page.mouse.click(p.x, p.y)
      await expect(live.locator('#feedback')).toContainText(feedback)
      record(label, { button, feedback: await live.locator('#feedback').innerText() })
      await shot(label)
    }
    await shot('07-live')
    await answer(b, '还差一点', '08-wrong')
    await answer('#retry', initial, '09-retry')
    await answer('.choices button:first-child', '答对了', '10-correct')
    expect((await read()).dirty).toBe(false)
    expect(errors).toEqual([])
    record('edited fields and quiz passed')
    for (const images of [edited, reopened]) {
      expect(images[0].title).toBe(replacement)
      expect(images[2].option).toBe(option)
    }
    record('passed')
  } catch (error) {
    record('failed', { error: String(error).slice(0, 1100),
      panel: page && await layers().innerText({ timeout: 500 }).catch(() => null) })
    if (app && page) await shot('failure').catch(() => {})
    throw error
  } finally {
    if (prior === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = prior
    if (app) await closeM20(app)
  }
})
