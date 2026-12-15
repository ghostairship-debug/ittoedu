import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { componentSurface, type CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import { bounds, canvasFrame, docState, editText, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

const labels = ['STEP 1 · 水汽上升', 'STEP 2 · 水回到地面']
const original = '蒸发 → 凝结', replacement = '水蒸发 → 水蒸气凝结', second = '云滴变大 → 降水'
const cards = '.steps > article.card'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test('edit only STEP 1 of the rain diagram, reopen and navigate the named states in both directions', async ({}, info) => {
  const source = process.env.GLX_DECK_INPUT, dir = process.env.GLX_RECEIPT
  test.skip(!source || !dir)
  if (!source || !dir) return
  test.setTimeout(160_000)
  const workspace = join(dir, 'workspace'), name = '雨后-第一步改字.glx', copy = join(workspace, name)
  mkdirSync(dir)
  mkdirSync(workspace)
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const disk = () => openCourseProjectV10Archive(readFileSync(copy)).project
  const seed = disk(), [intro, slide] = seed.rootIds
  const presentation = (project: CourseProjectV10) => componentSurface(project, slide)!.presentation!
  const web = componentSurface(seed, slide)!.childIds[0]
  const steps: unknown[] = [], errors: string[] = []
  const record = (op: string, data: object = {}) => {
    steps.push({ op, ...data })
    writeFileSync(join(dir, 'reveal.json'), JSON.stringify({ source, copy, slide, web, steps, errors }, null, 2))
  }
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const read = () => docState(page, id)
  const shot = (label: string) => screenshot(app!, page, dir, label)
  const editor = () => page.locator('.course-editor-frame:visible')
  const toolbar = (name: string) => editor().getByRole('button', { name, exact: true })
  const card = (key: string) => editor().getByTestId('bottom-scene-' + key)
  const state = (index: number) => card(slide).getByRole('button', { name: [/^母版，/, /^STEP 1 · 水汽上升，命名状态/, /^STEP 2 · 水回到地面，命名状态/][index] })
  const launch = async (phase: 'edit' | 'cold') => {
    const opened = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(phase) })
    app = opened.app
    page = opened.page
    page.on('pageerror', error => errors.push(error.message))
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    const { project, ...history } = await read()
    record(phase, { ...history, pid: app.process().pid, titles: presentation(project).states.map(s => s.title) })
    expect(history.dirty).toBe(false)
    expect(project).toEqual(disk())
    await card(slide).locator('.bottom-scene-card__main').click()
    return project
  }

  // A hidden card is still in the Web document. Verify both the authored pair and the visible headings.
  const visible = async (label: string, expected: string[], preview = false) => {
    await expect.poll(async () => {
      const frame = await canvasFrame(page, '.steps')
      if (preview) {
        let outer = frame
        while (outer.parentFrame()?.parentFrame()) outer = outer.parentFrame()!
        const owner = await outer.frameElement()
        const inPreview = await owner.evaluate((el, key) => el instanceof Element && !!el.closest('[data-testid="course-preview-host"]')
          && el.closest('[data-component-surface]')?.getAttribute('data-component-surface') === key, slide)
        await owner.dispose()
        if (!inPreview) return 'not the preview slide'
      }
      return frame.locator(cards + ' h2:visible').allInnerTexts().catch(() => null)
    }, { message: label }).toEqual(expected)
    const frame = await canvasFrame(page, '.steps')
    await expect(frame.locator(cards + ' .num')).toHaveText(labels)
    const headings = await frame.locator(cards + ' h2:visible').allInnerTexts()
    const { project, ...history } = await read()
    record(label, { ...history, headings, active: preview ? 'preview' : await card(slide).locator('.bottom-scene-card__state[aria-pressed=true]').innerText(),
      step1Overrides: Object.keys(presentation(project).states[0].overrides[web]) })
    await shot(label)
    return frame
  }
  const select = async (index: number, label: string, first = original) => {
    await state(index).click()
    await expect(state(index)).toHaveAttribute('aria-pressed', 'true')
    return visible(label, index === 1 ? [first] : [original, second])
  }
  const checkEdit = (project: CourseProjectV10) => {
    expect(project.instances[web]).toEqual(seed.instances[web])
    const [one, two] = presentation(project).states
    expect(two).toEqual(presentation(seed).states[1])
    expect(JSON.stringify(one.overrides[web].data)).toContain(replacement)
  }
  const present = async () => {
    // Leave the underlying editor on the opening slide. Only the preview should now contain the diagram.
    await card(intro).locator('.bottom-scene-card__main').click()
    await expect(card(intro).locator('.bottom-scene-card__main')).toHaveAttribute('aria-current', 'page')
    await toolbar('整课预览').click()
    const host = page.getByTestId('course-preview-host')
    await expect(host.locator('[data-component-surface="' + intro + '"]')).toBeVisible()
    const step = async (direction: 'next' | 'previous', label: string, expected: string[]) => {
      await page.getByTestId('course-preview-' + direction).click()
      await expect(host.locator('[data-component-surface="' + slide + '"]')).toBeVisible()
      await expect(page.getByTestId('course-preview-feedback')).toBeHidden()
      await visible(label, expected, true)
    }
    const initial = presentation(seed).initialStateId
    if (!initial) await step('next', '11-preview-start', [])
    await step('next', '12-preview-first', [replacement])
    await step('next', '13-preview-both', [original, second])
    await step('previous', '14-back-first', [replacement])
    if (!initial) await step('previous', '15-back-start', [])
    await page.getByRole('button', { name: '关闭预览', exact: true }).click()
    await expect(host).toBeHidden()
  }

  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    expect(seed.rootIds).toHaveLength(4)
    expect(presentation(seed).states.map(s => s.title)).toEqual(labels)
    record('source', { definition: seed.instances[web].definitionId, presentation: presentation(seed) })
    await launch('edit')
    await select(0, '01-master')
    await select(2, '02-both')
    const frame = await select(1, '03-first')
    const before = await read()
    const { title } = await bounds(frame, { title: cards + ':first-child h2' })
    const point = { x: title.x + title.width * 0.1, y: title.y + title.height / 2 }
    record('double-click', { title, point, replacement })
    await editText(page, point, replacement)
    await visible('04-edited', [replacement])
    const edited = await read()
    expect(edited.undoDepth).toBe(before.undoDepth + 1)
    checkEdit(edited.project)
    await toolbar('撤销').click()
    await visible('05-undo', [original])
    // Undo and redo restore content while the project revision keeps increasing.
    expect((await read()).project.instances).toEqual(before.project.instances)
    await toolbar('重做').click()
    await visible('06-redo', [replacement])
    const redone = (await read()).project
    expect(redone.instances).toEqual(edited.project.instances)
    await select(0, '07-unchanged-master')
    await select(2, '08-unchanged-both')
    await toolbar('保存').click()
    await expect.poll(async () => (await read()).dirty).toBe(false)
    const saved = disk()
    checkEdit(saved)
    // The archive may fill an absent authoring object. Compare the actual edited HTML, CSS and visibility.
    expect(presentation(saved).states[0].overrides[web]).toMatchObject(presentation(redone).states[0].overrides[web])
    record('saved', { revision: saved.revision, step1Overrides: Object.keys(presentation(saved).states[0].overrides[web]) })
    await closeM20(app!)
    app = undefined
    const reopened = await launch('cold')
    checkEdit(reopened)
    await select(1, '09-cold-first', replacement)
    await select(2, '10-cold-both')
    const beforePreview = await read()
    await present()
    expect(await read()).toEqual(beforePreview)
    expect(errors).toEqual([])
    record('passed')
  } catch (error) {
    if (app && page) await shot('failure').catch(() => {})
    record('failed', { error: String(error).slice(0, 1500) })
    throw error
  } finally {
    if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
    if (app) await closeM20(app)
  }
})
