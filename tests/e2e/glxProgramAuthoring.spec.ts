import { expect, test, type ElectronApplication, type Frame, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { launchM20, chooseM20Workspace, m20OpenFile, closeM20 } from './helpers/g20M20Harness'

const root = resolve(__dirname, '../..')
const original = '月亮', replacement = '月标'
const source = resolve(root, process.env.GUOLING_GLX_PROGRAM_FILE || 'output/glx-program-check/harbor.glx')
test.use({ video: 'off', trace: 'off', screenshot: 'off' })

// The main canvas and its thumbnail can host the same program. Compute screen
// coordinates through every scaled iframe, without dispatching synthetic events.
async function geometry(frame: Frame) {
  const marker = frame.locator('button[data-spot="moon"]:visible').first()
  if (!await marker.isVisible()) return null
  const state = await marker.evaluate(button => {
    const label = button.querySelector('.tag')!
    const pin = button.querySelector('.pin')!
    const image = button.closest('.artwork')!.querySelector('img')!
    const toBox = (node: Element) => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }
    return { button: toBox(button), pin: toBox(pin), label: toBox(label), image: toBox(image),
      text: label.textContent?.trim(), pixels: image.naturalWidth, thumbnail: !!button.closest('.scene-thumbnail') }
  })
  if (state.thumbnail || !state.pixels) return null
  for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
    const owner = await current.frameElement()
    try {
      if (!await owner.isVisible()) return null
      const transform = await owner.evaluate(node => {
        const host = node as HTMLElement
        if (host.closest('.scene-thumbnail') || !host.offsetWidth || !host.offsetHeight) return null
        const rect = host.getBoundingClientRect()
        const sx = rect.width / host.offsetWidth, sy = rect.height / host.offsetHeight
        return { sx, sy, x: rect.x + host.clientLeft * sx, y: rect.y + host.clientTop * sy }
      })
      if (!transform) return null
      for (const box of [state.button, state.pin, state.label, state.image]) {
        box.x = transform.x + box.x * transform.sx
        box.y = transform.y + box.y * transform.sy
        box.width *= transform.sx
        box.height *= transform.sy
      }
    } finally { await owner.dispose() }
  }
  return { frame, state }
}

async function canvas(page: Page) {
  let found: Awaited<ReturnType<typeof geometry>> = null
  await expect.poll(async () => {
    const candidates = await Promise.all(page.frames().map(frame => geometry(frame).catch(error => {
      if (frame.isDetached() || /Execution context was destroyed/.test(String(error))) return null
      throw error
    })))
    found = candidates.filter(entry => entry !== null).sort((a, b) => b.state.image.width - a.state.image.width)[0] ?? null
    return found?.state.image.width ?? 0
  }, { message: 'Live program and bundled image on the main GLX canvas', timeout: 15000 }).toBeGreaterThan(200)
  return found!
}
type View = Awaited<ReturnType<typeof canvas>>['state']
const center = (box: View['button']) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

async function read(page: Page, id: string) {
  return page.evaluate(async documentId => {
    const snapshot = await window.desktopAPI.documents!.read(documentId)
    if (snapshot.model.kind !== 'course-v10') throw Error('Expected a GLX author document')
    const { dirty, revision, undoDepth, redoDepth } = snapshot
    return { project: snapshot.model.project, dirty, revision, undoDepth, redoDepth }
  }, id)
}

test('GLX program keeps its internal button, hit area and text editable across history and a cold start', async () => {
  test.skip(process.platform !== 'win32' || !process.env.GUOLING_GLX_PROGRAM_FILE && !existsSync(source),
    'Provide the harbor workflow output using GUOLING_GLX_PROGRAM_FILE on Windows')
  test.setTimeout(160_000)
  const base = join(root, 'output/glx-program-e2e')
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace')
  mkdirSync(workspace)
  const filename = join(workspace, 'harbor.glx')
  copyFileSync(source, filename)
  const initialBytes = readFileSync(filename)
  const log: Record<string, unknown> = { source, filename }
  const record = (name: string, value: unknown) => {
    log[name] = value
    writeFileSync(join(directory, 'result.json'), JSON.stringify(log, null, 2))
  }
  let app: ElectronApplication | undefined, page!: Page, id: string
  const mode = async (name: '编辑' | '试运行') => {
    const button = page.getByTestId('course-try-run-chrome').getByRole('button', { name, exact: true })
    if (await button.getAttribute('aria-pressed') !== 'true') await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
  }
  const launch = async (name: string) => {
    const profile = join(directory, name + '-profile')
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    try {
      const launched = await launchM20({ directory, workspace, profile }, { runtimeRoot: root })
      app = launched.app
      page = launched.page
    } finally {
      if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
      else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
    }
    const pid = app.process().pid
    record(name, { pid, profile })
    await chooseM20Workspace(app, page, workspace)
    await m20OpenFile(page, 'harbor.glx', 'course')
    const editor = page.locator('.course-editor-frame:visible')
    if (await editor.getAttribute('data-editor-mode') !== 'deep')
      await editor.getByRole('button', { name: '在编辑器中打开', exact: true }).click()
    await expect(editor).toHaveAttribute('data-editor-mode', 'deep')
    id = (await editor.getAttribute('data-document-id'))!
    await mode('编辑')
    await canvas(page)
    await page.evaluate(() => document.fonts.ready.then(() => null))
    return pid
  }
  const state = () => read(page, id)
  const capture = async (name: string) => {
    const [{ state: view }, { project, ...history }] = await Promise.all([canvas(page), state()])
    record(name, { ...history, view, roots: project.rootIds })
    const path = join(directory, name + '.png')
    await page.screenshot({ path, timeout: 3500 }).catch(async () => {
      const bytes = await app!.evaluate(async ({ BrowserWindow }) =>
        [...(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG()])
      writeFileSync(path, Buffer.from(bytes))
    })
    return { view, history, project }
  }
  const historyStep = async (key: string, undoDepth: number, text: string) => {
    await page.keyboard.press(key)
    await expect.poll(async () => (await state()).undoDepth).toBe(undoDepth)
    await expect.poll(async () => (await canvas(page)).state.text).toBe(text)
  }
  const editLabel = async (text: string) => {
    const point = center((await canvas(page)).state.label)
    await page.mouse.dblclick(point.x, point.y, { delay: 45 })
    const input = page.getByTestId('canvas-plain-text-editor').getByRole('textbox', { name: '编辑此处文字' })
    await expect(input).toBeVisible()
    await input.click()
    await page.keyboard.press('Control+a')
    await page.keyboard.insertText(text)
    await page.keyboard.press('Control+Enter')
    await expect(input).toBeHidden()
    await expect.poll(async () => (await canvas(page)).state.text).toBe(text)
  }
  try {
    const pid = await launch('first')
    const before = await capture('01-before')
    expect(before.view.text).toBe(original)
    expect(before.project.rootIds).toHaveLength(1)
    const point = center(before.view.pin)
    const dx = -Math.round(before.view.image.width * .24), dy = Math.round(before.view.image.height * .12)
    await page.mouse.move(point.x, point.y)
    await page.mouse.down()
    await page.mouse.move(point.x + dx, point.y + dy, { steps: 12 })
    await page.mouse.up()
    const depth = before.history.undoDepth + 1
    await expect.poll(async () => (await state()).undoDepth).toBe(depth)
    const moved = await capture('02-moved')
    for (const key of ['button', 'pin', 'label', 'image'] as const) {
      const a = before.view[key], b = moved.view[key]
      expect(Math.abs(b.x - a.x - (key === 'image' ? 0 : dx)), key + ' horizontal displacement').toBeLessThan(3)
      expect(Math.abs(b.y - a.y - (key === 'image' ? 0 : dy)), key + ' vertical displacement').toBeLessThan(3)
    }
    for (const [key, instance] of Object.entries(before.project.instances))
      expect(moved.project.instances[key].frame, 'outer frames must not move').toEqual(instance.frame)
    await historyStep('Control+z', depth - 1, original)
    await expect.poll(async () => (await canvas(page)).state.button.x).toBeCloseTo(before.view.button.x, 0)
    await historyStep('Control+Shift+z', depth, original)
    await expect.poll(async () => (await canvas(page)).state.button.x).toBeCloseTo(moved.view.button.x, 0)
    await editLabel(replacement)
    await expect.poll(async () => (await state()).undoDepth).toBe(depth + 1)
    await historyStep('Control+z', depth, original)
    await historyStep('Control+Shift+z', depth + 1, replacement)
    const edited = await capture('03-edited')
    expect(edited.history.dirty).toBe(true)
    expect(readFileSync(filename).equals(initialBytes)).toBe(true)
    await page.keyboard.press('Control+s')
    await expect.poll(async () => (await state()).dirty).toBe(false)
    const saved = await capture('04-saved')
    expect(openCourseProjectV10Archive(readFileSync(filename)).project).toEqual(saved.project)
    await closeM20(app!)
    app = undefined
    expect(await launch('second')).not.toBe(pid)
    const cold = await capture('05-reopened')
    expect(cold.project).toEqual(saved.project)
    expect(cold.view.text).toBe(replacement)
    expect(cold.view.button.x).toBeCloseTo(saved.view.button.x, 0)
    expect(cold.history.dirty).toBe(false)
    await mode('试运行')
    const { frame, state: live } = await canvas(page)
    const count = frame.locator('#counter')
    await expect(count).toHaveText('已读 0 / 3')
    const old = {
      x: live.image.x + (point.x - before.view.image.x) / before.view.image.width * live.image.width,
      y: live.image.y + (point.y - before.view.image.y) / before.view.image.height * live.image.height,
    }
    await page.mouse.click(old.x, old.y)
    await expect(count).toHaveText('已读 0 / 3')
    const current = center(live.button)
    await page.mouse.click(current.x, current.y)
    await expect(count).toHaveText('已读 1 / 3')
    await expect(frame.locator('#note-area')).toContainText(original)
    await capture('06-runtime')
    await frame.locator('#reset').click()
    await expect(count).toHaveText('已读 0 / 3')
    await mode('编辑')
    expect((await state()).project).toEqual(cold.project)
    await editLabel('月光')
    expect((await state()).dirty).toBe(true)
    await historyStep('Control+z', cold.history.undoDepth, replacement)
    expect(readFileSync(source).equals(initialBytes)).toBe(true)
    record('passed', { old, current, coldEditUndone: true })
  } catch (error) {
    record('error', String(error))
    await app?.firstWindow({ timeout: 1500 }).then(window => window.screenshot({ path: join(directory, 'failure.png'), timeout: 3000 })).catch(() => {})
    throw error
  } finally {
    if (app) await closeM20(app)
  }
})
