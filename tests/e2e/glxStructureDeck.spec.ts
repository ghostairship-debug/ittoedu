import { expect, test, type ElectronApplication, type Frame, type Page } from '@playwright/test'
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { componentSurface, componentSurfaces, type CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import { bounds, center, docState, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'
import { inspectStaticArtifacts } from './helpers/glxStaticArtifactFacts20261020'

const prompt = '水蒸气看得见吗？'
const answer = '水蒸气是看不见的。'
const newTitle = '追问 · 水蒸气'
const revealTitle = '揭晓答案'
const pages = (project: CourseProjectV10) => componentSurfaces(project).map(({ id, title, kind, designSize, presentation, childIds }) => ({
  id, title, kind, designSize, childIds, states: presentation?.states.map(state => ({ id: state.id, title: state.title, overrides: Object.keys(state.overrides) })),
}))

test.use({ video: 'off', screenshot: 'off', trace: 'off' })
test('edit an authored rain lesson on the slide canvas, present the saved copy and export selected slides', async ({}, info) => {
  const source = process.env.GLX_DECK_INPUT, dir = process.env.GLX_RECEIPT
  test.skip(!source || !dir)
  if (!source || !dir) return
  test.setTimeout(180_000)
  const name = '一场雨去了哪里-课堂追问.glx', workspace = join(dir, 'workspace'), copy = join(workspace, name)
  mkdirSync(dir)
  mkdirSync(workspace)
  copyFileSync(source, copy, constants.COPYFILE_EXCL)
  const disk = () => openCourseProjectV10Archive(readFileSync(copy)).project
  const steps: unknown[] = [], errors: string[] = []
  const record = (op: string, facts: object = {}) => {
    steps.push({ op, at: new Date().toISOString(), ...facts })
    writeFileSync(join(dir, 'deck.json'), JSON.stringify({ source, copy, errors, steps }, null, 2))
  }
  let app: ElectronApplication | undefined, page!: Page, id!: string
  const read = () => docState(page, id)
  const shot = (label: string) => screenshot(app!, page, dir, label)
  const editor = () => page.locator('.course-editor-frame:visible')
  const toolbar = (name: string) => editor().getByRole('button', { name, exact: true })
  const card = (key: string) => editor().getByTestId('bottom-scene-' + key)
  const main = (key: string) => card(key).locator('.bottom-scene-card__main')
  const command = async (key: string, name: string) => {
    await main(key).click({ button: 'right' })
    await page.getByRole('menu', { name: '页面操作' }).getByRole('menuitem', { name, exact: true }).click()
  }
  const launch = async (phase: 'edit' | 'cold') => {
    const opened = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(phase) })
    app = opened.app
    page = opened.page
    page.on('pageerror', error => errors.push(error.message))
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    const { project, ...history } = await read()
    record(phase, { pid: app.process().pid, ...history, roots: project.rootIds, pages: pages(project) })
    expect(project).toEqual(disk())
    expect(history.dirty).toBe(false)
    await expect(editor().locator('.bottom-scene-card')).toHaveCount(project.rootIds.length)
    return project
  }
  const order = async (step: string, expected: string[]) => {
    await expect.poll(async () => (await read()).project.rootIds).toEqual(expected)
    await expect.poll(() => editor().locator('.bottom-scene-card').evaluateAll(cards => cards.map(c => c.getAttribute('data-testid'))))
      .toEqual(expected.map(key => 'bottom-scene-' + key))
    const { project, ...history } = await read()
    record(step, { ...history, roots: project.rootIds })
    return project
  }
  const typeText = async (text: string) => {
    const overlay = page.locator('.text-edit-overlay[data-component-professional-editor]:visible')
    const input = overlay.locator('[contenteditable="true"], textarea').first()
    await input.press('Control+a')
    await page.keyboard.insertText(text)
    await input.press('Escape')
    await expect(overlay).toBeHidden()
  }
  const author = async () => {
    const original = await launch('edit')
    await shot('01-original')
    expect(pages(original).map(p => p.kind)).toEqual(['slide', 'slide', 'slide', 'slide'])
    const [intro, diagram, quiz, field] = original.rootIds
    await main(diagram).click()
    await command(diagram, '创建副本')
    await expect.poll(async () => (await read()).project.rootIds.length).toBe(5)
    const duplicate = (await read()).project.rootIds[2]
    const copied = await order('duplicated', [intro, diagram, duplicate, quiz, field])
    const from = componentSurface(original, diagram)!, to = componentSurface(copied, duplicate)!
    expect(to.childIds.length).toBeGreaterThanOrEqual(from.childIds.length)
    expect(to.childIds.filter(key => from.childIds.includes(key))).toEqual([])
    expect(copied.instances[to.childIds[0]].data).toEqual(original.instances[from.childIds[0]].data)
    await command(diagram, '在此页后新建演示页')
    await expect.poll(async () => (await read()).project.rootIds.length).toBe(6)
    const insert = (await read()).project.rootIds[2]
    const beforeMove = [intro, diagram, insert, duplicate, quiz, field]
    const afterMove = [intro, diagram, insert, quiz, duplicate, field]
    await order('inserted', beforeMove)
    await command(duplicate, '后移')
    await order('moved', afterMove)
    await toolbar('撤销').click()
    await order('undo move', beforeMove)
    await toolbar('重做').click()
    await order('redo move', afterMove)
    await main(insert).click()
    await expect(main(insert)).toHaveAttribute('aria-current', 'page')
    await command(insert, '重命名')
    const title = card(insert).getByRole('textbox', { name: '页面名称' })
    await title.fill(newTitle)
    await title.press('Enter')
    await expect(main(insert)).toHaveAttribute('title', newTitle)
    await toolbar('插入').click()
    await toolbar('添加文字').click()
    await typeText(prompt)
    const text = editor().locator('.canvas-stage [data-text-component-content]:visible').filter({ hasText: prompt })
    await expect(text).toBeVisible()
    const item = componentSurface((await read()).project, insert)!.childIds[0]
    await shot('02-question')
    await card(insert).getByRole('button', { name: '新建场景状态' }).click()
    const reveal = card(insert).getByRole('button', { name: /新状态，命名状态/ })
    await expect(reveal).toHaveAttribute('aria-pressed', 'true')
    await reveal.click({ button: 'right' })
    await page.getByRole('menu', { name: '状态操作' }).getByRole('menuitem', { name: '重命名' }).click()
    const stateName = card(insert).getByRole('textbox', { name: '状态名称' })
    await stateName.fill(revealTitle)
    await stateName.press('Enter')
    await expect(card(insert).getByRole('button', { name: /揭晓答案，命名状态/ })).toHaveAttribute('aria-pressed', 'true')
    const box = await text.boundingBox()
    if (!box) throw Error('追问文字未显示')
    await page.mouse.dblclick(box.x + 25, box.y + box.height / 2, { delay: 55 })
    await typeText(answer)
    await expect(editor().locator('.canvas-stage [data-text-component-content]:visible').filter({ hasText: answer })).toBeVisible()
    const edited = (await read()).project
    const changed = componentSurface(edited, insert)!.presentation!.states[0]
    expect(JSON.stringify(changed.overrides[item].data)).toContain(answer)
    expect(JSON.stringify(edited.instances[item].data)).toContain(prompt)
    expect(componentSurface(edited, diagram)).toEqual(from)
    await shot('03-reveal')
    await toolbar('保存').click()
    await expect.poll(async () => (await read()).dirty).toBe(false)
    const { project, ...history } = await read()
    expect(disk()).toEqual(project)
    record('saved', { ...history, pages: pages(project), insert, duplicate, changed })
    await closeM20(app!)
    app = undefined
    return project
  }

  const present = async (saved: CourseProjectV10) => {
    const [intro, diagram, insert, quiz, duplicate, field] = saved.rootIds
    await toolbar('整课预览').click()
    const host = page.getByTestId('course-preview-host')
    const next = () => page.getByTestId('course-preview-next').click()
    const visit = async (key: string) => {
      const slide = host.locator('[data-component-surface="' + key + '"]')
      if (key !== intro) await next()
      await expect(slide).toBeVisible()
      await expect(page.getByTestId('course-preview-feedback')).toBeHidden()
      record('present', { key, title: componentSurface(saved, key)!.title })
      return slide
    }
    // Only a visible frame inside the presentation counts. The underlying canvas and thumbnails also mount web content.
    const web = async (key: string, selector: string) => {
      await visit(key)
      let found: Frame | undefined
      await expect.poll(async () => {
        for (const frame of page.frames()) {
          if (!await frame.locator(selector).first().isVisible().catch(() => false)) continue
          let outer = frame
          while (outer.parentFrame()?.parentFrame()) outer = outer.parentFrame()!
          if (!outer.parentFrame()) continue
          const embed = await outer.frameElement()
          if (await embed.isVisible() && await embed.evaluate((el, key) =>
            el instanceof Element && el.closest('[data-testid="course-preview-host"]') && el.closest('[data-component-surface]')?.getAttribute('data-component-surface') === key, key)) {
            found = frame
            return true
          }
        }
        return false
      }).toBe(true)
      return found!
    }
    const showDiagram = async (key: string, label: string) => {
      const slide = await web(key, '.steps')
      const cards = slide.locator('.card h2:visible')
      await expect(cards).toHaveText(['蒸发 → 凝结', '云滴变大 → 降水'])
      record('diagram before interaction', { key, titles: await cards.allInnerTexts(), buttons: await slide.locator('button').count() })
      await shot(label)
    }
    const first = await web(intro, '.question')
    await expect(first.locator('.title')).toHaveText('一场雨去了哪里？')
    await shot('04-opening')
    await showDiagram(diagram, '05-water')
    const question = await visit(insert)
    await expect(question.locator('[data-text-component-content]')).toHaveText(prompt)
    await shot('06-ask')
    await next()
    await expect(question.locator('[data-text-component-content]')).toHaveText(answer)
    record('new reveal', { prompt, answer })
    await shot('07-explain')
    const controls = await web(quiz, '#feedback')
    const status = controls.getByRole('status')
    const initial = '选择 A、B 或 C，看看你的理由是否正确。'
    await expect(status).toHaveText(initial)
    record('quiz before interaction', { note: await controls.locator('.note:visible').allInnerTexts() })
    await shot('08-quiz')
    const respond = async (selector: string, feedback: string, label: string) => {
      const box = (await bounds(controls, { button: selector })).button
      const point = center(box)
      await page.mouse.click(point.x, point.y)
      await expect(status).toBeVisible()
      await expect(status).toHaveText(feedback)
      record('quiz', { point, button: box.text, feedback: await status.innerText() })
      await shot(label)
    }
    await respond('.choices button:nth-child(2)', '还差一点：水不会凭空消失。想想它能否变成看不见的水蒸气？', '08-incorrect')
    await respond('#retry', initial, '09-retry')
    await expect(controls.locator('#retry')).toBeHidden()
    await respond('.choices button:first-child', '答对了！太阳供能，液态水蒸发成水蒸气进入空气；水只是换了形态和位置。', '10-correct')
    await showDiagram(duplicate, '11-recap')
    await web(field, '.maptitle')
    await shot('12-fieldwork')
    await page.getByRole('button', { name: '关闭预览', exact: true }).click()
    await expect(host).toBeHidden()
  }

  const exportPages = async (saved: CourseProjectV10) => {
    const pptx = join(dir, '追问与回顾.pptx')
    await app!.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ filePath, canceled: false }) }, pptx)
    await editor().getByTestId('export-menu-trigger').click()
    await editor().getByTestId('export-settings').click()
    const modal = page.getByRole('dialog', { name: '导出设置' })
    await modal.getByLabel('导出格式').selectOption('pptx')
    const recap = componentSurface(saved, saved.rootIds[4])!
    for (const slide of componentSurfaces(saved)) {
      if (slide.title !== newTitle && slide.id !== recap.id) await modal.getByRole('checkbox', { name: '导出 ' + slide.title, exact: true }).uncheck()
    }
    await modal.getByRole('button', { name: '上移 ' + recap.title, exact: true }).click()
    const selected = await modal.locator('input:checked').evaluateAll(boxes => boxes.map(box => box.parentElement?.textContent))
    expect(selected).toEqual([recap.title, newTitle])
    await shot('13-selected')
    await modal.getByRole('button', { name: '导出', exact: true }).click()
    const preflight = page.getByRole('alertdialog', { name: /PPTX 导出预检/ })
    let accepted = false
    await expect.poll(async () => {
      if (existsSync(pptx)) return statSync(pptx).size
      if (!accepted && await preflight.isVisible()) {
        accepted = true
        record('preflight', { details: await preflight.innerText() })
        await preflight.getByRole('button', { name: '继续导出' }).click()
      }
      return 0
    }, { timeout: 45_000 }).toBeGreaterThan(0)
    const { artifacts } = await inspectStaticArtifacts({ files: [pptx], outputDirectory: dir, python: '', pdftoppm: '' })
    const file = artifacts[0]
    if (file.kind !== 'pptx') throw Error('缺少 PPTX')
    expect(file.pageCount).toBe(2)
    expect(file.slides[0].pictures + file.slides[0].nativeTextRuns).toBeGreaterThan(0)
    expect(file.slides[0].text).not.toContain(prompt)
    expect(file.slides[1].text).toContain(prompt)
    expect(file.slides[1].text).not.toContain(answer)
    record('exported', { selected, pptx, slides: file.slides })
  }

  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    const saved = await author()
    const cold = await launch('cold')
    expect(cold).toEqual(saved)
    const before = await read()
    await present(cold)
    await exportPages(cold)
    expect(await read()).toEqual(before)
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
