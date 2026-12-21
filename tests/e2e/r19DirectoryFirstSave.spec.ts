import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { action, edit, filesFixture, html, newTab, saved, tabs, withFiles } from './helpers/glxDesktopFiles'

test('canonical first-save binds an untitled GLX project without creating or rebinding a conversation', async ({}, info) => {
  const fixture = filesFixture(info)
  const firstPath = join(fixture.workspace, 'first.glx')
  await withFiles(fixture, async ({ app, page }) => {
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, fixture.workspace)
    const picker = page.getByLabel('切换工作空间', { exact: true })
    await picker.click()
    await page.getByRole('button', { name: '选择其他工作空间文件夹…', exact: true }).click()
    await expect(picker).toHaveAttribute('title', fixture.workspace)
    await newTab(page, '新建 果铃工程')
    await expect(tabs(page)).toHaveCount(1)
    await edit(page, '保存前修改')
    const document = await page.evaluate(async () => (await window.desktopAPI.documents!.list())
      .find(value => value.model.resources.glx && value.dirty && value.binding.kind === 'untitled'))
    if (!document) throw new Error('新建工程未进入未保存状态')
    const conversations = () => page.evaluate(async workspace => (await window.desktopAPI.execution!.workspace(workspace))
      .conversations.map(({ conversationId, workspaceId }) => ({ conversationId, workspaceId })), fixture.workspace)
    const before = await conversations()
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, firstPath)
    await action(page, '保存').click()
    await expect(action(page, '已保存')).toBeVisible()
    await page.keyboard.press('Control+s')
    const after = await page.evaluate(id => window.desktopAPI.documents!.read(id), document.documentId)
    expect(after).toMatchObject({ documentId: document.documentId, dirty: false, binding: { kind: 'file', path: firstPath } })
    expect(await saved(firstPath)).toMatchObject({ projectId: JSON.parse(document.model.source).projectId, source: html('保存前修改') })
    expect(await conversations()).toEqual(before)
  })
})
