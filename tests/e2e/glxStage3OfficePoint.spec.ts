import { expect, test, type Locator, type Page } from '@playwright/test'
import { join } from 'node:path'
import { glx } from '../helpers/ticketProject'
import { active, filesFixture, openFile, save, withFiles } from './helpers/glxDesktopFiles'
import { createTicketProject, type TicketLayout } from './helpers/ticketAuthor'

test.use({ trace: 'off', video: 'off' })

const original = (page: Page, path: string) => active(page).locator('iframe.glx-frame[title="' + path + '"]')
const wordTitle = '晚场售票简报', slideTitle = '晚场票房'
const newWord = wordTitle + '（复核）', newSlide = '晚场收入'

// The canvas receives the double click. Use the text bounds in its scaled,
// isolated preview without selecting a paragraph or shape in the editor.
async function openText(page: Page, frame: Locator, text: string) {
  const visible = frame.contentFrame().getByText(text, { exact: true })
  await expect(visible).toBeVisible({ timeout: 20_000 })
  const point = await visible.evaluate(node => {
    const box = node.getBoundingClientRect()
    return { x: (box.left + box.width / 2) / innerWidth, y: (box.top + box.height / 2) / innerHeight }
  })
  const bounds = (await frame.boundingBox())!
  await page.mouse.dblclick(bounds.x + point.x * bounds.width, bounds.y + point.y * bounds.height)
  const editor = page.getByRole('region', { name: '原件编辑' })
  await expect(editor).toBeVisible()
  return editor
}

async function finish(editor: Locator) {
  await editor.locator('.glx-office-actions').getByRole('button', { name: '完成', exact: true }).click()
  await expect(editor).toBeHidden()
}

async function checkBoth(page: Page, { doc, ppt }: TicketLayout) {
  const word = original(page, doc).contentFrame()
  await expect(word.locator('[data-paragraph-index="1"]')).toHaveText(newWord, { timeout: 20_000 })
  await expect(word.locator('[data-paragraph-index="0"]')).toContainText('星河剧场')
  const slide = original(page, ppt).contentFrame().locator('body')
  await expect(slide).toContainText(newSlide)
  await expect(slide).toContainText('售票中')
  await expect(slide).not.toContainText(slideTitle)
}

test('票房同稿双击 Word 第二段和 PPT 标题，按命中位置深编后保存冷开', async ({}, info) => {
  test.setTimeout(180_000)
  const files = filesFixture(info), file = join(files.workspace, glx)
  let layout: TicketLayout
  await withFiles(files, async ({ page, app }) => {
    await page.context().setOffline(true)
    layout = await createTicketProject(page, app, file, info.outputPath('fixture'))
    const word = await openText(page, original(page, layout.doc), wordTitle)
    const paragraph = word.getByRole('textbox', { name: '第 2 段', exact: true })
    await expect(paragraph).toHaveText(wordTitle)
    await expect.poll(() => paragraph.evaluate(node => node.contains(getSelection()?.anchorNode ?? null))).toBe(true)
    await page.keyboard.press('End')
    await page.keyboard.insertText('（复核）')
    await expect(paragraph).toHaveText(newWord)
    await finish(word)
    const ppt = await openText(page, original(page, layout.ppt), slideTitle)
    await expect(ppt.getByTestId('pptx-edit-surface')).toBeVisible()
    await expect(ppt.getByLabel('幻灯片文字', { exact: true })).toHaveCount(0)
    await ppt.getByRole('button', { name: '精细属性', exact: true }).click()
    const field = ppt.getByLabel('对象文字', { exact: true })
    await expect(field).toHaveValue(slideTitle)
    await ppt.getByRole('button', { name: '快速改字', exact: true }).click()
    await expect(ppt.getByLabel('幻灯片文字', { exact: true })).toHaveValue(slideTitle)
    await ppt.getByRole('button', { name: '完整编辑', exact: true }).click()
    await ppt.getByRole('button', { name: '精细属性', exact: true }).click()
    await expect(field).toHaveValue(slideTitle)
    await field.fill(newSlide)
    await ppt.getByRole('button', { name: '应用修改', exact: true }).click()
    await expect(ppt.locator('.glx-office-actions')).not.toContainText('正在更新')
    await finish(ppt)
    await checkBoth(page, layout)
    await save(page)
  })
  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    await desktop.page.context().setOffline(true)
    await openFile(desktop, file)
    await checkBoth(desktop.page, layout)
    const ppt = await openText(desktop.page, original(desktop.page, layout.ppt), newSlide)
    await ppt.getByRole('button', { name: '精细属性', exact: true }).click()
    const field = ppt.getByLabel('对象文字', { exact: true })
    await expect(field).toHaveValue(newSlide)
    await field.fill(newSlide + '（复核）')
    await ppt.getByRole('button', { name: '应用修改', exact: true }).click()
    await finish(ppt)
    await expect(original(desktop.page, layout.ppt).contentFrame().locator('body')).toContainText(newSlide + '（复核）')
    await save(desktop.page)
  })
})
