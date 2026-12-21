import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { chooseM20Workspace } from './helpers/g20M20Harness'
import { action, active, filesFixture, openProject, withFiles } from './helpers/glxDesktopFiles'
import { canvas, edgePixels, expectFit, landscapeProject, rectOf, red } from './helpers/g20M19Harness'

test('M19-T04 GLX preview fits and zooms the whole page, clips the edge and restores overflow in edit mode', async ({}, info) => {
  const fixture = filesFixture(info)
  await landscapeProject(join(fixture.workspace, 'landscape.glx'))
  await withFiles(fixture, async ({ app, page }) => {
    await chooseM20Workspace(app, page, fixture.workspace)
    await openProject(page, 'landscape.glx')
    const surface = active(page).locator('.glx-surface')
    const viewport = surface.getByRole('region', { name: '自由画布' })
    const sheet = surface.locator('.glx-surface-page')
    const tool = (name: string) => surface.getByRole('button', { name, exact: true })
    await expect(sheet.frameLocator('iframe[title="edge.html"]').locator('body')).toHaveText('页外')
    await action(page, '预览').click()
    await expect(surface).toHaveAttribute('data-preview', 'true')
    await expectFit(viewport, sheet)
    // Leave a gutter even on a display whose aspect ratio exactly matches the page.
    await tool('缩小').click()
    await expectFit(viewport, sheet, { zoom: .8 })
    await expect.poll(async () => {
      const { inside, outside } = await edgePixels(app, sheet, info.outputPath('preview.png'))
      return [red(inside), red(outside)]
    }).toEqual([true, false])
    await tool('放大').click()
    await expectFit(viewport, sheet)
    await tool('实际大小').click()
    await expect.poll(async () => (await rectOf(sheet)).width).toBe(canvas.width)
    await tool('适应窗口').click()
    await expectFit(viewport, sheet)

    await action(page, '返回编辑').click()
    await expect(surface).toHaveAttribute('data-preview', 'false')
    await expect(action(page, '编辑本页')).toBeVisible()
    // The side panels displace the page before its ResizeObserver recomputes the editing scale.
    await expectFit(viewport, sheet, { inset: 24 })
    await expect.poll(async () => {
      const { inside, outside } = await edgePixels(app, sheet, info.outputPath('editing.png'))
      return [red(inside), red(outside)]
    }).toEqual([true, true])
  })
})
