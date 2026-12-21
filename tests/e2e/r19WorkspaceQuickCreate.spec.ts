import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bar, filesFixture, newTab, tabs, withFiles } from './helpers/glxDesktopFiles'
import { switcher, switchWorkspace } from './r19ChatSpecSupport'

const normalize = (value: string) => value.replace(/\\/g, '/').toLowerCase()

test('新建入口打开 GLX 和命名 Markdown，首存和关闭保存分别绑定正确文件', async ({}, info) => {
  const fixture = filesFixture(info)
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await switchWorkspace(desktop, fixture.workspace)
    await expect(switcher(page)).toHaveAttribute('title', fixture.workspace)
    await newTab(page, '新建 果铃工程')
    await expect(bar(page)).toBeVisible()
    await app.evaluate(({ dialog }, workspace) => {
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const { buttons } = args.at(-1) as { buttons: string[] }
        const response = buttons.indexOf('保存并关闭')
        if (response < 0) throw new Error('没有保存并关闭选项')
        return { response, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const { defaultPath } = args.at(-1) as { defaultPath: string }
        const path = process.getBuiltinModule('node:path')
        return { canceled: false, filePath: path.join(workspace, path.basename(defaultPath)) }
      }) as typeof dialog.showSaveDialog
    }, fixture.workspace)
    for (const [title, saveOnClose] of [['第一节笔记', false], ['第二节笔记', true]] as const) {
      await page.getByLabel('新建标签页', { exact: true }).click()
      const menu = page.locator('.lesson-new-tab-popover')
      await menu.getByRole('button', { name: '自然语言创作', exact: true }).click()
      await menu.getByLabel('文档名', { exact: true }).fill(title)
      await menu.getByRole('button', { name: '新建 MD 文档', exact: true }).click()
      const filename = title + '.md', path = join(fixture.workspace, filename)
      const selected = tabs(page).filter({ hasText: filename })
      await expect(selected).toHaveAttribute('aria-selected', 'true')
      expect(existsSync(path)).toBe(false)
      const editor = page.getByRole('textbox', { name: '正文编辑', exact: true })
      await editor.focus()
      await page.keyboard.insertText(title + '正文')
      if (!saveOnClose) {
        await page.keyboard.press('Control+s')
        await expect.poll(() => existsSync(path)).toBe(true)
      }
      await page.getByRole('button', { name: '关闭 ' + filename, exact: true }).click()
      await expect(selected).toHaveCount(0)
      expect(readFileSync(path, 'utf8')).toContain(title + '正文')
    }
    await expect(tabs(page)).toHaveCount(1)
    await expect(bar(page)).toBeVisible()
  })
})

test('最近工作空间跨启动保持顺序，从列表移除不删除本地文件', async ({}, info) => {
  test.setTimeout(135_000)
  const fixture = filesFixture(info), workspace = fixture.workspace, other = join(fixture.directory, 'other')
  mkdirSync(other)
  const notes = join(other, 'notes.txt')
  writeFileSync(notes, '保留本地文件')
  await withFiles(fixture, async desktop => {
    await switchWorkspace(desktop, workspace)
    await expect(switcher(desktop.page)).toHaveAttribute('title', workspace)
  })
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    const recent = () => page.evaluate(async () => (await window.desktopAPI.lesson!({ operation: 'recent-workspaces' })).recent ?? [])
    await expect(switcher(page)).toHaveAttribute('title', workspace)
    expect((await recent()).map(normalize)).toEqual([normalize(workspace)])
    await switcher(page).click()
    const menu = page.getByRole('group', { name: '最近使用的工作空间' })
    await expect(menu.getByTitle(workspace, { exact: true })).toHaveAttribute('aria-pressed', 'true')
    await switcher(page).click()
    await switchWorkspace(desktop, other)
    await expect(switcher(page)).toHaveAttribute('title', other)
    expect((await recent()).map(normalize)).toEqual([other, workspace].map(normalize))
    await switcher(page).click()
    await menu.getByRole('button', { name: '删除工作空间 workspace', exact: true }).click()
    await expect(menu.getByTitle(workspace, { exact: true })).toHaveCount(0)
    await expect(switcher(page)).toHaveAttribute('title', other)
    await menu.getByRole('button', { name: '删除工作空间 other', exact: true }).click()
    await expect(switcher(page)).toHaveAttribute('title', '选择工作空间')
    expect(await recent()).toEqual([])
    expect(await page.evaluate(() => localStorage.getItem('guoling-last-workspace'))).toBeNull()
    expect(readFileSync(notes, 'utf8')).toBe('保留本地文件')
  })
})
