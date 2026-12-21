import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseM20Workspace } from './helpers/g20M20Harness'
import { filesFixture, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'
import { editNote, openNote, switcher, switchWorkspace } from './r19ChatSpecSupport'

const name = '备课笔记.md'
const original = '# 备课笔记\n\n原始一行。\n'
const current = '# 备课笔记\n\n教师修订稿。\n'

test('切换工作空间不能覆盖未处理的文档冲突，选择保留后允许保存', async ({}, info) => {
  const fixture = filesFixture(info)
  const note = join(fixture.workspace, name), other = join(fixture.directory, 'other')
  mkdirSync(other)
  writeFileSync(note, original)
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await chooseM20Workspace(app, page, fixture.workspace)
    const { editor, source } = await editNote(page, name, current)
    await expect.poll(async () => (await snapshot(page, note)).model.source).toBe(current)
    writeFileSync(note, '# 备课笔记\n\n外部修订稿。\n')
    const conflict = editor.locator('aside[role="alert"]')
    await expect(conflict).toContainText('磁盘稿与当前稿在同一处有修改')
    await expect(source).toContainText('教师修订稿。')
    await switchWorkspace(desktop, other)
    await expect(page.getByText(/请先在文档标签处理未保存稿或文件冲突/)).toBeVisible()
    await expect(switcher(page)).toHaveAttribute('title', fixture.workspace)
    await expect(source).toContainText('教师修订稿。')
    expect(readFileSync(note, 'utf8')).toContain('外部修订稿。')
    await conflict.getByRole('button', { name: '此处保留当前稿', exact: true }).click()
    await expect(conflict).toHaveCount(0)
    await page.keyboard.press('Control+s')
    await expect.poll(() => readFileSync(note, 'utf8')).toBe(current)
    expect((await snapshot(page, note)).dirty).toBe(false)
  })
})

test('切换工作空间保留未存 Markdown 会话，切回后保存仍绑定原稿', async ({}, info) => {
  const fixture = filesFixture(info)
  const note = join(fixture.workspace, name), other = join(fixture.directory, 'other')
  mkdirSync(other)
  const second = join(other, name)
  writeFileSync(note, original)
  writeFileSync(second, '另一个目录的同名笔记')
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await chooseM20Workspace(app, page, fixture.workspace)
    await editNote(page, name, current)
    await expect.poll(async () => (await snapshot(page, note)).model.source).toBe(current)
    const before = await snapshot(page, note)
    await switchWorkspace(desktop, other)
    await expect(switcher(page)).toHaveAttribute('title', other)
    expect(readFileSync(note, 'utf8')).toBe(original)
    expect(await snapshot(page, note)).toMatchObject({ documentId: before.documentId, dirty: true, model: { source: current } })
    await openNote(page, name)
    await expect(tab(page, second)).toHaveAttribute('aria-selected', 'true')
    await switchWorkspace(desktop, fixture.workspace)
    await expect(switcher(page)).toHaveAttribute('title', fixture.workspace)
    await tab(page, note).click()
    await expect(page.getByRole('textbox', { name: '正文源文编辑' })).toContainText('教师修订稿。')
    await page.keyboard.press('Control+s')
    await expect.poll(() => readFileSync(note, 'utf8')).toBe(current)
    expect(readFileSync(second, 'utf8')).toBe('另一个目录的同名笔记')
  })
})
