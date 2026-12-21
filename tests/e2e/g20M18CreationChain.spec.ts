import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { chooseG20M24Workspace, closeG20M24App, configureG20M24Roles, createG20M24Connection,
  launchG20M24App } from './helpers/g20M24Harness'
import { m23Row, openM23Html } from './helpers/g20M23Harness'
import { M18_HTML, M18_MATERIAL, M18_MODEL, M18_PAGES, M18_PLAN, M18_REPRESENTATION, M18_SCRIPT,
  startG20M18Model } from './helpers/g20M18Model'

const root = resolve(__dirname, '../..')

for (const mode of ['default', 'automatic'] as const) {
  test(`M18-T04 local fake model completes ${mode} course creation through real tools and save/reopen`, async ({}, info) => {
    test.skip(process.platform !== 'win32', 'M18-T04 requires the Windows Electron workbench.')
    test.setTimeout(480_000)
    const base = join(process.env.AI_SCRATCH ?? root, 'output/g20/m18/creation-chain')
    mkdirSync(base, { recursive: true })
    const directory = mkdtempSync(join(base, `${mode}-`))
    const workspace = join(directory, 'workspace')
    mkdirSync(workspace)
    writeFileSync(join(workspace, 'material.md'), M18_MATERIAL, 'utf8')
    const fixture = { directory, workspace, profile: join(directory, 'profile'), courseFile: join(workspace, 'assembled.glx') }
    const model = await startG20M18Model(mode)
    const evidence: Record<string, unknown> = { case: 'M18-T04', mode, workspace, status: 'running' }
    let app: Awaited<ReturnType<typeof launchG20M24App>>['app'] | undefined
    let page: Awaited<ReturnType<typeof launchG20M24App>>['page'] | undefined
    let capture: Awaited<ReturnType<typeof launchG20M24App>>['capture'] | undefined
    try {
      const launched = await launchG20M24App(fixture); app = launched.app; page = launched.page; capture = launched.capture
      const connectionId = await createG20M24Connection(page, model.endpoint)
      await configureG20M24Roles(page, connectionId, M18_MODEL, M18_MODEL, true)
      await chooseG20M24Workspace(app, page, workspace)
      const instruction = mode === 'automatic'
        ? '请根据 material.md 自动创作两页互动课件，完成中间文件、按页组装、逐页视觉精修、保存，并列出假设。'
        : '请根据 material.md 创作两页互动课件；当前教学策划和框架 HTML 各给我审阅确认一次，然后完成后置表示规划、按页组装、视觉精修与保存。'
      await page.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(instruction)
      await page.getByRole('button', { name: '发送', exact: true }).click()
      const latest = () => page!.evaluate(async path => {
        const scope = await window.desktopAPI.execution!.workspace(path)
        return scope.conversations.flatMap(conversation => conversation.runIndex.builtinRunIds)
      }, workspace)
      await expect.poll(latest, { timeout: 60_000 }).toHaveLength(1)
      const runId = (await latest())[0]!
      evidence.runId = runId

      const card = page.getByRole('region', { name: 'AI 的提问', exact: true })
      const waitFor = async (ready: () => boolean) => {
        await expect.poll(() => model.error || ready(), { timeout: 90_000 }).not.toBe(false)
        if (model.error) throw new Error(model.error)
      }
      const showQuestion = async (index: number, path: string) => {
        await waitFor(() => model.calls.filter(call => call.name === 'ask_user').length >= index)
        const expand = page!.getByRole('button', { name: '展开对话', exact: true })
        if (await expand.isVisible()) await expand.click()
        await expect(card).toContainText(path)
      }
      if (mode === 'default') {
        await showQuestion(1, '01-teaching-plan.md')
        expect(readFileSync(join(workspace, '01-teaching-plan.md'), 'utf8')).toBe(M18_PLAN)
        await card.getByRole('group', { name: '可选答案', exact: true })
          .getByRole('button', { name: '确认当前教学策划', exact: true }).click()
        await showQuestion(2, '02-course-frame.html')
      } else {
        await waitFor(() => model.previewReady)
        await expect(card).toHaveCount(0)
      }

      expect(readFileSync(join(workspace, '01-teaching-plan.md'), 'utf8')).toBe(M18_PLAN)
      const htmlRegion = await openM23Html(page, '02-course-frame.html')
      const collapse = page.getByRole('button', { name: '收起对话', exact: true })
      if (await collapse.isVisible()) await collapse.click()
      const preview = htmlRegion.frameLocator('iframe[title="HTML 预览"]')
      const toolbar = htmlRegion.getByRole('toolbar', { name: 'HTML 分页', exact: true })
      await expect(toolbar).toContainText('1 / 2')
      await expect(preview.locator('#predict')).toBeVisible()
      await toolbar.getByRole('button', { name: '下一页', exact: true }).click()
      await expect(toolbar).toContainText('2 / 2')
      await expect(preview.locator('#explain')).toBeVisible()
      await expect(preview.getByRole('button', { name: '揭示结论' })).toBeVisible()
      evidence.preview = { pages: 2, interactiveControl: 'present in live workbench preview', currentHtmlConfirmed: mode === 'default' }
      await info.attach(`M18 ${mode} HTML preview`, { body: await htmlRegion.locator('iframe[title="HTML 预览"]').screenshot(), contentType: 'image/png' })
      expect(readFileSync(join(workspace, '02-course-frame.html'), 'utf8')).toBe(M18_HTML)
      expect(readFileSync(join(workspace, '02-presentation-script.md'), 'utf8')).toBe(M18_SCRIPT)
      if (mode === 'default') {
        await showQuestion(2, '02-course-frame.html')
        await card.getByRole('group', { name: '可选答案', exact: true })
          .getByRole('button', { name: '确认当前框架 HTML', exact: true }).click()
      } else model.releasePreview()

      await expect.poll(async () => (await page!.evaluate(id => window.desktopAPI.execution!.run(id), runId))?.status,
        { timeout: 300_000, intervals: [500] }).toMatch(/^(completed|partial|failed|stopped|interrupted)$/)
      const run = await page.evaluate(id => window.desktopAPI.execution!.run(id), runId)
      if (!run) throw new Error('Completed run was not readable')
      evidence.status = run.status
      evidence.tools = run.tools.map(tool => ({ name: tool.call.name, kind: tool.result?.kind,
        status: tool.result?.kind === 'document-operation' ? tool.result.result.status :
          tool.result?.kind === 'read' ? (tool.result.data as { status?: string })?.status : undefined,
        code: tool.result?.kind === 'error' ? tool.result.code : undefined }))
      evidence.error = model.error
      expect(model.error).toBeUndefined()
      expect(run.status, JSON.stringify(evidence.tools)).toBe('completed')
      const names = run.tools.map(tool => tool.call.name)
      const ask = run.tools.filter(tool => tool.call.name === 'ask_user')
      expect(ask).toHaveLength(mode === 'default' ? 2 : 0)
      const skillAt = (path: string) => run.tools.findIndex(tool => tool.call.name === 'file.read'
        && (tool.call.input as { source?: string }).source === 'skill'
        && (tool.call.input as { path?: string }).path === path)
      expect(skillAt('SKILL.md')).toBe(0)
      const capability = skillAt('references/representation-capabilities.md')
      expect(capability).toBeGreaterThan(0)
      expect(capability).toBeLessThan(names.indexOf('project.edit'))
      const created = run.tools.findIndex(tool => tool.call.name === 'file.write' && (tool.call.input as { kind?: string }).kind === 'glx-v2')
      expect(created).toBeGreaterThan(capability)
      expect(names.indexOf('project.edit')).toBeGreaterThan(created)
      expect(names.filter(name => name === 'view.observe' || name === 'project.edit')).toEqual([
        'project.edit', 'view.observe', 'project.edit', 'view.observe', 'project.edit',
      ])
      expect(names.filter(name => name === 'file.save')).toHaveLength(1)
      expect(names).not.toContain('build.write')
      expect(names).not.toContain('image.generate')
      for (const tool of run.tools.filter(tool => tool.call.name === 'project.edit'))
        expect(tool.result).toMatchObject({ kind: 'read', data: { status: 'applied' } })
      expect(run.tools.find(tool => tool.call.name === 'file.save')?.result).toMatchObject({ kind: 'read', data: { status: 'saved' } })
      if (mode === 'default') {
        expect(ask.every(tool => tool.result?.kind === 'read' && (tool.result.data as { status?: string }).status === 'answered')).toBe(true)
        expect(names.lastIndexOf('ask_user')).toBeLessThan(capability)
      }
      expect(readFileSync(join(workspace, '03-representation-plan.md'), 'utf8')).toBe(M18_REPRESENTATION)
      expect(existsSync(fixture.courseFile)).toBe(true)
      const persisted = modelToProjectData(await readGlxModel(fixture.courseFile))
      expect(persisted.deck.pages.map(item => item.id)).toEqual(M18_PAGES.map(item => item.id))
      for (const { id, path, title, note } of M18_PAGES) {
        expect(persisted.deck.pages.find(item => item.id === id)).toMatchObject({ path, title })
        const noteBlock = persisted.canvas.blocks.find(item => item.pageId === id)!
        expect(persisted.files[noteBlock.path]).toContain(note)
        expect(persisted.files[path]).toContain(title)
      }
      await m23Row(page, 'assembled.glx').dblclick()
      const tab = page.locator('.workspace-document-tabs').getByRole('tab', { name: /^assembled\.glx/ })
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      await page.getByRole('button', { name: '关闭 assembled.glx', exact: true }).click()
      await expect(tab).toHaveCount(0)
      await m23Row(page, 'assembled.glx').dblclick()
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      const reopened = await page.evaluate(async filename => (await window.desktopAPI.documents!.list())
        .find(item => item.binding.kind === 'file' && item.binding.path.endsWith(filename)), 'assembled.glx')
      if (!reopened) throw new Error('Reopened GLX was not registered')
      expect(reopened.model.kind).toBe('text')
      expect(reopened.dirty).toBe(false)
      expect(modelToProjectData(reopened.model)).toEqual(persisted)
      const glx = page.locator('.glx-workspace:visible')
      await glx.getByRole('button', { name: '预览', exact: true }).click()
      await expect(glx.frameLocator('iframe[title="index.html"]').locator('#predict')).toBeVisible()
      await glx.getByRole('button', { name: '下一页', exact: true }).click()
      const second = glx.frameLocator('iframe[title="explain.html"]')
      const reveal = second.getByRole('button', { name: '揭示结论', exact: true })
      await expect(reveal).toBeVisible()
      await expect(second.locator('#conclusion')).toHaveCount(1)
      await expect(second.locator('#conclusion')).toBeHidden()
      // Flush the hidden window's cross-process frame and hit-test its zoomed canvas in screen coordinates.
      const screenshot = await app.evaluate(async ({ BrowserWindow }) => {
        const image = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
        return image.toPNG().toString('base64')
      })
      await info.attach(`M18 ${mode} reopened GLX`, { body: Buffer.from(screenshot, 'base64'), contentType: 'image/png' })
      const position = await reveal.evaluate(element => {
        const box = element.getBoundingClientRect()
        return { x: (box.left + box.width / 2) / innerWidth, y: (box.top + box.height / 2) / innerHeight }
      })
      const frame = await glx.locator('iframe[title="explain.html"]').boundingBox()
      if (!frame) throw new Error('Reopened GLX preview frame is not visible')
      await page.mouse.click(frame.x + position.x * frame.width, frame.y + position.y * frame.height)
      await expect(second.locator('#conclusion')).toBeVisible()
      expect(capture.pageErrors).toEqual([])
      evidence.reopened = { revision: reopened.revision, dirty: reopened.dirty, pages: persisted.deck.pages.length, revealed: true }
      evidence.status = 'passed'
    } catch (error) {
      evidence.status = 'failed'
      evidence.pageText = await page?.locator('body').innerText().catch(() => '')
      evidence.errors = capture?.pageErrors
      evidence.failure = error instanceof Error ? error.stack ?? error.message : String(error)
      throw error
    } finally {
      model.releasePreview()
      evidence.modelCalls = model.calls
      evidence.modelError = model.error
      writeFileSync(join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n', 'utf8')
      await info.attach(`M18 ${mode} evidence`, { path: join(directory, 'evidence.json'), contentType: 'application/json' })
      if (app) await closeG20M24App(app)
      await model.close()
    }
  })
}
