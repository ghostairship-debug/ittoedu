import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installHostToolTestTransport } from './helpers/g20HostTools'
import { chooseM20Workspace, m20OpenFile } from './helpers/g20M20Harness'
import { edit, filesFixture, html, openProject, projectFile, saved, withFiles } from './helpers/glxDesktopFiles'
import { projectEditRun } from './helpers/glxFileTools'

const humanMarkdown = '# Start\n\nHUMAN dirty segment\n'
const aiMarkdown = '# Start\n\nAI dirty segment\n'

test('S09-T01 tree rename retains two dirty sessions, conversation context and History through AI edits and save', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'The workspace file tree acceptance carrier is Windows Electron.')
  test.setTimeout(150_000)
  const fixture = filesFixture(info), { workspace } = fixture
  const oldMarkdown = join(workspace, 'draft.md'), newMarkdown = join(workspace, 'renamed.md')
  const oldCourse = join(workspace, 'course.glx'), newCourse = join(workspace, 'renamed-course.glx')
  writeFileSync(oldMarkdown, '# Start\n\nOriginal segment\n')
  const projectId = await projectFile(oldCourse, '课前准备')
  await withFiles(fixture, async ({ app, page }) => {
    await installHostToolTestTransport(app, page)
    await chooseM20Workspace(app, page, workspace)
    const files = page.locator('.workspace-files-tree'), tree = files.getByRole('tree', { name: '工作空间文件' })
    const rename = async (oldName: string, newName: string) => {
      const row = tree.getByRole('button', { name: oldName, exact: true })
      await row.click(); await row.press('F2')
      const input = files.getByLabel('文件名称')
      await input.fill(newName); await input.press('Enter')
      await expect(tree.getByRole('button', { name: newName, exact: true })).toBeVisible()
      await expect(tree.getByRole('button', { name: oldName, exact: true })).toHaveCount(0)
    }

    await m20OpenFile(page, 'draft.md', 'markdown')
    await openProject(page, 'course.glx')
    await edit(page, '重命名前的人工标题')
    const opened = await page.evaluate(async input => {
      const documents = window.desktopAPI!.documents!
      const entries = await documents.list()
      const [markdown, course] = [input.markdown, input.course].map(file => entries.find(s => s.binding.kind === 'file' && s.binding.path === file))
      if (!markdown || !course) throw new Error('未找到已打开的文档')
      const mdEdit = await documents.dispatch({ documentId: markdown.documentId, epoch: markdown.epoch,
        baseRevision: markdown.revision, actor: 'human', operationId: 's09-t01-human-md',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: input.humanMarkdown } } })
      if (mdEdit.status !== 'applied') throw new Error('Markdown 输入未生效')
      const [md, cw] = await Promise.all([documents.read(markdown.documentId), documents.read(course.documentId)])
      const execution = window.desktopAPI!.execution!, space = await execution.workspace(input.workspace)
      const created = await execution.createConversation(space.workspace.workspaceId, 'S09 改名续作')
      const conversation = await execution.draft({ workspaceId: space.workspace.workspaceId,
        conversationId: created.conversationId, expectedRevision: created.revision,
        text: '改名后继续编辑当前两份未保存文档',
        documents: [md, cw].map(snapshot => ({ documentId: snapshot.documentId, epoch: snapshot.epoch,
          revision: snapshot.revision, writable: [{ kind: 'document' as const }] })), attachments: [] })
      return { markdown: md, course: cw, workspaceId: space.workspace.workspaceId, conversation }
    }, { markdown: oldMarkdown, course: oldCourse, humanMarkdown, workspace })
    expect(opened.markdown.dirty).toBe(true)
    expect(opened.course.dirty).toBe(true)
    expect(opened.markdown.undoDepth).toBeGreaterThan(0)
    expect(opened.course.undoDepth).toBeGreaterThan(0)
    expect(opened.conversation.inputDraft).toBe('改名后继续编辑当前两份未保存文档')
    expect(opened.conversation.frozenContextRefs.map(ref => ref.documentId).sort()).toEqual(
      [opened.markdown.documentId, opened.course.documentId].sort())

    const mdHandle = await page.evaluate(async input => window.g20HostTool({ kind: 'begin', runId: 's09-t01-md-ai',
      documentId: input.documentId, target: { kind: 'markdown-range', from: input.from, to: input.from + 5 } }),
    { documentId: opened.markdown.documentId, from: humanMarkdown.indexOf('HUMAN') })
    const patch = await projectEditRun(page, opened.course.documentId)
    expect(typeof mdHandle).toBe('string')

    await rename('draft.md', 'renamed.md')
    await rename('course.glx', 'renamed-course.glx')
    const renamed = await page.evaluate(async input => {
      const documents = window.desktopAPI!.documents!, execution = window.desktopAPI!.execution!
      const [markdown, course, conversation] = await Promise.all([
        documents.read(input.markdownId), documents.read(input.courseId),
        execution.conversation(input.workspaceId, input.conversationId),
      ])
      return { markdown, course, conversation }
    }, { markdownId: opened.markdown.documentId, courseId: opened.course.documentId,
      workspaceId: opened.workspaceId, conversationId: opened.conversation.conversationId })
    expect(renamed.markdown).toMatchObject({ documentId: opened.markdown.documentId, epoch: opened.markdown.epoch,
      revision: opened.markdown.revision, undoDepth: opened.markdown.undoDepth, dirty: true,
      binding: { kind: 'file', path: newMarkdown } })
    expect(renamed.course).toMatchObject({ documentId: opened.course.documentId, epoch: opened.course.epoch,
      revision: opened.course.revision, undoDepth: opened.course.undoDepth, dirty: true,
      binding: { kind: 'file', path: newCourse } })
    expect(renamed.conversation).toEqual(opened.conversation)
    await expect(page.locator('.workspace-document-tabs').getByRole('tab', { name: /renamed\.md/ })).toBeVisible()
    await expect(page.locator('.workspace-document-tabs').getByRole('tab', { name: /renamed-course\.glx/ })).toBeVisible()

    const mdAi = await page.evaluate(async handle => window.g20HostTool({ kind: 'call', runId: 's09-t01-md-ai',
      call: { name: 'text.replace', input: { target: handle, content: 'AI' } } }), mdHandle as string)
    await patch('重命名前的人工标题', '重命名后的 AI 标题')
    expect(mdAi).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const afterAi = await page.evaluate(async input => {
      const documents = window.desktopAPI!.documents!
      return { markdown: await documents.read(input.markdownId), course: await documents.read(input.courseId) }
    }, { markdownId: opened.markdown.documentId, courseId: opened.course.documentId })
    expect(afterAi.markdown.undoDepth).toBe(opened.markdown.undoDepth + 1)
    expect(afterAi.course.undoDepth).toBe(opened.course.undoDepth + 1)
    expect(afterAi.markdown.model.kind === 'markdown' && afterAi.markdown.model.source).toBe(aiMarkdown)

    // Walk across the rename boundary: the AI step undoes to the earlier human edit, then redoes.
    const history = await page.evaluate(async input => {
      const documents = window.desktopAPI!.documents!
      const walk = async (documentId: string, name: string) => {
        const before = await documents.read(documentId)
        const undo = await documents.dispatch({ documentId, epoch: before.epoch, baseRevision: before.revision,
          actor: 'human', operationId: `s09-t01-undo-${name}`, mutation: { type: 'undo' } })
        const undone = await documents.read(documentId)
        const redo = await documents.dispatch({ documentId, epoch: undone.epoch, baseRevision: undone.revision,
          actor: 'human', operationId: `s09-t01-redo-${name}`, mutation: { type: 'redo' } })
        return { undo, undone, redo, redone: await documents.read(documentId) }
      }
      return { markdown: await walk(input.markdownId, 'md'), course: await walk(input.courseId, 'course') }
    }, { markdownId: opened.markdown.documentId, courseId: opened.course.documentId })
    expect(history.markdown.undo).toMatchObject({ status: 'applied' })
    expect(history.course.undo).toMatchObject({ status: 'applied' })
    expect(history.markdown.redo).toMatchObject({ status: 'applied' })
    expect(history.course.redo).toMatchObject({ status: 'applied' })
    expect(history.markdown.undone.model.kind === 'markdown' && history.markdown.undone.model.source).toBe(humanMarkdown)
    expect(history.markdown.redone.model.kind === 'markdown' && history.markdown.redone.model.source).toBe(aiMarkdown)
    const original = (snapshot: typeof history.course.undone) => Buffer.from(snapshot.model.resources.assets['p0.html']).toString()
    expect(original(history.course.undone)).toBe(html('重命名前的人工标题'))
    expect(original(history.course.redone)).toBe(html('重命名后的 AI 标题'))

    await page.evaluate(async ids => {
      const documents = window.desktopAPI!.documents!
      await documents.save(ids.markdownId)
      await documents.save(ids.courseId)
    }, { markdownId: opened.markdown.documentId, courseId: opened.course.documentId })
    expect(readFileSync(newMarkdown, 'utf8')).toBe(aiMarkdown)
    expect(existsSync(oldMarkdown)).toBe(false)
    expect(existsSync(oldCourse)).toBe(false)
    expect(await saved(newCourse)).toEqual({ projectId, source: html('重命名后的 AI 标题'), notes: '课前准备' })
    expect(afterAi.course.epoch).toBe(opened.course.epoch)
    expect(afterAi.markdown.epoch).toBe(opened.markdown.epoch)
  })
})
