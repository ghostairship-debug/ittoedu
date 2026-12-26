import { expect, test, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesFixture, html, openFile, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'

type DialogState = typeof globalThis & { closeAnswers?: string[] }

test('HTML 取消关闭可续写，显式保存后冷启动能找回未提交的预览输入并继续编辑', async ({}, info) => {
  test.setTimeout(100_000)
  const fixture = filesFixture(info)
  const file = join(fixture.workspace, '观测手记.html')
  const original = html('清晨观察'), saved = original + '<p>继续记录</p>'
  const pending = '雨后观察', revised = '雨后观察与记录'
  writeFileSync(file, original)
  const disk = () => readFileSync(file, 'utf8')
  const title = (page: Page) => page.frameLocator('iframe[title="HTML 预览"]').locator('h1')
  const status = (page: Page) => page.locator('.lesson-document-status:visible')
  const facts: Record<string, unknown> = {}
  async function observe(page: Page, stage: string) {
    const { dirty, model, revision, recovered } = await snapshot(page, file)
    facts[stage] = { revision, dirty, recovered, source: model.kind === 'text' ? model.source : null, disk: disk(),
      label: await status(page).innerText(), tabDirty: await tab(page, file).getByLabel('未保存').count() }
    writeFileSync(info.outputPath('observed.json'), JSON.stringify(facts, null, 2))
    await page.screenshot({ path: info.outputPath(stage + '.png'), scale: 'css' })
  }

  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await openFile(desktop, file)
    await expect(title(page)).toHaveText('清晨观察')
    await page.getByRole('button', { name: '源码', exact: true }).click()
    const editor = page.getByLabel('纯文本编辑', { exact: true })
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('<p>继续')
    await expect(editor).toHaveText(original + '<p>继续')
    await app.evaluate(({ dialog }) => {
      const state = globalThis as DialogState
      state.closeAnswers = []
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const { title, buttons } = args.at(-1) as { title: string; buttons: string[] }
        const answer = state.closeAnswers!.length ? '保存并关闭' : '取消'
        if (title !== '保存文档更改' || !buttons.includes(answer)) throw new Error('非预期对话框 ' + title)
        state.closeAnswers!.push(answer)
        return { response: buttons.indexOf(answer), checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })
    const answers = () => app.evaluate(() => (globalThis as DialogState).closeAnswers)
    await page.keyboard.press('Control+w')
    await expect.poll(answers).toEqual(['取消'])
    await expect(editor).toHaveText(original + '<p>继续')
    expect(disk()).toBe(original)
    await observe(page, 'cancelled')
    await page.keyboard.insertText('记录</p>')
    await expect(editor).toHaveText(saved)
    await page.getByRole('button', { name: '关闭 观测手记.html', exact: true }).click()
    await expect(tab(page, file)).toHaveCount(0)
    expect(await answers()).toEqual(['取消', '保存并关闭'])
    expect(disk()).toBe(saved)

    await openFile(desktop, file)
    await expect(title(page)).toHaveText('清晨观察')
    await expect(status(page)).toHaveText('已保存')
    await observe(page, 'normal-reopen')
    await title(page).dblclick({ position: { x: 32, y: 16 } })
    const input = page.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await expect(input).toHaveText('清晨观察')
    await input.fill(pending)
    const { documentId } = await snapshot(page, file)
    await expect.poll(() => page.evaluate(async id => {
      const record = await window.desktopAPI.documents!.readAuthoringDrafts(id)
      return JSON.stringify(record?.advanced ?? [])
    }, documentId)).toContain(pending)
    await expect(input).toBeFocused()
    await expect(status(page)).toHaveText('未保存 · 有未应用文字稿')
    await expect(tab(page, file).getByLabel('未保存')).toBeVisible()
    await observe(page, 'pending')
    // withFiles exits only this offscreen Electron fixture without another save prompt.
  })
  expect(disk()).toBe(saved)
  await withFiles(fixture, async ({ page }) => {
    const recovery = page.getByRole('button', { name: /^恢复稿（\d+）$/ })
    await recovery.click()
    const panel = page.getByRole('complementary', { name: '未保存文档的恢复稿' })
    await expect(panel).toContainText('观测手记.html')
    await page.screenshot({ path: info.outputPath('panel.png'), scale: 'css' })
    await panel.getByRole('button', { name: /^(恢复并打开|打开文件并接续原始输入)$/ }).click()
    await expect(title(page)).toHaveText('清晨观察')
    await expect(page.getByText(/处文字稿尚未应用/)).toBeVisible()
    await expect(status(page)).toHaveText('未保存 · 有未应用文字稿')
    await expect(tab(page, file).getByLabel('未保存')).toBeVisible()
    await observe(page, 'restored')
    expect(disk()).toBe(saved)
    const retained = page.getByRole('textbox', { name: '保留的 HTML 文字草稿：清晨观察', exact: true })
    if (!await retained.isVisible()) await page.getByText(/处文字稿尚未应用/).click()
    await expect(retained).toHaveValue(pending)
    await retained.fill(revised)
    await page.keyboard.press('Control+s')
    await expect.poll(disk).toBe(saved.replace('清晨观察', revised))
    await expect(title(page)).toHaveText(revised)
    await expect(status(page)).toHaveText('已保存')
    await expect(tab(page, file).getByLabel('未保存')).toHaveCount(0)
    await expect(recovery).toHaveCount(0)
    await observe(page, 'saved')
  })
})
