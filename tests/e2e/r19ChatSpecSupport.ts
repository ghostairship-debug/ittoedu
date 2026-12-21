import { expect, type Page } from '@playwright/test'
import { m20Row } from './helpers/g20M20Harness'
import type { Desktop } from './helpers/glxDesktopFiles'

export const switcher = (page: Page) => page.getByLabel('切换工作空间', { exact: true })

export async function switchWorkspace({ app, page }: Desktop, workspace: string) {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, workspace)
  await switcher(page).click()
  await page.getByRole('button', { name: '选择其他工作空间文件夹…', exact: true }).click()
}

export async function openNote(page: Page, name: string) {
  await m20Row(page, name).dblclick()
  const editor = page.getByRole('region', { name: '教学文档 ' + name, exact: true })
  await expect(editor).toBeVisible()
  return editor
}

export async function editNote(page: Page, name: string, text: string) {
  const editor = await openNote(page, name)
  await editor.getByRole('switch', { name: '自动保存' }).uncheck()
  await editor.getByRole('button', { name: '源码', exact: true }).click()
  const source = editor.getByRole('textbox', { name: '正文源文编辑' })
  await source.focus()
  await source.press('Control+a')
  await page.keyboard.insertText(text)
  return { editor, source }
}

export async function preset(page: Page, name: string) {
  await page.getByLabel('布局', { exact: true }).click()
  await page.getByRole('button', { name, exact: true }).click()
}
