import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { m23Fixture } from './helpers/g20M23Fixtures'
import { chooseM23Workspace, closeM23, launchM23, m23Editor, m23Shot, openM23Html, writeM23Evidence } from './helpers/g20M23Harness'

test('review repair: cancel close, recover an interrupted HTML edit, then preserve an unsent card on normal close', async ({}, info) => {
  test.setTimeout(150_000)
  const fixture = m23Fixture('review-repair-cycle')
  const facts: Record<string, unknown> = { status: 'running' }
  let current: Awaited<ReturnType<typeof launchM23>> | undefined
  let failure: unknown
  const changed = '退出后应恢复的标题'
  const unsent = '这是尚未发送的 AI 修改要求'
  try {
    current = await launchM23(fixture)
    let { app, page } = current
    await chooseM23Workspace(app, page, fixture.workspace)
    const region = await openM23Html(page, 'light-edit.html')
    const preview = region.frameLocator('iframe[title="HTML 预览"]')
    const title = preview.locator('#lesson-title')
    const inline = region.getByRole('textbox', { name: '编辑此处文字', exact: true })
    const editTitle = async (shot: string) => {
      await expect(title).toBeVisible()
      await m23Shot(fixture, page, info, shot, app)
      await title.dblclick({ position: { x: 48, y: 24 } })
      await expect(inline).toBeFocused()
    }
    await editTitle('before-title-edit')
    await inline.fill(changed)
    await expect(region.locator('.lesson-document-status:visible')).toContainText('有未应用文字稿')
    await expect(page.getByRole('tab', { name: /^light-edit\.html/ }).getByLabel('未保存')).toHaveCount(1)
    await openM23Html(page, 'sibling.html')
    await page.locator('.workspace-document-tabs').getByRole('tab', { name: /^light-edit\.html/ }).click()
    await editTitle('title-after-tab-switch')
    await expect(inline).toHaveText(changed)
    await region.getByRole('group', { name: 'HTML 视图' }).getByRole('button', { name: '源码', exact: true }).click()
    await region.getByRole('group', { name: 'HTML 视图' }).getByRole('button', { name: '预览', exact: true }).click()
    await editTitle('title-after-source-switch')
    await expect(inline).toHaveText(changed)
    await inline.press('Escape')
    await expect(title).toHaveText(changed)
    await expect(region.locator('.lesson-document-status:visible')).toHaveText('未保存')
    const closeButtons = await app.evaluate(({ BrowserWindow, dialog }) => new Promise<string[]>(resolve => {
      dialog.showMessageBox = async (...args: [Electron.BaseWindow, Electron.MessageBoxOptions] | [Electron.MessageBoxOptions]) => {
        const options = args.length === 2 ? args[1] : args[0]
        const buttons = options.buttons ?? []
        if (buttons[0] === '隐藏到托盘') return { response: buttons.indexOf('退出'), checkboxChecked: false }
        resolve(buttons)
        return { response: buttons.indexOf('取消'), checkboxChecked: false }
      }
      BrowserWindow.getAllWindows()[0]!.close()
    }))
    expect(closeButtons).toEqual(['保存全部并关闭', '放弃未保存更改并关闭', '取消'])
    await expect(title).toHaveText(changed)
    expect(readFileSync(fixture.files.lightEdit, 'utf8')).toBe(fixture.sources.lightEdit)
    await m23Shot(fixture, page, info, 'cancelled-close', app)
    expect(current.capture.pageErrors).toEqual([])
    facts.closeCancelled = true

    // Destroy the isolated window without a second close request. Recovery uses its journal.
    await closeM23(app)
    current = await launchM23(fixture)
    ;({ app, page } = current)
    await chooseM23Workspace(app, page, fixture.workspace)
    const expected = fixture.sources.lightEdit.replace('>可编辑 HTML 课例</h1>', `>${changed}</h1>`)
    const recovered = await page.evaluate(() => window.desktopAPI.documents!.recoverable())
    expect(recovered.some(snapshot => snapshot.model.kind === 'text' && snapshot.model.source === expected)).toBe(true)
    expect(readFileSync(fixture.files.lightEdit, 'utf8')).toBe(fixture.sources.lightEdit)
    const recovery = page.getByRole('complementary', { name: '未保存文档的恢复稿', exact: true })
    await page.getByRole('button', { name: /^恢复稿（\d+）$/ }).click()
    await recovery.getByRole('button', { name: '恢复并打开', exact: true }).click()
    const restored = m23Editor(page, 'light-edit.html')
    await expect(restored.frameLocator('iframe[title="HTML 预览"]').locator('#lesson-title')).toHaveText(changed)
    await restored.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => readFileSync(fixture.files.lightEdit, 'utf8')).toBe(expected)
    await page.getByRole('button', { name: '关闭 light-edit.html', exact: true }).click()
    const reopened = await openM23Html(page, 'light-edit.html')
    await expect(reopened.frameLocator('iframe[title="HTML 预览"]').locator('#lesson-title')).toHaveText(changed)
    facts.interruptedEditRestored = true
    await m23Shot(fixture, page, info, 'restored-saved-and-reopened', app)
    await reopened.frameLocator('iframe[title="HTML 预览"]').locator('#lesson-title').dblclick({ position: { x: 48, y: 24 } })
    await page.getByRole('toolbar', { name: 'HTML 对象快捷工具条' }).getByRole('button', { name: 'AI 修改', exact: true }).click()
    const card = page.getByRole('dialog', { name: /^AI 修改：/ }).filter({ visible: true })
    await expect(card).toBeVisible()
    await card.getByRole('textbox', { name: 'AI 修改要求', exact: true }).fill(unsent)
    await m23Shot(fixture, page, info, 'unsent-card', app)
    expect(current.capture.pageErrors).toEqual([])
    // A clean document closes normally. This is where the app persists unsent element cards.
    const closed = page.waitForEvent('close')
    await app.evaluate(({ BrowserWindow, dialog }) => {
      dialog.showMessageBox = async (_window: unknown, options?: { buttons?: string[] }) => ({
        response: options?.buttons?.[0] === '隐藏到托盘' ? 1 : 0, checkboxChecked: false,
      })
      BrowserWindow.getAllWindows()[0]!.close()
    })
    await closed
    await closeM23(app)
    current = await launchM23(fixture)
    ;({ app, page } = current)
    await chooseM23Workspace(app, page, fixture.workspace)
    const conversations = await page.evaluate(root => window.desktopAPI.execution!.workspace(root), fixture.workspace)
    const retained = conversations.conversations.find(item => item.inputDraft === unsent)
    expect(retained?.title).toMatch(/^未发送的 AI 卡草稿/)
    expect(retained?.element).toBeUndefined()
    expect(retained?.runIndex).toEqual({ builtinRunIds: [], externalRunIds: [], externalPortIds: [] })
    await page.getByRole('button', { name: retained!.title, exact: true }).click()
    await expect(page.getByRole('textbox', { name: '给果铃AI发消息', exact: true })).toHaveValue(unsent)
    expect(readFileSync(fixture.files.lightEdit, 'utf8')).toBe(expected)
    facts.status = 'passed'
    facts.hiddenDraftRetained = true
    facts.cardDraft = { conversationId: retained!.conversationId, unsent: true, noRun: true }
    facts.savedAndReopened = true
    expect(current.capture.pageErrors).toEqual([])
    await m23Shot(fixture, page, info, 'unsent-card-after-normal-close', app)
  } catch (error) { failure = error; facts.status = 'failed'; throw error }
  finally {
    if (current) {
      const evidence = await writeM23Evidence(fixture, current.page, current.app, current.capture, facts, failure)
      await info.attach('review repair evidence', { path: evidence, contentType: 'application/json' })
      await closeM23(current.app)
    }
  }
})
