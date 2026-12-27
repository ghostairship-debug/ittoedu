import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { filesFixture, openFile, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'

test('Markdown 图后重复段改字，切换源码、撤销重做和重开保留加粗及相对图片', async ({}, info) => {
  const fixture = filesFixture(info)
  const entry = join(fixture.workspace, '观测记录.md')
  const paragraph = '请记录**水温变化**。'
  const prior = ['# 湖岸观察', '', paragraph, '', '![湖岸示意图](./配图/湖岸.png)', ''].join('\r\n') + '\r\n'
  const initial = prior + paragraph + '\r\n'
  const updated = prior + '请记录**气温变化**。\r\n'
  const continued = prior + '请记录**气温的变化**。\r\n'
  mkdirSync(join(fixture.workspace, '配图'))
  await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="440" height="88"><rect width="440" height="88" fill="#daeafa"/><path d="M0 78L90 8L160 51L246 20L440 70V88H0Z" fill="#537e63"/><rect y="60" width="440" height="28" fill="#47a7c5"/></svg>'))
    .png().toFile(join(fixture.workspace, '配图', '湖岸.png'))
  writeFileSync(entry, initial)
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    const body = page.getByRole('textbox', { name: '正文编辑', exact: true })
    const source = page.getByRole('textbox', { name: '正文源文编辑', exact: true })
    const image = body.getByRole('img', { name: '湖岸示意图' })
    const facts: Record<string, unknown> = {}
    const read = async () => {
      const { model, dirty, revision } = await snapshot(page, entry)
      if (model.kind !== 'markdown') throw new Error('预期以 Markdown 打开')
      return { source: model.source, dirty, revision }
    }
    async function observe(stage: string) {
      const caret = await page.evaluate(() => {
        const sel = window.getSelection()
        if (!sel?.focusNode) return
        const row = sel.focusNode.parentElement?.closest('.cm-line, [data-flow-block-id]')
        if (!row) return
        const prefix = document.createRange()
        prefix.selectNodeContents(row)
        prefix.setEnd(sel.focusNode, sel.focusOffset)
        return { prefix: prefix.toString(), line: [...row.parentElement!.children].indexOf(row) }
      })
      facts[stage] = { ...await read(), caret, disk: readFileSync(entry, 'utf8') }
      writeFileSync(info.outputPath('observed.json'), JSON.stringify(facts, null, 2))
      return caret
    }
    async function checkPicture() {
      await expect(image).toBeVisible()
      await expect(image).toHaveJSProperty('naturalWidth', 440)
    }
    try {
      await openFile(desktop, entry)
      await checkPicture()
      const repeats = body.getByText('水温变化', { exact: true })
      await expect(repeats).toHaveCount(2)
      await repeats.nth(1).click()
      for (const key of ['End', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft']) await page.keyboard.press(key)
      expect(await page.evaluate(() => getSelection()?.toString())).toBe('水温')
      await page.keyboard.insertText('气温')
      await expect(body.getByText('气温变化', { exact: true })).toBeVisible()
      await expect.poll(read).toMatchObject({ source: updated, dirty: true })
      await observe('edited')
      await page.getByRole('button', { name: '源码', exact: true }).click()
      await expect(source).toBeFocused()
      await expect(source).toContainText('请记录**气温变化**。')
      const sourceCaret = await observe('source')
      await page.getByRole('button', { name: '正文', exact: true }).click()
      await expect(body).toBeFocused()
      await checkPicture()
      const bodyCaret = await observe('returned')
      await page.keyboard.insertText('的')
      await expect.poll(read).toMatchObject({ source: continued, dirty: true })
      await observe('continued')
      await page.keyboard.press('Control+z')
      await expect.poll(read).toMatchObject({ source: updated, dirty: true })
      await expect(body.getByText('气温变化', { exact: true })).toBeVisible()
      await observe('undo')
      await page.keyboard.press('Control+y')
      await expect.poll(read).toMatchObject({ source: continued, dirty: true })
      await page.keyboard.press('Control+s')
      await expect.poll(read).toMatchObject({ source: continued, dirty: false })
      expect(readFileSync(entry, 'utf8')).toBe(continued)
      await page.getByRole('button', { name: '关闭 观测记录.md', exact: true }).click()
      await expect(tab(page, entry)).toHaveCount(0)
      await openFile(desktop, entry)
      await checkPicture()
      await expect(repeats).toHaveCount(1)
      await expect(body.getByText('气温的变化', { exact: true })).toHaveCSS('font-weight', /[6-9]00/)
      await expect.poll(read).toMatchObject({ source: continued, dirty: false })
      await observe('reopened')
      await page.screenshot({ path: info.outputPath('reopened.png'), scale: 'css' })
      expect(sourceCaret?.prefix).toBe('请记录**气温')
      expect(bodyCaret?.prefix).toBe('请记录气温')
    } catch (error) {
      await page.screenshot({ path: info.outputPath('failure.png'), scale: 'css' }).catch(() => {})
      await observe('failure').catch(() => {})
      throw error
    }
  })
})
