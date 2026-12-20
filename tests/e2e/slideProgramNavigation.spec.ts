import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'
import { addSlideText, readGlx, slideText } from './helpers/g20M03Glx'
import { closeM20, launchM20, m20Fixture, m20OpenFile } from './helpers/g20M20Harness'

test('revisiting a slide keeps the live program visible and editing follows the current document and slide', async () => {
  const project = createBlankCourseProjectV10()
  project.definitions.web = { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.html-program' } }
  project.instances.counter = { id: 'counter', definitionId: 'web',
    data: { html: '<button style="width:300px;height:100px" onclick="this.textContent=1">0</button>' },
    frame: { width: 640, height: 320, transform: [1, 0, 0, 1, 80, 80] } }
  testContainerInstance(project, 0).childIds.push('counter')
  appendRootContainers(project, { id: 'next', kind: 'slide', title: '说明', childIds: [], designSize: { width: 1280, height: 720 } })
  addSlideText(project, 'note', '原文', 1)
  const fixture = m20Fixture()
  const bytes = createCourseProjectV10Archive({ project, resources: { assets: {}, components: {} } })
  for (const name of ['甲.glx', '乙.glx']) writeFileSync(join(fixture.workspace, name), bytes)
  const { app, page } = await launchM20(fixture)
  try {
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, fixture.workspace)
    const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
    await click('打开文件夹')
    const editor = page.locator('.course-editor-frame:visible')
    const frame = editor.locator('.canvas-stage iframe:visible')
    const counter = frame.contentFrame().getByRole('button')
    await m20OpenFile(page, '甲.glx', 'course')
    const original = (await editor.getAttribute('data-document-id'))!
    await click('试运行')
    await counter.click()
    await expect(counter).toHaveText('1')
    await click('页面 2：说明')
    await expect(frame).toHaveCount(0)
    await click('页面 1：第 1 页')
    await expect(counter).toHaveText('1')
    await m20OpenFile(page, '乙.glx', 'course')
    const copy = (await editor.getAttribute('data-document-id'))!
    await expect(counter).toHaveText('0')
    await click('编辑')
    await click('页面 2：说明')
    const text = editor.getByRole('main', { name: '画布' }).getByText('原文', { exact: true })
    await expect(text).toBeVisible()
    const box = (await text.boundingBox())!
    await page.mouse.dblclick(box.x + 15, box.y + box.height / 2)
    const input = editor.locator('[data-component-professional-editor] [contenteditable=true]:visible')
    await input.press('Control+a')
    await page.keyboard.insertText('改后')
    await input.press('Escape')
    await expect.poll(async () => slideText((await readGlx(page, copy)).project, 'note')).toBe('改后')
    expect((await readGlx(page, original)).undoDepth).toBe(0)
    await page.getByRole('tab', { name: '甲.glx' }).click()
    await expect(counter).toHaveText('1')
  } finally { await closeM20(app) }
})
