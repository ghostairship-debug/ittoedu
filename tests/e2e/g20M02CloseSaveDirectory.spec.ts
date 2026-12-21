import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { chooseM20Workspace, m20Row } from './helpers/g20M20Harness'
import { edit, filesFixture, html, newTab, saved, tabs, withFiles } from './helpers/glxDesktopFiles'

test('M02 授权另一目录后，关闭文档和退出窗口仍默认保存到所选子目录', async ({}, info) => {
  const fixture = filesFixture(info)
  const workspaceA = fixture.workspace, selected = join(workspaceA, 'sub'), workspaceB = join(fixture.directory, 'B')
  mkdirSync(selected); mkdirSync(workspaceB)
  const tabPath = join(selected, '关闭标签首存.md'), coursePath = join(selected, '关闭工程首存.glx')
  await withFiles(fixture, async ({ app, page }) => {
    await chooseM20Workspace(app, page, workspaceA)
    await m20Row(page, 'sub').click()
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }) }, workspaceB)
    const authorizedB = await page.evaluate(() => window.desktopAPI.lesson!({ operation: 'choose-workspace' }))
    expect(authorizedB.directory).toBe(workspaceB)
    await expect(page.getByLabel('切换工作空间', { exact: true })).toHaveAttribute('title', workspaceA)

    await app.evaluate(({ dialog }, paths) => {
      const state = globalThis as typeof globalThis & { m02CloseSaveDialogs?: { defaultPath?: string; extension?: string }[] }
      state.m02CloseSaveDialogs = []
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const options = args.at(-1) as { buttons: string[] }
        const response = options.buttons.findIndex(label => ['退出', '保存全部并关闭', '保存并关闭'].includes(label))
        if (response === -1) throw new Error('未知关闭选项 ' + options.buttons.join(','))
        return { response, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync
      dialog.showSaveDialog = (async (...args: any[]) => {
        const options = args.at(-1) as { defaultPath?: string; filters?: { extensions: string[] }[] }
        state.m02CloseSaveDialogs!.push({ defaultPath: options.defaultPath, extension: options.filters?.[0]?.extensions?.[0] })
        return state.m02CloseSaveDialogs!.length === 1
          ? { canceled: false, filePath: paths.tabPath }
          : state.m02CloseSaveDialogs!.length === 2
            ? { canceled: false, filePath: paths.coursePath }
            : { canceled: true }
      }) as typeof dialog.showSaveDialog
    }, { tabPath, coursePath })

    await newTab(page, '新建 MD 文档')
    const editor = page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })
    await editor.click()
    await page.keyboard.type('关闭标签后保存到子目录')
    await page.getByRole('button', { name: /^关闭 .*\.md$/ }).click()
    await expect.poll(() => existsSync(tabPath)).toBe(true)
    expect(readFileSync(tabPath, 'utf8')).toContain('关闭标签后保存到子目录')
    const firstDialogs = await app.evaluate(() => (globalThis as any).m02CloseSaveDialogs as { defaultPath?: string; extension?: string }[])
    expect(firstDialogs).toHaveLength(1)
    expect(firstDialogs[0]?.extension).toBe('md')
    expect(dirname(firstDialogs[0]?.defaultPath ?? '').toLowerCase()).toBe(selected.toLowerCase())
    await expect(tabs(page)).toHaveCount(0)

    await newTab(page, '新建 果铃工程')
    await edit(page, '关闭前修改')
    await page.getByRole('button', { name: /^关闭 .*\.glx$/ }).click()
    await expect(tabs(page)).toHaveCount(0)
    expect((await saved(coursePath)).source).toBe(html('关闭前修改'))
    const courseDialogs = await app.evaluate(() => (globalThis as any).m02CloseSaveDialogs as { defaultPath?: string; extension?: string }[])
    expect(courseDialogs).toHaveLength(2)
    expect(courseDialogs[1]?.extension).toBe('glx')
    expect(dirname(courseDialogs[1]?.defaultPath ?? '').toLowerCase()).toBe(selected.toLowerCase())

    await newTab(page, '新建 MD 文档')
    const closingEditor = page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })
    await closingEditor.click()
    await page.keyboard.type('窗口关闭前仍保留这份草稿')
    const untitled = await page.evaluate(async () => (await window.desktopAPI.documents!.list())
      .find(snapshot => snapshot.binding.kind === 'untitled' && snapshot.model.kind === 'markdown'))
    if (!untitled) throw new Error('Window-close draft is not an untitled Markdown session')
    await expect.poll(() => page.evaluate(async id => (await window.desktopAPI.documents!.read(id)).dirty, untitled.documentId)).toBe(true)
    const mainWindow = await app.browserWindow(page)
    await mainWindow.evaluate(win => { win.close() })
    await expect.poll(async () => (await app.evaluate(() => (globalThis as any).m02CloseSaveDialogs as unknown[])).length).toBe(3)
    const dialogs = await app.evaluate(() => (globalThis as any).m02CloseSaveDialogs as { defaultPath?: string; extension?: string }[])
    expect(dialogs[2]?.extension).toBe('md')
    expect(dirname(dialogs[2]?.defaultPath ?? '').toLowerCase()).toBe(selected.toLowerCase())
    await expect.poll(async () => (await page.evaluate(id => window.desktopAPI.documents!.read(id), untitled.documentId)).dirty).toBe(true)
    await expect(closingEditor).toContainText('窗口关闭前仍保留这份草稿')
  })
})
