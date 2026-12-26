import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceVersionsCompare } from '../../src/renderer/lessonWorkspace/view/WorkspaceVersionsCompare'
import { WorkspaceSourceDiff } from '../../src/renderer/lessonWorkspace/view/WorkspaceSourceDiff'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'

afterEach(cleanup)

function mount(path: string, oldText: string, newText: string) {
  const version = (key: string) => ({
    name: key, commit: key.repeat(40), createdAt: '2026-12-17T01:00:00Z',
    files: [path, '封面.design.json', '照片.png'].map(name => ({ path: name, blob: key.repeat(40), bytes: 123 })),
  })
  const before = version('a'), after = version('b')
  const reply = (text: string) => ({ path, bytes: new TextEncoder().encode(text) })
  const files = vi.fn<WorkspaceFilesAPI>().mockResolvedValueOnce(reply(oldText)).mockResolvedValueOnce(reply(newText))
  render(<WorkspaceVersionsCompare workspaceId="demo" files={files as WorkspaceFilesAPI}
    active={after} versions={[after, before]} date={new Intl.DateTimeFormat('zh-CN')} />)
  expect(files).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: '查看图层变化' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '查看源码变化' }))
  expect(files.mock.calls).toEqual([before, after].map(({ commit }) => [
    { type: 'workspace-versions', workspaceId: 'demo', request: { action: 'read', path, commit } },
  ]))
}

it('shows line numbers only for changed lines and never renders the HTML being compared', async () => {
  mount('示例/页面.HTML', '相同\r\n旧文\r\n不动\r\n末尾\r\n',
    '相同\n<img src="abc">\n<script>alert(1)</script>\n不动\n末尾\n')
  const table = await screen.findByRole('table', { name: '源码变化' })
  expect(table.querySelector('img, script')).toBeNull()
  expect(within(table).getAllByRole('cell').map(cell => cell.textContent)).toEqual([
    '2', '', '−旧文', '', '2', '+<img src="abc">', '', '3', '+<script>alert(1)</script>',
  ])
  expect(screen.getByText('基准版移除 1 行 · 所选版新增 2 行')).toBeVisible()
})

it('identifies added lines and the final line break as disk changes in a disk comparison', async () => {
  const path = '湖岸观察.txt'
  const before = { name: '初次观察', commit: 'a'.repeat(40), createdAt: '2026-12-17T01:00:00Z', files: [] }
  const reply = (text: string) => ({ path, bytes: new TextEncoder().encode(text) })
  const files = vi.fn<WorkspaceFilesAPI>().mockResolvedValueOnce(reply('两只')).mockResolvedValueOnce(reply('三只\n'))
  render(<WorkspaceSourceDiff workspaceId="demo" files={files as WorkspaceFilesAPI} path={path}
    before={before} after={{ ...before, name: '磁盘稿' }} diskBlob={'b'.repeat(40)} />)
  expect(await screen.findByRole('columnheader', { name: '磁盘行' })).toBeVisible()
  expect(screen.getByText('基准版移除 1 行 · 磁盘稿新增 1 行')).toBeVisible()
  expect(screen.getByText('磁盘稿在文件末尾添加了换行。')).toBeVisible()
})

it('preserves visible changes inside long inline assets and does not dump the payload to the page', async () => {
  const line = (part: string) => 'img { background: url(data:image/png;base64,' + 'A'.repeat(50000) + part + 'A'.repeat(50000) + ') }'
  mount('styles.css', line('Y'), line('Z'))
  const table = await screen.findByRole('table', { name: '源码变化' })
  expect(table.textContent?.length).toBeLessThan(1200)
  expect([...table.querySelectorAll('mark')].map(item => item.textContent)).toEqual(['Y', 'Z'])
})

it('aligns isolated insertions and removals and distinguishes new blank lines from a final line break', async () => {
  mount('app.ts', 'old()\nkeep()\nmore()', 'keep()\n\nmore()\n')
  const table = await screen.findByRole('table', { name: '源码变化' })
  expect(within(table).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['1', '', '−old()', '', '2', '+'])
  expect(screen.getByText('所选版本在文件末尾添加了换行。')).toBeVisible()
})

it('does not count line ending conversions as source changes', async () => {
  mount('meta.json', '{\r\n}\r\n', '{\n}\n')
  expect(await screen.findByText(/未发现源码行内容变化/)).toBeVisible()
  expect(screen.queryByRole('table', { name: '源码变化' })).toBeNull()
})
