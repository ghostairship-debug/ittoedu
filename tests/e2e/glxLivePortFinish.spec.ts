import { expect, test } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { launchM20, closeM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, center, docState, drag, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('align the two movable controls on a copy of the edited harbor using desktop drag gestures', async ({}, info) => {
  const source = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT
  test.skip(!source || !dir)
  if (!source || !dir) return
  test.setTimeout(180000)
  const name = basename(source)
  const workspace = join(dir, 'workspace')
  const copy = join(workspace, name)
  mkdirSync(dir)
  mkdirSync(workspace)
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const facts: any = { source, copy, start: Date.now(), steps: [] }
  const persist = () => writeFileSync(join(dir, 'edit.json'), JSON.stringify(facts, null, 2))
  persist()
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
  const selectors = { moon: '.moon', moonMark: '.moon .marker', ship: '.ship', shipMark: '.ship .marker',
    image: '.scene img', bollard: '.bollard', title: 'h1' }
  try {
    facts.pid = app.process().pid
    const id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    const frame = () => canvasFrame(page, selectors.moon)
    await (await frame()).locator(selectors.image).evaluate(el => (el as HTMLImageElement).decode())
    const snapshot = async (op: string) => {
      const { project, ...state } = await docState(page, id)
      const boxes = await bounds(await frame(), selectors)
      const entry = { op, at: Date.now(), boxes, ...state }
      facts.steps.push(entry)
      persist()
      await screenshot(app, page, dir, op)
      return { ...entry, project }
    }
    const initial = await snapshot('initial')
    expect(initial.boxes.title!.text).toBe('雾港 · 晚班船')
    expect(initial.boxes.moonMark!.text).toBe('月')
    let last = initial
    for (const key of ['moon', 'ship'] as const) {
      const img = last.boxes.image!, point = center(last.boxes[key + 'Mark']!)
      // Leave the lunar disk visible on a narrow viewport. Place the ship control on the lit cabin.
      const dx = key === 'moon' ? -Math.round(.034 * img.width) : Math.round(img.x + .631 * img.width - point.x)
      const dy = key === 'moon' ? 0 : Math.round(img.y + .462 * img.height - point.y)
      const start = Date.now()
      await drag(page, point, dx, dy)
      await expect.poll(async () => (await docState(page, id)).undoDepth, { timeout: 10000 }).toBe(last.undoDepth + 1)
      facts[key] = { dx, dy, ms: Date.now() - start }
      await page.mouse.move(90, 60)
      await page.waitForTimeout(350)
      const next = await snapshot(key)
      for (const field of Object.keys(selectors)) {
        const a = center(last.boxes[field]!), b = center(next.boxes[field]!)
        const moving = field === key || field === key + 'Mark'
        expect(Math.abs(b.x - a.x - (moving ? dx : 0)), field + ' x').toBeLessThan(2)
        expect(Math.abs(b.y - a.y - (moving ? dy : 0)), field + ' y').toBeLessThan(2)
      }
      last = next
    }
    expect(last.project.assets).toEqual(initial.project.assets)
    expect(last.project.definitions).toEqual(initial.project.definitions)
    for (const [key, value] of Object.entries(initial.project.instances)) expect(last.project.instances[key]!.data).toEqual(value.data)
    const save = Date.now()
    await page.keyboard.press('Control+s')
    await expect.poll(async () => (await docState(page, id)).dirty).toBe(false)
    facts.saveMs = Date.now() - save
    const saved = await snapshot('saved')
    expect(openCourseProjectV10Archive(readFileSync(copy)).project).toEqual(saved.project)
    expect(openCourseProjectV10Archive(readFileSync(source)).project).toEqual(initial.project)
    facts.ok = true
  } catch (e) {
    facts.error = String(e).slice(0, 800)
    await screenshot(app, page, dir, 'failure').catch(() => {})
    throw e
  } finally {
    facts.finished = Date.now()
    persist()
    await closeM20(app)
  }
})
