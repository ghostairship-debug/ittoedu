import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { openGlx } from '../../src/core/glx/container'
import { action, active, edit, filesFixture, openFile, projectFile, saveAs, saved, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'

test('另存工程失败后可关闭提示，保留当前稿，重试另存不会覆盖原文件', async ({}, info) => {
  const fixture = filesFixture(info)
  const original = join(fixture.workspace, '原稿.glx'), copy = join(fixture.workspace, '另存稿.glx')
  await projectFile(original, '观察笔记')
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await openFile(desktop, original)
    const title = active(page).getByTitle('修改工程显示标题')
    await title.click()
    const rename = page.getByRole('dialog', { name: '修改工程显示标题' })
    await rename.getByLabel('工程显示标题').fill('手动修改后的观察笔记')
    await rename.getByRole('button', { name: '确定' }).click()
    await expect(title).toHaveText('手动修改后的观察笔记')
    // Only the native picker is substituted. The first parent is a regular file,
    // so the production save encounters a real filesystem error.
    const invalid = join(original, '无法写入.glx')
    await app.evaluate(({ dialog }, paths) => {
      dialog.showSaveDialog = async () => {
        const filePath = paths.shift() ?? ''
        return { canceled: !filePath, filePath }
      }
    }, [invalid, '', invalid, copy])
    await tab(page, original).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '另存为…', exact: true }).click()
    const alert = active(page).locator('.glx-banner')
    await expect(alert).toContainText('当前稿仍保留')
    await expect(alert.getByRole('button', { name: '重试另存' })).toBeVisible()
    await page.screenshot({ path: info.outputPath('failed.png'), scale: 'css' })
    await alert.getByRole('button', { name: '关闭保存提示' }).click()
    await expect(alert).toHaveCount(0)
    await expect(title).toHaveText('手动修改后的观察笔记')
    expect((await snapshot(page, original)).dirty).toBe(true)
    await expect(action(page, '重试另存')).toBeVisible()
    await page.screenshot({ path: info.outputPath('dismissed.png'), scale: 'css' })
    // Cancel the picker, then intentionally try the same invalid path again.
    // A new failed action must be visible even after closing an identical alert.
    await action(page, '重试另存').click()
    await expect(alert).toHaveCount(0)
    expect((await snapshot(page, original)).dirty).toBe(true)
    await action(page, '重试另存').click()
    await expect(alert).toContainText('当前稿仍保留')
    await alert.getByRole('button', { name: '关闭保存提示' }).click()
    await page.keyboard.press('Control+s')
    await expect(tab(page, copy)).toHaveAttribute('aria-selected', 'true')
    await expect(action(page, '已保存')).toBeVisible()
    expect((await snapshot(page, copy)).dirty).toBe(false)
    await page.screenshot({ path: info.outputPath('saved.png'), scale: 'css' })
  })
  await withFiles(fixture, async desktop => {
    await openFile(desktop, copy)
    await expect(active(desktop.page).getByTitle('修改工程显示标题')).toHaveText('手动修改后的观察笔记')
    await openFile(desktop, original)
    await expect(active(desktop.page).getByTitle('修改工程显示标题')).toHaveText('观察笔记')
    await desktop.page.screenshot({ path: info.outputPath('reopened.png'), scale: 'css' })
  })
})

test('交付中心另存成功后，上一处失败提示和重试状态退出', async ({}, info) => {
  const fixture = filesFixture(info)
  const original = join(fixture.workspace, '原件.glx'), moved = join(fixture.workspace, '新位置.glx')
  await projectFile(original, '原题')
  await withFiles(fixture, async desktop => {
    const { page, app } = desktop
    await openFile(desktop, original)
    await edit(page, '新题')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, join(original, '不可写.glx'))
    await action(page, '另存为').click()
    await expect(action(page, '重试另存')).toBeVisible()
    await saveAs(desktop, moved)
    await expect(tab(page, moved)).toHaveAttribute('aria-selected', 'true')
    await expect(action(page, '已保存')).toBeVisible()
    await expect(active(page).locator('.glx-banner')).toHaveCount(0)
    expect((await saved(original)).source).toContain('原题')
    expect((await saved(moved)).source).toContain('新题')
  })
})

test('交付另存失败后 Ctrl+S 回到口令保护工程并保留原件', async ({}, info) => {
  const fixture = filesFixture(info)
  const original = join(fixture.workspace, '交付原件.glx'), moved = join(fixture.workspace, '加密新稿.glx')
  const password = '仅用于测试的口令'
  await projectFile(original, '初稿')
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await openFile(desktop, original)
    await edit(page, '手改稿')
    await app.evaluate(({ dialog }, paths) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.shift()! })
    }, [join(original, '不可写.glx'), moved])
    await action(page, '交付').click()
    const delivery = page.getByRole('dialog', { name: '交付中心' })
    await delivery.getByRole('radio', { name: '可编辑工程', exact: true }).check()
    await delivery.getByRole('radio', { name: '口令保护' }).check()
    const submit = async () => {
      await delivery.getByLabel('设置口令').fill(password)
      await delivery.getByLabel('确认口令').fill(password)
      await delivery.getByRole('button', { name: '另存工程', exact: true }).click()
    }
    await submit()
    await expect(delivery.getByRole('alert')).toBeVisible()
    await delivery.getByRole('button', { name: '取消' }).click()
    await active(page).getByRole('button', { name: '关闭保存提示' }).click()
    await expect(action(page, '重试另存')).toBeVisible()
    await page.keyboard.press('Control+s')
    await expect(delivery.getByRole('radio', { name: '口令保护' })).toBeChecked()
    await expect(delivery.getByLabel('设置口令')).toHaveValue('')
    await expect(delivery.getByLabel('确认口令')).toHaveValue('')
    expect((await snapshot(page, original)).dirty).toBe(true)
    await submit()
    await delivery.getByRole('button', { name: '完成' }).click()
    await expect(tab(page, moved)).toHaveAttribute('aria-selected', 'true')
    await expect(action(page, '已保存')).toBeVisible()
    expect((await saved(original)).source).toContain('初稿')
    const copy = await openGlx(moved, password)
    try {
      expect(copy.header.keySlots[0].type).toBe('passphrase')
      expect((await copy.readEntry('p0.html')).toString()).toContain('手改稿')
    } finally { await copy.close() }
  })
})

test('等候另存选址期间暂停定时保存，失败后可明确保存原件', async ({}, info) => {
  const fixture = filesFixture(info)
  const original = join(fixture.workspace, '自动保存原件.glx')
  await projectFile(original, '初稿')
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await openFile(desktop, original)
    await edit(page, '手改稿')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => {
        // Keep the native picker open beyond the editor's 900 ms timer.
        await new Promise(resolve => setTimeout(resolve, 1300))
        return { canceled: false, filePath }
      }
    }, join(original, '不可写.glx'))
    const autosave = active(page).getByRole('checkbox', { name: '自动保存' })
    await autosave.press('Space')
    await expect(autosave).toBeChecked()
    await action(page, '另存为').click()
    await expect(action(page, '重试另存')).toBeVisible()
    expect((await snapshot(page, original)).dirty).toBe(true)
    expect((await saved(original)).source).toContain('初稿')
    await action(page, '保存原件').click()
    await expect(action(page, '已保存')).toBeVisible()
    expect((await saved(original)).source).toContain('手改稿')
  })
})

test('网页另存失败后重试选址，取消后 Ctrl+S 不写回原件', async ({}, info) => {
  const fixture = filesFixture(info)
  const original = join(fixture.workspace, '手记.html'), moved = join(fixture.workspace, '新手记.html')
  writeFileSync(original, '<!doctype html><html lang="zh"><body><h1>湖边观察</h1></body></html>')
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await openFile(desktop, original)
    const title = page.frameLocator('iframe[title="HTML 预览"]').locator('h1')
    await expect(title).toHaveText('湖边观察')
    // Submit the hidden Windows preview's hit-test surface before mouse input.
    await page.screenshot({ path: info.outputPath('preview.png'), scale: 'css' })
    await title.dblclick({ position: { x: 32, y: 16 } })
    const input = page.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await expect(input).toHaveText('湖边观察')
    await input.fill('清晨观察')
    await input.press('Escape')
    await expect(title).toHaveText('清晨观察')
    await app.evaluate(({ dialog }, paths) => {
      dialog.showSaveDialog = async () => {
        const filePath = paths.shift() ?? ''
        return { canceled: !filePath, filePath }
      }
    }, [join(original, '不可写.html'), '', moved])
    await tab(page, original).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '另存为…', exact: true }).click()
    const notice = page.getByRole('alert').filter({ hasText: '另存失败' })
    await notice.getByRole('button', { name: '重试另存' }).click()
    await expect(page.locator('.file-save-pair').getByRole('button', { name: '重试另存' })).toBeEnabled()
    expect((await snapshot(page, original)).dirty).toBe(true)
    expect(readFileSync(original, 'utf8')).toContain('湖边观察')
    await notice.getByRole('button', { name: '关闭提示' }).click()
    await page.keyboard.press('Control+s')
    await expect(tab(page, moved)).toHaveAttribute('aria-selected', 'true')
    expect(readFileSync(original, 'utf8')).toContain('湖边观察')
    expect(readFileSync(moved, 'utf8')).toContain('清晨观察')
    expect((await snapshot(page, moved)).dirty).toBe(false)
  })
})
