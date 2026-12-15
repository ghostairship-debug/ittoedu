import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchM20, closeM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, center, docState, drag, editText, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test('move and reword a live story, then replay every route after a cold open', async ({}, info) => {
  const file = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT
  test.skip(!file || !dir)
  if (!file || !dir) return
  test.setTimeout(240_000)
  mkdirSync(dir)
  const name = '雨天的十分钟.glx', workspace = join(dir, 'workspace'), copy = join(workspace, name)
  mkdirSync(workspace)
  copyFileSync(file, copy)
  const log: any = { file, copy, startedAt: Date.now(), steps: [] }
  const record = () => writeFileSync(join(dir, 'edit.json'), JSON.stringify(log, null, 2))
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const frame = () => canvasFrame(page, '#note')
  const state = () => docState(page, id)
  const selectors = { note: '#note', caption: '#note b', words: '#note span', title: '.side h1', story: '#story',
    decision: '#prompt', first: '#choices > :first-child', choices: '#choices', back: '#back', reset: '#restart', sign: '.sign' }
  const view = async () => bounds(await frame(), selectors)
  const launch = async (cold: boolean) => {
    const start = Date.now()
    const launched = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(cold ? 'cold' : 'first') })
    app = launched.app
    page = launched.page
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await frame()
    log.steps.push({ op: cold ? 'reopen' : 'open', ms: Date.now() - start, pid: app.process().pid })
    record()
  }
  const snap = async (op: string) => {
    const { project, ...history } = await state(), boxes = await view()
    log.steps.push({ op, time: Date.now(), ...history, boxes, records: project.instances[project.rootIds[0]!]!.authoring?.records })
    record()
    await screenshot(app!, page, dir, op)
    return { project, boxes, ...history }
  }
  const title = '《雨天的十分钟》', caption = '一张洇了水的便签', decision = '第一个决定：雨还在下，你先做什么？'
  const first = '把便签移到屋檐下，护住那行字。'
  const story = '放学后的雨，把阅览室门口的便签洇成一小片蓝。门已经锁了，墙上的时钟指向六点五十。小禾看了眼车站：“末班车七点到，还有十分钟。”你攥紧了两人仅有的一把折伞。'
  const intro = '点开便签读一读，或直接做出选择。'
  const move = async (before: Awaited<ReturnType<typeof snap>>) => {
    const p = center(before.boxes.caption!), dx = 48, dy = -42
    const t = Date.now()
    await drag(page, p, dx, dy)
    await page.mouse.move(80, 140)
    await page.waitForTimeout(700)
    const moved = await snap('moved')
    log.drag = { p, dx, dy, ms: Date.now() - t }
    for (const k of ['note', 'caption', 'words', 'sign', 'title']) {
      const a = center(before.boxes[k]!), b = center(moved.boxes[k]!), fixed = k === 'sign' || k === 'title'
      expect(Math.abs(b.x - a.x - (fixed ? 0 : dx)), k + ' dx').toBeLessThan(4)
      expect(Math.abs(b.y - a.y - (fixed ? 0 : dy)), k + ' dy').toBeLessThan(4)
    }
    expect(moved.undoDepth).toBe(before.undoDepth + 1)
    await page.keyboard.press('Escape')
    return moved
  }
  const rewrite = async (selector: string, value: string) => {
    const start = Date.now()
    const parent = (await bounds(await frame(), { field: selector })).field!
    const point = await (await frame()).locator(selector).evaluate((el, parent) => {
      const text = Array.from(el.childNodes).find(node => node.nodeType === 3 && node.textContent?.trim())!
      const range = document.createRange()
      range.selectNodeContents(text)
      const rect = range.getClientRects()[0]!, owner = el.getBoundingClientRect()
      return { x: parent.x + (rect.x + rect.width / 2 - owner.x) * parent.width / owner.width,
        y: parent.y + (rect.y + rect.height / 2 - owner.y) * parent.height / owner.height }
    }, parent)
    log.editing = { selector, value, point }
    record()
    await editText(page, point, value)
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await frame()).locator(selector).evaluate(el => el.firstChild?.textContent), { timeout: 6000 }).toBe(value)
    const { dirty, revision, undoDepth } = await state()
    log.steps.push({ op: 'edit', selector, point, value, dirty, revision, undoDepth, ms: Date.now() - start })
    delete log.editing
    record()
  }
  const replay = async () => {
    await mode(page, '试运行')
    const current = await frame()
    const click = async (selector: string) => {
      const p = center((await bounds(current, { control: selector })).control!)
      await page.mouse.click(p.x, p.y)
    }
    const checkOpening = async () => {
      await expect(current.locator('h1')).toHaveText(title)
      await expect(current.locator('#note b')).toHaveText(caption)
      await expect(current.locator('.sub')).toHaveText(intro)
      await expect(current.locator('#story')).toHaveText(story)
      await expect(current.locator('#prompt')).toHaveText(decision)
      await expect(current.locator('.choice').first()).toContainText(first)
      await expect(current.locator('.choice').first().locator('small')).toHaveText('先让那句话留得下来。')
      await expect(current.locator('.choice').last()).toContainText('不碰便签，先敲敲门边的值班窗。')
      await expect(current.locator('#back')).toBeDisabled()
    }
    const checkSecond = async (a: number) => {
      await expect(current.locator('#story')).toContainText(a === 1 ? '你把便签移到屋檐下' : '你敲了值班窗')
      await expect(current.locator('#prompt')).toHaveText('第二个决定：十分钟里，你和小禾怎么做？')
      await expect(current.locator('.choice').first()).toContainText('撑开伞，沿街去找写便签的人。')
      await expect(current.locator('.choice').last()).toContainText('留在门口，把便签放进防雨的透明公告夹。')
    }
    await checkOpening()
    await click('#note')
    await expect(current.locator('#status')).toContainText('便签上写着：“别让最后一盏灯，只照着我一个人。”')
    const endings = ['结尾一 · 两个人的伞', '结尾二 · 灯下的回信', '结尾三 · 留给明天', '结尾四 · 一盏灯的回声']
    for (const a of [1, 2]) {
      await checkOpening()
      await click('.choice:nth-child(' + a + ')')
      await checkSecond(a)
      for (const b of [1, 2]) {
        await click('.choice:nth-child(' + b + ')')
        const ending = endings[(b - 1) * 2 + a - 1]!
        await expect(current.locator('#story strong')).toHaveText(ending)
        await expect(current.locator('#choices')).toHaveText('“别让最后一盏灯，只照着我一个人。”')
        log.steps.push({ op: 'ending', a, b, ending, boxes: await view() })
        record()
        if (a === 1 && b === 1) await screenshot(app!, page, dir, 'ending')
        await click('#back')
        await checkSecond(a)
      }
      await click('#back')
    }
    await checkOpening()
    await click('.choice:nth-child(2)')
    await checkSecond(2)
    await click('#restart')
    await checkOpening()
    await expect(current.locator('#status')).toHaveText('故事重新开始了。')
    await snap('restarted')
  }
  const produce = async () => {
    await launch(false)
    const before = await snap('before')
    log.textOnly = process.env.GLX_TEXT_ONLY === 'yes'
    const moved = log.textOnly ? before : await move(before)
    await rewrite('#note b', caption)
    await rewrite('h1', title)
    await rewrite('.sub', intro)
    await rewrite('#story', story)
    await rewrite('#prompt', decision)
    await rewrite('#choices > :first-child', first)
    const edited = await snap('edited')
    expect(edited.undoDepth).toBe(moved.undoDepth + 6)
    expect(edited.boxes.words!.text).toBe(before.boxes.words!.text)
    expect(edited.project.assets).toEqual(before.project.assets)
    expect(edited.project.definitions).toEqual(before.project.definitions)
    const save = Date.now()
    await page.keyboard.press('Control+s')
    await expect.poll(async () => (await state()).dirty).toBe(false)
    log.saveMs = Date.now() - save
    const saved = await snap('saved')
    await closeM20(app!)
    app = undefined
    return saved
  }
  try {
    const receipt = process.env.GLX_RAIN_RESUME
    const saved = receipt ? JSON.parse(readFileSync(receipt, 'utf8')).steps.find((step: any) => step.op === 'saved') : await produce()
    const onDisk = openCourseProjectV10Archive(readFileSync(copy)).project
    if (receipt) log.previous = receipt
    else expect(onDisk).toEqual(saved.project)
    await launch(true)
    // The story's own .note transition interpolates the restored transform for 250 ms.
    await expect.poll(async () => {
      const note = (await view()).note!
      return Math.max(Math.abs(note.x - saved.boxes.note.x), Math.abs(note.y - saved.boxes.note.y))
    }).toBeLessThan(1)
    const note = (await view()).note!
    await expect.poll(async () => {
      log.outlines = await page.locator('[data-testid="program-workspace"] polygon[data-author-affordance="text"]').evaluateAll(elements =>
        elements.map(el => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return { x, y, width, height }
        }))
      const matching = log.outlines.filter((box: typeof note) =>
        Math.abs(box.width - note.width) < 3 && Math.abs(box.height - note.height) < 3)
      return matching.length > 0 && matching.every((box: typeof note) => Math.abs(box.x - note.x) < 3 && Math.abs(box.y - note.y) < 3)
    }).toBe(true)
    const cold = await snap('cold')
    expect(cold.project).toEqual(onDisk)
    if (process.env.GLX_RAIN_OUTLINE_ONLY === 'yes') {
      log.scope = 'cold-open saved note and verify its live canvas outlines'
      log.ok = true
      return
    }
    await rewrite('#note b', '雨里的便签')
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await state()).undoDepth).toBe(cold.undoDepth)
    await expect.poll(async () => (await frame()).locator('#note b').textContent().catch(() => null)).toBe(caption)
    await expect.poll(async () => (await view()).note!.x).toBeCloseTo(cold.boxes.note!.x, 0)
    const undone = await snap('undo-cold-edit')
    expect(undone.project).toEqual({ ...cold.project, revision: undone.project.revision })
    await replay()
    expect((await state()).revision).toBe(undone.revision)
    expect(openCourseProjectV10Archive(readFileSync(copy)).project).toEqual(onDisk)
    log.ok = true
  } catch (e) {
    log.failure = String(e).slice(0, 1200)
    if (app) await screenshot(app, page, dir, 'error').catch(() => {})
    throw e
  } finally {
    record()
    if (app) await closeM20(app)
  }
})
