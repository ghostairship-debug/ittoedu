import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { edit, filesFixture, heading, html, openFile, projectFile, save, saveAs, saved, snapshot, tab, tabs, withFiles } from './helpers/glxDesktopFiles'

test('M02-T05 GLX 另存保留会话与历史，独立副本可单独编辑和冷开', async ({}, info) => {
  // Two desktop launches and both cold opens share this test's overall budget.
  test.setTimeout(120_000)
  const fixture = filesFixture(info)
  const source = join(fixture.workspace, '初稿.glx'), moved = join(fixture.workspace, '另存.glx'), copy = join(fixture.workspace, '副本.glx')
  const projectId = await projectFile(source, '初稿')
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openFile(desktop, source)
    await edit(page, '另存前')
    const { documentId, epoch, revision, undoDepth } = await snapshot(page, source)
    expect(undoDepth).toBeGreaterThan(0)
    await saveAs(desktop, moved)
    await expect(tab(page, moved)).toHaveAttribute('aria-selected', 'true')
    expect(await snapshot(page, moved)).toMatchObject({ documentId, epoch, revision, undoDepth, dirty: false })
    expect(await saved(source)).toEqual({ projectId, source: html('初稿'), notes: '初稿' })
    expect(await saved(moved)).toEqual({ projectId, source: html('另存前'), notes: '初稿' })
    await saveAs(desktop, copy, true)
    await expect(tabs(page)).toHaveCount(1)
    await expect(tab(page, moved)).toHaveAttribute('aria-selected', 'true')
    expect(await saved(copy)).toMatchObject({ source: html('另存前'), notes: '初稿' })
    expect((await saved(copy)).projectId).not.toBe(projectId)
    await openFile(desktop, copy)
    const second = await snapshot(page, copy)
    expect(second.documentId).not.toBe(documentId)
    expect(second.undoDepth).toBe(0)
    await edit(page, '副本已改')
    await save(page)
    expect(await snapshot(page, moved)).toMatchObject({ documentId, undoDepth, dirty: false })
    expect((await saved(source)).source).toBe(html('初稿'))
  })
  await withFiles(fixture, async desktop => {
    await openFile(desktop, moved)
    await expect(heading(desktop.page)).toHaveText('另存前')
    await openFile(desktop, copy)
    await expect(heading(desktop.page)).toHaveText('副本已改')
    await expect(tabs(desktop.page)).toHaveCount(2)
  })
})
