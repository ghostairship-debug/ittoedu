import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesTree } from '../../src/renderer/lessonWorkspace/view/WorkspaceFilesTree'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import type { WorkspaceLinkInspection } from '../../src/shared/workbench/workspaceLinks'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

it('starts a version at the workbook and passes unique direct and indirect users from a collapsed folder to the version dialog', async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const paths: Record<string, string> = {
    book: '报名.xlsx', guide: '互动手册.glx', fixed: '说明会.glx', memo: '备忘.md',
    folder: '材料', word: '材料/通知.docx', slides: '材料/行前说明.pptx', course: '材料/说明会.glx',
  }
  const inspection: WorkspaceLinkInspection = {
    path: paths.book, skipped: [],
    references: [
      { source: paths.book, destination: paths.word, mode: 'live', state: 'current', location: '成行线 · F1' },
      { source: paths.book, destination: paths.word, mode: 'live', state: 'current', location: '报名人数 · C3' },
      { source: paths.book, destination: paths.guide, mode: 'manual', state: 'changed', location: '互动程序',
        areas: { sheet: '原表', ranges: ['A1:C3', 'F1'] } },
      { source: paths.book, destination: paths.fixed, mode: 'pinned', state: 'pinned', commit: 'a'.repeat(40), location: '往年对照' },
    ],
    via: [
      { source: paths.book, document: paths.word, project: paths.slides, mode: 'live' },
      { source: paths.book, document: paths.word, intermediate: [paths.slides], project: paths.course, mode: 'live' },
    ],
  }
  const saved: string[][] = []
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'root') return { workspaceId: 'ws', rootEntryId: 'root', resolvedPath: input.directory }
    if (input.type === 'watch' || input.type === 'unwatch') return {}
    if (input.type === 'list') {
      const ids = input.directoryEntryId === 'root' ? ['book', 'guide', 'fixed', 'memo', 'folder']
        : input.directoryEntryId === 'folder' ? ['word', 'slides', 'course'] : []
      return { entries: ids.map(entryId => ({
        entryId, name: paths[entryId].split('/').at(-1), status: 'accessible', kind: entryId === 'folder' ? 'directory' : 'file',
      })) }
    }
    if (input.type === 'resolve') return { resolvedPath: '/work/' + paths[input.entryId] }
    if (input.type === 'workspace-links' && input.request.action === 'inspect' && input.request.entryId === 'book') return inspection
    if (input.type === 'workspace-versions') {
      const { request } = input
      if (request.action === 'list') return { versions: [] }
      if (request.action === 'create') {
        saved.push(request.entryIds)
        return { name: request.name, commit: 'b'.repeat(40), createdAt: '2026-12-17T00:00:00Z',
          files: request.entryIds.map(id => ({ path: paths[id], bytes: 128, blob: 'c'.repeat(40) })) }
      }
    }
    throw new Error(input.type)
  }) as WorkspaceFilesAPI

  render(<WorkspaceFilesTree files={files} directory="/work" onDirectory={vi.fn()} onFile={vi.fn()} />)
  fireEvent.contextMenu(await screen.findByRole('button', { name: paths.book }))
  fireEvent.click(screen.getByRole('menuitem', { name: '文件关联' }))
  const search = await screen.findByRole('searchbox', { name: '查找文件关联' })
  fireEvent.change(search, { target: { value: '上周!B2' } })
  expect(screen.queryByText(paths.guide, { selector: 'b' })).toBeNull()
  fireEvent.change(search, { target: { value: '原表!b2' } })
  expect(screen.getByText(paths.guide, { selector: 'b' })).toBeVisible()
  expect(screen.getByText('关联文件 · 1 份 · 1 / 4 处')).toBeVisible()
  // Filtering the report must not silently remove other recipients from the version selector.
  fireEvent.click(await screen.findByRole('button', { name: '选择文件留版' }))
  const box = (name: string) => screen.getByRole('checkbox', { name })
  const following = ['word', 'guide', 'slides', 'course']
  expect(box(paths.book)).toBeChecked()
  for (const id of [...following, 'fixed']) expect(box(paths[id])).not.toBeChecked()
  expect(screen.queryByRole('checkbox', { name: paths.memo })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '选中跟随的文件' }))
  for (const id of ['book', ...following]) expect(box(paths[id])).toBeChecked()
  expect(box(paths.fixed)).not.toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  fireEvent.change(await screen.findByLabelText('版本名称'), { target: { value: '春游改版前' } })
  const save = screen.getByRole('button', { name: '保存本地版本' })
  await waitFor(() => expect(save).toBeEnabled())
  fireEvent.click(save)
  await screen.findByText('已在本机保存「春游改版前」')
  expect(saved.map(ids => [...ids].sort())).toEqual([['book', ...following].sort()])
})
