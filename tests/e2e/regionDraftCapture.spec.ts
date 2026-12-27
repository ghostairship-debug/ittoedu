import { test, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesFixture, openFile, withFiles } from './helpers/glxDesktopFiles'

test('展开的对话栏不进入选区截图，确认后立即回到原草稿', async ({}, info) => {
  const fixture = filesFixture(info), file = join(fixture.workspace, '画面.html')
  writeFileSync(file, '<!doctype html><meta charset="utf-8"><style>body{background:#ae471a}</style><h1>当前画面</h1>')
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    const preview = page.locator('iframe[title="HTML 预览"]')
    await expect(preview.contentFrame().getByRole('heading')).toBeVisible()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('展开对话').click()
    const input = page.getByRole('textbox', { name: '给果铃AI发消息' })
    await input.fill('尚未发送的草稿')
    // Draw where the floating conversation covers the document. Inspect the
    // attached picture itself, not just the mask or the document underneath.
    const chat = (await page.locator('.workspace-region--assistant[data-dock=bottom]').boundingBox())!
    const x = chat.x + chat.width / 2, y = chat.y + chat.height / 3
    await button('选区').click()
    await expect(page.getByLabel('在画面上拖动选择区域')).toBeVisible()
    await page.mouse.move(x - 40, y - 20)
    await page.mouse.down()
    await page.mouse.move(x + 40, y + 20)
    await page.mouse.up()
    await button('引用截图').click()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('尚未发送的草稿')
    const chip = page.locator('.region-draft__chip')
    await expect(chip).toHaveCount(1)
    await chip.getByAltText('选中画面').click()
    const image = page.getByRole('dialog', { name: '回看选区' }).getByAltText('选中画面')
    const pixel = await image.evaluate(async el => {
      const img = el as HTMLImageElement
      await img.decode()
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.drawImage(img, 0, 0, 1, 1)
      return Array.from(ctx.getImageData(0, 0, 1, 1).data)
    })
    expect(pixel).toEqual([174, 71, 26, 255])
  })
})
