import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { committedFact } from '../../src/core/tools/modelToolResult'
import { action, filesFixture, heading, html, snapshot, withFiles } from './helpers/glxDesktopFiles'
import { openLiveCanvas, preview, writeCanvas } from './helpers/glxLiveCanvas'

test('生成中的同一 GLX 画布可浏览和接收正式工具修改，人工写入被拒，任务结束恢复编辑', async ({}, info) => {
  const fixture = filesFixture(info), name = '生成中.glx', file = join(fixture.workspace, name)
  await writeCanvas(file, ['第一页', '第二页'].map((title, i) => ({ id: 'p' + i, title, source: html(title) })),
    [{ id: 'caption', pageId: 'p0', path: 'caption.html', shared: true, frame: { x: 300, y: 210, w: 220, h: 140, z: 1 } }],
    { 'caption.html': Buffer.from('<p>附注</p>') })
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    const canvas = await openLiveCanvas(desktop, fixture.workspace, name)
    const { documentId } = await snapshot(page, file)
    const tools = canvas.getByRole('group', { name: '画布工具' })
    const view = canvas.getByRole('region', { name: '自由画布' })
    const scene = canvas.locator('.glx-surface-world')
    const original = await scene.elementHandle()
    const zoom = tools.getByTitle('实际大小')
    await tools.getByTitle('放大').click()
    const before = await zoom.innerText()
    await app.evaluate(async ({ app }, documentId) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const { documentHost } = load('./dist-electron/main/workbench/documentHost.js') as typeof import('../../src/main/workbench/documentHost')
      await documentHost().tools.beginRun({ runId: 'generation-ui', actor: 'agent', holdHumanEditing: true,
        documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    }, documentId)
    for (const name of ['编辑本页', '插入原件', '导入网页', '数据联动']) await expect(action(page, name)).toBeDisabled()
    await expect(tools.getByRole('status')).toHaveText('生成中 · 只读预览')
    await canvas.locator('.glx-surface-page').dblclick()
    await expect(page.getByLabel('原件源码')).toHaveCount(0)
    const inspect = action(page, '原件与镜头')
    if (await inspect.getAttribute('aria-pressed') !== 'true') await inspect.click()
    for (const name of ['打开原件', '放到本页', '新增镜头', '添加空白页', '重命名页面', '复制页面'])
      await expect(canvas.getByRole('button', { name, exact: true })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: '全景', exact: true })).toBeEnabled()
    await expect(canvas.locator('.glx-rail-page').last()).toBeEnabled()
    const block = canvas.locator('[data-block-id="caption"]')
    await block.hover()
    const rect = (await block.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width / 2 + 45, rect.y + rect.height / 2, { steps: 3 })
    await expect(block).toHaveCSS('left', '300px')
    await page.mouse.up()
    await expect(block).toHaveAttribute('data-selected', 'true')
    await expect(canvas.getByRole('button', { name: '共享引用' })).toBeDisabled()
    await view.press('Delete')
    await expect(block).toBeVisible()
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    await expect(zoom).toHaveText(before)
    await tools.getByTitle('放大').click()
    await expect(zoom).not.toHaveText(before)
    const area = (await view.boundingBox())!, start = (await scene.boundingBox())!
    const x = area.x + area.width / 2, y = area.y + area.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(x + 40, y + 30, { steps: 4 })
    await page.mouse.up({ button: 'middle' })
    const end = (await scene.boundingBox())!
    expect(end.x - start.x).toBeCloseTo(40, 0)
    expect(end.y - start.y).toBeCloseTo(30, 0)
    await tools.getByTitle('适应窗口').click()
    await expect(canvas.locator('.glx-rail-page')).toHaveCount(2)
    await preview(page)
    await action(page, '下一页').click()
    await expect(heading(page)).toHaveText('第二页')
    const result = await app.evaluate(async ({ app }, documentId) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const { documentHost } = load('./dist-electron/main/workbench/documentHost.js') as typeof import('../../src/main/workbench/documentHost')
      const host = documentHost()
      const applied = await host.tools.execute('generation-ui', 'formal-live-content', { name: 'file.patch', input: {
        source: 'project', path: 'p1.html', oldText: '第二页', newText: '正式生成内容已经实时到达' } })
      const session = host.registry.get(documentId), current = session.read()
      const human = await session.execute({ documentId, epoch: current.epoch, baseRevision: current.revision,
        operationId: 'human-rejected-during-generation', actor: 'human', mutation: { type: 'undo' } })
      return { applied, human, blocked: current.humanEditingBlocked }
    }, documentId)
    expect(committedFact('file.patch', result.applied)).toMatchObject({ documentId, status: 'applied' })
    expect(result.blocked).toBe(true)
    expect(result.human).toMatchObject({ status: 'denied', code: 'generation-in-progress' })
    await expect(heading(page)).toHaveText('正式生成内容已经实时到达')
    await preview(page, false)
    await expect(action(page, '撤销')).toBeDisabled()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1050, 720))
    await expect.poll(async () => (await view.boundingBox())!.height).toBeGreaterThan(180)
    const retained = await scene.elementHandle()
    await app.evaluate(async ({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      await load('./dist-electron/main/workbench/documentHost.js').documentHost().tools.stop('generation-ui')
    })
    await expect(action(page, '编辑本页')).toBeEnabled()
    await expect(canvas.getByRole('button', { name: '添加空白页' })).toBeEnabled()
    expect(await retained!.evaluate(element => element.isConnected)).toBe(true)
    await action(page, '撤销').click()
    await expect(heading(page)).toHaveText('第二页')
  })
})
