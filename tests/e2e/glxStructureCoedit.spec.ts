import { expect, test } from '@playwright/test'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { installHostToolTestTransport } from './helpers/g20HostTools'
import { action, filesFixture, save, withFiles } from './helpers/glxDesktopFiles'
import { projectEditRun } from './helpers/glxFileTools'
import { canvasFrame, docState, editText, openLiveCanvas } from './helpers/glxLiveCanvas'
import { originalOption, originalTitle, revisedOption, revisedTitle, story, visit } from './helpers/glxStructureStory'

test('人工未保存结局经真实工具在当前稿续改，人工和工具可逐步撤销后继续手改共用选项', async ({}, info) => {
  const fixture = filesFixture(info), { file, name } = await story(fixture.workspace)
  const draft = '结尾二 · 明天我来收书'
  const onDisk = async (path: string) => Buffer.from((await readGlxModel(file)).resources.assets[path]).toString()
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await installHostToolTestTransport(app, page)
    await openLiveCanvas(desktop, fixture.workspace, name)
    await visit(page, '结局2', 'p0')
    const scope = canvasFrame(page), heading = scope.contentFrame().locator('h1')
    await editText(scope, 'h1', originalTitle, draft)
    const human = await docState(page, file)
    expect(human.dirty).toBe(true)
    const patch = await projectEditRun(page, human.documentId)
    // This exact fragment exists only in the human draft. No model, credentials or network.
    await patch('收书', '关灯')
    await expect(heading).toHaveText(revisedTitle)
    expect(await docState(page, file)).toMatchObject({ dirty: true, undoDepth: human.undoDepth + 1 })
    expect(await onDisk('p0.html')).toContain(originalTitle)
    for (const [command, expected] of [['撤销', draft], ['撤销', originalTitle], ['重做', draft], ['重做', revisedTitle]]) {
      await action(page, command).click()
      await expect(heading).toHaveText(expected)
    }
    await visit(page, '值班窗', 'desk')
    await editText(canvasFrame(page, 'desk-choice'), 'button', originalOption, revisedOption)
    await visit(page, '屋檐下', 'porch')
    await expect(canvasFrame(page, 'porch-choice').contentFrame().locator('button')).toHaveText(revisedOption)
    await save(page)
    expect(await onDisk('p0.html')).toContain(revisedTitle)
    expect(await onDisk('choice.html')).toContain(revisedOption)
  })
})
