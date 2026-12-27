import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesFixture, openFile, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'

type SaveProbe = typeof globalThis & { htmlWrite?: { entered: boolean; resume(): void } }

test('网页保存中续写一字并切换标签，第二次 Ctrl+S 只保存当前网页', async ({}, info) => {
  const fixture = filesFixture(info)
  const entry = join(fixture.workspace, '湖岸.html'), script = join(fixture.workspace, 'detail.js')
  const original = '<!doctype html><p>湖岸'
  const first = original + '观', second = first + '察'
  const scriptSource = '// 另一个标签'
  writeFileSync(entry, original)
  writeFileSync(script, scriptSource)
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    const editor = page.getByLabel('纯文本编辑', { exact: true }).filter({ visible: true })
    const status = page.locator('.lesson-document-status:visible')
    const current = tab(page, entry), other = tab(page, script)
    const dot = current.getByLabel('未保存')
    const facts: Record<string, unknown> = {}
    async function observe(stage: string) {
      const { model, revision, dirty, saving } = await snapshot(page, entry)
      facts[stage] = { revision, dirty, saving, source: model.kind === 'text' && model.source,
        disk: readFileSync(entry, 'utf8'), script: readFileSync(script, 'utf8'),
        selected: await current.getAttribute('aria-selected'), status: await status.textContent() }
      writeFileSync(info.outputPath('observed.json'), JSON.stringify(facts, null, 2))
    }
    await openFile(desktop, script)
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('稿')
    await expect.poll(async () => (await snapshot(page, script)).dirty).toBe(true)
    await openFile(desktop, entry)
    await expect(page.frameLocator('iframe[title="HTML 预览"]').locator('p')).toHaveText('湖岸')
    await page.getByRole('button', { name: '源码', exact: true }).click()
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('观')
    await expect(editor).toHaveText(first)
    // Hold only this file's temporary disk write after Main freezes the first revision.
    await app.evaluate((_, file) => {
      const fs = process.getBuiltinModule('node:fs')!.promises
      const path = process.getBuiltinModule('node:path')
      const prefix = path.join(path.dirname(file), '.' + path.basename(file) + '.').toLowerCase()
      const open = fs.open
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      const state = globalThis as SaveProbe
      state.htmlWrite = { entered: false, resume() { fs.open = open; release(); delete state.htmlWrite } }
      fs.open = (async (...args: Parameters<typeof open>) => {
        const name = String(args[0]).toLowerCase()
        if (name.startsWith(prefix) && name.endsWith('.tmp')) {
          state.htmlWrite!.entered = true
          await wait
        }
        return open(...args)
      }) as typeof open
    }, entry)
    try {
      await page.keyboard.press('Control+s')
      await expect.poll(() => app.evaluate(() => (globalThis as SaveProbe).htmlWrite?.entered)).toBe(true)
      await expect(status).toContainText('保存中')
      await page.keyboard.insertText('察')
      await expect(editor).toHaveText(second)
      await observe('during')
      await other.click()
      await expect(other).toHaveAttribute('aria-selected', 'true')
      await expect(editor).toHaveText(scriptSource + '稿')
    } finally {
      await app.evaluate(() => (globalThis as SaveProbe).htmlWrite?.resume())
    }
    await expect.poll(async () => (await snapshot(page, entry)).saving).toBe(false)
    await observe('afterFirst')
    expect(readFileSync(entry, 'utf8')).toBe(first)
    await expect(dot).toBeVisible()
    await current.click()
    await expect(editor).toHaveText(second)
    await expect(status).toContainText('未保存')
    expect((await snapshot(page, entry)).dirty).toBe(true)
    await observe('returned')
    await page.screenshot({ path: info.outputPath('returned.png'), scale: 'css' })
    await page.keyboard.press('Control+s')
    await expect(status).toContainText('已保存')
    await expect(dot).toHaveCount(0)
    await observe('afterSecond')
    expect(readFileSync(entry, 'utf8')).toBe(second)
    expect((await snapshot(page, entry)).dirty).toBe(false)
    expect(readFileSync(script, 'utf8')).toBe(scriptSource)
    expect((await snapshot(page, script)).dirty).toBe(true)
    await expect(other.getByLabel('未保存')).toBeVisible()
  })
})

test('网页与未存脚本冲突时，Ctrl+S 不写脚本，组合保存明示范围并清掉两个未存标记', async ({}, info) => {
  const fixture = filesFixture(info)
  const entry = join(fixture.workspace, '湖岸.html'), script = join(fixture.workspace, 'detail.js')
  const original = '<!doctype html><script src="detail.js"></script><p>湖岸'
  const scriptSource = '// 另一个标签'
  writeFileSync(entry, original)
  writeFileSync(script, scriptSource)
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    const editor = page.getByLabel('纯文本编辑', { exact: true }).filter({ visible: true })
    const status = page.locator('.lesson-document-status:visible')
    await openFile(desktop, script)
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('稿')
    await expect.poll(async () => (await snapshot(page, script)).dirty).toBe(true)
    await openFile(desktop, entry)
    await expect(page.getByRole('button', { name: '保存网页和脚本' })).toBeVisible()
    await page.getByRole('button', { name: '源码', exact: true }).click()
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('记')
    await expect(editor).toHaveText(original + '记')
    await page.keyboard.press('Control+s')
    const notice = page.getByRole('alert').filter({ hasText: 'detail.js' })
    const combined = notice.getByRole('button', { name: '保存网页和 1 份脚本' })
    await expect(combined).toHaveAttribute('title', /detail\.js/)
    await expect(notice.getByRole('button', { name: '重试保存' })).toHaveCount(0)
    expect(readFileSync(script, 'utf8')).toBe(scriptSource)
    expect(readFileSync(entry, 'utf8')).toBe(original)
    await page.screenshot({ path: info.outputPath('explicit-scope.png'), scale: 'css' })
    await combined.click()
    await expect.poll(async () => (await snapshot(page, entry)).dirty).toBe(false)
    expect(readFileSync(entry, 'utf8')).toBe(original + '记')
    expect(readFileSync(script, 'utf8')).toBe(scriptSource + '稿')
    expect((await snapshot(page, script)).dirty).toBe(false)
    await expect(status).toHaveText('已保存')
    for (const file of [entry, script]) await expect(tab(page, file).getByLabel('未保存')).toHaveCount(0)
    await expect(notice).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('both-saved.png'), scale: 'css' })
  })
})
