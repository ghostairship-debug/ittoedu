import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceVersionsCompare } from '../../src/renderer/lessonWorkspace/view/WorkspaceVersionsCompare'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'

afterEach(cleanup)

const path = '家长会/春游.glx'
const version = (name: string, key: string) => ({
  name, commit: key.repeat(40), createdAt: '2026-12-17T01:00:00Z',
  files: [
    { path, blob: key.repeat(40), bytes: 100 },
    { path: '同稿.glx', blob: 'd'.repeat(40), bytes: 200 },
    { path: name + '.glx', blob: 'e'.repeat(40), bytes: 300 },
  ],
})
const before = version('周一', 'a')
const after = version('周五', 'b')
const mount = (files: WorkspaceFilesAPI) => render(<WorkspaceVersionsCompare workspaceId="demo" files={files}
  active={after} versions={[after, before]} date={new Intl.DateTimeFormat('zh-CN')} />)
const expand = () => fireEvent.click(screen.getByRole('button', { name: '查看工程变化' }))

it('requests only the expanded GLX path and preserves comparison order and the full change count', async () => {
  const changes = Array.from({ length: 200 }, (_, i) => ({
    object: '表格 ' + (i + 1), change: '关联来源', before: '周一.xlsx', after: '周五.xlsx',
  }))
  const files = vi.fn<WorkspaceFilesAPI>().mockResolvedValue({ changes, total: 215 })
  mount(files as WorkspaceFilesAPI)
  expect(files).not.toHaveBeenCalled()
  expand()
  const table = within(await screen.findByRole('table', { name: '工程变化' }))
  expect(files).toHaveBeenCalledExactlyOnceWith({ type: 'workspace-versions', workspaceId: 'demo',
    request: { action: 'course-diff', before: before.commit, after: after.commit, path } })
  expect(screen.getByText('共 215 处工程变化，显示前 200 处。')).toBeVisible()
  expect(table.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['对象与变化', '周一', '周五'])
  expect(table.getByText('表格 200').closest('tr')).toHaveTextContent('关联来源周一.xlsx周五.xlsx')
})

it('distinguishes an unrecognised change from a failed comparison and honours swapped versions', async () => {
  const files = vi.fn<WorkspaceFilesAPI>().mockResolvedValueOnce({ changes: [], total: 0 })
    .mockRejectedValueOnce(new Error('无法读取工程'))
  mount(files as WorkspaceFilesAPI)
  expand()
  expect(await screen.findByText(/未发现可识别的对象或来源变化/)).toBeVisible()
  fireEvent.change(screen.getByLabelText('比较基准'), { target: { value: after.commit } })
  expand()
  expect(await screen.findByRole('alert')).toHaveTextContent('无法读取工程')
  expect(files).toHaveBeenLastCalledWith({ type: 'workspace-versions', workspaceId: 'demo',
    request: { action: 'course-diff', before: after.commit, after: before.commit, path } })
  expect(screen.queryByText(/未发现可识别的对象或来源变化/)).toBeNull()
})
