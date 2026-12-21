import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installHostToolTestTransport } from './helpers/g20HostTools'
import { chooseM20Workspace, m20OpenFile } from './helpers/g20M20Harness'
import { edit, filesFixture, html, openProject, projectFile, saved, snapshot, withFiles } from './helpers/glxDesktopFiles'
import { projectEditRun } from './helpers/glxFileTools'

test('M10-T02 tree move keeps dirty Markdown and GLX tabs writable at their new paths', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'M10 desktop file moves are accepted on Windows.')
  test.setTimeout(150_000)
  const fixture = filesFixture(info), { workspace } = fixture, target = join(workspace, 'target')
  mkdirSync(target, { recursive: true }); mkdirSync(join(workspace, 'assets'))
  writeFileSync(join(workspace, 'assets', 'image.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==', 'base64'))
  const originalMd = join(workspace, 'draft.md'), movedMd = join(target, 'draft.md')
  const originalCourse = join(workspace, 'course.glx'), movedCourse = join(target, 'course.glx')
  writeFileSync(originalMd, '# Start\n\nORIGINAL segment\n![image](assets/image.png)\n')
  const projectId = await projectFile(originalCourse, '初稿')
  await withFiles(fixture, async ({ app, page }) => {
    await installHostToolTestTransport(app, page)
    await chooseM20Workspace(app, page, workspace)
    const files = page.locator('.workspace-files-tree'), tree = files.getByRole('tree', { name: '工作空间文件' })

    await m20OpenFile(page, 'draft.md', 'markdown')
    const md = await snapshot(page, originalMd)
    const humanSource = '# Start\n\nHUMAN segment\n![image](assets/image.png)\n'
    const editor = page.getByRole('region', { name: '教学文档 draft.md', exact: true })
    await editor.getByRole('button', { name: '源码', exact: true }).click()
    const source = editor.getByLabel('正文源文编辑')
    await source.click(); await page.keyboard.press('Control+A'); await page.keyboard.insertText(humanSource); await source.press('Tab')
    await expect.poll(() => page.evaluate(async id => {
      const current = await window.desktopAPI!.documents!.read(id)
      return current.model.kind === 'markdown' ? current.model.source : null
    }, md.documentId)).toBe(humanSource)
    const from = humanSource.indexOf('HUMAN')
    const mdHandle = await page.evaluate(async ({ id, from }) => window.g20HostTool({ kind: 'begin', runId: 'm10-md-ai',
      documentId: id, target: { kind: 'markdown-range', from, to: from + 5 } }), { id: md.documentId, from })
    expect(typeof mdHandle).toBe('string')
    await expect.poll(() => page.evaluate(async id => (await window.desktopAPI!.documents!.read(id)).dirty, md.documentId)).toBe(true)
    await tree.getByRole('button', { name: 'draft.md', exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '移动到…' }).click()
    await files.getByLabel('目标文件夹').selectOption({ label: 'target' })
    await files.getByRole('button', { name: '确认' }).click()
    await files.getByRole('button', { name: '连同资源继续' }).click()
    await expect(files.getByRole('dialog')).toHaveCount(0)
    await expect.poll(() => page.evaluate(async id => {
      const current = await window.desktopAPI!.documents!.read(id)
      return current.binding.kind === 'file' ? current.binding.path : null
    }, md.documentId)).toBe(movedMd)
    expect(existsSync(originalMd)).toBe(false)
    expect(existsSync(join(target, 'assets', 'image.png'))).toBe(true)
    await source.click(); await source.press('Control+End'); await page.keyboard.type('After move manual\n'); await source.press('Tab')
    await expect.poll(() => page.evaluate(async id => {
      const current = await window.desktopAPI!.documents!.read(id)
      return current.model.kind === 'markdown' ? current.model.source.includes('After move manual') : false
    }, md.documentId)).toBe(true)
    const mdResult = await page.evaluate(async handle => window.g20HostTool({ kind: 'call', runId: 'm10-md-ai',
      call: { name: 'text.replace', input: { target: handle, content: 'AI' } } }), mdHandle as string)
    expect(mdResult).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    await page.evaluate(async id => window.desktopAPI!.documents!.save(id), md.documentId)
    expect(readFileSync(movedMd, 'utf8')).toContain('AI segment')
    expect(readFileSync(movedMd, 'utf8')).toContain('After move manual')
    expect(existsSync(originalMd)).toBe(false)

    await openProject(page, 'course.glx')
    await edit(page, '人工修改')
    const course = await snapshot(page, originalCourse)
    const patch = await projectEditRun(page, course.documentId)
    await expect.poll(() => page.evaluate(async id => (await window.desktopAPI!.documents!.read(id)).dirty, course.documentId)).toBe(true)
    const courseRow = tree.getByRole('button', { name: 'course.glx', exact: true })
    await courseRow.click(); await courseRow.press('Control+X')
    const targetRow = tree.getByRole('button', { name: 'target', exact: true })
    await targetRow.click(); await targetRow.press('Control+V')
    await expect.poll(() => page.evaluate(async id => {
      const current = await window.desktopAPI!.documents!.read(id)
      return current.binding.kind === 'file' ? current.binding.path : null
    }, course.documentId)).toBe(movedCourse)
    expect(await snapshot(page, movedCourse)).toMatchObject({ documentId: course.documentId, epoch: course.epoch, dirty: true })
    await patch('人工修改', 'AI 更新的页面标题')
    await page.evaluate(id => window.desktopAPI.documents!.save(id), course.documentId)
    expect(existsSync(originalCourse)).toBe(false)
    expect(await saved(movedCourse)).toEqual({ projectId, notes: '初稿', source: html('AI 更新的页面标题') })
  })
})
