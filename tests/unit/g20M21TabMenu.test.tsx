import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { LessonWorkspaceShell, type LessonWorkspaceShellHandle } from '../../src/renderer/lessonWorkspace/LessonWorkspaceShell'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import type { LessonDesktopRequest } from '../../src/shared/lessonDesktopContract'
import { attachMarkdownRendererHost } from '../helpers/markdownRendererHost'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

function mount() {
  const disk = new Map([['/workspace/a.md', 'A source']])
  const port: RecoverableDocumentFilePort = {
    openDocument: async ref => {
      const filename = ref.kind === 'file' ? ref.path : `${ref.lessonDirectory}/${ref.relativePath}`
      const source = disk.get(filename)
      if (source === undefined) throw new Error('ENOENT')
      return { ref, source, version: { contentVersion: source, attachments: [] }, diagnostics: [] }
    },
    watchDocument: () => () => {}, saveDocument: vi.fn(),
  }
  const canonical = attachMarkdownRendererHost(port), reveal = vi.fn(async (_documentId: string) => {})
  canonical.documents.reveal = reveal
  const operation = vi.fn(async (request: LessonDesktopRequest) => {
    switch (request.operation) {
      case 'recent-workspaces': return { recent: [] }
      case 'list-lessons': return { lessons: [] }
      case 'list-projects': return { projects: [] }
      case 'open-external': return { opened: true }
      default: throw new Error(`Unexpected ${request.operation}`)
    }
  })
  const handle = createRef<LessonWorkspaceShellHandle>()
  render(<LessonWorkspaceShell ref={handle} lessonOperation={operation} documentPort={port} />)
  return { operation, handle, canonical, reveal }
}

async function newDocument(name: string) {
  const newTab = screen.getByLabelText('新建标签页')
  fireEvent.click(newTab)
  const createDocument = within(newTab.closest('details')!)
  fireEvent.click(createDocument.getByRole('button', { name: '更多格式' }))
  fireEvent.change(createDocument.getByLabelText('文档名'), { target: { value: name } })
  fireEvent.click(createDocument.getByRole('button', { name: '新建 MD 文档' }))
  await screen.findByRole('tab', { name: new RegExp(`${name}\\.md`) })
}

function openTabs() {
  return within(screen.getByRole('tablist', { name: '打开的文件' })).getAllByRole('tab').map(tab => tab.textContent)
}

function tabMenu(name: RegExp) {
  fireEvent.contextMenu(within(screen.getByRole('tablist', { name: '打开的文件' })).getByRole('tab', { name }))
  return screen.getByRole('menu', { name: /标签菜单$/ })
}

it('M21 gives each file tab one right-click menu whose unavailable items say why', async () => {
  const { operation, handle, canonical, reveal } = mount()
  await newDocument('教学稿')
  let menu = tabMenu(/教学稿\.md/)
  const item = (label: string) => within(menu).getByRole('menuitem', { name: label })
  expect(within(menu).getAllByRole('menuitem').map(entry => entry.getAttribute('aria-label')))
    .toEqual(['保存', '另存为…', '重命名', '关闭', '关闭其他', '关闭右侧', '全部关闭', '复制路径', '在资源管理器中显示', '用系统应用打开'])
  expect(screen.getAllByRole('menu')).toHaveLength(1)
  expect(item('重命名')).not.toHaveAttribute('aria-disabled')
  expect(item('关闭其他')).toHaveTextContent('没有其他标签')
  expect(item('关闭右侧')).toHaveTextContent('右侧没有标签')
  // An untitled document has no file yet.
  for (const label of ['复制路径', '在资源管理器中显示', '用系统应用打开']) {
    expect(item(label)).toHaveAttribute('aria-disabled', 'true')
    expect(item(label)).toHaveTextContent('尚未保存到文件')
  }
  fireEvent.keyDown(window, { key: 'Escape' })

  // A tab bound to a file can be found and opened from its menu.
  await act(async () => { await handle.current!.openFile('/workspace/a.md') })
  await waitFor(() => expect(openTabs()).toEqual(['教学稿.md', 'a.md']))
  const bound = (await canonical.documents.list()).find(value => value.binding.kind === 'file' && value.binding.path === '/workspace/a.md')!
  menu = tabMenu(/a\.md/)
  expect(item('保存到原文件')).not.toHaveAttribute('aria-disabled', 'true')
  expect(item('关闭其他')).not.toHaveAttribute('aria-disabled')
  fireEvent.click(item('在资源管理器中显示'))
  await waitFor(() => expect(reveal).toHaveBeenCalledExactlyOnceWith(bound.documentId))
  menu = tabMenu(/a\.md/)
  fireEvent.click(item('用系统应用打开'))
  await waitFor(() => expect(operation).toHaveBeenCalledWith({ operation: 'open-external', path: '/workspace/a.md' }))
})

it('reveals a failed background Save As but leaves the active document alone when the retry is cancelled', async () => {
  const { handle, canonical } = mount()
  await act(async () => { await handle.current!.openFile('/workspace/a.md') })
  await newDocument('前台稿')
  const saveAs = vi.spyOn(canonical.documents, 'saveWithDialog').mockRejectedValueOnce(new Error('没有写入权限')).mockResolvedValueOnce(null)
  const foreground = screen.getByRole('tab', { name: /前台稿/ })
  const saveCopy = async () => {
    const item = within(tabMenu(/a\.md/)).getByRole('menuitem', { name: '另存为…' })
    await act(async () => { fireEvent.click(item) })
  }
  expect(foreground).toHaveAttribute('aria-selected', 'true')
  await saveCopy()
  expect(screen.getByRole('tab', { name: /a\.md/ })).toHaveAttribute('aria-selected', 'true')
  const notice = () => screen.queryAllByRole('alert').find(alert => alert.textContent?.includes('另存失败'))
  expect(notice()).toHaveTextContent('重试另存')
  fireEvent.click(foreground)
  await saveCopy()
  expect(saveAs).toHaveBeenCalledTimes(2)
  expect(foreground).toHaveAttribute('aria-selected', 'true')
  expect(notice()).toBeUndefined()
})

it('M21 closes the tabs to the right and the other tabs from a tab menu', async () => {
  const snapshot = (documentId: string, path: string) => ({ documentId, epoch: 'e', revision: 1, dirty: false, saving: false, recoverable: false, undoDepth: 0, redoDepth: 0,
    binding: { kind: 'file' as const, path, version: null, bindingVersion: 1 },
    model: createGlxModel({ title: documentId }) })
  const close = vi.fn<(documentId: string) => Promise<boolean>>(async () => true)
  const port: RecoverableDocumentFilePort = { openDocument: async () => { throw new Error('ENOENT') }, watchDocument: () => () => {}, saveDocument: vi.fn() }
  const { documents } = attachMarkdownRendererHost(port)
  const snapshots = [snapshot('one', 'D:/课/一.glx'), snapshot('two', 'D:/课/二.glx'), snapshot('three', 'D:/课/三.glx')]
  documents.read = async id => snapshots.find(s => s.documentId === id)!
  documents.closeWithDialog = close
  vi.stubGlobal('desktopAPI', { glx: async () => false })
  const handle = createRef<LessonWorkspaceShellHandle>()
  render(<LessonWorkspaceShell ref={handle} lessonOperation={async () => ({ recent: [], lessons: [], projects: [] })} documentPort={port} />)
  await act(async () => { for (const item of snapshots) await handle.current!.focusDocument(item.documentId) })
  await waitFor(() => expect(openTabs()).toEqual(['一.glx', '二.glx', '三.glx']))
  let menu = tabMenu(/二\.glx/)
  fireEvent.click(within(menu).getByRole('menuitem', { name: '关闭右侧' }))
  await waitFor(() => expect(openTabs()).toEqual(['一.glx', '二.glx']))
  expect(close).toHaveBeenCalledWith('three')
  menu = tabMenu(/二\.glx/)
  fireEvent.click(within(menu).getByRole('menuitem', { name: '关闭其他' }))
  await waitFor(() => expect(openTabs()).toEqual(['二.glx']))
  expect(close.mock.calls.map(([id]) => id)).toEqual(['three', 'one'])
})

it('moves focus with the selected tab and keeps the nearest neighbour on close', async () => {
  const { handle, canonical } = mount()
  canonical.documents.closeWithDialog = async id => {
    await canonical.documents.close(id, false)
    return true
  }
  await act(async () => { await handle.current!.openFile('/workspace/a.md') })
  await newDocument('教案')
  await newDocument('活动')
  const [first, middle, last] = within(screen.getByRole('tablist', { name: '打开的文件' })).getAllByRole('tab')
  last!.focus()
  fireEvent.keyDown(last!, { key: 'ArrowLeft', keyCode: 229 })
  expect(last).toHaveFocus()
  fireEvent.keyDown(last!, { key: 'ArrowLeft' })
  expect(middle).toHaveFocus()
  expect(middle).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(middle!, { key: 'Home' })
  expect(first).toHaveFocus()
  fireEvent.keyDown(first!, { key: 'F10', shiftKey: true })
  expect(screen.getByRole('menu', { name: /标签菜单$/ })).toBeVisible()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(first).toHaveFocus()
  const close = screen.getByRole('button', { name: '关闭 a.md' })
  close.focus()
  fireEvent.click(close)
  await waitFor(() => expect(middle).toHaveAttribute('aria-selected', 'true'))
  expect(middle).toHaveFocus()
  expect(last).toHaveAttribute('tabindex', '-1')
  fireEvent.keyDown(middle!, { key: 'End' })
  expect(last).toHaveFocus()
  expect(last).toHaveAttribute('aria-selected', 'true')
})

it('reveals the current tab on a repeat launch without exposing it for a failed open', async () => {
  const { handle, canonical } = mount()
  const open = vi.spyOn(canonical.documents, 'open')
  await act(async () => { await handle.current!.openFile('/workspace/a.md') })
  const home = screen.getByRole('button', { name: '返回果铃对话' })
  fireEvent.click(home)
  await act(async () => { await handle.current!.openFile('/workspace/missing.md') })
  expect(home).toHaveAttribute('aria-pressed', 'true')
  open.mockClear()
  await act(async () => { await handle.current!.openFile('\\workspace\\a.md') })
  expect(home).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByRole('tab', { name: 'a.md' })).toHaveAttribute('aria-selected', 'true')
  expect(open).not.toHaveBeenCalled()
  expect(openTabs()).toEqual(['a.md'])
})

it('switches existing tabs by path or file name without recreating the session or accepting an IME Enter', async () => {
  const { handle, canonical } = mount()
  await act(async () => { await handle.current!.openFile('/workspace/a.md') })
  await newDocument('笔记')
  const initial = (await canonical.documents.list()).map(item => item.documentId)
  const toggle = screen.getByLabelText('查找打开的标签页')
  fireEvent.click(toggle)
  const input = screen.getByRole('searchbox', { name: '按文件名或路径查找' })
  fireEvent.change(input, { target: { value: '无匹配' } })
  expect(screen.getByText('没有匹配的标签页')).toBeInTheDocument()
  fireEvent.change(input, { target: { value: 'WORKspace/' } })
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(within(toggle.closest('details')!).getByRole('button', { name: 'a.md' })).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
  expect(input).toHaveFocus()
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(screen.getByRole('tab', { name: '笔记.md未保存' })).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(screen.getByRole('tab', { name: 'a.md' })).toHaveAttribute('aria-selected', 'true'))
  expect(toggle.closest('details')).not.toHaveAttribute('open')
  await waitFor(() => expect(screen.getByRole('tab', { name: 'a.md' })).toHaveFocus())
  expect((await canonical.documents.list()).map(item => item.documentId)).toEqual(initial)
})
