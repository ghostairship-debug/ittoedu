import { expect, test } from '@playwright/test'
import { sendLive } from './helpers/glxLiveSend'
import { screenshot } from './helpers/glxLiveCanvas'
import { runStructureStory } from './helpers/glxStructureStory'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test.describe.configure({ retries: 0 })
test('ordinary selection send edits an unsaved story title before a manual shared edit', async ({}, info) => {
  const file = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT
  test.skip(!file || !dir || process.env.GLX_AI_EDIT !== 'yes')
  if (!file || !dir) return
  test.setTimeout(600_000)
  await runStructureStory(info, file, dir, {
    draft: '结尾二 · 明天我来收书',
    async send(app, page, dir) {
      await page.locator('[data-selection-quick-bar]:visible').getByRole('button', { name: 'AI 修改', exact: true }).first().click()
      const card = page.getByRole('dialog', { name: /^AI 修改：/ }).filter({ visible: true }).last()
      await card.getByLabel('仅修改此选区').check()
      await screenshot(app, page, dir, 'unsaved-selection')
      // The request leaves the new, unsaved title prefix for the model to read.
      const result = {
        name: 'story-selection', card: true, directText: false, marks: { start: Date.now() },
        prompt: '请只把所选结局标题末尾的“收书”改成“关灯”。完整保留我刚手改、尚未保存的标题前半句、空格和标点。不要改其他文字、位置或分支逻辑，不要保存。',
        status: undefined as string | undefined,
      }
      await sendLive(app, page, dir, result)
      expect(result.status).toBe('completed')
      await page.keyboard.press('Escape')
    },
  })
})
