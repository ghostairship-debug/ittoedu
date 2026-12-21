import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesFixture, withFiles } from './helpers/glxDesktopFiles'
import { switcher, switchWorkspace } from './r19ChatSpecSupport'

const sessions = (page: Page) => page.getByRole('region', { name: '会话管理区' })
const composer = (page: Page) => page.getByLabel('给果铃AI发消息', { exact: true })
const row = (page: Page, name: string) => sessions(page).getByRole('button', { name, exact: true })

async function startDraft(page: Page, folder: string, title: string) {
  await expect(switcher(page)).toHaveAttribute('title', folder)
  const rail = sessions(page).getByRole('complementary', { name: '会话列表' })
  await rail.getByRole('button', { name: '管理会话 新会话', exact: true }).click()
  await rail.getByRole('menuitem', { name: '重命名', exact: true }).click()
  await rail.getByRole('textbox', { name: '重命名 新会话' }).fill(title)
  await rail.getByRole('button', { name: '保存', exact: true }).click()
  await expect(row(page, title)).toHaveAttribute('aria-current', 'page')
  await expect(composer(page)).toHaveValue('')
  const draft = title + '的未发送草稿'
  await composer(page).fill(draft)
  await rail.getByRole('textbox', { name: '搜索会话' }).click()
  await expect.poll(() => page.evaluate(async ({ folder, title }) => {
    const api = window.desktopAPI.execution!
    const { workspace } = await api.workspace(folder)
    return (await api.conversations(workspace.workspaceId)).find(item => item.title === title)?.inputDraft
  }, { folder, title })).toBe(draft)
}

test('资源管理器在会话列表上方，跨工作空间切换和冷开都隔离会话及未发送草稿', async ({}, info) => {
  const fixture = filesFixture(info), other = join(fixture.directory, 'other')
  mkdirSync(other)
  const first = '九年级物理', second = '七年级生物'
  writeFileSync(join(fixture.workspace, first + '.md'), '# ' + first)
  writeFileSync(join(other, second + '.md'), '# ' + second)
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await switchWorkspace(desktop, fixture.workspace)
    await startDraft(page, fixture.workspace, first)
    const files = page.getByRole('region', { name: '资源管理器' })
    await expect(files).toContainText(first + '.md')
    expect((await files.boundingBox())!.y).toBeLessThan((await sessions(page).boundingBox())!.y)
    await switchWorkspace(desktop, other)
    await startDraft(page, other, second)
    await expect(files).toContainText(second + '.md')
    await expect(row(page, first)).toHaveCount(0)
  })
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await expect(switcher(page)).toHaveAttribute('title', other)
    await row(page, second).click()
    await expect(composer(page)).toHaveValue(second + '的未发送草稿')
    await expect(row(page, first)).toHaveCount(0)
    await switchWorkspace(desktop, fixture.workspace)
    await row(page, first).click()
    await expect(composer(page)).toHaveValue(first + '的未发送草稿')
    await expect(row(page, second)).toHaveCount(0)
  })
})
