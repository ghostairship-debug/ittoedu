import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesTree } from '../../src/renderer/lessonWorkspace/view/WorkspaceFilesTree'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'

afterEach(cleanup)

const files = Object.assign(async (request: WorkspaceFilesRequest): Promise<unknown> => {
  if (request.type === 'root') return { workspaceId: 'workspace', rootEntryId: 'root', resolvedPath: 'C:\\lesson' }
  if (request.type === 'watch') return { workspaceId: 'workspace', watching: true }
  if (request.type === 'list') return { entries: request.directoryEntryId === 'root' ? [
    { status: 'accessible', entryId: 'folder', name: 'unit', kind: 'directory' },
    { status: 'accessible', entryId: 'html', name: 'page.HTML', kind: 'file' },
    { status: 'accessible', entryId: 'note', name: 'notes.md', kind: 'file' },
    { status: 'accessible', entryId: 'book', name: '账单.xlsx', kind: 'file' },
    { status: 'accessible', entryId: 'app', name: 'run.exe', kind: 'file' },
  ] : [] }
  if (request.type === 'resolve') return { workspaceId: 'workspace', entryId: request.entryId, kind: request.entryId === 'folder' ? 'directory' : 'file', resolvedPath: `C:\\lesson\\${request.entryId}` }
  throw new Error(`Unexpected ${request.type}`)
}, { subscribe: () => () => {} }) as WorkspaceFilesAPI

function tree(onImportGlx?: (path?: string) => void) {
  render(<WorkspaceFilesTree directory="C:\\lesson" files={files} onFile={vi.fn()} onDirectory={vi.fn()} onImportGlx={onImportGlx} />)
}

it('opens the picker from blank space or folders and imports only the selected workspace original', async () => {
  const onImportGlx = vi.fn()
  tree(onImportGlx)
  const folder = await screen.findByRole('button', { name: 'unit' })
  const menu = () => within(screen.getByRole('menu', { name: '文件菜单' }))
  for (const target of [screen.getByRole('tree', { name: '工作空间文件' }), folder]) {
    fireEvent.contextMenu(target)
    fireEvent.click(menu().getByRole('menuitem', { name: '从原件创建工程…' }))
    expect(onImportGlx).toHaveBeenLastCalledWith()
  }
  for (const [name, id] of [['page.HTML', 'html'], ['notes.md', 'note'], ['账单.xlsx', 'book']]) {
    fireEvent.contextMenu(screen.getByRole('button', { name }))
    fireEvent.click(menu().getByRole('menuitem', { name: '从原件创建工程' }))
    await waitFor(() => expect(onImportGlx).toHaveBeenLastCalledWith('C:\\lesson\\' + id))
  }
  expect(onImportGlx).toHaveBeenCalledTimes(5)
  fireEvent.contextMenu(screen.getByRole('button', { name: 'run.exe' }))
  expect(menu().queryByRole('menuitem', { name: /从原件创建工程/ })).toBeNull()
})

it('does not advertise an unwired GLX import action', async () => {
  tree()
  await screen.findByRole('button', { name: 'unit' })
  fireEvent.contextMenu(screen.getByRole('tree', { name: '工作空间文件' }))
  expect(within(screen.getByRole('menu', { name: '文件菜单' })).queryByRole('menuitem', { name: /从原件创建工程/ })).toBeNull()
})
