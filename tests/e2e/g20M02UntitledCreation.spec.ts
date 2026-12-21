import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { BACKGROUND_E2E_ENV } from '../../src/main/windowVisibility'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { configureSelectionModel, createSelectionDocument, openSelectionCard, selectionRuntime, finishRound, heldRound, selectionServer, selectVisibleText } from './helpers/g20SelectionHarness'

const root = resolve(__dirname, '../..')
const markdownName = '无目录文档.md'
const initialText = '先观察再解释'
const revisedText = '先预测再观察'
const courseText = '无目录工程中的网页修改'
const pagesOf = (snapshot: DocumentSnapshot) => modelToProjectData(snapshot.model).deck.pages
const diskProject = async (file: string) => modelToProjectData(await readGlxModel(file))

async function readDocument(page: Page, id: string) {
  return page.evaluate(documentId => window.desktopAPI.documents!.read(documentId), id)
}

test('M02-T02 creates and edits untitled Markdown and GLX without choosing a folder, then saves and reopens both', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'M02-T02 checks Windows native save suggestions and the Electron workbench.')
  test.setTimeout(180_000)
  const output = join(process.env.AI_SCRATCH ?? join(root, 'output'), 'g20/m02/untitled-creation')
  mkdirSync(output, { recursive: true })
  const directory = mkdtempSync(join(output, 'run-'))
  const saved = join(directory, 'saved'), profile = join(directory, 'profile')
  const selectedSubdirectory = join(saved, 'sub'), otherWorkspace = join(directory, 'other-workspace')
  mkdirSync(saved); mkdirSync(selectedSubdirectory); mkdirSync(otherWorkspace)
  const markdownPath = join(saved, markdownName), coursePath = join(saved, '未命名.glx')
  const server = await selectionServer()
  let app = await electron.launch({ cwd: selectionRuntime, args: ['.', `--user-data-dir=${profile}`],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', [BACKGROUND_E2E_ENV]: '1' } })
  const evidence: Record<string, unknown> = { markdownPath, coursePath, steps: [] }
  const pageErrors: string[] = []
  try {
    let page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', error => pageErrors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000))
    await expect(page.getByRole('group', { name: '作品入口' })).toBeVisible()
    const managedRoot = await page.evaluate(async () => (await window.desktopAPI.execution!.workspace(null)).workspace.rootPath)
    evidence.managedRoot = managedRoot
    await configureSelectionModel(page, server.endpoint)

    // No workspace picker or filesystem create is used before either document is edited.
    await createSelectionDocument(page, 'markdown')
    const editor = page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })
    await expect(editor).toBeVisible()
    await editor.click()
    await page.keyboard.insertText(initialText)
    await expect.poll(() => page.evaluate(async () => (await window.desktopAPI.documents!.list())
      .some(item => item.binding.kind === 'untitled' && item.model.kind === 'markdown' && item.model.source.includes('先观察再解释')))).toBe(true)
    const markdown = await page.evaluate(async () => (await window.desktopAPI.documents!.list())
      .find(item => item.binding.kind === 'untitled' && item.model.kind === 'markdown' && item.model.source.includes('先观察再解释')))
    if (!markdown) throw new Error('UI did not create an editable untitled Markdown session')
    expect(markdown.binding).toMatchObject({ kind: 'untitled', suggestedName: '未命名 MD 文档.md' })
    if (markdown.model.kind !== 'markdown') throw new Error('Expected Markdown')
    const expectedMarkdownSource = markdown.model.source.replace(initialText, revisedText)
    await selectVisibleText(page, editor, initialText)
    const markdownRound = server.arm('m02-untitled-markdown', 'markdown-range', revisedText)
    const editCard = await openSelectionCard(page)
    await editCard.getByLabel('AI 修改要求', { exact: true }).fill('把当前选中文字改成先预测再观察')
    await editCard.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '发送前的服务与范围说明' })).toHaveCount(0)
    await heldRound(markdownRound)
    expect(markdownRound.readText).toBe(initialText)
    await finishRound(page, markdownRound)
    expect(markdownRound.returned).toMatchObject({ result: { documentId: markdown.documentId } })
    await expect.poll(async () => (await readDocument(page, markdown.documentId)).model).toMatchObject({ source: expectedMarkdownSource })
    const editedMarkdown = await readDocument(page, markdown.documentId)
    expect(editedMarkdown).toMatchObject({ binding: { kind: 'untitled' }, dirty: true })
    ;(evidence.steps as unknown[]).push({ phase: 'markdown-edited-before-save', documentId: markdown.documentId,
      revision: editedMarkdown.revision, undoDepth: editedMarkdown.undoDepth, binding: editedMarkdown.binding })

    await createSelectionDocument(page, 'glx')
    const glx = page.locator('.glx-workspace:visible')
    await expect(glx).toBeVisible()
    const course = await readDocument(page, (await glx.getAttribute('data-document-id'))!)
    expect(course.binding).toMatchObject({ kind: 'untitled', suggestedName: '未命名.glx' })
    await glx.getByRole('button', { name: '编辑本页' }).click()
    await glx.getByLabel('原件源码', { exact: true }).fill('<!doctype html><meta charset="utf-8"><h1>' + courseText + '</h1>')
    await glx.getByRole('button', { name: '返回画布' }).click()
    await expect(glx.frameLocator('iframe.glx-frame').getByRole('heading')).toHaveText(courseText)
    const editedCourse = await readDocument(page, course.documentId)
    expect(editedCourse).toMatchObject({ binding: { kind: 'untitled' }, dirty: true })
    expect((await readDocument(page, markdown.documentId)).model).toMatchObject({ source: expectedMarkdownSource })
    ;(evidence.steps as unknown[]).push({ phase: 'both-edited-before-save', courseId: course.documentId,
      courseRevision: editedCourse.revision, courseUndoDepth: editedCourse.undoDepth, markdownId: markdown.documentId })
    expect(existsSync(coursePath)).toBe(false)
    expect(existsSync(markdownPath)).toBe(false)

    await app.evaluate(({ dialog }, paths) => {
      const state = globalThis as typeof globalThis & { m02SaveDialogs?: { title?: string; defaultPath?: string; extension?: string }[] }
      state.m02SaveDialogs = []
      dialog.showSaveDialog = (async (...args: any[]) => {
        const options = args.at(-1) as { title?: string; defaultPath?: string; filters?: { extensions: string[] }[] }
        const extension = options.filters?.[0]?.extensions?.[0]
        state.m02SaveDialogs!.push({ title: options.title, defaultPath: options.defaultPath, extension })
        return { canceled: false, filePath: extension === 'md' ? paths.markdownPath : paths.coursePath }
      }) as typeof dialog.showSaveDialog
    }, { markdownPath, coursePath })
    await glx.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => existsSync(coursePath)).toBe(true)
    await expect.poll(async () => (await readDocument(page, course.documentId)).binding).toMatchObject({ kind: 'file', path: coursePath })
    const afterCourseSaveDialogs = await app.evaluate(() => (globalThis as any).m02SaveDialogs as { title?: string; defaultPath?: string; extension?: string }[])
    const markdownAfterCourseSave = await readDocument(page, markdown.documentId)
    evidence.courseSaveIsolation = { dialogs: afterCourseSaveDialogs, markdownBinding: markdownAfterCourseSave.binding,
      markdownDirty: markdownAfterCourseSave.dirty, markdownFileExists: existsSync(markdownPath) }
    expect(afterCourseSaveDialogs.map(dialog => dialog.extension)).toEqual(['glx'])
    expect(markdownAfterCourseSave).toMatchObject({ binding: { kind: 'untitled' }, dirty: true })
    expect(existsSync(markdownPath)).toBe(false)
    await glx.getByRole('button', { name: '添加空白页', exact: true }).click()
    await expect.poll(async () => pagesOf(await readDocument(page, course.documentId)).length).toBe(2)
    expect((await readDocument(page, course.documentId)).dirty).toBe(true)
    expect((await diskProject(coursePath)).deck.pages).toHaveLength(1)
    await page.locator('.workspace-document-tabs').getByRole('tab', { name: /未命名 MD 文档\.md/ }).click()
    await page.keyboard.press('Control+s')
    await expect.poll(() => existsSync(markdownPath)).toBe(true)
    await expect.poll(async () => (await readDocument(page, markdown.documentId)).binding).toMatchObject({ kind: 'file', path: markdownPath })
    const saveDialogs = await app.evaluate(() => (globalThis as any).m02SaveDialogs as { title?: string; defaultPath?: string; extension?: string }[])
    evidence.saveDialogs = saveDialogs
    const courseAfterMarkdownShortcut = await readDocument(page, course.documentId)
    const diskAfterMarkdownShortcut = await diskProject(coursePath)
    evidence.markdownShortcutIsolation = { courseDirty: courseAfterMarkdownShortcut.dirty,
      inMemoryCoursePages: pagesOf(courseAfterMarkdownShortcut).length,
      diskCoursePages: diskAfterMarkdownShortcut.deck.pages.length,
      dialogs: saveDialogs }
    expect(courseAfterMarkdownShortcut.dirty).toBe(true)
    expect(pagesOf(courseAfterMarkdownShortcut)).toHaveLength(2)
    expect(diskAfterMarkdownShortcut.deck.pages).toHaveLength(1)
    expect(saveDialogs.map(dialog => dialog.extension)).toEqual(['glx', 'md'])
    expect(saveDialogs.map(dialog => basename(dialog.defaultPath ?? ''))).toEqual(['未命名.glx', '未命名 MD 文档.md'])
    expect(saveDialogs.every(dialog => dirname(dialog.defaultPath ?? '').toLowerCase() === managedRoot.toLowerCase())).toBe(true)
    expect(readFileSync(markdownPath, 'utf8')).toBe(expectedMarkdownSource)
    await page.locator('.workspace-document-tabs').getByRole('tab', { name: /未命名\.glx/ }).click()
    await glx.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await readDocument(page, course.documentId)).dirty).toBe(false)
    expect((await app.evaluate(() => (globalThis as any).m02SaveDialogs as unknown[])).length).toBe(2)
    const archive = await diskProject(coursePath)
    expect(archive.deck.pages).toHaveLength(2)
    expect(archive.files[archive.deck.pages[0]!.path]).toContain(courseText)
    await page.screenshot({ path: join(directory, 'both-saved.png') })

    await app.evaluate(({ app, BrowserWindow }) => { BrowserWindow.getAllWindows().forEach(window => window.destroy()); app.exit(0) })
    await app.close()
    app = await electron.launch({ cwd: selectionRuntime, args: ['.', `--user-data-dir=${join(directory, 'reopen-profile')}`],
      env: { ...process.env, VITE_DEV_SERVER_URL: '', [BACKGROUND_E2E_ENV]: '1' } })
    page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000))
    page.setDefaultTimeout(15_000)
    page.on('pageerror', error => pageErrors.push(error.message))
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }) }, saved)
    await page.getByLabel('切换工作空间', { exact: true }).click()
    await page.getByRole('button', { name: '选择其他工作空间文件夹…', exact: true }).click()
    const tree = page.locator('.workspace-files-tree').getByRole('tree', { name: '工作空间文件' })
    await tree.getByRole('button', { name: markdownName, exact: true }).dblclick()
    await expect(page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })).toContainText(revisedText)
    await tree.getByRole('button', { name: basename(coursePath), exact: true }).dblclick()
    await expect(page.locator('.glx-workspace:visible')).toBeVisible()
    const reopened = await page.evaluate(async () => window.desktopAPI.documents!.list())
    const reopenedMarkdown = reopened.find(snapshot => snapshot.binding.kind === 'file' && snapshot.binding.path === markdownPath)
    const reopenedCourse = reopened.find(snapshot => snapshot.binding.kind === 'file' && snapshot.binding.path === coursePath)
    expect(reopenedMarkdown).toMatchObject({ model: { kind: 'markdown', source: expectedMarkdownSource }, dirty: false })
    expect(reopenedCourse).toBeDefined()
    expect(modelToProjectData(reopenedCourse!.model)).toEqual(archive)
    expect(reopenedCourse!.dirty).toBe(false)
    expect(pageErrors).toEqual([])
    expect(server.requests).toHaveLength(3)
    evidence.reopened = { markdownId: reopenedMarkdown?.documentId, courseId: reopenedCourse?.documentId,
      markdownSource: reopenedMarkdown?.model.kind === 'markdown' ? reopenedMarkdown.model.source : null,
      coursePages: pagesOf(reopenedCourse!) }
    await page.screenshot({ path: join(directory, 'both-reopened.png') })
    await info.attach('M02-T02 saved and reopened', { path: join(directory, 'both-reopened.png'), contentType: 'image/png' })

    // A shifted save must not write the old binding before opening Save As.
    const originalMarkdownBytes = readFileSync(markdownPath)
    const saveAsPath = join(saved, '无目录文档-另存.md')
    await app.evaluate(({ dialog }, nextPath) => {
      const state = globalThis as typeof globalThis & { m02SaveAsDialogs?: { defaultPath?: string; extension?: string }[] }
      state.m02SaveAsDialogs = []
      dialog.showSaveDialog = (async (...args: any[]) => {
        const options = args.at(-1) as { defaultPath?: string; filters?: { extensions: string[] }[] }
        state.m02SaveAsDialogs!.push({ defaultPath: options.defaultPath, extension: options.filters?.[0]?.extensions?.[0] })
        return { canceled: false, filePath: nextPath }
      }) as typeof dialog.showSaveDialog
    }, saveAsPath)
    await page.locator('.workspace-document-tabs').getByRole('tab', { name: /无目录文档\.md/ }).click()
    const reopenedEditor = page.getByRole('textbox', { name: '正文编辑', exact: true }).filter({ visible: true })
    await reopenedEditor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('，另存副本')
    await page.keyboard.press('Control+Shift+s')
    await expect.poll(() => existsSync(saveAsPath)).toBe(true)
    await expect.poll(async () => (await readDocument(page, reopenedMarkdown!.documentId)).binding).toMatchObject({ kind: 'file', path: saveAsPath })
    const saveAsSnapshot = await readDocument(page, reopenedMarkdown!.documentId)
    const saveAsDialogs = await app.evaluate(() => (globalThis as any).m02SaveAsDialogs as { defaultPath?: string; extension?: string }[])
    expect(saveAsDialogs).toHaveLength(1)
    expect(saveAsDialogs[0]?.extension).toBe('md')
    expect(readFileSync(markdownPath)).toEqual(originalMarkdownBytes)
    expect(saveAsSnapshot.documentId).toBe(reopenedMarkdown!.documentId)
    expect(saveAsSnapshot.binding).toMatchObject({ kind: 'file', path: saveAsPath })
    expect(saveAsSnapshot.model.kind).toBe('markdown')
    if (saveAsSnapshot.model.kind !== 'markdown') throw new Error('Save As changed Markdown model kind')
    expect(saveAsSnapshot.model.source).toContain('另存副本')
    expect(readFileSync(saveAsPath, 'utf8')).toBe(saveAsSnapshot.model.source)
    expect(saveAsSnapshot.undoDepth).toBeGreaterThan(reopenedMarkdown!.undoDepth)
    evidence.saveAsShortcut = { dialogs: saveAsDialogs, originalUnchanged: true,
      oldPath: markdownPath, newPath: saveAsPath, documentIdUnchanged: true,
      undoDepthBefore: reopenedMarkdown!.undoDepth, undoDepthAfter: saveAsSnapshot.undoDepth,
      binding: saveAsSnapshot.binding }

    // Select a child folder in A, then authorize B in Main without switching
    // the visible workspace. The Save As hint must still follow A/sub.
    const treeInA = page.locator('.workspace-files-tree').getByRole('tree', { name: '工作空间文件' })
    await treeInA.getByRole('button', { name: 'sub', exact: true }).click()
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }) }, otherWorkspace)
    const authorizedB = await page.evaluate(async () => window.desktopAPI.lesson!({ operation: 'choose-workspace' }))
    expect(authorizedB.directory).toBe(otherWorkspace)
    await expect(page.getByLabel('切换工作空间', { exact: true })).toHaveAttribute('title', saved)

    const priorMarkdownIds = await page.evaluate(async () => (await window.desktopAPI.documents!.list())
      .filter(item => item.model.kind === 'markdown').map(item => item.documentId))
    await createSelectionDocument(page, 'markdown')
    await expect.poll(() => page.evaluate(async prior => (await window.desktopAPI.documents!.list())
      .some(item => item.model.kind === 'markdown' && item.binding.kind === 'untitled' && !prior.includes(item.documentId)), priorMarkdownIds),
      { timeout: 15_000 }).toBe(true)
    const workspaceUntitled = await page.evaluate(async prior => (await window.desktopAPI.documents!.list())
      .find(item => item.model.kind === 'markdown' && item.binding.kind === 'untitled' && !prior.includes(item.documentId)), priorMarkdownIds)
    if (!workspaceUntitled) throw new Error('Selected-workspace create did not open an untitled Markdown session')
    const workspaceSavePath = join(selectedSubdirectory, '所选目录首存.md')
    await app.evaluate(({ dialog }, nextPath) => {
      const state = globalThis as typeof globalThis & { m02WorkspaceSaveDialogs?: { defaultPath?: string; extension?: string }[] }
      state.m02WorkspaceSaveDialogs = []
      dialog.showSaveDialog = (async (...args: any[]) => {
        const options = args.at(-1) as { defaultPath?: string; filters?: { extensions: string[] }[] }
        state.m02WorkspaceSaveDialogs!.push({ defaultPath: options.defaultPath, extension: options.filters?.[0]?.extensions?.[0] })
        return { canceled: false, filePath: nextPath }
      }) as typeof dialog.showSaveDialog
    }, workspaceSavePath)
    const workspaceEditor = page.getByRole('region', { name: '教学文档 未命名 MD 文档.md', exact: true })
      .getByRole('textbox', { name: '正文编辑', exact: true })
    await expect(workspaceEditor).toBeVisible()
    await workspaceEditor.focus()
    await expect(workspaceEditor).toBeFocused()
    await page.keyboard.insertText('所选空间的新文档')
    await page.keyboard.press('Control+s')
    await expect.poll(() => existsSync(workspaceSavePath)).toBe(true)
    const workspaceSaveDialogs = await app.evaluate(() => (globalThis as any).m02WorkspaceSaveDialogs as { defaultPath?: string; extension?: string }[])
    expect(workspaceSaveDialogs).toHaveLength(1)
    expect(workspaceSaveDialogs[0]?.extension).toBe('md')
    expect(dirname(workspaceSaveDialogs[0]?.defaultPath ?? '').toLowerCase()).toBe(selectedSubdirectory.toLowerCase())
    const workspaceSaved = await readDocument(page, workspaceUntitled.documentId)
    expect(workspaceSaved.binding).toMatchObject({ kind: 'file', path: workspaceSavePath })
    expect(workspaceSaved.documentId).toBe(workspaceUntitled.documentId)
    expect(readFileSync(workspaceSavePath, 'utf8')).toContain('所选空间的新文档')
    evidence.selectedWorkspaceFirstSave = { selectedDirectory: selectedSubdirectory, otherAuthorizedWorkspace: authorizedB.directory,
      visibleWorkspace: saved, dialogs: workspaceSaveDialogs, documentId: workspaceSaved.documentId,
      binding: workspaceSaved.binding, source: workspaceSaved.model.kind === 'markdown' ? workspaceSaved.model.source : null }
    evidence.pageErrors = pageErrors
    await page.screenshot({ path: join(directory, 'selected-workspace-first-save.png') })
  } catch (error) {
    evidence.failure = error instanceof Error ? error.message : String(error)
    evidence.pageErrors = pageErrors
    evidence.requests = server.requests.length
    evidence.rounds = server.rounds
    await app.windows()[0]?.screenshot({ path: join(directory, 'failure.png'), fullPage: true }).catch(() => undefined)
    throw error
  } finally {
    writeFileSync(join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2))
    await app.evaluate(({ app, BrowserWindow }) => { BrowserWindow.getAllWindows().forEach(window => window.destroy()); app.exit(0) }).catch(() => undefined)
    await app.close().catch(() => undefined)
    await server.close()
  }
})
