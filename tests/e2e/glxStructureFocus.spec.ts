import { test, expect } from '@playwright/test'
import { action, filesFixture, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, docState, openLiveCanvas } from './helpers/glxLiveCanvas'
import { originalOption, story, visit } from './helpers/glxStructureStory'

test('浏览同一共用原件的两个分支，页面和检查器指向当前对象，不产生编辑记录', async ({}, info) => {
  const fixture = filesFixture(info), { file, name } = await story(fixture.workspace)
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    const canvas = await openLiveCanvas(desktop, fixture.workspace, name)
    const before = await docState(page, file)
    const inspect = action(page, '原件与镜头')
    if (await inspect.getAttribute('aria-pressed') !== 'true') await inspect.click()
    const inspector = canvas.locator('.glx-inspector')
    for (const [title, id, text] of [['屋檐下', 'porch', '你们移到屋檐下'], ['值班窗', 'desk', '你敲了值班窗']]) {
      await visit(page, title, id)
      await expect(canvasFrame(page).contentFrame().locator('h1')).toHaveText(text)
      const target = inspector.getByRole('button', { name: '1 · choice.html', exact: true })
      await target.click()
      await expect(target).toHaveAttribute('aria-pressed', 'true')
      await expect(inspector.getByLabel('工程原件')).toHaveValue('choice.html')
      await expect(inspector.getByText('共享原件', { exact: true })).toBeVisible()
      await expect(canvas.locator('.glx-surface-block[data-selected="true"]')).toHaveAttribute('data-block-id', id + '-choice')
      await expect(canvasFrame(page, id + '-choice').contentFrame().locator('button')).toHaveText(originalOption)
      expect(await docState(page, file)).toEqual(before)
    }
  })
})
