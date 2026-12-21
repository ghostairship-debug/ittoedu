import { test, expect } from '@playwright/test'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { action, filesFixture, save, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, docState, editText, openLiveCanvas } from './helpers/glxLiveCanvas'
import { originalOption, originalTitle, replay, revisedOption, revisedTitle, story, visit } from './helpers/glxStructureStory'

test('目录修改一个结局和共用选项，独立进程重开后走完五条分支', async ({}, info) => {
  test.setTimeout(185_000)
  const fixture = filesFixture(info), { file, name } = await story(fixture.workspace)
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openLiveCanvas(desktop, fixture.workspace, name)
    await visit(page, '结局2', 'p0')
    await editText(canvasFrame(page), 'h1', originalTitle, revisedTitle)
    await visit(page, '屋檐下', 'porch')
    await editText(canvasFrame(page, 'porch-choice'), 'button', originalOption, revisedOption)
    await visit(page, '值班窗', 'desk')
    const other = canvasFrame(page, 'desk-choice').contentFrame().locator('button')
    await expect(other).toHaveText(revisedOption)
    await action(page, '撤销').click()
    await expect(other).toHaveText(originalOption)
    await action(page, '重做').click()
    await expect(other).toHaveText(revisedOption)
    await save(page)
    const files = (await readGlxModel(file)).resources.assets
    expect(Buffer.from(files['choice.html']).toString()).toContain(revisedOption)
    expect(Buffer.from(files['p0.html']).toString()).toContain(revisedTitle)
  })
  await withFiles(fixture, async desktop => {
    await openLiveCanvas(desktop, fixture.workspace, name)
    const before = await docState(desktop.page, file)
    await replay(desktop.page, revisedTitle, revisedOption)
    expect(await docState(desktop.page, file)).toEqual(before)
  })
})
