import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchM20, closeM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, docState, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test('replace just the harbor illustration, undo, redo, save, reopen and use all three hotspots', async ({}, info) => {
  const source = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT, replacement = process.env.GLX_REPLACEMENT
  test.skip(!source || !dir || !replacement)
  if (!source || !dir || !replacement) return
  test.setTimeout(115_000)
  mkdirSync(dir)
  const workspace = join(dir, 'workspace'), name = '雾港晚班船-换图测例.glx', copy = join(workspace, name)
  mkdirSync(workspace)
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const steps: unknown[] = [], errors: string[] = []
  const log: Record<string, unknown> = { source, copy, replacement, steps, errors, startedAt: Date.now(),
    scope: 'Automated UI actions with native file picker supplied a local test image. Test copy only.' }
  const persist = () => writeFileSync(join(dir, 'swap.json'), JSON.stringify(log, null, 2))
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const state = () => docState(page, id)
  const frame = () => canvasFrame(page, '.scene img')
  const pixels = async () => (await frame()).locator('.scene img').evaluate(image => {
    const img = image as HTMLImageElement
    return { width: img.naturalWidth, height: img.naturalHeight }
  })
  const launch = async (profile: string) => {
    const start = Date.now()
    const desktop = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(profile) })
    app = desktop.app
    page = desktop.page
    page.on('pageerror', error => errors.push(error.message))
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await expect.poll(async () => (await pixels()).width).toBeGreaterThan(0)
    const pid = app.process().pid
    steps.push({ profile, pid, ms: Date.now() - start })
    persist()
    return pid
  }
  const capture = async (step: string) => {
    const { project, ...history } = await state()
    const root = project.instances[project.rootIds[0]!]!
    const html = (root.data as { html: string }).html
    steps.push({ step, ...history, pixels: await pixels(), assets: Object.keys(project.assets),
      imageBindings: root.authoring?.resourceBindings, img: html.match(/<img\b[^>]*>/i)?.[0] })
    persist()
    return { project, history, html }
  }
  const prior = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    const pid = await launch('first')
    const original = await capture('opened'), firstDimensions = await pixels()
    const newDimensions = await app!.evaluate(({ nativeImage, dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      return nativeImage.createFromPath(path).getSize()
    }, replacement)
    expect(newDimensions.width).toBeGreaterThan(0)
    expect(newDimensions).not.toEqual(firstDimensions)
    const image = (await bounds(await frame(), { image: '.scene img' })).image!
    const start = Date.now()
    await page.mouse.dblclick(image.x + image.width * .23, image.y + image.height * .35, { delay: 55 })
    const panel = page.getByRole('dialog', { name: '图片简易编辑' })
    const swap = panel.getByRole('button', { name: '替换图片', exact: true })
    await expect(swap).toBeVisible({ timeout: 5000 })
    log.toPanelMs = Date.now() - start
    await screenshot(app!, page, dir, 'selected')
    const apply = Date.now()
    await swap.click()
    const waitFor = async (undoDepth: number, size: typeof newDimensions) => {
      await expect.poll(async () => (await state()).undoDepth).toBe(undoDepth)
      await expect.poll(pixels).toEqual(size)
    }
    await waitFor(original.history.undoDepth + 1, newDimensions)
    log.swapMs = Date.now() - apply
    if (await panel.isVisible()) await panel.getByRole('button', { name: '完成', exact: true }).click()
    const changed = await capture('replaced')
    expect(changed.history.dirty).toBe(true)
    const rest = (html: string) => html.replace(/(<img\b[^>]*?\bsrc=)"[^"]*"/i, '$1""')
    expect(rest(changed.html)).toBe(rest(original.html))
    expect(changed.project.definitions).toEqual(original.project.definitions)
    log.unrelatedSourcePreserved = true
    await page.keyboard.press('Control+z')
    await waitFor(original.history.undoDepth, firstDimensions)
    const previous = await capture('undone')
    expect(previous.project.instances).toEqual(original.project.instances)
    expect(previous.project.assets).toEqual(original.project.assets)
    await page.keyboard.press('Control+Shift+z')
    await waitFor(original.history.undoDepth + 1, newDimensions)
    const redone = await capture('redone')
    expect(redone.project.instances).toEqual(changed.project.instances)
    const save = Date.now()
    await page.keyboard.press('Control+s')
    await expect.poll(async () => (await state()).dirty).toBe(false)
    log.saveMs = Date.now() - save
    const saved = await capture('saved')
    await closeM20(app!)
    app = undefined
    expect(await launch('cold')).not.toBe(pid)
    await expect.poll(pixels).toEqual(newDimensions)
    const cold = await capture('reopened')
    expect(cold.history.dirty).toBe(false)
    expect(cold.project).toEqual(saved.project)
    await mode(page, '试运行')
    const runtime = await frame()
    await expect.poll(pixels).toEqual(newDimensions)
    for (const [selector, count, title] of [
      ['.moon', '1', '雾上的月亮'], ['.moon', '1', '雾上的月亮'], ['.ship', '2', '亮着窗的客船'],
      ['.bollard', '3', '近处的红色系缆桩'], ['#reset', '0', '从一处开始'],
    ] as const) {
      await runtime.locator(selector).click()
      await expect(runtime.locator('#count')).toHaveText(count)
      await expect(runtime.locator('#title')).toHaveText(title)
      await expect(runtime.locator('#completion')).toBeVisible({ visible: count === '3' })
      steps.push({ click: selector, count, title, completion: count === '3' })
      if (count === '3') {
        await runtime.locator('#completion').scrollIntoViewIfNeeded()
        await page.waitForTimeout(750)
        await screenshot(app!, page, dir, 'cold-three')
      }
    }
    expect((await state()).dirty).toBe(false)
    expect(errors).toEqual([])
    log.ok = true
  } catch (error) {
    log.failure = String(error).slice(0, 1200)
    if (page && app) {
      await capture('failure').catch(() => {})
      await screenshot(app, page, dir, 'failure').catch(() => {})
    }
    throw error
  } finally {
    if (prior === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = prior
    persist()
    if (app) await closeM20(app)
  }
})
