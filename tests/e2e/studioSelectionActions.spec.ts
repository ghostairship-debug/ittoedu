import { expect, test, type Locator } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'
import { studioProposalModel } from './helpers/studioProposalModel'

test.use({ trace: 'off', video: 'off' })

test('design and storyboard expose reversible selection actions with both inspectors closed', async ({}, info) => {
  test.setTimeout(220000)
  const workspace = info.outputPath('workspace'), proof = process.env.GUOLING_STUDIO_EVIDENCE || info.outputPath('proof')
  for (const name of [workspace, proof]) mkdirSync(name, { recursive: true })
  writeFileSync(join(workspace, '分镜脚本.txt'), '启程、沿途、抵达')
  const { app, page } = await launchM20({ workspace, directory: info.outputPath(), profile: info.outputPath('profile') },
    { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  const errors: string[] = [], actions: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const screenshot = async (name: string) => {
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(proof, name + '.png'), scale: 'css', animations: 'disabled', timeout: 12000 })
  }
  const tool = async (name: string) => {
    await page.getByLabel('新建标签页', { exact: true }).click()
    await page.locator('.lesson-new-tab-popover').getByRole('button', { name, exact: true }).click()
    await expect(page.locator('.workspace-inspectors')).toBeHidden()
  }
  const details = async (bar: Locator, values: string[], exclude: string) => {
    await bar.getByRole('button', { name: '加入对话' }).click()
    await page.getByRole('button', { name: /^查看引用与附件/ }).click()
    const dialog = page.getByRole('dialog', { name: '引用与附件' })
    const reference = dialog.locator('details').filter({ hasText: '选区快照' })
    await reference.locator('summary').click()
    for (const value of values) await expect(reference.locator('pre')).toContainText(value)
    await expect(reference.locator('pre')).not.toContainText(exclude)
    await reference.getByRole('button', { name: /^移除选区快照/ }).click()
    if (await dialog.isVisible()) await dialog.getByLabel('关闭引用与附件').click()
    await expect(page.getByRole('button', { name: '展开对话', exact: true })).toBeVisible()
  }
  let endpoint: Awaited<ReturnType<typeof studioProposalModel>> | undefined
  const apply = async (bar: Locator, prompt: string, reply: object, proofName: string) => {
    endpoint!.reply(reply)
    await bar.getByRole('button', { name: 'AI 修改' }).click()
    const dialog = page.getByRole('dialog', { name: /AI 修改$/ })
    await dialog.getByLabel('AI 修改要求').fill(prompt)
    await dialog.getByRole('button', { name: '发送', exact: true }).click()
    const accept = dialog.getByRole('button', { name: '应用修改', exact: true })
    await expect(accept).toBeEnabled()
    await screenshot(proofName)
    await accept.click()
    await expect(dialog.getByText(/修改已应用/)).toBeVisible()
    await dialog.getByLabel('关闭 AI 卡').click()
    await expect(dialog).toBeHidden()
  }
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    endpoint = await studioProposalModel(page)
    await chooseM20Workspace(app, page, workspace)
    await tool('设计画布')
    const layers = page.locator('.design-hit'), design = page.getByRole('toolbar', { name: '选区操作' })
    await layers.and(page.getByTitle('标题', { exact: true })).click()
    await expect(design).toBeVisible()
    await layers.and(page.getByTitle('副题', { exact: true })).click({ modifiers: ['Control'] })
    await expect(design).toContainText('2 个图层')
    await screenshot('design-selection')
    await details(design, ['海岸来信', '沿着潮汐'], 'FIELD JOURNAL')
    actions.push('设计多选两层，加入对话仅含标题和副题')
    await apply(design, '标题改为潮声来信，副题改为一起去看海。', { changes: [
      { id: 1, patch: { text: '潮声来信' } }, { id: 2, patch: { text: '一起去看海' } },
    ] }, 'design-proposal')
    await details(design, ['潮声来信', '一起去看海'], '海岸来信')
    await page.getByLabel('撤销设计', { exact: true }).click()
    await details(design, ['海岸来信', '沿着潮汐'], '一起去看海')
    actions.push('本机模型回放提案同时改两层并一次撤销')
    const count = await layers.count()
    await design.getByRole('button', { name: '复制' }).click()
    await expect(layers).toHaveCount(count + 2)
    await design.getByRole('button', { name: '删除' }).click()
    await expect(layers).toHaveCount(count)
    await page.keyboard.press('Control+z')
    await expect(layers).toHaveCount(count + 2)
    await page.keyboard.press('Control+z')
    await expect(layers).toHaveCount(count)
    actions.push('批量复制、删除并分步撤销，原有图层数恢复')
    await tool('分镜剪辑')
    const story = page.getByRole('region', { name: '视频分镜' })
    const input = story.getByLabel('添加本机素材'), clips = story.locator('.story-shot')
    await expect(story.getByRole('button', { name: '裁剪单个音视频' })).toBeEnabled()
    await input.setInputFiles({ name: '损坏文件.png', mimeType: 'image/png', buffer: Buffer.from('invalid') })
    await story.getByRole('alert').getByLabel('关闭提示').click()
    await expect(story.getByRole('alert')).toHaveCount(0)
    const video = readFileSync(resolve('tests/fixtures/r18CommonTasks/materials/motion.webm'))
    await input.setInputFiles(['开场.webm', '中间.webm', '收尾.webm'].map(name => ({ name, mimeType: 'video/webm', buffer: video })))
    await expect(clips).toHaveCount(3)
    await clips.nth(1).click()
    await story.getByLabel('镜头设置', { exact: true }).click()
    const subtitle = page.getByRole('textbox', { name: /镜头字幕/ })
    await subtitle.fill('中镜手改。')
    await subtitle.press('Backspace')
    await expect(subtitle).toHaveValue('中镜手改')
    const viewport = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      const size = window.getContentSize()
      window.setContentSize(738, 539)
      return size
    })
    await expect(page.locator('.workspace-grid')).toHaveAttribute('data-pinned', 'false')
    await expect.poll(() => story.locator('canvas[data-rendered]').evaluate(canvas => {
      const inspector = document.querySelector('.workspace-inspectors:not([hidden])')
      return !!inspector && canvas.getBoundingClientRect().right <= inspector.getBoundingClientRect().left + 1
    })).toBe(true)
    const bar = story.getByRole('toolbar', { name: '镜头操作' })
    await bar.getByRole('button', { name: '复制' }).click()
    await expect(clips).toHaveCount(4)
    await story.getByLabel('撤销分镜编辑').click()
    await expect(clips).toHaveCount(3)
    await expect(subtitle).toHaveValue('中镜手改')
    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), viewport)
    await story.getByLabel('镜头设置', { exact: true }).click()
    await clips.nth(0).click()
    await story.getByLabel('多选镜头 3').click()
    await expect(bar).toContainText('已选 2 个镜头')
    await screenshot('story-selection')
    await details(bar, ['开场.webm', '收尾.webm'], '中间.webm')
    actions.push('关闭损坏素材提示，导入三个视频，勾选第一、三镜，加入对话跳过中间镜头')
    await apply(bar, '所选两镜字幕分别改为启程和抵达。', { changes: [
      { id: 1, patch: { caption: '启程' } }, { id: 2, patch: { caption: '抵达' } },
    ] }, 'story-proposal')
    await expect(clips.locator('strong')).toHaveText(['启程', '中镜手改', '抵达'])
    await story.getByLabel('撤销分镜编辑').click()
    await expect(clips.locator('strong')).toHaveText(['开场.webm', '中镜手改', '收尾.webm'])
    await story.getByLabel('重做分镜编辑').click()
    await bar.getByRole('button', { name: '复制' }).click()
    await expect(clips.locator('strong')).toHaveText(['启程', '中镜手改', '抵达', '启程', '抵达'])
    await page.keyboard.press('Delete')
    await expect(clips).toHaveCount(3)
    await page.keyboard.press('Control+z')
    await expect(clips).toHaveCount(5)
    await page.keyboard.press('Control+z')
    await expect(clips).toHaveCount(3)
    await bar.getByRole('button', { name: '移除' }).click()
    await expect(clips.locator('strong')).toHaveText(['中镜手改'])
    await page.keyboard.press('Control+z')
    await expect(clips.locator('strong')).toHaveText(['启程', '中镜手改', '抵达'])
    await expect(story.getByRole('status').filter({ hasText: '已保存在本机' })).toHaveCount(1)
    actions.push('本机模型回放改首尾两镜字幕，撤销重做成功，批量复制、Delete、移除与撤销成功')
    await page.getByLabel('关闭 分镜剪辑 标签页', { exact: true }).click()
    await tool('分镜剪辑')
    await expect(clips.locator('strong')).toHaveText(['启程', '中镜手改', '抵达'])
    await expect(story.locator('canvas[data-rendered]')).toBeVisible()
    await screenshot('story-reopened')
    actions.push('关闭后重新打开分镜，手改与选区修改留在正确镜头，视频能解码预览')
    expect(errors).toEqual([])
    expect(endpoint.requests).toHaveLength(2)
    writeFileSync(join(proof, 'actions.json'), JSON.stringify({ actions, errors, localFixtureRequests: endpoint.requests.length }, null, 2))
  } catch (error) {
    await screenshot('failure').catch(() => {})
    throw error
  } finally {
    await endpoint?.close()
    await closeM20(app)
  }
})
