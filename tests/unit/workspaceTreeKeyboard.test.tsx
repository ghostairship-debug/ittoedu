import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesTree } from '../../src/renderer/lessonWorkspace/view/WorkspaceFilesTree'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest, WorkspaceListItem } from '../../src/shared/workbench/workspaceFiles'

afterEach(cleanup)

const entry = (name: string, kind: 'file' | 'directory' = 'file', id = name): WorkspaceListItem =>
  ({ status: 'accessible', entryId: id, name, kind })
const first = '公开课活动报名册基础版.xlsx', second = '公开课活动报名册修订版.xlsx'

function showTree(empty = false) {
  const onFile = vi.fn(), trash = vi.fn()
  const files = Object.assign(async (req: WorkspaceFilesRequest): Promise<unknown> => {
    if (req.type === 'root') return { workspaceId: 'w', rootEntryId: 'root', resolvedPath: '/test' }
    if (req.type === 'watch' || req.type === 'unwatch') return { watching: req.type === 'watch' }
    if (req.type === 'list') return { entries: empty ? [] : req.directoryEntryId === 'root'
      ? [entry(first), entry(second), entry('甲班', 'directory'), entry('乙班', 'directory')]
      : [entry('名单.txt', 'file', req.directoryEntryId + '/名单.txt')] }
    if (req.type === 'resolve') return { workspaceId: 'w', entryId: req.entryId, kind: 'file', resolvedPath: '/test/' + req.entryId }
    if (req.type === 'trash') { trash(req.entryIds); return { status: 'cancelled', items: [] } }
    throw new Error('unexpected ' + req.type)
  }, { subscribe: () => () => {} }) as WorkspaceFilesAPI
  render(<WorkspaceFilesTree directory="/test" files={files} onDirectory={vi.fn()} onFile={onFile} />)
  return { onFile, trash }
}

it('targets the keyboard row after tabbing past a previous selection and retains an explicit multi-selection', async () => {
  const { onFile, trash } = showTree()
  const a = await screen.findByRole('button', { name: first }), b = screen.getByRole('button', { name: second })
  fireEvent.click(a)
  b.focus()
  fireEvent.keyDown(b, { key: 'F2' })
  expect(screen.getByLabelText('文件名称')).toHaveValue(second)
  fireEvent.keyDown(screen.getByLabelText('文件名称'), { key: 'Escape' })
  await waitFor(() => expect(b).toHaveFocus())
  fireEvent.click(a)
  fireEvent.keyDown(b, { key: 'Enter' })
  await waitFor(() => expect(onFile).toHaveBeenCalledWith(expect.objectContaining({ name: second })))
  fireEvent.click(a)
  fireEvent.keyDown(b, { key: 'Delete' })
  await waitFor(() => expect(trash).toHaveBeenLastCalledWith([second]))
  await waitFor(() => expect(screen.getByText('操作已取消，原文件保留')).toBeVisible())
  fireEvent.click(a, { ctrlKey: true })
  fireEvent.keyDown(a, { key: 'Delete' })
  await waitFor(() => expect(trash).toHaveBeenLastCalledWith([first, second]))
})

it('navigates parent and child rows, and returns to the same row when dismissing a menu', async () => {
  showTree()
  const folder = await screen.findByRole('button', { name: '甲班' })
  fireEvent.click(folder)
  fireEvent.keyDown(folder, { key: 'ArrowRight' })
  const child = await screen.findByRole('button', { name: '名单.txt' })
  fireEvent.keyDown(folder, { key: 'ArrowRight' })
  expect(child).toHaveFocus()
  fireEvent.contextMenu(child)
  fireEvent.keyDown(screen.getByRole('menu', { name: '文件菜单' }), { key: 'Escape' })
  expect(child).toHaveFocus()
  fireEvent.keyDown(child, { key: 'ArrowLeft' })
  expect(folder).toHaveFocus()
  fireEvent.keyDown(folder, { key: 'ArrowLeft' })
  expect(child).not.toBeInTheDocument()
  const root = screen.getByRole('button', { name: '工作空间根目录' })
  fireEvent.contextMenu(root)
  fireEvent.keyDown(screen.getByRole('menu', { name: '文件菜单' }), { key: 'Escape' })
  expect(root).toHaveFocus()
})

it('lets keyboard users open the second same-name search match or escape back to search', async () => {
  const { onFile } = showTree()
  await screen.findByRole('button', { name: first })
  const search = screen.getByRole('searchbox', { name: '搜索工作空间文件' })
  fireEvent.change(search, { target: { value: '名单' } })
  const results = screen.getByRole('group', { name: '文件搜索结果' })
  const [a, b] = await within(results).findAllByRole('button', { name: /名单.txt/ })
  fireEvent.keyDown(search, { key: 'ArrowDown' })
  expect(a).toHaveFocus()
  fireEvent.keyDown(a, { key: 'ArrowDown' })
  expect(b).toHaveFocus()
  fireEvent.click(b)
  await waitFor(() => expect(onFile).toHaveBeenCalledWith({ name: '名单.txt', path: '/test/乙班/名单.txt', kind: 'file' }))
  fireEvent.keyDown(b, { key: 'Escape' })
  expect(search).toHaveFocus()
  expect(search).toHaveValue('')
  expect(screen.getByRole('button', { name: '名单.txt' })).toHaveAttribute('aria-pressed', 'true')
})

it('distinguishes a loaded empty workspace from a pending directory', async () => {
  showTree(true)
  expect(await within(screen.getByRole('tree')).findByText(/文件夹为空/)).toBeVisible()
})
