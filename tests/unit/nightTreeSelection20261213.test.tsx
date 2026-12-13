import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesTree } from '../../src/renderer/lessonWorkspace/view/WorkspaceFilesTree'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest, WorkspaceListItem } from '../../src/shared/workbench/workspaceFiles'

afterEach(cleanup)

const row = (name: string) => screen.getByRole('button', { name })
const selected = () => screen.getAllByRole('treeitem', { selected: true }).map(item => item.querySelector('button[data-entry-id]')?.textContent)

async function mountTree() {
  const copies: WorkspaceFilesRequest[] = []
  const files = (async (request: WorkspaceFilesRequest) => {
    if (request.type === 'root') return { workspaceId: request.directory, rootEntryId: 'root', resolvedPath: request.directory }
    if (request.type === 'watch' || request.type === 'unwatch') return { watching: request.type === 'watch' }
    if (request.type === 'list') {
      const file = (name: string, kind: 'file' | 'directory' = 'file'): WorkspaceListItem =>
        ({ status: 'accessible', entryId: request.workspaceId + '/' + name, name, kind })
      return { entries: request.directoryEntryId === 'root'
        ? [file('资料', 'directory'), file('早期稿.md'), file('正文.md'), file('附录.md'), file('备份', 'directory')]
        : [file('子文件.md')] }
    }
    if (request.type === 'copy') { copies.push(request); return { status: 'success', items: [] } }
    throw new Error('Unexpected request ' + request.type)
  }) as WorkspaceFilesAPI
  const tree = (directory: string) => <WorkspaceFilesTree files={files} directory={directory} onDirectory={vi.fn()} onFile={vi.fn()} />
  const view = render(tree('/first'))
  await screen.findByRole('button', { name: '正文.md' })
  return { copies, switchWorkspace: () => act(async () => view.rerender(tree('/second'))) }
}

it('starts a fresh range when the previous file is hidden by a collapsed folder, including for copy and paste', async () => {
  const { copies } = await mountTree()
  fireEvent.click(row('展开 资料'))
  fireEvent.click(await screen.findByRole('button', { name: '子文件.md' }))
  fireEvent.click(row('折叠 资料'))
  fireEvent.click(row('正文.md'), { shiftKey: true })
  expect(selected()).toEqual(['正文.md'])
  row('正文.md').focus()
  fireEvent.keyDown(row('正文.md'), { key: 'ArrowDown', shiftKey: true })
  expect(selected()).toEqual(['正文.md', '附录.md'])
  fireEvent.keyDown(row('附录.md'), { key: 'c', ctrlKey: true })
  fireEvent.click(row('备份'))
  await act(async () => { fireEvent.keyDown(row('备份'), { key: 'v', ctrlKey: true }) })
  expect(copies).toMatchObject([{ sourceEntryIds: ['/first/正文.md', '/first/附录.md'], targetDirectoryId: '/first/备份' }])
})

it('discards the old range after clearing the selection or switching workspaces and supports reverse selection', async () => {
  const { switchWorkspace } = await mountTree()
  fireEvent.click(row('早期稿.md'))
  fireEvent.click(row('工作空间根目录'))
  fireEvent.click(row('附录.md'), { shiftKey: true })
  expect(selected()).toEqual(['附录.md'])
  await switchWorkspace()
  fireEvent.click(row('附录.md'), { shiftKey: true })
  expect(selected()).toEqual(['附录.md'])
  fireEvent.click(row('正文.md'), { shiftKey: true })
  expect(selected()).toEqual(['正文.md', '附录.md'])
})
