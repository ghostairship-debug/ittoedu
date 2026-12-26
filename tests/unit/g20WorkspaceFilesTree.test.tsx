import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { LessonDirectoryTree } from '../../src/renderer/lessonWorkspace/view/LessonDirectoryTree'
import { LessonWorkspaceShell, type LessonWorkspaceShellHandle } from '../../src/renderer/lessonWorkspace/LessonWorkspaceShell'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { dispatchRevealInExplorer } from '../../src/renderer/workbench/revealInExplorer'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { createLessonDocumentFiles } from '../../src/main/lessonDocumentFiles'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest, WorkspaceListItem } from '../../src/shared/workbench/workspaceFiles'

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
const roots: string[] = []
const services: WorkspaceFilesDesktopService[] = []
afterEach(async () => { cleanup(); vi.unstubAllGlobals(); for (const service of services.splice(0)) service.dispose(); vi.restoreAllMocks(); for (const root of roots.splice(0)) { if (!root.startsWith(os.tmpdir())) throw new Error('Invalid temp root'); await fs.rm(root, { recursive: true, force: true }) } })
async function fixture() { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-file-tree-')); roots.push(root); return root }
it.each(['rename', 'move'] as const)('keeps the original %s source when browsing another file while its dialog is open', async operation => {
  const directory = await fixture(), target = path.join(directory, 'target')
  await fs.mkdir(target); await fs.writeFile(path.join(directory, 'a.txt'), 'A'); await fs.writeFile(path.join(directory, 'b.txt'), 'B')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files)
  services.push(service); await service.authorizeRoot(directory)
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  const a = await screen.findByRole('button', { name: 'a.txt' })
  fireEvent.click(a)
  if (operation === 'rename') {
    fireEvent.keyDown(a, { key: 'F2' })
    fireEvent.change(screen.getByLabelText('文件名称'), { target: { value: 'new.txt' } })
  } else {
    fireEvent.contextMenu(a)
    fireEvent.click(within(screen.getByRole('menu', { name: '文件菜单' })).getByRole('menuitem', { name: '移动到…' }))
    const destination = await screen.findByLabelText('目标文件夹')
    await waitFor(() => expect([...destination.querySelectorAll('option')].some(option => option.textContent === 'target')).toBe(true))
    fireEvent.change(destination, { target: { value: [...destination.querySelectorAll('option')].find(option => option.textContent === 'target')!.value } })
  }
  fireEvent.click(screen.getByRole('button', { name: 'b.txt' }))
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(await fs.readFile(operation === 'rename' ? path.join(directory, 'new.txt') : path.join(target, 'a.txt'), 'utf8')).toBe('A')
  expect(await fs.readFile(path.join(directory, 'b.txt'), 'utf8')).toBe('B')
  await expect(fs.access(path.join(directory, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
})
it('searches a collapsed folder by path and opens only the selected result, keeping the query until explicit reveal', async () => {
  const directory = await fixture(), folder = path.join(directory, 'unit')
  await fs.mkdir(folder)
  await fs.writeFile(path.join(directory, 'a.md'), 'other')
  await fs.writeFile(path.join(folder, 'a.md'), 'target')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files)
  services.push(service); await service.authorizeRoot(directory)
  const onFile = vi.fn()
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})}
    onFile={onFile} onDirectory={vi.fn()} />)
  await screen.findByRole('button', { name: '展开 unit' })
  const search = screen.getByRole('searchbox', { name: '搜索工作空间文件' })
  fireEvent.change(search, { target: { value: 'UNIT\\a' } })
  await screen.findByTitle('unit/a.md')
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
  expect(onFile).not.toHaveBeenCalled()
  fireEvent.keyDown(search, { key: 'Enter' })
  await waitFor(() => expect(onFile).toHaveBeenCalledExactlyOnceWith({ name: 'a.md', path: path.join(folder, 'a.md'), kind: 'file' }))
  expect(search).toHaveValue('UNIT\\a')
  act(() => dispatchRevealInExplorer({ path: 'a.md', kind: 'file' }))
  await waitFor(() => expect(search).toHaveValue(''))
  expect(onFile).toHaveBeenCalledTimes(1)
})
it('reports selected file and folder scopes without opening a file on single click', async () => {
  const directory = await fixture(), folder = path.join(directory, 'unit')
  await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'a.md'), 'text')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files)
  services.push(service); await service.authorizeRoot(directory)
  const onScope = vi.fn(), onFile = vi.fn()
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})}
    onFile={onFile} onDirectory={vi.fn()} onScope={onScope} />)
  fireEvent.click(await screen.findByRole('button', { name: 'unit' }))
  await waitFor(() => expect(onScope).toHaveBeenCalledWith(folder, 'folder', expect.any(String)))
  fireEvent.click(screen.getByRole('button', { name: '展开 unit' }))
  fireEvent.click(await screen.findByRole('button', { name: 'a.md' }))
  await waitFor(() => expect(onScope).toHaveBeenLastCalledWith(path.join(folder, 'a.md'), 'file', expect.any(String)))
  expect(onFile).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '工作空间根目录' }))
  expect(onScope).toHaveBeenLastCalledWith(directory, 'folder', expect.any(String))
})
it('keeps a newer watcher listing when an earlier refresh returns after it', async () => {
  const directory = await fixture()
  const root = { workspaceId: 'workspace', rootEntryId: 'root', resolvedPath: directory }
  const a: WorkspaceListItem = { status: 'accessible', entryId: 'a', name: 'a.md', kind: 'file' }
  const b: WorkspaceListItem = { status: 'accessible', entryId: 'b', name: 'b.md', kind: 'file' }
  const listeners = new Set<(event: { workspaceId: string }) => void>()
  let entries = [a], holdNext = false, heldStarted = false, listRequests = 0, activeLists = 0, maxActiveLists = 0
  let release!: (value: { entries: WorkspaceListItem[] }) => void
  const held = new Promise<{ entries: WorkspaceListItem[] }>(resolve => { release = resolve })
  const files = Object.assign(async (request: WorkspaceFilesRequest): Promise<unknown> => {
    if (request.type === 'root') return root
    if (request.type === 'watch') return { workspaceId: root.workspaceId, watching: true }
    if (request.type === 'unwatch') return { workspaceId: root.workspaceId, watching: false }
    if (request.type === 'list') {
      ++listRequests; ++activeLists; maxActiveLists = Math.max(maxActiveLists, activeLists)
      try {
        if (holdNext) { holdNext = false; heldStarted = true; return await held }
        return { entries }
      } finally { --activeLists }
    }
    throw new Error(`Unexpected ${request.type}`)
  }, { subscribe(listener: (event: { workspaceId: string }) => void) { listeners.add(listener); return () => { listeners.delete(listener) } } }) as unknown as WorkspaceFilesAPI
  render(<LessonDirectoryTree directory={directory} files={files} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  await screen.findByRole('button', { name: 'a.md' })
  await waitFor(() => expect(listeners.size).toBe(1))
  holdNext = true
  fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  await waitFor(() => expect(heldStarted).toBe(true))
  const heldRequestCount = listRequests
  entries = [a, b]
  act(() => { for (const listener of listeners) listener({ workspaceId: root.workspaceId }) })
  expect(listRequests).toBe(heldRequestCount)
  expect(maxActiveLists).toBe(1)
  await act(async () => { release({ entries: [a] }); await held })
  await screen.findByRole('button', { name: 'b.md' })
  expect(listRequests).toBe(heldRequestCount + 1)
  expect(maxActiveLists).toBe(1)
  expect(screen.getByRole('button', { name: 'b.md' })).toBeInTheDocument()
})
it('retains expansion and selection when a watcher sees an external directory rename', async () => {
  const directory = await fixture()
  const folder = path.join(directory, 'folder')
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, 'note.md'), 'keep')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files)
  services.push(service); await service.authorizeRoot(directory)
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '展开 folder' }))
  const note = await screen.findByRole('button', { name: 'note.md' })
  fireEvent.click(note)
  const folderId = screen.getByRole('button', { name: 'folder' }).getAttribute('data-entry-id')
  const noteId = note.getAttribute('data-entry-id')

  await fs.rename(folder, path.join(directory, 'renamed'))
  const renamed = await screen.findByRole('button', { name: 'renamed' })
  expect(renamed).toHaveAttribute('data-entry-id', folderId)
  expect(renamed.closest('li')).toHaveAttribute('data-open', 'true')
  expect(screen.getByRole('button', { name: 'note.md' })).toHaveAttribute('data-entry-id', noteId)
  expect(screen.getByRole('button', { name: 'note.md' })).toHaveAttribute('aria-pressed', 'true')
})
it('does not submit a rename when Enter belongs to its Cancel button', async () => {
  const directory = await fixture()
  await fs.writeFile(path.join(directory, 'note.md'), 'keep')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files)
  services.push(service); await service.authorizeRoot(directory)
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  const note = await screen.findByRole('button', { name: 'note.md' })
  fireEvent.click(note)
  fireEvent.keyDown(note, { key: 'F2' })
  fireEvent.change(screen.getByLabelText('文件名称'), { target: { value: 'wrong.md' } })
  const cancel = screen.getByRole('button', { name: '取消' })
  fireEvent.keyDown(cancel, { key: 'Enter' })
  fireEvent.click(cancel)
  expect(await fs.readFile(path.join(directory, 'note.md'), 'utf8')).toBe('keep')
  await expect(fs.access(path.join(directory, 'wrong.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})
it('moves a Markdown file through explicit resource choice and keeps an expanded destination while refreshing results', async () => {
  const directory = await fixture(), target = path.join(directory, 'target')
  await fs.mkdir(target); await fs.writeFile(path.join(directory, 'note.md'), '![A](image.png)'); await fs.writeFile(path.join(directory, 'image.png'), 'image')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files)
  services.push(service); await service.authorizeRoot(directory)
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '展开 target' }))
  fireEvent.click(await screen.findByRole('button', { name: 'note.md' }))
  fireEvent.contextMenu(screen.getByRole('button', { name: 'note.md' }))
  fireEvent.click(within(screen.getByRole('menu', { name: '文件菜单' })).getByRole('menuitem', { name: '移动到…' }))
  const select = await screen.findByLabelText('目标文件夹')
  await waitFor(() => expect([...select.querySelectorAll('option')].some(item => item.textContent === 'target')).toBe(true))
  const targetId = [...select.querySelectorAll('option')].find(item => item.textContent === 'target')!.value
  fireEvent.change(select, { target: { value: targetId } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  const continueResources = await screen.findByRole('button', { name: '连同资源继续' }); await waitFor(() => expect(continueResources).not.toBeDisabled()); fireEvent.click(continueResources)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(await fs.readFile(path.join(target, 'note.md'), 'utf8')).toBe('![A](image.png)')
  expect(await fs.readFile(path.join(target, 'image.png'), 'utf8')).toBe('image')
  expect(await fs.readFile(path.join(directory, 'image.png'), 'utf8')).toBe('image')
  expect(screen.getByRole('button', { name: 'target' }).closest('li')).toHaveAttribute('data-open', 'true')
  expect(screen.getByRole('button', { name: 'note.md' })).toBeInTheDocument()
})
it('renames a dirty open tab without replacing its editor, preserves History, and saves only the new binding', async () => {
  const directory = await fixture(), filename = path.join(directory, 'note.md')
  await fs.writeFile(filename, '原稿')
  const { host, documents } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  const files = { ...createLessonDocumentFiles({ recoveryDirectory: path.join(directory, 'ai'), validateTarget: async () => {}, documents }), documents }
  const handle = createRef<LessonWorkspaceShellHandle>()
  render(<LessonWorkspaceShell ref={handle} workspaceFiles={service.operate} documentPort={files} lessonOperation={async request => request.operation === 'choose-workspace' ? { directory } : { lessons: [], projects: [], conversations: [] }} />)
  fireEvent.click(screen.getByRole('button', { name: '选择其他工作空间文件夹…' }))
  fireEvent.dblClick(await screen.findByRole('button', { name: 'note.md' }))
  fireEvent.click(screen.getByRole('button', { name: 'note.md' }))
  await screen.findByText('原稿')
  const editor = document.querySelector('.ProseMirror')!
  const before = (await documents.list())[0]!
  await act(async () => { await documents.dispatch({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision, operationId: 'edit', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: '教师新稿' } } }) })
  fireEvent.contextMenu(screen.getByRole('button', { name: 'note.md' }))
  fireEvent.click(within(screen.getByRole('menu', { name: '文件菜单' })).getByRole('menuitem', { name: '重命名' }))
  fireEvent.change(screen.getByLabelText('文件名称'), { target: { value: 'renamed.md' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await screen.findByRole('tab', { name: /renamed.md/ })
  expect(document.querySelector('.ProseMirror')).toBe(editor)
  expect((await documents.read(before.documentId)).undoDepth).toBe(1)
  await act(async () => { expect(await handle.current!.preserveAll()).toBe(true) })
  expect(screen.getByRole('tab', { name: /renamed.md/ })).toBeInTheDocument()
  expect(document.querySelector('.ProseMirror')).toBe(editor)
  fireEvent.click(screen.getByRole('button', { name: /^保存$/ }))
  await waitFor(async () => expect(await fs.readFile(path.join(directory, 'renamed.md'), 'utf8')).toBe('教师新稿'), { timeout: 5000 })
  await expect(fs.access(filename)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('shows the external drop destination, leaves cancelled drops untouched and reports mixed results without overwriting', async () => {
  const directory = await fixture(), target = path.join(directory, '甲班')
  await fs.mkdir(target)
  await fs.writeFile(path.join(target, '备课.txt'), '原稿')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files)
  services.push(service); await service.authorizeRoot(directory)
  const onFile = vi.fn()
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={onFile} onDirectory={vi.fn()} />)
  const folder = await screen.findByRole('button', { name: '甲班' })
  const files = ['备课.txt', '练习.txt'].map(name => ({ name, arrayBuffer: async () => new TextEncoder().encode('外来内容').buffer }))
  const dataTransfer = { types: ['Files'], items: [], files, getData: () => '', dropEffect: 'none' }
  fireEvent.dragOver(folder, { dataTransfer })
  expect(dataTransfer.dropEffect).toBe('copy')
  expect(screen.getByRole('status')).toHaveTextContent('松开复制到 甲班')
  fireEvent.dragLeave(folder, { dataTransfer })
  expect(screen.queryByText(/松开复制到/)).not.toBeInTheDocument()
  expect(await fs.readdir(target)).toEqual(['备课.txt'])
  fireEvent.drop(folder, { dataTransfer })
  const receipt = await screen.findByRole('alert')
  expect(receipt).toHaveTextContent('部分导入完成')
  expect(receipt).toHaveTextContent('甲班')
  expect(receipt).toHaveTextContent(/备课.txt.*未覆盖/)
  expect(receipt).toHaveTextContent('练习.txt：已完成')
  fireEvent.click(within(receipt).getByRole('button', { name: '关闭文件操作结果' }))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(await fs.readFile(path.join(target, '备课.txt'), 'utf8')).toBe('原稿')
  expect(await fs.readFile(path.join(target, '练习.txt'), 'utf8')).toBe('外来内容')
  expect(onFile).not.toHaveBeenCalled()
})

it('keeps keyboard commands scoped to the tree and performs multi-file clipboard, child creation, watcher refresh and rename cancellation', async () => {
  const directory = await fixture(); await fs.mkdir(path.join(directory, 'child'))
  await fs.writeFile(path.join(directory, 'a.md'), 'A'); await fs.writeFile(path.join(directory, 'b.md'), 'B')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  const opened = vi.fn()
  render(<><input aria-label="聊天文字" defaultValue="keep" /><LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={opened} onDirectory={vi.fn()} /></>)
  const a = await screen.findByRole('button', { name: 'a.md' }), b = screen.getByRole('button', { name: 'b.md' })
  fireEvent.click(a); expect(opened).not.toHaveBeenCalled()
  fireEvent.keyDown(a, { key: 'Enter' }); await waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
  fireEvent.click(b, { ctrlKey: true }); fireEvent.keyDown(b, { key: 'c', ctrlKey: true })
  fireEvent.click(screen.getByRole('button', { name: 'child' })); fireEvent.keyDown(screen.getByRole('button', { name: 'child' }), { key: 'v', ctrlKey: true })
  await waitFor(async () => expect(await fs.readFile(path.join(directory, 'child', 'a.md'), 'utf8')).toBe('A'))
  await waitFor(async () => expect(await fs.readFile(path.join(directory, 'child', 'b.md'), 'utf8')).toBe('B'))
  await waitFor(() => expect(screen.getByRole('menuitem', { name: '新建 TXT 文档' })).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.click(screen.getByRole('menuitem', { name: '新建 TXT 文档' }))
  const name = screen.getByLabelText('文件名称'); fireEvent.change(name, { target: { value: 'notes.txt' } })
  for (const key of ['F2', 'Delete']) fireEvent.keyDown(name, { key })
  for (const key of ['c', 'x', 'v']) fireEvent.keyDown(name, { key, ctrlKey: true })
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(async () => expect(await fs.readFile(path.join(directory, 'child', 'notes.txt'), 'utf8')).toBe(''))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await fs.writeFile(path.join(directory, 'external.txt'), 'external')
  await screen.findByRole('button', { name: 'external.txt' })
  expect(screen.getByRole('button', { name: 'child' }).closest('li')).toHaveAttribute('data-open', 'true')
  await waitFor(() => expect(screen.getByRole('menuitem', { name: '新建 MD 文档' })).not.toHaveAttribute('aria-disabled', 'true'))
  const chat = screen.getByLabelText('聊天文字')
  for (const key of ['F2', 'Delete']) fireEvent.keyDown(chat, { key })
  for (const key of ['c', 'x', 'v']) fireEvent.keyDown(chat, { key, ctrlKey: true })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'external.txt' })); fireEvent.keyDown(screen.getByRole('button', { name: 'external.txt' }), { key: 'F2' })
  fireEvent.keyDown(screen.getByLabelText('文件名称'), { key: 'Escape' }); expect(await fs.readFile(path.join(directory, 'external.txt'), 'utf8')).toBe('external')
  fireEvent.click(screen.getByRole('button', { name: 'child' })); fireEvent.click(screen.getByRole('menuitem', { name: '新建 果铃工程' }))
  fireEvent.change(screen.getByLabelText('文件名称'), { target: { value: 'new-course' } }); fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(async () => { const model = await readGlxModel(path.join(directory, 'child', 'new-course.glx')); expect(model.resources.glx).toBeDefined() })
  await waitFor(() => expect(screen.getByRole('menuitem', { name: '新建 MD 文档' })).not.toHaveAttribute('aria-disabled', 'true'))
  const dropped = Object.assign(new File(['payload'], 'photo.png'), { arrayBuffer: async () => new TextEncoder().encode('payload').buffer })
  let reads = 0
  const directoryEntry = { name: 'bundle', isFile: false, isDirectory: true, createReader: () => ({ readEntries: (resolve: (entries: unknown[]) => void) => resolve(reads++ ? [] : [{ name: 'photo.png', isFile: true, isDirectory: false, file: (resolveFile: (file: File) => void) => resolveFile(dropped) }]) }) }
  fireEvent.drop(screen.getByRole('button', { name: '工作空间根目录' }), { dataTransfer: { files: [dropped], items: [{ kind: 'file', webkitGetAsEntry: () => directoryEntry }], types: ['Files'], getData: () => '' } })
  await waitFor(async () => expect(await fs.readFile(path.join(directory, 'bundle', 'photo.png'), 'utf8')).toBe('payload'))

})

it('displays creation menu items in correct order and wording in toolbar and context menu', async () => {
  const directory = await fixture()
  await fs.writeFile(path.join(directory, 'item.md'), '')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  const itemBtn = await screen.findByRole('button', { name: 'item.md' })
  const createMenu = document.querySelector('.workspace-files-create-options')!
  const toolbarButtons = within(createMenu as HTMLElement).getAllByRole('menuitem').map(b => b.getAttribute('aria-label'))
  expect(toolbarButtons).toEqual(['新建文件夹', '新建 MD 文档', '新建 TXT 文档', '新建 果铃工程'])
  fireEvent.contextMenu(itemBtn)
  const contextMenu = screen.getByRole('menu', { name: '文件菜单' })
  const contextButtons = within(contextMenu).getAllByRole('menuitem').map(b => b.getAttribute('aria-label'))
  expect(contextButtons.slice(0, 5)).toEqual(['使用系统默认应用打开', ...toolbarButtons])
})

it('prefills default names, numbers collisions with (2) and selects only the main stem on focus', async () => {
  const directory = await fixture()
  await fs.writeFile(path.join(directory, 'existing.txt'), '')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  await screen.findByRole('button', { name: 'existing.txt' })

  fireEvent.click(screen.getByRole('menuitem', { name: '新建 MD 文档' }))
  let input = (await screen.findByLabelText('文件名称')) as HTMLInputElement
  expect(input.value).toBe('新建 Markdown 文档.md')
  fireEvent.focus(input)
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe('新建 Markdown 文档'.length)
  fireEvent.click(screen.getByRole('button', { name: '取消' }))

  fireEvent.click(screen.getByRole('menuitem', { name: '新建 果铃工程' }))
  input = (await screen.findByLabelText('文件名称')) as HTMLInputElement
  expect(input.value).toBe('新建 果铃工程.glx')
  fireEvent.focus(input)
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe('新建 果铃工程'.length)
  fireEvent.click(screen.getByRole('button', { name: '取消' }))

  fireEvent.click(screen.getByRole('menuitem', { name: '新建 TXT 文档' }))
  input = (await screen.findByLabelText('文件名称')) as HTMLInputElement
  expect(input.value).toBe('新建文本文档.txt')
  fireEvent.focus(input)
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe('新建文本文档'.length)
  fireEvent.click(screen.getByRole('button', { name: '取消' }))

  fireEvent.click(screen.getByRole('menuitem', { name: '新建文件夹' }))
  input = (await screen.findByLabelText('文件名称')) as HTMLInputElement
  expect(input.value).toBe('新建文件夹')
  fireEvent.focus(input)
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe('新建文件夹'.length)
  fireEvent.click(screen.getByRole('button', { name: '取消' }))

  // Renaming behavior unchanged
  fireEvent.click(screen.getByRole('button', { name: 'existing.txt' }))
  fireEvent.keyDown(screen.getByRole('button', { name: 'existing.txt' }), { key: 'F2' })
  const renameInput = (await screen.findByLabelText('文件名称')) as HTMLInputElement
  expect(renameInput.value).toBe('existing.txt')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))

  await fs.writeFile(path.join(directory, '新建文本文档.txt'), '')
  await fs.writeFile(path.join(directory, '新建文本文档 (2).txt'), '')
  fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  await screen.findByRole('button', { name: '新建文本文档.txt' })
  await screen.findByRole('button', { name: '新建文本文档 (2).txt' })

  fireEvent.click(screen.getByRole('menuitem', { name: '新建 TXT 文档' }))
  input = (await screen.findByLabelText('文件名称')) as HTMLInputElement
  expect(input.value).toBe('新建文本文档 (3).txt')
  fireEvent.focus(input)
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe('新建文本文档 (3)'.length)
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
})

it('auto-appends .txt when missing extension, preserves other extensions, and calls onFile with targetPath on success', async () => {
  const directory = await fixture()
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  const onFile = vi.fn()
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={onFile} onDirectory={vi.fn()} />)
  await screen.findByRole('button', { name: '工作空间根目录' })
  await waitFor(() => expect(screen.getByRole('menuitem', { name: '新建 TXT 文档' })).not.toHaveAttribute('aria-disabled', 'true'))

  fireEvent.click(screen.getByRole('menuitem', { name: '新建 TXT 文档' }))
  fireEvent.change(await screen.findByLabelText('文件名称'), { target: { value: 'plain' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(() => expect(onFile).toHaveBeenCalledWith({ name: 'plain.txt', kind: 'file', path: path.join(directory, 'plain.txt') }))
  expect(await fs.readFile(path.join(directory, 'plain.txt'), 'utf8')).toBe('')

  onFile.mockClear()
  await waitFor(() => expect(screen.getByRole('menuitem', { name: '新建 TXT 文档' })).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.click(screen.getByRole('menuitem', { name: '新建 TXT 文档' }))
  fireEvent.change(await screen.findByLabelText('文件名称'), { target: { value: 'dotted.' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(() => expect(onFile).toHaveBeenCalledWith({ name: 'dotted.txt', kind: 'file', path: path.join(directory, 'dotted.txt') }))

  onFile.mockClear()
  await waitFor(() => expect(screen.getByRole('menuitem', { name: '新建 TXT 文档' })).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.click(screen.getByRole('menuitem', { name: '新建 TXT 文档' }))
  fireEvent.change(await screen.findByLabelText('文件名称'), { target: { value: 'data.csv' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(() => expect(onFile).toHaveBeenCalledWith({ name: 'data.csv', kind: 'file', path: path.join(directory, 'data.csv') }))
  expect(await fs.readFile(path.join(directory, 'data.csv'), 'utf8')).toBe('')

  onFile.mockClear()
  await waitFor(() => expect(screen.getByRole('menuitem', { name: '新建文件夹' })).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.click(screen.getByRole('menuitem', { name: '新建文件夹' }))
  fireEvent.change(await screen.findByLabelText('文件名称'), { target: { value: 'new-dir' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(async () => expect((await fs.stat(path.join(directory, 'new-dir'))).isDirectory()).toBe(true))
  expect(onFile).not.toHaveBeenCalled()
})

it('handles guoling:reveal-in-explorer event: expands ancestors, selects item, scrolls into view, and invokes onScope', async () => {
  const directory = await fixture()
  const sub = path.join(directory, 'lvl1', 'lvl2')
  await fs.mkdir(sub, { recursive: true })
  await fs.writeFile(path.join(sub, 'target.md'), '# Target')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  const onScope = vi.fn()
  const scrollMock = vi.fn()
  window.HTMLElement.prototype.scrollIntoView = scrollMock

  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} onScope={onScope} />)
  await screen.findByRole('button', { name: '工作空间根目录' })

  act(() => {
    window.dispatchEvent(new CustomEvent('guoling:reveal-in-explorer', {
      detail: { path: 'lvl1/lvl2/target.md', kind: 'file' }
    }))
  })

  const targetBtn = await screen.findByRole('button', { name: 'target.md' })
  await waitFor(() => expect(targetBtn).toHaveAttribute('aria-pressed', 'true'))
  expect(screen.getByRole('button', { name: 'lvl1' }).closest('li')).toHaveAttribute('data-open', 'true')
  expect(screen.getByRole('button', { name: 'lvl2' }).closest('li')).toHaveAttribute('data-open', 'true')
  // Selection renders before the asynchronous path resolution and scroll.
  await waitFor(() => {
    expect(onScope).toHaveBeenCalledWith(path.join(sub, 'target.md'), 'file', expect.any(String))
    expect(scrollMock).toHaveBeenCalled()
  })

  act(() => {
    window.dispatchEvent(new CustomEvent('guoling:reveal-in-explorer', {
      detail: { path: 'lvl1/lvl2/missing.md', kind: 'file' }
    }))
  })
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('未在资源管理器中找到：lvl1/lvl2/missing.md'))
})

it('keeps a missing saved file error until dismissal or reopening its own path', async () => {
  const directory = await fixture()
  const original = path.join(directory, 'first', 'notes.txt'), other = path.join(directory, 'other', 'notes.txt')
  for (const file of [original, other]) await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(other, 'Other')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  const onFile = vi.fn()
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={onFile} onDirectory={vi.fn()} />)
  await screen.findByRole('button', { name: 'first' })
  const open = (file: string) => act(() => dispatchRevealInExplorer({ path: file, kind: 'file', open: true }))

  open(original)
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent('first/notes.txt')
  expect(onFile).not.toHaveBeenCalled()
  fireEvent.click(within(error).getByRole('button', { name: '关闭提示' }))
  expect(screen.queryByRole('alert')).toBeNull()

  open(original)
  await screen.findByRole('alert')
  open(other)
  await waitFor(() => expect(onFile).toHaveBeenLastCalledWith(expect.objectContaining({ path: other })))
  expect(screen.getByRole('alert')).toHaveTextContent('first/notes.txt')
  await fs.writeFile(original, 'Restored')
  open(original)
  await waitFor(() => expect(onFile).toHaveBeenLastCalledWith(expect.objectContaining({ path: original })))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('reveals a location requested while the explorer was closed once it opens', async () => {
  const directory = await fixture()
  await fs.mkdir(path.join(directory, 'lvl1'), { recursive: true })
  await fs.writeFile(path.join(directory, 'lvl1', 'target.md'), '# Target')
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
  dispatchRevealInExplorer({ path: 'lvl1/target.md', kind: 'file' })
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  const target = await screen.findByRole('button', { name: 'target.md' })
  await waitFor(() => expect(target).toHaveAttribute('aria-pressed', 'true'))
  expect(screen.getByRole('button', { name: 'lvl1' }).closest('li')).toHaveAttribute('data-open', 'true')
})

it('M19 creates a course with the Slide canvas size chosen in the creation dialog', async () => {
  const directory = await fixture()
  const { host } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files); services.push(service); await service.authorizeRoot(directory)
  const requests: WorkspaceFilesRequest[] = []
  const operate = ((request: WorkspaceFilesRequest) => { requests.push(request); return service.operate(request) }) as WorkspaceFilesAPI
  render(<LessonDirectoryTree directory={directory} files={operate} operation={async () => ({})} onFile={vi.fn()} onDirectory={vi.fn()} />)
  await screen.findByRole('button', { name: '工作空间根目录' })
  await waitFor(() => expect(screen.getByRole('menuitem', { name: '新建 果铃工程' })).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.click(screen.getByRole('menuitem', { name: '新建 果铃工程' }))
  const size = await screen.findByLabelText('画布尺寸')
  expect(size).toHaveValue('wide')
  fireEvent.change(size, { target: { value: 'portrait' } })
  fireEvent.change(screen.getByLabelText('文件名称'), { target: { value: 'tall' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(() => expect(requests).toContainEqual(expect.objectContaining({ type: 'create-course', name: 'tall.glx', canvas: { width: 720, height: 1280 } })))
  await waitFor(() => fs.access(path.join(directory, 'tall.glx')))
  const archive = await readGlxModel(path.join(directory, 'tall.glx'))
  expect(modelToProjectData(archive).deck.pages[0]).toMatchObject({ width: 720, height: 1280 })
})
