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
    if (req.type === 'rename') return { status: 'failed', items: [
      { status: 'failed', sourcePath: req.sourceEntryId, error: { code: 'same-name-conflict', message: '目标已存在，默认不覆盖' } },
    ] }
    throw new Error('unexpected ' + req.type)
  }, { subscribe: () => () => {} }) as WorkspaceFilesAPI
  const tree = (currentFilePath?: string) => <WorkspaceFilesTree directory="/test" files={files}
    currentFilePath={currentFilePath} onDirectory={vi.fn()} onFile={onFile} />
  const { rerender } = render(tree())
  return { onFile, trash, showTab: (path?: string) => rerender(tree(path)) }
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

it('keeps a tab change separate from the focused row, selection range and menu target', async () => {
  const { showTab, trash } = showTree()
  const a = await screen.findByRole('button', { name: first }), b = screen.getByRole('button', { name: second })
  fireEvent.click(a)
  fireEvent.click(b, { shiftKey: true })
  b.focus()
  showTab('/test/' + first)
  expect(a).toHaveAttribute('aria-current', 'page')
  expect(b).not.toHaveAttribute('aria-current')
  expect(b).toHaveFocus()
  for (const row of [a, b]) expect(row).toHaveAttribute('aria-pressed', 'true')
  fireEvent.keyDown(b, { key: 'Delete' })
  await waitFor(() => expect(trash).toHaveBeenLastCalledWith([first, second]))
  await screen.findByText('操作已取消，原文件保留')
  fireEvent.click(a)
  showTab('/test/' + second)
  fireEvent.contextMenu(b)
  showTab('/test/' + first)
  fireEvent.click(screen.getByRole('menuitem', { name: /重命名/ }))
  expect(screen.getByLabelText('文件名称')).toHaveValue(second)
  expect(a).toHaveAttribute('aria-pressed', 'false')
  expect(b).toHaveAttribute('aria-pressed', 'true')
})

it('identifies the current file by its full visible path without expanding a collapsed folder', async () => {
  const { showTab } = showTree()
  const folder = await screen.findByRole('button', { name: '乙班' })
  showTab('/test/乙班/名单.txt')
  expect(screen.queryByText('当前')).toBeNull()
  fireEvent.keyDown(screen.getByRole('button', { name: '甲班' }), { key: 'ArrowRight' })
  await screen.findByRole('button', { name: '名单.txt' })
  expect(screen.queryByText('当前')).toBeNull()
  fireEvent.keyDown(folder, { key: 'ArrowRight' })
  const current = await screen.findByRole('button', { name: '名单.txt', current: 'page' })
  expect(current).toHaveTextContent('当前')
  expect(current).toHaveAttribute('aria-pressed', 'false')
  showTab('/other/乙班/名单.txt')
  expect(screen.queryByText('当前')).toBeNull()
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

it('acknowledges an early Enter without opening stale or unconfirmed search results', async () => {
  const { onFile } = showTree()
  await screen.findByRole('button', { name: first })
  const input = screen.getByRole('searchbox')
  input.focus()
  const search = (value: string) => fireEvent.change(input, { target: { value } })
  const enter = () => fireEvent.keyDown(input, { key: 'Enter' })
  search('名单')
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  expect(screen.getByText('正在搜索…')).toBeVisible()
  enter()
  expect(screen.getByText('搜索完成后再按回车')).toBeVisible()
  const firstMatch = await screen.findByTitle('甲班/名单.txt')
  expect(within(firstMatch).getByTitle('回车打开')).toBeVisible()
  expect(input).toHaveFocus()
  expect(onFile).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(firstMatch).toHaveFocus()
  expect(screen.queryByTitle('回车打开')).toBeNull()
  fireEvent.keyDown(firstMatch, { key: 'Escape' })
  search('甲班'); enter()
  search('乙班/名单')
  expect(screen.getByText('正在搜索…')).toBeVisible()
  enter()
  const chosen = await screen.findByTitle('乙班/名单.txt')
  expect(within(chosen).getByTitle('回车打开')).toBeVisible()
  expect(onFile).not.toHaveBeenCalled()
  enter()
  await waitFor(() => expect(onFile).toHaveBeenCalledExactlyOnceWith({ name: '名单.txt', path: '/test/乙班/名单.txt', kind: 'file' }))
  expect(screen.queryByTitle('回车打开')).toBeNull()
  search('甲班'); enter()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input).toHaveValue('')
  expect(screen.queryByRole('group', { name: '文件搜索结果' })).toBeNull()
})

it('keeps early Enter a search hint when the first pages have no hits', async () => {
  const groups = Array.from({ length: 24 }, (_, index) => entry('班级' + index, 'directory'))
  const files = Object.assign(async (request: WorkspaceFilesRequest): Promise<unknown> => {
    if (request.type === 'root') return { workspaceId: 'w', rootEntryId: 'root', resolvedPath: '/test' }
    if (request.type === 'watch' || request.type === 'unwatch') return { watching: request.type === 'watch' }
    if (request.type === 'list') return { entries: request.directoryEntryId === 'root' ? groups
      : request.directoryEntryId === '班级23' ? [entry('名单.txt')] : [] }
    throw new Error('unexpected ' + request.type)
  }, { subscribe: () => () => {} }) as WorkspaceFilesAPI
  const onFile = vi.fn()
  render(<WorkspaceFilesTree directory="/test" files={files} onFile={onFile} onDirectory={vi.fn()} />)
  await screen.findByRole('button', { name: '班级23' })
  const input = screen.getByRole('searchbox')
  fireEvent.change(input, { target: { value: '名单' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(await screen.findByRole('button', { name: '按回车继续搜索' })).toBeVisible()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(await screen.findByTitle('班级23/名单.txt')).toBeVisible()
  expect(onFile).not.toHaveBeenCalled()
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

it('keeps a focused nested hit across refreshes, while its current marker follows the exact open path', async () => {
  let groups = ['甲班', '乙班']
  const files = Object.assign(async (request: WorkspaceFilesRequest): Promise<unknown> => {
    if (request.type === 'root') return { workspaceId: 'w', rootEntryId: 'root', resolvedPath: '/test' }
    if (request.type === 'watch' || request.type === 'unwatch') return { watching: request.type === 'watch' }
    if (request.type === 'list') {
      const id = request.directoryEntryId
      if (id === 'root') return { entries: groups.map(group => entry(group, 'directory')) }
      if (groups.includes(id)) return { entries: [entry('共用资料', 'directory', id + '/共用资料')] }
      return { entries: [entry('名单.txt', 'file', id + '/名单.txt')] }
    }
    throw new Error('unexpected ' + request.type)
  }, { subscribe: () => () => {} }) as WorkspaceFilesAPI
  const tree = (version: number, group: string) => <WorkspaceFilesTree directory="/test" files={files}
    currentFilePath={'/test/' + group + '/共用资料/名单.txt'} refreshVersion={version} onFile={vi.fn()} onDirectory={vi.fn()} />
  const { rerender } = render(tree(0, '乙班'))
  await screen.findByRole('button', { name: '甲班' })
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: '名单' } })
  const selected = await screen.findByTitle('甲班/共用资料/名单.txt')
  const current = screen.getByTitle('乙班/共用资料/名单.txt')
  expect(within(selected).getByText('甲班')).toBeVisible()
  expect(within(current).getByText('乙班')).toBeVisible()
  expect(current).toHaveAttribute('aria-current', 'page')
  selected.focus()
  groups = [...groups, '丙班']
  rerender(tree(1, '甲班'))
  await screen.findByTitle('丙班/共用资料/名单.txt')
  expect(selected).toHaveFocus()
  expect(selected).toHaveAttribute('aria-current', 'page')
  expect(current).not.toHaveAttribute('aria-current')
  groups = groups.slice(1)
  rerender(tree(2, '乙班'))
  await waitFor(() => expect(selected).not.toBeInTheDocument())
  expect(search).toHaveFocus()
  expect(search).toHaveValue('名单')
})

it('opens a folder result in the keyboard tree and returns from both new menus and dialogs to the trigger', async () => {
  showTree()
  const folder = await screen.findByRole('button', { name: '甲班' })
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: '甲班' } })
  const hit = await within(screen.getByRole('group', { name: '文件搜索结果' })).findByRole('button', { name: /^甲班 / })
  hit.focus()
  fireEvent.click(hit)
  await waitFor(() => expect(folder).toHaveFocus())
  expect(search).toHaveValue('')
  const trigger = screen.getByLabelText('新建文件或文件夹')
  trigger.focus()
  fireEvent.click(trigger)
  const mkdir = screen.getByRole('menuitem', { name: '新建文件夹' })
  await waitFor(() => expect(mkdir).toHaveFocus())
  fireEvent.keyDown(mkdir, { key: 'ArrowDown' })
  const markdown = screen.getByRole('menuitem', { name: '新建 MD 文档' })
  expect(markdown).toHaveFocus()
  fireEvent.keyDown(markdown, { key: 'Escape' })
  expect(trigger.closest('details')).not.toHaveAttribute('open')
  expect(trigger).toHaveFocus()
  fireEvent.click(trigger)
  await waitFor(() => expect(mkdir).toHaveFocus())
  fireEvent.click(mkdir)
  const input = await screen.findByLabelText('文件名称')
  expect(within(screen.getByRole('dialog')).getByText('甲班')).toBeVisible()
  expect(input).toHaveFocus()
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => expect(trigger).toHaveFocus())
})

it('keeps a failed rename editable, clears previous notices and leaves no conflict after cancel', async () => {
  showTree()
  const row = await screen.findByRole('button', { name: first })
  row.focus()
  fireEvent.keyDown(row, { key: 'Delete' })
  await screen.findByText('操作已取消，原文件保留')
  fireEvent.keyDown(row, { key: 'F2' })
  expect(screen.queryByText('操作已取消，原文件保留')).toBeNull()
  const input = screen.getByLabelText('文件名称')
  fireEvent.change(input, { target: { value: second } })
  const submit = screen.getByRole('button', { name: '确认' })
  submit.focus()
  fireEvent.click(submit)
  expect(await screen.findByRole('alert')).toHaveTextContent('目标已存在')
  await waitFor(() => expect(input).toHaveFocus())
  expect(input).toHaveValue(second)
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.queryByRole('alert')).toBeNull()
  await waitFor(() => expect(row).toHaveFocus())
})

it('distinguishes a loaded empty workspace from a pending directory', async () => {
  showTree(true)
  expect(await within(screen.getByRole('tree')).findByText(/文件夹为空/)).toBeVisible()
})
