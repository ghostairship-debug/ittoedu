import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { bar, edit, filesFixture, heading, html, openFile, projectFile, save, saved, snapshot, tab, tabs, withFiles } from './helpers/glxDesktopFiles'

test('M02-T01 同名 GLX 分别保留内嵌资源、编辑状态和撤销记录', async ({}, info) => {
  const fixture = filesFixture(info)
  const a = join(fixture.workspace, 'A', '同名.glx'), b = join(fixture.workspace, 'B', '同名.glx')
  const idA = await projectFile(a, '原件甲'), idB = await projectFile(b, '原件乙')
  expect(idA).not.toBe(idB)
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openFile(desktop, a)
    await openFile(desktop, b)
    await openFile(desktop, a)
    await expect(tabs(page)).toHaveCount(2)
    const labels = await tabs(page).allInnerTexts()
    expect(labels[0]).not.toBe(labels[1])
    const first = await snapshot(page, a), second = await snapshot(page, b)
    expect(first.documentId).not.toBe(second.documentId)
    await edit(page, '甲已改')
    await tab(page, b).click()
    await expect(heading(page)).toHaveText('原件乙')
    await edit(page, '乙已改')
    for (const [file, other, before, after] of [[a, b, '原件甲', '甲已改'], [b, a, '原件乙', '乙已改']]) {
      await tab(page, file).click()
      await expect(heading(page)).toHaveText(after)
      await bar(page).getByTitle('撤销').click()
      await expect(heading(page)).toHaveText(before)
      expect(await snapshot(page, other)).toMatchObject({ dirty: true, undoDepth: 1 })
      await bar(page).getByTitle('重做').click()
      await expect(heading(page)).toHaveText(after)
    }
    for (const file of [a, b]) {
      await tab(page, file).click()
      await save(page)
      expect((await snapshot(page, file)).dirty).toBe(false)
    }
    expect(await saved(a)).toEqual({ projectId: idA, source: html('甲已改'), notes: '原件甲' })
    expect(await saved(b)).toEqual({ projectId: idB, source: html('乙已改'), notes: '原件乙' })
  })
})
